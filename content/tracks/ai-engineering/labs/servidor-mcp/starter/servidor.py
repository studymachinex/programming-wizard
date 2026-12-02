"""Servidor MCP por stdio (arquivos e SQLite somente leitura), só com a biblioteca padrão (laboratório servidor-mcp).

Uso: python servidor.py --raiz <pasta> --db <arquivo.sqlite>

O que falta é o servidor em si: ler uma mensagem JSON por linha do stdin, responder no stdout (e SÓ mensagens do
protocolo: logs vão para o stderr), tratar `initialize`, `ping`, `tools/list` e `tools/call`, devolver os erros
certos e encerrar quando a entrada acabar. Leia o README do laboratório para o contrato completo.
"""

from __future__ import annotations

import argparse
from pathlib import Path


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--raiz", required=True)
    ap.add_argument("--db", required=True)
    args = ap.parse_args()
    raiz, db = Path(args.raiz), Path(args.db)
    raise NotImplementedError("implemente o servidor MCP (veja o README do laboratório)")


if __name__ == "__main__":
    main()
