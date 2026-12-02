"""Conjuntos de dados pequenos e originais, carregados de JSON. Tudo fictício."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

_DIR = Path(__file__).parent / "data"


def _load(name: str) -> list[dict[str, Any]]:
    return json.loads((_DIR / name).read_text(encoding="utf-8"))


def corpus_politicas() -> list[dict[str, Any]]:
    """42 trechos de políticas internas de uma empresa fictícia: `id`, `title`, `section`, `text`, `date`."""
    return _load("politicas.json")


def faq_suporte() -> list[dict[str, Any]]:
    """30 perguntas de suporte com `answer` de referência e `chunk_ids` dos trechos de `corpus_politicas` que a sustentam."""
    return _load("faq_suporte.json")
