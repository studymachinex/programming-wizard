"""Avaliação do QLoRA numa tarefa estreita: dados, treino, ganho pareado sobre o base, formato, regressão e conclusão.

Roda no Python dos exercícios (sem torch, sem GPU). Três tipos de verificação, cada uma uma nota de 0 a 1:

- puras: chama as funções do aluno (`dividir`, `contaminados`, `montar_exemplo`, `config_*`, `comparar`, `concluir`)
  com dados construídos aqui e confere o resultado;
- artefatos: lê o que o treino e a exportação gravaram em `saida/` e os dados em `dados/`;
- modelos: pergunta aos DOIS modelos do Ollama (`pw-chamados-base` com o melhor prompt, e `pw-chamados-ajustado` com
  o prompt curto) os 120 chamados do teste e as 12 perguntas gerais, e mede o ganho pareado.

Contra o servidor falso (self-test) o treino não existe: os artefatos são sintetizados e só o encanamento é provado.
"""

from __future__ import annotations

import hashlib
import importlib.util
import json
import math
import random
import sys
import urllib.request
from pathlib import Path
from typing import Any

from pwai import Message
from pwlab import Caso, OllamaModel, Relatorio, carregar_casos, rodar

AQUI = Path(__file__).parent
LAB = "qlora-tarefa-estreita"
AQUECER_MODELO_PADRAO = False  # este laboratório avalia modelos criados pelo aluno, não o modelo de chat padrão
BASE_FALSO, AJUSTADO_FALSO = "fake:base", "fake:ajustado"
REPO = "Qwen/Qwen3-0.6B"
REVISAO = "c1899de289a04d12100db370d81485cdf75e47ca"
LIMIAR_QUASE_COPIA = 0.5

# Escalas das notas contínuas (calibradas em 02/12/2026; ver o README).
ACERTO_ZERO, ACERTO_CHEIO = 0.30, 0.65  # acerto do ajustado: 0 em <=0,30, 1 em >=0,65 (calibrado: referência 64-72%, base com bom prompt 2,5%)
GANHO_CHEIO = 0.35  # ganho sobre o base (pontos de acerto): nota 1 a partir daqui


def _carregar(nome: str, arquivo: Path) -> Any:
    spec = importlib.util.spec_from_file_location(nome, arquivo)
    modulo = importlib.util.module_from_spec(spec)
    sys.modules[nome] = modulo
    spec.loader.exec_module(modulo)
    return modulo


# A tarefa canônica (a do starter): o avaliador nunca usa a cópia que o aluno tem no workspace.
T = _carregar("tarefa_canonica", AQUI / "starter" / "tarefa.py")


# ------------------------------------------------------------------------------------------------ estatística
def wilson(acertos: int, n: int, z: float = 1.96) -> tuple[float, float]:
    p = acertos / n
    centro = (p + z * z / (2 * n)) / (1 + z * z / n)
    meia = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / (1 + z * z / n)
    return max(0.0, centro - meia), min(1.0, centro + meia)


def sinal_exato(so_a: int, so_b: int) -> float:
    m, k = so_a + so_b, min(so_a, so_b)
    return 1.0 if m == 0 else min(1.0, 2 * sum(math.comb(m, i) for i in range(k + 1)) / 2**m)


def _rampa(x: float, zero: float, cheio: float) -> float:
    return min(1.0, max(0.0, (x - zero) / (cheio - zero)))


def _perto(a: Any, b: float, tol: float = 1e-6) -> bool:
    return isinstance(a, (int, float)) and not isinstance(a, bool) and math.isclose(float(a), b, rel_tol=1e-6, abs_tol=tol)


def _frac(oks: list[bool], msgs: list[str]) -> tuple[float, str]:
    return sum(bool(o) for o in oks) / len(oks), "; ".join(m for ok, m in zip(oks, msgs) if not ok)


def maior_similaridade(texto: str, conjuntos: list[set]) -> float:
    s = T.shingles(texto)
    return max((T.jaccard(s, c) for c in conjuntos), default=0.0)


# ------------------------------------------------------------------------------------------------ dados de verificação
def _pool_sintetico() -> list[dict[str, Any]]:
    """Chamados novos (semente própria do avaliador) com muitas quase cópias e algumas cópias exatas."""
    pool = T.gerar_pool(semente=424242, n=240, frac_variantes=0.4)
    rng = random.Random(5)
    for e in rng.sample(pool, 12):  # cópias exatas com espaços e caixa diferentes
        pool.append({"id": e["id"] + "x", "texto": "  " + e["texto"].upper() + " ", "rotulo": e["rotulo"]})
    rng.shuffle(pool)
    return pool


def _vazamentos(treino: list[dict], validacao: list[dict]) -> int:
    base = [T.shingles(e["texto"]) for e in treino]
    return sum(maior_similaridade(e["texto"], base) >= LIMIAR_QUASE_COPIA for e in validacao)


