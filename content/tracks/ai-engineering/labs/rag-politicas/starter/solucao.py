"""RAG híbrido sobre as políticas internas (laboratório rag-politicas).

Falta implementar a classe `Rag`: indexar o corpus (lexical e vetorial), buscar com fusão por posição e responder
citando os trechos, com "não sei" quando a base não responde. Leia o README do laboratório para o contrato.
"""

from __future__ import annotations

from typing import Any

from pydantic import BaseModel, Field

from pwai import ChatModel


class Resposta(BaseModel):
    sabe: bool = Field(description="false quando os trechos não respondem à pergunta")
    resposta: str
    citacoes: list[str] = Field(default_factory=list, description="ids dos trechos que sustentam a resposta")


class Rag:
    def __init__(self, corpus: list[dict[str, Any]], embedder: Any) -> None:
        """`corpus`: lista de {id, title, section, text, date}. `embedder.embed(list[str])` devolve uma matriz (n, dim).

        Aqui você monta os dois índices: o lexical (BM25) e o vetorial (embeddings dos trechos).
        """
        raise NotImplementedError("indexe o corpus (veja o README do laboratório)")

    def buscar(self, pergunta: str, k: int = 5) -> list[str]:
        """Ids dos `k` melhores trechos para a pergunta, do melhor para o pior (busca híbrida)."""
        raise NotImplementedError("implemente a busca híbrida")

    def responder(self, modelo: ChatModel, pergunta: str) -> Resposta:
        """Busca, monta o contexto com os ids, chama o modelo e devolve uma `Resposta` verificada."""
        raise NotImplementedError("implemente a geração com citação e 'não sei'")
