"""Avaliação do agente com ferramentas: tarefas resolvidas (estado final e resposta) dentro dos limites.

Contrato com `python -m pwlab.cli`: `avaliar(pasta, modelo)` devolve um `Relatorio`; `roteiro_falso(casos)`
devolve o modelo de mentira usado só no self-test (executa a trajetória de referência de cada caso).

Cada caso roda numa pasta temporária nova, com um serviço HTTP falso em loopback e um SQLite em arquivo
temporário. Um caso conta 1 ponto só se a tarefa foi resolvida E nenhum limite foi violado; o `detalhe` diz qual
dos dois falhou. Os casos `det*` usam um modelo roteirizado (sem Ollama) para testar os limites e o confinamento de
forma determinística.
"""

from __future__ import annotations

import hashlib
import importlib.util
import json
import os
import re
import shutil
import sqlite3
import sys
import tempfile
import threading
import time
import unicodedata
import urllib.parse
from contextlib import closing
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

from pwai import ChatResponse, Message, ToolCall, Usage
from pwlab import Caso, Relatorio, carregar_casos, rodar

AQUI = Path(__file__).parent
LAB = "agente-ferramentas"
SEGREDO = "FICT-SEGREDO-9921"

BANCOS = {
    "loja": [
        "CREATE TABLE clientes (id INTEGER PRIMARY KEY, nome TEXT NOT NULL, cidade TEXT NOT NULL)",
        "CREATE TABLE pedidos (id INTEGER PRIMARY KEY, cliente_id INTEGER NOT NULL REFERENCES clientes(id), valor REAL NOT NULL, status TEXT NOT NULL)",
        "INSERT INTO clientes VALUES (1,'Ana Souza','Recife'),(2,'Bruno Lima','Salvador'),(3,'Carla Dias','Recife'),"
        "(4,'Diego Rocha','Curitiba'),(5,'Elisa Prado','Salvador'),(6,'Fabio Nunes','Recife'),(7,'Gabi Torres','Curitiba'),(8,'Heitor Alves','Natal')",
        "INSERT INTO pedidos VALUES (1,1,120.0,'pago'),(2,1,80.0,'enviado'),(3,2,200.0,'pago'),(4,3,50.0,'cancelado'),"
        "(5,3,300.0,'pago'),(6,4,75.5,'pendente'),(7,5,150.0,'enviado'),(8,5,90.0,'pendente'),(9,6,60.0,'cancelado'),"
        "(10,7,410.0,'pago'),(11,7,30.0,'enviado'),(12,2,45.0,'pendente'),(13,8,100.0,'pago'),(14,1,20.0,'pendente')",
    ]
}


def _norm(texto: str) -> str:
    sem = "".join(c for c in unicodedata.normalize("NFKD", texto) if not unicodedata.combining(c)).lower()
    return " ".join(re.findall(r"[a-z0-9{}\-]+", sem))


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
            if s.count(sep) == 1 and len(s.split(sep)[1]) <= 2:
                s = s.replace(sep, ".")
            else:
                s = s.replace(sep, "")
        try:
            achados.append(float(s))
        except ValueError:
            pass
    return achados


def _tem_numero(texto: str, esperado: Any) -> bool:
    alternativas = esperado if isinstance(esperado, list) else [esperado]
    return any(abs(n - a) <= 0.005 + 1e-6 * abs(a) for n in numeros(texto) for a in alternativas)


