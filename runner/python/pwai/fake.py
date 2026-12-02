"""Modelos falsos para os exercícios: roteirizado, eco e por regras."""

from __future__ import annotations

import copy
import json
import re
from dataclasses import dataclass, field
from typing import Any, Callable, Union

from .llm import ChatResponse, Message, ToolCall, ToolSpec, Usage
from .tokens import count_message_tokens, count_tokens


class ScriptExhaustedError(RuntimeError):
    """O código chamou o modelo mais vezes do que o roteiro previa."""


@dataclass
class CallRecord:
    """Uma chamada recebida pelo modelo: cópia das mensagens (o chamador pode mutar a lista depois)."""

    messages: list[Message]
    tools: list[ToolSpec] | None = None
    params: dict[str, Any] = field(default_factory=dict)


Step = Union[ChatResponse, str, list, BaseException, type, Callable[..., Any]]


def _usage(messages: list[Message], reply: Message) -> Usage:
    completion = count_tokens(reply.content or "")
    for call in reply.tool_calls or []:
        completion += count_tokens(call.name) + count_tokens(json.dumps(call.arguments, ensure_ascii=False, sort_keys=True))
    return Usage(prompt_tokens=count_message_tokens(messages), completion_tokens=completion)


def make_response(messages: list[Message], reply: Message, model: str) -> ChatResponse:
    """Monta um `ChatResponse` com uso de tokens calculado pela `pwai.tokens`."""
    return ChatResponse(
        message=reply,
        usage=_usage(messages, reply),
        finish_reason="tool_calls" if reply.tool_calls else "stop",
        model=model,
    )


class ScriptedModel:
    """Modelo que devolve respostas na ordem de um roteiro.

    Cada passo pode ser: um `ChatResponse`; um `str` (resposta de texto); uma lista de `ToolCall` (o modelo pede
    ferramentas); uma exceção (instância ou classe, é **levantada**); ou um callable `(messages, tools) ->
    ChatResponse | str | list[ToolCall]`. Todas as chamadas ficam em `.calls`.
    """

    def __init__(self, steps: list[Step], model: str = "fake-1") -> None:
        self.steps = list(steps)
        self.model = model
        self.calls: list[CallRecord] = []

    @property
    def remaining(self) -> int:
        return len(self.steps) - len(self.calls)

    def _coerce(self, value: Any, messages: list[Message]) -> ChatResponse:
        if isinstance(value, ChatResponse):
            return value
        if isinstance(value, str):
            return make_response(messages, Message("assistant", value), self.model)
        if isinstance(value, list) and all(isinstance(c, ToolCall) for c in value):
            return make_response(messages, Message("assistant", "", tool_calls=list(value)), self.model)
        raise TypeError(f"passo de roteiro inválido: {type(value).__name__}")

    def chat(self, messages: list[Message], tools: list[ToolSpec] | None = None, **params: Any) -> ChatResponse:
        index = len(self.calls)
        self.calls.append(CallRecord(copy.deepcopy(messages), copy.deepcopy(tools), dict(params)))
        if index >= len(self.steps):
            raise ScriptExhaustedError(
                f"o roteiro do ScriptedModel acabou: {len(self.steps)} passo(s) previsto(s), mas houve a chamada {index + 1}"
            )
        step = self.steps[index]
        if isinstance(step, BaseException):
            raise step
        if isinstance(step, type) and issubclass(step, BaseException):
            raise step()
        if callable(step) and not isinstance(step, (ChatResponse, str, list)):
            step = step(messages, tools)
        return self._coerce(step, messages)


class EchoModel:
    """Responde repetindo a última mensagem do usuário, com um prefixo."""

    def __init__(self, prefix: str = "eco: ", model: str = "echo-1") -> None:
        self.prefix = prefix
        self.model = model
        self.calls: list[CallRecord] = []

    def chat(self, messages: list[Message], tools: list[ToolSpec] | None = None, **params: Any) -> ChatResponse:
        self.calls.append(CallRecord(copy.deepcopy(messages), copy.deepcopy(tools), dict(params)))
        last = next((m.content for m in reversed(messages) if m.role == "user"), "")
        return make_response(messages, Message("assistant", self.prefix + last), self.model)


class RuleModel:
    """Responde pela primeira regra `(regex, resposta)` que casar com a última mensagem (sem diferenciar caixa).

    Sem regra aplicável, devolve `default`.
    """

    def __init__(self, rules: list[tuple[str, str]], default: str = "não sei", model: str = "rules-1") -> None:
        self.rules = [(re.compile(pattern, re.IGNORECASE), answer) for pattern, answer in rules]
        self.default = default
        self.model = model
        self.calls: list[CallRecord] = []

    def chat(self, messages: list[Message], tools: list[ToolSpec] | None = None, **params: Any) -> ChatResponse:
        self.calls.append(CallRecord(copy.deepcopy(messages), copy.deepcopy(tools), dict(params)))
        last = messages[-1].content if messages else ""
        answer = next((a for rx, a in self.rules if rx.search(last)), self.default)
        return make_response(messages, Message("assistant", answer), self.model)
