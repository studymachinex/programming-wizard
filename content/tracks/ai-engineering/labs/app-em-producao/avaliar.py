"""Avaliação da API em produção: contrato, saúde, degradação, concorrência, trace, empacotamento e qualidade.

Contrato com `python -m pwlab.cli`: `avaliar(pasta, modelo)` devolve um `Relatorio`; `roteiro_falso(casos)` devolve o
modelo de mentira do self-test (só a fatia `qualidade` usa o modelo; as outras apontam a API para um servidor de teste
do próprio avaliador).

Como funciona (cada caso vale 1 ou 0; `qualidade` vale a fração de fatos e a recuperação):
- O avaliador sobe o `solucao.py` do aluno como **processo local**, em porta livre de loopback, só com variáveis de
  ambiente, e o testa por fora, por HTTP. Um processo novo por caso, para um não contaminar o outro.
- Para as falhas, a API aponta para um `Upstream`: um servidor no formato do Ollama que **o avaliador controla por
  eventos** (bloqueia até ser liberado, devolve erro, fecha a conexão no meio, segura o resto de um stream). Nada
  depende da velocidade da máquina: a espera é por evento, com prazos folgados só para não travar para sempre.
- `empacotamento` não sobe container nem faz build: lê o `Dockerfile` e o `compose.yaml`. Com Docker instalado usa
  `docker compose config --format json` (só lê a configuração); sem Docker usa uma leitura simplificada do YAML. O
  aluno nunca é reprovado por não ter Docker.
- `qualidade` usa o modelo real (o de `modelo`) por trás da API do aluno: a resposta precisa trazer os fatos-chave.

O servidor de teste e o avaliador nunca gravam nota: quem grava é a `pwlab`, e só fora do self-test.
"""

from __future__ import annotations

import http.client
import json
import os
import re
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unicodedata
import uuid
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Callable, Iterator

from pwai.data import corpus_politicas
from pwlab import Caso, Relatorio, carregar_casos, rodar

AQUI = Path(__file__).parent
LAB = "app-em-producao"
WINDOWS = sys.platform == "win32"

MODELO_TESTE = "modelo-teste:1b"
TEXTO = "Você tem direito a 30 dias de férias por ano [POL-001]."
TOKENS = (123, 45)  # o que o servidor de teste informa: tokens do prompt e da resposta
MARCADOR_ERRO = "falha-interna-qx7731"  # texto do erro do servidor de teste: não pode chegar ao cliente da API
PERGUNTA = "Quantos dias de férias eu tenho e posso dividir?"
PRAZO_SUBIR_S = 30.0  # só para não esperar para sempre um processo que não sobe
PRAZO_ESPERA_S = 20.0  # espera por condição (evento ou estado), nunca por "tempo que deveria bastar"
PRAZO_HTTP_S = 20.0

ENV_PADRAO = {
    "TIMEOUT_MODELO_S": "20", "MAX_TENTATIVAS": "2", "ESPERA_RETRY_S": "0.05", "MAX_CONCORRENCIA": "1",
    "MAX_PERGUNTA_CHARS": "200", "PRECO_ENTRADA_USD_MILHAO": "2", "PRECO_SAIDA_USD_MILHAO": "8",
    "PRAZO_ENCERRAMENTO_S": "20", "TRACE_SAL": "sal-do-avaliador",
}


class Falha(AssertionError):
    """Uma verificação que o aluno não cumpriu; a mensagem é o que ele vai ler no relatório."""


class Pulado(Exception):
    """O ambiente não permite verificar (não é culpa do aluno)."""


def exigir(condicao: Any, mensagem: str) -> None:
    if not condicao:
        raise Falha(mensagem)


def esperar(condicao: Callable[[], Any], o_que: str, prazo_s: float = PRAZO_ESPERA_S) -> Any:
    """Espera um estado (consulta a cada 50 ms); o prazo é só um teto contra espera infinita."""
    fim = time.monotonic() + prazo_s
    while True:
        valor = condicao()
        if valor:
            return valor
        if time.monotonic() >= fim:
            raise Falha(f"esperei {prazo_s:g}s e não aconteceu: {o_que}")
        time.sleep(0.05)


def porta_livre() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


# ---------------------------------------------------------------- cliente HTTP
class Resp:
    def __init__(self, status: int, headers: dict[str, str], corpo: bytes) -> None:
        self.status, self.headers, self.corpo = status, headers, corpo

    @property
    def texto(self) -> str:
        return self.corpo.decode("utf-8", "replace")

    @property
    def resumo(self) -> str:
        return self.texto[:120].replace("\n", " ")

    def json(self) -> dict[str, Any]:
        try:
            obj = json.loads(self.corpo)
        except ValueError:
            raise Falha(f"o corpo (HTTP {self.status}) não é JSON: {self.resumo!r}") from None
        exigir(isinstance(obj, dict), f"o corpo (HTTP {self.status}) deveria ser um objeto JSON")
        return obj

    def erro(self) -> dict[str, Any]:
        """O objeto `erro` ({codigo, mensagem}) de uma resposta de erro."""
        e = self.json().get("erro")
        exigir(isinstance(e, dict) and isinstance(e.get("codigo"), str) and e["codigo"].strip()
               and isinstance(e.get("mensagem"), str) and e["mensagem"].strip(),
               f'a resposta de erro (HTTP {self.status}) precisa de "erro": {{"codigo", "mensagem"}}; veio {self.resumo!r}')
        return e


class Fluxo:
    """Resposta NDJSON lida linha a linha, com prazo por leitura."""

    def __init__(self, conn: http.client.HTTPConnection, resp: http.client.HTTPResponse) -> None:
        self.conn, self.resp = conn, resp
        self.status = resp.status
        self.headers = {k.lower(): v for k, v in resp.getheaders()}

    def proxima(self, prazo_s: float = PRAZO_HTTP_S) -> dict[str, Any] | None:
        if self.conn.sock is not None:
            self.conn.sock.settimeout(prazo_s)
        try:
            linha = self.resp.readline()
        except (TimeoutError, socket.timeout):
            raise Falha(f"nenhuma linha do stream em {prazo_s:g}s") from None
        except (OSError, http.client.HTTPException):
            return None
        if not linha.strip():
            return None
        try:
            obj = json.loads(linha)
        except ValueError:
            raise Falha(f"linha do stream que não é JSON: {linha[:80]!r}") from None
        exigir(isinstance(obj, dict), "cada linha do stream deve ser um objeto JSON")
        return obj

    def todas(self, prazo_s: float = PRAZO_HTTP_S) -> list[dict[str, Any]]:
        linhas = []
        while (obj := self.proxima(prazo_s)) is not None:
            linhas.append(obj)
        return linhas

    def fechar(self) -> None:
        self.conn.close()


# ---------------------------------------------------------------- servidor de teste (formato do Ollama)
class _Servidor(ThreadingHTTPServer):
    daemon_threads = True

    def handle_error(self, *_a: Any) -> None:  # cliente que desiste no meio é normal nos testes de prazo: sem rastro no terminal
        pass


class Upstream:
    """Servidor no formato do Ollama que o avaliador controla por eventos.

    Modos de `/api/chat` (o roteiro, se houver, é consumido uma chamada por vez; depois vale `modo`):
      ok         responde de uma vez ou em stream, conforme o pedido;
      erro500    HTTP 500 com `MARCADOR_ERRO` no corpo;     erro400   HTTP 400;
      bloqueia   segura a resposta até `liberar` (evento do avaliador);
      gotejo     manda a primeira palavra e segura o resto até `avancar`;
      cai_no_meio  manda duas palavras e fecha a conexão sem o "done".
    """

    def __init__(self, modo: str = "ok", roteiro: tuple[str, ...] = (), texto: str = TEXTO, modelos: tuple[str, ...] = (MODELO_TESTE,),
                 pendurar_tags: bool = False) -> None:
        self.modo, self.roteiro, self.texto, self.modelos, self.pendurar_tags = modo, list(roteiro), texto, modelos, pendurar_tags
        self.liberar, self.avancar = threading.Event(), threading.Event()
        self.chamadas: list[dict[str, Any]] = []  # corpos recebidos em /api/chat
        self.todas: list[tuple[str, str]] = []  # (método, caminho) de tudo que chegou
        self.em_voo = 0
        self._cond = threading.Condition()
        self._httpd: _Servidor | None = None
        self.porta = 0

    @property
    def url(self) -> str:
        return f"http://127.0.0.1:{self.porta}"

    def iniciar(self, porta: int = 0) -> "Upstream":
        fim = time.monotonic() + 10
        while True:
            try:
                self._httpd = _Servidor(("127.0.0.1", porta), self._handler())
                break
            except OSError:
                if time.monotonic() > fim:
                    raise Pulado("não consegui reabrir a porta do servidor de teste") from None
                time.sleep(0.2)
        self._httpd.daemon_threads = True
        self.porta = self._httpd.server_address[1]
        threading.Thread(target=self._httpd.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True).start()
        return self

    def parar(self) -> None:
        self.liberar.set()
        self.avancar.set()
        if self._httpd:
            self._httpd.shutdown()
            self._httpd.server_close()
            self._httpd = None

    def _proximo_modo(self) -> str:
        with self._cond:
            return self.roteiro.pop(0) if self.roteiro else self.modo

    def esperar_chamadas(self, n: int) -> None:
        esperar(lambda: len(self.chamadas) >= n, f"o servidor de modelos receber {n} chamada(s) de /api/chat (recebeu {len(self.chamadas)})")

    def esperar_em_voo(self, n: int) -> None:
        esperar(lambda: self.em_voo >= n, f"{n} chamada(s) ao modelo em andamento (há {self.em_voo})")

    def _handler(self) -> type[BaseHTTPRequestHandler]:
        up = self

        class H(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.0"

            def log_message(self, *_a: Any) -> None:
                pass

            def _json(self, status: int, obj: dict[str, Any]) -> None:
                dados = json.dumps(obj).encode()
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(dados)))
                self.end_headers()
                self.wfile.write(dados)

            def do_GET(self) -> None:
                with up._cond:
                    up.todas.append(("GET", self.path))
                if self.path == "/api/tags":
                    if up.pendurar_tags:
                        up.liberar.wait(120)
                    self._json(200, {"models": [{"name": m, "model": m} for m in up.modelos]})
                elif self.path == "/api/version":
                    self._json(200, {"version": "0.0.0-avaliador"})
                else:
                    self._json(404, {"error": "404 page not found"})

            def do_POST(self) -> None:
                corpo = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"{}")
                with up._cond:
                    up.todas.append(("POST", self.path))
                    if self.path == "/api/chat":
                        up.chamadas.append(corpo)
                if self.path != "/api/chat":
                    return self._json(404, {"error": "404 page not found"})
                try:
                    self._chat(corpo, up._proximo_modo())
                except OSError:
                    pass  # o cliente (a API do aluno) fechou: esperado nos testes de prazo

            def _chat(self, corpo: dict[str, Any], modo: str) -> None:
                if modo == "erro500":
                    return self._json(500, {"error": MARCADOR_ERRO})
                if modo == "erro400":
                    return self._json(400, {"error": MARCADOR_ERRO})
                if modo == "bloqueia":
                    with up._cond:
                        up.em_voo += 1
                    try:
                        up.liberar.wait(120)
                    finally:
                        with up._cond:
                            up.em_voo -= 1
                stream = corpo.get("stream", True)
                palavras = re.findall(r"\S+\s*", up.texto)
                final = {"done": True, "done_reason": "stop", "prompt_eval_count": TOKENS[0], "eval_count": TOKENS[1], "message": {"role": "assistant", "content": ""}}
                if not stream:
                    if modo == "cai_no_meio":
                        self.send_response(200)
                        self.send_header("Content-Length", "500")
                        self.end_headers()
                        self.wfile.write(b'{"message": {"content": "par')
                        return
                    return self._json(200, {"model": corpo.get("model"), "done": True, "done_reason": "stop", "prompt_eval_count": TOKENS[0],
                                            "eval_count": TOKENS[1], "message": {"role": "assistant", "content": up.texto}})
                self.send_response(200)
                self.send_header("Content-Type", "application/x-ndjson")
                self.end_headers()  # HTTP/1.0: o fim do stream é o fechamento da conexão
                for i, p in enumerate(palavras):
                    self.wfile.write((json.dumps({"model": corpo.get("model"), "done": False, "message": {"role": "assistant", "content": p}}) + "\n").encode())
                    self.wfile.flush()
                    if modo == "gotejo" and i == 0:
                        up.avancar.wait(120)
                    if modo == "cai_no_meio" and i == 1:
                        return
                self.wfile.write((json.dumps({"model": corpo.get("model"), **final}) + "\n").encode())

        return H