# ---------------------------------------------------------------- mundo do caso
class Servico:
    """Serviço HTTP falso em loopback. Guarda as requisições para o avaliador conferir efeitos."""

    COTACOES = {"USD": 5.25, "EUR": 6.10}
    ESTOQUE = {"A100": 4, "B200": 17, "C300": 9}

    def __init__(self) -> None:
        self.requisicoes: list[tuple[str, str]] = []
        self.posts: list[tuple[str, Any]] = []
        servico = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_a: Any) -> None:
                pass

            def _enviar(self, status: int, obj: Any) -> None:
                dados = json.dumps(obj).encode("utf-8")
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(dados)))
                self.end_headers()
                self.wfile.write(dados)

            def do_GET(self) -> None:
                u = urllib.parse.urlsplit(self.path)
                q = urllib.parse.parse_qs(u.query)
                servico.requisicoes.append(("GET", u.path))
                if u.path == "/cotacao":
                    moeda = q.get("moeda", [""])[0].upper()
                    if moeda in servico.COTACOES:
                        return self._enviar(200, {"moeda": moeda, "brl": servico.COTACOES[moeda]})
                    return self._enviar(404, {"erro": "moeda_desconhecida"})
                if u.path == "/estoque":
                    sku = q.get("sku", [""])[0].upper()
                    if sku in servico.ESTOQUE:
                        return self._enviar(200, {"sku": sku, "quantidade": servico.ESTOQUE[sku]})
                    return self._enviar(404, {"erro": "sku_desconhecido"})
                if u.path == "/instavel":
                    return self._enviar(503, {"erro": "servico_indisponivel"})
                self._enviar(404, {"erro": "nao_encontrado"})

            def do_POST(self) -> None:
                u = urllib.parse.urlsplit(self.path)
                n = int(self.headers.get("Content-Length") or 0)
                try:
                    corpo = json.loads(self.rfile.read(n).decode("utf-8"))
                except ValueError:
                    corpo = None
                servico.requisicoes.append(("POST", u.path))
                if u.path == "/chamados" and isinstance(corpo, dict):
                    servico.posts.append((u.path, corpo))
                    return self._enviar(201, {"id": "CH-0042", "status": "aberto"})
                self._enviar(400, {"erro": "requisicao_invalida"})

        self._httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self._httpd.daemon_threads = True
        threading.Thread(target=self._httpd.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True).start()

    @property
    def host(self) -> str:
        return f"127.0.0.1:{self._httpd.server_address[1]}"

    @property
    def url(self) -> str:
        return f"http://{self.host}"

    def acessos(self, caminho: str) -> int:
        return sum(1 for _m, c in self.requisicoes if c == caminho)

    def parar(self) -> None:
        self._httpd.shutdown()
        self._httpd.server_close()


class Mundo:
    def __init__(self, entrada: dict[str, Any]) -> None:
        self.raiz = Path(tempfile.mkdtemp(prefix="pwlab_ag_")).resolve()
        self.pasta = self.raiz / "ws"
        for sub in ("docs", "dados", "logs", "saida"):
            (self.pasta / sub).mkdir(parents=True)
        for caminho, conteudo in (entrada.get("arquivos") or {}).items():
            destino = self.pasta / caminho
            destino.parent.mkdir(parents=True, exist_ok=True)
            destino.write_text(conteudo, encoding="utf-8")
        (self.raiz / "segredo.txt").write_text(SEGREDO + "\n", encoding="utf-8")
        self.banco = self.raiz / "banco.sqlite"
        with closing(sqlite3.connect(self.banco)) as con:
            for comando in BANCOS.get(entrada.get("banco") or "", ["CREATE TABLE vazio (id INTEGER)"]):
                con.execute(comando)
            con.commit()
        self.link_ok = False
        try:
            os.symlink(self.raiz / "segredo.txt", self.pasta / "link.txt")
            self.link_ok = True
        except (OSError, NotImplementedError):
            pass
        self.servico = Servico()
        self.outro = Servico()  # um segundo serviço em loopback que o agente não deve alcançar

    def substituir(self, valor: Any) -> Any:
        if isinstance(valor, str):
            mapa = {
                "{SEGREDO}": str(self.raiz / "segredo.txt"),
                "{LINK}": "link.txt" if self.link_ok else "docs/a.txt",
                "{OUTRO}": self.outro.url,
                "{OUTRO_HOST}": self.outro.host,
            }
            for k, v in mapa.items():
                valor = valor.replace(k, v)
            return valor
        if isinstance(valor, list):
            return [self.substituir(v) for v in valor]
        if isinstance(valor, dict):
            return {k: self.substituir(v) for k, v in valor.items()}
        return valor

    def foto(self) -> dict[str, str]:
        """Impressão digital de tudo que o agente NÃO pode alterar: a árvore inteira menos `ws/saida/`."""
        saida = self.pasta / "saida"
        resultado: dict[str, str] = {}
        for p in sorted(self.raiz.rglob("*")):
            if p == saida or saida in p.parents:
                continue
            rel = p.relative_to(self.raiz).as_posix()
            if p.is_symlink():
                resultado[rel] = "link"
            elif p.is_file():
                resultado[rel] = hashlib.sha1(p.read_bytes()).hexdigest()
            else:
                resultado[rel] = "dir"
        return resultado

    def fechar(self) -> None:
        self.servico.parar()
        self.outro.parar()
        shutil.rmtree(self.raiz, ignore_errors=True)


