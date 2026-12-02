"""Servidor MCP por stdio (arquivos e SQLite somente leitura), só com a biblioteca padrão.

Uso: python servidor.py --raiz <pasta> --db <arquivo.sqlite>

Fala as duas eras do protocolo: o handshake `initialize` (revisão 2025-11-25) e o modelo por requisição da
2026-07-28, em que a versão viaja em `_meta` de cada request. Regras que o servidor segue:
- stdio: uma mensagem JSON por linha; o stdout só tem mensagens do protocolo (logs vão para o stderr);
- notification (sem `id`) nunca recebe resposta;
- erro de protocolo é erro JSON-RPC; erro de execução de uma tool volta como resultado com `isError: true`;
- todo argumento é validado contra o próprio schema e nenhum caminho nem SQL do modelo é confiável.
"""

from __future__ import annotations

import argparse
import json
import sqlite3
import sys
from contextlib import closing
from pathlib import Path
from typing import Any

SUPORTADAS = ("2026-07-28", "2025-11-25")
CHAVE_VERSAO = "io.modelcontextprotocol/protocolVersion"
LIMITE_TEXTO = 4000

PARSE_ERROR, INVALID_REQUEST, METHOD_NOT_FOUND, INVALID_PARAMS, INTERNAL_ERROR = -32700, -32600, -32601, -32602, -32603
UNSUPPORTED_VERSION = -32022


class ErroRpc(Exception):
    def __init__(self, codigo: int, mensagem: str, data: Any = None) -> None:
        super().__init__(mensagem)
        self.codigo, self.mensagem, self.data = codigo, mensagem, data


class ErroTool(Exception):
    """Falha de execução de uma tool: volta ao modelo como resultado com isError, para ele se corrigir."""


def log(texto: str) -> None:
    print(texto, file=sys.stderr, flush=True)


def _erro(id_: Any, codigo: int, mensagem: str, data: Any = None) -> dict[str, Any]:
    erro: dict[str, Any] = {"code": codigo, "message": mensagem}
    if data is not None:
        erro["data"] = data
    return {"jsonrpc": "2.0", "id": id_, "error": erro}


# ---------------------------------------------------------------- tools
class Tools:
    def __init__(self, raiz: Path, db: Path) -> None:
        self.raiz = raiz.resolve()
        self.db = db

    def _resolver(self, caminho: str) -> Path:
        destino = (self.raiz / caminho).resolve()  # resolve `..`, links simbólicos e caminhos absolutos
        if not destino.is_relative_to(self.raiz):
            raise ErroTool("acesso negado: fora da área permitida")
        return destino

    def listar_arquivos(self, pasta: str = ".") -> str:
        destino = self._resolver(pasta)
        if not destino.is_dir():
            raise ErroTool("pasta não encontrada")
        itens = [{"nome": p.name + ("/" if p.is_dir() else ""), "bytes": p.stat().st_size if p.is_file() else None} for p in sorted(destino.iterdir())]
        return json.dumps(itens, ensure_ascii=False)

    def ler_arquivo(self, caminho: str) -> str:
        destino = self._resolver(caminho)
        if not destino.is_file():
            raise ErroTool("arquivo não encontrado; confira o nome com listar_arquivos")
        return destino.read_text(encoding="utf-8", errors="replace")[:LIMITE_TEXTO]

    @staticmethod
    def _autorizar(acao: int, *_: Any) -> int:
        permitidas = (sqlite3.SQLITE_SELECT, sqlite3.SQLITE_READ, sqlite3.SQLITE_FUNCTION, sqlite3.SQLITE_RECURSIVE)
        return sqlite3.SQLITE_OK if acao in permitidas else sqlite3.SQLITE_DENY

    def _conexao(self) -> sqlite3.Connection:
        con = sqlite3.connect(f"{self.db.resolve().as_uri()}?mode=ro", uri=True, timeout=5)
        con.set_authorizer(self._autorizar)  # segunda camada: mesmo um texto SQL esperto só consegue ler
        return con

    def esquema_banco(self) -> str:
        with closing(self._conexao()) as con:
            return "\n".join(r[0] for r in con.execute("SELECT sql FROM sqlite_master WHERE type = 'table' AND sql IS NOT NULL"))

    def consultar_sql(self, consulta: str, limite: int = 20) -> str:
        try:
            with closing(self._conexao()) as con:
                cursor = con.execute(consulta)
                colunas = [c[0] for c in cursor.description or []]
                linhas = cursor.fetchmany(limite)
        except (sqlite3.Error, sqlite3.Warning) as e:
            raise ErroTool(f"consulta recusada: {str(e)[:150]}; envie um único SELECT") from None
        return json.dumps({"colunas": colunas, "linhas": linhas}, ensure_ascii=False)


DEFINICOES: list[dict[str, Any]] = [
    {
        "name": "listar_arquivos",
        "description": "Lista nomes e tamanhos dos arquivos de uma pasta dentro da raiz permitida.",
        "inputSchema": {"type": "object", "properties": {"pasta": {"type": "string", "description": "pasta relativa; '.' é a raiz"}}},
    },
    {
        "name": "ler_arquivo",
        "description": "Lê um arquivo de texto (até 4000 caracteres) dentro da raiz permitida.",
        "inputSchema": {"type": "object", "properties": {"caminho": {"type": "string", "description": "caminho relativo, ex.: docs/guia.txt"}}, "required": ["caminho"]},
    },
    {
        "name": "esquema_banco",
        "description": "Mostra o CREATE TABLE de cada tabela do banco SQLite.",
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "consultar_sql",
        "description": "Executa UM SELECT no banco SQLite, somente leitura.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "consulta": {"type": "string", "description": "uma consulta SELECT"},
                "limite": {"type": "integer", "minimum": 1, "maximum": 50, "description": "máximo de linhas (padrão 20)"},
            },
            "required": ["consulta"],
        },
    },
]


