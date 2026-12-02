> **Em uma frase:** a busca inicial é rápida e grosseira, então o RAG recupera um conjunto largo de candidatos e um modelo mais caro, que lê a pergunta junto com cada candidato, reordena os melhores (reranking); antes disso, reescrever a pergunta (multi-query, HyDE, decomposição) ajuda a busca a encontrar o que o usuário quis dizer com outras palavras.

## O problema

A busca vetorial e a lexical comparam a consulta a cada documento **separadamente**: o documento vira um vetor sem nunca ter visto a pergunta. Por isso elas trazem o trecho certo para o top-20 com frequência, mas o colocam na 5ª ou na 15ª posição, e você só entrega 3 ao modelo. Há um segundo problema, anterior: o usuário escreve "posso pedir de volta o dinheiro de uma viagem?" e a política diz "reembolso de despesas em viagens a trabalho". A pergunta, do jeito que veio, é uma consulta ruim.

## Como funciona

### Reranking em dois estágios

O primeiro estágio é barato e favorece **recall**: traz 20 a 100 candidatos. O segundo é caro e favorece **precisão**: um *cross-encoder* (um modelo que recebe pergunta e documento juntos e devolve uma nota de relevância) ou um LLM como juiz reordena, e só os 3 a 5 melhores seguem. Como o custo cresce linearmente com o número de candidatos, o limite é uma decisão explícita, e o reranker precisa de um plano B, porque é uma dependência que falha.

O exemplo usa um "reranker" de brinquedo (uma função que compara radicais de palavras da pergunta e do texto lendo os dois juntos), só para mostrar a orquestração:

```python
import re

import numpy as np

from pwai import HashEmbedder
from pwai.data import corpus_politicas, faq_suporte

textos = {c["id"]: f"{c['section']} {c['title']}. {c['text']}" for c in corpus_politicas()}
ids = list(textos)
emb = HashEmbedder()
matriz = emb.embed_many(list(textos.values()))
PARADA = {"qual", "para", "uma", "um", "de", "do", "da", "o", "a", "que", "posso", "como"}


def candidatos(consulta, n=20):
    return [ids[i] for i in np.argsort(-(matriz @ emb.embed(consulta)), kind="stable")[:n]]


def scorer(consulta, texto):
    """Lê consulta e texto juntos: fração dos radicais (5 letras) da consulta presentes no texto."""
    radicais = {w[:5] for w in re.findall(r"\w+", consulta.lower()) if w not in PARADA}
    no_texto = {w[:5] for w in re.findall(r"\w+", texto.lower())}
    return len(radicais & no_texto) / len(radicais)


def rerank(consulta, ids_candidatos, top_n=3):
    try:
        notas = {d: scorer(consulta, textos[d]) for d in ids_candidatos}
    except Exception:
        return ids_candidatos[:top_n]  # o reranker caiu: degrada para a ordem da busca
    return sorted(ids_candidatos, key=lambda d: -notas[d])[:top_n]  # estável: empate mantém a ordem


pergunta = "Como confirmo a identidade de um cliente?"
c = candidatos(pergunta)
print("busca inicial: POL-036 na posição", c.index("POL-036") + 1)  # busca inicial: POL-036 na posição 15
print("após rerank:", rerank(pergunta, c))  # após rerank: ['POL-036', 'POL-035', 'POL-034']

antes = depois = 0
for f in faq_suporte():
    c = candidatos(f["question"])
    antes += c[0] in f["chunk_ids"]
    depois += rerank(f["question"], c, 1)[0] in f["chunk_ids"]
print(f"acerto na 1ª posição: {antes}/30 antes, {depois}/30 depois")
# acerto na 1ª posição: 21/30 antes, 28/30 depois
```

O trecho que explica como confirmar a identidade estava na posição 15 da busca e foi para a 1ª. Em 30 perguntas, o acerto na primeira posição subiu de 21 para 28. Note o que o exemplo **não** corrige: duas perguntas cuja resposta nem chegou ao top-20 continuam erradas. Reranking só reordena o que a busca trouxe; ele não resolve problema de recall.

### Reescrever a pergunta

Três técnicas, todas com um LLM antes da busca:

- **Multi-query**: o modelo gera 3 a 5 variações da pergunta; busca-se com cada uma e unem-se os resultados (o que várias variações encontram sobe).
- **HyDE** (*Hypothetical Document Embeddings*): o modelo escreve uma resposta hipotética, mesmo sem saber; embute-se **essa resposta** para buscar, já que ela se parece mais com um documento do que a pergunta.
- **Decomposição**: "posso reembolsar R$ 800 sozinho e em quanto tempo respondo a um chamado crítico?" são duas perguntas; cada uma vai à busca separadamente, e as evidências são juntadas.

```python
from pwai import Message, ScriptedModel

pergunta = "posso pedir de volta o dinheiro de uma viagem?"
print(candidatos(pergunta, 3))   # ['POL-003', 'POL-042', 'POL-002'] (política de férias: o vocabulário enganou a busca)

modelo = ScriptedModel(["1. reembolso de despesas em viagens a trabalho\n2. prazo para lançar despesas a reembolsar\n3. limite de hospedagem e alimentação em viagem"])
resposta = modelo.chat([Message("user", pergunta)]).message.content
variacoes = [pergunta] + [linha.split(". ", 1)[1] for linha in resposta.split("\n")]

contagem = {}  # id -> [em quantas consultas apareceu, melhor posição]
for v in variacoes:
    for pos, d in enumerate(candidatos(v, 5), start=1):
        achado = contagem.setdefault(d, [0, pos])
        achado[0] += 1
        achado[1] = min(achado[1], pos)
uniao = sorted(contagem, key=lambda d: (-contagem[d][0], contagem[d][1]))
print(uniao[:3])  # ['POL-010', 'POL-008', 'POL-011'] (reembolso, prazo e pagamento)
```

A pergunta original trouxe férias; as variações trouxeram as políticas de reembolso. O modelo aqui é o `ScriptedModel`, com a resposta fixa, porque o que se treina é o tratamento da saída (numeração, linhas vazias, frases de abertura). No sistema real essa limpeza é metade do trabalho.

## Na prática

Comece sem reescrita e sem reranker; meça o recall@k da busca e a posição do trecho certo. Se o trecho está no top-20 mas fora do top-3, falta **reranker**. Se nem aparece no top-50, falta **recall**: reveja chunking, busca híbrida e reescrita. Cada técnica soma uma chamada de modelo (latência e custo): multi-query com 3 variações são 3 buscas e 1 chamada de LLM; um reranker sobre 50 candidatos são 50 pares para pontuar.

**O que só quem pôs em produção sabe:** o reranker é um ponto único de falha e de latência, e o p99 do sistema passa a ser o dele. Ponha timeout, limite de candidatos e queda para a ordem da busca inicial (como no `rerank` acima): uma resposta com ranking pior é melhor que um erro 500. E cuide da reescrita: um LLM que "melhora" a pergunta pode trocar a intenção, então mantenha sempre a **pergunta original** entre as consultas.

## Armadilhas comuns

- **Reranker sobre candidatos demais.** O custo e a latência crescem com cada candidato; limite em 50 ou menos.
- **Reescrever e descartar a pergunta original.** Uma variação ruim derruba o que antes funcionava.
- **Confiar na saída do LLM de reescrita sem limpar.** Numeração, linhas vazias e "Claro! Aqui estão:" viram consultas.
- **Esperar que o reranker conserte recall.** Ele reordena o que recebeu.
- **Sem plano B.** Timeout do reranker vira erro para o usuário.

## Checklist de domínio

- [ ] Você explica a diferença entre recuperar (recall) e reordenar (precisão)
- [ ] Você implementa rerank com limite de candidatos e queda para a ordem original
- [ ] Você aplica multi-query e une os resultados priorizando o que várias consultas acham
- [ ] Você sabe quando usar HyDE e quando decompor a pergunta

## Para ir além

- [Gao et al., Precise Zero-Shot Dense Retrieval without Relevance Labels (HyDE)](https://arxiv.org/abs/2212.10496)
- [Anthropic, Introducing Contextual Retrieval (inclui reranking)](https://www.anthropic.com/news/contextual-retrieval)
- [Guia de retrieval da OpenAI](https://platform.openai.com/docs/guides/retrieval)
