"""pwai: infraestrutura de simulação dos exercícios de AI Engineering.

Tudo aqui é determinístico e roda sem rede: modelo roteirizado (`ScriptedModel`), contagem de tokens
aproximada, embeddings por hashing, relógio falso e conjuntos de dados pequenos. O conceito que cada
exercício treina fica sempre no código do aluno; a `pwai` só fornece o cenário.
"""

from .clock import FakeClock
from .embed import HashEmbedder, cosine
from .errors import ContextLengthError, ModelError, ModelTimeoutError, RateLimitError, ServerError
from .fake import CallRecord, EchoModel, RuleModel, ScriptedModel, ScriptExhaustedError
from .llm import ChatModel, ChatResponse, Message, ToolCall, ToolSpec, Usage
from .tokens import count_message_tokens, count_tokens

__all__ = [
    "CallRecord",
    "ChatModel",
    "ChatResponse",
    "ContextLengthError",
    "EchoModel",
    "FakeClock",
    "HashEmbedder",
    "Message",
    "ModelError",
    "ModelTimeoutError",
    "RateLimitError",
    "RuleModel",
    "ScriptExhaustedError",
    "ScriptedModel",
    "ServerError",
    "ToolCall",
    "ToolSpec",
    "Usage",
    "cosine",
    "count_message_tokens",
    "count_tokens",
]
