"""Baixa o modelo base (uma vez) para a pasta de cache do projeto: PRONTO.

    npm run lab -- qlora-tarefa-estreita --rodar baixar_modelo.py

Qwen/Qwen3-0.6B, licença Apache 2.0, repositório oficial no Hugging Face, na revisão (commit) fixada em
`apoio_treino.py`. Baixa só os pesos, o tokenizador e as configurações (cerca de 1,5 GB). Nada é enviado ao
Hugging Face e nenhuma conta ou token é necessário. O cache fica em `.runner/treino-cache` (ignorado pelo git).
"""

from huggingface_hub import snapshot_download

from apoio_treino import ARQUIVOS_DO_MODELO, REPO, REVISAO, pasta_cache

pasta = snapshot_download(REPO, revision=REVISAO, cache_dir=pasta_cache() / "hub", allow_patterns=ARQUIVOS_DO_MODELO)
print(f"Modelo base pronto: {REPO} @ {REVISAO[:10]} (Apache 2.0)")
print(f"Cache: {pasta_cache()}")
