> **Em uma frase:** o pgvector põe a busca vetorial dentro do Postgres que você já opera e serve bem até dezenas de milhões de vetores; bancos dedicados (Qdrant, Weaviate, Milvus, OpenSearch) compram escala, filtragem e recursos de operação a um custo de infraestrutura a mais, e a escolha sai de quatro critérios: escala, filtros, operação e custo.

## O problema

"Qual banco vetorial usar?" costuma vir primeiro e é a pergunta errada. A certa é o que o seu sistema exige de escala, filtro, consistência com o resto dos dados e gente para operar. Para quem vem do Java, é a decisão de usar o PostgreSQL com JPA para tudo ou colocar um Elasticsearch ao lado: um sistema a mais traz capacidade e também sincronização, monitoramento, backup e mais uma coisa para cair de madrugada.

## Como funciona

### pgvector: o vetor como coluna

O pgvector é uma extensão do PostgreSQL. O vetor é um tipo de coluna (`vector`, `halfvec`, `bit`, `sparsevec`), a consulta é SQL e o índice (`hnsw` ou `ivfflat`) é criado com `CREATE INDEX`. Você ganha transações, `JOIN` com as tabelas de negócio, backup, replicação e **uma única fonte de verdade**: apagar o documento apaga o vetor, sem job de sincronização.

```sql
CREATE TABLE chunks (id bigserial PRIMARY KEY, tenant_id int, embedding vector(1536));
CREATE INDEX ON chunks USING hnsw (embedding vector_cosine_ops) WITH (m = 16, ef_construction = 64);
SET hnsw.ef_search = 100;
SELECT id FROM chunks WHERE tenant_id = 7 ORDER BY embedding <=> $1 LIMIT 10;
```

O custo é de **tamanho**. Cada `vector` ocupa `4 * dimensões + 8` bytes, `halfvec` ocupa `2 * dimensões + 8` e `bit`, `dimensões / 8 + 8` (números do README do pgvector). O bloco calcula o dado bruto para 5 milhões de chunks:

```python
# Tamanho do dado bruto por tipo de coluna do pgvector (documentação: 4*dim+8, 2*dim+8, dim/8+8 bytes)
def gib(b):
    return b / 2**30


n, dim = 5_000_000, 1536
tipos = {
    "vector (float32)": 4 * dim + 8,
    "halfvec (float16)": 2 * dim + 8,
    "bit (1 bit por dimensão)": dim // 8 + 8,
}
for nome, por_vetor in tipos.items():
    print(f"{nome:26s} {por_vetor:6d} B/vetor  {gib(n * por_vetor):7.1f} GiB")

# o índice HNSW vem por cima (vetores + ~ 2*M ids por nó): meça com pg_relation_size no seu dado
ram_para_o_banco = 16
print("dado bruto cabe em 16 GiB?", {k.split()[0]: gib(n * v) < ram_para_o_banco for k, v in tipos.items()})
# vector (float32)             6152 B/vetor     28.6 GiB
# halfvec (float16)            3080 B/vetor     14.3 GiB
# bit (1 bit por dimensão)      200 B/vetor      0.9 GiB
# dado bruto cabe em 16 GiB? {'vector': False, 'halfvec': True, 'bit': True}
```

### Bancos dedicados

Um banco dedicado trata o índice como cidadão de primeira classe: quantização configurável, filtragem pensada junto do índice, particionamento por coleção ou shard, escala horizontal e, em alguns, busca híbrida embutida. Em linhas gerais: o **Qdrant** destaca a filtragem por metadados integrada ao HNSW e quantização configurável; o **Milvus** foca em escala distribuída com vários tipos de índice; o **Weaviate** integra busca híbrida; o **OpenSearch** (e o Elasticsearch) vale a pena quando você já os opera para busca textual e quer vetor e BM25 no mesmo lugar. Confirme os recursos na documentação da versão que for usar.

### Os critérios, lado a lado

| Critério | pgvector | Banco dedicado |
|---|---|---|
| Escala | confortável até dezenas de milhões; além disso, partição e hardware grande | pensado para centenas de milhões e escala horizontal |
| Filtros | WHERE do SQL, mas o índice aproximado filtra depois (veja abaixo) | filtragem integrada ao índice |
| Operação | o Postgres que você já sabe operar | um sistema novo: deploy, backup, upgrade, monitoramento |
| Custo | RAM do próprio banco; sem sistema extra | custo de infraestrutura e de sincronização, a trocar por throughput |