class Contexto:
    def __init__(self, solucao: Any, pasta: Path, falso: bool, modelo: OllamaModel, casos: list[Caso]) -> None:
        self.solucao, self.pasta, self.falso, self.modelo = solucao, pasta, falso, modelo
        self.teste = [c for c in casos if c.fatia != "regressao"]
        self.gerais = [c for c in casos if c.fatia == "regressao"]
        self.pool = _pool_sintetico()
        self._saidas: dict[str, Any] | None = None
        self._arte: dict[str, Any] | None = None

    # ---- artefatos do treino
    def artefatos(self) -> dict[str, Any]:
        if self._arte is None:
            self._arte = self._artefatos_falsos() if self.falso else self._artefatos_reais()
        return self._arte

    def _artefatos_reais(self) -> dict[str, Any]:
        saida = self.pasta / "saida"
        lido: dict[str, Any] = {}
        for nome in ("treino", "exportacao"):
            arq = saida / f"{nome}.json"
            try:
                lido[nome] = json.loads(arq.read_text(encoding="utf-8")) if arq.exists() else None
            except ValueError:
                lido[nome] = None
        dados = {}
        for nome in ("treino", "validacao"):
            arq = saida / "dados" / f"{nome}.jsonl"
            dados[nome] = [json.loads(l) for l in arq.read_text(encoding="utf-8").splitlines() if l.strip()] if arq.exists() else None
        return {**lido, "dados": dados}

    def _artefatos_falsos(self) -> dict[str, Any]:
        """Self-test: sem treino de verdade. A configuração e a divisão vêm do código do aluno (se ele não existe, as
        verificações perdem o ponto); o resto é sintetizado. Isto prova o encanamento, não um treino."""
        s = self.solucao
        treino_d, val_d = s.dividir(self.pool, semente=0)
        cfg_q, cfg_l = s.config_quantizacao(), s.config_lora()
        hist = [{"passo": 0, "val_loss": 2.1}] + [{"passo": i, "loss": 1.5 / i, **({"val_loss": 1.6 / i} if i % 25 == 0 else {})} for i in range(1, 101)]
        treino = {
            "modelo": REPO, "revisao": REVISAO, "semente": 0, "n_treino": len(treino_d), "n_validacao": len(val_d),
            "config_quantizacao": cfg_q, "config_lora": cfg_l, "parametros_treinaveis": 10_000_000, "parametros_total": 400_000_000,
            "loss_inicial": 1.5, "loss_final": 0.015, "val_loss_inicial": 2.1, "val_loss_final": 0.016, "historico": hist,
            "pico_memoria_reservada_mb": 3000, "adaptador_sha256": "a" * 64,
            "dados_treino_sha256": hashlib.sha256("\n".join(e["texto"] for e in treino_d).encode()).hexdigest(),
        }
        exportacao = {"ollama_base": BASE_FALSO, "ollama_ajustado": AJUSTADO_FALSO, "digest_base": "fake", "digest_ajustado": "fake",
                      "adaptador_sha256": "a" * 64, "treino_adaptador_sha256": "a" * 64}
        return {"treino": treino, "exportacao": exportacao, "dados": {"treino": treino_d, "validacao": val_d}}

    def nomes_modelos(self) -> tuple[str, str]:
        if self.falso:
            return BASE_FALSO, AJUSTADO_FALSO
        exp = self.artefatos().get("exportacao")
        if not exp:
            raise RuntimeError("não achei saida/exportacao.json: rode `exportar.py` (depois de `treinar.py`) antes de avaliar")
        return exp["ollama_base"], exp["ollama_ajustado"]

    # ---- inferência nos dois modelos (feita uma vez)
    def saidas(self) -> dict[str, Any]:
        if self._saidas is None:
            nb, na = self.nomes_modelos()
            if not self.falso:
                _exigir_modelos(self.modelo.base_url, (nb, na))
            base = OllamaModel(nb, base_url=self.modelo.base_url, timeout=300)
            aj = OllamaModel(na, base_url=self.modelo.base_url, timeout=300)

            def perguntar(m: OllamaModel, msgs: list[dict[str, str]], limite: int) -> str:
                return m.chat([Message(x["role"], x["content"]) for x in msgs], max_tokens=limite).message.content

            textos = [c.entrada["texto"] for c in self.teste]
            sb = [perguntar(base, T.mensagens_base(t), 40) for t in textos]
            tokens_base = base.prompt_tokens / max(1, len(textos))
            sa = [perguntar(aj, T.mensagens_ajustado(t), 40) for t in textos]
            tokens_aj = aj.prompt_tokens / max(1, len(textos))
            gb = [perguntar(base, [{"role": "user", "content": c.entrada["pergunta"]}], 60) for c in self.gerais]
            ga = [perguntar(aj, [{"role": "user", "content": c.entrada["pergunta"]}], 60) for c in self.gerais]
            self._saidas = {"base": sb, "ajustado": sa, "gerais_base": gb, "gerais_ajustado": ga, "tokens_base": tokens_base, "tokens_ajustado": tokens_aj}
        return self._saidas

    def gabarito(self) -> list[str]:
        return [c.referencia["rotulo"] for c in self.teste]

    def acertos(self, chave: str) -> list[bool]:
        return [T.extrair_rotulo(s) == g for s, g in zip(self.saidas()[chave], self.gabarito())]

    def acerto_por_campo(self, chave: str) -> dict[str, float]:
        """Acerto do código, da prioridade e da fila separadamente (explica por que o rótulo inteiro é tão baixo)."""
        n = len(self.teste)
        cont = {"codigo": 0, "prioridade": 0, "fila": 0}
        for s, g in zip(self.saidas()[chave], self.gabarito()):
            p, e = T.campos(T.extrair_rotulo(s)) or ("", "", ""), T.campos(g)
            for i, nome in enumerate(cont):
                cont[nome] += p[i] == e[i]
        return {k: v / n for k, v in cont.items()}

    def regressao(self) -> dict[str, int]:
        s = self.saidas()
        regrediu = sum(
            T.acerta_geral(b, c.referencia["aceitas"]) and not T.acerta_geral(a, c.referencia["aceitas"])
            for b, a, c in zip(s["gerais_base"], s["gerais_ajustado"], self.gerais)
        )
        return {"n": len(self.gerais), "regrediu": regrediu}

    def comparacao_canonica(self) -> dict[str, Any]:
        ok_b, ok_a = self.acertos("base"), self.acertos("ajustado")
        n = len(ok_b)
        so_b = sum(b and not a for b, a in zip(ok_b, ok_a))
        so_a = sum(a and not b for b, a in zip(ok_b, ok_a))
        return {"n": n, "acerto_base": sum(ok_b) / n, "acerto_ajustado": sum(ok_a) / n, "ic95_base": wilson(sum(ok_b), n),
                "ic95_ajustado": wilson(sum(ok_a), n), "so_base": so_b, "so_ajustado": so_a, "delta": (sum(ok_a) - sum(ok_b)) / n, "p_valor": sinal_exato(so_b, so_a)}


