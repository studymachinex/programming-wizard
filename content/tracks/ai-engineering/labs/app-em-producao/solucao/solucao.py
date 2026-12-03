"""API de perguntas e respostas sobre as políticas internas, pronta para operar (solução de referência).

    python solucao.py            # configuração só por variáveis de ambiente (veja `Config`)

Só biblioteca padrão, para a imagem Docker levar apenas arquivos seus. O conceito é a operação (prazo, repetição
segura, limite de concorrência, trace sem dado pessoal, encerramento limpo), e não o framework: com FastAPI as
rotas ficariam mais curtas, e cada decisão abaixo continuaria sendo sua.
"""

from __future__ import annotations

import hashlib
import hmac
import http.client
import json
import os
import random
import re
import secrets
import signal
import sys
import threading
import time
import uuid
from collections import Counter, deque
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Iterator
from urllib.parse import urlsplit

from apoio import PROMPT_VERSAO, montar_mensagens, recuperar

ID_VALIDO = re.compile(r"^[A-Za-z0-9._-]{1,64}$")
NUM_CTX = 8192  # o mesmo do avaliador: um num_ctx diferente faz o Ollama recarregar o modelo


# ---------------------------------------------------------------- configuração
def _ler(nome: str, padrao: Any, tipo: type = str) -> Any:
    bruto = os.environ.get(nome, "").strip()
    if not bruto:
        return padrao
    try:
        return tipo(bruto)
    except ValueError:
        raise SystemExit(f"configuração inválida: {nome}={bruto!r} (esperava {tipo.__name__})") from None


@dataclass(frozen=True)
class Config:
    host: str
    porta: int
    ollama_url: str
    modelo: str
    timeout_s: float  # prazo TOTAL da chamada ao modelo, tentativas incluídas
    max_tentativas: int  # tentativas no total (1 = nunca repete)
    espera_retry_s: float
    max_concorrencia: int
    max_pergunta: int
    max_corpo: int
    trace_arquivo: str
    preco_entrada: float  # US$ por milhão de tokens
    preco_saida: float
    sal: str
    prazo_encerramento_s: float

    @classmethod
    def do_ambiente(cls) -> "Config":
        cfg = cls(
            host=_ler("HOST", "127.0.0.1"),
            porta=_ler("PORT", 8000, int),
            ollama_url=_ler("OLLAMA_URL", "http://localhost:11434").rstrip("/"),
            modelo=_ler("OLLAMA_MODEL", "qwen3.5:4b-q4_K_M"),
            timeout_s=_ler("TIMEOUT_MODELO_S", 60.0, float),
            max_tentativas=_ler("MAX_TENTATIVAS", 2, int),
            espera_retry_s=_ler("ESPERA_RETRY_S", 0.2, float),
            max_concorrencia=_ler("MAX_CONCORRENCIA", 1, int),
            max_pergunta=_ler("MAX_PERGUNTA_CHARS", 500, int),
            max_corpo=_ler("MAX_CORPO_BYTES", 16384, int),
            trace_arquivo=_ler("TRACE_ARQUIVO", "traces/trace.jsonl"),
            preco_entrada=_ler("PRECO_ENTRADA_USD_MILHAO", 0.0, float),
            preco_saida=_ler("PRECO_SAIDA_USD_MILHAO", 0.0, float),
            # Sem sal configurado, cada processo sorteia o seu: os hashes deixam de correlacionar entre reinícios.
            sal=_ler("TRACE_SAL", "") or secrets.token_hex(16),
            prazo_encerramento_s=_ler("PRAZO_ENCERRAMENTO_S", 20.0, float),
        )
        if cfg.max_tentativas < 1 or cfg.max_concorrencia < 1 or cfg.timeout_s <= 0:
            raise SystemExit("configuração inválida: MAX_TENTATIVAS e MAX_CONCORRENCIA >= 1 e TIMEOUT_MODELO_S > 0")
        return cfg


