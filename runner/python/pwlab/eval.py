"""Avaliação como em produção: casos, uma métrica por caso, fatias, intervalo de confiança e custo.

    casos = carregar_casos(Path("casos.jsonl"))
    rel = rodar(casos, executar=lambda entrada: extrair(modelo, entrada["email"]),
                pontuar=lambda caso, saida: nota_do_caso(caso, saida), modelo=modelo)
    rel.imprimir()

`pontuar` devolve um número de 0 a 1 ou `(numero, detalhe)`. Uma exceção em `executar` ou `pontuar` vira nota 0
com a mensagem no detalhe e a rodada continua. O intervalo de 95% é de Wilson quando todas as notas são 0 ou 1
(acerto/erro) e bootstrap percentílico (sementes fixas) quando a nota é contínua.
"""

from __future__ import annotations

import json
import math
import sys
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, TextIO

import numpy as np

_Z95 = 1.959963984540054
_RESAMPLES = 2000


@dataclass(frozen=True)
class Caso:
    id: str
    fatia: str
    entrada: dict[str, Any]
    referencia: Any = None


@dataclass
class ResultadoCaso:
    id: str
    fatia: str
    nota: float
    detalhe: str = ""
    latencia_s: float = 0.0
    prompt_tokens: int = 0
    completion_tokens: int = 0


def carregar_casos(caminho: Path | str) -> list[Caso]:
    """Lê um `casos.jsonl` (`id`, `fatia`, `entrada`, `referencia`) e confere ids únicos."""
    casos: list[Caso] = []
    vistos: set[str] = set()
    for n, linha in enumerate(Path(caminho).read_text(encoding="utf-8").splitlines(), 1):
        if not linha.strip():
            continue
        obj = json.loads(linha)
        if obj["id"] in vistos:
            raise ValueError(f"linha {n}: id repetido '{obj['id']}'")
        vistos.add(obj["id"])
        casos.append(Caso(obj["id"], obj["fatia"], obj["entrada"], obj.get("referencia")))
    return casos


def intervalo_wilson(acertos: float, n: int) -> tuple[float, float]:
    if n == 0:
        return (0.0, 0.0)
    p = acertos / n
    z2 = _Z95**2
    centro = (p + z2 / (2 * n)) / (1 + z2 / n)
    meia = _Z95 * math.sqrt(p * (1 - p) / n + z2 / (4 * n * n)) / (1 + z2 / n)
    return (max(0.0, centro - meia), min(1.0, centro + meia))


def intervalo_bootstrap(notas: list[float], semente: int = 0) -> tuple[float, float]:
    if not notas:
        return (0.0, 0.0)
    rng = np.random.default_rng(semente)
    v = np.asarray(notas, dtype=float)
    medias = rng.choice(v, size=(_RESAMPLES, len(v)), replace=True).mean(axis=1)
    lo, hi = np.percentile(medias, [2.5, 97.5])
    return (float(lo), float(hi))


def _intervalo(notas: list[float]) -> tuple[float, float, str]:
    if all(x in (0.0, 1.0) for x in notas):
        return (*intervalo_wilson(sum(notas), len(notas)), "wilson")
    return (*intervalo_bootstrap(notas), "bootstrap")


def _media(notas: list[float]) -> float:
    return sum(notas) / len(notas) if notas else 0.0


