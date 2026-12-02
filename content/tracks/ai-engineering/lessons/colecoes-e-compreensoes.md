> **Em uma frase:** `list`, `dict`, `set` e `tuple` mais compreensões, `sorted` com `key` e o módulo `collections` resolvem, em poucas linhas, o trabalho que em Java pede `Stream`, `Collectors` e `Comparator`.

## O problema

Aplicações com LLM passam o dia reorganizando dados: agrupar chamadas por modelo, ordenar candidatos por pontuação, remover trechos duplicados antes de montar o contexto, somar tokens por usuário. Em Java você faria isso com `Stream.groupingBy`, `Comparator.comparing(...).thenComparing(...)` e `HashSet`. Em Python o mesmo trabalho fica menor, mas só se você conhecer as ferramentas certas e as suas garantias (ordem, custo, mutabilidade).

## Como funciona

### As quatro coleções

| Tipo | Ordem | Mutável | Uso típico |
|---|---|---|---|
| `list` | sim (por posição) | sim | sequência de mensagens, resultados |
| `tuple` | sim | não | registro fixo, chave de dicionário |
| `dict` | ordem de inserção | sim | JSON, índices, contadores |
| `set` | não | sim | duplicatas, pertinência em O(1) |

Duas garantias que vale decorar: o `dict` do Python moderno **preserva a ordem de inserção** (diferente de `HashMap`, parecido com `LinkedHashMap`), e a pertinência em `set` e `dict` (`x in conjunto`) é O(1) em média, enquanto em `list` é O(n). Trocar `if id in lista_de_ids` por um `set` é a otimização mais barata e mais frequente.

### Fatiamento

Fatias usam `[início:fim:passo]`, com fim exclusivo e índices negativos contando do fim:

```python
mensagens = ["sistema", "u1", "a1", "u2", "a2", "u3"]
print(mensagens[-2:])      # ['a2', 'u3']  últimas duas
print(mensagens[1:-1])     # sem a primeira e a última
print(mensagens[::2])      # de duas em duas
copia = mensagens[:]       # cópia rasa
```

Cortar histórico de conversa para caber no orçamento de tokens é, literalmente, `mensagens[:1] + mensagens[-n:]`.

### Compreensões

Uma compreensão constrói uma coleção a partir de outra, com filtro opcional:

```python
chamadas = [
    {"modelo": "pequeno", "tokens": 120, "ok": True},
    {"modelo": "grande", "tokens": 900, "ok": True},
    {"modelo": "pequeno", "tokens": 80, "ok": False},
]

tokens_ok = [c["tokens"] for c in chamadas if c["ok"]]          # lista
modelos = {c["modelo"] for c in chamadas}                        # set
por_indice = {i: c["modelo"] for i, c in enumerate(chamadas)}    # dict
total = sum(c["tokens"] for c in chamadas)                       # gerador: nada é materializado

print(tokens_ok, sorted(modelos), por_indice, total)
```

Entre colchetes a compreensão cria a lista inteira em memória. Entre parênteses (ou como argumento único de `sum`, `any`, `max`) ela é um **gerador**, que produz um item por vez. Para somar ou procurar sobre milhões de itens, prefira o gerador. Mais de um `for` ou um `if` aninhado numa compreensão costuma indicar que um laço comum ficaria mais legível.

### Utilidades que substituem boilerplate

- `enumerate(xs, start=1)` entrega `(índice, item)`, sem contador manual.
- `zip(a, b)` caminha em paralelo e para na menor; `dict(zip(chaves, valores))` monta um dicionário.
- `sorted(xs, key=..., reverse=...)` devolve lista nova; `key` recebe uma função que extrai a chave de comparação.
- `collections.Counter` conta; `defaultdict(list)` cria o valor ausente sozinho; `deque` é fila com inserção e remoção O(1) nas duas pontas.

## Na prática

Ordenar por vários critérios com `Comparator.thenComparing` vira uma tupla como chave, porque tuplas comparam elemento a elemento. Para inverter apenas um critério numérico, negue-o:

```python
from collections import Counter, defaultdict

candidatos = [
    {"nome": "b", "nota": 0.9, "custo": 3},
    {"nome": "a", "nota": 0.9, "custo": 3},
    {"nome": "c", "nota": 0.95, "custo": 9},
]

# nota decrescente, custo crescente, nome crescente
ranking = sorted(candidatos, key=lambda c: (-c["nota"], c["custo"], c["nome"]))
print([c["nome"] for c in ranking])  # ['c', 'a', 'b']

contagem = Counter(c["nota"] for c in candidatos)
print(contagem.most_common(1))        # [(0.9, 2)]

por_nota = defaultdict(list)
for c in candidatos:
    por_nota[c["nota"]].append(c["nome"])
print(dict(por_nota))                 # {0.9: ['b', 'a'], 0.95: ['c']}
```

O detalhe que só aparece em produção: `sorted` é **estável**, isto é, elementos com chave igual mantêm a ordem original. Isso permite ordenar em duas passadas (primeiro pelo critério menos importante), mas também significa que um desempate esquecido deixa o resultado dependente da ordem de chegada dos dados, e o teste que passava ontem quebra quando o banco devolve as linhas em outra ordem. Sempre inclua um desempate determinístico (o nome ou o id) na chave.

Outro cuidado: `defaultdict` cria a chave **só de ler**. `if por_nota[x]:` insere `x` com lista vazia. Para consultar sem inserir, use `.get(x)` ou `x in por_nota`. E um `defaultdict` que sai da sua função e é lido por outra pode mascarar um `KeyError` que você preferia ter visto; converta com `dict(...)` na fronteira.

Quando evitar compreensões: quando há efeito colateral (chamar API, gravar log). Compreensão é para transformar dados, não para executar ações.

## Armadilhas comuns

- **Modificar a lista enquanto itera sobre ela.** Itere sobre uma cópia ou construa uma nova lista com compreensão.
- **Cópia rasa de estruturas aninhadas.** `[:]` e `.copy()` compartilham os dicts internos.
- **`sorted` sem desempate.** Resultado instável entre execuções com dados equivalentes.
- **Lista como conjunto.** `x in lista` dentro de um laço transforma O(n) em O(n²).
- **Chave de dicionário mutável.** Listas e dicts não são hasheáveis; use `tuple` ou `frozenset`.

## Checklist de domínio

- [ ] Você escreve de cabeça uma compreensão de lista, de dict e de set
- [ ] Você ordena por três critérios, um deles decrescente, com `key`
- [ ] Você sabe quando usar `Counter`, `defaultdict` e `deque`
- [ ] Você explica a diferença entre `[x for ...]` e `(x for ...)`

## Para ir além

- [Tutorial oficial: estruturas de dados](https://docs.python.org/3/tutorial/datastructures.html)
- [Guia oficial de ordenação (Sorting HOWTO)](https://docs.python.org/3/howto/sorting.html)
- [Módulo collections](https://docs.python.org/3/library/collections.html)
