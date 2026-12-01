# Volume de prática: visão geral e plano de execução

Spec aprovada em 01/12/2026. Implementação por lotes; cada lote termina com as verificações verdes,
commit + push e relatório curto. O revisor (Opus) confere diff, verificações e visual antes do lote seguinte.

## Objetivo

Dar volume de prática às trilhas que já existem, sem criar trilha de entrevista:

- **Algoritmos**: de 46 para ~250 problemas externos (LeetCode gratuito), organizados por **padrão**.
- **Cronômetro opcional** em tudo que se resolve: problemas externos, exercícios e atividades de código.
- **SQL**: executor de SQL na plataforma, ~80 exercícios e ~40 problemas LeetCode SQL.
- **Sistemas Distribuídos**: ~40 exercícios Java com simulação determinística.
- **CI/CD, Cloud & SRE**: ~35 exercícios Java.

Fora do escopo (o usuário descartou): trilha de entrevista, simulado cronometrado de 45 min, módulo
comportamental, treino de inglês.

## Documentos

| Arquivo | Conteúdo |
|---|---|
| [cronometro.md](cronometro.md) | Lote B: modelo, componente, integrações, filtros e estatísticas |
| [algoritmos.md](algoritmos.md) | Lote A: padrões, metas por padrão, mapeamento para módulos, verificação no LeetCode |
| [sql.md](sql.md) | Lote C: executor SQL, formato do exercício, lista de exercícios por módulo |
| [distribuidos-sre.md](distribuidos-sre.md) | Lotes D e E: convenções de simulação e lista de exercícios |

## Ordem dos lotes

| Lote | Conteúdo | Tamanho |
|---|---|---|
| B | Cronômetro (base para o resto) | código, sem conteúdo |
| A1 | arrays-hashing, two-pointers, sliding-window, stack + campo `pattern` e filtro | ~55 problemas |
| A2 | binary-search, linked-list, trees, tries | ~55 |
| A3 | heap, backtracking, graphs | ~45 |
| A4 | advanced-graphs, dp-1d, dp-2d | ~45 |
| A5 | greedy, intervals, math-bits, design | ~50 |
| C1 | Executor SQL, editor SQL, sandbox, check-exercises para SQL, 10 exercícios de fundamentos | código + 10 |
| C2 | Restante dos exercícios SQL | ~70 |
| C3 | ~40 problemas LeetCode SQL | ~40 |
| D1, D2 | Sistemas Distribuídos | ~20 + ~20 |
| E1, E2 | CI/CD, Cloud & SRE | ~18 + ~17 |

Números são metas, não cotas: um problema ruim ou repetido sai, mesmo que o padrão fique com 11 em vez de 12.

## Regras para todos os lotes

- **Conteúdo original em português.** Nunca copiar enunciado do LeetCode, de livros ou de cursos. A descrição
  de um problema externo é nossa: o que o problema treina, a ideia-chave e a meta de complexidade.
- **Só LeetCode gratuito**, verificado na hora (ver algoritmos.md). Sem URL inventada.
- **Exercícios na plataforma**: solução de referência passa em todos os testes e o starter compila e falha
  (`npx tsx scripts/check-exercises.ts <filtro>`). Testes determinísticos, cada um bem abaixo de 6 s.
- **Verificações de cada lote** (todas verdes antes do commit): `npm run typecheck`,
  `npm run validate:content`, `npx tsx scripts/check-exercises.ts <filtro do lote>` (quando houver exercício),
  `npm run seed` (sem `--reset`).
- **Commit + push por lote**, mensagem em português no padrão do repositório (`feat(pratica): ...`), terminando
  com a linha `Co-Authored-By` indicada na sessão. Comandos git prefixados com `rtk`.
- **Ambiente local é compartilhado e tem pouca memória**:
  - não reiniciar nem matar o servidor de desenvolvimento (porta 3000); se precisar dele parado, avise;
  - nunca `docker volume prune`, `docker system prune` nem mexer nos containers `pw-postgres`, `pw-redis` e
    `supabase_*`, exceto o que o lote C manda criar (banco `pw_sandbox` e papel `pw_runner`);
  - não subir clusters nem containers extras.
- Mudança de schema Prisma: `npx prisma db push` (o projeto não usa migrations) e `npx prisma generate`.
- Invalidação de cache: as páginas usam Redis com prefixos (`pw:exercise:v2:`, `pw:lesson:v2:`,
  `pw:outline:v2`); toda ação que muda progresso invalida o prefixo correspondente, como as ações existentes.
