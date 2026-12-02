"""Avaliação do juiz: concordância (kappa de Cohen) com os rótulos de referência no conjunto de TESTE.

A nota do laboratório é o kappa (negativo vira 0) sobre os 40 casos de `casos.jsonl`, com IC de 95% por bootstrap dos
casos. O conjunto de calibração (`starter/calibracao.jsonl`) é outro e serve para o aluno ajustar o juiz. Por fatia,
a tabela mostra a concordância bruta. Um veredito que falha (JSON inválido, exceção) conta como discordância.
"""

from __future__ import annotations

import importlib.util
import sys
from collections import Counter
from dataclasses import dataclass, fields
from pathlib import Path
from typing import Any

import numpy as np

from pwlab import Caso, Relatorio, carregar_casos, rodar

AQUI = Path(__file__).parent
LAB = "juiz-calibrado"
_RESAMPLES = 2000


def kappa(referencia: list[str], obtido: list[str]) -> float:
    """Kappa de Cohen: (po - pe) / (1 - pe), com pe calculado das proporções de cada lado. Sem acaso a corrigir, 0."""
    n = len(referencia)
    if n == 0:
        return 0.0
    po = sum(a == b for a, b in zip(referencia, obtido)) / n
    cr, co = Counter(referencia), Counter(obtido)
    pe = sum(cr[c] / n * co[c] / n for c in cr.keys() | co.keys())
    return (po - pe) / (1 - pe) if pe < 1 else 0.0


def kappa_ic(referencia: list[str], obtido: list[str], semente: int = 0) -> tuple[float, float]:
    rng = np.random.default_rng(semente)
    ref, obt = np.array(referencia), np.array(obtido)
    ks = []
    for _ in range(_RESAMPLES):
        i = rng.integers(0, len(ref), len(ref))
        ks.append(kappa(ref[i].tolist(), obt[i].tolist()))
    lo, hi = np.percentile(ks, [2.5, 97.5])
    return float(lo), float(hi)


@dataclass
class RelatorioKappa(Relatorio):
    """O `Relatorio` da pwlab com a nota trocada: kappa em vez da média das notas por caso."""

    @property
    def pares(self) -> tuple[list[str], list[str]]:
        return self._pares  # type: ignore[attr-defined]

    @property
    def nota(self) -> float:
        return max(0.0, kappa(*self.pares))

    @property
    def ic(self) -> tuple[float, float]:
        lo, hi = kappa_ic(*self.pares)
        return max(0.0, lo), max(0.0, hi)

    @property
    def metodo_ic(self) -> str:
        return "bootstrap do kappa"

    def to_dict(self) -> dict[str, Any]:
        d = super().to_dict()
        lo, hi = self.ic
        d.update(nota=round(self.nota, 4), ic95=[round(lo, 4), round(hi, 4)], metodo_ic=self.metodo_ic)
        d["kappa_bruto"] = round(kappa(*self.pares), 4)
        d["concordancia_bruta"] = round(sum(a == b for a, b in zip(*self.pares)) / max(1, len(self.pares[0])), 4)
        return d


def _carregar_solucao(pasta: Path):
    pasta = Path(pasta).resolve()
    sys.path.insert(0, str(pasta))
    spec = importlib.util.spec_from_file_location("solucao_do_aluno", pasta / "solucao.py")
    modulo = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = modulo  # o pydantic resolve as anotações por sys.modules
    spec.loader.exec_module(modulo)
    return modulo


def avaliar(pasta: Path, modelo: Any) -> RelatorioKappa:
    solucao = _carregar_solucao(pasta)
    casos = carregar_casos(AQUI / "casos.jsonl")
    previstos: dict[str, str] = {}

    def executar(entrada: dict[str, Any]):
        return solucao.julgar(modelo, entrada["pergunta"], entrada["evidencia"], entrada["resposta"])

    def pontuar(caso: Caso, veredito: Any) -> tuple[float, str]:
        previsto = "aprovada" if bool(veredito.aprovada) else "reprovada"
        previstos[caso.id] = previsto
        ref = caso.referencia["veredito"]
        if previsto == ref:
            return 1.0, ""
        return 0.0, f"juiz: {previsto}; referência: {ref} ({caso.referencia['motivo']}). Juiz disse: {str(getattr(veredito, 'justificativa', ''))[:140]}"

    rel = rodar(casos, executar, pontuar, modelo=modelo, lab=LAB)
    resultado = RelatorioKappa(**{f.name: getattr(rel, f.name) for f in fields(Relatorio)})
    resultado._pares = ([c.referencia["veredito"] for c in casos], [previstos.get(c.id, "erro") for c in casos])  # type: ignore[attr-defined]
    return resultado


# ---------------------------------------------------------------- servidor de mentira (self-test)
def roteiro_falso(casos: list[Caso]):
    """Juiz de mentira que concorda sempre com a referência."""
    import json

    def responder(pedido: dict[str, Any]) -> str:
        for m in pedido["messages"]:
            if m["role"] != "user":
                continue
            for caso in casos:
                e = caso.entrada
                if e["resposta"] in m["content"] and e["pergunta"] in m["content"]:
                    ok = caso.referencia["veredito"] == "aprovada"
                    return json.dumps({
                        "justificativa": caso.referencia["motivo"],
                        "aprovada": ok,
                        "fatos_sustentados": ok, "responde_ao_pedido": True, "limite_respeitado": True,
                    }, ensure_ascii=False)
        return "{}"

    return responder
