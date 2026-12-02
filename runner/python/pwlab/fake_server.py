"""Servidor falso no formato da API do Ollama, em porta livre de loopback.

Responde `/api/version`, `/api/tags`, `/api/chat` (completo e stream NDJSON, com `tools` e `format` apenas
registrados) e `/api/embed`. As respostas vêm de um roteiro (lista) ou de um callable. Prova o encanamento, não a
qualidade de um modelo: por isso a versão informada contém "pwlab-fake" e nenhuma nota obtida aqui é gravada.

    with FakeOllama(chat=lambda req: '{"ok": true}') as srv:
        modelo = OllamaModel("fake:selftest", base_url=srv.url)
"""

from __future__ import annotations

import json
import re
import threading
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Callable

from pwai.embed import HashEmbedder
from pwai.tokens import count_tokens

VERSAO_FALSA = "0.0.0-pwlab-fake"
_CRIADO_EM = "2026-01-01T00:00:00Z"


@dataclass
class FakeError:
    """Erro a devolver no lugar de uma resposta. `no_meio_do_stream` imita o erro que chega na última linha."""

    status: int = 500
    mensagem: str = "the model failed to generate a response"
    no_meio_do_stream: bool = False
    retry_after: float | None = None


@dataclass
class Requisicao:
    caminho: str
    corpo: dict[str, Any] = field(default_factory=dict)


