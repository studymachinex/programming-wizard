# Lote C: SQL na plataforma

Hoje o runner só executa Java. Este lote cria um **executor de SQL** sobre o Postgres local e enche a trilha
`sql-postgres` de exercícios.

## Sandbox (C1)

- Banco `pw_sandbox` no **mesmo** container `pw-postgres`, dono `pw_runner` (papel com LOGIN, sem SUPERUSER,
  sem CREATEDB, sem CREATEROLE). `REVOKE CONNECT ON DATABASE programming_wizard FROM PUBLIC` **não** deve ser
  feito (quebra o app); em vez disso, `REVOKE ALL ON DATABASE programming_wizard FROM pw_runner` e conferir que
  `pw_runner` não conecta lá.
- Script idempotente `scripts/setup-sql-sandbox.mjs` (rodado pelo `npm run setup` e à mão com
  `npm run db:sandbox`): conecta com o `DATABASE_URL` do app, cria papel e banco se não existirem, define
  `ALTER ROLE pw_runner SET statement_timeout = '3s'`, `idle_in_transaction_session_timeout = '5s'`,
  `work_mem = '8MB'`. Senha do papel vem de `SQL_RUNNER_PASSWORD` (padrão local `runner`, documentado no
  `.env.example`). Nova variável `SQL_RUNNER_URL`.
- Dependências novas: `pg` (+ `@types/pg`) e `@codemirror/lang-sql`.

## Formato do exercício SQL

`exerciseSchema` ganha `language: "java" | "sql"` (padrão `"java"`). Para `sql`:

```jsonc
{
  "language": "sql",
  "setupSql": "CREATE TABLE ...; INSERT INTO ...;", // esquema e dados; roda antes do código do aluno
  "starterCode": "-- escreva a consulta\nSELECT ...",
  "solutionCode": "SELECT ...",
  "check": { "mode": "result", "ordered": true }
  // ou { "mode": "state", "query": "SELECT ... FROM ... ORDER BY 1" }   -> DDL/DML: compara o estado depois
  // ou { "mode": "plan", "query": "SELECT ...", "mustUse": ["Index Scan|Index Only Scan|Bitmap Index Scan"],
  //      "mustNotUse": ["Seq Scan on pedidos"] }                      -> índice: aluno cria o índice, o
  //                                                                       plano da query fixa é verificado
  //                                                                       (EXPLAIN em JSON, não ANALYZE)
}
```

No banco (`Exercise`): colunas `language String @default("java")`, `setupSql String? @db.Text`,
`check Json?`. O campo `tests` continua obrigatório para Java; para SQL guarda `""`. O schema zod usa
`discriminatedUnion` (ou `superRefine`) para exigir os campos certos de cada linguagem.

## Executor (`lib/runner/sql.ts`)

```ts
runSqlExercise({ code, setupSql, solutionCode, check }): Promise<SqlRunResult>
```

- Uma conexão `pg` por execução (pool pequeno, máx. 2), `SQL_RUNNER_URL`.
- Tudo dentro de `BEGIN ... ROLLBACK`: `SET LOCAL search_path` para um schema novo
  (`CREATE SCHEMA ex_<aleatório>`), `setupSql`, depois o código. Nada persiste.
- A referência roda numa **segunda transação** idêntica com `solutionCode`; compara-se o resultado do aluno
  com o da referência (assim o exercício não precisa de "resposta esperada" escrita à mão).
- Comparação:
  - `result`: mesmas colunas (nome e quantidade) e mesmas linhas; `ordered: false` compara como multiconjunto.
    Valores normalizados (números como string canônica, datas ISO, `null`).
  - `state`: roda `check.query` depois do código do aluno e depois da referência, e compara.
  - `plan`: roda o código do aluno (que cria índices etc.), faz `ANALYZE` nas tabelas do setup, roda
    `EXPLAIN (FORMAT JSON) check.query` e testa `mustUse`/`mustNotUse` como regex nos nós do plano; também
    compara o resultado de `check.query` com o da referência.
- Recusa, antes de executar: `COPY ... PROGRAM`, `COPY ... TO/FROM` arquivo, `CREATE EXTENSION`,
  `ALTER SYSTEM`, `SET ROLE`, `SET SESSION AUTHORIZATION`, `DO` com linguagem diferente de `plpgsql`,
  `VACUUM`, `CREATE INDEX CONCURRENTLY`, `COMMIT`/`ROLLBACK` no código do aluno. Mensagem clara em português.
- Limites: código até 20 000 caracteres, até 500 linhas devolvidas (as demais cortadas com aviso),
  `statement_timeout` de 3 s.
- Resultado devolvido à interface: `passed | failed | error`, as primeiras 50 linhas do aluno em tabela, as
  da referência **só** quando falhou e o aluno pediu "mostrar esperado" (botão), a diferença resumida
  ("3 linhas a mais", "coluna `total` diferente na linha 4") e o erro do Postgres traduzido quando houver.

