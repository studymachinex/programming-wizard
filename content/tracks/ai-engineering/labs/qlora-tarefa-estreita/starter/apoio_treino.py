"""Encanamento do treino (PRONTO, não precisa mexer): onde está o modelo, como juntar lotes, avaliar a perda de
validação e salvar/retomar checkpoints. O que ensina fica no `solucao.py`.

Roda no ambiente de treino (`.runner/treino`), que o botão "Configurar ambiente" ou
`npm run ambiente -- instalar treino` prepara.
"""

from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
from typing import Any

# O Transformers 5 baixa "kernels" prontos do Hugging Face (código de terceiros) se este pacote estiver instalado.
# Aqui NENHUM código remoto é executado: só os pesos do modelo vêm do Hub, e o resto é código das bibliotecas fixadas.
os.environ["USE_HUB_KERNELS"] = "0"

# O modelo base: repositório oficial no Hugging Face, licença Apache 2.0, revisão (commit) fixa.
REPO = "Qwen/Qwen3-0.6B"
REVISAO = "c1899de289a04d12100db370d81485cdf75e47ca"
# Conversor oficial do llama.cpp, em versão fixa (tag v1.1.0), usado na exportação para GGUF.
LLAMA_CPP_REPO = "https://github.com/ggml-org/llama.cpp.git"
LLAMA_CPP_TAG = "v1.1.0"
LLAMA_CPP_COMMIT = "171527522610996f5f0acf12334e185156ca8f44"

ARQUIVOS_DO_MODELO = ["*.json", "*.safetensors", "merges.txt", "LICENSE"]  # só pesos, tokenizador e configuração

NOME_BASE_OLLAMA = "pw-chamados-base"
NOME_AJUSTADO_OLLAMA = "pw-chamados-ajustado"

# O mesmo chat template no treino e no Ollama: o Qwen3 sem raciocínio termina o prompt do assistente assim.
FIM_DE_TURNO = "<|im_end|>"


def raiz_do_projeto() -> Path:
    """Sobe a partir daqui até achar a pasta do projeto (a que tem package.json)."""
    for p in [Path.cwd(), *Path.cwd().parents]:
        if (p / "package.json").exists() and (p / "runner").exists():
            return p
    return Path.cwd()


def pasta_cache() -> Path:
    return Path(os.environ.get("HF_HOME") or raiz_do_projeto() / ".runner" / "treino-cache")


def caminho_modelo() -> str:
    """Pasta do modelo base já baixado (fixado na revisão acima). Não baixa nada."""
    from huggingface_hub import snapshot_download

    try:
        return snapshot_download(REPO, revision=REVISAO, local_files_only=True, cache_dir=pasta_cache() / "hub", allow_patterns=ARQUIVOS_DO_MODELO)
    except Exception as e:  # noqa: BLE001
        raise SystemExit("O modelo base ainda não foi baixado. Rode: npm run lab -- qlora-tarefa-estreita --rodar baixar_modelo.py") from e


def sha256_arquivo(caminho: Path | str) -> str:
    h = hashlib.sha256()
    with open(caminho, "rb") as f:
        for bloco in iter(lambda: f.read(1 << 20), b""):
            h.update(bloco)
    return h.hexdigest()


def sha256_texto(texto: str) -> str:
    return hashlib.sha256(texto.encode("utf-8")).hexdigest()


def ids_do_prompt(tokenizer: Any, mensagens: list[dict[str, str]]) -> list[int]:
    """Tokens do prompt (sistema + usuário) com o template do modelo e a abertura do turno do assistente, sem
    raciocínio: exatamente o que o Ollama vai montar na hora de responder."""
    texto = tokenizer.apply_chat_template(mensagens, tokenize=False, add_generation_prompt=True, enable_thinking=False)
    return tokenizer(texto, add_special_tokens=False)["input_ids"]


def ids_da_resposta(tokenizer: Any, resposta: str) -> list[int]:
    return tokenizer(resposta, add_special_tokens=False)["input_ids"]


def id_fim(tokenizer: Any) -> int:
    return tokenizer.convert_tokens_to_ids(FIM_DE_TURNO)


