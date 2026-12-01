/**
 * Padrões de algoritmos. A ordem desta lista é a ordem de estudo e a ordem dos
 * problemas dentro de cada arquivo de `content/problems/*.json`.
 */
export const PATTERNS = [
  { slug: "arrays-hashing", title: "Arrays e hashing", short: "Mapas, conjuntos e contagem para trocar busca linear por lookup O(1)." },
  { slug: "two-pointers", title: "Dois ponteiros", short: "Dois índices que se aproximam ou avançam juntos sobre dados ordenados." },
  { slug: "sliding-window", title: "Janela deslizante", short: "Uma janela que cresce e encolhe, sem recalcular o intervalo inteiro." },
  { slug: "stack", title: "Pilha e pilha monotônica", short: "Último a entrar, primeiro a sair; pilha monotônica para próximo maior/menor." },
  { slug: "binary-search", title: "Busca binária", short: "Descartar metade do espaço de busca a cada passo, inclusive sobre a resposta." },
  { slug: "linked-list", title: "Lista ligada", short: "Ponteiros lento/rápido, reversão e fusão de listas in-place." },
  { slug: "trees", title: "Árvores", short: "Recursão em árvores binárias e BSTs, DFS e BFS por níveis." },
  { slug: "tries", title: "Trie", short: "Árvore de prefixos para busca e autocompletar de palavras." },
  { slug: "heap", title: "Heap / fila de prioridade", short: "Sempre o menor ou maior elemento à mão: top-k, mediana e agendamento." },
  { slug: "backtracking", title: "Backtracking", short: "Explorar escolhas, desfazer e podar: subconjuntos, permutações e tabuleiros." },
  { slug: "graphs", title: "Grafos (BFS, DFS, topológica, union-find)", short: "Travessias, componentes, ordem topológica e conectividade dinâmica." },
  { slug: "advanced-graphs", title: "Grafos avançados (caminho mínimo, MST)", short: "Dijkstra, Bellman-Ford e árvores geradoras mínimas." },
  { slug: "dp-1d", title: "Programação dinâmica 1D", short: "Estado em uma dimensão: recorrência simples, knapsack e sequências." },
  { slug: "dp-2d", title: "Programação dinâmica 2D", short: "Estado em duas dimensões: grids, strings e intervalos." },
  { slug: "greedy", title: "Guloso", short: "Escolha local ótima com prova de que ela leva ao ótimo global." },
  { slug: "intervals", title: "Intervalos", short: "Ordenar por início ou fim e varrer: fusão, sobreposição e agendamento." },
  { slug: "math-bits", title: "Matemática e bits", short: "Aritmética, teoria dos números e manipulação de bits." },
  { slug: "design", title: "Design de estruturas", short: "Combinar estruturas para atingir O(1) em todas as operações." },
] as const;

export type PatternSlug = (typeof PATTERNS)[number]["slug"];

export const PATTERN_SLUGS = PATTERNS.map((p) => p.slug) as [PatternSlug, ...PatternSlug[]];

export function patternTitle(slug: string | null | undefined): string | null {
  return PATTERNS.find((p) => p.slug === slug)?.title ?? null;
}

export function patternIndex(slug: string | null | undefined): number {
  const i = PATTERNS.findIndex((p) => p.slug === slug);
  return i === -1 ? PATTERNS.length : i;
}
