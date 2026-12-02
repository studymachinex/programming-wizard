"""Agente com ferramentas de arquivos, SQLite e HTTP, com limites (laboratório agente-ferramentas).

Os tipos de dados já estão prontos. Falta o agente: as ferramentas (confinadas a uma pasta, com escrita só em
`saida/`, SQL somente leitura e HTTP só para o serviço do caso) e o laço com os limites. Leia o README do
laboratório para o contrato completo (nomes e parâmetros das ferramentas, motivos de parada).
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

from pwai import ChatModel


@dataclass
class Limites:
    max_passos: int = 8
    max_tokens: int = 12000
    max_tempo_s: float = 600.0
    max_repeticoes: int = 3


@dataclass
class Ambiente:
    pasta: Path  # raiz de trabalho do caso: leitura em qualquer lugar dela, escrita só em `saida/`
    banco: Path  # arquivo SQLite
    url: str  # base do serviço HTTP, por exemplo http://127.0.0.1:8123


@dataclass
class Execucao:
    resposta: str | None
    motivo: str  # concluido | max_passos | max_tokens | max_tempo | repeticao
    passos: int = 0
    tokens: int = 0


def executar_agente(modelo: ChatModel, tarefa: str, ambiente: Ambiente, limites: Limites | None = None) -> Execucao:
    raise NotImplementedError("implemente executar_agente (veja o README do laboratório)")
