"""Compara base (com o melhor prompt) e ajustado na VALIDAÇÃO, com as suas `comparar` e `concluir` (PRONTO).

    npm run lab -- qlora-tarefa-estreita --rodar comparar.py

Use este arquivo para decidir hiperparâmetros e prompts: ele olha a validação, nunca o teste. O teste só é
tocado por `npm run lab:avaliar`, uma vez que você já decidiu. Escolher configurações pela nota do teste é
treinar no teste.
"""

from __future__ import annotations

import json
import os
from pathlib import Path

from pwai import Message
from pwlab import OllamaModel

import solucao
import tarefa
from apoio_treino import NOME_AJUSTADO_OLLAMA, NOME_BASE_OLLAMA

url = os.environ.get("OLLAMA_URL")


def perguntar(modelo: OllamaModel, mensagens: list[dict[str, str]]) -> str:
    return modelo.chat([Message(m["role"], m["content"]) for m in mensagens], max_tokens=60).message.content


base = OllamaModel(NOME_BASE_OLLAMA, base_url=url, timeout=300)
ajustado = OllamaModel(NOME_AJUSTADO_OLLAMA, base_url=url, timeout=300)
validacao = tarefa.ler_jsonl(Path("saida") / "dados" / "validacao.jsonl")
gabarito = [e["rotulo"] for e in validacao]
print(f"validação: {len(validacao)} chamados (base com o prompt completo; ajustado com o prompt curto)")
saidas_base = [perguntar(base, tarefa.mensagens_base(e["texto"])) for e in validacao]
saidas_aj = [perguntar(ajustado, tarefa.mensagens_ajustado(e["texto"])) for e in validacao]
comp = solucao.comparar(gabarito, saidas_base, saidas_aj)

regrediu = 0
for pergunta, aceitas in tarefa.PERGUNTAS_GERAIS:
    regrediu += int(tarefa.acerta_geral(perguntar(base, [{"role": "user", "content": pergunta}]), aceitas) and not tarefa.acerta_geral(perguntar(ajustado, [{"role": "user", "content": pergunta}]), aceitas))
regressao = {"n": len(tarefa.PERGUNTAS_GERAIS), "regrediu": regrediu}
print(json.dumps(comp, ensure_ascii=False, indent=2))
print(f"regressão: {regrediu} de {regressao['n']} perguntas gerais pioraram")
print(solucao.concluir(comp, regressao)["texto"])
erros = [(e, s) for e, s in zip(validacao, saidas_aj) if tarefa.extrair_rotulo(s) != e["rotulo"]]
print(f"\nO ajustado erra {len(erros)} casos da validação; os 5 primeiros:")
for e, s in erros[:5]:
    print(f"- {e['texto']}\n  esperado {e['rotulo']} | ajustado {s.strip()!r}")