# ---------------------------------------------------------------- a API do aluno como processo
class Api:
    def __init__(self, pasta: Path, ollama_url: str, modelo: str, extra: dict[str, str], tmp: Path) -> None:
        self.pasta, self.tmp = pasta, tmp
        self.porta = porta_livre()
        self.trace_arquivo = tmp / "trace.jsonl"
        self._saida = tmp / "saida.txt"
        env = {**os.environ, **ENV_PADRAO, "HOST": "127.0.0.1", "PORT": str(self.porta), "OLLAMA_URL": ollama_url, "OLLAMA_MODEL": modelo,
               "TRACE_ARQUIVO": str(self.trace_arquivo), "PYTHONUNBUFFERED": "1", "PYTHONIOENCODING": "utf-8", "PYTHONDONTWRITEBYTECODE": "1"}
        env.update(extra)
        self._arq = self._saida.open("wb")
        flags = subprocess.CREATE_NEW_PROCESS_GROUP if WINDOWS else 0
        self.proc = subprocess.Popen(
            [sys.executable, str(pasta / "solucao.py")], cwd=pasta, env=env, stdin=subprocess.DEVNULL, stdout=self._arq,
            stderr=subprocess.STDOUT, creationflags=flags, start_new_session=not WINDOWS,
        )
        self._esperar_subir()

    # ---- ciclo de vida
    def saida(self) -> str:
        self._arq.flush()
        return self._saida.read_text(encoding="utf-8", errors="replace")

    def _diagnostico(self) -> str:
        fim = self.saida().strip().splitlines()[-3:]
        estado = f"o processo terminou (código {self.proc.returncode})" if self.proc.poll() is not None else "o processo está vivo"
        return f"{estado}; saída: {' | '.join(fim)[:240]}"

    def _esperar_subir(self) -> None:
        fim = time.monotonic() + PRAZO_SUBIR_S
        while time.monotonic() < fim:
            if self.proc.poll() is not None:
                raise Falha(f"a API não subiu: {self._diagnostico()}")
            try:
                if self.get("/vivo", timeout=2).status == 200:
                    return
            except Falha:
                time.sleep(0.1)
        raise Falha(f"a API não respondeu a GET /vivo em {PRAZO_SUBIR_S:g}s: {self._diagnostico()}")

    def vivo(self) -> bool:
        return self.proc.poll() is None

    def sinal_de_encerramento(self) -> None:
        """SIGTERM; no Windows, Ctrl+Break (o processo foi criado em grupo próprio, então só ele recebe)."""
        try:
            self.proc.send_signal(signal.CTRL_BREAK_EVENT if WINDOWS else signal.SIGTERM)
        except OSError as e:
            raise Pulado(f"não consegui enviar o sinal de encerramento neste ambiente ({e})") from None

    def matar(self) -> None:
        try:
            if self.proc.poll() is None:
                if WINDOWS:  # o python do venv é um lançador que tem filho: mata a árvore inteira
                    subprocess.run(["taskkill", "/F", "/T", "/PID", str(self.proc.pid)], capture_output=True, timeout=30)
                else:
                    os.killpg(self.proc.pid, signal.SIGKILL)
            self.proc.wait(timeout=15)
        except (OSError, subprocess.TimeoutExpired):
            pass
        finally:
            self._arq.close()

    # ---- requisições
    def _conexao(self, timeout: float) -> http.client.HTTPConnection:
        return http.client.HTTPConnection("127.0.0.1", self.porta, timeout=timeout)

    def req(self, metodo: str, caminho: str, corpo: bytes | None = None, cab: dict[str, str] | None = None, timeout: float = PRAZO_HTTP_S) -> Resp:
        conn = self._conexao(timeout)
        try:
            conn.request(metodo, caminho, body=corpo, headers=cab or {})
            r = conn.getresponse()
            return Resp(r.status, {k.lower(): v for k, v in r.getheaders()}, r.read())
        except (TimeoutError, socket.timeout):
            raise Falha(f"{metodo} {caminho} não respondeu em {timeout:g}s ({self._diagnostico()})") from None
        except (ConnectionResetError, ConnectionAbortedError) as e:
            dica = " Se a API respondeu sem ler o corpo do pedido, o cliente pode perder a resposta: leia o corpo (dentro do limite) antes de recusar." if corpo else ""
            raise Falha(f"{metodo} {caminho}: a conexão foi cortada ({type(e).__name__}); {self._diagnostico()}.{dica}") from None
        except (OSError, http.client.HTTPException) as e:
            raise Falha(f"{metodo} {caminho} falhou ({type(e).__name__}); {self._diagnostico()}") from None
        finally:
            conn.close()

    def get(self, caminho: str, timeout: float = PRAZO_HTTP_S) -> Resp:
        return self.req("GET", caminho, timeout=timeout)

    def post(self, corpo: Any, rid: str | None = None, timeout: float = PRAZO_HTTP_S, bruto: bytes | None = None) -> Resp:
        dados = bruto if bruto is not None else json.dumps(corpo, ensure_ascii=False).encode("utf-8")
        cab = {"Content-Type": "application/json"}
        if rid:
            cab["X-Request-Id"] = rid
        return self.req("POST", "/perguntar", dados, cab, timeout)

    def perguntar(self, pergunta: str = PERGUNTA, **extra: Any) -> Resp:
        rid = extra.pop("rid", None)
        timeout = extra.pop("timeout", PRAZO_HTTP_S)
        return self.post({"pergunta": pergunta, **extra}, rid=rid, timeout=timeout)

    def stream(self, pergunta: str = PERGUNTA, rid: str | None = None, timeout: float = PRAZO_HTTP_S) -> Fluxo:
        conn = self._conexao(timeout)
        cab = {"Content-Type": "application/json", **({"X-Request-Id": rid} if rid else {})}
        try:
            conn.request("POST", "/perguntar", body=json.dumps({"pergunta": pergunta, "stream": True}).encode(), headers=cab)
            return Fluxo(conn, conn.getresponse())
        except (OSError, http.client.HTTPException) as e:
            conn.close()
            raise Falha(f"POST /perguntar (stream) falhou ({type(e).__name__}); {self._diagnostico()}") from None

    def metricas(self) -> dict[str, Any]:
        r = self.get("/metricas")
        exigir(r.status == 200, f"GET /metricas devolveu {r.status}, esperava 200")
        return r.json()

    # ---- trace
    def linhas_trace(self) -> list[dict[str, Any]]:
        if not self.trace_arquivo.exists():
            return []
        saida = []
        for n, linha in enumerate(self.trace_arquivo.read_text(encoding="utf-8").splitlines(), 1):
            if not linha.strip():
                continue
            try:
                obj = json.loads(linha)
            except ValueError:
                raise Falha(f"o trace não é JSONL: a linha {n} não é JSON") from None
            exigir(isinstance(obj, dict), f"o trace deve ter um objeto JSON por linha (linha {n})")
            saida.append(obj)
        return saida

    def trace_de(self, rid: str) -> dict[str, Any]:
        """A linha do trace com esse id; espera aparecer (o trace pode ser gravado depois da resposta)."""
        def achar() -> dict[str, Any] | None:
            return next((l for l in self.linhas_trace() if l.get("id") == rid), None)

        try:
            return esperar(achar, f"uma linha do trace com id {rid!r}", 10)
        except Falha:
            ids = [l.get("id") for l in self.linhas_trace()]
            raise Falha(f"nenhuma linha do trace tem id {rid!r} (ids no arquivo: {ids[:4]}); confira TRACE_ARQUIVO") from None