def _exigir_modelos(base_url: str, nomes: tuple[str, ...]) -> None:
    with urllib.request.urlopen(base_url.rstrip("/") + "/api/tags", timeout=20) as r:
        existentes = {m["name"] for m in json.load(r)["models"]}
    faltam = [n for n in nomes if n not in existentes and f"{n}:latest" not in existentes]
    if faltam:
        raise RuntimeError(f"o Ollama não tem o modelo {', '.join(faltam)}: rode `exportar.py` para registrá-lo")


def _ollama_json(base_url: str, caminho: str, corpo: dict | None = None) -> dict:
    req = urllib.request.Request(base_url.rstrip("/") + caminho, data=json.dumps(corpo).encode() if corpo is not None else None,
                                 headers={"Content-Type": "application/json"}, method="POST" if corpo is not None else "GET")
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.load(r)


# ------------------------------------------------------------------------------------------------ verificações: dados
def v_sem_vazamento(c: Contexto) -> tuple[float, str]:
    treino, val = c.solucao.dividir(c.pool, semente=1)
    n = _vazamentos(treino, val)
    if not val or not treino:
        return 0.0, "a validação ou o treino ficou vazio"
    return (1.0, "") if n == 0 else (0.0, f"{n} de {len(val)} exemplos de validação são cópia ou quase cópia de exemplos de treino")


def v_particao(c: Contexto) -> tuple[float, str]:
    treino, val = c.solucao.dividir(c.pool, semente=1, frac_validacao=0.15)
    ids = lambda xs: [e["id"] for e in xs]
    todos = sorted(e["id"] for e in c.pool)
    frac = len(val) / len(c.pool)
    return _frac(
        [sorted(ids(treino) + ids(val)) == todos, abs(frac - 0.15) <= 0.08],
        ["os exemplos de treino e validação não formam uma partição do conjunto (perdeu, repetiu ou inventou)", f"a validação tem {frac:.0%} dos exemplos; o pedido era ~15%"],
    )


def v_deterministica(c: Contexto) -> tuple[float, str]:
    _, v1 = c.solucao.dividir(c.pool, semente=3)
    embaralhado = list(c.pool)
    random.Random(9).shuffle(embaralhado)
    _, v2 = c.solucao.dividir(embaralhado, semente=3)
    _, v3 = c.solucao.dividir(c.pool, semente=4)
    mesmo = {e["id"] for e in v1} == {e["id"] for e in v2}
    return _frac([mesmo, {e["id"] for e in v1} != {e["id"] for e in v3}],
                 ["a divisão muda quando a ordem dos exemplos muda (deveria depender só do conteúdo e da semente)", "sementes diferentes deram a mesma validação"])


