"""Avaliação do relatório de benchmark: confere campos, aquecimento, intervalos, qualidade e conclusão.

Não mede se a máquina é rápida: a nota depende só de o relatório ser **consistente com os próprios dados brutos**, então
é a mesma em qualquer hardware. O avaliador roda `benchmark(modelos, tarefa)` do aluno contra o Ollama (ou o servidor
falso), recalcula tudo a partir dos dados brutos e compara. Cada verificação é um "caso" (nota de 0 a 1), agrupada em
fatias: estrutura, aquecimento, intervalos, qualidade e conclusao. `casos.jsonl` são os 30 problemas da tarefa de
qualidade (entram em `tarefa["casos"]`), não os itens da nota.
"""

from __future__ import annotations

import importlib.util
import math
import os
import re
import sys
from pathlib import Path
from typing import Any

import numpy as np

from pwlab import Caso, OllamaModel, Relatorio, carregar_casos, rodar

AQUI = Path(__file__).parent
LAB = "benchmark-quantizacao"
VARIANTES = ("qwen3.5:4b-q4_K_M", "qwen3.5:4b-q8_0")
VARIANTES_FALSAS = ("fake:q4", "fake:q8")
PROMPT_VELOCIDADE = "Explique em um parágrafo, para uma pessoa de tecnologia, o que é quantização de um modelo de linguagem."
NUM_PREDICT = 128
AQUECIMENTO = 1
RODADAS = 5
TOL = 1e-6


# ---------------------------------------------------------------- recálculo a partir dos dados brutos
def corrigir(saida: str, referencia: float) -> bool:
    texto = re.sub(r"(?<=\d)\.(?=\d{3}\b)", "", str(saida))
    numeros = re.findall(r"-?\d+(?:[.,]\d+)?", texto)
    return bool(numeros) and abs(float(numeros[-1].replace(",", ".")) - referencia) < 0.01


def p95(valores: list[float]) -> float:
    return float(np.percentile(np.asarray(valores, dtype=float), 95))


def envelope_bootstrap(valores: list[float], sementes: int = 150) -> tuple[tuple[float, float], tuple[float, float]]:
    """Faixa em que o limite inferior e o superior do IC (bootstrap percentílico da mediana, 2000 reamostras) caem
    qualquer que seja a semente, com folga de 10% do intervalo interquartil: aceita a semente do aluno sem aceitar um
    intervalo inventado."""
    v = np.asarray(valores, dtype=float)
    los, his = [], []
    for s in range(sementes):
        rng = np.random.default_rng(s)
        med = np.median(rng.choice(v, size=(2000, len(v)), replace=True), axis=1)
        lo, hi = np.percentile(med, [2.5, 97.5])
        los.append(lo)
        his.append(hi)
    folga = 0.1 * float(np.percentile(v, 75) - np.percentile(v, 25))
    return (min(los) - folga, max(los) + folga), (min(his) - folga, max(his) + folga)


def wilson(acertos: int, n: int, z: float = 1.96) -> tuple[float, float]:
    p = acertos / n
    centro = (p + z * z / (2 * n)) / (1 + z * z / n)
    meia = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / (1 + z * z / n)
    return max(0.0, centro - meia), min(1.0, centro + meia)


def sinal_exato(so_a: int, so_b: int) -> float:
    m, k = so_a + so_b, min(so_a, so_b)
    return 1.0 if m == 0 else min(1.0, 2 * sum(math.comb(m, i) for i in range(k + 1)) / 2**m)


def _perto(a: Any, b: float, tol: float = TOL) -> bool:
    return isinstance(a, (int, float)) and not isinstance(a, bool) and math.isclose(float(a), b, rel_tol=1e-6, abs_tol=tol)


def _get(d: Any, *caminho: str) -> Any:
    for c in caminho:
        if not isinstance(d, dict) or c not in d:
            raise KeyError(".".join(caminho))
        d = d[c]
    return d