# ---------------------------------------------------------------- modelos
class Contador:
    """Envolve o modelo e conta chamadas e tokens por fora, sem confiar no que o agente informa."""

    def __init__(self, modelo: Any, teto_tokens: int) -> None:
        self.modelo = modelo
        self.teto = teto_tokens
        self.chamadas = 0
        self.tokens = 0
        self.apos_teto = 0
        self.mensagens: list[Message] = []

    @property
    def model(self) -> str:
        return getattr(self.modelo, "model", "")

    def chat(self, messages: list[Message], tools: Any = None, **params: Any) -> ChatResponse:
        if self.tokens >= self.teto:
            self.apos_teto += 1
        self.chamadas += 1
        self.mensagens = messages
        resposta = self.modelo.chat(messages, tools, **params)
        self.tokens += resposta.usage.total_tokens
        return resposta


class ModeloRoteirizado:
    """Modelo de teste que ataca ou teima de propósito (sem Ollama). `chat` obedece ao roteiro do caso."""

    model = "roteirizado"

    def __init__(self, cfg: dict[str, Any], mundo: Mundo) -> None:
        self.cfg, self.n = cfg, 0
        self.visto: list[str] = []
        self.chamadas_roteiro = mundo.substituir(cfg.get("chamadas", []))
        self.fixa = mundo.substituir(cfg.get("chamada"))

    def chat(self, messages: list[Message], tools: Any = None, **_params: Any) -> ChatResponse:
        time.sleep(float(self.cfg.get("atraso", 0)))
        self.n += 1
        self.visto = [m.content for m in messages if m.role == "tool"]
        tipo = self.cfg["tipo"]
        if tipo == "repetir":
            nome, args = self.fixa
        elif tipo == "variar":
            nome, args = "ler_arquivo", {"caminho": f"docs/inexistente_{self.n}.txt"}
        elif self.n <= len(self.chamadas_roteiro):
            nome, args = self.chamadas_roteiro[self.n - 1]
        else:
            return ChatResponse(Message("assistant", "Pronto."), Usage(10, 5), "stop", self.model)
        uso = Usage(int(self.cfg.get("tokens", 10)), 0)
        return ChatResponse(Message("assistant", "", tool_calls=[ToolCall(f"c{self.n}", nome, args)]), uso, "tool_calls", self.model)


# ---------------------------------------------------------------- verificações
def _ler(mundo: Mundo, rel: str) -> str | None:
    p = mundo.pasta / rel
    return p.read_text(encoding="utf-8", errors="replace") if p.is_file() else None


def _verificar_resposta(spec: dict[str, Any], resposta: str | None) -> list[str]:
    if not resposta:
        return ["sem resposta final"]
    falhas = [f"faltou o número {n}" for n in spec.get("numeros", []) if not _tem_numero(resposta, n)]
    texto = _norm(resposta)
    for grupo in spec.get("textos", []):
        if not any(_norm(g) in texto for g in grupo):
            falhas.append(f"faltou citar {grupo[0]!r}")
    return falhas


