"""Erros que um provedor de modelo costuma devolver. Todos herdam de `ModelError`."""

from __future__ import annotations


class ModelError(Exception):
    """Base de todos os erros de modelo."""


class RateLimitError(ModelError):
    """HTTP 429. `retry_after` é o número de segundos sugerido pelo provedor (ou None)."""

    def __init__(self, retry_after: float | None = None, message: str = "limite de requisições atingido") -> None:
        super().__init__(message)
        self.retry_after = retry_after


class ModelTimeoutError(ModelError):
    """A chamada passou do tempo limite."""

    def __init__(self, message: str = "tempo limite excedido") -> None:
        super().__init__(message)


class ServerError(ModelError):
    """Erro 5xx do provedor. `status` guarda o código HTTP."""

    def __init__(self, status: int = 500, message: str = "erro no servidor do provedor") -> None:
        super().__init__(f"{message} (HTTP {status})")
        self.status = status


class ContextLengthError(ModelError):
    """O prompt não cabe na janela de contexto do modelo."""

    def __init__(self, message: str = "contexto maior que a janela do modelo") -> None:
        super().__init__(message)