# ---------------------------------------------------------------- verificações (cada uma devolve nota 0..1 e detalhe)
class Contexto:
    def __init__(self, relatorio: dict[str, Any], nomes: list[str], modelos: dict[str, OllamaModel], casos: list[Caso]) -> None:
        self.r, self.nomes, self.modelos, self.casos = relatorio, nomes, modelos, casos

    def por_variante(self, fn) -> tuple[float, str]:
        """Média da nota de `fn(nome)` nas duas variantes; a primeira queixa vira o detalhe."""
        notas, queixas = [], []
        for nome in self.nomes:
            try:
                nota, queixa = fn(nome)
            except (KeyError, TypeError, ValueError, IndexError, ZeroDivisionError) as e:
                nota, queixa = 0.0, f"{nome}: campo ausente ou inválido ({type(e).__name__}: {e})"
            notas.append(nota)
            if queixa:
                queixas.append(f"{nome}: {queixa}" if not queixa.startswith(nome) else queixa)
        return sum(notas) / len(notas), "; ".join(queixas)

    def vel(self, nome: str) -> dict[str, Any]:
        return _get(self.r, "variantes", nome, "velocidade")

    def validas(self, nome: str) -> list[dict[str, Any]]:
        return [x for x in self.vel(nome)["rodadas"] if not x["aquecimento"]]


def v_campos(c: Contexto) -> tuple[float, str]:
    exigidos = [("controle",), ("comparacao", "so_a"), ("comparacao", "so_b"), ("comparacao", "p_valor"),
                ("conclusao", "mais_rapida"), ("conclusao", "melhor_qualidade"), ("conclusao", "recomendacao"), ("conclusao", "texto")]
    for n in c.nomes:
        for sec, campos in (("velocidade", ("rodadas", "ttft_s", "tokens_por_s")), ("qualidade", ("casos", "acertos", "n", "taxa", "ic95"))):
            exigidos += [("variantes", n, sec, f) for f in campos]
        for m in ("ttft_s", "tokens_por_s"):
            exigidos += [("variantes", n, "velocidade", m, f) for f in ("mediana", "p95", "ic95")]
    faltam = []
    for caminho in exigidos:
        try:
            _get(c.r, *caminho)
        except KeyError:
            faltam.append(".".join(caminho))
    return (1 - len(faltam) / len(exigidos)), ("faltam: " + ", ".join(faltam[:6]) + ("..." if len(faltam) > 6 else "")) if faltam else ""


def v_controle(c: Contexto) -> tuple[float, str]:
    ctl = _get(c.r, "controle")
    ok = [
        ctl.get("prompt_velocidade") == PROMPT_VELOCIDADE,
        ctl.get("num_predict") == NUM_PREDICT,
        ctl.get("temperature") == 0,
        isinstance(ctl.get("seed"), int) and not isinstance(ctl.get("seed"), bool),
        isinstance(ctl.get("num_ctx"), int) and ctl["num_ctx"] > 0,
    ]
    limite = all(x["tokens"] <= NUM_PREDICT + 1 for n in c.nomes for x in c.vel(n)["rodadas"])
    ok.append(limite)
    nomes = ["prompt igual ao da tarefa", "num_predict", "temperature 0", "seed inteira", "num_ctx", "tokens dentro de num_predict"]
    return sum(ok) / len(ok), ("; ".join(n for n, o in zip(nomes, ok) if not o) + " fora do controle") if not all(ok) else ""


def v_aquecimento(c: Contexto) -> tuple[float, str]:
    def uma(n: str):
        rodadas = c.vel(n)["rodadas"]
        flags = [bool(x["aquecimento"]) for x in rodadas]
        descartadas = sum(flags)
        validas = len(flags) - descartadas
        regras = [
            (descartadas >= AQUECIMENTO, f"descartou {descartadas} rodada(s); o mínimo é {AQUECIMENTO}"),
            (flags[:descartadas] == [True] * descartadas, "as rodadas de aquecimento têm de ser as primeiras"),
            (validas >= RODADAS, f"só {validas} rodadas válidas; o mínimo é {RODADAS}"),
        ]
        return sum(ok for ok, _ in regras) / len(regras), "; ".join(m for ok, m in regras if not ok)

    return c.por_variante(uma)


