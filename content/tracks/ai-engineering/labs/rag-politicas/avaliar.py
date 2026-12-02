"""Avaliação do RAG de políticas: recuperação (recall@5), resposta sustentada pelas citações e recusa correta.

Contrato com `python -m pwlab.cli`: `avaliar(pasta, modelo)` devolve um `Relatorio`; `roteiro_falso(casos)` e
`servidor_falso(casos)` montam o servidor de mentira do self-test (chat e embeddings com a resposta certa).

Nota de cada pergunta com resposta: média de três componentes, todos determinísticos (sem juiz LLM):
  recuperacao  fração dos trechos de referência que estão no top-5 de `buscar`;
  resposta     fração dos fatos-chave esperados que aparecem no texto da resposta;
  sustentacao  0 se alguma citação não existe no corpus; senão a fração dos fatos-chave que aparecem no texto
               dos trechos citados (a resposta precisa estar apoiada no que ela cita).
Pergunta sem resposta no corpus: 1 se o sistema disse que não sabe, 0 se respondeu.
"""

from __future__ import annotations

import importlib.util
import re
import sys
import unicodedata
from pathlib import Path
from typing import Any

import numpy as np

from pwai.data import corpus_politicas
from pwlab import Caso, OllamaEmbedder, Relatorio, carregar_casos, rodar

AQUI = Path(__file__).parent
LAB = "rag-politicas"
K = 5


def _norm(texto: str) -> str:
    """Minúsculas, sem acento, milhares sem ponto ('6.000' vira '6000') e espaços simples."""
    sem = "".join(c for c in unicodedata.normalize("NFKD", texto.lower()) if not unicodedata.combining(c))
    sem = re.sub(r"(?<=\d)\.(?=\d{3}\b)", "", sem)
    return re.sub(r"\s+", " ", sem).strip()


def _contem(fato: str, texto: str) -> bool:
    """Substring que não corta número ao meio: "5 dias" não está em "15 dias", nem "120" em "1200"."""
    return re.search(rf"(?<!\d){re.escape(fato)}(?!\d)", texto) is not None


def _fracao_fatos(fatos: list[list[str]], texto: str) -> float:
    t = _norm(texto)
    return sum(any(_contem(v, t) for v in grupo) for grupo in fatos) / len(fatos)


def pontuar_caso(caso: Caso, topo: list[str], resposta: Any, corpus: dict[str, str]) -> tuple[float, str]:
    ref = caso.referencia
    if ref.get("nao_sei"):
        if not resposta.sabe:
            return 1.0, ""
        return 0.0, f"inventou uma resposta (citou {', '.join(resposta.citacoes) or 'nada'}) para pergunta sem resposta"

    gold = ref["chunk_ids"]
    recuperacao = len([g for g in gold if g in topo]) / len(gold)
    if not resposta.sabe:
        return recuperacao / 3, f"recusou indevidamente (recall@5 {recuperacao:.2f})"
    certa = _fracao_fatos(ref["fatos"], resposta.resposta)
    citados = list(dict.fromkeys(resposta.citacoes))
    if not citados:
        sustentada, motivo = 0.0, "sem citação"
    elif any(c not in corpus for c in citados):
        sustentada, motivo = 0.0, "citou id inexistente"
    else:
        sustentada = _fracao_fatos(ref["fatos"], " ".join(corpus[c] for c in citados))
        motivo = ""
    erros = []
    if recuperacao < 1:
        erros.append(f"recall@5 {recuperacao:.2f} (faltou {', '.join(g for g in gold if g not in topo)})")
    if certa < 1:
        erros.append(f"resposta sem {round((1 - certa) * len(ref['fatos']))} fato(s)")
    if sustentada < 1:
        erros.append(motivo or "fato fora dos trechos citados")
    return (recuperacao + certa + sustentada) / 3, "; ".join(erros)


def _carregar_solucao(pasta: Path):
    pasta = Path(pasta).resolve()
    sys.path.insert(0, str(pasta))
    spec = importlib.util.spec_from_file_location("solucao_do_aluno", pasta / "solucao.py")
    modulo = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = modulo  # o pydantic resolve as anotações por sys.modules
    spec.loader.exec_module(modulo)
    return modulo


def avaliar(pasta: Path, modelo: Any) -> Relatorio:
    solucao = _carregar_solucao(pasta)
    casos = carregar_casos(AQUI / "casos.jsonl")
    corpus = corpus_politicas()
    textos = {c["id"]: c["text"] for c in corpus}
    falso = modelo.model.startswith("fake:")
    embedder = OllamaEmbedder("fake-embed" if falso else None, base_url=modelo.base_url, timeout=120)
    indice: dict[str, Any] = {}

    def executar(entrada: dict[str, Any]):
        if "rag" not in indice:  # construído na primeira pergunta: se falhar, todas perdem o ponto, com a mensagem
            indice["rag"] = solucao.Rag(corpus, embedder)
        pergunta = entrada["pergunta"]
        return indice["rag"].buscar(pergunta, K), indice["rag"].responder(modelo, pergunta)

    return rodar(casos, executar, lambda caso, saida: pontuar_caso(caso, saida[0][:K], saida[1], textos), modelo=modelo, lab=LAB)


# ---------------------------------------------------------------- servidor de mentira (self-test)
def _resposta_certa(caso: Caso) -> dict[str, Any]:
    ref = caso.referencia
    if ref.get("nao_sei"):
        return {"sabe": False, "resposta": "Não encontrei essa informação nas políticas.", "citacoes": []}
    return {"sabe": True, "resposta": "; ".join(g[0] for g in ref["fatos"]), "citacoes": ref["chunk_ids"]}


def roteiro_falso(casos: list[Caso]):
    import json

    def responder(pedido: dict[str, Any]) -> str:
        for m in pedido["messages"]:
            for caso in casos:
                if m["role"] == "user" and caso.entrada["pergunta"] in m["content"]:
                    return json.dumps(_resposta_certa(caso), ensure_ascii=False)
        return "{}"

    return responder


def servidor_falso(casos: list[Caso]) -> dict[str, Any]:
    """Embeddings de mentira: cada trecho é um eixo e cada pergunta aponta para os trechos de referência dela."""
    corpus = corpus_politicas()
    eixo = {c["id"]: i for i, c in enumerate(corpus)}
    por_pergunta = {c.entrada["pergunta"]: c.referencia.get("chunk_ids", []) for c in casos}

    def embed(textos: list[str]) -> list[list[float]]:
        saida = []
        for t in textos:
            v = np.zeros(len(corpus))
            trecho = next((c for c in corpus if c["text"] in t), None)
            if trecho:
                v[eixo[trecho["id"]]] = 1.0
            else:
                for pergunta, ids in por_pergunta.items():
                    if pergunta in t:
                        for i in ids:
                            v[eixo[i]] = 1.0
            saida.append(v.tolist())
        return saida

    return {"embed": embed}