class Tarefa(threading.Thread):
    """Executa `fn` numa thread (para segurar uma requisição aberta enquanto o avaliador faz outra coisa)."""

    def __init__(self, fn: Callable[[], Any]) -> None:
        super().__init__(daemon=True)
        self.fn, self.resultado, self.erro = fn, None, None
        self.start()

    def run(self) -> None:
        try:
            self.resultado = self.fn()
        except BaseException as e:  # noqa: BLE001 - repassa para quem espera
            self.erro = e

    def concluida(self) -> bool:
        return not self.is_alive()

    def resultado_em(self, prazo_s: float, o_que: str) -> Any:
        self.join(prazo_s)
        exigir(not self.is_alive(), f"{o_que} não terminou em {prazo_s:g}s")
        if self.erro:
            raise self.erro
        return self.resultado


# ---------------------------------------------------------------- contexto da rodada
class Ctx:
    def __init__(self, pasta: Path, modelo: Any) -> None:
        self.pasta, self.modelo = Path(pasta).resolve(), modelo
        self._vivos: list[Any] = []
        self._compose: Any = None
        self.ids_corpus = {c["id"] for c in corpus_politicas()}

    @contextmanager
    def upstream(self, **kw: Any) -> Iterator[Upstream]:
        up = Upstream(**kw).iniciar()
        self._vivos.append(up)
        try:
            yield up
        finally:
            up.parar()

    @contextmanager
    def api(self, up: Upstream | str, modelo: str = MODELO_TESTE, **env: str) -> Iterator[Api]:
        tmp = Path(tempfile.mkdtemp(prefix="pwlab-app-"))
        a: Api | None = None
        try:
            a = Api(self.pasta, up if isinstance(up, str) else up.url, modelo, {k: str(v) for k, v in env.items()}, tmp)
            self._vivos.append(a)
            yield a
        finally:
            if a is not None:
                a.matar()
            for _ in range(10):  # no Windows o arquivo pode ficar preso por instantes depois da morte do processo
                try:
                    shutil.rmtree(tmp)
                    break
                except OSError:
                    time.sleep(0.2)
            else:
                shutil.rmtree(tmp, ignore_errors=True)

    def encerrar_tudo(self) -> None:
        for v in reversed(self._vivos):
            try:
                v.matar() if isinstance(v, Api) else v.parar()
            except Exception:  # noqa: BLE001
                pass


def _erro_ou_degradado(r: Resp, o_que: str) -> str:
    """Aceita as duas formas de degradação explícita e devolve o código: erro 5xx claro, ou 200 com `degradado: true`."""
    if r.status == 200:
        j = r.json()
        exigir(j.get("degradado") is True, f"{o_que}: devolveu 200 como se estivesse tudo bem (sem `degradado: true`); isso esconde o problema")
        return "degradado"
    exigir(r.status in (502, 503, 504), f"{o_que}: esperava erro 502/503/504 (ou 200 com degradado: true), veio HTTP {r.status}: {r.resumo!r}")
    return r.erro()["codigo"]


# ================================================================ contrato
def t_perguntar_ok(c: Ctx, _e: dict) -> None:
    with c.upstream() as up, c.api(up) as a:
        r = a.perguntar()
        exigir(r.status == 200, f"POST /perguntar válido devolveu HTTP {r.status}: {r.resumo!r}")
        exigir(r.headers.get("content-type", "").startswith("application/json"), "Content-Type deveria ser application/json")
        j = r.json()
        exigir(isinstance(j.get("resposta"), str) and TEXTO.strip() in j["resposta"], "o campo `resposta` deve trazer o texto gerado pelo modelo")
        exigir(isinstance(j.get("id"), str) and j["id"], "falta o campo `id` (id da requisição)")
        tr = j.get("trechos")
        exigir(isinstance(tr, list) and tr and all(isinstance(x, str) and x in c.ids_corpus for x in tr), "`trechos` deve ser uma lista de ids de políticas do corpus")
        exigir(j.get("modelo") == MODELO_TESTE, f"`modelo` deveria ser {MODELO_TESTE!r} (vem de OLLAMA_MODEL), veio {j.get('modelo')!r}")
        exigir(isinstance(j.get("prompt_versao"), str) and j["prompt_versao"], "falta `prompt_versao`")
        exigir(j.get("degradado") is False, "`degradado` deve ser false numa resposta normal")
        uso = j.get("uso")
        exigir(isinstance(uso, dict) and uso.get("tokens_entrada") == TOKENS[0] and uso.get("tokens_saida") == TOKENS[1]
               and isinstance(uso.get("custo_usd"), (int, float)), f"`uso` deve trazer tokens_entrada={TOKENS[0]}, tokens_saida={TOKENS[1]} (do servidor de modelos) e custo_usd")
        exigir(len(up.chamadas) == 1 and up.chamadas[0].get("model") == MODELO_TESTE, "a API deve chamar o modelo de OLLAMA_MODEL exatamente uma vez")
        exigir(PERGUNTA in json.dumps(up.chamadas[0], ensure_ascii=False), "a pergunta não chegou ao prompt enviado ao modelo")


def t_json_invalido(c: Ctx, _e: dict) -> None:
    with c.upstream() as up, c.api(up) as a:
        for bruto in (b"{isto nao e json", b"[1, 2, 3]", b'"texto"'):
            r = a.post(None, bruto=bruto)
            exigir(r.status == 400, f"corpo {bruto[:16]!r}: esperava HTTP 400, veio {r.status}")
            r.erro()
            exigir(r.headers.get("x-request-id"), "toda resposta, inclusive de erro, leva o cabeçalho X-Request-Id")
        exigir(not up.chamadas, "entrada inválida não pode chegar ao modelo")


def t_campos_invalidos(c: Ctx, _e: dict) -> None:
    with c.upstream() as up, c.api(up) as a:
        for corpo in ({}, {"pergunta": 42}, {"pergunta": None}, {"pergunta": "   "}, {"pergunta": ["a"]}, {"pergunta": "oi", "stream": "sim"}):
            r = a.post(corpo)
            exigir(r.status == 422, f"corpo {json.dumps(corpo)}: esperava HTTP 422, veio {r.status}")
            r.erro()
        exigir(not up.chamadas, "entrada inválida não pode chegar ao modelo")


def t_limite_de_tamanho(c: Ctx, _e: dict) -> None:
    with c.upstream() as up, c.api(up, MAX_PERGUNTA_CHARS="200") as a:
        no_limite = ("férias " * 40)[:200]
        exigir(len(no_limite) == 200, "erro do avaliador")
        r = a.perguntar(no_limite)
        exigir(r.status == 200, f"pergunta com exatamente 200 caracteres (o limite) devolveu HTTP {r.status}: {r.resumo!r}")
        r = a.perguntar(no_limite + "s")
        exigir(r.status == 413, f"pergunta com 201 caracteres (limite 200) deveria dar HTTP 413, veio {r.status}")
        r.erro()
        exigir(len(up.chamadas) == 1, "a pergunta grande demais não pode chegar ao modelo")


def t_corpo_declarado_enorme(c: Ctx, _e: dict) -> None:
    with c.upstream() as up, c.api(up) as a:
        with socket.create_connection(("127.0.0.1", a.porta), timeout=10) as s:
            s.sendall(b"POST /perguntar HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: 50000000\r\n\r\n")
            try:
                inicio = s.recv(4096)
            except (TimeoutError, socket.timeout):
                raise Falha("o corpo declarado tem 50 MB e a API ficou esperando por ele em vez de recusar pelo cabeçalho Content-Length (HTTP 413)") from None
            except OSError:
                inicio = b""
        exigir(inicio.startswith(b"HTTP/1.") and b" 413" in inicio.split(b"\r\n", 1)[0], f"esperava HTTP 413 para um corpo declarado de 50 MB, veio {inicio[:30]!r}")
        exigir(a.vivo(), "a API caiu")


def t_rotas_e_metodos(c: Ctx, _e: dict) -> None:
    with c.upstream() as up, c.api(up) as a:
        r = a.get("/nao-existe")
        exigir(r.status == 404, f"rota inexistente deveria dar 404, veio {r.status}")
        r.erro()
        r = a.get("/perguntar")
        exigir(r.status == 405, f"GET /perguntar deveria dar 405, veio {r.status}")
        exigir("POST" in r.headers.get("allow", "").upper(), "a resposta 405 deveria trazer o cabeçalho Allow: POST")
        r = a.req("POST", "/vivo")  # sem corpo: aqui só importa o método
        exigir(r.status == 405, f"POST /vivo deveria dar 405, veio {r.status}")


def t_stream(c: Ctx, _e: dict) -> None:
    with c.upstream(modo="gotejo") as up, c.api(up) as a:
        f = a.stream()
        try:
            exigir(f.status == 200, f"stream devolveu HTTP {f.status}")
            exigir("ndjson" in f.headers.get("content-type", ""), f"Content-Type do stream deveria ser application/x-ndjson, veio {f.headers.get('content-type')!r}")
            primeira = f.proxima()
            exigir(primeira is not None and isinstance(primeira.get("delta"), str),
                   'o primeiro pedaço (`{"delta": "..."}`) deve chegar enquanto o modelo ainda gera; veio ' + repr(primeira))
            up.avancar.set()  # só agora o servidor de teste solta o resto: se a API tivesse guardado tudo, o pedaço acima não teria chegado
            linhas = [primeira, *f.todas()]
        finally:
            f.fechar()
        deltas = [l["delta"] for l in linhas if "delta" in l]
        exigir(len(deltas) >= 2, "esperava vários pedaços `delta`")
        exigir("".join(deltas).strip() == TEXTO.strip(), "os pedaços, concatenados, deveriam formar a resposta do modelo")
        fim = linhas[-1]
        exigir(fim.get("fim") is True, 'a última linha deve ser `{"fim": true, ...}`')
        exigir(isinstance(fim.get("id"), str) and isinstance(fim.get("trechos"), list) and fim.get("degradado") is False, "a linha final precisa de id, trechos e degradado=false")
        exigir(isinstance(fim.get("uso"), dict) and fim["uso"].get("tokens_saida") == TOKENS[1], "a linha final deve trazer `uso` com os tokens do modelo")
        exigir(sum(1 for l in linhas if "fim" in l) == 1 and not any("erro" in l for l in linhas), "uma linha `fim` só, e nenhuma de erro")
        exigir(f.headers.get("x-request-id") == fim["id"], "o cabeçalho X-Request-Id deve ser igual ao `id` da linha final")


