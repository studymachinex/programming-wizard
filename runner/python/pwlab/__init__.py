"""pwlab: infraestrutura dos laboratórios com modelo local (Ollama).

- `pwlab.ollama`: cliente HTTP da API do Ollama (chat, stream, embeddings) que implementa o `ChatModel` da `pwai`;
- `pwlab.eval`: avaliação como em produção (casos, fatias, intervalo de confiança, latência, tokens);
- `pwlab.fake_server`: servidor falso no formato da API, para testar o encanamento sem Ollama.

O servidor falso prova que o código funciona, não que o modelo é bom: a nota obtida contra ele nunca vale.
"""

from .eval import Caso, Relatorio, ResultadoCaso, carregar_casos, rodar
from .fake_server import FakeError, FakeOllama
from .ollama import (
    Delta,
    Estatisticas,
    ModeloNaoEncontradoError,
    OllamaEmbedder,
    OllamaIndisponivelError,
    OllamaModel,
    consultar_servidor,
)

__all__ = [
    "Caso",
    "Delta",
    "Estatisticas",
    "FakeError",
    "FakeOllama",
    "ModeloNaoEncontradoError",
    "OllamaEmbedder",
    "OllamaIndisponivelError",
    "OllamaModel",
    "Relatorio",
    "ResultadoCaso",
    "carregar_casos",
    "consultar_servidor",
    "rodar",
]
