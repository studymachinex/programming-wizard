"""Referência do laboratório qlora-tarefa-estreita: dados sem vazamento, máscara de rótulos, configuração do
QLoRA, laço de treino, comparação pareada e conclusão."""

from __future__ import annotations

import math
import random
from pathlib import Path
from typing import Any

from tarefa import extrair_rotulo, jaccard, normalizar, shingles

LIMIAR_QUASE_COPIA = 0.5

# Hiperparâmetros escolhidos olhando a perda de VALIDAÇÃO, nunca o teste.
HIPERPARAMETROS = {
    "epocas": 4,
    "lote": 16,
    "acumulacao": 1,
    "taxa": 3e-4,
    "aquecimento": 0.05,
    "avaliar_a_cada": 25,
    "salvar_a_cada": 50,
    "max_ids": 512,
}


# ------------------------------------------------------------------------------------------------ dados
def _grupos(exemplos: list[dict[str, Any]], limiar: float) -> list[int]:
    """Agrupa quase cópias (união por similaridade de Jaccard >= limiar nos shingles de 3 palavras). Devolve, por
    exemplo, o índice do representante do seu grupo."""
    conjuntos = [shingles(e["texto"]) for e in exemplos]
    pai = list(range(len(exemplos)))

    def achar(i: int) -> int:
        while pai[i] != i:
            pai[i] = pai[pai[i]]
            i = pai[i]
        return i

    # índice invertido: só compara quem divide algum shingle
    por_shingle: dict[tuple[str, ...], list[int]] = {}
    for i, c in enumerate(conjuntos):
        for s in c:
            por_shingle.setdefault(s, []).append(i)
    for i, c in enumerate(conjuntos):
        candidatos: set[int] = set()
        for s in c:
            candidatos.update(por_shingle[s])
        for j in candidatos:
            if j > i and achar(i) != achar(j) and jaccard(c, conjuntos[j]) >= limiar:
                pai[achar(j)] = achar(i)
    return [achar(i) for i in range(len(exemplos))]