def v_contaminados(c: Contexto) -> tuple[float, str]:
    rng = random.Random(11)
    pool = c.pool
    treino = pool[:80]
    base = [T.shingles(e["texto"]) for e in treino]
    limpos = [e for e in pool[80:] if maior_similaridade(e["texto"], base) < 0.35][:25]
    sujos = [{"id": f"s{i}", "texto": T.variante(rng, e["texto"]), "rotulo": e["rotulo"]} for i, e in enumerate(rng.sample(treino, 10))]
    sujos += [{"id": "exato", "texto": treino[0]["texto"], "rotulo": treino[0]["rotulo"]}, {"id": "caixa", "texto": treino[1]["texto"].upper() + "!!", "rotulo": treino[1]["rotulo"]}]
    val = limpos + sujos
    esperado = set(range(len(limpos), len(val)))
    obtido = set(c.solucao.contaminados(treino, val))
    if obtido == esperado:
        return 1.0, ""
    tp = len(obtido & esperado)
    prec, rec = tp / len(obtido) if obtido else 0.0, tp / len(esperado)
    f1 = 2 * prec * rec / (prec + rec) if prec + rec else 0.0
    return f1 * 0.9, f"achou {tp} de {len(esperado)} contaminados e acusou {len(obtido - esperado)} limpos"


def _casos_mascara() -> list[tuple[list[int], list[int], int]]:
    rng = random.Random(8)
    casos = [([5], [6], 99), ([1, 2, 3], [4, 5], 151645)]
    for _ in range(4):
        casos.append(([rng.randrange(10, 1000) for _ in range(rng.randrange(4, 40))], [rng.randrange(10, 1000) for _ in range(rng.randrange(2, 12))], 151645))
    return casos


def v_mascara_prompt(c: Contexto) -> tuple[float, str]:
    oks, msg = 0, ""
    for p, r, fim in _casos_mascara():
        pc, rc = list(p), list(r)
        ex = c.solucao.montar_exemplo(p, r, fim)
        bom = (
            isinstance(ex, dict) and {"input_ids", "labels", "attention_mask"} <= set(ex)
            and len(ex["labels"]) == len(ex["input_ids"]) == len(ex["attention_mask"])
            and all(x == -100 for x in ex["labels"][: len(p)]) and all(x != -100 for x in ex["labels"][len(p):])
            and (p, r) == (pc, rc)
        )
        oks += bool(bom)
        if not bom and not msg:
            msg = f"com prompt de {len(p)} tokens e resposta de {len(r)}: a máscara do prompt ou os tamanhos estão errados"
    return oks / len(_casos_mascara()), msg


def v_mascara_alvo(c: Contexto) -> tuple[float, str]:
    oks, msg = 0, ""
    for p, r, fim in _casos_mascara():
        ex = c.solucao.montar_exemplo(p, r, fim)
        bom = ex["input_ids"] == p + r + [fim] and ex["labels"][len(p):] == r + [fim] and all(m == 1 for m in ex["attention_mask"])
        oks += bool(bom)
        if not bom and not msg:
            msg = "input_ids deve ser prompt + resposta + fim de turno, e os rótulos da resposta e do fim de turno devem ser os próprios ids"
    return oks / len(_casos_mascara()), msg


def v_config_quantizacao(c: Contexto) -> tuple[float, str]:
    q = c.solucao.config_quantizacao()
    return _frac(
        [q.get("load_in_4bit") is True, q.get("bnb_4bit_quant_type") == "nf4", q.get("bnb_4bit_use_double_quant") is True, q.get("bnb_4bit_compute_dtype") in ("bfloat16", "float16")],
        ["a base tem de ser carregada em 4 bits (load_in_4bit)", "tipo de 4 bits do QLoRA é nf4", "dupla quantização ligada (bnb_4bit_use_double_quant)", "computação em bfloat16 (ou float16)"],
    )


def v_config_lora(c: Contexto) -> tuple[float, str]:
    l = c.solucao.config_lora()
    alvos = set(l.get("target_modules") or [])
    atencao, mlp = {"q_proj", "k_proj", "v_proj", "o_proj"}, {"gate_proj", "up_proj", "down_proj"}
    r = l.get("r")
    regras = [
        isinstance(r, int) and 4 <= r <= 64,
        isinstance(r, int) and isinstance(l.get("lora_alpha"), (int, float)) and r / 2 <= l["lora_alpha"] <= 4 * r,
        isinstance(l.get("lora_dropout"), (int, float)) and 0 <= l["lora_dropout"] <= 0.2,
        bool(alvos) and alvos <= atencao | mlp and {"q_proj", "v_proj"} <= alvos,
        l.get("task_type") == "CAUSAL_LM",
    ]
    msgs = ["r (posto) entre 4 e 64", "lora_alpha entre r/2 e 4r", "lora_dropout entre 0 e 0,2", "target_modules: nomes válidos do Qwen3, ao menos q_proj e v_proj", "task_type CAUSAL_LM"]
    nota, msg = _frac(regras, msgs)
    if nota == 1.0 and alvos != atencao | mlp:
        return 0.9, "funciona, mas só adapta parte das camadas lineares; compare com todas (q,k,v,o,gate,up,down)"
    return nota, msg