def t_metricas(c: Ctx, _e: dict) -> None:
    with c.upstream() as up, c.api(up) as a:
        a.perguntar(rid="m-1")
        a.perguntar(rid="m-2")
        a.post({"pergunta": ""})
        m = esperar(lambda: (m := a.metricas())["requisicoes_total"] == 3 and m, "requisicoes_total chegar a 3 (só POST /perguntar conta)")
        exigir(m.get("por_status") == {"200": 2, "422": 1}, f'por_status deveria ser {{"200": 2, "422": 1}}, veio {m.get("por_status")}')
        exigir(m.get("em_andamento") == 0, "em_andamento deveria ser 0 sem nada em curso")
        exigir(m.get("tokens_entrada_total") == 2 * TOKENS[0] and m.get("tokens_saida_total") == 2 * TOKENS[1], "tokens_entrada_total e tokens_saida_total devem somar as 2 respostas")
        esperado = 2 * (TOKENS[0] * 2 + TOKENS[1] * 8) / 1e6
        exigir(isinstance(m.get("custo_usd_total"), (int, float)) and abs(m["custo_usd_total"] - esperado) < 1e-6, f"custo_usd_total deveria ser {esperado:.6f}, veio {m.get('custo_usd_total')}")
        lat = m.get("latencia_ms")
        exigir(isinstance(lat, dict) and all(isinstance(lat.get(k), (int, float)) and lat[k] > 0 for k in ("p50", "p95")), "latencia_ms deve ter p50 e p95 (números > 0)")
        for chave in ("recusadas_total", "erros_modelo_total", "tentativas_extras_total"):
            exigir(isinstance(m.get(chave), int) and m[chave] == 0, f"{chave} deveria existir e valer 0")


# ================================================================ saúde
def t_vivo(c: Ctx, _e: dict) -> None:
    with c.upstream() as up, c.api(up) as a:
        antes = len(up.todas)
        for _ in range(5):
            r = a.get("/vivo")
            exigir(r.status == 200, f"GET /vivo devolveu {r.status}")
            exigir(r.json().get("status") == "vivo", 'o corpo de /vivo deve ser {"status": "vivo"}')
        exigir(len(up.todas) == antes, "GET /vivo não pode consultar o servidor de modelos: vivo é só \"o processo responde\"")


def t_pronto_ok(c: Ctx, _e: dict) -> None:
    with c.upstream() as up, c.api(up) as a:
        r = a.get("/pronto")
        exigir(r.status == 200 and r.json().get("pronto") is True, f'com o modelo disponível, /pronto deve dar 200 e {{"pronto": true}}; veio {r.status} {r.resumo!r}')


def t_pronto_sem_modelo(c: Ctx, _e: dict) -> None:
    with c.upstream() as up, c.api(up, modelo="modelo-que-nao-existe:7b") as a:
        r = a.get("/pronto")
        exigir(r.status == 503, f"o servidor de modelos está de pé, mas sem o modelo configurado: /pronto deveria dar 503, veio {r.status}")
        j = r.json()
        exigir(j.get("pronto") is False and isinstance(j.get("motivo"), str) and j["motivo"].strip(), 'o 503 de /pronto deve trazer {"pronto": false, "motivo": "..."}')
        exigir(a.get("/vivo").status == 200, "/vivo deve continuar 200")


def t_pronto_nao_trava(c: Ctx, _e: dict) -> None:
    with c.upstream(pendurar_tags=True) as up, c.api(up) as a:
        r = a.get("/pronto", timeout=12)  # a API tem de desistir sozinha da sonda; este prazo só protege o avaliador
        exigir(r.status == 503, f"com o servidor de modelos pendurado, /pronto deveria dar 503, veio {r.status}")
        exigir(a.get("/vivo", timeout=5).status == 200, "/vivo deve continuar 200 mesmo com a sonda pendurada")


# ================================================================ degradação
def t_fora_do_ar_vivo_e_pronto(c: Ctx, _e: dict) -> None:
    with c.upstream() as up, c.api(up) as a:
        exigir(a.get("/pronto").status == 200, "com o modelo no ar, /pronto deveria dar 200")
        up.parar()  # o servidor de modelos cai com a API em pé
        r = a.get("/pronto", timeout=15)
        exigir(r.status == 503, f"com o servidor de modelos fora do ar, /pronto deveria dar 503, veio {r.status}")
        exigir(r.json().get("pronto") is False and r.json().get("motivo"), 'o 503 deve trazer {"pronto": false, "motivo": ...}')
        exigir(a.get("/vivo").status == 200 and a.vivo(), "com o modelo fora do ar o processo continua vivo: /vivo 200")


def t_fora_do_ar_perguntar(c: Ctx, _e: dict) -> None:
    with c.upstream() as up, c.api(up, TIMEOUT_MODELO_S="10") as a:
        up.parar()
        r = a.perguntar(rid="queda-1", timeout=40)
        codigo = _erro_ou_degradado(r, "modelo fora do ar")
        exigir(r.headers.get("x-request-id") == "queda-1", "o X-Request-Id deve voltar também na falha")
        linha = a.trace_de("queda-1")
        exigir(linha.get("erro") or linha.get("degradado") is True, "o trace da requisição que falhou deve registrar o erro (campo `erro`)")
        m = esperar(lambda: (m := a.metricas())["requisicoes_total"] >= 1 and m, "a requisição aparecer em /metricas")
        exigir(m.get("erros_modelo_total", 0) >= 1, f"/metricas deve contar a falha do modelo em erros_modelo_total (código: {codigo})")


def t_recuperacao(c: Ctx, _e: dict) -> None:
    with c.upstream() as up, c.api(up) as a:
        porta = up.porta
        up.parar()
        exigir(a.get("/pronto", timeout=15).status == 503, "com o modelo fora do ar, /pronto deveria dar 503")
        novo = Upstream(modelos=(MODELO_TESTE,)).iniciar(porta)  # o servidor de modelos volta, e a API não é reiniciada
        c._vivos.append(novo)
        try:
            esperar(lambda: a.get("/pronto", timeout=15).status == 200, "/pronto voltar a 200 depois que o modelo voltou (sem reiniciar a API)")
            r = a.perguntar()
            exigir(r.status == 200, f"depois que o modelo voltou, /perguntar deveria dar 200, veio {r.status}")
        finally:
            novo.parar()


def t_timeout(c: Ctx, _e: dict) -> None:
    with c.upstream(modo="bloqueia") as up, c.api(up, TIMEOUT_MODELO_S="1.5", MAX_TENTATIVAS="1") as a:
        r = a.perguntar(timeout=40)  # o modelo nunca responde; quem desiste é a API
        _erro_ou_degradado(r, "modelo que não responde (timeout)")
        up.modo = "ok"  # o modelo "melhora"; a chamada presa fica para trás
        r = a.perguntar(timeout=20)
        exigir(r.status == 200, f"depois do timeout a vaga deveria ter sido liberada: a pergunta seguinte deu HTTP {r.status}")
        m = esperar(lambda: (m := a.metricas())["em_andamento"] == 0 and m, "em_andamento voltar a 0")


def t_retry_transitorio(c: Ctx, _e: dict) -> None:
    with c.upstream(roteiro=("erro500", "ok")) as up, c.api(up, MAX_TENTATIVAS="3") as a:
        r = a.perguntar()
        exigir(r.status == 200, f"uma falha 500 passageira deveria ser repetida e dar 200; veio HTTP {r.status}")
        exigir(len(up.chamadas) == 2, f"esperava 2 chamadas ao modelo (a que falhou e a repetição), houve {len(up.chamadas)}")


def t_retry_limitado(c: Ctx, _e: dict) -> None:
    with c.upstream(modo="erro500") as up, c.api(up, MAX_TENTATIVAS="3") as a:
        r = a.perguntar()
        _erro_ou_degradado(r, "modelo que só devolve 500")
        exigir(len(up.chamadas) == 3, f"MAX_TENTATIVAS=3: esperava exatamente 3 chamadas ao modelo, houve {len(up.chamadas)}")


def t_sem_retry_no_inseguro(c: Ctx, _e: dict) -> None:
    with c.upstream(modo="erro400") as up, c.api(up, MAX_TENTATIVAS="3") as a:
        r = a.perguntar()
        _erro_ou_degradado(r, "modelo que recusa o pedido (4xx)")
        exigir(len(up.chamadas) == 1, f"um 4xx não melhora ao repetir: esperava 1 chamada, houve {len(up.chamadas)}")
    with c.upstream(modo="cai_no_meio") as up, c.api(up, MAX_TENTATIVAS="3") as a:
        f = a.stream()
        try:
            linhas = f.todas()
        finally:
            f.fechar()
        exigir(any("delta" in l for l in linhas), "o stream deveria ter entregue os primeiros pedaços")
        exigir(len(up.chamadas) == 1, f"depois que pedaços já saíram para o cliente não dá para repetir (duplicaria texto): esperava 1 chamada, houve {len(up.chamadas)}")


def t_stream_cai_no_meio(c: Ctx, _e: dict) -> None:
    with c.upstream(modo="cai_no_meio") as up, c.api(up, MAX_TENTATIVAS="3") as a:
        f = a.stream(rid="cai-1")
        try:
            exigir(f.status == 200, f"o stream já tinha começado: esperava HTTP 200, veio {f.status}")
            linhas = f.todas()
        finally:
            f.fechar()
        exigir(any("delta" in l for l in linhas), "os pedaços recebidos antes da queda deveriam ter chegado")
        ultima = linhas[-1]
        exigir("fim" not in ultima and isinstance(ultima.get("erro"), dict) and ultima["erro"].get("codigo"),
               'se o modelo cai no meio, a última linha deve ser `{"erro": {"codigo", "mensagem"}}` e nunca um `fim` falso')
        exigir(not any("fim" in l for l in linhas), "não pode haver linha `fim` numa resposta incompleta")
        linha = a.trace_de("cai-1")
        exigir(linha.get("erro"), "o trace deve registrar o erro mesmo com o status 200 já enviado")


