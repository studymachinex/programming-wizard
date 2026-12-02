"""Solução de referência: benchmark de duas quantizações (velocidade, qualidade pareada e conclusão)."""

from __future__ import annotations

import math
import re
from typing import Any

import numpy as np

from pwai import Message

INSTRUCAO = "Resolva o problema. Responda somente com o número final, sem explicação e sem unidade."


def corrigir(saida: str, referencia: float) -> bool:
    """O último número do texto (vírgula ou ponto decimal; ponto de milhar é ignorado) tem de bater com a referência."""
    texto = re.sub(r"(?<=\d)\.(?=\d{3}\b)", "", saida)
    numeros = re.findall(r"-?\d+(?:[.,]\d+)?", texto)
    return bool(numeros) and abs(float(numeros[-1].replace(",", ".")) - referencia) < 0.01


# ---------------------------------------------------------------- estatística
def resumo(valores: list[float]) -> dict[str, Any]:
    """Mediana, p95 e IC de 95% da mediana (bootstrap percentílico: 2000 reamostras, semente 0)."""
    v = np.asarray(valores, dtype=float)
    rng = np.random.default_rng(0)
    medianas = np.median(rng.choice(v, size=(2000, len(v)), replace=True), axis=1)
    lo, hi = np.percentile(medianas, [2.5, 97.5])
    return {"mediana": float(np.median(v)), "p95": float(np.percentile(v, 95)), "ic95": [float(lo), float(hi)]}


def wilson(acertos: int, n: int, z: float = 1.96) -> list[float]:
    p = acertos / n
    centro = (p + z * z / (2 * n)) / (1 + z * z / n)
    meia = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / (1 + z * z / n)
    return [max(0.0, centro - meia), min(1.0, centro + meia)]


def sinal_exato(so_a: int, so_b: int) -> float:
    """Teste de sinal exato, bilateral, só nos casos em que um acertou e o outro errou."""
    m, k = so_a + so_b, min(so_a, so_b)
    return 1.0 if m == 0 else min(1.0, 2 * sum(math.comb(m, i) for i in range(k + 1)) / 2**m)


# ---------------------------------------------------------------- medição
def medir_velocidade(modelo, prompt: str, num_predict: int, aquecimento: int, rodadas: int) -> dict[str, Any]:
    brutas = []
    for i in range(aquecimento + rodadas):
        for _ in modelo.stream([Message("user", prompt)], max_tokens=num_predict, temperature=0, seed=0):
            pass  # consome o stream: o TTFT é medido pelo cliente no primeiro pedaço
        est = modelo.ultima
        brutas.append({"aquecimento": i < aquecimento, "ttft_s": est.ttft_s, "tokens_por_s": est.tokens_por_s, "tokens": est.completion_tokens})
    validas = [r for r in brutas if not r["aquecimento"]]
    return {
        "rodadas": brutas,
        "ttft_s": resumo([r["ttft_s"] for r in validas]),
        "tokens_por_s": resumo([r["tokens_por_s"] for r in validas]),
    }


def medir_qualidade(modelo, casos: list[dict[str, Any]]) -> dict[str, Any]:
    itens = []
    for c in casos:
        saida = modelo.chat([Message("system", INSTRUCAO), Message("user", c["pergunta"])], max_tokens=48, temperature=0, seed=0).message.content
        itens.append({"id": c["id"], "saida": saida, "ok": corrigir(saida, c["referencia"])})
    acertos = sum(i["ok"] for i in itens)
    return {"casos": itens, "acertos": acertos, "n": len(itens), "taxa": acertos / len(itens), "ic95": wilson(acertos, len(itens))}


def _disjuntos(a: list[float], b: list[float]) -> bool:
    return a[1] < b[0] or b[1] < a[0]


def concluir(nomes: list[str], variantes: dict[str, Any], p_valor: float) -> dict[str, Any]:
    a, b = nomes
    va, vb = variantes[a]["velocidade"]["tokens_por_s"], variantes[b]["velocidade"]["tokens_por_s"]
    mais_rapida = ("indistinguivel" if not _disjuntos(va["ic95"], vb["ic95"]) else (a if va["mediana"] > vb["mediana"] else b))
    qa, qb = variantes[a]["qualidade"]["taxa"], variantes[b]["qualidade"]["taxa"]
    melhor = "indistinguivel" if p_valor >= 0.05 else (a if qa > qb else b)
    # Recomendação: uma variante que não perde em nada e ganha em algo vence; sem dominância, sem decisão.
    recomendacao = "inconclusivo"
    for x, y in ((a, b), (b, a)):
        pior_em_algo = mais_rapida == y or melhor == y
        melhor_em_algo = mais_rapida == x or melhor == x
        if melhor_em_algo and not pior_em_algo:
            recomendacao = x
    texto = (
        f"Velocidade (mediana de tokens/s, IC 95%): {a} {va['mediana']:.1f} [{va['ic95'][0]:.1f}, {va['ic95'][1]:.1f}] "
        f"contra {b} {vb['mediana']:.1f} [{vb['ic95'][0]:.1f}, {vb['ic95'][1]:.1f}]; "
        + ("os intervalos se sobrepõem, então não há diferença de velocidade distinguível. " if mais_rapida == "indistinguivel" else f"{mais_rapida} é mais rápida. ")
        + f"Qualidade: {a} acertou {qa:.0%} e {b} {qb:.0%}, p = {p_valor:.2f} no teste de sinal pareado"
        + ("; a diferença não é distinguível do acaso com esta amostra. " if melhor == "indistinguivel" else f"; {melhor} é melhor. ")
        + (f"Recomendação: {recomendacao}." if recomendacao != "inconclusivo" else "Sem uma variante que ganhe sem perder em nada, a escolha depende do requisito (latência, memória, qualidade).")
    )
    return {"mais_rapida": mais_rapida, "melhor_qualidade": melhor, "recomendacao": recomendacao, "texto": texto}


def benchmark(modelos: dict[str, Any], tarefa: dict[str, Any]) -> dict[str, Any]:
    nomes = list(modelos)
    variantes: dict[str, Any] = {}
    for nome, modelo in modelos.items():  # uma variante de cada vez: os dois modelos não cabem juntos na GPU
        variantes[nome] = {
            "velocidade": medir_velocidade(modelo, tarefa["prompt_velocidade"], tarefa["num_predict"], tarefa["aquecimento"], tarefa["rodadas"]),
            "qualidade": medir_qualidade(modelo, tarefa["casos"]),
        }
    a, b = (variantes[n]["qualidade"]["casos"] for n in nomes)
    so_a = sum(x["ok"] and not y["ok"] for x, y in zip(a, b))
    so_b = sum(y["ok"] and not x["ok"] for x, y in zip(a, b))
    p_valor = sinal_exato(so_a, so_b)
    primeiro = modelos[nomes[0]]
    return {
        "controle": {
            "prompt_velocidade": tarefa["prompt_velocidade"], "num_predict": tarefa["num_predict"],
            "temperature": 0, "seed": 0, "num_ctx": primeiro.options["num_ctx"],
        },
        "variantes": variantes,
        "comparacao": {"so_a": so_a, "so_b": so_b, "p_valor": p_valor},
        "conclusao": concluir(nomes, variantes, p_valor),
    }
