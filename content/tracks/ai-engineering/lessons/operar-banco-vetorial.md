> **Em uma frase:** operar um banco vetorial é cuidar de quatro coisas que o benchmark não mostra: filtros que derrubam o recall, isolamento entre tenants, a conta de memória do índice e a migração de modelo de embedding sem derrubar a busca.

## O problema

O índice passou no teste de recall, foi para produção e a primeira semana correu bem. Depois vêm os problemas que não aparecem em notebook: o cliente pequeno que "nunca acha nada", o relatório de segurança perguntando se o tenant A pode ver o B, a conta de RAM que dobrou quando o corpus cresceu e a decisão de trocar de modelo de embedding, que invalida o índice inteiro. Esta aula trata das quatro.

## Como funciona

### Filtros e o recall que some

Como visto na aula anterior, o índice aproximado costuma filtrar **depois** de achar os candidatos. Há três respostas e cada uma tem preço: **pré-filtragem** (só avalia vetores permitidos; boa quando o filtro é frouxo, mas um filtro raro deixa poucos candidatos nas listas visitadas e o recall cai sem aviso); **varredura iterativa** (continua a buscar até juntar `k` permitidos, ao custo de latência variável); e **plano adaptativo** (se o filtro deixa passar uma fração muito pequena da base, abandona o índice e faz busca **exata** só nos permitidos, que são poucos). Qualquer que seja a escolha, monitore **quantos resultados voltaram versus `k`** por tipo de filtro: é o primeiro sinal de problema.

### Multi-tenant: isolar por construção

Em um produto B2B, o vazamento entre clientes é o pior defeito possível. Há dois desenhos: um índice compartilhado com um filtro `tenant_id`, ou **uma partição por tenant** (coleção, namespace, tabela particionada). O filtro compartilhado depende de nunca esquecer a condição e ainda sofre com o tenant pequeno. A partição faz a busca **enxergar** só o que é do tenant.

```python
import numpy as np

rng = np.random.default_rng(3)
dim = 16
base = rng.normal(size=(5000, dim))
tenant = np.array(["grande"] * 4994 + ["pequeno"] * 6)  # um cliente enorme e um minúsculo
base /= np.linalg.norm(base, axis=1, keepdims=True)
q = rng.normal(size=dim)
q /= np.linalg.norm(q)
k = 10

# 1) índice compartilhado, filtro depois do top-k
top = np.argsort(-(base @ q))[:k]
pos = [int(i) for i in top if tenant[i] == "pequeno"]
print("pós-filtro, tenant pequeno:", len(pos), "de", k, "resultados")

# 2) partição por tenant: a busca só enxerga o que é do tenant
ids = np.flatnonzero(tenant == "pequeno")
particao = ids[np.argsort(-(base[ids] @ q))[:k]]
print("partição, tenant pequeno:  ", len(particao), "resultados (tudo o que ele tem)")

# 3) o teste que protege contra vazamento: nada fora do tenant, nunca
assert all(tenant[i] == "pequeno" for i in particao)
# pós-filtro, tenant pequeno: 0 de 10 resultados
# partição, tenant pequeno:   6 resultados (tudo o que ele tem)
```

O custo da partição é operar muitas coleções pequenas (cada uma com o seu índice). Muitos bancos oferecem um meio-termo, um único índice com o tenant como chave de partição interna. Seja qual for o desenho, a regra é a mesma: o `tenant` é argumento **obrigatório** da camada de acesso, e existe um teste automatizado que tenta ler o dado de outro tenant e falha se conseguir.

### A conta de memória

Para um índice que vive em RAM, a conta é simples e vale fazer antes de comprar máquina: `n × d × bytes por dimensão` para os vetores, mais o grafo no HNSW (da ordem de `2·M` ids de 4 bytes por vetor, mais metadados) ou as listas no IVF. 10 milhões de vetores de 768 dimensões em `float32` são 30,7 GB só de dados; em 8 bits, 7,7 GB; em PQ com 64 bytes por vetor, menos de 1 GB mais o codebook. Cada redução vem com perda de recall, que você mede com a aula 1 antes de decidir. Réplicas multiplicam a conta: com 2 réplicas para disponibilidade, o custo é triplo.