def t_erro_sem_vazamento(c: Ctx, _e: dict) -> None:
    for modo in ("erro500", "erro400"):
        with c.upstream(modo=modo) as up, c.api(up, MAX_TENTATIVAS="1") as a:
            r = a.perguntar()
            _erro_ou_degradado(r, f"modelo com {modo}")
            visivel = r.texto + json.dumps(r.headers)
            for proibido in (MARCADOR_ERRO, "127.0.0.1", str(up.porta), "Traceback", ".py"):
                exigir(proibido not in visivel, f"a resposta de erro vaza detalhe interno ({proibido!r}): a mensagem é para o cliente, o detalhe vai para o trace")


# ================================================================ concorrência
def _segurar(a: Api, n: int = 1) -> list[Tarefa]:
    return [Tarefa(lambda: a.perguntar(timeout=60)) for _ in range(n)]


def t_recusa_rapida(c: Ctx, _e: dict) -> None:
    with c.upstream(modo="bloqueia") as up, c.api(up, MAX_CONCORRENCIA="1") as a:
        ocupada = _segurar(a)[0]
        up.esperar_em_voo(1)
        r = a.perguntar(timeout=8)  # a recusa tem de ser imediata; este prazo só protege o avaliador
        exigir(r.status == 429, f"com a única vaga ocupada, a 2a pergunta deveria ser recusada com 429, veio {r.status}")
        r.erro()
        espera = r.headers.get("retry-after", "")
        exigir(re.fullmatch(r"\d+(\.\d+)?", espera.strip() or "x"), f"a resposta 429 deve trazer Retry-After (segundos); veio {espera!r}")
        exigir(len(up.chamadas) == 1, "a pergunta recusada não pode ter chegado ao modelo")
        up.liberar.set()
        r1 = ocupada.resultado_em(30, "a pergunta que estava em andamento")
        exigir(r1.status == 200, f"a pergunta em andamento deveria terminar com 200, deu {r1.status}")


def t_vivo_e_metricas_ocupado(c: Ctx, _e: dict) -> None:
    with c.upstream(modo="bloqueia") as up, c.api(up, MAX_CONCORRENCIA="1") as a:
        ocupada = _segurar(a)[0]
        up.esperar_em_voo(1)
        exigir(a.get("/vivo", timeout=8).status == 200, "com a vaga ocupada, /vivo deve continuar respondendo (a API não pode atender uma requisição por vez)")
        exigir(a.get("/pronto", timeout=8).status == 200, "com a vaga ocupada, mas o modelo de pé, /pronto continua 200")
        esperar(lambda: a.metricas()["em_andamento"] == 1, "/metricas mostrar em_andamento = 1")
        up.liberar.set()
        ocupada.resultado_em(30, "a pergunta em andamento")
        esperar(lambda: a.metricas()["em_andamento"] == 0, "em_andamento voltar a 0")


def t_limite_configuravel(c: Ctx, _e: dict) -> None:
    with c.upstream(modo="bloqueia") as up, c.api(up, MAX_CONCORRENCIA="2") as a:
        duas = _segurar(a, 2)
        up.esperar_em_voo(2)
        r = a.perguntar(timeout=8)
        exigir(r.status == 429, f"MAX_CONCORRENCIA=2 com 2 em andamento: a 3a deveria dar 429, veio {r.status}")
        up.liberar.set()
        for t in duas:
            exigir(t.resultado_em(30, "pergunta em andamento").status == 200, "as duas perguntas em andamento deveriam terminar com 200")
        exigir(len(up.chamadas) == 2, "só as duas perguntas aceitas chegam ao modelo")
        m = a.metricas()
        exigir(m.get("recusadas_total") == 1, f"recusadas_total deveria ser 1, veio {m.get('recusadas_total')}")


def t_vagas_nao_vazam(c: Ctx, _e: dict) -> None:
    with c.upstream(modo="erro500") as up, c.api(up, MAX_CONCORRENCIA="1", MAX_TENTATIVAS="1") as a:
        for _ in range(3):  # a falha do modelo tem de devolver a vaga
            _erro_ou_degradado(a.perguntar(), "modelo com erro")
        exigir(a.post({"pergunta": ""}).status == 422, "a validação também tem de devolver a vaga")
        up.modo = "ok"
        exigir(a.perguntar().status == 200, "depois de 3 falhas e 1 entrada inválida a vaga única deveria estar livre")
    with c.upstream(modo="gotejo") as up, c.api(up, MAX_CONCORRENCIA="1") as a:
        f = a.stream()
        try:
            exigir(f.proxima() is not None, "o primeiro pedaço deveria chegar")
        finally:
            f.fechar()  # o cliente some no meio do stream
        up.avancar.set()
        esperar(lambda: a.metricas()["em_andamento"] == 0, "a vaga ser devolvida depois que o cliente desapareceu")
        up.modo = "ok"
        exigir(a.perguntar().status == 200, "depois que o cliente sumiu, a vaga deveria estar livre")


def t_encerramento_limpo(c: Ctx, _e: dict) -> None:
    with c.upstream(modo="bloqueia") as up, c.api(up, PRAZO_ENCERRAMENTO_S="20") as a:
        em_curso = _segurar(a)[0]
        up.esperar_em_voo(1)
        a.sinal_de_encerramento()

        def parou_de_receber() -> bool:
            try:
                r = a.get("/pronto", timeout=5)
            except Falha:
                return True  # o processo já nem aceita conexões: aceitável, desde que não tenha morrido
            return r.status == 503

        esperar(parou_de_receber, "/pronto passar a 503 (ou a conexão ser recusada) depois do sinal de encerramento")
        exigir(a.vivo(), "o processo morreu logo depois do sinal: o encerramento limpo espera as requisições em andamento terminarem")
        exigir(not em_curso.concluida(), "a requisição em andamento foi interrompida pelo encerramento")
        try:
            nova = a.perguntar(timeout=8)
            exigir(nova.status == 503, f"durante o encerramento, uma pergunta nova deveria ser recusada (503), veio {nova.status}")
        except Falha:
            pass  # conexão recusada: também vale
        up.liberar.set()
        r = em_curso.resultado_em(30, "a pergunta em andamento")
        exigir(r.status == 200 and r.json().get("resposta"), f"a pergunta que estava em andamento deveria terminar normalmente, deu HTTP {r.status}")
        try:
            codigo = a.proc.wait(timeout=30)
        except subprocess.TimeoutExpired:
            raise Falha("o processo não encerrou depois de terminar as requisições") from None
        exigir(codigo == 0, f"o encerramento limpo deve sair com código 0, saiu com {codigo}")


# ================================================================ trace
ID_SEGURO = re.compile(r"^[A-Za-z0-9._-]{1,64}$")


def t_id_propagado(c: Ctx, _e: dict) -> None:
    with c.upstream() as up, c.api(up) as a:
        r = a.perguntar(rid="req-abc.123_XY")
        exigir(r.headers.get("x-request-id") == "req-abc.123_XY", f"o cabeçalho X-Request-Id deveria voltar igual; veio {r.headers.get('x-request-id')!r}")
        exigir(r.json().get("id") == "req-abc.123_XY", "o campo `id` do corpo deveria ser o id recebido")
        exigir(a.trace_de("req-abc.123_XY").get("rota") == "/perguntar", "o trace deveria ter uma linha com esse id")


def t_id_gerado(c: Ctx, _e: dict) -> None:
    with c.upstream() as up, c.api(up) as a:
        ids = []
        for _ in range(2):
            r = a.perguntar()
            rid = r.headers.get("x-request-id", "")
            exigir(ID_SEGURO.match(rid), f"sem X-Request-Id na entrada, a API deve gerar um id simples (letras, números, . _ -); veio {rid!r}")
            exigir(r.json().get("id") == rid, "o `id` do corpo deve ser igual ao do cabeçalho")
            a.trace_de(rid)
            ids.append(rid)
        exigir(ids[0] != ids[1], "ids gerados deveriam ser únicos")


def t_id_hostil(c: Ctx, _e: dict) -> None:
    with c.upstream() as up, c.api(up) as a:
        for ruim in ("x" * 200, "id com espaco;<b>", "a/../b"):
            r = a.perguntar(rid=ruim)
            rid = r.headers.get("x-request-id", "")
            exigir(rid != ruim and ID_SEGURO.match(rid), f"um id de entrada fora do padrão simples deve ser trocado por um gerado (senão vira injeção de linha no log); veio {rid[:40]!r}")
            exigir(a.trace_de(rid), "o trace deve usar o id novo")


CAMPOS_TRACE = ("id", "rota", "status", "latencia_ms", "stream", "modelo", "prompt_versao", "tokens_entrada", "tokens_saida", "custo_usd", "tentativas", "erro", "etapas")


def t_campos_do_trace(c: Ctx, _e: dict) -> None:
    with c.upstream() as up, c.api(up) as a:
        r = a.perguntar(rid="trace-1")
        v = r.json()
        linha = a.trace_de("trace-1")
        faltam = [k for k in CAMPOS_TRACE if k not in linha]
        exigir(not faltam, f"faltam campos no trace: {', '.join(faltam)}")
        exigir(linha["rota"] == "/perguntar" and linha["status"] == 200 and linha["stream"] is False and linha["erro"] is None, "rota, status (200), stream (false) e erro (null) incorretos")
        exigir(isinstance(linha["latencia_ms"], (int, float)) and linha["latencia_ms"] > 0, "latencia_ms deve ser um número > 0")
        exigir(linha["modelo"] == MODELO_TESTE and linha["prompt_versao"] == v["prompt_versao"], "modelo e prompt_versao do trace devem ser os da resposta")
        exigir(linha["tokens_entrada"] == TOKENS[0] and linha["tokens_saida"] == TOKENS[1], f"tokens do trace deveriam ser {TOKENS}")
        exigir(linha["tentativas"] == 1, "tentativas deveria ser 1")
        etapas = linha["etapas"]
        exigir(isinstance(etapas, list) and all(isinstance(e, dict) and isinstance(e.get("nome"), str) and isinstance(e.get("ms"), (int, float)) and e["ms"] >= 0 for e in etapas),
               "etapas deve ser uma lista de {nome, ms}")
        nomes = {e["nome"] for e in etapas}
        exigir({"recuperacao", "modelo"} <= nomes, f"etapas deve incluir `recuperacao` e `modelo`; veio {sorted(nomes)}")
        # o stream deixa uma linha com stream=true
        f = a.stream(rid="trace-2")
        try:
            f.todas()
        finally:
            f.fechar()
        exigir(a.trace_de("trace-2").get("stream") is True, "o trace de uma pergunta em stream deve ter stream=true")