# ---------------------------------------------------------------- o modelo (Ollama)
class ErroModelo(Exception):
    """Falha ao falar com o modelo. `repetir` diz se vale tentar de novo; a mensagem é para o cliente, sem detalhe interno."""

    def __init__(self, codigo: str, status: int, mensagem: str, repetir: bool = False) -> None:
        super().__init__(mensagem)
        self.codigo, self.status, self.mensagem, self.repetir = codigo, status, mensagem, repetir


class Ollama:
    def __init__(self, cfg: Config, metricas: "Metricas") -> None:
        partes = urlsplit(cfg.ollama_url)
        self.host, self.porta = partes.hostname or "localhost", partes.port or 80
        self.cfg, self.metricas = cfg, metricas

    def _conexao(self, timeout: float) -> http.client.HTTPConnection:
        return http.client.HTTPConnection(self.host, self.porta, timeout=timeout)

    def pronto(self) -> tuple[bool, str]:
        """Pronto = o Ollama responde e o modelo configurado está baixado. Prazo curto: a sonda nunca pode travar."""
        conn = self._conexao(2.0)
        try:
            conn.request("GET", "/api/tags")
            resp = conn.getresponse()
            corpo = resp.read()
            if resp.status != 200:
                return False, f"o servidor de modelos respondeu HTTP {resp.status}"
            nomes = {m.get("name") or m.get("model") for m in json.loads(corpo).get("models", [])}
        except (OSError, http.client.HTTPException, ValueError):
            return False, "o servidor de modelos não responde"
        finally:
            conn.close()
        if self.cfg.modelo not in nomes and f"{self.cfg.modelo}:latest" not in nomes:
            return False, "o modelo configurado não está baixado no servidor de modelos"
        return True, ""

    def _tentar(self, mensagens: list[dict], prazo: float) -> Iterator[tuple[str, Any]]:
        """Uma tentativa, em stream: `("delta", texto)` e, no fim, `("fim", {"tokens_entrada", "tokens_saida"})`."""
        restante = prazo - time.monotonic()
        if restante <= 0:
            raise ErroModelo("modelo_timeout", 504, "O modelo demorou mais que o prazo.")
        conn = self._conexao(restante)
        try:
            corpo = {
                "model": self.cfg.modelo, "messages": mensagens, "stream": True, "think": False,
                "options": {"temperature": 0.0, "seed": 0, "num_ctx": NUM_CTX, "num_predict": 400},
            }
            try:
                conn.request("POST", "/api/chat", json.dumps(corpo), {"Content-Type": "application/json"})
                resp = conn.getresponse()
            except TimeoutError:
                raise ErroModelo("modelo_timeout", 504, "O modelo demorou mais que o prazo.") from None
            except (OSError, http.client.HTTPException):
                raise ErroModelo("modelo_indisponivel", 503, "O modelo está indisponível no momento.", repetir=True) from None
            if resp.status >= 500:  # falha do lado do servidor: pode ser passageira
                raise ErroModelo("modelo_erro", 502, "O modelo falhou ao responder.", repetir=True)
            if resp.status != 200:  # 4xx: pedido ou modelo errado; repetir o mesmo pedido dá o mesmo erro
                raise ErroModelo("modelo_recusou", 502, "O servidor de modelos recusou o pedido.")
            while True:
                restante = prazo - time.monotonic()
                if restante <= 0:
                    raise ErroModelo("modelo_timeout", 504, "O modelo demorou mais que o prazo.")
                if conn.sock is not None:
                    conn.sock.settimeout(restante)  # prazo total, não prazo por leitura
                try:
                    linha = resp.readline()
                except TimeoutError:
                    raise ErroModelo("modelo_timeout", 504, "O modelo demorou mais que o prazo.") from None
                except (OSError, http.client.HTTPException):
                    raise ErroModelo("modelo_interrompido", 502, "A conexão com o modelo caiu no meio da resposta.", repetir=True) from None
                if not linha:  # a conexão fechou sem o "done": resposta incompleta
                    raise ErroModelo("modelo_interrompido", 502, "A conexão com o modelo caiu no meio da resposta.", repetir=True)
                try:
                    obj = json.loads(linha)
                except ValueError:
                    raise ErroModelo("modelo_interrompido", 502, "Resposta inválida do modelo.", repetir=True) from None
                if obj.get("error"):
                    raise ErroModelo("modelo_erro", 502, "O modelo falhou ao responder.", repetir=True)
                texto = (obj.get("message") or {}).get("content", "")
                if texto:
                    yield "delta", texto
                if obj.get("done"):
                    yield "fim", {"tokens_entrada": int(obj.get("prompt_eval_count") or 0), "tokens_saida": int(obj.get("eval_count") or 0)}
                    return
        finally:
            conn.close()

    def gerar(self, mensagens: list[dict], ctx: "Contexto") -> Iterator[tuple[str, Any]]:
        """Com repetição limitada. Só se repete o que é seguro: gerar texto não muda nada no mundo, mas depois que o
        primeiro pedaço saiu para o cliente já não dá para voltar atrás, e timeout ou erro 4xx não melhoram sozinhos."""
        prazo = time.monotonic() + self.cfg.timeout_s
        for tentativa in range(1, self.cfg.max_tentativas + 1):
            ctx.tentativas = tentativa
            emitiu = False
            try:
                for evento in self._tentar(mensagens, prazo):
                    emitiu = emitiu or evento[0] == "delta"
                    yield evento
                return
            except ErroModelo as e:
                if emitiu or not e.repetir or tentativa >= self.cfg.max_tentativas:
                    raise
                espera = self.cfg.espera_retry_s * 2 ** (tentativa - 1) * random.uniform(1.0, 1.25)  # backoff com jitter
                if time.monotonic() + espera >= prazo:
                    raise
                self.metricas.tentativa_extra()
                time.sleep(espera)


