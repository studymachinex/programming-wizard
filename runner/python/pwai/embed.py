"""Embeddings determinísticos por hashing (bag of words + trigramas de caracteres).

Não é um modelo semântico: textos que **compartilham palavras ou pedaços de palavras** ficam próximos. Serve
para exercícios de busca vetorial, cache semântico e few-shot sem baixar modelo. O hash é estável entre
execuções (`zlib.crc32`; o `hash()` do Python muda a cada processo).
"""

from __future__ import annotations

import re
import unicodedata
import zlib

import numpy as np

_WORDS = re.compile(r"\w+", re.UNICODE)


def _normalize(text: str) -> str:
    decomposed = unicodedata.normalize("NFKD", text.lower())
    return "".join(c for c in decomposed if not unicodedata.combining(c))


class HashEmbedder:
    """Transforma texto em vetor de `dim` posições, normalizado em L2 (texto sem palavras vira vetor nulo)."""

    def __init__(self, dim: int = 128) -> None:
        if dim < 8:
            raise ValueError("dim precisa ser >= 8")
        self.dim = dim

    def _add(self, vec: np.ndarray, feature: str, weight: float) -> None:
        h = zlib.crc32(feature.encode("utf-8"))
        sign = 1.0 if (h >> 16) & 1 else -1.0
        vec[h % self.dim] += sign * weight

    def embed(self, text: str) -> np.ndarray:
        vec = np.zeros(self.dim, dtype=np.float64)
        for word in _WORDS.findall(_normalize(text)):
            self._add(vec, "w:" + word, 1.0)
            padded = f" {word} "
            for i in range(len(padded) - 2):
                self._add(vec, "t:" + padded[i : i + 3], 0.5)
        norm = float(np.linalg.norm(vec))
        return vec / norm if norm > 0 else vec

    def embed_many(self, texts: list[str]) -> np.ndarray:
        """Matriz (len(texts), dim); cada linha tem norma 1 (ou 0 para texto vazio)."""
        if not texts:
            return np.zeros((0, self.dim))
        return np.vstack([self.embed(t) for t in texts])

    __call__ = embed


def cosine(a: np.ndarray, b: np.ndarray) -> float:
    """Similaridade de cosseno; 0.0 se algum vetor for nulo."""
    na, nb = float(np.linalg.norm(a)), float(np.linalg.norm(b))
    if na == 0.0 or nb == 0.0:
        return 0.0
    return float(np.dot(a, b) / (na * nb))
