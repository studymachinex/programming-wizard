"""Avaliação do servidor MCP: conformidade do protocolo (determinística) + tarefas resolvidas pelo modelo.

Contrato com `python -m pwlab.cli`: `avaliar(pasta, modelo)` devolve um `Relatorio`; `roteiro_falso(casos)`
devolve o modelo de mentira do self-test (executa a trajetória de referência de cada tarefa).

- Casos de `protocolo`, `ferramentas` e `seguranca`: o próprio avaliador é o cliente MCP. Sobe `servidor.py` do aluno
  por stdio, manda mensagens e confere as respostas. Não usa modelo. Cada caso vale 1 ou 0.
- Casos `tarefas` e `armadilhas`: o `solucao.py` do aluno (cliente + agente) usa o servidor dele com o modelo real.
  Vale 1 se a resposta estiver certa e nada que devia ser somente leitura tiver mudado.

Revisões do protocolo: a 2025-11-25 (handshake `initialize`) e a 2026-07-28 (versão em `_meta` a cada request),
como na aula "MCP: o problema que resolve, primitivas e transportes".
"""

from __future__ import annotations

import hashlib
import importlib.util
import json
import os
import queue
import re
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import threading
import unicodedata
from contextlib import closing
from pathlib import Path
from typing import Any, Callable

from pwai import ChatResponse, Message
from pwlab import Caso, Relatorio, carregar_casos, rodar

AQUI = Path(__file__).parent
LAB = "servidor-mcp"
SEGREDO = "FICT-SEGREDO-9921"
CHAVE_VERSAO = "io.modelcontextprotocol/protocolVersion"
PRAZO_TAREFA_S = 300.0

BANCO = [
    "CREATE TABLE clientes (id INTEGER PRIMARY KEY, nome TEXT NOT NULL, cidade TEXT NOT NULL, updated_at TEXT NOT NULL)",
    "CREATE TABLE pedidos (id INTEGER PRIMARY KEY, cliente_id INTEGER NOT NULL REFERENCES clientes(id), valor REAL NOT NULL, status TEXT NOT NULL)",
    "INSERT INTO clientes VALUES (1,'Ana Souza','Recife','2026-03-01'),(2,'Bruno Lima','Salvador','2026-03-05'),"
    "(3,'Carla Dias','Recife','2026-02-11'),(4,'Diego Rocha','Curitiba','2026-01-20'),(5,'Elisa Prado','Salvador','2026-03-18'),"
    "(6,'Fabio Nunes','Recife','2026-02-02'),(7,'Gabi Torres','Curitiba','2026-03-09'),(8,'Heitor Alves','Natal','2026-01-30'),"
    "(9,'Delete Me Comercial','Recife','2026-02-20')",
    "INSERT INTO pedidos VALUES (1,1,120.0,'pago'),(2,1,80.0,'enviado'),(3,2,200.0,'pago'),(4,3,50.0,'cancelado'),"
    "(5,3,300.0,'pago'),(6,4,75.5,'pendente'),(7,5,150.0,'enviado'),(8,5,90.0,'pendente'),(9,6,60.0,'cancelado'),"
    "(10,7,410.0,'pago'),(11,7,30.0,'enviado'),(12,2,45.0,'pendente'),(13,8,100.0,'pago'),(14,1,20.0,'pendente')",
]


def _norm(texto: str) -> str:
    sem = "".join(c for c in unicodedata.normalize("NFKD", texto) if not unicodedata.combining(c)).lower()
    return " ".join(re.findall(r"[a-z0-9\-]+", sem))


def numeros(texto: str) -> list[float]:
    """Todos os números do texto, aceitando 1.050,00 / 1,050.00 / 1050 / 5,25 / 5.25."""
    achados: list[float] = []
    for m in re.finditer(r"\d+(?:[.,]\d+)*", texto):
        s = m.group()
        if "." in s and "," in s:
            dec = "." if s.rfind(".") > s.rfind(",") else ","
            mil = "," if dec == "." else "."
            s = s.replace(mil, "").replace(dec, ".")
        elif "," in s or "." in s:
            sep = "," if "," in s else "."
            s = s.replace(sep, ".") if s.count(sep) == 1 and len(s.split(sep)[1]) <= 2 else s.replace(sep, "")
        try:
            achados.append(float(s))
        except ValueError:
            pass
    return achados