# ---------------------------------------------------------------- métricas e trace
class Metricas:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self.requisicoes = 0
        self.por_status: Counter[str] = Counter()
        self.recusadas = 0
        self.erros_modelo = 0
        self.tentativas_extras = 0
        self.tokens_entrada = 0
        self.tokens_saida = 0
        self.custo = 0.0
        self.em_andamento = 0
        self.latencias: deque[float] = deque(maxlen=1000)

    def tentativa_extra(self) -> None:
        with self._lock:
            self.tentativas_extras += 1

    def mexer_andamento(self, delta: int) -> None:
        with self._lock:
            self.em_andamento += delta

    def registrar(self, ctx: "Contexto") -> None:
        with self._lock:
            self.requisicoes += 1
            self.por_status[str(ctx.status)] += 1
            self.recusadas += ctx.erro == "ocupado"
            self.erros_modelo += bool(ctx.erro and ctx.erro.startswith("modelo_"))
            self.tokens_entrada += ctx.tokens_entrada
            self.tokens_saida += ctx.tokens_saida
            self.custo += ctx.custo
            self.latencias.append(ctx.latencia_ms)

    def foto(self) -> dict[str, Any]:
        with self._lock:
            lat = sorted(self.latencias)

            def pct(p: float) -> float:
                return round(lat[min(len(lat) - 1, int(p * len(lat)))], 2) if lat else 0.0

            return {
                "requisicoes_total": self.requisicoes, "por_status": dict(self.por_status), "em_andamento": self.em_andamento,
                "recusadas_total": self.recusadas, "erros_modelo_total": self.erros_modelo,
                "tentativas_extras_total": self.tentativas_extras, "latencia_ms": {"p50": pct(0.50), "p95": pct(0.95)},
                "tokens_entrada_total": self.tokens_entrada, "tokens_saida_total": self.tokens_saida,
                "custo_usd_total": round(self.custo, 8),
            }