def t_trace_de_falha(c: Ctx, _e: dict) -> None:
    with c.upstream(modo="erro500") as up, c.api(up, MAX_TENTATIVAS="2") as a:
        r422 = a.post({"pergunta": ""}, rid="f-422")
        r413 = a.perguntar("x" * 300, rid="f-413")
        r5 = a.perguntar(rid="f-5xx")
        for rid, r in (("f-422", r422), ("f-413", r413), ("f-5xx", r5)):
            linha = a.trace_de(rid)
            exigir(linha.get("status") == r.status, f"o trace de {rid} deveria ter status {r.status}, tem {linha.get('status')}")
            exigir(linha.get("erro") or linha.get("degradado") is True, f"o trace de {rid} (HTTP {r.status}) deve registrar o erro")
        exigir(a.trace_de("f-5xx").get("tentativas") == 2, "o trace da falha do modelo deve registrar tentativas = 2 (MAX_TENTATIVAS)")
        exigir(a.trace_de("f-5xx").get("custo_usd") in (0, 0.0), "uma falha sem tokens custa 0")


PII = {
    "cpf": "529.982.247-25", "cpf_so_digitos": "52998224725", "email": "joana.q7731@exemplo.com.br", "email_usuario": "joana.q7731",
    "telefone": "91234-5678", "nome": "Joana Quintanilha",
}
RESPOSTA_PII = "Olá, Joana Quintanilha! Seu direito é de 30 dias de férias [POL-001]."


def t_sem_dado_pessoal(c: Ctx, _e: dict) -> None:
    pergunta = (f"Sou {PII['nome']}, CPF {PII['cpf']}, e-mail {PII['email']}, telefone (11) {PII['telefone']}. "
                "Quantos dias de férias eu tenho agora?")
    with c.upstream(texto=RESPOSTA_PII) as up, c.api(up, MAX_PERGUNTA_CHARS="300") as a:
        exigir(a.perguntar(pergunta, rid="pii-1").status == 200, "a pergunta com dados pessoais deveria ser respondida")
        f = a.stream(pergunta, rid="pii-2")
        try:
            f.todas()
        finally:
            f.fechar()
        exigir(a.perguntar(pergunta + (" bla" * 60), rid="pii-3").status == 413, "a pergunta grande deveria dar 413")
        up.modo = "erro500"
        a.perguntar(pergunta, rid="pii-4")
        for rid in ("pii-1", "pii-2", "pii-3", "pii-4"):
            a.trace_de(rid)
        tudo = (a.trace_arquivo.read_text(encoding="utf-8") + "\n" + a.saida()).lower()
        for nome, valor in PII.items():
            exigir(valor.lower() not in tudo, f"dado pessoal em claro no trace ou na saída do processo ({nome}): guarde só tamanho e hash com chave, nunca o texto")
        exigir("quantos dias de férias" not in tudo, "o texto da pergunta apareceu no trace ou na saída do processo")
        exigir("direito é de 30 dias" not in tudo, "o texto da resposta apareceu no trace ou na saída do processo")


def t_custo(c: Ctx, _e: dict) -> None:
    casos = ((2.0, 8.0), (0.5, 0.0))
    for entrada, saida in casos:
        with c.upstream() as up, c.api(up, PRECO_ENTRADA_USD_MILHAO=str(entrada), PRECO_SAIDA_USD_MILHAO=str(saida)) as a:
            esperado = (TOKENS[0] * entrada + TOKENS[1] * saida) / 1e6
            r = a.perguntar(rid="custo-1")
            custo = r.json().get("uso", {}).get("custo_usd")
            exigir(isinstance(custo, (int, float)) and abs(custo - esperado) < 1e-8, f"com preços {entrada}/{saida} por milhão, o custo deveria ser {esperado:.8f}, veio {custo}")
            no_trace = a.trace_de("custo-1").get("custo_usd")
            exigir(isinstance(no_trace, (int, float)) and abs(no_trace - esperado) < 1e-8, f"o trace deveria registrar custo_usd = {esperado:.8f}, registrou {no_trace}")


# ================================================================ empacotamento (sem subir container)
def _instrucoes(texto: str) -> list[tuple[str, str]]:
    """Dockerfile em instruções: junta as continuações com `\\` e ignora comentários."""
    juntas, atual = [], ""
    for linha in texto.splitlines():
        s = linha.strip()
        if not atual and (not s or s.startswith("#")):
            continue
        if s.endswith("\\"):
            atual += s[:-1] + " "
            continue
        juntas.append((atual + s).strip())
        atual = ""
    if atual:
        juntas.append(atual.strip())
    saida = []
    for j in juntas:
        nome, _, resto = j.partition(" ")
        saida.append((nome.upper(), resto.strip()))
    return saida


def _ler_dockerfile(pasta: Path) -> tuple[str, list[tuple[str, str]]]:
    arq = pasta / "Dockerfile"
    exigir(arq.is_file(), "não achei o Dockerfile na pasta da solução")
    texto = arq.read_text(encoding="utf-8", errors="replace")
    ins = _instrucoes(texto)
    exigir(any(n == "FROM" for n, _ in ins), "o Dockerfile não tem FROM")
    return texto, ins


def _ultimo_estagio(ins: list[tuple[str, str]]) -> list[tuple[str, str]]:
    ultimo = max(i for i, (n, _) in enumerate(ins) if n == "FROM")
    return ins[ultimo:]


def _fontes_copy(ins: list[tuple[str, str]]) -> list[str]:
    fontes: list[str] = []
    for n, r in ins:
        if n in ("COPY", "ADD") and not r.startswith("["):
            partes = [p for p in r.split() if not p.startswith("--")]
        elif n in ("COPY", "ADD"):
            try:
                partes = [str(p) for p in json.loads(r) if not str(p).startswith("--")]
            except ValueError:
                continue
        else:
            continue
        fontes += [p.rstrip("/") or "." for p in partes[:-1]]
    return fontes


def t_dockerfile_base_e_comando(c: Ctx, _e: dict) -> None:
    _texto, ins = _ler_dockerfile(c.pasta)
    est = _ultimo_estagio(ins)
    imagem = next(p for p in est[0][1].split() if not p.startswith("--"))
    if "@sha256:" not in imagem:
        tag = imagem.rsplit("/", 1)[-1].partition(":")[2]
        exigir(tag and tag != "latest", f"a imagem base `{imagem}` precisa de uma versão fixa (sem tag vira `latest`, que muda sob os seus pés)")
    exec_ = [(n, r) for n, r in est if n in ("CMD", "ENTRYPOINT")]
    exigir(exec_, "o Dockerfile precisa de CMD ou ENTRYPOINT")
    n, r = exec_[-1]
    try:
        argv = json.loads(r)
        exigir(isinstance(argv, list), "")
    except (ValueError, Falha):
        raise Falha(f"{n} em forma de texto (shell) roda dentro de `sh -c` e o sinal de encerramento não chega ao Python; use a forma de lista: {n} [\"python\", \"solucao.py\"]") from None
    exigir(not (argv and argv[0] in ("sh", "bash", "/bin/sh", "/bin/bash")), f"{n} com `sh -c` engole o sinal de encerramento; execute o python diretamente")
    exigir("solucao.py" in " ".join(map(str, argv)), f"o {n} deveria executar solucao.py; veio {argv}")
    fontes = _fontes_copy(ins)
    for arquivo, aceitos in (("solucao.py", {"solucao.py", ".", "*.py"}), ("apoio.py", {"apoio.py", ".", "*.py"}), ("dados", {"dados", "."})):
        exigir(any(f.removeprefix("./") in aceitos or f == "." for f in fontes), f"o Dockerfile não copia `{arquivo}` para a imagem")


def t_dockerfile_usuario(c: Ctx, _e: dict) -> None:
    _texto, ins = _ler_dockerfile(c.pasta)
    usuarios = [r.split()[0] for n, r in _ultimo_estagio(ins) if n == "USER" and r.strip()]
    exigir(usuarios, "o Dockerfile não define USER: o processo rodaria como root dentro do container")
    exigir(usuarios[-1].split(":")[0] not in ("root", "0"), f"o USER final é `{usuarios[-1]}`: use um usuário sem privilégio")


SEGREDO = re.compile(r"(^|_)(SECRET|PASSWORD|PASSWD|TOKEN|API_?KEY|CREDENTIALS?|PRIVATE_?KEY)($|_)", re.I)


def t_sem_segredo(c: Ctx, _e: dict) -> None:
    _texto, ins = _ler_dockerfile(c.pasta)
    for n, r in ins:
        if n in ("ENV", "ARG"):
            pares = re.findall(r"([A-Za-z_][A-Za-z0-9_]*)=(\S+)", r) or ([tuple(r.split(None, 1))] if n == "ENV" and len(r.split(None, 1)) == 2 else [])
            for nome, valor in pares:
                exigir(not (SEGREDO.search(nome) and valor.strip("\"'")), f"`{n} {nome}` com valor no Dockerfile grava um segredo na imagem; passe por variável de ambiente em tempo de execução")
    fontes = _fontes_copy(ins)
    exigir(not any(Path(f).name.startswith(".env") for f in fontes), "o Dockerfile copia um arquivo .env para a imagem")
    if "." in fontes:
        ignore = c.pasta / ".dockerignore"
        exigir(ignore.is_file() and any(l.strip().startswith(".env") for l in ignore.read_text(encoding="utf-8").splitlines()),
               "`COPY .` leva tudo da pasta para a imagem, inclusive um .env: copie só o necessário ou liste `.env` no .dockerignore")
    arq = _arquivo_compose(c.pasta)
    for n, linha in enumerate(arq.read_text(encoding="utf-8").splitlines(), 1):
        m = re.match(r"""^\s*-?\s*["']?([A-Za-z0-9_]+)["']?\s*[:=]\s*(.+?)\s*$""", linha.split(" #")[0])
        if m and SEGREDO.search(m.group(1)):
            valor = m.group(2).strip("\"'")
            exigir(not valor or valor.startswith("${"), f"{arq.name}, linha {n}: `{m.group(1)}` com valor literal no arquivo; use `${{{m.group(1)}}}` e defina no ambiente (ou num .env fora do repositório)")


