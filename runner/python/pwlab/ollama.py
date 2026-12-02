"""Cliente mínimo da API do Ollama, só com a biblioteca padrão (urllib).

Endpoints usados: `POST /api/chat` (com `stream`, `tools`, `format` e `options`), `POST /api/embed`,
`GET /api/tags` e `GET /api/version`. Todas as durações devolvidas pelo servidor vêm em **nanossegundos**.
Erros HTTP viram as exceções de `pwai.errors`; o corpo de erro é `{"error": "mensagem"}` e, num stream, o erro
chega como a última linha NDJSON (o status HTTP já foi 200).
"""

from __future__ import annotations

import json
import os
import socket
import time
import urllib.error
import urllib.request
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Iterator

import numpy as np

from pwai.errors import ContextLengthError, ModelError, ModelTimeoutError, RateLimitError, ServerError
from pwai.llm import ChatResponse, Message, ToolCall, ToolSpec, Usage

URL_PADRAO = "http://localhost:11434"
# As notas mínimas dos laboratórios foram calibradas com estes modelos (cabem em 8 GB de VRAM).
# A fonte única é padroes.json (lida também por scripts/lab.mjs e scripts/ambiente.mjs).
_PADROES = json.loads((Path(__file__).parent / "padroes.json").read_text(encoding="utf-8"))
MODELO_PADRAO = _PADROES["modelo"]
MODELO_EMBED_PADRAO = _PADROES["embeddings"]

# Explícito porque o padrão do servidor é pequeno e o excesso é cortado sem erro.
NUM_CTX_PADRAO = 8192
# A primeira carga do modelo (disco -> GPU) pode levar minutos; as chamadas normais não.
TIMEOUT_CARGA = 600.0

_OPCOES_DIRETAS = ("temperature", "seed", "num_ctx", "top_p", "top_k", "repeat_penalty", "stop")


def url_padrao() -> str:
    return (os.environ.get("OLLAMA_URL") or URL_PADRAO).rstrip("/")


def modelo_padrao() -> str:
    return os.environ.get("OLLAMA_MODEL") or MODELO_PADRAO


def modelo_embed_padrao() -> str:
    return os.environ.get("OLLAMA_EMBED_MODEL") or MODELO_EMBED_PADRAO


class OllamaIndisponivelError(ModelError):
    """Nada responde na URL do Ollama (servidor parado ou URL errada)."""


class ModeloNaoEncontradoError(ModelError):
    """O servidor está de pé, mas o modelo não foi baixado (HTTP 404)."""

    def __init__(self, modelo: str, detalhe: str = "") -> None:
        super().__init__(f"modelo '{modelo}' não encontrado no servidor; baixe com `ollama pull {modelo}`")
        self.modelo = modelo
        self.detalhe = detalhe


@dataclass
class Estatisticas:
    """Medidas de uma chamada. Tokens/s = tokens gerados / tempo de geração informado pelo servidor."""

    modelo: str = ""
    prompt_tokens: int = 0
    completion_tokens: int = 0
    total_s: float = 0.0
    load_s: float = 0.0
    prompt_eval_s: float = 0.0
    eval_s: float = 0.0
    # Tempo até o primeiro token. No stream é medido no cliente; sem stream é estimado por
    # carregamento + avaliação do prompt, que é o que o servidor informa.
    ttft_s: float = 0.0
    wall_s: float = 0.0

    @property
    def tokens_por_s(self) -> float:
        return self.completion_tokens / self.eval_s if self.eval_s > 0 else 0.0


@dataclass
class Delta:
    """Um pedaço de um stream. A última chamada do gerador deixa as medidas em `OllamaModel.ultima`."""

    texto: str = ""
    tool_calls: list[ToolCall] = field(default_factory=list)


def _s(ns: Any) -> float:
    return float(ns or 0) / 1e9


def _estatisticas(obj: dict[str, Any], wall_s: float, ttft_s: float | None) -> Estatisticas:
    load, peval = _s(obj.get("load_duration")), _s(obj.get("prompt_eval_duration"))
    return Estatisticas(
        modelo=str(obj.get("model", "")),
        prompt_tokens=int(obj.get("prompt_eval_count") or 0),
        completion_tokens=int(obj.get("eval_count") or 0),
        total_s=_s(obj.get("total_duration")),
        load_s=load,
        prompt_eval_s=peval,
        eval_s=_s(obj.get("eval_duration")),
        ttft_s=ttft_s if ttft_s is not None else load + peval,
        wall_s=wall_s,
    )


