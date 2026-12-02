"""Juiz com rubrica para respostas de um assistente de políticas (laboratório juiz-calibrado).

Falta implementar `julgar`: escreva a rubrica (a partir dos critérios de rotulagem do README), peça saída estruturada
com a justificativa ANTES do veredito e devolva um `Veredito`. Calibre com `calibracao.jsonl` (rode `experimentar.py`).
"""

from __future__ import annotations

from pydantic import BaseModel

from pwai import ChatModel


class Veredito(BaseModel):
    justificativa: str
    aprovada: bool


def julgar(modelo: ChatModel, pergunta: str, evidencia: str, resposta: str) -> Veredito:
    """`aprovada=True` quando a resposta cumpre os critérios do README, com base só na evidência."""
    raise NotImplementedError("implemente julgar (veja o README do laboratório)")
