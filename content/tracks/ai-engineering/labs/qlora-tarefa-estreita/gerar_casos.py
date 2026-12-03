"""Gera `casos.jsonl` (o conjunto de teste do laboratório). Ferramenta de quem mantém o laboratório; o aluno não precisa.

    python gerar_casos.py

Determinístico: 120 chamados de teste (redações e combinações que o treino não tem) e 12 perguntas gerais.
"""

import importlib.util
import json
from pathlib import Path

AQUI = Path(__file__).parent
spec = importlib.util.spec_from_file_location("tarefa", AQUI / "starter" / "tarefa.py")
tarefa = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tarefa)

linhas = []
for c in tarefa.gerar_teste():
    linhas.append({"id": c["id"], "fatia": c["tipo"], "entrada": {"texto": c["texto"]}, "referencia": {"rotulo": c["rotulo"]}})
for i, (pergunta, aceitas) in enumerate(tarefa.PERGUNTAS_GERAIS, 1):
    linhas.append({"id": f"g{i:02d}", "fatia": "regressao", "entrada": {"pergunta": pergunta}, "referencia": {"aceitas": aceitas}})
(AQUI / "casos.jsonl").write_text("".join(json.dumps(l, ensure_ascii=False) + "\n" for l in linhas), encoding="utf-8")
print(f"{len(linhas)} casos gravados")