`app/api/run/route.ts` escolhe o executor pela `language` do exercício. A interface do exercício
(`components/code-runner.tsx`, `components/code-editor.tsx`) usa `sql()` do CodeMirror quando
`language === "sql"` e mostra a tabela de resultado no lugar da lista de testes JUnit. O cronômetro do lote B
funciona igual.

`scripts/check-exercises.ts` passa a rodar também SQL: a referência precisa dar `passed` contra si mesma
**e** o starter precisa falhar (não pode ser igual à solução, e se rodar sem erro precisa dar resultado
diferente).

## Exercícios (~80)

Arquivos em `content/tracks/sql-postgres/exercises/sql-<modulo>-<tema>.json` e listados no `exercises` do
módulo em `track.json`. Dataset recorrente e original: uma loja (`clientes`, `pedidos`, `itens_pedido`,
`produtos`, `categorias`, `pagamentos`, `funcionarios` com gerente) com poucas dezenas de linhas, pensado para
cada pegadinha aparecer (NULL, empate, cliente sem pedido, pedido sem pagamento, duplicata). Cada exercício
monta só as tabelas de que precisa.

| Módulo | Qtde | Temas |
|---|---|---|
| fundamentos-sql | 20 | filtros com NULL e `IS DISTINCT FROM`; `ORDER BY` com empate e `NULLS LAST`; paginação com `LIMIT/OFFSET`; INNER vs LEFT (cliente sem pedido); anti-join (`NOT EXISTS` vs `NOT IN` com NULL); FULL JOIN para conciliação; self-join (funcionário e gerente); GROUP BY com HAVING; `COUNT(*)` vs `COUNT(col)`; `COUNT(DISTINCT)`; agregação condicional com `FILTER`; `CASE`; `COALESCE`; datas (`date_trunc`, intervalos); `UNION` vs `UNION ALL`; duplicatas por chave natural; top-1 por grupo com `DISTINCT ON` |
| modelagem | 12 | (modo `state`) criar tabelas com PK, FK com `ON DELETE`, `UNIQUE` composto, `CHECK`, `NOT NULL`, `DEFAULT`; normalizar uma tabela repetida em duas; tabela associativa N:N; `ENUM` vs `CHECK`; tipos certos (`numeric` para dinheiro, `timestamptz`); constraint de exclusão com `daterange`; coluna gerada |
| consultas-avancadas | 25 | subquery correlacionada vs JOIN; CTE simples e encadeada; CTE recursiva (árvore de categorias, hierarquia de gerentes, caminho em grafo); `ROW_NUMBER`, `RANK`, `DENSE_RANK` (top-N por grupo); `LAG/LEAD` (variação mês a mês, dias consecutivos); running total e média móvel com frame; `NTILE` e percentis (`percentile_cont`); gaps and islands; `LATERAL` (últimos 3 pedidos por cliente); pivot com `FILTER`; `GROUPING SETS/ROLLUP`; `UPSERT` (`ON CONFLICT`) e `RETURNING` (modo `state`); `UPDATE ... FROM`; `DELETE` de duplicatas mantendo a mais recente |
| performance | 12 | (modo `plan`) índice simples para filtro seletivo; composto na ordem certa (igualdade antes de faixa); índice parcial; índice de expressão (`lower(email)`); índice que cobre (`INCLUDE`) para index-only scan; índice para `ORDER BY ... LIMIT`; reescrever `OR` em `UNION ALL`; função na coluna que mata o índice; paginação por keyset em vez de `OFFSET`; `EXISTS` vs `IN` grande; agregação pré-calculada; achar o N+1 (escrever uma query que substitui N consultas) |
| postgres-producao | 11 | JSONB (`->`, `->>`, `@>`, `jsonb_path_query`), índice GIN para `@>` (modo `plan`); full-text (`to_tsvector`, `ts_rank`); particionamento por faixa (modo `state`: criar partições e conferir roteamento); `generate_series` para preencher dias sem venda; `SKIP LOCKED` para fila de jobs (modo `state`, consulta que pega 1 job); advisory lock (consulta que devolve o lock certo); sequência e `RETURNING` em lote |

Cada exercício: enunciado com o contexto do negócio e o formato de saída **explícito** (colunas, ordem);
2–4 dicas progressivas; `estimatedMinutes` realista; dificuldade calibrada.

## Problemas LeetCode SQL (C3, ~40)

Somar a `content/problems/sql-postgres.json` (hoje 14) cerca de 40 problemas **gratuitos** de banco de dados
do LeetCode, verificados como em algoritmos.md (o `check-problems.ts` cobre este arquivo também), com
`pattern` vazio, `topic` (ex.: "Window function", "Self-join") e `moduleSlug` do módulo certo.

## Lotes

- **C1**: sandbox, executor, rota, editor, check-exercises para SQL e os 10 primeiros exercícios de
  `fundamentos-sql`. O revisor confere o visual (editor SQL, tabela de resultado, erro traduzido).
- **C2**: os ~70 restantes.
- **C3**: os ~40 problemas LeetCode SQL.
