"""Extrator de pedidos a partir de e-mails (laboratório extrator-estruturado).

Os modelos de dados já estão prontos. Falta `extrair_pedido`: monte o prompt, peça saída estruturada ao
modelo (`format=` com o JSON Schema), valide com pydantic e, se falhar, faça o reparo com limite de tentativas.
Leia o README do laboratório para o contrato completo.
"""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

from pwai import ChatModel, Message


class Item(BaseModel):
    produto: str
    quantidade: int = Field(ge=1)


class Pedido(BaseModel):
    tipo: Literal["novo_pedido", "cancelamento", "troca", "outro"]
    cliente: str | None
    numero_pedido: str | None = Field(pattern=r"^PED-\d{3,6}$")
    itens: list[Item]
    urgente: bool
    cep: str | None = Field(pattern=r"^\d{8}$")


class ExtracaoFalhou(Exception):
    """O modelo não produziu um `Pedido` válido dentro do limite de reparos."""


def extrair_pedido(modelo: ChatModel, email: str, max_reparos: int = 2) -> Pedido:
    raise NotImplementedError("implemente extrair_pedido (veja o README do laboratório)")
