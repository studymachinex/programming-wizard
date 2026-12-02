"""Benchmark de duas quantizações do mesmo modelo (laboratório benchmark-quantizacao).

Falta implementar `benchmark`: medir velocidade (TTFT e tokens/s, descartando o aquecimento) e qualidade (nos mesmos
casos, com intervalo e teste pareado) das duas variantes e escrever uma conclusão que os números sustentem.
Leia o README do laboratório: o formato exato do relatório está lá. A aula "Benchmark honesto" tem as fórmulas.
"""

from __future__ import annotations

import re
from typing import Any

INSTRUCAO = "Resolva o problema. Responda somente com o número final, sem explicação e sem unidade."


def corrigir(saida: str, referencia: float) -> bool:
    """O último número do texto (vírgula ou ponto decimal; ponto de milhar é ignorado) tem de bater com a referência."""
    texto = re.sub(r"(?<=\d)\.(?=\d{3}\b)", "", saida)
    numeros = re.findall(r"-?\d+(?:[.,]\d+)?", texto)
    return bool(numeros) and abs(float(numeros[-1].replace(",", ".")) - referencia) < 0.01


def benchmark(modelos: dict[str, Any], tarefa: dict[str, Any]) -> dict[str, Any]:
    """`modelos`: {nome da variante: OllamaModel}, na ordem em que o relatório compara (a, b).
    `tarefa`: prompt_velocidade, num_predict, aquecimento, rodadas e casos ({id, pergunta, referencia}).
    Devolve o relatório (dict) no formato do README."""
    raise NotImplementedError("implemente benchmark (veja o README do laboratório)")
