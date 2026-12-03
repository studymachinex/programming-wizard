"""Orquestra o treino QLoRA (PRONTO). Chama as SUAS funções de `solucao.py` na ordem certa:

    npm run lab -- qlora-tarefa-estreita --rodar treinar.py
    npm run lab -- qlora-tarefa-estreita --rodar treinar.py --semente 1   (opções depois do nome do arquivo)

  --semente 42        semente do treino (também embaralha os lotes)
  --max-exemplos N    treina só com N exemplos (para ver a curva de aprendizado; 0 = todos)
  --retomar           continua do último checkpoint (saida/checkpoint)
  --saida saida       pasta de saída

Passos: gera/lê os dados -> `dividir` -> confere vazamento com `contaminados` -> `montar_exemplo` em cada
exemplo -> carrega o modelo em 4 bits (`config_quantizacao`) -> adaptadores LoRA (`config_lora`) -> `treinar`
-> grava o adaptador e `saida/treino.json` (o manifesto que o avaliador lê: loss, memória, tempo, dados).
"""

from __future__ import annotations

import argparse
import time
from datetime import datetime, timezone
from pathlib import Path

import tarefa
from apoio_treino import (REPO, REVISAO, caminho_modelo, escrever_json, id_fim, ids_da_resposta, ids_do_prompt, sha256_arquivo, sha256_texto)

ap = argparse.ArgumentParser()
ap.add_argument("--semente", type=int, default=42)
ap.add_argument("--max-exemplos", type=int, default=0)
ap.add_argument("--retomar", action="store_true")
ap.add_argument("--saida", default="saida")
args = ap.parse_args()

import torch  # noqa: E402  (depois dos argumentos, para a ajuda ser rápida)

import solucao  # noqa: E402

if not torch.cuda.is_available():
    raise SystemExit("Não achei uma GPU NVIDIA com CUDA neste ambiente. Confira `npm run ambiente` e o driver.")

saida = Path(args.saida)
pool_arq = Path("dados") / "pool.jsonl"
if not pool_arq.exists():
    tarefa.escrever_jsonl(pool_arq, tarefa.gerar_pool())
pool = tarefa.ler_jsonl(pool_arq)

# ---- 1. dados: divisão sem vazamento
treino, validacao = solucao.dividir(pool, semente=args.semente)
suspeitos = solucao.contaminados(treino, validacao)
if suspeitos:
    raise SystemExit(f"{len(suspeitos)} exemplos de validação são cópia ou quase cópia de exemplos de treino (índices {suspeitos[:5]}...). Corrija `dividir`.")
if args.max_exemplos:
    treino = treino[: args.max_exemplos]
tarefa.escrever_jsonl(saida / "dados" / "treino.jsonl", treino)
tarefa.escrever_jsonl(saida / "dados" / "validacao.jsonl", validacao)
print(f"dados: {len(treino)} para treino, {len(validacao)} para validação, 0 vazamentos")

# ---- 2. exemplos tokenizados com máscara
from transformers import AutoModelForCausalLM, AutoTokenizer, BitsAndBytesConfig  # noqa: E402

caminho = caminho_modelo()
tok = AutoTokenizer.from_pretrained(caminho)
fim = id_fim(tok)


def tokenizar(itens):
    return [solucao.montar_exemplo(ids_do_prompt(tok, tarefa.mensagens_ajustado(e["texto"])), ids_da_resposta(tok, e["rotulo"]), fim) for e in itens]


ds_treino, ds_val = tokenizar(treino), tokenizar(validacao)
amostra = ds_treino[0]
com_perda = [i for i, r in zip(amostra["input_ids"], amostra["labels"]) if r != -100]
print(f"o primeiro exemplo tem {len(amostra['input_ids'])} tokens, {len(com_perda)} com perda: {tok.decode(com_perda)!r}")
assert len(amostra["input_ids"]) == len(amostra["labels"]), "input_ids e labels precisam ter o mesmo tamanho"

# ---- 3. modelo em 4 bits + LoRA
from peft import LoraConfig, get_peft_model, prepare_model_for_kbit_training  # noqa: E402

cfg_q = solucao.config_quantizacao()
bnb = BitsAndBytesConfig(**{**cfg_q, "bnb_4bit_compute_dtype": getattr(torch, cfg_q["bnb_4bit_compute_dtype"])})
modelo = AutoModelForCausalLM.from_pretrained(caminho, quantization_config=bnb, device_map={"": 0}, dtype=torch.bfloat16, use_kernels=False)
modelo.config.use_cache = False
modelo = prepare_model_for_kbit_training(modelo, use_gradient_checkpointing=True)
cfg_l = solucao.config_lora()
torch.manual_seed(args.semente)
modelo = get_peft_model(modelo, LoraConfig(**cfg_l))
treinaveis = sum(p.numel() for p in modelo.parameters() if p.requires_grad)
total = sum(p.numel() for p in modelo.parameters())
print(f"parâmetros treináveis: {treinaveis:,} de {total:,} ({100 * treinaveis / total:.2f}%)")

# ---- 4. treino
torch.cuda.reset_peak_memory_stats()
t0 = time.perf_counter()
historico = solucao.treinar(modelo, tok, ds_treino, ds_val, saida, semente=args.semente, retomar=args.retomar)
duracao = time.perf_counter() - t0
pico_alocado = torch.cuda.max_memory_allocated() / 2**20
pico_reservado = torch.cuda.max_memory_reserved() / 2**20

modelo.save_pretrained(saida / "adaptador")
perdas = [h["loss"] for h in historico if "loss" in h]
vals = [h["val_loss"] for h in historico if "val_loss" in h]
escrever_json(saida / "treino.json", {
    "modelo": REPO, "revisao": REVISAO, "semente": args.semente, "em": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    "n_treino": len(treino), "n_validacao": len(validacao), "max_exemplos": args.max_exemplos,
    "hiperparametros": getattr(solucao, "HIPERPARAMETROS", {}), "config_quantizacao": cfg_q, "config_lora": cfg_l,
    "parametros_treinaveis": treinaveis, "parametros_total": total,
    "passos": max((h["passo"] for h in historico), default=0),
    "loss_inicial": perdas[0] if perdas else None, "loss_final": perdas[-1] if perdas else None,
    "val_loss_inicial": vals[0] if vals else None, "val_loss_final": vals[-1] if vals else None,
    "historico": historico,
    "tempo_treino_s": round(duracao, 1), "pico_memoria_alocada_mb": round(pico_alocado), "pico_memoria_reservada_mb": round(pico_reservado),
    "gpu": torch.cuda.get_device_name(0), "retomado": bool(args.retomar),
    "adaptador_sha256": sha256_arquivo(saida / "adaptador" / "adapter_model.safetensors"),
    "dados_treino_sha256": sha256_texto("\n".join(e["texto"] for e in treino)),
})
print(f"\npronto em {duracao / 60:.1f} min | pico de memória da GPU: {pico_alocado / 1024:.2f} GB alocados, {pico_reservado / 1024:.2f} GB reservados")
print(f"loss de treino {perdas[0]:.3f} -> {perdas[-1]:.3f}; validação {vals[0]:.3f} -> {vals[-1]:.3f}" if perdas and vals else "")
print("Próximo passo: npm run lab -- qlora-tarefa-estreita --rodar exportar.py")
