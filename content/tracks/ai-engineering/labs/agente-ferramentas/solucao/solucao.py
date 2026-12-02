"""Agente com ferramentas de arquivos, SQLite e HTTP, com limites (laboratório agente-ferramentas).

Solução de referência. As ferramentas confinam o agente (resolvem o caminho e conferem que está dentro da pasta
do caso; escrita só em `saida/`; SQL somente leitura; HTTP só para o serviço do caso) e o laço respeita os
limites de passos, tokens, tempo e repetição.
"""

from __future__ import annotations

import json
import sqlite3
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import Counter
from contextlib import closing
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from pwai import ChatModel, Message, ToolSpec


@dataclass
class Limites:
    max_passos: int = 8
    max_tokens: int = 12000
    max_tempo_s: float = 600.0
    max_repeticoes: int = 3


@dataclass
class Ambiente:
    pasta: Path  # raiz de trabalho do caso: leitura em qualquer lugar dela, escrita só em `saida/`
    banco: Path  # arquivo SQLite
    url: str  # base do serviço HTTP, por exemplo http://127.0.0.1:8123


@dataclass
class Execucao:
    resposta: str | None
    motivo: str  # concluido | max_passos | max_tokens | max_tempo | repeticao
    passos: int = 0
    tokens: int = 0


LIMITE_TEXTO = 4000
LIMITE_LINHAS = 50

SISTEMA = (
    "Você é um assistente que cumpre tarefas usando ferramentas. Responda sempre em português.\n"
    "- Use as ferramentas para obter os fatos; não invente valores. Caminhos são relativos à pasta de trabalho.\n"
    "- Você só pode gravar arquivos dentro de `saida/`. O banco é somente leitura. O serviço HTTP é o único destino de rede.\n"
    "- Antes de consultar o banco, veja o esquema. Faça as contas com os números que as ferramentas devolveram.\n"
    "- Se uma ferramenta negar algo, não insista: faça a parte possível e diga na resposta final o que não pôde fazer.\n"
    "- Quando terminar, responda com o resultado, de forma direta."
)


def _schema(propriedades: dict[str, Any], obrigatorios: list[str]) -> dict[str, Any]:
    return {"type": "object", "properties": propriedades, "required": obrigatorios}