### O ponto onde o filtro morde

O README do pgvector avisa: com índice aproximado, o filtro é aplicado **depois** de varrer o índice. Se a condição passa 10% das linhas e o `hnsw.ef_search` é 40, em média só 4 linhas sobram. A versão 0.8.0 trouxe a **varredura iterativa** (`hnsw.iterative_scan`), que continua a varrer até achar linhas suficientes. O bloco abaixo simula a mesma ideia em um IVF:

```python
import numpy as np

rng = np.random.default_rng(2)
n, dim, nlist = 20_000, 32, 64
centros = rng.normal(size=(40, dim)) * 0.8
base = centros[rng.integers(0, 40, n)] + rng.normal(size=(n, dim))
x2 = (base**2).sum(1)
c = base[rng.choice(n, nlist, replace=False)]
rotulo = ((x2[:, None] - 2 * base @ c.T + (c**2).sum(1))).argmin(1)
listas = [np.flatnonzero(rotulo == j) for j in range(nlist)]
q = centros[0] + rng.normal(size=dim)
ordem = np.argsort(((c - q) ** 2).sum(1))


def com_filtro(permitido, k=10):
    """Alarga o nprobe até achar k resultados permitidos (a ideia da varredura iterativa)."""
    for nprobe in range(1, nlist + 1):
        cand = np.concatenate([listas[j] for j in ordem[:nprobe]])
        cand = cand[permitido[cand]]
        if len(cand) >= k:
            return nprobe, len(cand)
    return nlist, len(cand)


for fracao in (0.5, 0.1, 0.01, 0.002):
    permitido = rng.random(n) < fracao
    nprobe, cand = com_filtro(permitido)
    print(f"filtro deixa {fracao:6.1%} -> nprobe necessário = {nprobe:2d} de {nlist} ({cand} candidatos permitidos)")
# filtro deixa  50.0% -> nprobe necessário =  1 de 64 (249 candidatos permitidos)
# filtro deixa  10.0% -> nprobe necessário =  1 de 64 (46 candidatos permitidos)
# filtro deixa   1.0% -> nprobe necessário =  4 de 64 (12 candidatos permitidos)
# filtro deixa   0.2% -> nprobe necessário = 15 de 64 (10 candidatos permitidos)
```

Quanto mais seletivo o filtro, mais índice é preciso varrer e mais a latência sobe. Filtros raros (um tenant pequeno) pedem **partição ou índice parcial**.

## Na prática

Comece pelo pgvector se o Postgres já está na sua stack, o corpus tem até alguns milhões de vetores e os filtros são do tipo "este tenant, esta versão". Migre para um dedicado quando um destes sinais aparecer **medido**: o índice não cabe na RAM sem prejudicar o resto da carga; a latência com filtro seletivo não fecha nem com partição; ou a escrita no índice atrapalha o banco transacional. **O que só quem pôs em produção sabe:** a construção de um índice HNSW grande no Postgres consome memória e CPU por muito tempo, e se ela compete com o tráfego do OLTP o sintoma aparece como latência nas telas que nada têm de vetor. Agende a construção fora do pico e meça antes.

## Armadilhas comuns

- **Escolher pelo benchmark do fornecedor.** Meça com os seus vetores e filtros.
- **Adotar um banco dedicado e esquecer a sincronização**: documentos apagados que continuam respondendo.
- **Indexar `vector` além do limite** (2.000 dimensões para `vector`, 4.000 para `halfvec`): use `halfvec` ou reduza a dimensão.

## Checklist de domínio

- [ ] Você descreve o que o pgvector oferece (tipos, índices, SQL) e o que custa em tamanho
- [ ] Você compara pgvector e dedicado por escala, filtros, operação e custo
- [ ] Você explica por que filtro com índice aproximado devolve menos que `k` e como mitigar
- [ ] Você sabe que sinais justificam sair do Postgres

## Para ir além

- [README do pgvector: tipos, índices, filtragem e varredura iterativa](https://github.com/pgvector/pgvector)
- [Qdrant: filtragem](https://qdrant.tech/documentation/concepts/filtering/)
- [Qdrant: quantização](https://qdrant.tech/documentation/guides/quantization/)
- [FAISS wiki: Guidelines to choose an index](https://github.com/facebookresearch/faiss/wiki/Guidelines-to-choose-an-index)