# ------------------------------------------------------------------------------------------------ verificações: treino
def v_manifesto(c: Contexto) -> tuple[float, str]:
    t = c.artefatos().get("treino")
    if not t:
        return 0.0, "não achei saida/treino.json: rode `treinar.py`"
    q, frac = t.get("config_quantizacao", {}), t.get("parametros_treinaveis", 0) / max(1, t.get("parametros_total", 1))
    return _frac(
        [t.get("modelo") == REPO and t.get("revisao") == REVISAO, q.get("load_in_4bit") is True and q.get("bnb_4bit_quant_type") == "nf4",
         0 < frac < 0.05, t.get("n_treino", 0) >= 200 and t.get("n_validacao", 0) >= 40, isinstance(t.get("semente"), int)],
        ["o treino não usou o modelo base e a revisão fixados", "o treino não foi em 4 bits NF4", f"parâmetros treináveis: {frac:.1%} (QLoRA treina menos de 5%)",
         f"treinou com {t.get('n_treino')} exemplos e validou com {t.get('n_validacao')} (mínimo 200 e 40)", "semente não registrada"],
    )


def v_aprendeu(c: Contexto) -> tuple[float, str]:
    t = c.artefatos().get("treino")
    if not t:
        return 0.0, "sem saida/treino.json"
    hist = t.get("historico") or []
    vals = [h["val_loss"] for h in hist if "val_loss" in h]
    perdas = [h["loss"] for h in hist if "loss" in h]
    return _frac(
        [len(perdas) >= 20 and perdas[-1] <= 0.5 * perdas[0], len(vals) >= 4, len(vals) >= 2 and vals[-1] < vals[0]],
        ["a perda de treino não caiu pela metade (ou o treino teve menos de 20 passos)", "a perda de validação foi medida menos de 4 vezes", "a perda de validação não melhorou"],
    )


def v_dados_usados(c: Contexto) -> tuple[float, str]:
    arte = c.artefatos()
    d, t = arte["dados"], arte.get("treino")
    if not d.get("treino") or not d.get("validacao"):
        return 0.0, "não achei saida/dados/treino.jsonl e saida/dados/validacao.jsonl: rode `treinar.py`"
    base_treino = [T.shingles(e["texto"]) for e in d["treino"]]
    vazam_val = sum(maior_similaridade(e["texto"], base_treino) >= LIMIAR_QUASE_COPIA for e in d["validacao"])
    vazam_teste = sum(maior_similaridade(x.entrada["texto"], base_treino) >= LIMIAR_QUASE_COPIA for x in c.teste)
    soma = hashlib.sha256("\n".join(e["texto"] for e in d["treino"]).encode()).hexdigest()
    return _frac(
        [vazam_val == 0, vazam_teste == 0, bool(t) and t.get("dados_treino_sha256") == soma],
        [f"{vazam_val} exemplos de validação são quase cópia de treino", f"{vazam_teste} casos do TESTE são quase cópia de exemplos de treino",
         "os dados de treino em saida/dados/ não são os do manifesto (foram alterados depois do treino)"],
    )


def v_exportacao(c: Contexto) -> tuple[float, str]:
    arte = c.artefatos()
    e, t = arte.get("exportacao"), arte.get("treino")
    if not e or not t:
        return 0.0, "não achei saida/exportacao.json: rode `exportar.py`"
    regras = [e["ollama_ajustado"].startswith(("pw-", "fake:")) and e["ollama_base"].startswith(("pw-", "fake:")), e.get("adaptador_sha256") == t.get("adaptador_sha256") == e.get("treino_adaptador_sha256")]
    msgs = ["os modelos avaliados têm de ser os criados por `exportar.py` (prefixo pw-)", "o modelo exportado não vem do adaptador treinado (hash diferente)"]
    if not c.falso:
        tags = {m["name"].removesuffix(":latest"): m["digest"] for m in _ollama_json(c.modelo.base_url, "/api/tags")["models"]}
        regras.append(tags.get(e["ollama_ajustado"]) == e.get("digest_ajustado") and tags.get(e["ollama_base"]) == e.get("digest_base") and e.get("digest_ajustado") != e.get("digest_base"))
        msgs.append("o modelo no Ollama mudou depois da exportação, ou o ajustado é igual ao base")
        try:
            info = [_ollama_json(c.modelo.base_url, "/api/show", {"model": n})["details"] for n in (e["ollama_base"], e["ollama_ajustado"])]
            regras.append(info[0].get("family") == info[1].get("family") == "qwen3" and info[0].get("parameter_size") == info[1].get("parameter_size"))
        except Exception:  # noqa: BLE001
            regras.append(False)
        msgs.append("base e ajustado têm de ser o mesmo modelo (Qwen3 0,6B) exportado do mesmo jeito")
    return _frac(regras, msgs)


