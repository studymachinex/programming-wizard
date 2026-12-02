"""Peças prontas do laboratório: corpus, recuperação lexical e prompt.

Só biblioteca padrão, de propósito: dentro do container não existe `pwai`. O corpus é uma cópia das políticas
internas fictícias (`pwai.data.corpus_politicas()`) em `dados/politicas.json`, para a imagem levar só arquivos seus.
O trabalho do laboratório não está aqui, e sim em `solucao.py`.
"""

from __future__ import annotations

import json
import math
import re
import unicodedata
from collections import Counter
from pathlib import Path

PROMPT_VERSAO = "politicas-v1"
_CORPUS = Path(__file__).parent / "dados" / "politicas.json"
_PARADAS = frozenset(
    "a o as os um uma de do da dos das em no na nos nas por para com sem que e ou se ao aos qual quais quanto quantos "
    "quantas quando como eu meu minha posso preciso tem ter ha sao ser foi vai ate sobre mais menos fora".split()
)


def _tokens(texto: str) -> list[str]:
    """Minúsculas, sem acento, sem palavras vazias; palavras longas cortadas em 5 letras (uma "raiz" barata)."""
    sem = "".join(c for c in unicodedata.normalize("NFKD", texto.lower()) if not unicodedata.combining(c))
    return [p[:5] for p in re.findall(r"[a-z0-9]+", sem) if p not in _PARADAS]


def carregar_corpus() -> list[dict]:
    return json.loads(_CORPUS.read_text(encoding="utf-8"))


class _Indice:
    """BM25 sobre título, seção e texto de cada trecho (o título e a seção contam em dobro)."""

    def __init__(self, corpus: list[dict]) -> None:
        self.corpus = corpus
        self.docs = [Counter(_tokens(f"{c['section']} {c['title']} {c['section']} {c['title']} {c['text']}")) for c in corpus]
        self.tam = [sum(d.values()) for d in self.docs]
        self.media = sum(self.tam) / len(self.tam)
        df = Counter(t for d in self.docs for t in d)
        n = len(self.docs)
        self.idf = {t: math.log(1 + (n - f + 0.5) / (f + 0.5)) for t, f in df.items()}

    def buscar(self, pergunta: str, k: int) -> list[dict]:
        consulta = _tokens(pergunta)
        notas = []
        for i, doc in enumerate(self.docs):
            nota = 0.0
            for t in consulta:
                f = doc.get(t, 0)
                if f:
                    nota += self.idf[t] * f * 2.5 / (f + 1.5 * (0.25 + 0.75 * self.tam[i] / self.media))
            notas.append((nota, i))
        notas.sort(key=lambda x: (-x[0], x[1]))
        return [self.corpus[i] for nota, i in notas[:k] if nota > 0]


_indice: _Indice | None = None


def recuperar(pergunta: str, k: int = 3) -> list[dict]:
    """Os `k` trechos mais parecidos com a pergunta: dicionários com `id`, `section`, `title` e `text`."""
    global _indice
    if _indice is None:
        _indice = _Indice(carregar_corpus())
    return _indice.buscar(pergunta, k)


def montar_mensagens(pergunta: str, trechos: list[dict]) -> list[dict]:
    """Mensagens no formato do Ollama. Mudou o texto abaixo? Troque o `PROMPT_VERSAO`: é ele que vai para o trace."""
    contexto = "\n".join(f"[{t['id']}] ({t['section']}: {t['title']}) {t['text']}" for t in trechos) or "(nenhum trecho encontrado)"
    sistema = (
        "Você responde perguntas sobre as políticas internas de uma empresa usando SOMENTE os trechos fornecidos. "
        "Responda em português, em até três frases, com os números exatamente como aparecem nos trechos. "
        "Se a resposta não estiver nos trechos, diga que não encontrou. Não peça nem repita dados pessoais."
    )
    return [
        {"role": "system", "content": sistema},
        {"role": "user", "content": f"Trechos:\n{contexto}\n\nPergunta: {pergunta}"},
    ]