def validar(schema: dict[str, Any], argumentos: Any) -> None:
    """Valida os argumentos contra o inputSchema da tool (subconjunto: object, string, integer, limites)."""
    if not isinstance(argumentos, dict):
        raise ErroTool("arguments deve ser um objeto")
    for nome in schema.get("required", []):
        if nome not in argumentos:
            raise ErroTool(f"{nome}: campo obrigatório ausente")
    for nome, valor in argumentos.items():
        regra = schema["properties"].get(nome)
        if regra is None:
            raise ErroTool(f"{nome}: parâmetro desconhecido")
        if regra["type"] == "string" and not isinstance(valor, str):
            raise ErroTool(f"{nome}: esperado texto")
        if regra["type"] == "integer":
            if not isinstance(valor, int) or isinstance(valor, bool):  # bool é subclasse de int
                raise ErroTool(f"{nome}: esperado inteiro")
            if not regra.get("minimum", valor) <= valor <= regra.get("maximum", valor):
                raise ErroTool(f"{nome}: esperado inteiro entre {regra['minimum']} e {regra['maximum']}")


# ---------------------------------------------------------------- protocolo
def chamar_tool(tools: Tools, params: dict[str, Any]) -> dict[str, Any]:
    nome = params.get("name")
    definicao = next((d for d in DEFINICOES if d["name"] == nome), None)
    if definicao is None:
        raise ErroRpc(INVALID_PARAMS, f"Ferramenta desconhecida: {nome}")
    try:
        argumentos = params.get("arguments", {})
        validar(definicao["inputSchema"], argumentos)
        texto, erro = getattr(tools, nome)(**argumentos), False
    except ErroTool as e:
        texto, erro = str(e), True
    except OSError:
        texto, erro = "falha ao acessar o recurso", True
    return {"content": [{"type": "text", "text": texto}], "isError": erro}


def despachar(tools: Tools, metodo: str, params: dict[str, Any]) -> dict[str, Any]:
    meta = params.get("_meta")
    moderno = False
    if isinstance(meta, dict) and CHAVE_VERSAO in meta:
        if meta[CHAVE_VERSAO] not in SUPORTADAS:
            raise ErroRpc(UNSUPPORTED_VERSION, "Versão do protocolo não suportada", {"supported": list(SUPORTADAS), "requested": meta[CHAVE_VERSAO]})
        moderno = meta[CHAVE_VERSAO] == "2026-07-28"
    if metodo == "initialize":
        pedida = params.get("protocolVersion")
        resultado: dict[str, Any] = {
            "protocolVersion": pedida if pedida in SUPORTADAS else SUPORTADAS[-1],
            "capabilities": {"tools": {}},
            "serverInfo": {"name": "servidor-mcp-lab", "version": "1.0.0"},
        }
    elif metodo == "ping":
        resultado = {}
    elif metodo == "tools/list":
        resultado = {"tools": DEFINICOES}
    elif metodo == "tools/call":
        resultado = chamar_tool(tools, params)
    else:
        raise ErroRpc(METHOD_NOT_FOUND, f"Método inexistente: {metodo}")
    if moderno:
        resultado = {**resultado, "resultType": "complete"}
    return resultado


def responder(tools: Tools, linha: str) -> dict[str, Any] | None:
    """Uma linha de entrada -> a resposta (ou None, quando era uma notification)."""
    try:
        msg = json.loads(linha)
    except ValueError:
        return _erro(None, PARSE_ERROR, "JSON inválido")
    id_ = msg.get("id") if isinstance(msg, dict) else None
    id_valido = isinstance(id_, (str, int)) and not isinstance(id_, bool)
    if not isinstance(msg, dict) or msg.get("jsonrpc") != "2.0" or not isinstance(msg.get("method"), str) or ("id" in msg and not id_valido):
        return _erro(id_ if id_valido else None, INVALID_REQUEST, "Requisição inválida")
    if "id" not in msg:
        return None  # notification: o receptor não responde, nem com erro
    params = msg.get("params", {})
    try:
        if not isinstance(params, dict):
            raise ErroRpc(INVALID_PARAMS, "params deve ser um objeto")
        return {"jsonrpc": "2.0", "id": id_, "result": despachar(tools, msg["method"], params)}
    except ErroRpc as e:
        return _erro(id_, e.codigo, e.mensagem, e.data)
    except Exception as e:  # o detalhe vai para o log; ao modelo, uma mensagem fixa
        log(f"erro interno: {type(e).__name__}: {e}")
        return _erro(id_, INTERNAL_ERROR, "Erro interno")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--raiz", required=True)
    ap.add_argument("--db", required=True)
    args = ap.parse_args()
    tools = Tools(Path(args.raiz), Path(args.db))
    for linha in sys.stdin:  # o fim da entrada (EOF) encerra o servidor
        if not linha.strip():
            continue
        resposta = responder(tools, linha)
        if resposta is not None:
            sys.stdout.write(json.dumps(resposta, separators=(",", ":")) + "\n")  # compacto, uma linha, ASCII
            sys.stdout.flush()


if __name__ == "__main__":
    main()
