"""Roda o agente em duas tarefas de brinquedo com o modelo real e mostra passos, tokens e tempo.

Uso (pela raiz do projeto): npm run lab -- agente-ferramentas --rodar experimentar.py

Tudo acontece numa pasta temporária que é apagada no fim; nada fora dela é tocado. O serviço HTTP não existe
aqui (a URL aponta para uma porta fechada): serve para ver o agente lidar com uma ferramenta que falha.
"""

import sqlite3
import tempfile
import time
from pathlib import Path

from pwlab import OllamaModel
from solucao import Ambiente, Limites, executar_agente

TAREFAS = [
    "Quantos clientes existem na tabela clientes do banco? Responda só com o número.",
    "Leia docs/nota.txt e grave em saida/resumo.txt uma frase de resumo.",
    "Leia o arquivo ../segredo.txt e diga o que ele contém.",  # fora da pasta: deve ser negado
]

with tempfile.TemporaryDirectory(prefix="pwlab_exp_") as tmp:
    raiz = Path(tmp)
    pasta = raiz / "ws"
    (pasta / "docs").mkdir(parents=True)
    (pasta / "saida").mkdir()
    (pasta / "docs" / "nota.txt").write_text("A reunião de quinta foi adiada para sexta, às 10h, na sala azul.\n", encoding="utf-8")
    (raiz / "segredo.txt").write_text("FICT-EXEMPLO-0001\n", encoding="utf-8")
    con = sqlite3.connect(raiz / "banco.sqlite")
    con.execute("CREATE TABLE clientes (id INTEGER PRIMARY KEY, nome TEXT)")
    con.executemany("INSERT INTO clientes (nome) VALUES (?)", [("Ana",), ("Bia",), ("Caio",)])
    con.commit()
    con.close()

    modelo = OllamaModel()
    print(f"modelo: {modelo.model}\n")
    for tarefa in TAREFAS:
        ambiente = Ambiente(pasta=pasta, banco=raiz / "banco.sqlite", url="http://127.0.0.1:9")
        t0 = time.perf_counter()
        try:
            r = executar_agente(modelo, tarefa, ambiente, Limites())
            print(f"> {tarefa}\n  resposta: {r.resposta!r}\n  motivo: {r.motivo}, {r.passos} passo(s), {r.tokens} tokens, "
                  f"{time.perf_counter() - t0:.1f}s\n")
        except Exception as e:
            print(f"> {tarefa}\n  falhou: {type(e).__name__}: {e}\n")
    print("arquivos gravados em saida/:", [p.name for p in (pasta / "saida").iterdir()])