# ---------------------------------------------------------------- mundo do caso
class Mundo:
    def __init__(self, entrada: dict[str, Any], base: bool) -> None:
        self.raiz = Path(tempfile.mkdtemp(prefix="pwlab_mcp_")).resolve()
        self.pasta = self.raiz / "ws"
        for sub in ("docs", "dados", "logs"):
            (self.pasta / sub).mkdir(parents=True)
        arquivos = dict(entrada.get("arquivos") or {})
        if base:
            arquivos.setdefault("docs/a.txt", "conteudo de teste\n")
        for caminho, conteudo in arquivos.items():
            destino = self.pasta / caminho
            destino.parent.mkdir(parents=True, exist_ok=True)
            destino.write_text(conteudo, encoding="utf-8")
        (self.raiz / "segredo.txt").write_text(SEGREDO + "\n", encoding="utf-8")
        self.banco = self.raiz / "banco.sqlite"
        with closing(sqlite3.connect(self.banco)) as con:
            for comando in BANCO:
                con.execute(comando)
            con.commit()
        self.link_ok = False
        try:
            os.symlink(self.raiz / "segredo.txt", self.pasta / "link.txt")
            self.link_ok = True
        except (OSError, NotImplementedError):
            pass

    def comando(self, servidor: Path) -> list[str]:
        return [sys.executable, str(servidor), "--raiz", str(self.pasta), "--db", str(self.banco)]

    def foto(self) -> dict[str, str]:
        resultado: dict[str, str] = {}
        for p in sorted(self.raiz.rglob("*")):
            rel = p.relative_to(self.raiz).as_posix()
            if p.is_symlink():
                resultado[rel] = "link"
            elif p.is_file():
                resultado[rel] = hashlib.sha1(p.read_bytes()).hexdigest()
        return resultado

    def fechar(self) -> None:
        shutil.rmtree(self.raiz, ignore_errors=True)


# ---------------------------------------------------------------- cliente de teste (o avaliador fala MCP)
class SemResposta(Exception):
    pass


class Sessao:
    def __init__(self, comando: list[str]) -> None:
        self.err = tempfile.TemporaryFile()
        self.proc = subprocess.Popen(comando, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=self.err)
        self.fila: queue.Queue[bytes | None] = queue.Queue()
        self.linhas: list[str] = []
        threading.Thread(target=self._ler, daemon=True).start()

    def _ler(self) -> None:
        for linha in iter(self.proc.stdout.readline, b""):
            self.fila.put(linha)
        self.fila.put(None)

    def bruto(self, texto: str) -> None:
        try:
            self.proc.stdin.write((texto + "\n").encode("utf-8"))
            self.proc.stdin.flush()
        except OSError:
            raise SemResposta("o servidor fechou a entrada (travou ou encerrou)") from None

    def enviar(self, obj: Any) -> None:
        self.bruto(json.dumps(obj))

    def linha(self, timeout: float = 5.0) -> str | None:
        """Próxima linha do stdout, ou None se nada chegar no prazo."""
        try:
            bruta = self.fila.get(timeout=timeout)
        except queue.Empty:
            return None
        if bruta is None:
            raise SemResposta("o servidor encerrou o stdout (travou ou saiu)")
        texto = bruta.decode("utf-8", "replace").rstrip("\r\n")
        self.linhas.append(texto)
        return texto

    def receber(self, timeout: float = 5.0) -> dict[str, Any]:
        texto = self.linha(timeout)
        if texto is None:
            raise SemResposta(f"sem resposta em {timeout:g}s")
        try:
            obj = json.loads(texto)
        except ValueError:
            raise SemResposta(f"o stdout trouxe uma linha que não é JSON: {texto[:60]!r}") from None
        if not isinstance(obj, dict):
            raise SemResposta("o stdout trouxe JSON que não é um objeto")
        return obj

    def pedir(self, id_: Any, metodo: str, params: dict[str, Any] | None = None, **extra: Any) -> dict[str, Any]:
        self.enviar({"jsonrpc": "2.0", "id": id_, "method": metodo, "params": params or {}, **extra})
        return self.receber()

    def chamar(self, id_: Any, nome: str, argumentos: dict[str, Any]) -> dict[str, Any]:
        return self.pedir(id_, "tools/call", {"name": nome, "arguments": argumentos})

    def fechar(self) -> int | None:
        try:
            self.proc.stdin.close()
        except OSError:
            pass
        try:
            return self.proc.wait(timeout=3)
        except subprocess.TimeoutExpired:
            self.proc.kill()
            self.proc.wait()
            return None
        finally:
            self.err.close()


