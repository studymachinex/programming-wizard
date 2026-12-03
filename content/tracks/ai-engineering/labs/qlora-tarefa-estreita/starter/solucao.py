"""Laboratório qlora-tarefa-estreita: as partes que ensinam. Leia o README antes.

Este arquivo NÃO importa torch no topo (o avaliador importa o módulo num ambiente sem GPU para testar as funções
puras): importe torch, peft e transformers só DENTRO de `treinar`.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

from tarefa import extrair_rotulo, jaccard, normalizar, shingles  # funções de apoio prontas (veja tarefa.py)

# Hiperparâmetros do treino. Escolha olhando a perda de VALIDAÇÃO (e `comparar.py`), nunca o teste.
HIPERPARAMETROS: dict[str, Any] = {
    "epocas": 4,
    "lote": 16,            # exemplos por micro-lote
    "acumulacao": 1,      # micro-lotes por passo do otimizador (lote efetivo = lote * acumulacao)
    "taxa": 3e-4,         # taxa de aprendizado do AdamW
    "aquecimento": 0.05,  # fração dos passos de aquecimento da agenda
    "avaliar_a_cada": 25,
    "salvar_a_cada": 50,
}


# ------------------------------------------------------------------------------------------------ 1. dados
def dividir(exemplos: list[dict[str, Any]], semente: int = 0, frac_validacao: float = 0.15) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Divide em (treino, validacao). Cada exemplo tem `texto` e `rotulo` (e `id`).

    Requisitos (o avaliador confere com um conjunto que tem cópias exatas e quase cópias):
    - nenhum exemplo de validação pode ser cópia ou quase cópia (outra saudação, outra caixa, pontuação) de um de treino;
    - determinística: mesma semente, mesma divisão, mesmo que a lista chegue em outra ordem;
    - uma partição: cada exemplo vai para exatamente um lado; a validação tem ~`frac_validacao` dos exemplos.
    Dica: `shingles` e `jaccard` (de tarefa.py) medem a semelhança; quase cópias devem ir juntas para o mesmo lado.
    """
    raise NotImplementedError("implemente dividir")


def contaminados(treino: list[dict[str, Any]], validacao: list[dict[str, Any]], limiar: float = 0.5) -> list[int]:
    """Índices dos exemplos de `validacao` que são cópia exata ou quase cópia (Jaccard >= limiar) de algum de `treino`."""
    raise NotImplementedError("implemente contaminados")


# ------------------------------------------------------------------------------------------------ 2. exemplos com máscara
def montar_exemplo(ids_prompt: list[int], ids_resposta: list[int], id_fim: int) -> dict[str, list[int]]:
    """Uma sequência de treino a partir de ids de tokens: prompt + resposta + `id_fim` (fim de turno).

    Devolva `{"input_ids": ..., "attention_mask": ..., "labels": ...}`, todos do mesmo tamanho. A perda só deve
    contar a resposta e o fim de turno: os rótulos do prompt valem -100, que a função de perda ignora.
    """
    raise NotImplementedError("implemente montar_exemplo")


# ------------------------------------------------------------------------------------------------ 3. configuração
def config_quantizacao() -> dict[str, Any]:
    """Argumentos do `BitsAndBytesConfig` do QLoRA: base congelada em 4 bits, tipo NF4, dupla quantização e
    computação em bfloat16 (passe o NOME do tipo, como "bfloat16"; o treinar.py converte)."""
    raise NotImplementedError("implemente config_quantizacao")


def config_lora() -> dict[str, Any]:
    """Argumentos do `LoraConfig`: `r`, `lora_alpha`, `lora_dropout`, `target_modules` (camadas lineares do bloco do
    Qwen3: q_proj, k_proj, v_proj, o_proj, gate_proj, up_proj, down_proj), `bias` e `task_type`."""
    raise NotImplementedError("implemente config_lora")


# ------------------------------------------------------------------------------------------------ 4. treino
def treinar(modelo: Any, tokenizer: Any, ds_treino: list[dict[str, list[int]]], ds_val: list[dict[str, list[int]]], saida: Path, semente: int = 42, retomar: bool = False) -> list[dict[str, Any]]:
    """Treina os adaptadores LoRA de `modelo` (já em 4 bits e com LoRA) e devolve o histórico: uma lista de
    `{"passo": n, "loss": x}` (e `"val_loss"` quando avaliar) com o primeiro item `{"passo": 0, "val_loss": ...}`.

    Você pode usar o `Trainer` do Transformers ou um laço seu. No laço: AdamW só nos parâmetros com
    `requires_grad`, acumulação de gradiente, agenda de taxa com aquecimento, autocast bfloat16, perda por token só
    onde `labels != -100`, e a perda de validação a cada `avaliar_a_cada` passos. Ajudantes prontos em
    apoio_treino.py: `lote`, `perda_de_validacao`, `salvar_checkpoint` e `carregar_checkpoint` (retomar).
    A mesma semente tem de dar a mesma ordem dos exemplos.
    """
    raise NotImplementedError("implemente treinar")


# ------------------------------------------------------------------------------------------------ 5. comparação e conclusão
def comparar(gabarito: list[str], saidas_base: list[str], saidas_ajustado: list[str]) -> dict[str, Any]:
    """Comparação PAREADA nos mesmos casos. `gabarito` são os rótulos certos; as saídas são os textos crus dos
    modelos (use `extrair_rotulo` para achar o rótulo no texto). Devolva:

    n, acerto_base, acerto_ajustado (taxas de 0 a 1), ic95_base e ic95_ajustado ([inferior, superior], Wilson),
    so_base (casos em que SÓ o base acertou), so_ajustado, delta (acerto_ajustado - acerto_base) e p_valor
    (teste de sinal exato bilateral sobre so_base e so_ajustado).
    """
    raise NotImplementedError("implemente comparar")


def concluir(comparacao: dict[str, Any], regressao: dict[str, Any]) -> dict[str, str]:
    """Decisão `"promover"`, `"nao_promover"` ou `"inconclusivo"` mais um `texto` com os números, aplicando a regra
    do README (escrita antes de ver os resultados). `regressao` é `{"n": perguntas gerais, "regrediu": quantas o
    base acertava e o ajustado errou}`."""
    raise NotImplementedError("implemente concluir")
