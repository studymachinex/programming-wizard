"""Mede o seu juiz no conjunto de CALIBRAÇÃO (`calibracao.jsonl`), que NÃO é o conjunto de teste do avaliador.

Uso (pela raiz do projeto): npm run lab -- juiz-calibrado --rodar experimentar.py
Mostra a concordância bruta, o kappa, a matriz de confusão e cada desacordo com a justificativa do juiz.
Itere a rubrica aqui; o conjunto de teste só é lido quando você roda `npm run lab:avaliar`.
"""

import json
from collections import Counter
from pathlib import Path

from pwlab import OllamaModel
from solucao import julgar


def kappa(ref: list[str], obtido: list[str]) -> float:
    n = len(ref)
    po = sum(a == b for a, b in zip(ref, obtido)) / n
    cr, co = Counter(ref), Counter(obtido)
    pe = sum(cr[c] / n * co[c] / n for c in cr.keys() | co.keys())
    return (po - pe) / (1 - pe) if pe < 1 else 0.0


modelo = OllamaModel()
print(f"modelo: {modelo.model}\n")
casos = [json.loads(l) for l in Path(__file__).with_name("calibracao.jsonl").read_text(encoding="utf-8").splitlines() if l.strip()]
ref, obtido = [], []
for c in casos:
    e = c["entrada"]
    try:
        v = julgar(modelo, e["pergunta"], e["evidencia"], e["resposta"])
        previsto, porque = ("aprovada" if v.aprovada else "reprovada"), v.justificativa
    except Exception as ex:
        previsto, porque = "erro", f"{type(ex).__name__}: {ex}"
    ref.append(c["referencia"]["veredito"])
    obtido.append(previsto)
    if previsto != ref[-1]:
        print(f"[{c['id']} {c['fatia']}] referência: {ref[-1]} ({c['referencia']['motivo']}) | juiz: {previsto}\n  pergunta: {e['pergunta']}\n  resposta: {e['resposta']}\n  juiz disse: {porque}\n")

conf = Counter(zip(ref, obtido))
print("matriz (linha = referência, coluna = juiz):")
for r in ("aprovada", "reprovada"):
    print(f"  {r:<10} aprovada {conf[(r, 'aprovada')]:>3}   reprovada {conf[(r, 'reprovada')]:>3}   erro {conf[(r, 'erro')]:>3}")
print(f"\nconcordância bruta {sum(a == b for a, b in zip(ref, obtido)) / len(ref):.2f} | kappa {kappa(ref, obtido):.2f}")