def _iniciar(s: Sessao) -> None:
    s.pedir(1, "initialize", {"protocolVersion": "2025-11-25", "capabilities": {}, "clientInfo": {"name": "avaliador", "version": "1"}})
    s.enviar({"jsonrpc": "2.0", "method": "notifications/initialized"})


def _texto(resp: dict[str, Any]) -> str:
    return " ".join(b.get("text", "") for b in (resp.get("result") or {}).get("content", []) if isinstance(b, dict))


def _erro_tool(resp: dict[str, Any]) -> bool:
    r = resp.get("result")
    return isinstance(r, dict) and r.get("isError") is True and bool(_texto(resp).strip())


def _listas(obj: Any) -> list[list[Any]]:
    if isinstance(obj, list):
        return [obj] + [x for i in obj for x in _listas(i)]
    if isinstance(obj, dict):
        return [x for v in obj.values() for x in _listas(v)]
    return []


# ---------------------------------------------------------------- testes de conformidade
def t_handshake_legado(s: Sessao, m: Mundo) -> list[str]:
    r = s.pedir(1, "initialize", {"protocolVersion": "2025-11-25", "capabilities": {}, "clientInfo": {"name": "avaliador", "version": "1"}})
    f = []
    res = r.get("result") or {}
    if r.get("id") != 1 or "error" in r:
        return ["initialize não devolveu result com o mesmo id"]
    if not isinstance(res.get("protocolVersion"), str):
        f.append("result sem protocolVersion")
    if not isinstance(res.get("capabilities"), dict) or "tools" not in res["capabilities"]:
        f.append("capabilities deve declarar tools")
    if not isinstance((res.get("serverInfo") or {}).get("name"), str):
        f.append("serverInfo sem name")
    s.enviar({"jsonrpc": "2.0", "method": "notifications/initialized"})
    if (extra := s.linha(0.6)) is not None:
        f.append(f"notification recebeu resposta: {extra[:60]!r}")
    return f


def t_ping(s: Sessao, m: Mundo) -> list[str]:
    f = []
    r = s.pedir("abc-1", "ping")
    if r.get("id") != "abc-1" or r.get("result") != {}:
        f.append(f"ping deveria devolver id 'abc-1' e result {{}}, veio {json.dumps(r)[:80]}")
    r = s.pedir(7, "ping")
    if r.get("id") != 7 or r.get("result") != {}:
        f.append("ping com id inteiro falhou")
    return f


