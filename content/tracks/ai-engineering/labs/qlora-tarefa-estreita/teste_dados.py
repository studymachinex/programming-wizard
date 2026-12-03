"""Testes dos dados do laboratório (sem GPU, sem Ollama). Rodados por `npm run lab:selftest`.

Provam que o conjunto de teste é honesto: nenhuma cópia ou quase cópia dos chamados de teste está no que o treino pode
ver, as redações e combinações reservadas nunca entram no pool, e a referência separa treino e validação sem vazamento.
"""

from __future__ import annotations

import importlib.util
import json
import random
import sys
from pathlib import Path

AQUI = Path(__file__).parent


def _carregar(nome: str, arquivo: Path):
    spec = importlib.util.spec_from_file_location(nome, arquivo)
    mod = importlib.util.module_from_spec(spec)
    sys.modules[nome] = mod
    spec.loader.exec_module(mod)
    return mod


T = _carregar("tarefa_teste", AQUI / "starter" / "tarefa.py")
sys.path.append(str(AQUI / "starter"))
REF = _carregar("solucao_ref_teste", AQUI / "solucao" / "solucao.py")
CASOS = [json.loads(l) for l in (AQUI / "casos.jsonl").read_text(encoding="utf-8").splitlines() if l.strip()]
TESTE = [c for c in CASOS if c["fatia"] != "regressao"]
POOL = T.gerar_pool()


def test_casos_jsonl_e_deterministico():
    gerado = T.gerar_teste()
    assert [c["entrada"]["texto"] for c in TESTE] == [g["texto"] for g in gerado]
    assert [c["referencia"]["rotulo"] for c in TESTE] == [g["rotulo"] for g in gerado]
    assert T.gerar_pool() == POOL


def test_teste_sem_duplicatas_internas():
    textos = [T.normalizar(c["entrada"]["texto"]) for c in TESTE]
    assert len(set(textos)) == len(textos)


def test_nenhuma_copia_exata_do_teste_no_pool():
    pool = {T.normalizar(e["texto"]) for e in POOL}
    assert not [c["id"] for c in TESTE if T.normalizar(c["entrada"]["texto"]) in pool]


def test_nenhuma_quase_copia_do_teste_no_pool():
    base = [T.shingles(e["texto"]) for e in POOL]
    maior = max(max(T.jaccard(T.shingles(c["entrada"]["texto"]), b) for b in base) for c in TESTE)
    assert maior < 0.5, f"maior similaridade entre um chamado de teste e o pool: {maior:.2f}"


def test_pool_nunca_usa_combinacao_reservada():
    rng = random.Random(1)
    for _ in range(3000):
        tipo = rng.choice(["incidente", "dois_problemas", "solicitacao", "seguranca"])
        c = T.chamado(rng, tipo, False)
        lat = c["latente"]
        assert not T.combinacao_reservada(lat["sub1"], lat["sub2"], lat["escopo"], lat["bloqueio"])


def test_pool_nunca_usa_redacao_reservada():
    reservadas = [f.split("{")[0] for lista in T.SINTOMAS.values() for f in lista[-T.HOLD:]]
    reservadas = [r.strip() for r in reservadas if len(r.strip()) > 12]
    juntos = " ".join(T.normalizar(e["texto"]) for e in POOL)
    achadas = [r for r in reservadas if T.normalizar(r) in juntos]
    assert not achadas, achadas[:3]
    for aberturas in T.ABERTURAS[-T.HOLD_ABERTURAS:] + T.FECHAMENTOS[-T.HOLD_FECHAMENTOS:]:
        assert T.normalizar(aberturas) not in juntos


def test_teste_traz_combinacoes_e_redacoes_novas():
    gerado = T.gerar_teste()
    reservadas = sum(T.combinacao_reservada(g["latente"]["sub1"], g["latente"]["sub2"], g["latente"]["escopo"], g["latente"]["bloqueio"]) for g in gerado)
    assert reservadas / len(gerado) >= 0.4
    assert {c["fatia"] for c in TESTE} == {"incidente", "dois_problemas", "solicitacao", "seguranca"}


def test_prompt_do_base_e_consistente_com_as_regras():
    for texto, rotulo in T.EXEMPLOS_BASE:
        assert T.PADRAO_ROTULO.fullmatch(rotulo)
    assert "SEG, ACE, RED, SFT, EQP" in T.PROMPT_BASE
    for codigo in T.CODIGOS:
        assert codigo in T.PROMPT_BASE


def test_regras_de_rotulagem():
    assert T.rotular("RED-01", None, "unidade", "total", "Natal") == "RED-01 | P1 | PLANTAO"
    assert T.rotular("SEG-02", None, "individual", "total", "Recife") == "SEG-02 | P2 | SOC"
    assert T.rotular("EQP-02", "ACE-01", "equipe", "total", "Campinas") == "ACE-01 | P2 | N2"
    assert T.rotular("SFT-01", None, "unidade", "total", "Natal") == "SFT-01 | P4 | N1-NE"
    assert T.rotular("EQP-03", None, "individual", "parcial", "home office") == "EQP-03 | P4 | CAMPO-SP"


def test_referencia_divide_sem_vazamento_e_sem_tocar_no_teste():
    treino, val = REF.dividir(POOL, semente=0)
    assert 0.08 <= len(val) / len(POOL) <= 0.25
    assert REF.contaminados(treino, val) == []
    teste_como_exemplos = [{"texto": c["entrada"]["texto"], "rotulo": c["referencia"]["rotulo"]} for c in TESTE]
    assert REF.contaminados(treino, teste_como_exemplos) == []
    assert REF.contaminados(treino + val, teste_como_exemplos) == []


def test_divisao_ingenua_aleatoria_vazaria():
    """O motivo de `dividir` agrupar quase cópias: um sorteio simples deixa quase cópias dos dois lados."""
    rng = random.Random(0)
    idx = list(range(len(POOL)))
    rng.shuffle(idx)
    corte = int(len(POOL) * 0.15)
    val = [POOL[i] for i in idx[:corte]]
    treino = [POOL[i] for i in idx[corte:]]
    assert len(REF.contaminados(treino, val)) > 0