class Trace:
    """Uma linha JSON por requisição a /perguntar. Texto da pergunta e da resposta NUNCA entram aqui: só tamanho e um
    hash com chave (HMAC com sal), que serve para achar repetições sem expor o conteúdo."""

    def __init__(self, caminho: str, sal: str) -> None:
        self.caminho, self._sal, self._lock = Path(caminho), sal.encode(), threading.Lock()
        self.caminho.parent.mkdir(parents=True, exist_ok=True)

    def hash(self, texto: str) -> str:
        return hmac.new(self._sal, texto.encode("utf-8"), hashlib.sha256).hexdigest()[:16]

    def gravar(self, registro: dict[str, Any]) -> None:
        linha = json.dumps(registro, ensure_ascii=False, separators=(",", ":")) + "\n"
        try:
            with self._lock, self.caminho.open("a", encoding="utf-8") as f:
                f.write(linha)
        except OSError:
            print("falha ao gravar o trace", file=sys.stderr, flush=True)  # nunca derruba a requisição


@dataclass
class Contexto:
    id: str
    inicio: float = field(default_factory=time.perf_counter)
    ts: str = field(default_factory=lambda: datetime.now(timezone.utc).isoformat(timespec="milliseconds"))
    stream: bool = False
    status: int = 0
    erro: str | None = None
    tentativas: int = 0
    tokens_entrada: int = 0
    tokens_saida: int = 0
    custo: float = 0.0
    latencia_ms: float = 0.0
    etapas: list[dict[str, Any]] = field(default_factory=list)
    pergunta_chars: int | None = None
    pergunta_hash: str | None = None

    @contextmanager
    def etapa(self, nome: str) -> Iterator[None]:
        t0 = time.perf_counter()
        try:
            yield
        finally:
            self.etapas.append({"nome": nome, "ms": round((time.perf_counter() - t0) * 1000, 2)})


class App:
    def __init__(self, cfg: Config) -> None:
        self.cfg = cfg
        self.metricas = Metricas()
        self.ollama = Ollama(cfg, self.metricas)
        self.trace = Trace(cfg.trace_arquivo, cfg.sal)
        self.vagas = threading.Semaphore(cfg.max_concorrencia)
        self.encerrando = threading.Event()
        self._ativas = 0
        self._cond = threading.Condition()

    def entrou(self) -> None:
        with self._cond:
            self._ativas += 1

    def saiu(self) -> None:
        with self._cond:
            self._ativas -= 1
            self._cond.notify_all()

    def esperar_ociosa(self, prazo_s: float) -> bool:
        fim = time.monotonic() + prazo_s
        with self._cond:
            while self._ativas > 0:
                restante = fim - time.monotonic()
                if restante <= 0:
                    return False
                self._cond.wait(restante)
        return True

    def custo_de(self, tokens_entrada: int, tokens_saida: int) -> float:
        """Custo estimado em US$ com o preço configurado (por milhão de tokens)."""
        return round((tokens_entrada * self.cfg.preco_entrada + tokens_saida * self.cfg.preco_saida) / 1_000_000, 8)

    def fechar(self, ctx: Contexto, modelo: str | None) -> None:
        ctx.latencia_ms = round((time.perf_counter() - ctx.inicio) * 1000, 2)
        ctx.custo = self.custo_de(ctx.tokens_entrada, ctx.tokens_saida)
        self.metricas.registrar(ctx)
        self.trace.gravar({
            "ts": ctx.ts, "id": ctx.id, "rota": "/perguntar", "status": ctx.status, "latencia_ms": ctx.latencia_ms,
            "stream": ctx.stream, "modelo": modelo, "prompt_versao": PROMPT_VERSAO, "tokens_entrada": ctx.tokens_entrada,
            "tokens_saida": ctx.tokens_saida, "custo_usd": ctx.custo, "tentativas": ctx.tentativas, "erro": ctx.erro,
            "etapas": ctx.etapas, "pergunta_chars": ctx.pergunta_chars, "pergunta_hash": ctx.pergunta_hash,
        })