@dataclass
class Relatorio:
    lab: str = ""
    modelo: str = ""
    resultados: list[ResultadoCaso] = field(default_factory=list)
    duracao_s: float = 0.0
    versao_servidor: str = ""
    servidor_falso: bool = False
    em: str = field(default_factory=lambda: datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"))

    @property
    def nota(self) -> float:
        return _media([r.nota for r in self.resultados])

    @property
    def ic(self) -> tuple[float, float]:
        return _intervalo([r.nota for r in self.resultados])[:2]

    @property
    def metodo_ic(self) -> str:
        return _intervalo([r.nota for r in self.resultados])[2]

    def por_fatia(self) -> dict[str, dict[str, Any]]:
        grupos: dict[str, list[float]] = {}
        for r in self.resultados:
            grupos.setdefault(r.fatia, []).append(r.nota)
        saida = {}
        for fatia, notas in sorted(grupos.items()):
            lo, hi, _ = _intervalo(notas)
            saida[fatia] = {"n": len(notas), "nota": _media(notas), "ic": [lo, hi]}
        return saida

    def latencia(self) -> dict[str, float]:
        v = [r.latencia_s for r in self.resultados]
        if not v:
            return {"p50_s": 0.0, "p95_s": 0.0}
        return {"p50_s": float(np.percentile(v, 50)), "p95_s": float(np.percentile(v, 95))}

    def tokens(self) -> dict[str, int]:
        return {
            "prompt": sum(r.prompt_tokens for r in self.resultados),
            "saida": sum(r.completion_tokens for r in self.resultados),
        }

    def falhas(self, limite: int = 20) -> list[ResultadoCaso]:
        return sorted((r for r in self.resultados if r.nota < 1.0), key=lambda r: (r.nota, r.id))[:limite]

    def to_dict(self) -> dict[str, Any]:
        lo, hi, metodo = _intervalo([r.nota for r in self.resultados])
        return {
            "lab": self.lab,
            "modelo": self.modelo,
            "versao_servidor": self.versao_servidor,
            "servidor_falso": self.servidor_falso,
            "em": self.em,
            "duracao_s": round(self.duracao_s, 2),
            "n": len(self.resultados),
            "nota": round(self.nota, 4),
            "ic95": [round(lo, 4), round(hi, 4)],
            "metodo_ic": metodo,
            "por_fatia": {
                k: {"n": v["n"], "nota": round(v["nota"], 4), "ic95": [round(x, 4) for x in v["ic"]]}
                for k, v in self.por_fatia().items()
            },
            "latencia": {k: round(v, 3) for k, v in self.latencia().items()},
            "tokens": self.tokens(),
            "falhas": [{"id": r.id, "fatia": r.fatia, "nota": round(r.nota, 4), "detalhe": r.detalhe} for r in self.falhas()],
        }

    def imprimir(self, saida: TextIO | None = None) -> None:
        out = saida or sys.stdout
        w = lambda s="": print(s, file=out)
        d = self.to_dict()
        if self.servidor_falso:
            w("!! SERVIDOR FALSO: isto só prova o encanamento. Esta nota não vale como nota do laboratório.")
        w(f"Laboratório {self.lab or '-'} | modelo {self.modelo or '-'} | {d['n']} casos | {d['duracao_s']:.1f}s")
        w(f"Nota {d['nota']:.3f}  (IC 95% {d['ic95'][0]:.3f} a {d['ic95'][1]:.3f}, {d['metodo_ic']})")
        w()
        largura = max([5] + [len(k) for k in d["por_fatia"]])
        w(f"{'fatia':<{largura}}  {'n':>3}  {'nota':>6}  IC 95%")
        for k, v in d["por_fatia"].items():
            w(f"{k:<{largura}}  {v['n']:>3}  {v['nota']:>6.3f}  {v['ic95'][0]:.3f} a {v['ic95'][1]:.3f}")
        w()
        w(f"Latência por caso: p50 {d['latencia']['p50_s']:.2f}s, p95 {d['latencia']['p95_s']:.2f}s | "
          f"tokens: {d['tokens']['prompt']} de prompt, {d['tokens']['saida']} de saída")
        if d["falhas"]:
            w()
            w(f"Casos com nota abaixo de 1 (até {len(d['falhas'])}):")
            for f in d["falhas"]:
                w(f"  {f['id']:<12} {f['fatia']:<{largura}} {f['nota']:.2f}  {f['detalhe']}")

    def salvar(self, caminho: Path | str) -> None:
        """Grava o JSON do resultado. Recusa nota obtida contra o servidor falso; tira caminhos locais do texto."""
        if self.servidor_falso:
            raise RuntimeError("resultado de servidor falso não é gravado")
        texto = _limpar(json.dumps(self.to_dict(), ensure_ascii=False, indent=2))
        destino = Path(caminho)
        destino.parent.mkdir(parents=True, exist_ok=True)
        destino.write_text(texto + "\n", encoding="utf-8")


def _limpar(texto: str) -> str:
    """Troca caminhos locais (pasta atual e home, nas duas grafias de barra) por marcadores genéricos."""
    for real, marca in ((Path.cwd(), "<projeto>"), (Path.home(), "<home>")):
        for forma in {str(real), real.as_posix(), json.dumps(str(real))[1:-1]}:
            if forma and len(forma) > 3:
                texto = texto.replace(forma, marca)
    return texto


def rodar(
    casos: list[Caso],
    executar: Callable[[dict[str, Any]], Any],
    pontuar: Callable[[Caso, Any], float | tuple[float, str]],
    *,
    modelo: Any = None,
    lab: str = "",
) -> Relatorio:
    """Executa cada caso e pontua. `modelo` (opcional) é um `OllamaModel`: dele saem o nome e os tokens por caso."""
    rel = Relatorio(lab=lab, modelo=getattr(modelo, "model", ""))
    inicio = time.perf_counter()
    for caso in casos:
        p0, c0 = getattr(modelo, "prompt_tokens", 0), getattr(modelo, "completion_tokens", 0)
        t0 = time.perf_counter()
        nota, detalhe = 0.0, ""
        try:
            resultado = pontuar(caso, executar(caso.entrada))
            nota, detalhe = resultado if isinstance(resultado, tuple) else (resultado, "")
            nota = float(nota)
            if math.isnan(nota):
                nota, detalhe = 0.0, "nota NaN"
            nota = min(1.0, max(0.0, nota))
        except Exception as e:  # um caso que quebra não derruba a rodada
            nota, detalhe = 0.0, f"{type(e).__name__}: {e}"
        rel.resultados.append(
            ResultadoCaso(
                caso.id, caso.fatia, nota, str(detalhe)[:300], time.perf_counter() - t0,
                getattr(modelo, "prompt_tokens", 0) - p0, getattr(modelo, "completion_tokens", 0) - c0,
            )
        )
    rel.duracao_s = time.perf_counter() - inicio
    return rel