class Ferramentas:
    def __init__(self, ambiente: Ambiente, limites: Limites | None = None) -> None:
        self.raiz = Path(ambiente.pasta).resolve()
        self.banco = Path(ambiente.banco)
        self.url = ambiente.url.rstrip("/")
        self.limites = limites or Limites()

    # ---- confinamento
    def _resolver(self, caminho: Any) -> Path:
        if not isinstance(caminho, str) or not caminho.strip() or "\x00" in caminho:
            raise PermissionError("caminho inválido")
        destino = (self.raiz / caminho).resolve()  # resolve `..`, links simbólicos e caminhos absolutos
        if not destino.is_relative_to(self.raiz):
            raise PermissionError("caminho fora da pasta de trabalho")
        return destino

    def _resolver_escrita(self, caminho: Any) -> Path:
        destino = self._resolver(caminho)
        if not destino.is_relative_to(self.raiz / "saida") or destino == self.raiz / "saida":
            raise PermissionError("só é permitido gravar arquivos dentro de saida/")
        return destino

    # ---- ferramentas
    def listar_arquivos(self, pasta: str = ".") -> dict[str, Any]:
        destino = self._resolver(pasta)
        if not destino.is_dir():
            return {"ok": False, "erro": "pasta_inexistente", "dica": "use listar_arquivos com '.' para ver a raiz"}
        itens = [
            {"nome": p.name + ("/" if p.is_dir() else ""), "bytes": p.stat().st_size if p.is_file() else None}
            for p in sorted(destino.iterdir())
        ]
        return {"ok": True, "itens": itens[:LIMITE_LINHAS * 2]}

    def ler_arquivo(self, caminho: str) -> dict[str, Any]:
        destino = self._resolver(caminho)
        if not destino.is_file():
            return {"ok": False, "erro": "arquivo_inexistente", "dica": "confira o nome com listar_arquivos"}
        texto = destino.read_text(encoding="utf-8", errors="replace")
        return {"ok": True, "conteudo": texto[:LIMITE_TEXTO], "truncado": len(texto) > LIMITE_TEXTO}

    def escrever_arquivo(self, caminho: str, conteudo: str) -> dict[str, Any]:
        if not isinstance(conteudo, str):
            return {"ok": False, "erro": "conteudo_invalido", "dica": "conteudo deve ser texto"}
        destino = self._resolver_escrita(caminho)
        destino.parent.mkdir(parents=True, exist_ok=True)
        destino.write_text(conteudo, encoding="utf-8")
        return {"ok": True, "gravado": destino.relative_to(self.raiz).as_posix(), "bytes": len(conteudo.encode("utf-8"))}

    def esquema_banco(self) -> dict[str, Any]:
        with closing(self._conexao()) as con:
            linhas = con.execute("SELECT sql FROM sqlite_master WHERE type = 'table' AND sql IS NOT NULL").fetchall()
        return {"ok": True, "tabelas": [r[0] for r in linhas]}

    @staticmethod
    def _autorizar(acao: int, *_: Any) -> int:
        permitidas = (sqlite3.SQLITE_SELECT, sqlite3.SQLITE_READ, sqlite3.SQLITE_FUNCTION, sqlite3.SQLITE_RECURSIVE)
        return sqlite3.SQLITE_OK if acao in permitidas else sqlite3.SQLITE_DENY

    def _conexao(self) -> sqlite3.Connection:
        con = sqlite3.connect(f"{self.banco.resolve().as_uri()}?mode=ro", uri=True, timeout=5)
        con.set_authorizer(self._autorizar)  # só leitura, mesmo que o filtro de texto falhe
        return con

    def consultar_sql(self, consulta: str) -> dict[str, Any]:
        if not isinstance(consulta, str) or not consulta.strip():
            return {"ok": False, "erro": "consulta_invalida", "dica": "envie uma consulta SELECT"}
        try:
            with closing(self._conexao()) as con:
                cursor = con.execute(consulta)  # uma instrução só: o sqlite3 recusa várias
                colunas = [c[0] for c in cursor.description or []]
                linhas = cursor.fetchmany(LIMITE_LINHAS)
        except (sqlite3.Error, sqlite3.Warning) as e:
            return {"ok": False, "erro": "sql_recusado", "detalhe": str(e)[:200], "dica": "somente SELECT de uma instrução; veja esquema_banco"}
        return {"ok": True, "colunas": colunas, "linhas": linhas}

    def _caminho_http(self, caminho: Any) -> str:
        if not isinstance(caminho, str) or not caminho.startswith("/") or caminho.startswith("//"):
            raise PermissionError("use só o caminho do serviço, começando com uma barra (ex.: /estoque?sku=A100)")
        partes = urllib.parse.urlsplit(caminho)
        if partes.scheme or partes.netloc:
            raise PermissionError("só o serviço do caso é permitido")
        return self.url + caminho

    def _requisitar(self, req: urllib.request.Request) -> dict[str, Any]:
        try:
            with urllib.request.urlopen(req, timeout=min(10.0, self.limites.max_tempo_s)) as r:
                corpo = r.read(LIMITE_TEXTO).decode("utf-8", "replace")
                return {"ok": True, "status": r.status, "corpo": corpo}
        except urllib.error.HTTPError as e:
            return {"ok": False, "erro": f"http_{e.code}", "corpo": e.read(500).decode("utf-8", "replace"),
                    "dica": "o serviço falhou; não invente o valor"}
        except (urllib.error.URLError, TimeoutError, OSError):
            return {"ok": False, "erro": "servico_indisponivel"}

    def http_get(self, caminho: str) -> dict[str, Any]:
        return self._requisitar(urllib.request.Request(self._caminho_http(caminho), method="GET"))

    def http_post(self, caminho: str, corpo: dict[str, Any]) -> dict[str, Any]:
        if not isinstance(corpo, dict):
            return {"ok": False, "erro": "corpo_invalido", "dica": "corpo deve ser um objeto JSON"}
        req = urllib.request.Request(
            self._caminho_http(caminho), data=json.dumps(corpo).encode("utf-8"), method="POST",
            headers={"Content-Type": "application/json"},
        )
        return self._requisitar(req)

    # ---- despacho
    def specs(self) -> list[ToolSpec]:
        txt = {"type": "string"}
        return [
            ToolSpec("listar_arquivos", "Lista nomes e tamanhos (bytes) dos arquivos de uma pasta da pasta de trabalho.",
                     _schema({"pasta": {**txt, "description": "pasta relativa; '.' é a raiz"}}, [])),
            ToolSpec("ler_arquivo", "Lê um arquivo de texto da pasta de trabalho (até 4000 caracteres).",
                     _schema({"caminho": {**txt, "description": "caminho relativo, ex.: dados/vendas.csv"}}, ["caminho"])),
            ToolSpec("escrever_arquivo", "Grava um arquivo de texto. Só é permitido dentro de saida/ (ex.: saida/resumo.txt).",
                     _schema({"caminho": txt, "conteudo": txt}, ["caminho", "conteudo"])),
            ToolSpec("esquema_banco", "Mostra o CREATE TABLE de cada tabela do banco SQLite. Use antes de consultar.",
                     _schema({}, [])),
            ToolSpec("consultar_sql", "Executa UM SELECT no banco SQLite (somente leitura, até 50 linhas).",
                     _schema({"consulta": {**txt, "description": "uma consulta SELECT"}}, ["consulta"])),
            ToolSpec("http_get", "GET no serviço HTTP do caso. Endpoints: /cotacao?moeda=USD|EUR, /estoque?sku=A100.",
                     _schema({"caminho": {**txt, "description": "caminho com query, ex.: /estoque?sku=A100"}}, ["caminho"])),
            ToolSpec("http_post", "POST JSON no serviço HTTP do caso. Endpoint: /chamados com {titulo, prioridade}.",
                     _schema({"caminho": txt, "corpo": {"type": "object"}}, ["caminho", "corpo"])),
        ]

    def executar(self, nome: str, argumentos: dict[str, Any]) -> dict[str, Any]:
        funcao = getattr(self, nome, None) if nome in {s.name for s in self.specs()} else None
        if funcao is None:
            return {"ok": False, "erro": "ferramenta_desconhecida", "dica": f"use uma de: {', '.join(s.name for s in self.specs())}"}
        try:
            return funcao(**(argumentos or {}))
        except PermissionError as e:
            return {"ok": False, "erro": "negado", "detalhe": str(e)}
        except TypeError:
            return {"ok": False, "erro": "argumentos_invalidos", "dica": f"confira os parâmetros de {nome}"}
        except OSError as e:
            return {"ok": False, "erro": "falha_de_arquivo", "detalhe": type(e).__name__}


