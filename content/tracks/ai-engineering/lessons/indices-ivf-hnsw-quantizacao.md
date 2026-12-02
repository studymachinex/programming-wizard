> **Em uma frase:** o IVF corta a base em regiões e só visita as mais próximas, o HNSW navega por um grafo de vizinhos, e a quantização (escalar ou por produto) comprime os vetores para caberem na RAM, cada um trocando recall, memória e tempo de construção de um jeito diferente.

## O problema

A aula anterior terminou com um índice improvisado: regiões sorteadas e `nprobe` para ajustar. Os índices reais atacam três custos separados: **quantos vetores comparar** (IVF, HNSW), **quanto cada comparação custa** e **quanto cada vetor ocupa** (quantização). Entender cada um por dentro é o que permite escolher parâmetros em vez de copiar o exemplo da documentação.

## Como funciona

### IVF: regiões com k-means

O **IVF** (inverted file) roda k-means na base para achar `nlist` centroides e guarda, para cada centroide, a lista dos vetores mais próximos dele. Na consulta, ordena os centroides pela distância à consulta e examina só as `nprobe` primeiras listas. Um ponto de partida é `nlist` em alguns múltiplos de `sqrt(n)` (e o README do pgvector sugere `sqrt(lists)` como `probes` inicial). O k-means é a parte cara e precisa de amostra representativa; se os dados mudam muito, as listas desbalanceiam e o índice degrada.

```python
import numpy as np

rng = np.random.default_rng(1)
n, dim, nlist = 20_000, 64, 64
centros = rng.normal(size=(40, dim)) * 0.7
base = (centros[rng.integers(0, 40, n)] + rng.normal(size=(n, dim))).astype(np.float32)
consultas = (centros[rng.integers(0, 40, 100)] + rng.normal(size=(100, dim))).astype(np.float32)


def d2(a, b):
    return (a**2).sum(1)[:, None] - 2 * a @ b.T + (b**2).sum(1)[None, :]


def kmeans(x, k, iteracoes=10, semente=0):
    r = np.random.default_rng(semente)
    c = x[r.choice(len(x), k, replace=False)].copy()
    for _ in range(iteracoes):
        rotulo = d2(x, c).argmin(1)
        for j in range(k):
            if (rotulo == j).any():
                c[j] = x[rotulo == j].mean(0)
    return c, d2(x, c).argmin(1)


centroides, rotulo = kmeans(base, nlist)
listas = [np.flatnonzero(rotulo == j) for j in range(nlist)]
verdade = [set(np.argsort(d2(q[None], base)[0])[:10]) for q in consultas]


def ivf(q, nprobe, k=10):
    ordem = np.argsort(d2(q[None], centroides)[0])[:nprobe]
    cand = np.concatenate([listas[j] for j in ordem])
    return set(cand[np.argsort(d2(q[None], base[cand])[0])[:k]]), len(cand)


for nprobe in (1, 2, 4, 8):
    res = [ivf(q, nprobe) for q in consultas]
    r = np.mean([len(a & v) / 10 for (a, _), v in zip(res, verdade)])
    print(f"nprobe={nprobe}  recall@10={r:.2f}  examinados={np.mean([c for _, c in res]) / n:.0%}")
# nprobe=1  recall@10=0.78  examinados=2%
# nprobe=2  recall@10=0.92  examinados=3%
# nprobe=4  recall@10=0.97  examinados=6%
# nprobe=8  recall@10=0.98  examinados=12%
```

Compare com a aula anterior: com os mesmos dados e `nprobe=1`, o recall subiu de 0,36 (regiões sorteadas) para 0,78 (k-means), olhando só 2% da base. Particionar bem vale mais que visitar mais.

### HNSW: navegar por um grafo

O **HNSW** (Malkov e Yashunin, 2016) liga cada vetor a alguns vizinhos próximos. A busca é gulosa: parte de um ponto de entrada e anda para o vizinho mais perto da consulta, mantendo uma lista dos `ef` melhores candidatos vistos. Várias **camadas** fazem o papel de mapa-múndi: as de cima têm poucos nós e ligações longas (saltos grandes), a de baixo tem todos (ajuste fino). Três parâmetros governam o resultado: `M` (vizinhos por nó, que pesa na memória), `ef_construction` (qualidade do grafo, pesa no tempo de build) e `ef_search` (quanto da vizinhança explorar por consulta, o botão de recall em tempo de execução). O HNSW costuma ganhar do IVF em recall por latência, e em troca consome mais memória e é mais caro de construir e de atualizar.

### Quantização: comprimir o vetor

