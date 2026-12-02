"""Roda o seu `Rag` nas 12 perguntas de ajuste (`ajuste.jsonl`), que NÃO são as do avaliador.

Uso (pela raiz do projeto): npm run lab -- rag-politicas --rodar experimentar.py
Use estas perguntas para decidir prompt, k e fusão; as de avaliação ficam escondidas de propósito.
"""

import json
import re
import unicodedata
from pathlib import Path

from pwai.data import corpus_politicas
from pwlab import OllamaEmbedder, OllamaModel
from solucao import Rag


def norm(t: str) -> str:
    s = "".join(c for c in unicodedata.normalize("NFKD", t.lower()) if not unicodedata.combining(c))
    return re.sub(r"\s+", " ", re.sub(r"(?<=\d)\.(?=\d{3}\b)", "", s)).strip()


modelo = OllamaModel()
embedder = OllamaEmbedder()
corpus = corpus_politicas()
print(f"modelo: {modelo.model} | embeddings: {embedder.model}\n")
rag = Rag(corpus, embedder)

linhas = [json.loads(l) for l in Path(__file__).with_name("ajuste.jsonl").read_text(encoding="utf-8").splitlines() if l.strip()]
recall = []
for caso in linhas:
    pergunta, ref = caso["entrada"]["pergunta"], caso["referencia"]
    topo = rag.buscar(pergunta, 5)
    resp = rag.responder(modelo, pergunta)
    if ref.get("nao_sei"):
        ok = "recusou, certo" if not resp.sabe else "RESPONDEU uma pergunta sem resposta"
    else:
        achou = [g for g in ref["chunk_ids"] if g in topo]
        recall.append(len(achou) / len(ref["chunk_ids"]))
        texto = norm(resp.resposta)
        fatos = sum(any(v in texto for v in g) for g in ref["fatos"])
        ok = f"recall@5 {recall[-1]:.2f}, fatos {fatos}/{len(ref['fatos'])}, citou {resp.citacoes}"
    print(f"[{caso['fatia']}] {pergunta}\n  top-5: {topo}\n  {ok}\n  resposta: {resp.resposta}\n")
if recall:
    print(f"recall@5 médio nas perguntas com resposta: {sum(recall) / len(recall):.2f}")
