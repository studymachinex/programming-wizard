"""Ponto de entrada usado por `scripts/lab.mjs`.

    python -m pwlab.cli avaliar <pasta-do-lab> <pasta-do-codigo> [--saida arquivo.json]
    python -m pwlab.cli avaliar <pasta-do-lab> <pasta-do-codigo> --selftest [--minimo 0.99 | --maximo 0.5]

Sem `--selftest`, usa o Ollama de `OLLAMA_URL`/`OLLAMA_MODEL` e grava o resultado em `--saida`. Com `--selftest`,
sobe o servidor falso com o `roteiro_falso` do laboratório, confere a nota contra o limite e nunca grava nada.
"""

from __future__ import annotations

import argparse
import importlib.util
import sys
from pathlib import Path

from .eval import carregar_casos
from .fake_server import FakeOllama
from .ollama import OllamaModel, consultar_servidor


def _carregar_avaliador(pasta_lab: Path):
    spec = importlib.util.spec_from_file_location("avaliador_do_lab", pasta_lab / "avaliar.py")
    modulo = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = modulo
    spec.loader.exec_module(modulo)
    return modulo


def _selftest(av, pasta_lab: Path, codigo: Path, minimo: float | None, maximo: float | None) -> int:
    casos = carregar_casos(pasta_lab / "casos.jsonl")
    # Gancho opcional: `servidor_falso(casos)` devolve argumentos extras do FakeOllama (embed, modelos, modelos_embed).
    extras = av.servidor_falso(casos) if hasattr(av, "servidor_falso") else {}
    with FakeOllama(chat=av.roteiro_falso(casos), **extras) as srv:
        modelo = OllamaModel("fake:selftest", base_url=srv.url, timeout=30)
        rel = av.avaliar(codigo, modelo)
        rel.servidor_falso = True
        rel.imprimir()
    if minimo is not None and rel.nota < minimo:
        print(f"\nFALHOU: nota {rel.nota:.3f} abaixo do mínimo esperado {minimo}", file=sys.stderr)
        return 1
    if maximo is not None and rel.nota > maximo:
        print(f"\nFALHOU: nota {rel.nota:.3f} acima do máximo esperado {maximo} (o starter não pode passar)", file=sys.stderr)
        return 1
    return 0


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="pwlab.cli")
    sub = ap.add_subparsers(dest="cmd", required=True)
    a = sub.add_parser("avaliar")
    a.add_argument("lab")
    a.add_argument("codigo")
    a.add_argument("--saida")
    a.add_argument("--selftest", action="store_true")
    a.add_argument("--minimo", type=float)
    a.add_argument("--maximo", type=float)
    args = ap.parse_args(argv)

    pasta_lab, codigo = Path(args.lab), Path(args.codigo)
    av = _carregar_avaliador(pasta_lab)
    if args.selftest:
        return _selftest(av, pasta_lab, codigo, args.minimo, args.maximo)

    modelo = OllamaModel()
    info = consultar_servidor(modelo.base_url)
    if getattr(av, "AQUECER_MODELO_PADRAO", True):
        print("carregando o modelo...", flush=True)
        modelo.aquecer()
    rel = av.avaliar(codigo, modelo)
    rel.versao_servidor = info["versao"]
    rel.servidor_falso = "pwlab-fake" in info["versao"]
    rel.imprimir()
    if args.saida:
        rel.salvar(args.saida)
        print(f"\nResultado gravado em {args.saida}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