### Trocar o modelo de embedding

Vetores de modelos diferentes não são comparáveis, nem sequer têm a mesma dimensão. A migração segura tem fases: **escrever nos dois índices** (o antigo e o novo) enquanto um **backfill** reembute o acervo em lotes a partir do texto original; **comparar a qualidade** do novo contra o antigo em um conjunto de perguntas de referência; e só então **cortar** a leitura para o novo, mantendo o antigo por um tempo para voltar atrás.

```python
import numpy as np

from pwai import HashEmbedder
from pwai.data import corpus_politicas, faq_suporte

textos = [f"{c['title']}. {c['text']}" for c in corpus_politicas()]
ids = [c["id"] for c in corpus_politicas()]
faq = faq_suporte()


def acerto_top3(embedder):
    """Fração das perguntas do conjunto de referência em que um trecho correto aparece no top-3."""
    matriz = embedder.embed_many(textos)
    ok = 0
    for f in faq:
        top = np.argsort(-(matriz @ embedder.embed(f["question"])), kind="stable")[:3]
        ok += bool({ids[i] for i in top} & set(f["chunk_ids"]))
    return ok / len(faq)


antigo, novo = HashEmbedder(dim=32), HashEmbedder(dim=256)
a, b = acerto_top3(antigo), acerto_top3(novo)
print(f"modelo antigo: {a:.0%} | modelo novo: {b:.0%}")
print("liberar o corte?", "sim" if b >= a else "não: o modelo novo piorou no nosso conjunto")
# modelo antigo: 57% | modelo novo: 90%
# liberar o corte? sim
```

Aqui os dois "modelos" são o mesmo embedder com dimensões diferentes, só para mostrar o portão de qualidade; na vida real o conjunto de referência é o seu e o critério inclui latência e custo, não só o acerto.

## Na prática

Guarde em cada vetor o **nome e a versão do modelo** que o gerou e o **hash do texto** de origem. Com isso o backfill sabe o que falta, o corte é verificável e a atualização incremental (documento editado) não reembute o que não mudou. **O que só quem pôs em produção sabe:** o corte é o momento de maior risco, porque o índice novo nunca viu tráfego real. Faça a leitura em sombra (consulte os dois, sirva o antigo, compare os resultados em segundo plano) antes de virar a chave, e mantenha a dupla escrita por alguns dias depois dele: o rollback só é barato enquanto o índice antigo continua atualizado.

## Armadilhas comuns

- **Cortar antes do backfill terminar**: documentos antigos somem da busca.
- **Deixar o filtro de tenant a cargo de cada chamador** em vez da camada de acesso.
- **Esquecer a remoção na migração**: documento apagado durante o backfill reaparece no índice novo.
- **Contar só os vetores** na conta de memória e esquecer o grafo, as réplicas e a folga para reconstruir o índice.

## Checklist de domínio

- [ ] Você escolhe entre pré-filtragem, varredura iterativa e plano adaptativo conforme a seletividade
- [ ] Você isola tenants por partição e escreve o teste que prova que não há vazamento
- [ ] Você estima a memória de HNSW, IVF e PQ para um volume dado
- [ ] Você conduz uma troca de modelo de embedding com dupla escrita, backfill e corte

## Para ir além

- [Qdrant: multitenancy (partições)](https://qdrant.tech/documentation/guides/multiple-partitions/)
- [Qdrant: filtragem](https://qdrant.tech/documentation/concepts/filtering/)
- [pgvector: filtragem, particionamento e varredura iterativa](https://github.com/pgvector/pgvector)
- [FAISS wiki](https://github.com/facebookresearch/faiss/wiki)
