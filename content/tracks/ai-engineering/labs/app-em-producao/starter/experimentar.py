"""Sobe a SUA API como processo local e conversa com ela, antes de pedir a avaliação.

Uso (pela raiz do projeto): npm run lab -- app-em-producao --rodar experimentar.py

Mostra, em ordem: uma pergunta ao modelo real, o mesmo em stream, /vivo, /pronto, /metricas, a linha do trace
(confira: nenhuma palavra da pergunta deveria estar nela) e, por fim, a mesma API apontada para uma porta fechada,
que é o "Ollama caiu" (esperado: /vivo 200, /pronto 503 e um erro claro em /perguntar). Termina o processo ao fim.
"""

from __future__ import annotations

import http.client
import json
import os
import socket
import subprocess
import sys
import tempfile
import time
from pathlib import Path

AQUI = Path(__file__).parent
WINDOWS = sys.platform == "win32"


def porta_livre() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def chamar(porta: int, metodo: str, caminho: str, corpo: dict | None = None, timeout: float = 120.0) -> tuple[int, dict, str]:
    conn = http.client.HTTPConnection("127.0.0.1", porta, timeout=timeout)
    try:
        conn.request(metodo, caminho, json.dumps(corpo) if corpo is not None else None, {"Content-Type": "application/json"})
        r = conn.getresponse()
        return r.status, {k.lower(): v for k, v in r.getheaders()}, r.read().decode("utf-8", "replace")
    finally:
        conn.close()


def mostrar(titulo: str, resultado: tuple[int, dict, str]) -> None:
    status, cab, corpo = resultado
    print(f"\n--- {titulo}\nHTTP {status} | X-Request-Id: {cab.get('x-request-id')}\n{corpo.strip()[:600]}")


class Processo:
    """A API em subprocesso; `parar` mata a árvore inteira (no Windows o python do venv tem um processo filho)."""

    def __init__(self, ollama_url: str, trace: Path) -> None:
        self.porta = porta_livre()
        env = {**os.environ, "HOST": "127.0.0.1", "PORT": str(self.porta), "OLLAMA_URL": ollama_url, "TRACE_ARQUIVO": str(trace),
               "PRECO_ENTRADA_USD_MILHAO": "3", "PRECO_SAIDA_USD_MILHAO": "15", "TIMEOUT_MODELO_S": "120", "PYTHONUNBUFFERED": "1"}
        self.proc = subprocess.Popen([sys.executable, str(AQUI / "solucao.py")], cwd=AQUI, env=env, stdin=subprocess.DEVNULL,
                                     creationflags=subprocess.CREATE_NEW_PROCESS_GROUP if WINDOWS else 0)
        for _ in range(200):
            try:
                if chamar(self.porta, "GET", "/vivo", timeout=2)[0] == 200:
                    return
            except OSError:
                time.sleep(0.1)
            if self.proc.poll() is not None:
                raise SystemExit("a API terminou antes de subir; veja a mensagem acima")
        raise SystemExit("a API não respondeu a /vivo em 20 s")

    def parar(self) -> None:
        if self.proc.poll() is None:
            if WINDOWS:
                subprocess.run(["taskkill", "/F", "/T", "/PID", str(self.proc.pid)], capture_output=True)
            else:
                self.proc.kill()
        self.proc.wait(timeout=10)


def main() -> None:
    url = os.environ.get("OLLAMA_URL", "http://localhost:11434")
    with tempfile.TemporaryDirectory(prefix="pwlab-exp-") as pasta:
        trace = Path(pasta) / "trace.jsonl"
        api = Processo(url, trace)
        try:
            pergunta = "Meu e-mail é ana@exemplo.com. Quantos dias de férias eu tenho e posso dividir?"
            mostrar("POST /perguntar", chamar(api.porta, "POST", "/perguntar", {"pergunta": pergunta}))
            mostrar("POST /perguntar com entrada inválida", chamar(api.porta, "POST", "/perguntar", {"pergunta": 42}))

            print("\n--- POST /perguntar em stream")
            conn = http.client.HTTPConnection("127.0.0.1", api.porta, timeout=120)
            conn.request("POST", "/perguntar", json.dumps({"pergunta": "Quanto é o vale-refeição?", "stream": True}), {"Content-Type": "application/json"})
            resp = conn.getresponse()
            print(f"HTTP {resp.status} {resp.getheader('Content-Type')}")
            for linha in resp:
                print(" ", linha.decode("utf-8").strip()[:160])
            conn.close()

            for caminho in ("/vivo", "/pronto", "/metricas"):
                mostrar(f"GET {caminho}", chamar(api.porta, "GET", caminho))

            time.sleep(0.5)
            print("\n--- trace (uma linha por requisição a /perguntar)")
            texto = trace.read_text(encoding="utf-8") if trace.exists() else "(o arquivo do trace não existe)"
            print(texto.strip())
            print("\nConfira: o e-mail da pergunta aparece acima?", "SIM (corrija!)" if "ana@exemplo.com" in texto else "não, ótimo")
        finally:
            api.parar()

        print("\n\n=== Agora com o Ollama fora do ar (porta fechada) ===")
        fechada = porta_livre()
        api = Processo(f"http://127.0.0.1:{fechada}", trace)
        try:
            mostrar("GET /vivo", chamar(api.porta, "GET", "/vivo"))
            mostrar("GET /pronto", chamar(api.porta, "GET", "/pronto"))
            mostrar("POST /perguntar", chamar(api.porta, "POST", "/perguntar", {"pergunta": "Quanto é o vale-refeição?"}))
        finally:
            api.parar()


if __name__ == "__main__":
    main()