class _Cliente:
    def __init__(self, base_url: str | None, timeout: float) -> None:
        self.base_url = (base_url or url_padrao()).rstrip("/")
        self.timeout = timeout

    def _erro_http(self, status: int, corpo: bytes, headers: Any, modelo: str) -> ModelError:
        try:
            mensagem = str(json.loads(corpo.decode("utf-8")).get("error", ""))
        except (ValueError, AttributeError):
            mensagem = corpo.decode("utf-8", "replace")[:200]
        baixo = mensagem.lower()
        if status == 404 and "not found" in baixo:
            return ModeloNaoEncontradoError(modelo, mensagem)
        if status == 429:
            retry = headers.get("Retry-After") if headers else None
            try:
                espera = float(retry) if retry is not None else None
            except ValueError:
                espera = None
            return RateLimitError(espera, mensagem or "limite de requisições atingido")
        if status >= 500:
            return ServerError(status, mensagem or "erro no servidor do Ollama")
        if status == 400 and ("context" in baixo or "too long" in baixo):
            return ContextLengthError(mensagem)
        return ModelError(f"Ollama respondeu HTTP {status}: {mensagem}")

    def _abrir(self, metodo: str, caminho: str, corpo: dict[str, Any] | None = None, modelo: str = ""):
        dados = json.dumps(corpo).encode("utf-8") if corpo is not None else None
        req = urllib.request.Request(
            self.base_url + caminho, data=dados, method=metodo, headers={"Content-Type": "application/json"}
        )
        try:
            return urllib.request.urlopen(req, timeout=self.timeout)
        except urllib.error.HTTPError as e:
            raise self._erro_http(e.code, e.read(), e.headers, modelo) from None
        except (TimeoutError, socket.timeout):
            raise ModelTimeoutError(f"o Ollama não respondeu em {self.timeout:g}s") from None
        except urllib.error.URLError as e:
            # Um URLError (mesmo por tempo esgotado) é falha ao conectar; no Windows uma porta fechada
            # demora até o limite. O tempo esgotado esperando a resposta chega como TimeoutError puro.
            raise OllamaIndisponivelError(f"não consegui falar com o Ollama em {self.base_url}") from None
        except ConnectionError:
            raise OllamaIndisponivelError(f"não consegui falar com o Ollama em {self.base_url}") from None

    def _json(self, metodo: str, caminho: str, corpo: dict[str, Any] | None = None, modelo: str = "") -> dict[str, Any]:
        with self._abrir(metodo, caminho, corpo, modelo) as resp:
            try:
                return json.loads(resp.read().decode("utf-8"))
            except (TimeoutError, socket.timeout):
                raise ModelTimeoutError(f"o Ollama não respondeu em {self.timeout:g}s") from None
            except ValueError:
                raise ModelError("resposta do Ollama não é JSON") from None


def consultar_servidor(base_url: str | None = None, timeout: float = 3.0) -> dict[str, Any]:
    """`{"versao": str, "modelos": [nomes]}` ou levanta `OllamaIndisponivelError`."""
    c = _Cliente(base_url, timeout)
    versao = c._json("GET", "/api/version").get("version", "")
    modelos = [m.get("name") or m.get("model", "") for m in c._json("GET", "/api/tags").get("models", [])]
    return {"versao": versao, "modelos": modelos}