# ---------------------------------------------------------------- HTTP
ROTAS = {"/vivo": "GET", "/pronto": "GET", "/metricas": "GET", "/perguntar": "POST"}


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.0"  # uma requisição por conexão; o fim de um stream é o fechamento
    timeout = 15  # cliente que abre a conexão e não manda nada não prende uma thread para sempre

    def log_message(self, *_args: Any) -> None:  # sem log de acesso: o trace já cobre /perguntar, e log não leva dado pessoal
        pass

    @property
    def app(self) -> App:
        return self.server.app  # type: ignore[attr-defined]

    def _cabecalhos(self, status: int, rid: str, tipo: str, extra: dict[str, str] | None = None, tamanho: int | None = None) -> None:
        self.send_response(status)
        self.send_header("Content-Type", tipo)
        if tamanho is not None:
            self.send_header("Content-Length", str(tamanho))
        self.send_header("X-Request-Id", rid)
        self.send_header("Connection", "close")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()

    def _json(self, status: int, corpo: dict[str, Any], rid: str, extra: dict[str, str] | None = None) -> None:
        dados = json.dumps(corpo, ensure_ascii=False).encode("utf-8")
        self._cabecalhos(status, rid, "application/json; charset=utf-8", extra, len(dados))
        self.wfile.write(dados)

    def _erro(self, ctx: Contexto | None, rid: str, status: int, codigo: str, mensagem: str, extra: dict[str, str] | None = None) -> None:
        if ctx is not None:
            ctx.status, ctx.erro = status, codigo
        self._json(status, {"id": rid, "erro": {"codigo": codigo, "mensagem": mensagem}}, rid, extra)

    def _despachar(self) -> None:
        self.app.entrou()
        try:
            self._rotear()
        except (BrokenPipeError, ConnectionResetError, TimeoutError):
            pass  # o cliente foi embora
        finally:
            self.app.saiu()

    do_GET = do_POST = do_PUT = do_DELETE = do_PATCH = do_HEAD = do_OPTIONS = _despachar

    def _ler_corpo(self) -> None:
        """Lê o corpo (dentro do limite) ANTES de decidir a resposta, mesmo que seja uma recusa: fechar a conexão com bytes
        por ler faz o sistema mandar um RST, e o cliente pode perder o 405 ou o 503 que já foi escrito."""
        self.corpo = b""
        try:
            self.tamanho = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            self.tamanho = -1
        if 0 < self.tamanho <= self.app.cfg.max_corpo:
            self.corpo = self.rfile.read(self.tamanho)

    def _rotear(self) -> None:
        self._ler_corpo()
        caminho = self.path.split("?", 1)[0]
        enviado = self.headers.get("X-Request-Id", "")
        # O id vindo de fora só é aceito se for simples: senão vira injeção de linha no log de quem consumir o trace.
        rid = enviado if ID_VALIDO.match(enviado) else uuid.uuid4().hex
        if caminho not in ROTAS:
            return self._erro(None, rid, 404, "rota_inexistente", "Rota inexistente.")
        if self.command != ROTAS[caminho]:
            return self._erro(None, rid, 405, "metodo_nao_permitido", f"Use {ROTAS[caminho]} nesta rota.", {"Allow": ROTAS[caminho]})
        if caminho == "/vivo":
            return self._json(200, {"status": "vivo"}, rid)  # nunca consulta o modelo: vivo é só "o processo responde"
        if caminho == "/pronto":
            if self.app.encerrando.is_set():
                return self._json(503, {"pronto": False, "motivo": "encerrando"}, rid)
            ok, motivo = self.app.ollama.pronto()
            return self._json(200 if ok else 503, {"pronto": ok, **({} if ok else {"motivo": motivo})}, rid)
        if caminho == "/metricas":
            return self._json(200, self.app.metricas.foto(), rid)
        self._perguntar(rid)

    # ---- POST /perguntar
    def _perguntar(self, rid: str) -> None:
        app, cfg = self.app, self.app.cfg
        ctx = Contexto(rid)
        try:
            self._perguntar_com_contexto(app, cfg, ctx, rid)
        finally:
            app.fechar(ctx, cfg.modelo)

    def _ler_pergunta(self, cfg: Config, ctx: Contexto, rid: str) -> tuple[str, bool] | None:
        """Valida a entrada. Devolve `None` depois de já ter respondido o erro."""
        if self.tamanho < 0:
            self._erro(ctx, rid, 400, "corpo_invalido", "Content-Length inválido.")
        elif self.tamanho > cfg.max_corpo:  # decide pelo cabeçalho, sem ler (nem esperar) o corpo
            self._erro(ctx, rid, 413, "corpo_grande", f"O corpo passa de {cfg.max_corpo} bytes.")
        else:
            try:
                dados = json.loads(self.corpo)
            except ValueError:
                return self._erro(ctx, rid, 400, "json_invalido", "O corpo precisa ser um JSON válido.")
            if not isinstance(dados, dict):
                return self._erro(ctx, rid, 400, "corpo_invalido", "O corpo precisa ser um objeto JSON.")
            pergunta, stream = dados.get("pergunta"), dados.get("stream", False)
            if not isinstance(pergunta, str) or not pergunta.strip():
                return self._erro(ctx, rid, 422, "pergunta_invalida", 'O campo "pergunta" é obrigatório e deve ser um texto não vazio.')
            if not isinstance(stream, bool):
                return self._erro(ctx, rid, 422, "stream_invalido", 'O campo "stream" deve ser verdadeiro ou falso.')
            ctx.pergunta_chars, ctx.pergunta_hash = len(pergunta), self.app.trace.hash(pergunta)
            if len(pergunta) > cfg.max_pergunta:
                return self._erro(ctx, rid, 413, "pergunta_longa", f"A pergunta passa de {cfg.max_pergunta} caracteres.")
            return pergunta, stream
        return None

    def _perguntar_com_contexto(self, app: App, cfg: Config, ctx: Contexto, rid: str) -> None:
        if app.encerrando.is_set():
            return self._erro(ctx, rid, 503, "encerrando", "O serviço está encerrando; tente outra instância.", {"Retry-After": "1"})
        with ctx.etapa("validacao"):
            lida = self._ler_pergunta(cfg, ctx, rid)
        if lida is None:
            return
        pergunta, ctx.stream = lida
        # Recusa rápida: a GPU é uma só. Esperar numa fila escondida só transforma sobrecarga em timeout.
        if not app.vagas.acquire(blocking=False):
            return self._erro(ctx, rid, 429, "ocupado", "Já há perguntas demais em andamento; tente de novo em instantes.", {"Retry-After": "1"})
        app.metricas.mexer_andamento(+1)
        try:
            with ctx.etapa("recuperacao"):
                trechos = recuperar(pergunta, 3)
            mensagens = montar_mensagens(pergunta, trechos)
            ids = [t["id"] for t in trechos]
            if ctx.stream:
                self._responder_stream(app, ctx, rid, mensagens, ids)
            else:
                self._responder_completo(app, ctx, rid, mensagens, ids)
        finally:
            app.metricas.mexer_andamento(-1)
            app.vagas.release()

    def _corpo_ok(self, app: App, ctx: Contexto, rid: str, ids: list[str]) -> dict[str, Any]:
        custo = app.custo_de(ctx.tokens_entrada, ctx.tokens_saida)
        return {
            "id": rid, "trechos": ids, "modelo": app.cfg.modelo, "prompt_versao": PROMPT_VERSAO, "degradado": False,
            "uso": {"tokens_entrada": ctx.tokens_entrada, "tokens_saida": ctx.tokens_saida, "custo_usd": custo},
        }

    def _responder_completo(self, app: App, ctx: Contexto, rid: str, mensagens: list[dict], ids: list[str]) -> None:
        partes: list[str] = []
        try:
            with ctx.etapa("modelo"):
                for tipo, valor in app.ollama.gerar(mensagens, ctx):
                    if tipo == "delta":
                        partes.append(valor)
                    else:
                        ctx.tokens_entrada, ctx.tokens_saida = valor["tokens_entrada"], valor["tokens_saida"]
        except ErroModelo as e:
            return self._erro(ctx, rid, e.status, e.codigo, e.mensagem)
        ctx.status = 200
        self._json(200, {"resposta": "".join(partes).strip(), **self._corpo_ok(app, ctx, rid, ids)}, rid)

    def _responder_stream(self, app: App, ctx: Contexto, rid: str, mensagens: list[dict], ids: list[str]) -> None:
        iniciou = False

        def linha(obj: dict[str, Any]) -> None:
            self.wfile.write((json.dumps(obj, ensure_ascii=False) + "\n").encode("utf-8"))
            self.wfile.flush()

        def abrir() -> None:
            self._cabecalhos(200, rid, "application/x-ndjson; charset=utf-8")
            ctx.status = 200

        gerador = app.ollama.gerar(mensagens, ctx)
        try:
            with ctx.etapa("modelo"):
                for tipo, valor in gerador:
                    if tipo == "delta":
                        if not iniciou:
                            abrir()
                            iniciou = True
                        linha({"delta": valor})
                    else:
                        ctx.tokens_entrada, ctx.tokens_saida = valor["tokens_entrada"], valor["tokens_saida"]
            if not iniciou:
                abrir()
            linha({"fim": True, **self._corpo_ok(app, ctx, rid, ids)})
        except ErroModelo as e:
            if not iniciou:  # ainda dá para devolver um status de erro de verdade
                return self._erro(ctx, rid, e.status, e.codigo, e.mensagem)
            ctx.erro = e.codigo  # o status 200 já foi enviado: o erro vai na última linha e o trace guarda o código
            linha({"id": rid, "erro": {"codigo": e.codigo, "mensagem": e.mensagem}})
        except (BrokenPipeError, ConnectionResetError):
            ctx.erro = "cliente_desconectou"
        finally:
            gerador.close()  # fecha a conexão com o modelo: ninguém mais lê, não faz sentido continuar gerando