def v_memoria(c: Contexto) -> tuple[float, str]:
    t = c.artefatos().get("treino")
    if not t or not t.get("pico_memoria_reservada_mb"):
        return 0.0, "sem medida de memória em saida/treino.json"
    gb = t["pico_memoria_reservada_mb"] / 1024
    if gb <= 6.0:
        return 1.0, ""
    return (0.5, f"pico de {gb:.1f} GB: cabe em 8 GB, mas passou da meta de 6 GB") if gb <= 7.3 else (0.0, f"pico de {gb:.1f} GB não cabe com folga numa GPU de 8 GB")


# ------------------------------------------------------------------------------------------------ verificações: ganho
def _campos(d: dict[str, float]) -> str:
    return "/".join(f"{k} {v:.0%}" for k, v in d.items())


def v_acerto(c: Contexto) -> tuple[float, str]:
    ok = c.acertos("ajustado")
    acc = sum(ok) / len(ok)
    erros = [x.id for x, o in zip(c.teste, ok) if not o][:6]
    return _rampa(acc, ACERTO_ZERO, ACERTO_CHEIO), f"o ajustado acerta {acc:.1%} dos {len(ok)} chamados do teste (nota cheia a partir de {ACERTO_CHEIO:.0%}); por campo {_campos(c.acerto_por_campo('ajustado'))}, o base {_campos(c.acerto_por_campo('base'))}; erros: {', '.join(erros)}"


def v_delta(c: Contexto) -> tuple[float, str]:
    k = c.comparacao_canonica()
    return _rampa(k["delta"], 0.0, GANHO_CHEIO), f"ganho de {k['delta'] * 100:+.1f} pontos sobre o base com o melhor prompt ({k['acerto_base']:.1%} contra {k['acerto_ajustado']:.1%}; nota cheia a partir de +{GANHO_CHEIO * 100:.0f})"


def v_significativo(c: Contexto) -> tuple[float, str]:
    k = c.comparacao_canonica()
    ok = k["delta"] > 0 and k["p_valor"] < 0.05
    return (1.0, "") if ok else (0.0, f"ganho de {k['delta'] * 100:+.1f} pontos com p = {k['p_valor']:.4f} (teste de sinal pareado): sem evidência de ganho")


def v_intervalos(c: Contexto) -> tuple[float, str]:
    k = c.comparacao_canonica()
    ok = k["ic95_ajustado"][0] > k["ic95_base"][1]
    return (1.0, "") if ok else (0.0, f"os intervalos de 95% se tocam: ajustado {k['ic95_ajustado'][0]:.2f}-{k['ic95_ajustado'][1]:.2f}, base {k['ic95_base'][0]:.2f}-{k['ic95_base'][1]:.2f}")


def v_por_tipo(c: Contexto) -> tuple[float, str]:
    ok_b, ok_a = c.acertos("base"), c.acertos("ajustado")
    tipos: dict[str, list[tuple[bool, bool]]] = {}
    for x, b, a in zip(c.teste, ok_b, ok_a):
        tipos.setdefault(x.fatia, []).append((b, a))
    melhor = {t: sum(a for _, a in v) > sum(b for b, _ in v) for t, v in tipos.items()}
    resumo = ", ".join(f"{t} {sum(b for b, _ in v)}->{sum(a for _, a in v)}/{len(v)}" for t, v in sorted(tipos.items()))
    return sum(melhor.values()) / len(melhor), f"acertos base->ajustado por tipo de chamado: {resumo}"


def v_formato(c: Contexto) -> tuple[float, str]:
    sa = c.saidas()["ajustado"]
    frac = sum(T.formato_estrito(s) for s in sa) / len(sa)
    return _rampa(frac, 0.5, 0.97), f"{frac:.1%} das respostas do ajustado têm exatamente o formato CODIGO | Pn | FILA (nota cheia a partir de 97%)"


def v_custo(c: Contexto) -> tuple[float, str]:
    s = c.saidas()
    razao = s["tokens_ajustado"] / max(1.0, s["tokens_base"])
    return (1.0 if razao <= 0.25 else 0.0), f"o ajustado usa {s['tokens_ajustado']:.0f} tokens de prompt por chamado contra {s['tokens_base']:.0f} do base ({razao:.0%})"