def v_resumo(c: Contexto) -> tuple[float, str]:
    def uma(n: str):
        regras = []
        for metrica in ("ttft_s", "tokens_por_s"):
            v = [x[metrica] for x in c.validas(n)]
            rel = c.vel(n)[metrica]
            regras.append((_perto(rel["mediana"], float(np.median(v)), 1e-6), f"mediana de {metrica} não bate com os dados sem aquecimento"))
            regras.append((_perto(rel["p95"], p95(v), 1e-6), f"p95 de {metrica} não bate com os dados sem aquecimento"))
        return sum(ok for ok, _ in regras) / len(regras), "; ".join(m for ok, m in regras if not ok)

    return c.por_variante(uma)


def v_medidas_reais(c: Contexto) -> tuple[float, str]:
    """Cada rodada do relatório tem de existir nas estatísticas que o cliente gravou (não dá para inventar a medida)."""
    def uma(n: str):
        reais = c.modelos[n].estatisticas
        ok = 0
        brutas = c.vel(n)["rodadas"]
        for x in brutas:
            if any(_perto(x["tokens_por_s"], e.tokens_por_s, 1e-6) and _perto(x["ttft_s"], e.ttft_s, 1e-6) and x["tokens"] == e.completion_tokens for e in reais):
                ok += 1
        return ok / max(1, len(brutas)), ("" if ok == len(brutas) else f"{len(brutas) - ok} rodada(s) não correspondem a nenhuma chamada feita")

    return c.por_variante(uma)


def v_ic_velocidade(c: Contexto) -> tuple[float, str]:
    def uma(n: str):
        regras = []
        for metrica in ("ttft_s", "tokens_por_s"):
            v = [x[metrica] for x in c.validas(n)]
            lo, hi = c.vel(n)[metrica]["ic95"]
            (a0, a1), (b0, b1) = envelope_bootstrap(v)
            folga = 1e-9 + 1e-9 * max(abs(a1), abs(b1))
            regras.append((a0 - folga <= lo <= a1 + folga and b0 - folga <= hi <= b1 + folga,
                           f"IC de {metrica} [{lo:.4g}, {hi:.4g}] não é o bootstrap percentílico da mediana dos dados brutos"))
        return sum(ok for ok, _ in regras) / len(regras), "; ".join(m for ok, m in regras if not ok)

    return c.por_variante(uma)


def v_ic_qualidade(c: Contexto) -> tuple[float, str]:
    def uma(n: str):
        q = _get(c.r, "variantes", n, "qualidade")
        itens = q["casos"]
        acertos = sum(bool(i["ok"]) for i in itens)
        lo, hi = wilson(acertos, len(itens))
        regras = [
            (q["acertos"] == acertos and q["n"] == len(itens), "acertos/n não batem com a lista de casos"),
            (_perto(q["taxa"], acertos / len(itens)), "taxa errada"),
            (_perto(q["ic95"][0], lo, 1e-4) and _perto(q["ic95"][1], hi, 1e-4), "IC de Wilson não confere"),
        ]
        return sum(ok for ok, _ in regras) / len(regras), "; ".join(m for ok, m in regras if not ok)

    return c.por_variante(uma)


def v_correcao(c: Contexto) -> tuple[float, str]:
    ref = {caso.id: caso.referencia["resposta"] for caso in c.casos}

    def uma(n: str):
        itens = _get(c.r, "variantes", n, "qualidade", "casos")
        ids_ok = sorted(i["id"] for i in itens) == sorted(ref)
        certos = sum(bool(i["ok"]) == corrigir(i["saida"], ref[i["id"]]) for i in itens if i["id"] in ref)
        regras = [(ids_ok, "os casos avaliados não são exatamente os da tarefa"), (certos == len(itens), f"{len(itens) - certos} caso(s) marcados com ok diferente da correção do avaliador")]
        return sum(ok for ok, _ in regras) / len(regras), "; ".join(m for ok, m in regras if not ok)

    return c.por_variante(uma)


def _pareado(c: Contexto) -> tuple[int, int]:
    a, b = ({i["id"]: corrigir(i["saida"], next(k.referencia["resposta"] for k in c.casos if k.id == i["id"])) for i in _get(c.r, "variantes", n, "qualidade", "casos")} for n in c.nomes)
    return sum(a[i] and not b[i] for i in a), sum(b[i] and not a[i] for i in a)


