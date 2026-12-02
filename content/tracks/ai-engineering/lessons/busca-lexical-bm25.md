> **Em uma frase:** a busca lexical encontra documentos pelas palavras que eles contêm; o BM25 pontua cada documento somando, para cada termo da consulta, o quanto ele é raro (IDF), com retorno decrescente para repetições (`k1`) e penalidade para documentos longos (`b`), e continua sendo o primeiro candidato em qualquer RAG sério.

## O problema

Embeddings capturam significado, mas "significado próximo" é exatamente o que atrapalha quando o usuário procura **o código de erro `ERR-4021`**, o número do artigo, o nome de um produto ou a sigla interna. O vetor mistura esse termo com vizinhos plausíveis. A busca lexical faz o contrário: só devolve documentos que **contêm** os termos, e pesa mais os termos raros. É o que o Lucene, o Elasticsearch e o OpenSearch fazem por baixo, e o algoritmo é o **BM25** (Okapi BM25).

## Como funciona

### Índice invertido

Em vez de varrer todos os documentos a cada consulta, o índice guarda, para cada termo, a lista de documentos onde ele aparece e com que frequência (`termo -> {doc: tf}`). Uma consulta com três termos toca apenas as três listas. O custo cresce com o número de documentos **que contêm** o termo, não com o tamanho do corpus.

### A fórmula, em três ideias

Para cada termo `t` da consulta e documento `d`:

`parcela = idf(t) * tf * (k1 + 1) / (tf + k1 * (1 - b + b * |d| / avgdl))`

- **IDF** (`ln(1 + (N - df + 0,5) / (df + 0,5))`): um termo presente em quase todos os documentos ("de", "o") vale quase nada; um termo raro ("hospedagem") vale muito.
- **Saturação de `k1`**: a 10ª repetição de uma palavra não deixa o documento 10 vezes mais relevante.
- **Normalização `b`**: um documento longo tem mais chances de conter o termo por acaso, então é penalizado em relação ao tamanho médio (`avgdl`).

```python
import math
import re
import unicodedata
from collections import Counter

from pwai.data import corpus_politicas


def tokens(texto):
    base = unicodedata.normalize("NFKD", texto.lower())
    return re.findall(r"\w+", "".join(c for c in base if not unicodedata.combining(c)))


class Bm25:
    def __init__(self, docs, k1=1.5, b=0.75):
        self.k1, self.b = k1, b
        self.tf = {}                      # índice invertido: termo -> {doc: frequência}
        self.tam = {}
        for doc_id, texto in docs.items():
            toks = tokens(texto)
            self.tam[doc_id] = len(toks)
            for termo, n in Counter(toks).items():
                self.tf.setdefault(termo, {})[doc_id] = n
        self.n = len(docs)
        self.avgdl = sum(self.tam.values()) / self.n

    def idf(self, termo):
        df = len(self.tf.get(termo, {}))
        return math.log(1 + (self.n - df + 0.5) / (df + 0.5))

    def buscar(self, consulta, k=3):
        scores = {}
        for termo in set(tokens(consulta)):
            for doc_id, tf in self.tf.get(termo, {}).items():
                norma = 1 - self.b + self.b * self.tam[doc_id] / self.avgdl
                parcela = self.idf(termo) * tf * (self.k1 + 1) / (tf + self.k1 * norma)
                scores[doc_id] = scores.get(doc_id, 0.0) + parcela
        return sorted(scores.items(), key=lambda par: (-par[1], par[0]))[:k]


docs = {c["id"]: f"{c['section']} {c['title']}. {c['text']}" for c in corpus_politicas()}
bm25 = Bm25(docs)
for consulta in ["limite de hospedagem", "prazo para lançar reembolso", "dinheiro de volta de despesa"]:
    print(consulta, "->", [(d, round(s, 2)) for d, s in bm25.buscar(consulta)])
print("idf de 'hospedagem':", round(bm25.idf("hospedagem"), 2), "| idf de 'de':", round(bm25.idf("de"), 2))
# limite de hospedagem -> [('POL-014', 7.52), ('POL-010', 2.79), ('POL-029', 2.75)]
# prazo para lançar reembolso -> [('POL-008', 6.31), ('POL-009', 2.83), ('POL-033', 2.5)]
# dinheiro de volta de despesa -> [('POL-037', 0.26), ('POL-006', 0.25), ('POL-018', 0.25)]
# idf de 'hospedagem': 3.36 | idf de 'de': 0.14
```