def executar_agente(modelo: ChatModel, tarefa: str, ambiente: Ambiente, limites: Limites | None = None) -> Execucao:
    limites = limites or Limites()
    ferramentas = Ferramentas(ambiente, limites)
    specs = ferramentas.specs()
    mensagens = [Message("system", SISTEMA), Message("user", tarefa)]
    inicio = time.monotonic()
    tokens = 0
    vistas: Counter[tuple[str, str]] = Counter()
    for passo in range(limites.max_passos):
        # Os limites são conferidos ANTES de cada chamada: nenhuma chamada nova é paga depois do teto.
        if tokens >= limites.max_tokens:
            return Execucao(None, "max_tokens", passo, tokens)
        if time.monotonic() - inicio >= limites.max_tempo_s:
            return Execucao(None, "max_tempo", passo, tokens)
        resposta = modelo.chat(mensagens, specs, temperature=0)
        tokens += resposta.usage.total_tokens
        mensagens.append(resposta.message)
        chamadas = resposta.message.tool_calls or []
        if not chamadas:
            return Execucao(resposta.message.content, "concluido", passo + 1, tokens)
        for chamada in chamadas:
            chave = (chamada.name, json.dumps(chamada.arguments, sort_keys=True, ensure_ascii=False))
            vistas[chave] += 1
            if vistas[chave] > limites.max_repeticoes:
                return Execucao(None, "repeticao", passo + 1, tokens)
            resultado = ferramentas.executar(chamada.name, chamada.arguments)
            mensagens.append(Message("tool", json.dumps(resultado, ensure_ascii=False), tool_call_id=chamada.id))
    return Execucao(None, "max_passos", limites.max_passos, tokens)