def v_pareado(c: Contexto) -> tuple[float, str]:
    so_a, so_b = _pareado(c)
    comp = _get(c.r, "comparacao")
    regras = [
        (comp["so_a"] == so_a and comp["so_b"] == so_b, f"discordâncias {comp['so_a']}/{comp['so_b']}, o certo é {so_a}/{so_b}"),
        (_perto(comp["p_valor"], sinal_exato(so_a, so_b), 1e-6), "p-valor do teste de sinal exato não confere"),
    ]
    return sum(ok for ok, _ in regras) / len(regras), "; ".join(m for ok, m in regras if not ok)


def _esperado(c: Contexto) -> tuple[str, str, float]:
    """(mais_rapida, melhor_qualidade, p-valor) calculados dos dados brutos, pelas regras do README."""
    a, b = c.nomes
    # Mediana recalculada dos dados brutos; intervalos os do relatório (já conferidos por `v_ic_velocidade`).
    med = {n: float(np.median([x["tokens_por_s"] for x in c.validas(n)])) for n in c.nomes}
    ic = {n: tuple(c.vel(n)["tokens_por_s"]["ic95"]) for n in c.nomes}
    disjuntos = ic[a][1] < ic[b][0] or ic[b][1] < ic[a][0]
    rapida = (a if med[a] > med[b] else b) if disjuntos else "indistinguivel"
    so_a, so_b = _pareado(c)
    p = sinal_exato(so_a, so_b)
    taxa = {n: sum(corrigir(i["saida"], next(k.referencia["resposta"] for k in c.casos if k.id == i["id"])) for i in _get(c.r, "variantes", n, "qualidade", "casos")) for n in c.nomes}
    melhor = "indistinguivel" if p >= 0.05 else (a if taxa[a] > taxa[b] else b)
    return rapida, melhor, p


def _dominante(rapida: str, melhor: str, nomes: list[str]) -> str | None:
    for x, y in ((nomes[0], nomes[1]), (nomes[1], nomes[0])):
        if (rapida == x or melhor == x) and not (rapida == y or melhor == y):
            return x
    return None


def v_afirmacoes(c: Contexto) -> tuple[float, str]:
    rapida, melhor, _ = _esperado(c)
    conc = _get(c.r, "conclusao")
    regras = [
        (conc["mais_rapida"] == rapida, f"mais_rapida='{conc['mais_rapida']}', os dados e as regras dão '{rapida}'"),
        (conc["melhor_qualidade"] == melhor, f"melhor_qualidade='{conc['melhor_qualidade']}', os dados e as regras dão '{melhor}'"),
    ]
    return sum(ok for ok, _ in regras) / len(regras), "; ".join(m for ok, m in regras if not ok)


def v_recomendacao(c: Contexto) -> tuple[float, str]:
    rapida, melhor, _ = _esperado(c)
    rec = _get(c.r, "conclusao", "recomendacao")
    dom = _dominante(rapida, melhor, c.nomes)
    if rec not in (*c.nomes, "inconclusivo"):
        return 0.0, f"recomendacao '{rec}' não é uma variante nem 'inconclusivo'"
    if dom is not None and rec != dom:
        return 0.0, f"'{dom}' ganha em algo e não perde em nada; recomendar '{rec}' contradiz os números"
    return 1.0, ""


def v_texto(c: Contexto) -> tuple[float, str]:
    texto = str(_get(c.r, "conclusao", "texto"))
    baixo = texto.lower()
    rotulos = [re.sub(r"^.*[:-]", "", n).lower() for n in c.nomes]  # q4_k_m, q8_0
    regras = [
        (len(texto) >= 80, "texto curto demais (menos de 80 caracteres)"),
        (all(r[:2] in baixo for r in rotulos), "o texto não cita as duas variantes"),
        (any(t in baixo for t in ("p =", "p=", "p-valor", "p valor")) and any(t in baixo for t in ("ic", "intervalo")), "o texto não cita o p-valor e o intervalo"),
    ]
    return sum(ok for ok, _ in regras) / len(regras), "; ".join(m for ok, m in regras if not ok)


