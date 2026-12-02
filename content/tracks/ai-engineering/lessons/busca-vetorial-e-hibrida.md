> **Em uma frase:** a busca vetorial compara significados (a pergunta e cada chunk viram vetores e o mais próximo vence), a lexical compara palavras, e a fusão das duas por posição (RRF) cobre o que cada uma erra sozinha, desde que o filtro de metadados seja aplicado antes do top-k.

## O problema

"Dinheiro de volta de uma despesa" e "reembolso de despesas" não compartilham palavras suficientes para o BM25 acertar, mas um modelo de embedding as coloca perto uma da outra. Por outro lado, o mesmo modelo que acerta a paráfrase trata `ERR-4021` e `ERR-4012` como quase iguais. Nenhuma das duas buscas serve sozinha, e a pergunta de engenharia é como combiná-las sem somar números de escalas diferentes.

## Como funciona

### Embeddings e cosseno

Um modelo de embedding transforma um texto em um vetor (centenas ou milhares de números) de modo que textos de sentido parecido fiquem próximos. A medida de proximidade padrão é o **cosseno**; com vetores de norma 1, ele é o produto escalar, e a busca exata vira **uma multiplicação de matriz** (`matriz @ consulta`) seguida de um top-k. Alguns pontos práticos: o vetor da consulta e o dos documentos têm de vir do **mesmo modelo**; alguns modelos pedem prefixos diferentes para consulta e documento; e o texto que você embute (com título e caminho de seção, ou sem) muda o resultado. Trocar de modelo exige reembutir tudo.

Aqui o `HashEmbedder` da `pwai` faz esse papel, aproximando textos que compartilham palavras e pedaços de palavras (não é semântico de verdade, mas o mecanismo é idêntico).

### Fusão por posição

O BM25 devolve `7,52`; o cosseno, `0,31`. Somar é deixar o BM25 mandar sem decisão consciente. O **Reciprocal Rank Fusion** descarta os scores e usa só a posição: cada lista dá `1 / (k + posição)` a cada documento (com `k = 60` no artigo original), e as contribuições se somam. Quem aparece bem nas duas listas sobe.

```python
import math
import re
import unicodedata
from collections import Counter

import numpy as np

from pwai import HashEmbedder
from pwai.data import corpus_politicas, faq_suporte

textos = {c["id"]: f"{c['section']} {c['title']}. {c['text']}" for c in corpus_politicas()}
ids = list(textos)


def tokens(t):
    base = unicodedata.normalize("NFKD", t.lower())
    return re.findall(r"\w+", "".join(c for c in base if not unicodedata.combining(c)))


toks = {i: tokens(t) for i, t in textos.items()}
df = Counter(w for t in toks.values() for w in set(t))
avgdl = sum(map(len, toks.values())) / len(toks)


def lexical(consulta, k=10):  # BM25 resumido: k1=1.5, b=0.75
    scores = {}
    for i, t in toks.items():
        tf = Counter(t)
        s = sum(
            math.log(1 + (len(toks) - df[w] + 0.5) / (df[w] + 0.5)) * tf[w] * 2.5 / (tf[w] + 1.5 * (0.25 + 0.75 * len(t) / avgdl))
            for w in set(tokens(consulta)) if w in tf
        )
        if s > 0:
            scores[i] = s
    return [i for i, _ in sorted(scores.items(), key=lambda p: (-p[1], p[0]))[:k]]


emb = HashEmbedder()
matriz = emb.embed_many(list(textos.values()))


def vetorial(consulta, k=10):
    return [ids[i] for i in np.argsort(-(matriz @ emb.embed(consulta)), kind="stable")[:k]]


def rrf(*rankings, k=60):
    scores = {}
    for ranking in rankings:
        for pos, doc in enumerate(ranking, start=1):
            scores[doc] = scores.get(doc, 0.0) + 1 / (k + pos)
    return [d for d, _ in sorted(scores.items(), key=lambda p: (-p[1], p[0]))]


def acertos(buscar, n):
    return sum(bool(set(buscar(f["question"])[:n]) & set(f["chunk_ids"])) for f in faq_suporte())


for n in (3, 10):
    print(f"top-{n} de 30 perguntas | lexical: {acertos(lexical, n)} | vetorial: {acertos(vetorial, n)} | híbrido: {acertos(lambda q: rrf(lexical(q), vetorial(q)), n)}")
# top-3 de 30 perguntas | lexical: 27 | vetorial: 25 | híbrido: 25
# top-10 de 30 perguntas | lexical: 28 | vetorial: 27 | híbrido: 30
```