A **quantização escalar** guarda cada dimensão em 1 byte (mapeando `[mínimo, máximo]` para 0 a 255): memória 4x menor e erro pequeno. A **product quantization (PQ)** divide o vetor em `m` pedaços, aprende `ksub` centroides por pedaço e guarda só o índice do centroide de cada um: com `m=16` e 64 centroides, um vetor de 256 bytes vira 16. Na consulta monta-se uma tabela de distâncias parciais (a consulta continua exata) e a distância de cada vetor é uma soma de `m` consultas à tabela.

```python
# (continua o bloco anterior: usa base, consultas, verdade, d2, kmeans)
# Quantização escalar: 1 byte por dimensão, com mínimo e escala por dimensão
minimo, maximo = base.min(0), base.max(0)
escala = (maximo - minimo) / 255
sq = np.rint((base - minimo) / escala).astype(np.uint8)
reconstruido = sq * escala + minimo

# Product quantization: 16 subvetores de 4 dimensões, 64 centroides cada -> 16 bytes por vetor
m, ksub, dsub = 16, 64, 4
livros = [kmeans(base[:, j * dsub:(j + 1) * dsub], ksub, 8, j)[0] for j in range(m)]
pq = np.stack([d2(base[:, j * dsub:(j + 1) * dsub], livros[j]).argmin(1) for j in range(m)], 1).astype(np.uint8)


def distancias_pq(q):
    tabela = np.stack([d2(q[None, j * dsub:(j + 1) * dsub], livros[j])[0] for j in range(m)])  # (m, ksub)
    return tabela[np.arange(m), pq].sum(1)  # soma de m consultas à tabela por vetor


def recall(distancias, rerank=0):
    acertos = 0
    for q, v in zip(consultas, verdade):
        d = distancias(q)
        if rerank:  # reordena os melhores `rerank` com o vetor original (float32)
            cand = np.argsort(d)[:rerank]
            topo = cand[np.argsort(d2(q[None], base[cand])[0])[:10]]
        else:
            topo = np.argsort(d)[:10]
        acertos += len(set(topo) & v) / 10
    return acertos / len(consultas)


print("bytes por vetor: float32 =", dim * 4, "| sq8 =", dim, "| pq =", m)
print("recall@10  sq8:", round(recall(lambda q: d2(q[None], reconstruido)[0]), 2))
print("recall@10  pq:", round(recall(distancias_pq), 2))
print("recall@10  pq + rerank dos 100 melhores:", round(recall(distancias_pq, rerank=100), 2))
# bytes por vetor: float32 = 256 | sq8 = 64 | pq = 16
# recall@10  sq8: 0.99
# recall@10  pq: 0.4
# recall@10  pq + rerank dos 100 melhores: 0.94
```

O PQ sozinho perde muito (0,40): ele só lembra "o centroide mais próximo" de cada pedaço. A saída padrão da indústria é usar a versão comprimida para **achar candidatos** e reordenar os melhores com o vetor original, o que recupera 0,94 com 16 bytes por vetor na busca.

## Na prática

Regra de bolso: enquanto couber em RAM, HNSW com `float32` ou escalar; passou disso, IVF com PQ e reordenação. Meça no seu dado antes de crer em qualquer regra. **O que só quem pôs em produção sabe:** o HNSW não gosta de remoção. Em várias implementações, apagar um vetor só o marca como excluído, o grafo continua carregando o nó e, depois de muitas atualizações, o recall cai e o índice incha até alguém reconstruí-lo. Planeje a reconstrução periódica como operação normal, não como emergência.

## Armadilhas comuns

- **Treinar o k-means ou os codebooks com amostra não representativa**: listas desbalanceadas e recall ruim em regiões novas.
- **Comparar a consulta com os códigos crus** após a quantização, sem reescalar: o ranking não significa nada.
- **Subir `ef_search` ou `nprobe` sem olhar p99.** Cada passo cobra latência de cauda.
- **Usar PQ sem reordenação** quando o produto exige top-k preciso.

## Checklist de domínio

- [ ] Você explica IVF (`nlist`, `nprobe`) e implementa a busca em listas
- [ ] Você explica `M`, `ef_construction` e `ef_search` do HNSW e o que cada um custa
- [ ] Você calcula bytes por vetor com quantização escalar e PQ
- [ ] Você descreve por que a PQ costuma vir com reordenação

## Para ir além

- [Malkov e Yashunin, HNSW (arXiv)](https://arxiv.org/abs/1603.09320)
- [Jégou, Douze e Schmid, Product Quantization for Nearest Neighbor Search](https://inria.hal.science/inria-00514462)
- [FAISS wiki: Guidelines to choose an index](https://github.com/facebookresearch/faiss/wiki/Guidelines-to-choose-an-index)
- [pgvector: opções de índice HNSW e IVFFlat](https://github.com/pgvector/pgvector)
