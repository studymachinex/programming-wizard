"""Exporta o modelo ajustado e o registra no Ollama (PRONTO, leia para entender o caminho).

    npm run lab -- qlora-tarefa-estreita --rodar exportar.py

O que acontece, em ordem:

1. MERGE: o adaptador LoRA (as matrizes A e B) é somado aos pesos da base: W' = W + (alpha/r) * B @ A. A base
   volta em bf16 (não em 4 bits): o merge é feito na precisão cheia. O resultado é um modelo comum, em safetensors.
   A base, sem adaptador, é carregada e regravada do mesmo jeito, para os dois seguirem o mesmo caminho.
2. GGUF: o conversor oficial do llama.cpp (versão fixa, baixado em .runner/treino-cache) transforma o modelo
   mesclado em um arquivo GGUF em f16. O Ollama no Windows e no Linux importa GGUF; a importação direta de
   safetensors não está disponível em todas as plataformas.
3. OLLAMA: `ollama create` registra dois modelos com o MESMO caminho de exportação: `pw-chamados-base` (a base
   original, sem adaptador) e `pw-chamados-ajustado`. Comparar o ajustado com a base exportada do mesmo jeito
   isola o efeito do ajuste (e não o de uma conversão diferente).
4. O Modelfile repete o chat template usado no treino (mesmos tokens do Qwen3 sem raciocínio) e o fim de turno
   como parada. Template diferente do treino degrada o modelo sem dar erro.

Nada é enviado a nenhum serviço: só o Ollama local recebe os arquivos.
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import urllib.request
from pathlib import Path

import tarefa
from apoio_treino import (LLAMA_CPP_COMMIT, LLAMA_CPP_REPO, LLAMA_CPP_TAG, NOME_AJUSTADO_OLLAMA, NOME_BASE_OLLAMA, REPO, REVISAO, caminho_modelo, escrever_json, pasta_cache, sha256_arquivo)

ap = argparse.ArgumentParser()
ap.add_argument("--saida", default="saida")
args = ap.parse_args()
saida = Path(args.saida)
if not (saida / "adaptador" / "adapter_model.safetensors").exists():
    raise SystemExit("Não achei saida/adaptador. Rode antes: npm run lab -- qlora-tarefa-estreita --rodar treinar.py")

TEMPLATE = '''{{- range .Messages }}<|im_start|>{{ .Role }}
{{ .Content }}<|im_end|>
{{ end }}<|im_start|>assistant
<think>

</think>

'''


def ollama_exe() -> str:
    achado = shutil.which("ollama")
    if achado:
        return achado
    for cand in (Path(os.environ.get("LOCALAPPDATA", "")) / "Programs" / "Ollama" / "ollama.exe", Path("/usr/local/bin/ollama"), Path("/usr/bin/ollama"), Path("/opt/homebrew/bin/ollama")):
        if cand.exists():
            return str(cand)
    raise SystemExit("Não achei o executável do Ollama. Instale pelo painel \"Configurar ambiente\".")


def llama_cpp() -> Path:
    """Checkout mínimo (só o conversor) do llama.cpp na versão fixada, em .runner/treino-cache."""
    pasta = pasta_cache() / "llama.cpp"
    if not (pasta / "convert_hf_to_gguf.py").exists():
        print(f"baixando o conversor oficial do llama.cpp ({LLAMA_CPP_TAG})...")
        pasta.parent.mkdir(parents=True, exist_ok=True)
        subprocess.run(["git", "clone", "-q", "--depth", "1", "--branch", LLAMA_CPP_TAG, "--filter=blob:none", "--sparse", LLAMA_CPP_REPO, str(pasta)], check=True)
        subprocess.run(["git", "-C", str(pasta), "sparse-checkout", "set", "conversion", "gguf-py"], check=True)
    commit = subprocess.run(["git", "-C", str(pasta), "rev-parse", "HEAD"], capture_output=True, text=True, check=True).stdout.strip()
    if commit != LLAMA_CPP_COMMIT:
        raise SystemExit(f"O llama.cpp em {pasta} está em {commit[:10]}, e o laboratório fixa {LLAMA_CPP_COMMIT[:10]}. Apague a pasta e rode de novo.")
    return pasta


def converter(pasta_modelo: Path, destino: Path, conversor: Path) -> None:
    if destino.exists():
        return
    destino.parent.mkdir(parents=True, exist_ok=True)
    parcial = destino.with_name(f"parcial-{destino.name}")  # conversão interrompida não pode passar por arquivo pronto
    subprocess.run([sys.executable, str(conversor / "convert_hf_to_gguf.py"), str(pasta_modelo), "--outfile", str(parcial), "--outtype", "f16"], check=True, stdout=subprocess.DEVNULL)
    os.replace(parcial, destino)


def registrar(nome: str, gguf: Path) -> None:
    modelfile = saida / f"Modelfile.{nome}"
    modelfile.write_text(f'FROM {gguf.resolve().as_posix()}\nTEMPLATE """{TEMPLATE}"""\nPARAMETER stop "<|im_end|>"\nPARAMETER temperature 0\n', encoding="utf-8")
    subprocess.run([ollama_exe(), "create", nome, "-f", str(modelfile)], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def digest(nome: str) -> str:
    url = (os.environ.get("OLLAMA_URL") or "http://localhost:11434").rstrip("/")
    with urllib.request.urlopen(url + "/api/tags", timeout=20) as r:
        modelos = json.load(r)["models"]
    return next((m["digest"] for m in modelos if m["name"] in (nome, f"{nome}:latest")), "")


import torch  # noqa: E402
from peft import PeftModel  # noqa: E402
from transformers import AutoModelForCausalLM, AutoTokenizer  # noqa: E402

base = caminho_modelo()
mesclado = saida / "mesclado"
shutil.rmtree(mesclado, ignore_errors=True)  # sobra de uma exportação interrompida pode ser de um treino antigo: refaz sempre
print("1/3 merge do adaptador na base (bf16, CPU)...")
modelo = AutoModelForCausalLM.from_pretrained(base, dtype=torch.bfloat16, device_map={"": "cpu"}, use_kernels=False)
modelo = PeftModel.from_pretrained(modelo, saida / "adaptador").merge_and_unload()
modelo.save_pretrained(mesclado, safe_serialization=True)
AutoTokenizer.from_pretrained(base).save_pretrained(mesclado)
del modelo

print("2/3 conversão para GGUF (conversor oficial do llama.cpp)...")
conv = llama_cpp()
gguf_ajustado = saida / "ajustado.gguf"
gguf_base = pasta_cache() / "gguf" / f"base-{REVISAO[:10]}.gguf"  # a base não muda: converte uma vez só
base_regravada = pasta_cache() / "base-regravada" / REVISAO[:10]
if not gguf_base.exists() and not (base_regravada / "model.safetensors").exists():
    # A base passa pelo MESMO caminho do ajustado (carrega e regrava com o Transformers) antes de converter: sem isso
    # o arquivo original, que guarda o lm_head repetido, viraria um GGUF de outro tamanho.
    modelo_base = AutoModelForCausalLM.from_pretrained(base, dtype=torch.bfloat16, device_map={"": "cpu"}, use_kernels=False)
    modelo_base.save_pretrained(base_regravada, safe_serialization=True)
    AutoTokenizer.from_pretrained(base).save_pretrained(base_regravada)
    del modelo_base
converter(base_regravada, gguf_base, conv)
shutil.rmtree(base_regravada.parent, ignore_errors=True)  # já virou GGUF: não precisa ocupar mais 1,2 GB
if gguf_ajustado.exists():
    gguf_ajustado.unlink()
converter(mesclado, gguf_ajustado, conv)

print("3/3 registrando no Ollama...")
registrar(NOME_BASE_OLLAMA, gguf_base)
registrar(NOME_AJUSTADO_OLLAMA, gguf_ajustado)

exemplo = tarefa.gerar_pool(semente=3, n=1, frac_variantes=0)[0]
corpo = json.dumps({"model": NOME_AJUSTADO_OLLAMA, "stream": False, "think": False, "messages": tarefa.mensagens_ajustado(exemplo["texto"]), "options": {"temperature": 0}}).encode()
req = urllib.request.Request((os.environ.get("OLLAMA_URL") or "http://localhost:11434").rstrip("/") + "/api/chat", data=corpo, headers={"Content-Type": "application/json"})
with urllib.request.urlopen(req, timeout=600) as r:
    resposta = json.load(r)["message"]["content"]
print(f"\nteste rápido\n  chamado:  {exemplo['texto']}\n  esperado: {exemplo['rotulo']}\n  ajustado: {resposta.strip()}")

treino = json.loads((saida / "treino.json").read_text(encoding="utf-8"))
escrever_json(saida / "exportacao.json", {
    "modelo_base": REPO, "revisao": REVISAO, "llama_cpp": {"tag": LLAMA_CPP_TAG, "commit": LLAMA_CPP_COMMIT},
    "ollama_base": NOME_BASE_OLLAMA, "ollama_ajustado": NOME_AJUSTADO_OLLAMA,
    "digest_base": digest(NOME_BASE_OLLAMA), "digest_ajustado": digest(NOME_AJUSTADO_OLLAMA),
    "gguf_ajustado_sha256": sha256_arquivo(gguf_ajustado), "gguf_ajustado_mb": round(gguf_ajustado.stat().st_size / 2**20),
    "adaptador_sha256": sha256_arquivo(saida / "adaptador" / "adapter_model.safetensors"),
    "treino_adaptador_sha256": treino["adaptador_sha256"], "precisao": "f16", "template": "qwen3-sem-raciocinio",
})
shutil.rmtree(mesclado, ignore_errors=True)  # o merge em safetensors já virou GGUF
print("\nPróximos passos: npm run lab -- qlora-tarefa-estreita --rodar comparar.py   (validação)\n                 npm run lab:avaliar -- qlora-tarefa-estreita                   (teste)")
