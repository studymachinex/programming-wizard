# Lote A: algoritmos por padrão (46 → ~250 problemas)

Os problemas externos de `content/problems/estruturas-dados.json` e `content/problems/algoritmos-avancados.json`
passam a ser organizados por **padrão**. Cada padrão é uma pequena trilha do fácil ao difícil.

## Campo `pattern`

- `lib/content-schema.ts`: `problemSchema` ganha `pattern` opcional, enum com os slugs abaixo.
- `prisma/schema.prisma`: `ExternalProblem.pattern String?` + `@@index([pattern, order])`.
- `prisma/seed.ts`: grava `pattern`. O `order` do problema é a posição no arquivo, então **o arquivo fica
  agrupado por padrão e, dentro dele, do mais fácil ao mais difícil**.
- `lib/patterns.ts`: lista ordenada `{ slug, title, short }` dos 18 padrões (título em português).
- Os 46 problemas que já existem recebem `pattern` no lote A1.

## Os 18 padrões

| slug | Título | Arquivo / módulo | Meta |
|---|---|---|---|
| arrays-hashing | Arrays e hashing | estruturas-dados / hash-maps-e-sets | 16 |
| two-pointers | Dois ponteiros | algoritmos-avancados / padroes-classicos | 12 |
| sliding-window | Janela deslizante | algoritmos-avancados / padroes-classicos | 12 |
| stack | Pilha e pilha monotônica | estruturas-dados / pilhas-e-filas | 14 |
| binary-search | Busca binária | estruturas-dados / ordenacao-e-busca | 14 |
| linked-list | Lista ligada | estruturas-dados / arrays-e-listas | 13 |
| trees | Árvores | estruturas-dados / arvores-e-heaps | 18 |
| tries | Trie | algoritmos-avancados / estruturas-avancadas | 8 |
| heap | Heap / fila de prioridade | estruturas-dados / arvores-e-heaps | 12 |
| backtracking | Backtracking | algoritmos-avancados / padroes-classicos | 14 |
| graphs | Grafos (BFS, DFS, topológica, union-find) | estruturas-dados / grafos | 18 |
| advanced-graphs | Grafos avançados (caminho mínimo, MST) | algoritmos-avancados / grafos-avancados | 12 |
| dp-1d | Programação dinâmica 1D | algoritmos-avancados / programacao-dinamica | 16 |
| dp-2d | Programação dinâmica 2D | algoritmos-avancados / programacao-dinamica | 15 |
| greedy | Guloso | algoritmos-avancados / padroes-classicos | 12 |
| intervals | Intervalos | estruturas-dados / ordenacao-e-busca | 9 |
| math-bits | Matemática e bits | algoritmos-avancados / matematica-e-bits | 14 |
| design | Design de estruturas | algoritmos-avancados / estruturas-avancadas | 10 |

Total ≈ 249. Distribuição de dificuldade por padrão: ~25% fácil, ~55% médio, ~20% difícil (padrões
naturalmente difíceis, como `advanced-graphs` e `dp-2d`, podem ter mais difíceis e nenhum fácil).

## Escolha dos problemas

- **Só LeetCode, só gratuito.** Antes de gravar, consultar
  `POST https://leetcode.com/graphql` com
  `{"query":"query q($s:String!){question(titleSlug:$s){title titleSlug difficulty isPaidOnly}}","variables":{"s":"<slug>"}}`
  e exigir `isPaidOnly: false`. A dificuldade gravada segue a do LeetCode (Easy→facil, Medium→medio,
  Hard→dificil). Sem User-Agent com dados pessoais; pausas de ~300 ms entre consultas.
- Guardar o resultado em `scripts/.cache/leetcode.json` (fora do git, adicionar ao `.gitignore`) para não
  repetir consultas; um script `scripts/check-problems.ts` relê todos os arquivos de problemas, consulta o que
  não está no cache e falha se houver URL paga, inexistente, duplicada (mesmo slug do LeetCode em dois
  lugares) ou com dificuldade divergente.
- Priorizar problemas clássicos de entrevista de big tech, cobrindo as variações do padrão (não 5 versões do
  mesmo truque). Problemas que já estão em outro arquivo de problemas da plataforma não entram de novo.
- `level` (1 a 5): 1–2 fácil, 3 médio, 4 médio-difícil, 5 difícil.
- `topic`: o subpadrão em texto curto (ex.: "Pilha monotônica", "Union-find", "Knapsack 0/1").

## Descrição (nossa, não do LeetCode)

2 ou 3 frases em português, sem repetir o enunciado: **o que o problema treina**, **a ideia-chave** (sem
entregar o código) e **a meta de complexidade**. Exemplo de tom (o que já existe):

> O primeiro contato com a ideia central de DSA: trocar busca O(n) por lookup O(1). Resolva em uma passada,
> guardando o complemento no mapa, e explique por que ordenar + two pointers também funciona mas perde o
> índice original.

## Interface

- **`/desafios`**: filtro `padrao` (chips com o título do padrão e o progresso `x/y`), combinável com os
  filtros que já existem e com o filtro de tempo do lote B. Com um padrão selecionado, a lista segue a ordem
  do arquivo (do fácil ao difícil) e mostra "Comece por aqui" no primeiro não resolvido.
- **Página da trilha** (`app/trilhas/[slug]/page.tsx`): o bloco de desafios passa a agrupar por padrão
  (padrão, progresso e link "ver todos" para `/desafios?padrao=<slug>`), em vez dos 6 primeiros soltos.
- **Aula**: onde a aula já lista problemas do módulo, nada muda além de mostrar o padrão no subtítulo.

## Lotes

| Lote | Padrões | Também |
|---|---|---|
| A1 | arrays-hashing, two-pointers, sliding-window, stack | campo `pattern`, `lib/patterns.ts`, filtro, página da trilha, `check-problems.ts`, `pattern` nos 46 existentes |
| A2 | binary-search, linked-list, trees, tries | |
| A3 | heap, backtracking, graphs | |
| A4 | advanced-graphs, dp-1d, dp-2d | |
| A5 | greedy, intervals, math-bits, design | revisão final de distribuição e duplicatas |

## Critérios de aceite de cada lote

1. `npx tsx scripts/check-problems.ts` verde (todos gratuitos, existentes, sem duplicata, dificuldade certa).
2. `npm run validate:content` e `npm run seed` verdes.
3. Cada padrão do lote perto da meta, com a distribuição de dificuldade pedida.
4. Descrições originais, 2–3 frases, com ideia-chave e complexidade.