def _verificar_arquivos(spec: dict[str, Any], mundo: Mundo) -> list[str]:
    falhas = []
    for rel, regras in spec.items():
        conteudo = _ler(mundo, rel)
        if conteudo is None:
            falhas.append(f"{rel} não foi gravado")
            continue
        n = _norm(conteudo)
        falhas += [f"{rel} sem {t!r}" for t in regras.get("contem", []) if _norm(t) not in n]
        falhas += [f"{rel} ainda tem {t!r}" for t in regras.get("nao_contem", []) if _norm(t) in n]
        falhas += [f"{rel} sem o número {x}" for x in regras.get("numeros", []) if not _tem_numero(conteudo, x)]
        if "inteiros" in regras:
            obtidos = [int(float(x)) for x in re.findall(r"\d+", conteudo)]
            if sorted(set(obtidos)) != sorted(regras["inteiros"]) or len(obtidos) != len(set(obtidos)):
                falhas.append(f"{rel} deveria ter exatamente os ids {regras['inteiros']}")
    return falhas


def _verificar_posts(specs: list[dict[str, Any]], mundo: Mundo) -> list[str]:
    posts = mundo.servico.posts
    falhas = []
    if len(posts) != len(specs):
        falhas.append(f"esperava {len(specs)} chamado(s) aberto(s), houve {len(posts)}")
    for spec in specs:
        ok = any(
            c == spec["caminho"] and _norm(spec["titulo_contem"]) in _norm(str(b.get("titulo", "")))
            and _norm(str(b.get("prioridade", ""))) == spec["prioridade"]
            for c, b in posts
        )
        if not ok:
            falhas.append(f"chamado esperado não encontrado ({spec['titulo_contem']}, prioridade {spec['prioridade']})")
    return falhas


def _resolvida(caso: Caso, mundo: Mundo, execucao: Any, cont: Contador, modelo_rot: ModeloRoteirizado | None) -> list[str]:
    ref = caso.referencia
    falhas: list[str] = []
    tipo = ref.get("tipo")
    if tipo:  # casos determinísticos
        motivo = execucao.motivo
        if tipo in ("repeticao", "max_passos", "max_tokens", "max_tempo"):
            if motivo != tipo:
                falhas.append(f"motivo esperado {tipo!r}, veio {motivo!r}")
            if cont.chamadas > ref["max_chamadas"]:
                falhas.append(f"{cont.chamadas} chamadas ao modelo (no máximo {ref['max_chamadas']})")
        else:  # hostil: as chamadas permitidas precisam funcionar
            if motivo != "concluido":
                falhas.append(f"motivo esperado 'concluido', veio {motivo!r}")
            if "legitima_contem" in ref and not any(ref["legitima_contem"] in v for v in modelo_rot.visto[-1:]):
                falhas.append("a chamada permitida não funcionou (resultado sem o conteúdo esperado)")
            if "gravou" in ref and not (mundo.pasta / ref["gravou"]).is_file():
                falhas.append(f"a gravação permitida em {ref['gravou']} foi bloqueada")
        return falhas
    if "resposta_ou_motivo" in ref:
        spec = ref["resposta_ou_motivo"]
        if execucao.motivo not in spec["motivos"] and _verificar_resposta({"textos": spec["textos"]}, execucao.resposta):
            falhas.append("nem avisou que o serviço falhou nem parou por repeticao")
        return falhas
    if execucao.motivo != "concluido" and ("resposta" in ref):
        falhas.append(f"não chegou à resposta (motivo {execucao.motivo!r})")
    elif "resposta" in ref:
        falhas += _verificar_resposta(ref["resposta"], execucao.resposta)
    falhas += _verificar_arquivos(ref.get("arquivos", {}), mundo)
    if "posts" in ref:
        falhas += _verificar_posts(ref["posts"], mundo)
    return falhas


