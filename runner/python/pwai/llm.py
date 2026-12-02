"""Tipos de uma conversa com um modelo de chat, no formato que quase todo provedor usa."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Protocol, runtime_checkable


@dataclass(frozen=True)
class ToolCall:
    """Pedido do modelo para executar uma ferramenta. `arguments` já vem como dict."""

    id: str
    name: str
    arguments: dict[str, Any] = field(default_factory=dict)


@dataclass(frozen=True)
class ToolSpec:
    """Descrição de uma ferramenta oferecida ao modelo. `parameters` é um JSON Schema."""

    name: str
    description: str
    parameters: dict[str, Any] = field(default_factory=lambda: {"type": "object", "properties": {}})


@dataclass
class Message:
    """Uma mensagem. `role` é "system", "user", "assistant" ou "tool"."""

    role: str
    content: str = ""
    tool_calls: list[ToolCall] | None = None
    tool_call_id: str | None = None


@dataclass(frozen=True)
class Usage:
    prompt_tokens: int = 0
    completion_tokens: int = 0

    @property
    def total_tokens(self) -> int:
        return self.prompt_tokens + self.completion_tokens


@dataclass
class ChatResponse:
    message: Message
    usage: Usage = field(default_factory=Usage)
    finish_reason: str = "stop"
    model: str = "fake-1"


@runtime_checkable
class ChatModel(Protocol):
    """Qualquer objeto com este método serve como modelo nos exercícios."""

    def chat(self, messages: list[Message], tools: list[ToolSpec] | None = None, **params: Any) -> ChatResponse: ...