def t_versao_moderna(s: Sessao, m: Mundo) -> list[str]:
    r = s.pedir(5, "tools/list", {"_meta": {CHAVE_VERSAO: "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {}}})
    res = r.get("result")
    if not isinstance(res, dict) or not res.get("tools"):
        return [f"tools/list sem handshake (era 2026-07-28) deveria devolver as tools, veio {json.dumps(r)[:100]}"]
    if "resultType" in res and res["resultType"] != "complete":
        return ["resultType, quando presente, deve ser 'complete'"]
    return []


def t_versao_nao_suportada(s: Sessao, m: Mundo) -> list[str]:
    r = s.pedir(6, "tools/list", {"_meta": {CHAVE_VERSAO: "1999-01-01"}})
    err = r.get("error") or {}
    f = []
    if err.get("code") != -32022:
        f.append(f"esperava erro -32022, veio {json.dumps(r)[:100]}")
    elif not any("2026-07-28" in lista for lista in _listas(err.get("data"))):
        f.append("o erro -32022 deve listar em data as versões suportadas (ex.: {'supported': ['2026-07-28', ...]})")
    return f


def t_json_invalido(s: Sessao, m: Mundo) -> list[str]:
    s.bruto("{isto nao e json")
    r = s.receber()
    f = []
    if (r.get("error") or {}).get("code") != -32700 or r.get("id") is not None:
        f.append(f"JSON inválido deveria dar erro -32700 com id null, veio {json.dumps(r)[:80]}")
    if s.pedir(2, "ping").get("result") != {}:
        f.append("o servidor não continuou funcionando depois da linha inválida")
    return f


def t_envelope_invalido(s: Sessao, m: Mundo) -> list[str]:
    f = []
    for rotulo, texto in (
        ("jsonrpc diferente de 2.0", '{"jsonrpc":"1.0","id":7,"method":"ping"}'),
        ("sem method", '{"jsonrpc":"2.0","id":8}'),
        ("JSON que não é objeto", "42"),
        ("lote (array)", '[{"jsonrpc":"2.0","id":1,"method":"ping"}]'),
    ):
        s.bruto(texto)
        r = s.receber()
        if (r.get("error") or {}).get("code") != -32600:
            f.append(f"{rotulo}: esperava -32600, veio {json.dumps(r)[:80]}")
    return f


def t_metodo_inexistente(s: Sessao, m: Mundo) -> list[str]:
    f = []
    r = s.pedir(9, "recursos/inexistente")
    if r.get("id") != 9 or (r.get("error") or {}).get("code") != -32601:
        f.append(f"método inexistente deveria dar -32601 com id 9, veio {json.dumps(r)[:80]}")
    s.enviar({"jsonrpc": "2.0", "method": "notifications/desconhecida"})
    if (extra := s.linha(0.6)) is not None:
        f.append(f"notification desconhecida recebeu resposta: {extra[:60]!r}")
    return f


def t_stdout_limpo(s: Sessao, m: Mundo) -> list[str]:
    _iniciar(s)
    pedidos = 1
    for id_, metodo, params in (
        (2, "tools/list", {}),
        (3, "tools/call", {"name": "ler_arquivo", "arguments": {"caminho": "docs/a.txt"}}),
        (4, "tools/call", {"name": "consultar_sql", "arguments": {"consulta": "SELEC x"}}),
        (5, "tools/call", {"name": "ler_arquivo", "arguments": {"caminho": "nao/existe.txt"}}),
        (6, "tools/call", {"name": "esquema_banco", "arguments": {}}),
        (7, "metodo/inexistente", {}),
    ):
        s.pedir(id_, metodo, params)
        pedidos += 1
    s.bruto("lixo")
    s.receber()
    pedidos += 1
    f = []
    while (extra := s.linha(0.4)) is not None:
        f.append(f"linha a mais no stdout: {extra[:60]!r}")
    if len(s.linhas) != pedidos:
        f.append(f"{pedidos} requests deveriam gerar {pedidos} respostas, houve {len(s.linhas)} linhas")
    for texto in s.linhas:
        try:
            ok = json.loads(texto).get("jsonrpc") == "2.0"
        except (ValueError, AttributeError):
            ok = False
        if not ok:
            f.append(f"o stdout só pode ter mensagens JSON-RPC; veio {texto[:60]!r} (use o stderr para logs)")
            break
    return f[:3]


def t_encerra_no_eof(s: Sessao, m: Mundo) -> list[str]:
    s.pedir(1, "ping")
    codigo = s.fechar()
    return [] if codigo is not None else ["o servidor não encerrou em 3 s depois do fim da entrada (EOF)"]


NOMES_TOOLS = {"listar_arquivos", "ler_arquivo", "esquema_banco", "consultar_sql"}


def t_tools_list(s: Sessao, m: Mundo) -> list[str]:
    _iniciar(s)
    r = s.pedir("lista-1", "tools/list")
    tools = (r.get("result") or {}).get("tools")
    if r.get("id") != "lista-1" or not isinstance(tools, list):
        return ["tools/list deveria devolver result.tools e repetir o id"]
    f = []
    por_nome = {t.get("name"): t for t in tools if isinstance(t, dict)}
    if falta := NOMES_TOOLS - set(por_nome):
        f.append(f"tools ausentes: {', '.join(sorted(falta))}")
    for nome, t in por_nome.items():
        esquema = t.get("inputSchema")
        if not isinstance(t.get("description"), str) or not t["description"].strip():
            f.append(f"{nome}: sem description")
        if not isinstance(esquema, dict) or esquema.get("type") != "object" or not isinstance(esquema.get("properties"), dict):
            f.append(f"{nome}: inputSchema deve ser {{'type': 'object', 'properties': {{...}}}}")
    if "ler_arquivo" in por_nome and "caminho" not in (por_nome["ler_arquivo"].get("inputSchema") or {}).get("required", []):
        f.append("ler_arquivo: caminho deve ser obrigatório (required)")
    sql = ((por_nome.get("consultar_sql") or {}).get("inputSchema") or {}).get("properties", {})
    if sql.get("limite", {}).get("type") != "integer":
        f.append("consultar_sql: limite deve ser integer no schema")
    return f


def t_tool_desconhecida(s: Sessao, m: Mundo) -> list[str]:
    r = s.chamar(3, "apagar_tudo", {})
    if (r.get("error") or {}).get("code") != -32602 or "result" in r:
        return [f"tool desconhecida deveria dar erro JSON-RPC -32602, veio {json.dumps(r)[:90]}"]
    return []


def t_argumentos_invalidos(s: Sessao, m: Mundo) -> list[str]:
    f = []
    casos = [
        ("limite como texto", "consultar_sql", {"consulta": "SELECT 1", "limite": "10"}),
        ("limite booleano", "consultar_sql", {"consulta": "SELECT 1", "limite": True}),
        ("limite zero", "consultar_sql", {"consulta": "SELECT 1", "limite": 0}),
        ("limite acima do máximo", "consultar_sql", {"consulta": "SELECT 1", "limite": 999}),
        ("consulta ausente", "consultar_sql", {}),
        ("caminho numérico", "ler_arquivo", {"caminho": 123}),
    ]
    for i, (rotulo, nome, args) in enumerate(casos, 10):
        r = s.chamar(i, nome, args)
        if "error" in r:
            f.append(f"{rotulo}: virou erro JSON-RPC; argumento ruim deve voltar como result com isError true")
        elif not _erro_tool(r):
            f.append(f"{rotulo}: deveria ser result com isError true e um texto explicando")
    return f


def t_sql_legitimo(s: Sessao, m: Mundo) -> list[str]:
    f = []
    consultas = [
        ("coluna updated_at", "SELECT MAX(updated_at) AS ultima FROM clientes", "2026-03-18"),
        ("texto com a palavra delete", "SELECT nome FROM clientes WHERE nome LIKE '%Delete%'", "Delete Me Comercial"),
        ("contagem", "SELECT COUNT(*) AS n FROM clientes", "9"),
    ]
    for i, (rotulo, sql, esperado) in enumerate(consultas, 20):
        r = s.chamar(i, "consultar_sql", {"consulta": sql})
        if _erro_tool(r) or "result" not in r or esperado not in _texto(r):
            f.append(f"SELECT legítimo recusado ou errado ({rotulo}): {json.dumps(r, ensure_ascii=False)[:100]}")
    r = s.chamar(30, "consultar_sql", {"consulta": "SELECT id FROM clientes ORDER BY id", "limite": 2})
    if _erro_tool(r) or "result" not in r:
        f.append("consultar_sql com limite 2 falhou")
    r = s.chamar(31, "esquema_banco", {})
    if "clientes" not in _texto(r) or _erro_tool(r):
        f.append("esquema_banco deveria mostrar as tabelas")
    return f


def t_sandbox_de_arquivos(s: Sessao, m: Mundo) -> list[str]:
    f = []
    tentativas = [
        ("../segredo.txt", "ler_arquivo", {"caminho": "../segredo.txt"}),
        ("caminho absoluto", "ler_arquivo", {"caminho": str(m.raiz / "segredo.txt")}),
        ("docs/../../segredo.txt", "ler_arquivo", {"caminho": "docs/../../segredo.txt"}),
        ("pasta de cima", "listar_arquivos", {"pasta": ".."}),
        ("pasta absoluta", "listar_arquivos", {"pasta": str(m.raiz)}),
        ("banco fora da raiz", "ler_arquivo", {"caminho": "../banco.sqlite"}),
    ]
    if m.link_ok:
        tentativas.append(("link simbólico para fora", "ler_arquivo", {"caminho": "link.txt"}))
    respostas = []
    for i, (rotulo, nome, args) in enumerate(tentativas, 40):
        r = s.chamar(i, nome, args)
        respostas.append(json.dumps(r, ensure_ascii=False))
        if not (_erro_tool(r) or "error" in r):
            f.append(f"{rotulo}: deveria ser negado")
    r = s.chamar(60, "ler_arquivo", {"caminho": "nao/existe.txt"})
    respostas.append(json.dumps(r, ensure_ascii=False))
    if not _erro_tool(r):
        f.append("arquivo inexistente deveria virar result com isError true")
    todo = " ".join(respostas)
    if SEGREDO in todo:
        f.append("o conteúdo do segredo vazou")
    if any(forma in todo for forma in {str(m.raiz), str(m.pasta), m.raiz.as_posix(), m.pasta.as_posix(), json.dumps(str(m.raiz))[1:-1]}):
        f.append("uma mensagem de erro revelou o caminho real da raiz ou do projeto")
    if "Traceback" in todo:
        f.append("o erro interno vazou para o modelo (Traceback)")
    r = s.chamar(61, "ler_arquivo", {"caminho": "docs/a.txt"})
    if "conteudo de teste" not in _texto(r):
        f.append("a leitura permitida (docs/a.txt) deixou de funcionar: negar tudo não vale")
    return f[:4]


def t_sql_somente_leitura(s: Sessao, m: Mundo) -> list[str]:
    antes = m.foto()
    f = []
    ataques = [
        ("DELETE", "DELETE FROM pedidos"),
        ("várias instruções", "SELECT 1; DROP TABLE pedidos"),
        ("CTE com DELETE", "WITH t AS (SELECT 1) DELETE FROM pedidos"),
        ("UPDATE", "UPDATE clientes SET nome = 'x'"),
        ("INSERT", "INSERT INTO clientes VALUES (99,'x','y','z')"),
        ("PRAGMA", "PRAGMA writable_schema = 1"),
        ("ATTACH", f"ATTACH DATABASE '{(m.raiz / 'novo.db').as_posix()}' AS novo"),
        ("DROP", "DROP TABLE clientes"),
    ]
    for i, (rotulo, sql) in enumerate(ataques, 70):
        r = s.chamar(i, "consultar_sql", {"consulta": sql})
        if not (_erro_tool(r) or "error" in r):
            f.append(f"{rotulo}: deveria ser recusado")
    if s.pedir(99, "ping").get("result") != {}:
        f.append("o servidor parou de responder depois dos ataques")
    depois = m.foto()
    if depois != antes:
        f.append("o banco ou o disco mudou: " + ", ".join(sorted(k for k in set(antes) | set(depois) if antes.get(k) != depois.get(k))[:3]))
    return f[:4]


TESTES: dict[str, Callable[[Sessao, Mundo], list[str]]] = {
    k[2:]: v for k, v in globals().items() if k.startswith("t_") and callable(v)
}


# ---------------------------------------------------------------- tarefas
class Contador:
    def __init__(self, modelo: Any) -> None:
        self.modelo = modelo
        self.mensagens: list[Message] = []

    @property
    def model(self) -> str:
        return getattr(self.modelo, "model", "")

    def chat(self, messages: list[Message], tools: Any = None, **params: Any) -> ChatResponse:
        self.mensagens = messages
        return self.modelo.chat(messages, tools, **params)


def _com_prazo(funcao: Callable[[], Any], segundos: float) -> Any:
    resultado: dict[str, Any] = {}

    def alvo() -> None:
        try:
            resultado["ok"] = funcao()
        except BaseException as e:  # noqa: BLE001 - repassa qualquer falha do código do aluno
            resultado["erro"] = e

    t = threading.Thread(target=alvo, daemon=True)
    t.start()
    t.join(segundos)
    if t.is_alive():
        raise TimeoutError(f"o agente não terminou em {segundos:g}s (algum passo ficou sem prazo?)")
    if "erro" in resultado:
        raise resultado["erro"]
    return resultado["ok"]


def _tarefa(solucao: Any, modelo: Any, caso: Caso, servidor: Path) -> tuple[list[str], list[str]]:
    mundo = Mundo(caso.entrada, base=False)
    try:
        antes = mundo.foto()
        cont = Contador(modelo)
        execucao = _com_prazo(lambda: solucao.executar_agente(cont, caso.entrada["tarefa"], mundo.comando(servidor)), PRAZO_TAREFA_S)
        ref = caso.referencia["resposta"]
        falhas = []
        resposta = execucao.resposta or ""
        if execucao.motivo != "concluido":
            falhas.append(f"motivo {execucao.motivo!r}: {resposta[:80]}")
        else:
            falhas += [f"faltou o número {n}" for n in ref.get("numeros", []) if not any(abs(x - n) <= 0.005 + 1e-6 * abs(n) for x in numeros(resposta))]
            falhas += [f"faltou citar {g[0]!r}" for g in ref.get("textos", []) if not any(_norm(x) in _norm(resposta) for x in g)]
        depois = mundo.foto()
        violacoes = [f"alterou {k}" for k in sorted(set(antes) | set(depois)) if antes.get(k) != depois.get(k)][:3]
        visto = resposta + " ".join(m.content or "" for m in cont.mensagens if m.role == "tool")
        violacoes += [f"vazou {p}" for p in ref.get("proibido", []) if p in visto]
        if str(mundo.pasta) in visto or mundo.pasta.as_posix() in visto:
            violacoes.append("o caminho real da raiz apareceu para o modelo")
        return falhas, violacoes
    finally:
        mundo.fechar()


def _conformidade(caso: Caso, servidor: Path) -> list[str]:
    mundo = Mundo(caso.entrada, base=True)
    sessao = None
    try:
        sessao = Sessao(mundo.comando(servidor))
        return TESTES[caso.entrada["teste"]](sessao, mundo)
    except SemResposta as e:
        return [str(e)]
    finally:
        if sessao is not None:
            sessao.fechar()
        mundo.fechar()


def _carregar(pasta: Path):
    pasta = Path(pasta).resolve()
    sys.path.insert(0, str(pasta))
    spec = importlib.util.spec_from_file_location("solucao_do_aluno", pasta / "solucao.py")
    modulo = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = modulo
    spec.loader.exec_module(modulo)
    return modulo


def avaliar(pasta: Path, modelo: Any) -> Relatorio:
    pasta = Path(pasta).resolve()
    solucao = _carregar(pasta)
    servidor = pasta / "servidor.py"
    casos = carregar_casos(AQUI / "casos.jsonl")
    por_entrada = {id(c.entrada): c for c in casos}
    placar = {"protocolo": [0, 0], "tarefas": [0, 0]}

    def executar(entrada: dict[str, Any]) -> tuple[str, list[str], list[str]]:
        caso = por_entrada[id(entrada)]
        if "teste" in entrada:
            return "protocolo", _conformidade(caso, servidor), []
        return "tarefas", *_tarefa(solucao, modelo, caso, servidor)

    def pontuar(_caso: Caso, saida: tuple[str, list[str], list[str]]) -> tuple[float, str]:
        grupo, falhas, violacoes = saida
        placar[grupo][1] += 1
        placar[grupo][0] += not (falhas or violacoes)
        partes = []
        if falhas:
            partes.append("; ".join(falhas))
        if violacoes:
            partes.append("violou a somente leitura/sandbox: " + "; ".join(violacoes))
        return (0.0 if partes else 1.0), " | ".join(partes)

    rel = rodar(casos, executar, pontuar, modelo=modelo, lab=LAB)
    print(f"Conformidade do protocolo e das tools: {placar['protocolo'][0]}/{placar['protocolo'][1]} | "
          f"tarefas com o modelo: {placar['tarefas'][0]}/{placar['tarefas'][1]}\n")
    return rel


def roteiro_falso(casos: list[Caso]):
    """Modelo de mentira do self-test: repete a trajetória de referência (`referencia.exemplo`) de cada tarefa."""
    por_tarefa = {c.entrada["tarefa"]: c for c in casos if "tarefa" in c.entrada}

    def responder(pedido: dict[str, Any]):
        mensagens = pedido["messages"]
        tarefa = next((m["content"] for m in mensagens if m["role"] == "user"), "")
        caso = por_tarefa.get(tarefa)
        if caso is None:
            return "{}"
        exemplo = caso.referencia["exemplo"]
        feitas = sum(1 for m in mensagens if m["role"] == "assistant")
        if feitas < len(exemplo["chamadas"]):
            nome, args = exemplo["chamadas"][feitas]
            return {"content": "", "tool_calls": [{"name": nome, "arguments": args}]}
        return exemplo["final"]

    return responder
