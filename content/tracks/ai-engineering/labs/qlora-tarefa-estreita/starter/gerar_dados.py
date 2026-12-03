"""Gera os dados de treino (PRONTO): `dados/pool.jsonl`, com chamados e rótulos, e mostra alguns.

    npm run lab -- qlora-tarefa-estreita --rodar gerar_dados.py

O `treinar.py` faz isso sozinho se o arquivo não existir. Rode este para ler os dados ANTES de treinar: o que o
modelo vai aprender é exatamente o que está aí. Repare nas quase cópias (mesmo chamado com outra saudação):
o `pool.jsonl` não marca quais são, e é por isso que a divisão ingênua vaza.
"""

from pathlib import Path

import tarefa

pool = tarefa.gerar_pool()
tarefa.escrever_jsonl(Path("dados") / "pool.jsonl", pool)
print(f"{len(pool)} exemplos em dados/pool.jsonl\n")
for e in pool[:6]:
    print(f"- {e['texto']}\n  => {e['rotulo']}\n")
