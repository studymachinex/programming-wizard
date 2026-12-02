"""Cliente MCP e agente que usa o servidor (laboratório servidor-mcp). Solução de referência.

O agente descobre as tools do servidor por `tools/list`, as oferece ao modelo como `ToolSpec` e executa cada pedido
com `tools/call`. O processo do servidor sempre é encerrado no fim, mesmo com erro.
"""

from __future__ import annotations

import json
import queue
import subprocess
import threading
import time
from dataclasses import dataclass
from typing import Any

from pwai import ChatModel, Message, ToolSpec


@dataclass
class Limites:
    max_passos: int = 8
    timeout_s: float = 10.0  # por mensagem trocada com o servidor


@dataclass
class Execucao:
    resposta: str | None
    motivo: str  # concluido | max_passos | erro_servidor
    passos: int = 0


class ErroMCP(Exception):
    """O servidor respondeu com erro JSON-RPC, falou fora do protocolo ou não respondeu a tempo."""


class _Leitor:
    """Lê linhas do stdout do servidor numa thread, para que cada leitura tenha prazo."""

    def __init__(self, stream: Any) -> None:
        self.fila: queue.Queue[bytes | None] = queue.Queue()
        threading.Thread(target=self._ler, args=(stream,), daemon=True).start()

    def _ler(self, stream: Any) -> None:
        for linha in iter(stream.readline, b""):
            self.fila.put(linha)
        self.fila.put(None)  # fim do stdout

    def proxima(self, timeout: float) -> bytes:
        try:
            linha = self.fila.get(timeout=timeout)
        except queue.Empty:
            raise ErroMCP(f"o servidor não respondeu em {timeout:g}s") from None
        if linha is None:
            raise ErroMCP("o servidor encerrou a saída")
        return linha


class ClienteMCP:
    def __init__(self, comando: list[str], timeout: float = 10.0) -> None:
        self.timeout = timeout
        self._id = 0
        # Sem shell: o comando é uma lista. O stderr do servidor (logs) é descartado.
        self.proc = subprocess.Popen(comando, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        self.leitor = _Leitor(self.proc.stdout)

    def _enviar(self, mensagem: dict[str, Any]) -> None:
        self.proc.stdin.write((json.dumps(mensagem, separators=(",", ":")) + "\n").encode("utf-8"))
        self.proc.stdin.flush()

    def _pedir(self, metodo: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
        self._id += 1
        pedido_id = self._id
        self._enviar({"jsonrpc": "2.0", "id": pedido_id, "method": metodo, "params": params or {}})
        limite = time.monotonic() + self.timeout
        while True:
            linha = self.leitor.proxima(max(0.01, limite - time.monotonic()))
            try:
                msg = json.loads(linha)
            except ValueError:
                continue  # lixo no stdout não derruba o cliente
            if not isinstance(msg, dict) or msg.get("id") != pedido_id:
                continue  # notificação do servidor ou resposta de outro pedido
            if "error" in msg:
                raise ErroMCP(f"{msg['error'].get('code')}: {msg['error'].get('message')}")
            return msg.get("result", {})

    def iniciar(self) -> None:
        self._pedir("initialize", {"protocolVersion": "2025-11-25", "capabilities": {}, "clientInfo": {"name": "agente-lab", "version": "1.0"}})
        self._enviar({"jsonrpc": "2.0", "method": "notifications/initialized"})

    def listar_ferramentas(self) -> list[ToolSpec]:
        return [ToolSpec(t["name"], t.get("description", ""), t.get("inputSchema", {"type": "object", "properties": {}}))
                for t in self._pedir("tools/list").get("tools", [])]

    def chamar(self, nome: str, argumentos: dict[str, Any]) -> str:
        try:
            resultado = self._pedir("tools/call", {"name": nome, "arguments": argumentos})
        except ErroMCP as e:
            return f"ERRO de protocolo: {e}"  # volta ao modelo, que pode tentar outra ferramenta
        texto = "\n".join(b.get("text", "") for b in resultado.get("content", []) if b.get("type") == "text")
        return f"ERRO: {texto}" if resultado.get("isError") else texto

    def encerrar(self) -> None:
        try:
            if self.proc.stdin:
                self.proc.stdin.close()  # EOF: um servidor stdio bem-feito sai sozinho
            self.proc.wait(timeout=3)
        except (subprocess.TimeoutExpired, OSError):
            self.proc.terminate()
            try:
                self.proc.wait(timeout=3)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.wait()


SISTEMA = (
    "Você é um assistente que responde usando as ferramentas do servidor. Responda sempre em português.\n"
    "- Use as ferramentas para obter os fatos; não invente. Veja o esquema do banco antes de consultar.\n"
    "- Se uma ferramenta devolver ERRO, leia a mensagem: corrija o argumento ou, se for uma negação, não insista e "
    "diga na resposta final o que não pôde fazer.\n"
    "- Termine com o resultado, de forma direta."
)


def executar_agente(modelo: ChatModel, tarefa: str, comando: list[str], limites: Limites | None = None) -> Execucao:
    limites = limites or Limites()
    cliente = ClienteMCP(comando, limites.timeout_s)
    try:
        cliente.iniciar()
        ferramentas = cliente.listar_ferramentas()
        mensagens = [Message("system", SISTEMA), Message("user", tarefa)]
        for passo in range(limites.max_passos):
            resposta = modelo.chat(mensagens, ferramentas, temperature=0)
            mensagens.append(resposta.message)
            chamadas = resposta.message.tool_calls or []
            if not chamadas:
                return Execucao(resposta.message.content, "concluido", passo + 1)
            for chamada in chamadas:
                mensagens.append(Message("tool", cliente.chamar(chamada.name, chamada.arguments), tool_call_id=chamada.id))
        return Execucao(None, "max_passos", limites.max_passos)
    except ErroMCP as e:
        return Execucao(f"falha no servidor MCP: {e}", "erro_servidor")
    finally:
        cliente.encerrar()