Leia o resultado com honestidade: no top-3 o híbrido **não** ganha do lexical neste corpus pequeno; no top-10 ele chega às 30 perguntas, porque cada busca erra perguntas diferentes (no top-3, o lexical perde "posso clonar o repositório no meu celular pessoal?" e o vetorial perde "suspeitei de um vazamento"). A fusão é mais valiosa como **gerador de candidatos** para um reranker (aula 5) do que como ranking final. Meça no seu corpus antes de decidir.

### Filtros: antes ou depois do top-k

Quase toda consulta real tem filtro: só a seção "Compras", só o tenant do usuário, só a versão em vigor. Aplicado **depois** do top-N, o filtro pode esvaziar o resultado, porque o top-N pode não conter nenhum item permitido:

```python
# (continua o bloco anterior: usa `matriz`, `emb` e `ids`)
def buscar(consulta, secao, k=3, candidatos=10, modo="pre"):
    scores = matriz @ emb.embed(consulta)
    ordem = list(np.argsort(-scores, kind="stable"))
    if modo == "pos":
        ordem = ordem[:candidatos]
    return [ids[i] for i in ordem if corpus_politicas()[i]["section"] == secao][:k]


pergunta = "Quantos dias de férias posso vender?"
print("pós-filtro:", buscar(pergunta, "Compras", modo="pos"))   # pós-filtro: ['POL-032']
print("pré-filtro:", buscar(pergunta, "Compras", modo="pre"))   # pré-filtro: ['POL-032', 'POL-030', 'POL-031']
```

Pedimos três e recebemos um: o filtro descartou nove dos dez candidatos. Com um filtro mais seletivo, o resultado seria **vazio** mesmo havendo documentos válidos. Bancos de dados vetoriais tratam disso com pré-filtragem ou com índices que filtram durante a busca; a aula de operação do módulo 11 detalha.

## Na prática

Rode as duas buscas em paralelo, funda com RRF (opcionalmente com pesos por fonte), aplique filtros **antes** e entregue de 20 a 50 candidatos ao reranker. Para diversidade, o **MMR** escolhe resultados equilibrando relevância e novidade, o que evita cinco cópias do mesmo parágrafo. Registre a origem de cada candidato (lexical, vetorial, ambos): quando o híbrido erra, é a primeira coisa que você vai querer ver.

**O que só quem pôs em produção sabe:** trocar o modelo de embedding invalida o índice inteiro, e a migração acontece com o sistema no ar. A prática é indexar a versão nova ao lado da antiga (dupla escrita), comparar a qualidade nas mesmas perguntas e só então virar a chave. Guarde junto de cada vetor o nome e a versão do modelo que o gerou.

## Armadilhas comuns

- **Misturar vetores de modelos diferentes** no mesmo índice: os cossenos não significam nada.
- **Somar scores de buscas diferentes.** Use fusão por posição ou normalize com cuidado.
- **Filtro depois do top-k.** O top-k esvazia justamente quando o filtro é mais importante.
- **Confiar em "similar".** Cosseno alto não prova que o trecho responde à pergunta; "7 dias" e "30 dias" ficam coladas.
- **Não medir.** Híbrido nem sempre ganha em todo k; só um conjunto de avaliação diz onde ele ajuda.

## Checklist de domínio

- [ ] Você faz busca exata por cosseno com uma multiplicação de matriz e um top-k
- [ ] Você funde duas listas com RRF e explica por que não soma scores
- [ ] Você aplica filtro de metadados antes do top-k e mostra o que acontece quando é depois
- [ ] Você descreve como migrar de modelo de embedding sem derrubar a busca

## Para ir além

- [Cormack, Clarke e Buettcher, Reciprocal Rank Fusion outperforms Condorcet and individual rank learning methods](https://dl.acm.org/doi/10.1145/1571941.1572114)
- [Elasticsearch: Reciprocal Rank Fusion](https://www.elastic.co/guide/en/elasticsearch/reference/current/rrf.html)
- [pgvector: busca vetorial no PostgreSQL](https://github.com/pgvector/pgvector)
- [Carbonell e Goldstein, The Use of MMR, Diversity-Based Reranking](https://dl.acm.org/doi/10.1145/290941.291025)