def lote(exemplos: list[dict[str, list[int]]], pad_id: int, dispositivo: Any) -> dict[str, Any]:
    """Junta exemplos (`input_ids`, `labels`) num lote com padding à direita. O padding não conta na perda
    (rótulo -100) e é mascarado na atenção."""
    import torch

    n = max(len(e["input_ids"]) for e in exemplos)
    ids = torch.full((len(exemplos), n), pad_id, dtype=torch.long)
    rot = torch.full((len(exemplos), n), -100, dtype=torch.long)
    mask = torch.zeros((len(exemplos), n), dtype=torch.long)
    for i, e in enumerate(exemplos):
        k = len(e["input_ids"])
        ids[i, :k], rot[i, :k], mask[i, :k] = torch.tensor(e["input_ids"]), torch.tensor(e["labels"]), 1
    return {"input_ids": ids.to(dispositivo), "labels": rot.to(dispositivo), "attention_mask": mask.to(dispositivo)}


def perda_soma(modelo: Any, b: dict[str, Any]) -> tuple[Any, int]:
    """Soma da perda nos tokens de resposta de um lote e a quantidade desses tokens. Os logits (vocabulário de 152 mil
    entradas) são calculados SÓ nas posições com rótulo: o prompt não precisa deles, e isso economiza tempo e memória."""
    import torch

    interno = modelo.get_base_model() if hasattr(modelo, "get_base_model") else modelo  # o Qwen3 com os adaptadores já injetados
    with torch.autocast("cuda", dtype=torch.bfloat16):
        oculto = interno.model(input_ids=b["input_ids"], attention_mask=b["attention_mask"]).last_hidden_state[:, :-1]
        alvo = b["labels"][:, 1:]
        com_rotulo = alvo != -100
        logits = interno.lm_head(oculto[com_rotulo])
    soma = torch.nn.functional.cross_entropy(logits.float(), alvo[com_rotulo], reduction="sum")
    return soma, int(com_rotulo.sum())


def perda_de_validacao(modelo: Any, exemplos: list[dict[str, list[int]]], pad_id: int, tamanho_lote: int = 8) -> float:
    """Perda média por token de resposta no conjunto de validação (sem gradiente)."""
    import torch

    modelo.eval()
    total, tokens = 0.0, 0
    with torch.no_grad():
        for i in range(0, len(exemplos), tamanho_lote):
            soma, n = perda_soma(modelo, lote(exemplos[i:i + tamanho_lote], pad_id, modelo.device))
            total += float(soma)
            tokens += n
    modelo.train()
    return total / max(1, tokens)


def salvar_checkpoint(pasta: Path, modelo: Any, otimizador: Any, agenda: Any, passo: int, historico: list[dict[str, Any]]) -> None:
    """Salva o adaptador LoRA e o estado do treino (otimizador, agenda, passo) para retomar depois."""
    import torch

    pasta.mkdir(parents=True, exist_ok=True)
    modelo.save_pretrained(pasta / "adaptador")
    estado = {"passo": passo, "otimizador": otimizador.state_dict(), "agenda": agenda.state_dict(), "historico": historico}
    torch.save(estado, pasta / "estado.pt.tmp")
    os.replace(pasta / "estado.pt.tmp", pasta / "estado.pt")


def carregar_checkpoint(pasta: Path, modelo: Any, otimizador: Any, agenda: Any) -> tuple[int, list[dict[str, Any]]] | None:
    """Devolve `(passo, historico)` e restaura os pesos do adaptador; `None` se não há checkpoint."""
    import torch
    from peft import set_peft_model_state_dict
    from safetensors.torch import load_file

    if not (pasta / "estado.pt").exists():
        return None
    estado = torch.load(pasta / "estado.pt", map_location="cpu", weights_only=False)
    set_peft_model_state_dict(modelo, load_file(str(pasta / "adaptador" / "adapter_model.safetensors")))
    otimizador.load_state_dict(estado["otimizador"])
    agenda.load_state_dict(estado["agenda"])
    return estado["passo"], estado["historico"]


def escrever_json(caminho: Path, obj: Any) -> None:
    caminho.parent.mkdir(parents=True, exist_ok=True)
    caminho.write_text(json.dumps(obj, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