class OllamaModel(_Cliente):
    """`ChatModel` apoiado num servidor Ollama. Medidas: `.ultima`, `.estatisticas` e os totais de tokens."""

    def __init__(
        self,
        model: str | None = None,
        base_url: str | None = None,
        timeout: float = 120.0,
        options: dict[str, Any] | None = None,
        think: bool | None = False,
    ) -> None:
        super().__init__(base_url, timeout)
        self.model = model or modelo_padrao()
        # Reprodutível por padrão (avaliação); cada chamada pode sobrescrever.
        self.options = {"temperature": 0.0, "seed": 0, "num_ctx": NUM_CTX_PADRAO, **(options or {})}
        # Modelos com raciocínio vêm com ele ligado: gastam centenas de tokens antes da resposta e, com
        # `max_tokens` curto, devolvem texto vazio. Aqui é desligado; passe `think=True` para medir a diferença.
        self.think = think
        self.estatisticas: list[Estatisticas] = []
        self.ultima: Estatisticas | None = None
        self.prompt_tokens = 0
        self.completion_tokens = 0
        self._ids = 0

    # ---- montagem do pedido
    def _mensagens(self, messages: list[Message]) -> list[dict[str, Any]]:
        nomes: dict[str, str] = {}
        saida: list[dict[str, Any]] = []
        for m in messages:
            item: dict[str, Any] = {"role": m.role, "content": m.content or ""}
            if m.tool_calls:
                for c in m.tool_calls:
                    nomes[c.id] = c.name
                item["tool_calls"] = [{"function": {"name": c.name, "arguments": c.arguments}} for c in m.tool_calls]
            if m.role == "tool" and m.tool_call_id in nomes:
                item["tool_name"] = nomes[m.tool_call_id]
            saida.append(item)
        return saida

    def _corpo(self, messages: list[Message], tools: list[ToolSpec] | None, params: dict[str, Any], stream: bool) -> dict[str, Any]:
        params = dict(params)
        options = {**self.options, **(params.pop("options", None) or {})}
        for chave in _OPCOES_DIRETAS:
            if chave in params:
                options[chave] = params.pop(chave)
        if "max_tokens" in params:
            options["num_predict"] = params.pop("max_tokens")
        corpo: dict[str, Any] = {
            "model": self.model,
            "messages": self._mensagens(messages),
            "stream": stream,
            "options": options,
        }
        if self.think is not None:
            corpo["think"] = self.think
        for chave in ("format", "keep_alive", "think"):
            if chave in params:
                corpo[chave] = params.pop(chave)
        if params:
            raise TypeError(f"parâmetros desconhecidos para o chat: {', '.join(sorted(params))}")
        if tools:
            corpo["tools"] = [
                {"type": "function", "function": {"name": t.name, "description": t.description, "parameters": t.parameters}}
                for t in tools
            ]
        return corpo

    def _tool_calls(self, brutas: list[dict[str, Any]] | None) -> list[ToolCall]:
        chamadas = []
        for b in brutas or []:
            f = b.get("function", {})
            args = f.get("arguments") or {}
            if isinstance(args, str):
                try:
                    args = json.loads(args)
                except ValueError:
                    args = {}
            self._ids += 1
            chamadas.append(ToolCall(id=f"call_{self._ids}", name=f.get("name", ""), arguments=args))
        return chamadas

    def _registrar(self, est: Estatisticas) -> None:
        self.ultima = est
        self.estatisticas.append(est)
        self.prompt_tokens += est.prompt_tokens
        self.completion_tokens += est.completion_tokens

    # ---- chamadas
    def aquecer(self) -> float:
        """Carrega o modelo na memória, com limite de tempo maior, e devolve os segundos de carga. Não entra nas
        estatísticas: sem isso, a carga contaminaria a latência do primeiro caso avaliado."""
        cliente = _Cliente(self.base_url, max(self.timeout, TIMEOUT_CARGA))
        corpo = {**self._corpo([Message("user", "oi")], None, {"max_tokens": 1}, False)}
        return _s(cliente._json("POST", "/api/chat", corpo, self.model).get("load_duration"))

    def chat(self, messages: list[Message], tools: list[ToolSpec] | None = None, **params: Any) -> ChatResponse:
        """Uma resposta completa. Parâmetros: `format` (dict JSON Schema ou "json"), `options`, `temperature`,
        `seed`, `num_ctx`, `max_tokens` (vira `num_predict`), `think`, `keep_alive`."""
        inicio = time.perf_counter()
        obj = self._json("POST", "/api/chat", self._corpo(messages, tools, params, False), self.model)
        if obj.get("error"):
            raise ServerError(500, str(obj["error"]))
        est = _estatisticas(obj, time.perf_counter() - inicio, None)
        self._registrar(est)
        msg = obj.get("message", {})
        chamadas = self._tool_calls(msg.get("tool_calls"))
        motivo = "tool_calls" if chamadas else ("length" if obj.get("done_reason") == "length" else "stop")
        return ChatResponse(
            message=Message("assistant", msg.get("content", ""), tool_calls=chamadas or None),
            usage=Usage(est.prompt_tokens, est.completion_tokens),
            finish_reason=motivo,
            model=obj.get("model", self.model),
        )

    def stream(self, messages: list[Message], tools: list[ToolSpec] | None = None, **params: Any) -> Iterator[Delta]:
        """Gerador de deltas (stream NDJSON). Ao terminar, `.ultima` tem tokens, durações e o TTFT medido."""
        inicio = time.perf_counter()
        ttft: float | None = None
        final: dict[str, Any] = {}
        with self._abrir("POST", "/api/chat", self._corpo(messages, tools, params, True), self.model) as resp:
            try:
                for linha in resp:
                    linha = linha.strip()
                    if not linha:
                        continue
                    obj = json.loads(linha.decode("utf-8"))
                    if obj.get("error"):
                        raise ServerError(500, str(obj["error"]))
                    msg = obj.get("message", {})
                    texto = msg.get("content", "")
                    chamadas = self._tool_calls(msg.get("tool_calls"))
                    if ttft is None and (texto or chamadas):
                        ttft = time.perf_counter() - inicio
                    if obj.get("done"):
                        final = obj
                    if texto or chamadas:
                        yield Delta(texto, chamadas)
            except (TimeoutError, socket.timeout):
                raise ModelTimeoutError(f"o Ollama não respondeu em {self.timeout:g}s") from None
        self._registrar(_estatisticas(final, time.perf_counter() - inicio, ttft))


class OllamaEmbedder(_Cliente):
    """Embeddings via `/api/embed`: `embed(list[str]) -> ndarray` de forma (n, dim)."""

    def __init__(self, model: str | None = None, base_url: str | None = None, timeout: float = 60.0) -> None:
        super().__init__(base_url, timeout)
        self.model = model or modelo_embed_padrao()

    def embed(self, textos: list[str]) -> np.ndarray:
        if not textos:
            return np.zeros((0, 0))
        obj = self._json("POST", "/api/embed", {"model": self.model, "input": list(textos)}, self.model)
        vetores = obj.get("embeddings") or []
        if len(vetores) != len(textos):
            raise ModelError(f"esperava {len(textos)} embeddings, o servidor devolveu {len(vetores)}")
        return np.asarray(vetores, dtype=np.float64)