As duas primeiras consultas acertam com folga: `POL-014` (hospedagem) tem 7,52 contra 2,79 do segundo. A terceira é o limite do método: o usuário escreveu "dinheiro de volta de despesa", a política diz "reembolso de despesas", e sobraram só "de" e um plural diferente ("despesa" não é "despesas": não há stemming aqui). Os scores de 0,26 são ruído, e uma busca lexical sozinha devolveria esses três documentos sem sinal de alerta. É a **lacuna de vocabulário**, que a busca vetorial cobre (próxima aula).

### O que `k1` e `b` fazem

Os números abaixo isolam cada efeito:

```python
# saturação de tf: quanto cada repetição acrescenta, para k1 = 1.2 e 3.0 (sem normalização por tamanho)
for k1 in (1.2, 3.0):
    linha = [round(tf * (k1 + 1) / (tf + k1), 2) for tf in (1, 2, 5, 10, 50)]
    print(f"k1={k1}:", linha)

# normalização por tamanho: o mesmo tf=2 em documentos de tamanhos diferentes (avgdl = 40)
for b in (0.0, 0.75, 1.0):
    linha = [round(2 * 2.5 / (2 + 1.5 * (1 - b + b * tam / 40)), 2) for tam in (20, 40, 200)]
    print(f"b={b}: docs de 20, 40 e 200 tokens ->", linha)
# k1=1.2: [1.0, 1.38, 1.77, 1.96, 2.15]
# k1=3.0: [1.0, 1.6, 2.5, 3.08, 3.77]
# b=0.0: docs de 20, 40 e 200 tokens -> [1.43, 1.43, 1.43]
# b=0.75: docs de 20, 40 e 200 tokens -> [1.7, 1.43, 0.62]
# b=1.0: docs de 20, 40 e 200 tokens -> [1.82, 1.43, 0.53]
```

Com `k1=1,2`, passar de 1 para 50 ocorrências só dobra a contribuição (1,0 para 2,15). Com `b=0`, o tamanho do documento não conta; com `b=1`, conta integralmente. Os padrões (`k1` entre 1,2 e 2,0; `b = 0,75`) funcionam bem em texto corrido; em chunks de tamanho uniforme, `b` quase não faz diferença.

## Na prática

Use o BM25 em três situações: identificadores e termos exatos (erro, SKU, sigla), consultas curtas de palavra-chave e como **primeiro estágio barato** que alimenta um reranker. Em português, a **tokenização** decide muito: remover acento (`férias` e `ferias`), tratar plural e hífens muda quem acerta. Analisadores de produção têm stemmers e listas de stopwords por idioma; escolha com base em casos de teste reais.

**O que só quem pôs em produção sabe:** o BM25 é imune a "embedding ruim", mas é sensível a **texto ruim**: PDF extraído com hifenização ("reembol-\nso") quebra termos ao meio e some da busca lexical em silêncio. Quando o recall lexical cai depois de uma troca de extrator, o culpado quase sempre é a extração, e não o índice.

## Armadilhas comuns

- **Esperar sinônimos.** "Dinheiro de volta" não encontra "reembolso"; sem expansão de consulta ou vetores, falha em silêncio.
- **Comparar scores entre consultas.** O score do BM25 não é uma probabilidade e muda com o corpus; use-o só para ordenar dentro de uma consulta.
- **Somar BM25 e cosseno direto.** As escalas são diferentes (7,52 contra 0,3); fusão por posição resolve (aula 4).
- **Esquecer a normalização.** Sem tirar acentos e caixa, `Férias` não casa com `ferias`.
- **Indexar texto sujo.** Hifenização, cabeçalhos repetidos e rodapés viram termos de alta frequência.

## Checklist de domínio

- [ ] Você descreve o índice invertido e por que a consulta não varre o corpus
- [ ] Você calcula IDF, saturação e normalização de tamanho de um exemplo à mão
- [ ] Você explica a lacuna de vocabulário e quando o BM25 vence um embedding
- [ ] Você sabe que o score do BM25 serve para ordenar, não para comparar consultas

## Para ir além

- [Robertson e Zaragoza, The Probabilistic Relevance Framework: BM25 and Beyond](https://www.nowpublishers.com/article/Details/INR-019)
- [Elastic: Practical BM25, a fórmula e suas variáveis](https://www.elastic.co/blog/practical-bm25-part-2-the-bm25-algorithm-and-its-variables)
- [Manning, Raghavan e Schütze, Introduction to Information Retrieval (livro online)](https://nlp.stanford.edu/IR-book/)