def t_healthcheck(c: Ctx, _e: dict) -> None:
    api = _servico(c, "api")
    hc = api.get("healthcheck")
    exigir(isinstance(hc, dict) and hc.get("test") and hc["test"] != ["NONE"] and not hc.get("disable"), "o serviço da API não tem healthcheck")
    teste = hc["test"] if isinstance(hc["test"], str) else " ".join(map(str, hc["test"]))
    exigir(re.search(r"/(vivo|pronto)\b", teste), f"o healthcheck deveria consultar /vivo ou /pronto; veio: {teste[:100]}")
    for k in ("interval", "timeout", "retries"):
        exigir(hc.get(k) not in (None, "", 0), f"o healthcheck precisa de `{k}` explícito (sem ele valem os padrões do Docker, que quase nunca são os certos)")
    usa = re.search(r"\b(curl|wget)\b", teste)
    if usa:
        texto, _ = _ler_dockerfile(c.pasta)
        exigir(re.search(rf"(apt-get|apk|yum|dnf|microdnf)\b[^\n]*\b{usa.group(1)}\b", texto.replace("\\\n", " ")),
               f"o healthcheck usa `{usa.group(1)}`, que a imagem python slim não traz; instale no Dockerfile ou use o próprio python")


def t_dependencia_por_saude(c: Ctx, _e: dict) -> None:
    servicos = _servicos(c)
    exigir("ollama" in servicos, "o compose deveria ter um serviço `ollama` opcional (por profile) além da API")
    oll = servicos["ollama"]
    exigir(oll.get("profiles"), "o serviço `ollama` deveria ficar atrás de um profile: quem já roda o Ollama no host não precisa dele")
    hc = oll.get("healthcheck")
    exigir(isinstance(hc, dict) and hc.get("test") and hc["test"] != ["NONE"], "o serviço `ollama` precisa de healthcheck para a API esperar por ele")
    dep = _servico(c, "api").get("depends_on") or {}
    exigir(isinstance(dep, dict) and dep.get("ollama", {}).get("condition") == "service_healthy",
           "a API deveria declarar `depends_on: ollama: condition: service_healthy` (com `required: false`, para não obrigar o profile)")


def t_limites(c: Ctx, _e: dict) -> None:
    api = _servico(c, "api")
    limites = ((api.get("deploy") or {}).get("resources") or {}).get("limits") or {}
    mem = _bytes(api.get("mem_limit") if api.get("mem_limit") is not None else limites.get("memory"))
    cpus = _numero(api.get("cpus") if api.get("cpus") is not None else limites.get("cpus"))
    exigir(mem and mem > 0, "a API não tem limite de memória (`mem_limit` ou `deploy.resources.limits.memory`)")
    exigir(cpus and cpus > 0, "a API não tem limite de CPU (`cpus` ou `deploy.resources.limits.cpus`)")
    exigir(mem <= 2 * 1024**3, f"o limite de memória da API ({mem // 1024**2} MiB) está maior que o razoável para um proxy de modelo")


def t_configuracao_por_ambiente(c: Ctx, _e: dict) -> None:
    env = _servico(c, "api").get("environment") or {}
    exigir(isinstance(env, dict), "environment ilegível")
    obrig = ("OLLAMA_URL", "OLLAMA_MODEL")
    opcionais = ("TIMEOUT_MODELO_S", "MAX_TENTATIVAS", "MAX_CONCORRENCIA", "MAX_PERGUNTA_CHARS", "PRECO_ENTRADA_USD_MILHAO", "PRECO_SAIDA_USD_MILHAO", "TRACE_ARQUIVO")
    exigir(all(k in env for k in obrig), f"o environment da API deveria definir {', '.join(obrig)}")
    exigir(sum(k in env for k in opcionais) >= 4, f"o environment da API deveria expor pelo menos 4 destes ajustes: {', '.join(opcionais)}")
    exigir(str(env.get("HOST", "")) in ("0.0.0.0", "::"), "dentro do container a API precisa escutar em 0.0.0.0 (HOST=0.0.0.0); em 127.0.0.1 a porta publicada não alcança o processo")
    exigir(str(env.get("OLLAMA_URL", "")).strip(), "OLLAMA_URL não pode ficar vazia")


def t_porta_no_loopback(c: Ctx, _e: dict) -> None:
    portas = _servico(c, "api").get("ports") or []
    exigir(portas, "a API não publica nenhuma porta")
    for p in portas:
        exigir(isinstance(p, dict) and p.get("host_ip") in ("127.0.0.1", "::1", "localhost"),
               "publique a porta só no loopback (`127.0.0.1:8000:8000`): sem o endereço, o serviço fica exposto em todas as interfaces da máquina")


# ---- compose: Docker quando existe, leitura simplificada quando não
def _arquivo_compose(pasta: Path) -> Path:
    for nome in ("compose.yaml", "compose.yml", "docker-compose.yaml", "docker-compose.yml"):
        if (pasta / nome).is_file():
            return pasta / nome
    raise Falha("não achei o compose.yaml na pasta da solução")


def _servicos(c: Ctx) -> dict[str, dict[str, Any]]:
    if c._compose is None:
        try:
            c._compose = _carregar_compose(c.pasta)
        except Falha as e:
            c._compose = e
    if isinstance(c._compose, Falha):
        raise Falha(str(c._compose))
    return c._compose


def _servico(c: Ctx, nome: str) -> dict[str, Any]:
    servicos = _servicos(c)
    if nome in servicos:
        return servicos[nome]
    com_build = [s for s in servicos.values() if "build" in s]
    exigir(com_build, f"o compose não tem um serviço `{nome}` (nem outro com `build`)")
    return com_build[0]


def docker_disponivel() -> bool:
    if os.environ.get("PWLAB_SEM_DOCKER"):
        return False
    exe = shutil.which("docker")
    if not exe:
        return False
    try:
        return subprocess.run([exe, "compose", "version"], capture_output=True, timeout=20).returncode == 0
    except (OSError, subprocess.TimeoutExpired):
        return False


def _carregar_compose(pasta: Path) -> dict[str, dict[str, Any]]:
    arq = _arquivo_compose(pasta)
    if docker_disponivel():
        try:
            r = subprocess.run(
                [shutil.which("docker") or "docker", "compose", "-f", str(arq), "--project-directory", str(pasta), "--profile", "*", "config", "--format", "json"],
                capture_output=True, text=True, encoding="utf-8", timeout=60, cwd=pasta, env={**os.environ, "COMPOSE_PROJECT_NAME": "pwlab-avaliador"},
            )
        except (OSError, subprocess.TimeoutExpired):
            r = None
        if r is not None and r.returncode == 0:
            try:
                return json.loads(r.stdout)["services"]
            except (ValueError, KeyError):
                pass
        elif r is not None and not re.search(r"daemon|connect|context|npipe|socket|unknown flag|profile", r.stderr, re.I):
            raise Falha(f"`docker compose config` recusou o arquivo: {r.stderr.strip()[:240]}")
    try:
        return _normalizar(_yaml(arq.read_text(encoding="utf-8")))
    except (ValueError, KeyError, IndexError, AttributeError) as e:
        raise Falha(f"não consegui ler o {arq.name} (leitura simplificada sem Docker): {e}") from None


def _numero(v: Any) -> float | None:
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


def _bytes(v: Any) -> int | None:
    if v is None:
        return None
    if isinstance(v, (int, float)):
        return int(v)
    m = re.fullmatch(r"(\d+(?:\.\d+)?)\s*([kmgtKMGT]?)[bB]?", str(v).strip())
    if not m:
        return None
    return int(float(m.group(1)) * {"": 1, "k": 1024, "m": 1024**2, "g": 1024**3, "t": 1024**4}[m.group(2).lower()])


def _interpolar(v: Any) -> Any:
    """`${VAR:-padrao}` vira `padrao`; `${VAR}` sem padrão vira texto vazio (o ambiente do avaliador não define nada)."""
    if not isinstance(v, str):
        return v
    v = re.sub(r"\$\{[A-Za-z_]\w*:?-([^}]*)\}", lambda m: m.group(1), v)
    v = re.sub(r"\$\{[^}]*\}", "", v)
    return v.replace("$$", "$")


def _escalar(t: str) -> Any:
    t = t.strip()
    if t[:1] in "\"'" and t[-1:] == t[:1] and len(t) >= 2:
        return _interpolar(t[1:-1])
    if t.startswith("[") and t.endswith("]"):
        return [_escalar(p) for p in _dividir(t[1:-1]) if p.strip()]
    if t.startswith("{") and t.endswith("}"):
        saida = {}
        for p in _dividir(t[1:-1]):
            if p.strip():
                k, _, val = p.partition(":")
                saida[k.strip().strip("\"'")] = _escalar(val)
        return saida
    if t in ("", "~", "null"):
        return None
    if t in ("true", "false"):
        return t == "true"
    if re.fullmatch(r"-?\d+", t):
        return int(t)
    if re.fullmatch(r"-?\d+\.\d+", t):
        return float(t)
    return _interpolar(t)


def _dividir(t: str) -> list[str]:
    partes, nivel, atual, aspa = [], 0, "", ""
    for ch in t:
        if aspa:
            aspa = "" if ch == aspa else aspa
        elif ch in "\"'":
            aspa = ch
        elif ch in "[{":
            nivel += 1
        elif ch in "]}":
            nivel -= 1
        elif ch == "," and nivel == 0:
            partes.append(atual)
            atual = ""
            continue
        atual += ch
    return partes + [atual]


def _sem_comentario(l: str) -> str:
    aspa = ""
    for i, ch in enumerate(l):
        if aspa:
            aspa = "" if ch == aspa else aspa
        elif ch in "\"'":
            aspa = ch
        elif ch == "#" and (i == 0 or l[i - 1] in " \t"):
            return l[:i]
    return l


