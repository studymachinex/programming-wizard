"""API de perguntas e respostas sobre as políticas internas, pronta para operar (o seu trabalho).

    python solucao.py            # configuração só por variáveis de ambiente (veja `Config`)

O esqueleto sobe, responde `/vivo` e recusa todo o resto com 501. Complete, nesta ordem (o README explica cada passo):

 1. `POST /perguntar`: validar a entrada, recuperar trechos (`apoio.recuperar`), chamar o Ollama e responder;
 2. vivo x pronto: `GET /pronto` consulta o Ollama (prazo curto!) e `GET /metricas` devolve os contadores;
 3. falhas do modelo: prazo total por chamada, repetição limitada só do que é seguro, erro claro e sem vazamento;
 4. concorrência: limite com recusa rápida (429) e vaga sempre devolvida;
 5. trace por requisição em JSONL, sem dado pessoal, com custo estimado;
 6. encerramento limpo (SIGTERM; no Windows, Ctrl+Break) e, por fim, `Dockerfile` e `compose.yaml`.

Só biblioteca padrão: dentro do container não existe `pwai`. Com FastAPI as rotas ficariam mais curtas, e cada decisão
operacional continuaria sendo sua.
"""

from __future__ import annotations

import http.client  # noqa: F401  (para falar com o Ollama: HTTPConnection, com prazo)
import json
import os
import secrets
import sys
import threading  # noqa: F401  (semáforo da concorrência, trava das métricas)
import time  # noqa: F401
import uuid  # noqa: F401  (ids de requisição)
from dataclasses import dataclass
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

from apoio import PROMPT_VERSAO, montar_mensagens, recuperar  # noqa: F401


# ---------------------------------------------------------------- configuração (pronta)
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
    max_pergunta: int  # caracteres
    max_corpo: int  # bytes
    trace_arquivo: str
    preco_entrada: float  # US$ por milhão de tokens
    preco_saida: float
    sal: str
    prazo_encerramento_s: float

    @classmethod
    def do_ambiente(cls) -> "Config":
        return cls(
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


# ---------------------------------------------------------------- o seu trabalho
class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.0"  # uma requisição por conexão; o fim de um stream é o fechamento
    timeout = 15  # cliente que abre a conexão e não manda nada não prende uma thread para sempre

    def log_message(self, *_args: Any) -> None:  # sem log de acesso: log também não pode levar dado pessoal
        pass

    def _json(self, status: int, corpo: dict[str, Any]) -> None:
        dados = json.dumps(corpo, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(dados)))
        self.end_headers()
        self.wfile.write(dados)

    def _despachar(self) -> None:
        caminho = self.path.split("?", 1)[0]
        self.rfile.read(min(int(self.headers.get("Content-Length") or 0), 65536))  # TODO: ler com validação e limite
        if self.command == "GET" and caminho == "/vivo":
            return self._json(200, {"status": "vivo"})
        # TODO: /pronto, /metricas, POST /perguntar, 404 e 405, X-Request-Id em toda resposta, trace.
        self._json(501, {"erro": {"codigo": "nao_implementado", "mensagem": "Ainda não implementado."}})

    do_GET = do_POST = do_PUT = do_DELETE = do_PATCH = do_HEAD = do_OPTIONS = _despachar


def main() -> int:
    cfg = Config.do_ambiente()
    httpd = ThreadingHTTPServer((cfg.host, cfg.porta), Handler)
    httpd.daemon_threads = True
    # TODO: encerramento limpo: no SIGTERM (e SIGBREAK, o Ctrl+Break do Windows), /pronto passa a 503, perguntas novas
    #       são recusadas, as em andamento terminam (até PRAZO_ENCERRAMENTO_S) e o processo sai com código 0.
    print(f"escutando em http://{cfg.host}:{httpd.server_address[1]} (modelo {cfg.modelo})", file=sys.stderr, flush=True)
    try:
        httpd.serve_forever(poll_interval=0.2)
    except KeyboardInterrupt:
        pass
    httpd.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
