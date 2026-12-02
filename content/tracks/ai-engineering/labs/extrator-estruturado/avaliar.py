"""Avaliação do extrator de pedidos: campos corretos (macro) por e-mail, com fatia por tipo de e-mail.

Contrato com `python -m pwlab.cli`: `avaliar(pasta, modelo)` devolve um `Relatorio`; `roteiro_falso(casos)`
devolve o modelo de mentira usado só no self-test (responde a referência, errando de propósito a primeira
resposta de alguns casos para exercitar o reparo).
"""

from __future__ import annotations

import importlib.util
import re
import sys
import unicodedata
from pathlib import Path
from typing import Any

from pwlab import Caso, Relatorio, carregar_casos, rodar

AQUI = Path(__file__).parent
LAB = "extrator-estruturado"
CAMPOS = ("tipo", "cliente", "numero_pedido", "itens", "urgente", "cep")


def _norm(texto: str) -> str:
    """Sem acento, minúsculas, palavras separadas por espaço e plural simplificado (tira o 's' final)."""
    sem = "".join(c for c in unicodedata.normalize("NFKD", texto) if not unicodedata.combining(c)).lower()
    palavras = re.findall(r"[a-z0-9]+", sem)
    return " ".join(p[:-1] if len(p) > 3 and p.endswith("s") else p for p in palavras)


def _texto_parecido(a: str | None, b: str | None) -> bool:
    if not a or not b:
        return not a and not b
    x, y = _norm(a), _norm(b)
    return bool(x) and bool(y) and (x in y or y in x)


def _itens_iguais(esperado: list[dict], obtido: list[dict]) -> bool:
    restantes = list(obtido)
    if len(esperado) != len(restantes):
        return False
    for e in esperado:
        achou = next((o for o in restantes if o["quantidade"] == e["quantidade"] and _texto_parecido(e["produto"], o["produto"])), None)
        if achou is None:
            return False
        restantes.remove(achou)
    return True


def comparar(referencia: dict[str, Any], obtido: dict[str, Any]) -> dict[str, bool]:
    return {
        "tipo": obtido["tipo"] == referencia["tipo"],
        "cliente": _texto_parecido(referencia["cliente"], obtido["cliente"]),
        "numero_pedido": referencia["numero_pedido"] == obtido["numero_pedido"],
        "itens": _itens_iguais(referencia["itens"], obtido["itens"]),
        "urgente": obtido["urgente"] == referencia["urgente"],
        "cep": referencia["cep"] == obtido["cep"],
    }


def pontuar(caso: Caso, pedido: Any) -> tuple[float, str]:
    certos = comparar(caso.referencia, pedido.model_dump())
    erros = [c for c in CAMPOS if not certos[c]]
    return (len(CAMPOS) - len(erros)) / len(CAMPOS), ("errou: " + ", ".join(erros)) if erros else ""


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
    return rodar(casos, lambda entrada: solucao.extrair_pedido(modelo, entrada["email"]), pontuar, modelo=modelo, lab=LAB)


def roteiro_falso(casos: list[Caso]):
    import json

    por_email = {c.entrada["email"]: (i, c) for i, c in enumerate(casos)}

    def responder(pedido: dict[str, Any]) -> str:
        mensagens = pedido["messages"]
        for m in mensagens:
            if m["role"] == "user" and m["content"] in por_email:
                i, caso = por_email[m["content"]]
                break
        else:
            return "{}"
        ja_reparou = any(m["role"] == "assistant" for m in mensagens)
        if i % 4 == 0 and not ja_reparou:
            return json.dumps({"tipo": "novo_pedido", "itens": "nenhum"})
        return json.dumps(caso.referencia, ensure_ascii=False)

    return responder
