"""Relógio falso: o tempo só anda quando o código manda."""

from __future__ import annotations


class FakeClock:
    """Substitui `time.monotonic` e `time.sleep` nos exercícios, sem esperar de verdade."""

    def __init__(self, start: float = 0.0) -> None:
        self._now = float(start)

    def now(self) -> float:
        return self._now

    def sleep(self, seconds: float) -> None:
        """Não espera: apenas avança o relógio."""
        self.advance(seconds)

    def advance(self, seconds: float) -> None:
        if seconds < 0:
            raise ValueError("o tempo não anda para trás")
        self._now += seconds