def v_regressao(c: Contexto) -> tuple[float, str]:
    r = c.regressao()
    ok = r["regrediu"] / r["n"] <= 0.2
    return (1.0 if ok else 0.0), f"{r['regrediu']} de {r['n']} perguntas gerais que o base acertava o ajustado passou a errar (limite: 20%); mede só um estrago grosseiro"


# ------------------------------------------------------------------------------------------------ verificações: comparação e conclusão
def v_comparar_contas(c: Contexto) -> tuple[float, str]:
    s = c.saidas()
    k = c.comparacao_canonica()
    r = c.solucao.comparar(c.gabarito(), s["base"], s["ajustado"])
    chaves = ("n", "acerto_base", "acerto_ajustado", "so_base", "so_ajustado", "delta")
    oks = [_perto(r.get(ch), float(k[ch])) for ch in chaves]
    return _frac(oks, [f"`{ch}` não bate com o recálculo ({r.get(ch)!r} contra {k[ch]!r})" for ch in chaves])


def v_comparar_inferencia(c: Contexto) -> tuple[float, str]:
    s = c.saidas()
    k = c.comparacao_canonica()
    r = c.solucao.comparar(c.gabarito(), s["base"], s["ajustado"])

    def ic(chave: str, esperado: tuple[float, float]) -> bool:
        v = r.get(chave)
        return isinstance(v, (list, tuple)) and len(v) == 2 and _perto(v[0], esperado[0], 1e-4) and _perto(v[1], esperado[1], 1e-4)

    return _frac([_perto(r.get("p_valor"), k["p_valor"], 1e-6), ic("ic95_base", k["ic95_base"]), ic("ic95_ajustado", k["ic95_ajustado"])],
                 ["p_valor não é o do teste de sinal exato bilateral sobre so_base e so_ajustado", "ic95_base não é o intervalo de Wilson", "ic95_ajustado não é o intervalo de Wilson"])


def _regra(delta: float, p: float, regrediu: int, n: int) -> str:
    if regrediu / n > 0.2:
        return "nao_promover"
    if delta >= 0.10 and p < 0.05:
        return "promover"
    if delta <= -0.10 and p < 0.05:
        return "nao_promover"
    return "inconclusivo"


def _comp(delta: float, p: float) -> dict[str, Any]:
    return {"n": 120, "acerto_base": 0.5, "acerto_ajustado": round(0.5 + delta, 4), "ic95_base": [0.4, 0.6], "ic95_ajustado": [0.5, 0.7], "so_base": 5, "so_ajustado": 30, "delta": delta, "p_valor": p}


def v_concluir_real(c: Contexto) -> tuple[float, str]:
    k, r = c.comparacao_canonica(), c.regressao()
    esperado = _regra(k["delta"], k["p_valor"], r["regrediu"], r["n"])
    obtido = c.solucao.concluir(k, r).get("decisao")
    return (1.0, "") if obtido == esperado else (0.0, f"decisão '{obtido}'; pela regra do README e pelos números, o certo é '{esperado}'")


def v_concluir_regra(c: Contexto) -> tuple[float, str]:
    casos = [(_comp(0.30, 0.0001), {"n": 12, "regrediu": 0}, "promover"), (_comp(0.04, 0.45), {"n": 12, "regrediu": 0}, "inconclusivo"),
             (_comp(0.30, 0.0001), {"n": 12, "regrediu": 5}, "nao_promover"), (_comp(-0.20, 0.001), {"n": 12, "regrediu": 1}, "nao_promover"),
             (_comp(0.12, 0.2), {"n": 12, "regrediu": 0}, "inconclusivo")]
    oks, msgs = [], []
    for comp, reg, esperado in casos:
        obtido = c.solucao.concluir(comp, reg).get("decisao")
        oks.append(obtido == esperado)
        msgs.append(f"com delta {comp['delta']:+.2f}, p {comp['p_valor']} e {reg['regrediu']}/12 regressões, o certo é '{esperado}' (veio '{obtido}')")
    return _frac(oks, msgs)


def v_concluir_texto(c: Contexto) -> tuple[float, str]:
    k, r = c.comparacao_canonica(), c.regressao()
    texto = str(c.solucao.concluir(k, r).get("texto", ""))

    def cita(x: float) -> bool:
        formas = {f"{x * 100:.1f}", f"{x * 100:.0f}", f"{x:.3f}", f"{x:.2f}"}
        return any(f in texto or f.replace(".", ",") in texto for f in formas)

    baixo = texto.lower()
    return _frac(
        [len(texto) >= 80, cita(k["acerto_ajustado"]) and cita(k["acerto_base"]), "p =" in baixo or "p=" in baixo or "p-valor" in baixo or "p valor" in baixo, "prompt" in baixo],
        ["texto curto demais (menos de 80 caracteres)", "o texto não cita os dois acertos", "o texto não cita o p-valor", "o texto não diz que o base usou o melhor prompt (a comparação justa)"],
    )