class FakeOllama:
    """`chat`: lista (consumida em ordem) ou callable `(corpo_do_pedido) -> str | dict | FakeError`.

    Um `dict` é a mensagem: `{"content": "...", "tool_calls": [{"name": "...", "arguments": {...}}]}`.
    `embed`: callable `(list[str]) -> list[list[float]]` (padrão: `HashEmbedder` de 32 dimensões).
    """

    def __init__(
        self,
        chat: list[Any] | Callable[[dict[str, Any]], Any] | None = None,
        embed: Callable[[list[str]], list[list[float]]] | None = None,
        modelos: tuple[str, ...] = ("fake:selftest",),
        modelos_embed: tuple[str, ...] = ("fake-embed",),
        versao: str = VERSAO_FALSA,
    ) -> None:
        self._chat = chat
        self._embed = embed
        self.modelos = modelos
        self.modelos_embed = modelos_embed
        self.versao = versao
        self.requisicoes: list[Requisicao] = []
        self._lock = threading.Lock()
        self._httpd: ThreadingHTTPServer | None = None
        self._thread: threading.Thread | None = None

    @property
    def url(self) -> str:
        assert self._httpd is not None, "servidor não iniciado"
        return f"http://127.0.0.1:{self._httpd.server_address[1]}"

    def chamadas(self, caminho: str = "/api/chat") -> list[dict[str, Any]]:
        return [r.corpo for r in self.requisicoes if r.caminho == caminho]

    # ---- ciclo de vida
    def start(self) -> "FakeOllama":
        self._httpd = ThreadingHTTPServer(("127.0.0.1", 0), self._handler())
        self._thread = threading.Thread(target=self._httpd.serve_forever, daemon=True)
        self._thread.start()
        return self

    def stop(self) -> None:
        if self._httpd:
            self._httpd.shutdown()
            self._httpd.server_close()
            self._httpd = None

    def __enter__(self) -> "FakeOllama":
        return self.start()

    def __exit__(self, *_exc: object) -> None:
        self.stop()

    # ---- respostas
    def _proxima(self, corpo: dict[str, Any]) -> Any:
        with self._lock:
            if callable(self._chat):
                fonte = self._chat
            elif self._chat:
                passo = self._chat.pop(0)
                fonte = (lambda _c, p=passo: p)
            else:
                return FakeError(500, "o roteiro do servidor falso acabou")
        return fonte(corpo)

    def _tem_modelo(self, nome: str, lista: tuple[str, ...]) -> bool:
        return any(nome == m or nome == f"{m}:latest" or f"{nome}:latest" == m for m in lista)

    @staticmethod
    def _duracoes(prompt: str, saida: str) -> dict[str, Any]:
        p, e = max(1, count_tokens(prompt)), max(1, count_tokens(saida))
        load, peval, ev = 5_000_000, p * 1_000_000, e * 2_000_000
        return {
            "total_duration": load + peval + ev,
            "load_duration": load,
            "prompt_eval_count": p,
            "prompt_eval_duration": peval,
            "eval_count": e,
            "eval_duration": ev,
        }

    def _handler(self) -> type[BaseHTTPRequestHandler]:
        srv = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_a: Any) -> None:  # silencioso
                pass

            def _enviar(self, status: int, obj: dict[str, Any], extra: dict[str, str] | None = None) -> None:
                dados = json.dumps(obj).encode("utf-8")
                self.send_response(status)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(dados)))
                for k, v in (extra or {}).items():
                    self.send_header(k, v)
                self.end_headers()
                self.wfile.write(dados)

            def _erro(self, e: FakeError) -> None:
                extra = {"Retry-After": f"{e.retry_after:g}"} if e.retry_after is not None else None
                self._enviar(e.status, {"error": e.mensagem}, extra)

            def do_GET(self) -> None:
                srv.requisicoes.append(Requisicao(self.path))
                if self.path == "/api/version":
                    self._enviar(200, {"version": srv.versao})
                elif self.path == "/api/tags":
                    todos = srv.modelos + srv.modelos_embed
                    self._enviar(200, {"models": [{"name": m, "model": m, "size": 0, "digest": "fake"} for m in todos]})
                else:
                    self._enviar(404, {"error": "404 page not found"})

            def do_POST(self) -> None:
                n = int(self.headers.get("Content-Length") or 0)
                try:
                    corpo = json.loads(self.rfile.read(n) or b"{}")
                except ValueError:
                    return self._enviar(400, {"error": "invalid character in request body"})
                srv.requisicoes.append(Requisicao(self.path, corpo))
                if self.path == "/api/chat":
                    self._chat(corpo)
                elif self.path == "/api/embed":
                    self._embed(corpo)
                else:
                    self._enviar(404, {"error": "404 page not found"})

            def _embed(self, corpo: dict[str, Any]) -> None:
                nome = corpo.get("model", "")
                if not srv._tem_modelo(nome, srv.modelos_embed):
                    return self._enviar(404, {"error": f"model '{nome}' not found"})
                entrada = corpo.get("input", [])
                textos = [entrada] if isinstance(entrada, str) else list(entrada)
                if srv._embed:
                    vetores = srv._embed(textos)
                else:
                    vetores = HashEmbedder(dim=32).embed_many(textos).tolist()
                self._enviar(200, {"model": nome, "embeddings": vetores, "total_duration": 1_000_000,
                                   "load_duration": 500_000, "prompt_eval_count": sum(count_tokens(t) for t in textos)})

            def _chat(self, corpo: dict[str, Any]) -> None:
                nome = corpo.get("model", "")
                if not srv._tem_modelo(nome, srv.modelos):
                    return self._enviar(404, {"error": f"model '{nome}' not found"})
                resposta = srv._proxima(corpo)
                if isinstance(resposta, BaseException):
                    resposta = FakeError(500, str(resposta))
                if isinstance(resposta, FakeError) and not (resposta.no_meio_do_stream and corpo.get("stream", True)):
                    return self._erro(resposta)
                if isinstance(resposta, FakeError):
                    msg: dict[str, Any] = {"content": "par"}
                else:
                    msg = {"content": resposta} if isinstance(resposta, str) else dict(resposta)
                texto = msg.get("content", "")
                chamadas = [{"function": {"name": c["name"], "arguments": c.get("arguments", {})}} for c in msg.get("tool_calls", [])]
                prompt = " ".join(str(m.get("content", "")) for m in corpo.get("messages", []))
                dur = srv._duracoes(prompt, texto + json.dumps(chamadas))
                base = {"model": nome, "created_at": _CRIADO_EM}
                if corpo.get("stream", True):
                    self.send_response(200)
                    self.send_header("Content-Type", "application/x-ndjson")
                    self.end_headers()  # HTTP/1.0: o fim do stream é o fechamento da conexão
                    partes = re.findall(r"\S+\s*", texto) or [""]
                    for i, parte in enumerate(partes):
                        m: dict[str, Any] = {"role": "assistant", "content": parte}
                        if i == 0 and chamadas:
                            m["tool_calls"] = chamadas
                        self.wfile.write((json.dumps({**base, "message": m, "done": False}) + "\n").encode("utf-8"))
                    if isinstance(resposta, FakeError):
                        self.wfile.write((json.dumps({"error": resposta.mensagem}) + "\n").encode("utf-8"))
                        return
                    final = {**base, "message": {"role": "assistant", "content": ""}, "done": True,
                             "done_reason": "stop", **dur}
                    self.wfile.write((json.dumps(final) + "\n").encode("utf-8"))
                else:
                    m = {"role": "assistant", "content": texto}
                    if chamadas:
                        m["tool_calls"] = chamadas
                    self._enviar(200, {**base, "message": m, "done": True, "done_reason": "stop", **dur})

        return Handler