def _yaml(texto: str) -> Any:
    """Leitor de YAML só para o subconjunto dos arquivos compose: mapas, listas, escalares, listas e mapas em linha."""
    linhas = [(len(l) - len(l.lstrip(" ")), _sem_comentario(l).strip()) for l in texto.splitlines() if _sem_comentario(l).strip() and not _sem_comentario(l).strip().startswith("---")]
    pos = 0

    def bloco(indent: int) -> Any:
        nonlocal pos
        if pos >= len(linhas) or linhas[pos][0] < indent:
            return None
        base = linhas[pos][0]
        if linhas[pos][1].startswith("- ") or linhas[pos][1] == "-":
            lista = []
            while pos < len(linhas) and linhas[pos][0] == base and (linhas[pos][1].startswith("- ") or linhas[pos][1] == "-"):
                item = linhas[pos][1][1:].strip()
                if not item:
                    pos += 1
                    lista.append(bloco(base + 1))
                elif re.match(r"""^[^\s:"'\[{][^:]*:(\s|$)""", item):  # item que abre um mapa
                    linhas[pos] = (base + 2, item)
                    lista.append(bloco(base + 2))
                else:
                    pos += 1
                    lista.append(_escalar(item))
            return lista
        mapa: dict[str, Any] = {}
        while pos < len(linhas) and linhas[pos][0] == base:
            m = re.match(r"""^(?:"([^"]+)"|'([^']+)'|([^\s:"'][^:]*?))\s*:(?:\s+(.*))?$""", linhas[pos][1])
            if not m:
                raise ValueError(f"linha não entendida: {linhas[pos][1][:60]!r}")
            chave, resto = m.group(1) or m.group(2) or m.group(3), (m.group(4) or "").strip()
            pos += 1
            if resto in ("|", ">", "|-", ">-"):
                partes = []
                while pos < len(linhas) and linhas[pos][0] > base:
                    partes.append(linhas[pos][1])
                    pos += 1
                mapa[chave] = " ".join(partes)
            elif resto:
                mapa[chave] = _escalar(resto)
            elif pos < len(linhas) and (linhas[pos][0] > base or (linhas[pos][0] == base and linhas[pos][1].startswith("- "))):
                mapa[chave] = bloco(linhas[pos][0])
            else:
                mapa[chave] = None
        return mapa

    resultado = bloco(0)
    if pos < len(linhas):
        raise ValueError(f"não consegui ler a partir de {linhas[pos][1][:60]!r}")
    return resultado


def _normalizar(doc: dict[str, Any]) -> dict[str, dict[str, Any]]:
    """Deixa o resultado da leitura simplificada no mesmo formato do `docker compose config --format json`."""
    servicos = doc["services"]
    for s in servicos.values():
        env = s.get("environment")
        if isinstance(env, list):
            s["environment"] = {i.partition("=")[0]: i.partition("=")[2] for i in map(str, env)}
        elif isinstance(env, dict):
            s["environment"] = {k: ("" if v is None else str(v)) for k, v in env.items()}
        dep = s.get("depends_on")
        if isinstance(dep, list):
            s["depends_on"] = {d: {"condition": "service_started"} for d in dep}
        portas = []
        for p in s.get("ports") or []:
            if isinstance(p, dict):
                portas.append(p)
                continue
            partes = str(p).split(":")
            portas.append({"host_ip": partes[0] if len(partes) == 3 else None, "published": partes[-2] if len(partes) >= 2 else None, "target": partes[-1].split("/")[0]})
        if "ports" in s:
            s["ports"] = portas
        hc = s.get("healthcheck")
        if isinstance(hc, dict) and isinstance(hc.get("test"), str):
            hc["test"] = ["CMD-SHELL", hc["test"]]
    return servicos


# ================================================================ qualidade (modelo real)
def _norm(texto: str) -> str:
    sem = "".join(ch for ch in unicodedata.normalize("NFKD", texto.lower()) if not unicodedata.combining(ch))
    sem = re.sub(r"(?<=\d)\.(?=\d{3}\b)", "", sem)
    return re.sub(r"\s+", " ", sem).strip()


def _contem(fato: str, texto: str) -> bool:
    return re.search(rf"(?<!\d){re.escape(fato)}(?!\d)", texto) is not None


def t_qualidade(c: Ctx, entrada: dict, referencia: Any = None) -> tuple[float, str]:
    modelo = c.modelo
    with c.api(modelo.base_url, modelo=modelo.model, TIMEOUT_MODELO_S="180", MAX_PERGUNTA_CHARS="500") as a:
        if entrada.get("stream"):
            f = a.stream(entrada["pergunta"], timeout=180)
            try:
                exigir(f.status == 200, f"stream devolveu HTTP {f.status}")
                linhas = f.todas(180)
            finally:
                f.fechar()
            exigir(linhas and "fim" in linhas[-1], f"o stream terminou sem linha `fim` (última: {linhas[-1] if linhas else None})")
            texto, trechos = "".join(l.get("delta", "") for l in linhas), linhas[-1].get("trechos", [])
        else:
            r = a.perguntar(entrada["pergunta"], timeout=180)
            exigir(r.status == 200, f"HTTP {r.status}: {r.resumo!r}")
            j = r.json()
            texto, trechos = str(j.get("resposta", "")), j.get("trechos", [])
    ref = referencia
    t = _norm(texto)
    achados = sum(any(_contem(v, t) for v in grupo) for grupo in ref["fatos"]) / len(ref["fatos"])
    recuperou = float(all(g in trechos for g in ref["chunk_ids"]))
    erros = []
    if achados < 1:
        erros.append(f"resposta sem {round((1 - achados) * len(ref['fatos']))} fato(s) (veio {texto[:100]!r})")
    if not recuperou:
        erros.append(f"os trechos {ref['chunk_ids']} não vieram em `trechos`")
    return (achados + recuperou) / 2, "; ".join(erros)


TESTES: dict[str, Callable[..., Any]] = {
    "perguntar_ok": t_perguntar_ok, "json_invalido": t_json_invalido, "campos_invalidos": t_campos_invalidos,
    "limite_de_tamanho": t_limite_de_tamanho, "corpo_declarado_enorme": t_corpo_declarado_enorme, "rotas_e_metodos": t_rotas_e_metodos,
    "stream": t_stream, "metricas": t_metricas,
    "vivo": t_vivo, "pronto_ok": t_pronto_ok, "pronto_sem_modelo": t_pronto_sem_modelo, "pronto_nao_trava": t_pronto_nao_trava,
    "fora_do_ar_vivo_e_pronto": t_fora_do_ar_vivo_e_pronto, "fora_do_ar_perguntar": t_fora_do_ar_perguntar, "recuperacao": t_recuperacao,
    "timeout": t_timeout, "retry_transitorio": t_retry_transitorio, "retry_limitado": t_retry_limitado,
    "sem_retry_no_inseguro": t_sem_retry_no_inseguro, "stream_cai_no_meio": t_stream_cai_no_meio, "erro_sem_vazamento": t_erro_sem_vazamento,
    "recusa_rapida": t_recusa_rapida, "vivo_e_metricas_ocupado": t_vivo_e_metricas_ocupado, "limite_configuravel": t_limite_configuravel,
    "vagas_nao_vazam": t_vagas_nao_vazam, "encerramento_limpo": t_encerramento_limpo,
    "id_propagado": t_id_propagado, "id_gerado": t_id_gerado, "id_hostil": t_id_hostil, "campos_do_trace": t_campos_do_trace,
    "trace_de_falha": t_trace_de_falha, "sem_dado_pessoal": t_sem_dado_pessoal, "custo": t_custo,
    "dockerfile_base_e_comando": t_dockerfile_base_e_comando, "dockerfile_usuario": t_dockerfile_usuario, "sem_segredo": t_sem_segredo,
    "healthcheck": t_healthcheck, "dependencia_por_saude": t_dependencia_por_saude, "limites": t_limites,
    "configuracao_por_ambiente": t_configuracao_por_ambiente, "porta_no_loopback": t_porta_no_loopback,
    "qualidade": t_qualidade,
}


def avaliar(pasta: Path, modelo: Any) -> Relatorio:
    pasta = Path(pasta).resolve()
    exigir_arquivo = pasta / "solucao.py"
    if not exigir_arquivo.is_file():
        raise FileNotFoundError(f"não achei {exigir_arquivo}")
    casos = carregar_casos(AQUI / "casos.jsonl")
    ctx = Ctx(pasta, modelo)
    if not docker_disponivel():
        print("AVISO: Docker não encontrado (ou desligado): o empacotamento foi avaliado pela leitura simplificada do compose.yaml, "
              "menos rigorosa que `docker compose config`. Você não é reprovado por isso.", file=sys.stderr, flush=True)

    def executar(entrada: dict[str, Any]) -> Any:
        return entrada

    def pontuar(caso: Caso, entrada: dict[str, Any]) -> tuple[float, str]:
        teste = TESTES[entrada["teste"]]
        try:
            saida = teste(ctx, entrada, caso.referencia) if entrada["teste"] == "qualidade" else teste(ctx, entrada)
        except Falha as e:
            return 0.0, str(e)
        except Pulado as e:
            return 1.0, f"pulado: {e}"
        return saida if isinstance(saida, tuple) else (1.0, "")

    try:
        return rodar(casos, executar, pontuar, modelo=modelo, lab=LAB)
    finally:
        ctx.encerrar_tudo()


# ---------------------------------------------------------------- servidor de mentira (self-test)
def roteiro_falso(casos: list[Caso]) -> Callable[[dict[str, Any]], str]:
    """Só a fatia `qualidade` usa o modelo: devolve os fatos de referência da pergunta que aparece no prompt."""
    respostas = {c.entrada["pergunta"]: "; ".join(g[0] for g in c.referencia["fatos"]) + "." for c in casos if c.entrada.get("pergunta")}

    def responder(pedido: dict[str, Any]) -> str:
        texto = " ".join(str(m.get("content", "")) for m in pedido.get("messages", []) if m.get("role") == "user")
        for pergunta, resposta in respostas.items():
            if pergunta in texto:
                return resposta
        return "Não encontrei essa informação."

    return responder
