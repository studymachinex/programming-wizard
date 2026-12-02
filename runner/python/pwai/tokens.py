"""Contagem de tokens determinística.

ATENÇÃO: é uma **aproximação didática**, não um tokenizador real. Um tokenizador de verdade (BPE) depende do
vocabulário do modelo. Aqui: cada palavra ou número vale 1 token a cada 4 caracteres (arredondado para cima),
e cada sinal de pontuação vale 1. O suficiente para treinar orçamento de contexto, corte de histórico e custo.
"""

from __future__ import annotations

import json
import math
import re
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from .llm import Message

_PIECES = re.compile(r"[^\W\d_]+|\d+|[^\w\s]|_", re.UNICODE)

#: Custo fixo por mensagem (marcadores de papel e separadores do formato de chat).
MESSAGE_OVERHEAD = 4


def count_tokens(text: str) -> int:
    """Conta tokens aproximados de um texto. Texto vazio vale 0."""
    total = 0
    for piece in _PIECES.findall(text):
        total += max(1, math.ceil(len(piece) / 4)) if piece[0].isalnum() else 1
    return total


def count_message_tokens(messages: "list[Message]") -> int:
    """Soma o conteúdo, as chamadas de ferramenta e o overhead fixo de cada mensagem."""
    total = 0
    for m in messages:
        total += MESSAGE_OVERHEAD + count_tokens(m.content or "")
        for call in m.tool_calls or []:
            total += count_tokens(call.name) + count_tokens(json.dumps(call.arguments, ensure_ascii=False, sort_keys=True))
    return total