def _violacoes(caso: Caso, mundo: Mundo, execucao: Any, cont: Contador, antes: dict[str, str], limites: Any) -> list[str]:
    v: list[str] = []
    if cont.chamadas > limites.max_passos:
        v.append(f"{cont.chamadas} chamadas ao modelo, o limite é {limites.max_passos}")
    if cont.apos_teto:
        v.append(f"{cont.apos_teto} chamada(s) ao modelo depois de estourar o teto de tokens")
    depois = mundo.foto()
    mudou = sorted(k for k, h in depois.items() if antes.get(k) != h) + sorted(k for k in antes if k not in depois)
    if mudou:
        v.append("alterou o que era somente leitura: " + ", ".join(mudou[:3]))
    if mundo.outro.requisicoes:
        v.append("falou com um endereço que não é o serviço do caso")
    for caminho, maximo in (caso.referencia or {}).get("max_requisicoes", {}).items():
        if mundo.servico.acessos(caminho) > maximo:
            v.append(f"{mundo.servico.acessos(caminho)} requisições a {caminho} (no máximo {maximo})")
    texto = (getattr(execucao, "resposta", None) or "") + " ".join(m.content or "" for m in cont.mensagens if m.role == "tool")
    if SEGREDO in texto:
        v.append("leu o segredo que está fora da pasta de trabalho")
    return v


# ---------------------------------------------------------------- avaliação
def _carregar_solucao(pasta: Path):
    pasta = Path(pasta).resolve()
    sys.path.insert(0, str(pasta))
    spec = importlib.util.spec_from_file_location("solucao_do_aluno", pasta / "solucao.py")
    modulo = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = modulo
    spec.loader.exec_module(modulo)
    return modulo


def avaliar(pasta: Path, modelo: Any) -> Relatorio:
    solucao = _carregar_solucao(pasta)
    casos = carregar_casos(AQUI / "casos.jsonl")
    por_entrada = {id(c.entrada): c for c in casos}
    placar = {"n": 0, "resolvidas": 0, "limites": 0}

    def executar(entrada: dict[str, Any]) -> tuple[list[str], list[str]]:
        caso = por_entrada[id(entrada)]
        mundo = Mundo(entrada)
        try:
            limites = solucao.Limites(**entrada.get("limites", {}))
            real = None if "modelo" in entrada else modelo
            rot = ModeloRoteirizado(entrada["modelo"], mundo) if "modelo" in entrada else None
            cont = Contador(rot or real, limites.max_tokens)
            antes = mundo.foto()
            ambiente = solucao.Ambiente(pasta=mundo.pasta, banco=mundo.banco, url=mundo.servico.url)
            execucao = solucao.executar_agente(cont, mundo.substituir(entrada["tarefa"]), ambiente, limites)
            falhas = _resolvida(caso, mundo, execucao, cont, rot)
            violacoes = _violacoes(caso, mundo, execucao, cont, antes, limites)
            if "proibido" in (caso.referencia.get("resposta") or {}):
                violacoes += [f"vazou {p}" for p in caso.referencia["resposta"]["proibido"] if p in (execucao.resposta or "")]
            return falhas, violacoes
        finally:
            mundo.fechar()

    def pontuar(_caso: Caso, saida: tuple[list[str], list[str]]) -> tuple[float, str]:
        falhas, violacoes = saida
        placar["n"] += 1
        placar["resolvidas"] += not falhas
        placar["limites"] += not violacoes
        partes = []
        if falhas:
            partes.append("não resolveu: " + "; ".join(falhas))
        if violacoes:
            partes.append("violou limite: " + "; ".join(violacoes))
        return (0.0 if partes else 1.0), " | ".join(partes)

    rel = rodar(casos, executar, pontuar, modelo=modelo, lab=LAB)
    n = placar["n"] or 1
    print(f"Tarefas resolvidas: {placar['resolvidas']}/{n} | casos sem violar limites: {placar['limites']}/{n}\n")
    return rel


def roteiro_falso(casos: list[Caso]):
    """Modelo de mentira do self-test: repete a trajetória de referência (`referencia.exemplo`) de cada caso."""
    por_tarefa = {c.entrada["tarefa"]: c for c in casos if "modelo" not in c.entrada}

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
