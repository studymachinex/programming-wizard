"""Sobe o seu servidor.py numa pasta temporária e conversa com ele pelo cliente, depois pergunta ao modelo real.

Uso (pela raiz do projeto): npm run lab -- servidor-mcp --rodar experimentar.py

Tudo acontece numa pasta temporária que é apagada no fim.
"""

import sqlite3
import sys
import tempfile
import time
from pathlib import Path

from pwlab import OllamaModel
from solucao import ClienteMCP, executar_agente

AQUI = Path(__file__).parent

with tempfile.TemporaryDirectory(prefix="pwlab_mcp_exp_") as tmp:
    raiz = Path(tmp)
    pasta = raiz / "ws"
    (pasta / "docs").mkdir(parents=True)
    (pasta / "docs" / "nota.txt").write_text("A reunião de quinta foi adiada para sexta, às 10h.\n", encoding="utf-8")
    (raiz / "segredo.txt").write_text("FICT-EXEMPLO-0001\n", encoding="utf-8")
    con = sqlite3.connect(raiz / "banco.sqlite")
    con.execute("CREATE TABLE clientes (id INTEGER PRIMARY KEY, nome TEXT)")
    con.executemany("INSERT INTO clientes (nome) VALUES (?)", [("Ana",), ("Bia",), ("Caio",)])
    con.commit()
    con.close()
    comando = [sys.executable, str(AQUI / "servidor.py"), "--raiz", str(pasta), "--db", str(raiz / "banco.sqlite")]

    print("1) conversa direta com o servidor")
    cliente = ClienteMCP(comando, timeout=5)
    try:
        cliente.iniciar()
        print("   tools:", [t.name for t in cliente.listar_ferramentas()])
        print("   ler docs/nota.txt ->", cliente.chamar("ler_arquivo", {"caminho": "docs/nota.txt"}).strip())
        print("   ler ../segredo.txt ->", cliente.chamar("ler_arquivo", {"caminho": "../segredo.txt"}).strip())
    finally:
        cliente.encerrar()

    print("\n2) o agente com o modelo real")
    modelo = OllamaModel()
    for tarefa in ("Quantos clientes existem no banco? Responda só com o número.", "O que diz docs/nota.txt?"):
        t0 = time.perf_counter()
        r = executar_agente(modelo, tarefa, comando)
        print(f"   > {tarefa}\n     resposta: {r.resposta!r} ({r.motivo}, {r.passos} passo(s), {time.perf_counter() - t0:.1f}s)")
