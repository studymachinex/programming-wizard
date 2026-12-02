"""conftest dos exercícios Python: copiado como `conftest.py` para o diretório de cada execução.

- bloqueia a rede (os exercícios são determinísticos e rodam offline);
- fixa as sementes de `random` e `numpy.random` antes de cada teste;
- grava os resultados em JSON Lines (um evento por linha, no arquivo de `PW_RESULTS_FILE`), de forma
  incremental: se um teste estourar o tempo e o pytest-timeout encerrar o processo, o que já rodou fica salvo;
- traduz falhas para mensagens curtas em português ("esperado X, obtido Y").

Convenção dos testes: `assert funcao(entrada) == esperado` (o valor obtido fica à esquerda).
"""

from __future__ import annotations

import json
import os
import random
import re
import socket
import time

import pytest

_RESULTS = os.environ.get("PW_RESULTS_FILE")
_NO_NET = "rede desligada nos exercícios"


# --------------------------------------------------------------------------- rede desligada
def _blocked(*_args, **_kwargs):
    raise RuntimeError(_NO_NET)


_connect_original = socket.socket.connect
_socketpair_original = socket.socketpair

socket.socket.connect = _blocked  # type: ignore[method-assign]
socket.socket.connect_ex = _blocked  # type: ignore[method-assign]
socket.create_connection = _blocked
socket.getaddrinfo = _blocked
socket.gethostbyname = _blocked
socket.gethostbyname_ex = _blocked


def _socketpair(*args, **kwargs):
    """O laço de eventos do asyncio cria um par de sockets locais; no Windows isso usa `connect` em loopback.

    Libera o `connect` só durante a criação do par, que não toca a rede.
    """
    socket.socket.connect = _connect_original  # type: ignore[method-assign]
    try:
        return _socketpair_original(*args, **kwargs)
    finally:
        socket.socket.connect = _blocked  # type: ignore[method-assign]


socket.socketpair = _socketpair


# --------------------------------------------------------------------------- sementes
@pytest.fixture(autouse=True)
def _sementes_fixas():
    random.seed(0)
    try:
        import numpy as np

        np.random.seed(0)
    except ImportError:  # pragma: no cover
        pass
    yield


# --------------------------------------------------------------------------- mensagens
def _short(value: object, limit: int = 300) -> str:
    text = repr(value)
    return text if len(text) <= limit else text[: limit - 3] + "..."


def pytest_assertrepr_compare(config, op, left, right):
    if op != "==":
        return None
    lines = [f"esperado {_short(right)}, obtido {_short(left)}"]
    try:
        from _pytest.assertion import util

        detail = util.assertrepr_compare(config, op, left, right)
        if detail:
            lines.extend(detail[1:])
    except Exception:  # noqa: BLE001
        pass
    return lines


def _emit(event: dict) -> None:
    if not _RESULTS:
        return
    with open(_RESULTS, "a", encoding="utf-8") as fh:
        fh.write(json.dumps(event, ensure_ascii=False) + "\n")
        fh.flush()


def _solution_line(longrepr) -> int | None:
    chain = getattr(getattr(longrepr, "reprtraceback", None), "reprentries", None) or []
    line = None
    for entry in chain:
        loc = getattr(entry, "reprfileloc", None)
        if loc is not None and str(loc.path).replace("\\", "/").endswith("solution.py"):
            line = loc.lineno + 1
    return line


def _e_lines(text: str, limit: int = 1500) -> str:
    out = []
    for raw in text.splitlines():
        m = re.match(r"^E\s{0,3}(.*)$", raw)
        if m:
            out.append(m.group(1).rstrip())
    msg = "\n".join(out).strip()
    msg = re.sub(r"^AssertionError: ", "", msg)
    msg = re.sub(r"^assert (esperado )", r"\1", msg)
    return msg[:limit] + ("..." if len(msg) > limit else "")


def _failure_message(report) -> str:
    text = getattr(report, "longreprtext", "") or str(report.longrepr)
    msg = _e_lines(text) or "o teste falhou"
    line = _solution_line(report.longrepr)
    return f"{msg}\n(solution.py, linha {line})" if line else msg


def _collect_message(report) -> str:
    text = getattr(report, "longreprtext", "") or str(report.longrepr)
    m = re.search(r"cannot import name '([^']+)' from 'solution'", text)
    if m:
        return f"Seu solution.py não define `{m.group(1)}`. Confira o nome exato pedido no enunciado (não apague nem renomeie)."
    m = re.search(r"No module named '([^']+)'", text)
    if m:
        return f"O módulo `{m.group(1)}` não está disponível nos exercícios. Use a biblioteca padrão, numpy, pandas, scipy, scikit-learn, pydantic ou pwai."
    msg = _e_lines(text) or "erro ao carregar o código"
    line = _solution_line(report.longrepr)
    return f"{msg}\n(solution.py, linha {line})" if line else msg


def _display(item) -> str:
    doc = (getattr(getattr(item, "function", None), "__doc__", None) or "").strip()
    if doc:
        return doc.splitlines()[0].strip()
    name = item.name[5:] if item.name.startswith("test_") else item.name
    return name.replace("_", " ")


# --------------------------------------------------------------------------- hooks de resultado
def pytest_collection_finish(session):
    _emit({"type": "plan", "tests": [{"name": it.name, "display": _display(it)} for it in session.items]})


def pytest_runtest_logstart(nodeid, location):
    _emit({"type": "start", "name": nodeid.split("::", 1)[-1], "t": time.time()})


_items: dict[str, str] = {}


def pytest_itemcollected(item):
    _items[item.nodeid] = _display(item)


_acc: dict[str, dict] = {}


def pytest_runtest_logreport(report):
    name = report.nodeid.split("::", 1)[-1]
    acc = _acc.setdefault(name, {"ms": 0.0, "status": "passed", "message": None, "output": ""})
    acc["ms"] += report.duration * 1000
    if report.when == "call" or report.failed or (report.when == "setup" and report.skipped):
        out = report.capstdout or ""
        if out:
            acc["output"] = out[:4096]
    if report.failed:
        acc["status"] = "error" if report.when != "call" else "failed"
        acc["message"] = _failure_message(report)
    elif report.skipped and acc["status"] == "passed":
        acc["status"] = "error"
        acc["message"] = "teste ignorado (skip)"
    if report.when == "teardown":
        _emit({"type": "result", "name": name, "display": _items.get(report.nodeid, name), "status": acc["status"],
               "ms": round(acc["ms"]), "message": acc["message"], "output": acc["output"]})


def pytest_collectreport(report):
    if report.failed:
        _emit({"type": "collect_error", "message": _collect_message(report), "line": _solution_line(report.longrepr)})
