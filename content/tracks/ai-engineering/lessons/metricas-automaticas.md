> **Em uma frase:** métricas automáticas (exatas, de sobreposição, estruturadas e de retrieval) são o primeiro nível do eval: baratas, estáveis e depuráveis, e devem medir tudo que uma regra consegue medir antes de você pagar por um juiz LLM.

## O problema

Cada chamada a um juiz LLM custa dinheiro, demora e adiciona ruído. Boa parte do que um sistema precisa acertar é verificável por código: o JSON é válido? O valor extraído é o do documento? O trecho certo apareceu entre os cinco recuperados? Misturar tudo num "dê uma nota de 1 a 5" joga fora a parte barata e estável do eval e torna cada regressão difícil de explicar. A regra de ouro: **use a métrica mais simples que mede o critério**, e reserve o juiz para o que sobra.

## Como funciona

| Família | Exemplos | Boa para | Cuidado |
|---|---|---|---|
| Exata | exact match, regex, JSON válido contra o schema | fatos curtos, formato | rígida com paráfrase |
| Sobreposição | F1 de tokens, ROUGE, BLEU | respostas curtas e resumos | premia repetição e ignora sentido |
| Estruturada | precisão e revocação **por campo** | extração de dados | média global esconde o campo ruim |
| Retrieval | recall@k, MRR, nDCG@k | a busca de um RAG | mede o ranking, não a resposta |

### Normalizar antes de comparar

"30 dias." e "São 30 dias" são a mesma resposta. Sem normalização (minúsculas, sem acento, sem pontuação, sem artigos) o exact match reprova respostas corretas, e o time perde a confiança no número. O F1 de tokens relaxa a exigência: compara as palavras como **multiconjunto** (cada palavra conta até o mínimo de ocorrências dos dois lados). Por conjunto, "sim sim sim" contra "sim" daria F1 de 100%.

```python
import re
import unicodedata
from collections import Counter

ARTIGOS = {"o", "a", "os", "as", "um", "uma"}


def normalizar(texto):
    sem_acento = "".join(c for c in unicodedata.normalize("NFKD", texto.lower()) if not unicodedata.combining(c))
    return [p for p in re.sub(r"[^a-z0-9]+", " ", sem_acento).split() if p not in ARTIGOS]


def f1_tokens(previsto, referencia):
    p, r = normalizar(previsto), normalizar(referencia)
    comum = sum((Counter(p) & Counter(r)).values())
    if comum == 0:
        return 0.0
    precisao, revocacao = comum / len(p), comum / len(r)
    return 2 * precisao * revocacao / (precisao + revocacao)


print(normalizar("O prazo é de 30 dias.") == normalizar("prazo e de 30 dias"))
print(round(f1_tokens("30 dias corridos", "30 dias"), 2))
print(round(f1_tokens("sim sim sim", "sim"), 2))
# True
# 0.8
# 0.5
```

### Métricas de retrieval

Em RAG, a pergunta "o modelo errou?" tem duas metades: o trecho certo chegou ao prompt? E, chegando, o modelo o usou? Meça a primeira com o ranking da busca e a referência de **quais trechos sustentam cada pergunta**:

- **recall@k:** que fração dos trechos relevantes está nos `k` primeiros. É a métrica que diz se o contexto **pode** conter a resposta.
- **MRR:** média de `1/posição` do primeiro relevante. Importa quando o topo pesa mais (o modelo lê mal o meio de um contexto longo).
- **nDCG@k:** com graus de relevância e desconto por posição (`1/log2(posição+1)`). Use quando há trechos mais e menos úteis.

```python
import numpy as np
from pwai import HashEmbedder
from pwai.data import corpus_politicas, faq_suporte

corpus, faq = corpus_politicas(), faq_suporte()
emb = HashEmbedder()
matriz = emb.embed_many([f"{c['title']} {c['section']} {c['text']}" for c in corpus])


def buscar(pergunta, k):
    ordem = np.argsort(-(matriz @ emb.embed(pergunta)), kind="stable")[:k]
    return [corpus[i]["id"] for i in ordem]


k, rec, mrr, falhas = 3, [], [], []
for item in faq:
    ranking = buscar(item["question"], k)
    achados = [c for c in item["chunk_ids"] if c in ranking]
    rec.append(len(achados) / len(item["chunk_ids"]))
    mrr.append(max((1 / (ranking.index(c) + 1) for c in achados), default=0.0))
    if len(achados) < len(item["chunk_ids"]):
        falhas.append(item["id"])
print(f"recall@{k} = {np.mean(rec):.3f}  MRR = {np.mean(mrr):.3f}  falhas = {len(falhas)}")
print(falhas)
# recall@3 = 0.817  MRR = 0.767  falhas = 6
# ['FAQ-008', 'FAQ-016', 'FAQ-019', 'FAQ-023', 'FAQ-025', 'FAQ-029']
```

O número médio (0,82) diz pouco; a **lista das 6 perguntas que falharam** é o que o time abre no editor e investiga. Aqui o retriever é um embedding por hashing, só para o exemplo: a mesma função de avaliação serve para BM25, vetorial ou híbrido.

## Na prática

Monte o eval em camadas, do mais barato ao mais caro: checagens de formato e schema em todo caso, métricas de campo e de retrieval onde há referência, regras de negócio (nenhum valor acima do teto, toda resposta com citação) e só então o juiz LLM nos critérios subjetivos. Na extração estruturada, reporte precisão e revocação **por campo** e separe dois erros: **omissão** (o campo existia e saiu vazio) e **alucinação** (o campo não existia e o modelo inventou um valor). A segunda é, em geral, a mais cara.

**Detalhe de produção:** ROUGE e BLEU foram feitos para tradução e resumo com referências múltiplas, e em respostas de assistente premiam o que se parece com o gabarito, não o que está certo. Uma resposta correta e bem parafraseada pontua mal; uma resposta errada que repete a pergunta pontua bem. Use sobreposição em respostas curtas e fatuais, onde a referência é de fato única, e nunca como única métrica de qualidade.

## Armadilhas comuns

- **Comparar sem normalizar.** Acentos e pontuação viram "regressões" que não existem.
- **F1 por conjunto.** Repetição de palavras infla a nota.
- **Média global de extração.** Um campo com 40% some atrás de dez campos com 100%.
- **Contar duplicata de trecho no ranking.** O mesmo id repetido não pode inflar recall nem nDCG.
- **Avaliar só a resposta final de um RAG.** Você não sabe se falhou a busca ou a geração.

## Checklist de domínio

- [ ] Você sabe escolher entre exact match, F1, métrica por campo e métricas de retrieval
- [ ] Você normaliza o texto antes de comparar e usa multiconjunto no F1
- [ ] Você calcula recall@k, MRR e nDCG@k e lista as perguntas que falham
- [ ] Você separa omissão de alucinação na extração estruturada

## Para ir além

- [scikit-learn: métricas de classificação (precisão, revocação, F1)](https://scikit-learn.org/stable/modules/model_evaluation.html#classification-metrics)
- [scikit-learn: ndcg_score](https://scikit-learn.org/stable/modules/generated/sklearn.metrics.ndcg_score.html)
- [Hugging Face: biblioteca Evaluate](https://huggingface.co/docs/evaluate/index)