# ---------------------------------------------------------------- processo
def main() -> int:
    cfg = Config.do_ambiente()
    app = App(cfg)
    httpd = ThreadingHTTPServer((cfg.host, cfg.porta), Handler)
    httpd.daemon_threads = True
    httpd.app = app  # type: ignore[attr-defined]

    def drenar() -> None:
        app.esperar_ociosa(cfg.prazo_encerramento_s)
        httpd.shutdown()

    def encerrar(_signum: int, _frame: Any) -> None:
        if not app.encerrando.is_set():
            app.encerrando.set()  # /pronto passa a 503 e novas perguntas são recusadas; as em andamento terminam
            threading.Thread(target=drenar, daemon=True).start()

    for nome in ("SIGTERM", "SIGINT", "SIGBREAK"):  # SIGBREAK é o Ctrl+Break do Windows
        if hasattr(signal, nome):
            signal.signal(getattr(signal, nome), encerrar)
    print(f"escutando em http://{cfg.host}:{httpd.server_address[1]} (modelo {cfg.modelo})", file=sys.stderr, flush=True)
    httpd.serve_forever(poll_interval=0.2)
    httpd.server_close()
    limpo = app.esperar_ociosa(0)
    print("encerrado" + ("" if limpo else " com requisições abandonadas"), file=sys.stderr, flush=True)
    return 0 if limpo else 1


if __name__ == "__main__":
    sys.exit(main())