VERIFICACOES = [
    ("dados", "divisão sem vazamento", v_sem_vazamento),
    ("dados", "partição e proporção", v_particao),
    ("dados", "divisão determinística", v_deterministica),
    ("dados", "detecção de contaminação", v_contaminados),
    ("dados", "máscara do prompt nos rótulos", v_mascara_prompt),
    ("dados", "alvo: resposta e fim de turno", v_mascara_alvo),
    ("dados", "configuração da quantização", v_config_quantizacao),
    ("dados", "configuração do LoRA", v_config_lora),
    ("treino", "manifesto do treino", v_manifesto),
    ("treino", "a perda aprendeu e foi validada", v_aprendeu),
    ("treino", "dados usados sem vazamento", v_dados_usados),
    ("treino", "exportação rastreável", v_exportacao),
    ("treino", "cabe numa GPU de 8 GB", v_memoria),
    ("ganho", "acerto do ajustado no teste", v_acerto),
    ("ganho", "ganho sobre o base com o melhor prompt", v_delta),
    ("ganho", "ganho significativo", v_significativo),
    ("ganho", "intervalos separados", v_intervalos),
    ("ganho", "ganho em cada tipo de chamado", v_por_tipo),
    ("formato", "formato estrito da saída", v_formato),
    ("custo", "prompt curto", v_custo),
    ("regressao", "perguntas gerais", v_regressao),
    ("comparacao", "contas da comparação pareada", v_comparar_contas),
    ("comparacao", "p-valor e intervalos", v_comparar_inferencia),
    ("conclusao", "decisão pela regra nos números reais", v_concluir_real),
    ("conclusao", "decisão pela regra em casos conhecidos", v_concluir_regra),
    ("conclusao", "texto com os números", v_concluir_texto),
]


# ------------------------------------------------------------------------------------------------ execução
def _carregar_solucao(pasta: Path):
    pasta = Path(pasta).resolve()
    sys.path.insert(0, str(pasta))
    if str(AQUI / "starter") not in sys.path:  # a referência não tem cópia própria de tarefa.py e apoio_treino.py
        sys.path.append(str(AQUI / "starter"))
    sys.modules.pop("tarefa", None)
    return _carregar("solucao_do_aluno", pasta / "solucao.py")


def avaliar(pasta: Path, modelo: Any) -> Relatorio:
    solucao = _carregar_solucao(pasta)
    casos = carregar_casos(AQUI / "casos.jsonl")
    falso = modelo.model.startswith("fake:")
    ctx = Contexto(solucao, Path(pasta), falso, modelo, casos)

    def executar(entrada: dict[str, Any]) -> Contexto:
        return ctx

    def pontuar(caso: Caso, contexto: Contexto):
        fn = next(f for _, nome, f in VERIFICACOES if nome == caso.referencia["nome"])
        return fn(contexto)

    verificacoes = [Caso(f"{i + 1:02d}", fatia, {}, {"nome": nome}) for i, (fatia, nome, _) in enumerate(VERIFICACOES)]
    rel = rodar(verificacoes, executar, pontuar, modelo=modelo, lab=LAB)
    if not falso:
        rel.modelo = (ctx.artefatos().get("exportacao") or {}).get("ollama_ajustado") or "sem modelo exportado"  # não é o modelo de chat padrão
    for r, (_, nome, _) in zip(rel.resultados, VERIFICACOES):
        r.detalhe = f"{nome}: {r.detalhe}" if r.detalhe else ""
    return rel


# ------------------------------------------------------------------------------------------------ servidor de mentira (self-test)
def servidor_falso(casos: list[Caso]) -> dict[str, Any]:
    return {"modelos": ("fake:selftest", BASE_FALSO, AJUSTADO_FALSO)}


def roteiro_falso(casos: list[Caso]):
    """O ajustado acerta tudo; o base acerta um em cada três chamados e responde em prosa. Nas perguntas gerais os dois acertam."""
    chamados = {c.entrada["texto"]: (i, c.referencia["rotulo"]) for i, c in enumerate(c for c in casos if c.fatia != "regressao")}
    gerais = {c.entrada["pergunta"]: c.referencia["aceitas"][0] for c in casos if c.fatia == "regressao"}

    def responder(pedido: dict[str, Any]) -> str:
        ultimo = next((m["content"] for m in reversed(pedido["messages"]) if m["role"] == "user"), "")
        if ultimo in gerais:
            return f"A resposta é {gerais[ultimo]}."
        i, rotulo = chamados.get(ultimo, (0, "ACE-01 | P4 | N1-SP"))
        if pedido["model"] == BASE_FALSO:
            return f"Resposta: {rotulo}" if i % 3 == 0 else "ACE-01 | P4 | N1-SP"
        return rotulo

    return responder