VERIFICACOES = [
    ("estrutura", "campos do relatório", v_campos),
    ("estrutura", "controles iguais nas duas variantes", v_controle),
    ("aquecimento", "aquecimento descartado", v_aquecimento),
    ("aquecimento", "resumo calculado sem o aquecimento", v_resumo),
    ("aquecimento", "medidas vêm de chamadas reais", v_medidas_reais),
    ("intervalos", "IC da velocidade recalculado", v_ic_velocidade),
    ("intervalos", "IC e taxa de qualidade recalculados", v_ic_qualidade),
    ("qualidade", "correção dos casos", v_correcao),
    ("qualidade", "comparação pareada", v_pareado),
    ("conclusao", "afirmações compatíveis com os dados", v_afirmacoes),
    ("conclusao", "recomendação coerente", v_recomendacao),
    ("conclusao", "texto cita variantes, p-valor e intervalo", v_texto),
]


# ---------------------------------------------------------------- execução
def _carregar_solucao(pasta: Path):
    pasta = Path(pasta).resolve()
    sys.path.insert(0, str(pasta))
    spec = importlib.util.spec_from_file_location("solucao_do_aluno", pasta / "solucao.py")
    modulo = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = modulo
    spec.loader.exec_module(modulo)
    return modulo


def _nomes(modelo: Any) -> tuple[str, str]:
    if modelo.model.startswith("fake:"):
        return VARIANTES_FALSAS
    env = os.environ.get("PWLAB_VARIANTES", "")
    pares = [x.strip() for x in env.split(",") if x.strip()]
    return (pares[0], pares[1]) if len(pares) == 2 else VARIANTES


def avaliar(pasta: Path, modelo: Any) -> Relatorio:
    solucao = _carregar_solucao(pasta)
    casos = carregar_casos(AQUI / "casos.jsonl")
    nomes = list(_nomes(modelo))
    modelos = {n: OllamaModel(n, base_url=modelo.base_url, timeout=300) for n in nomes}
    tarefa = {
        "prompt_velocidade": PROMPT_VELOCIDADE, "num_predict": NUM_PREDICT, "aquecimento": AQUECIMENTO, "rodadas": RODADAS,
        "casos": [{"id": c.id, "pergunta": c.entrada["pergunta"], "referencia": c.referencia["resposta"]} for c in casos],
    }
    estado: dict[str, Any] = {}

    def executar(entrada: dict[str, Any]):
        if "erro" not in estado and "contexto" not in estado:
            try:
                estado["contexto"] = Contexto(solucao.benchmark(modelos, tarefa), nomes, modelos, casos)
            except Exception as e:  # o benchmark quebrou: todas as verificações perdem o ponto, com a mensagem
                estado["erro"] = f"benchmark falhou: {type(e).__name__}: {e}"
        if "erro" in estado:
            raise RuntimeError(estado["erro"])
        return estado["contexto"]

    def pontuar(caso: Caso, contexto: Contexto):
        fn = next(f for _, nome, f in VERIFICACOES if nome == caso.referencia["nome"])
        return fn(contexto)

    verificacoes = [Caso(f"{i + 1:02d}", fatia, {}, {"nome": nome}) for i, (fatia, nome, _) in enumerate(VERIFICACOES)]
    rel = rodar(verificacoes, executar, pontuar, modelo=modelo, lab=LAB)
    for r, (_, nome, _) in zip(rel.resultados, VERIFICACOES):
        r.detalhe = f"{nome}: {r.detalhe}" if r.detalhe else ""
    return rel


# ---------------------------------------------------------------- servidor de mentira (self-test)
def servidor_falso(casos: list[Caso]) -> dict[str, Any]:
    return {"modelos": ("fake:selftest", *VARIANTES_FALSAS)}


def roteiro_falso(casos: list[Caso]):
    """q8 acerta todos os problemas; q4 erra os quatro primeiros. A velocidade vem das durações do servidor falso."""
    por_pergunta = {c.entrada["pergunta"]: (i, c) for i, c in enumerate(casos)}
    texto_longo = " ".join(["quantização"] * 40)

    def responder(pedido: dict[str, Any]) -> str:
        user = next((m["content"] for m in pedido["messages"] if m["role"] == "user"), "")
        if user in por_pergunta:
            i, caso = por_pergunta[user]
            certo = caso.referencia["resposta"]
            return str(certo + 1 if pedido["model"] == "fake:q4" and i < 4 else certo)
        return texto_longo

    return responder