def dividir(exemplos: list[dict[str, Any]], semente: int = 0, frac_validacao: float = 0.15) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Divide em (treino, validacao) SEM deixar uma quase cópia de um lado e a original do outro: quase cópias
    formam um grupo, e o grupo inteiro vai para o mesmo lado. A escolha do lado é por hash do texto
    normalizado do grupo (determinística, não depende da ordem dos exemplos)."""
    import hashlib

    grupo = _grupos(exemplos, LIMIAR_QUASE_COPIA)
    chave: dict[int, str] = {}
    for g, e in zip(grupo, exemplos):
        n = normalizar(e["texto"])
        chave[g] = min(chave.get(g, n), n)  # o texto "menor" do grupo: não depende da ordem
    treino, validacao = [], []
    for g, e in zip(grupo, exemplos):
        h = int(hashlib.sha256(f"{semente}|{chave[g]}".encode()).hexdigest(), 16) % 10_000
        (validacao if h < frac_validacao * 10_000 else treino).append(e)
    return treino, validacao


def contaminados(treino: list[dict[str, Any]], validacao: list[dict[str, Any]], limiar: float = LIMIAR_QUASE_COPIA) -> list[int]:
    """Índices dos exemplos de `validacao` que são cópia exata ou quase cópia de algum exemplo de `treino`."""
    base = [shingles(e["texto"]) for e in treino]
    suspeitos = []
    for i, e in enumerate(validacao):
        s = shingles(e["texto"])
        if any(jaccard(s, b) >= limiar for b in base):
            suspeitos.append(i)
    return suspeitos


# ------------------------------------------------------------------------------------------------ exemplos
def montar_exemplo(ids_prompt: list[int], ids_resposta: list[int], id_fim: int) -> dict[str, list[int]]:
    """Uma sequência de treino: prompt + resposta + fim de turno. A perda só conta a resposta e o fim de turno:
    os rótulos do prompt valem -100 (ignorados pela função de perda)."""
    ids = list(ids_prompt) + list(ids_resposta) + [id_fim]
    rotulos = [-100] * len(ids_prompt) + list(ids_resposta) + [id_fim]
    return {"input_ids": ids, "attention_mask": [1] * len(ids), "labels": rotulos}


# ------------------------------------------------------------------------------------------------ configuração
def config_quantizacao() -> dict[str, Any]:
    """Argumentos do `BitsAndBytesConfig`: base congelada em 4 bits NF4, com dupla quantização."""
    return {
        "load_in_4bit": True,
        "bnb_4bit_quant_type": "nf4",
        "bnb_4bit_use_double_quant": True,
        "bnb_4bit_compute_dtype": "bfloat16",
    }


def config_lora() -> dict[str, Any]:
    """Argumentos do `LoraConfig`: posto 16 em todas as camadas lineares dos blocos."""
    return {
        "r": 16,
        "lora_alpha": 32,
        "lora_dropout": 0.05,
        "target_modules": ["q_proj", "k_proj", "v_proj", "o_proj", "gate_proj", "up_proj", "down_proj"],
        "bias": "none",
        "task_type": "CAUSAL_LM",
    }


# ------------------------------------------------------------------------------------------------ treino
def treinar(modelo: Any, tokenizer: Any, ds_treino: list[dict[str, list[int]]], ds_val: list[dict[str, list[int]]], saida: Path, semente: int = 42, retomar: bool = False) -> list[dict[str, Any]]:
    """Laço de treino com acumulação de gradiente, agenda cosseno, perda de validação periódica e checkpoint.
    Devolve o histórico: uma linha por passo com `loss` (e `val_loss` quando avaliou)."""
    import torch
    from transformers import get_cosine_schedule_with_warmup

    from apoio_treino import carregar_checkpoint, lote, perda_de_validacao, perda_soma, salvar_checkpoint

    hp = HIPERPARAMETROS
    rng = random.Random(semente)
    torch.manual_seed(semente)
    pad = tokenizer.pad_token_id
    treinaveis = [p for p in modelo.parameters() if p.requires_grad]
    otimizador = torch.optim.AdamW(treinaveis, lr=hp["taxa"], weight_decay=0.0)
    por_passo = hp["lote"] * hp["acumulacao"]
    passos_por_epoca = len(ds_treino) // por_passo
    total = passos_por_epoca * hp["epocas"]
    agenda = get_cosine_schedule_with_warmup(otimizador, int(total * hp["aquecimento"]), total)

    historico: list[dict[str, Any]] = []
    passo = 0
    if retomar:
        estado = carregar_checkpoint(saida / "checkpoint", modelo, otimizador, agenda)
        if estado:
            passo, historico = estado
            print(f"retomando do passo {passo} de {total}")
    # a ordem dos exemplos em cada época vem só da semente: retomar reproduz o resto da execução
    ordens = []
    for _ in range(hp["epocas"]):
        idx = list(range(len(ds_treino)))
        rng.shuffle(idx)
        ordens.append(idx)

    modelo.train()
    val0 = perda_de_validacao(modelo, ds_val, pad)
    if passo == 0:
        historico.append({"passo": 0, "val_loss": round(val0, 4)})
    while passo < total:
        epoca, k = divmod(passo, passos_por_epoca)
        idx = ordens[epoca][k * por_passo:(k + 1) * por_passo]
        perda_passo = 0.0
        tokens_passo = sum(sum(1 for r in ds_treino[i]["labels"][1:] if r != -100) for i in idx)
        for j in range(0, por_passo, hp["lote"]):
            b = lote([ds_treino[i] for i in idx[j:j + hp["lote"]]], pad, modelo.device)
            soma, _ = perda_soma(modelo, b)
            (soma / tokens_passo).backward()  # média por token sobre o passo inteiro, não por micro-lote
            perda_passo += float(soma.detach()) / tokens_passo
        torch.nn.utils.clip_grad_norm_(treinaveis, 1.0)
        otimizador.step()
        agenda.step()
        otimizador.zero_grad(set_to_none=True)
        passo += 1
        linha: dict[str, Any] = {"passo": passo, "epoca": round(passo / passos_por_epoca, 2), "loss": round(perda_passo, 4)}
        if passo % hp["avaliar_a_cada"] == 0 or passo == total:
            linha["val_loss"] = round(perda_de_validacao(modelo, ds_val, pad), 4)
            print(f"passo {passo}/{total}  loss {linha['loss']:.4f}  val {linha['val_loss']:.4f}  pico {torch.cuda.max_memory_reserved() / 2**30:.2f} GB", flush=True)
        historico.append(linha)
        if passo % hp["salvar_a_cada"] == 0 and passo < total:
            salvar_checkpoint(saida / "checkpoint", modelo, otimizador, agenda, passo, historico)
    return historico


# ------------------------------------------------------------------------------------------------ comparação e conclusão
def _wilson(acertos: int, n: int, z: float = 1.96) -> tuple[float, float]:
    p = acertos / n
    centro = (p + z * z / (2 * n)) / (1 + z * z / n)
    meia = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / (1 + z * z / n)
    return max(0.0, centro - meia), min(1.0, centro + meia)


def _sinal_exato(so_a: int, so_b: int) -> float:
    m, k = so_a + so_b, min(so_a, so_b)
    return 1.0 if m == 0 else min(1.0, 2 * sum(math.comb(m, i) for i in range(k + 1)) / 2**m)


def comparar(gabarito: list[str], saidas_base: list[str], saidas_ajustado: list[str]) -> dict[str, Any]:
    """Comparação PAREADA nos mesmos casos: acerto de cada modelo com IC de Wilson, os casos em que só um acertou
    e o p-valor do teste de sinal exato sobre eles."""
    n = len(gabarito)
    ok_b = [extrair_rotulo(s) == g for s, g in zip(saidas_base, gabarito)]
    ok_a = [extrair_rotulo(s) == g for s, g in zip(saidas_ajustado, gabarito)]
    so_base = sum(b and not a for b, a in zip(ok_b, ok_a))
    so_ajustado = sum(a and not b for b, a in zip(ok_b, ok_a))
    return {
        "n": n,
        "acerto_base": sum(ok_b) / n,
        "acerto_ajustado": sum(ok_a) / n,
        "ic95_base": list(_wilson(sum(ok_b), n)),
        "ic95_ajustado": list(_wilson(sum(ok_a), n)),
        "so_base": so_base,
        "so_ajustado": so_ajustado,
        "delta": (sum(ok_a) - sum(ok_b)) / n,
        "p_valor": _sinal_exato(so_base, so_ajustado),
    }


def concluir(comparacao: dict[str, Any], regressao: dict[str, Any]) -> dict[str, str]:
    """Decisão de promover o ajustado, pela regra escrita ANTES de ver os números (README):
    1. se mais de 20% das perguntas gerais pioraram, não promover;
    2. ganho de pelo menos 10 pontos com p < 0,05: promover;
    3. perda de pelo menos 10 pontos com p < 0,05: não promover;
    4. senão, inconclusivo."""
    delta, p = comparacao["delta"], comparacao["p_valor"]
    piorou = regressao["regrediu"] / regressao["n"]
    if piorou > 0.2:
        decisao = "nao_promover"
    elif delta >= 0.10 and p < 0.05:
        decisao = "promover"
    elif delta <= -0.10 and p < 0.05:
        decisao = "nao_promover"
    else:
        decisao = "inconclusivo"
    texto = (
        f"Decisão: {decisao}. Na tarefa, o ajustado acertou {comparacao['acerto_ajustado']:.1%} contra {comparacao['acerto_base']:.1%} "
        f"do base com o melhor prompt (diferença de {delta * 100:+.1f} pontos, p = {p:.4f} no teste de sinal pareado; "
        f"só o ajustado acertou {comparacao['so_ajustado']} casos e só o base, {comparacao['so_base']}). "
        f"Nas perguntas gerais, {regressao['regrediu']} de {regressao['n']} pioraram, o que mede só uma regressão grosseira."
    )
    return {"decisao": decisao, "texto": texto}
