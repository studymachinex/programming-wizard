/**
 * Testes rápidos do executor de SQL (precisa do sandbox: `npm run db:sandbox`).
 * Uso: npx tsx scripts/test-sql-runner.ts
 */
import type { SqlCheck } from "../lib/content-schema";
import { closeSqlPool, refuseReason, runSqlExercise, type SqlRunResult } from "../lib/runner/sql";

const setup = `
CREATE TABLE t (id int PRIMARY KEY, nome text, valor numeric(10,2));
INSERT INTO t VALUES (1,'a',10.50),(2,'b',NULL),(3,'c',7);
`;
const big = `CREATE TABLE p (id int PRIMARY KEY, cliente int, nota text);
INSERT INTO p SELECT g, g % 500, 'x' FROM generate_series(1, 30000) g;`;

let failures = 0;
function expect(name: string, ok: boolean | undefined, extra?: unknown) {
  if (!ok) failures++;
  console.log(`${ok ? "✓" : "✗"} ${name}${ok ? "" : ` -> ${JSON.stringify(extra)}`}`);
}
const run = (code: string, check: Parameters<typeof runSqlExercise>[0]["check"], solutionCode: string, setupSql = setup, showExpected = false) =>
  runSqlExercise({ code, setupSql, solutionCode, check, showExpected });
const status = (r: SqlRunResult) => r.status;

async function main() {
  const ref = "SELECT id, nome FROM t WHERE valor IS NOT NULL ORDER BY id";
  let r = await run("select id, nome from t where valor is not null order by id desc", { mode: "result", ordered: false }, ref);
  expect("resultado igual (ordered=false, ordem diferente)", status(r) === "passed", r);
  r = await run("select id, nome from t where valor is not null order by id desc", { mode: "result", ordered: true }, ref);
  expect("ordered=true e ordem errada falha", status(r) === "failed" && r.status === "failed" && r.diff.some((d) => d.includes("ordem errada")), r);
  r = await run("SELECT id, nome FROM t", { mode: "result", ordered: false }, ref);
  expect("linha a mais", r.status === "failed" && r.diff.some((d) => d.includes("a mais")), r);
  r = await run("SELECT id, nome AS n FROM t", { mode: "result", ordered: false }, ref);
  expect("coluna diferente", r.status === "failed" && r.diff.some((d) => d.includes("`nome`")), r);
  r = await run("SELECT id, nome FROM t", { mode: "result", ordered: false }, ref, setup, true);
  expect("expected só com showExpected", r.status === "failed" && r.expected?.rows.length === 2, r);
  r = await run("SELECT id, nome FROM t", { mode: "result", ordered: false }, ref);
  expect("expected ausente por padrão", r.status === "failed" && !r.expected, r);
  r = await run("SELECT 1 AS id, 'a' AS nome", { mode: "result", ordered: false }, "SELECT 1.0::numeric AS id, 'a' AS nome");
  expect("numérico normalizado (1 = 1.0)", status(r) === "passed", r);

  const stateCheck = { mode: "state", query: "SELECT id, nome FROM t ORDER BY id" } as const;
  r = await run("DELETE FROM t WHERE valor IS NULL", stateCheck, "DELETE FROM t WHERE id = 2");
  expect("state igual", status(r) === "passed", r);
  r = await run("DELETE FROM t WHERE id = 1", stateCheck, "DELETE FROM t WHERE id = 2");
  expect("state diferente", status(r) === "failed", r);

  const planCheck: SqlCheck = { mode: "plan", query: "SELECT * FROM p WHERE cliente = 7", mustUse: ["Index Scan|Index Only Scan|Bitmap Index Scan"], mustNotUse: ["Seq Scan on p"] };
  r = await run("CREATE INDEX ON p (cliente)", planCheck, "CREATE INDEX idx_p_cliente ON p (cliente)", big);
  expect("plan com índice passa", status(r) === "passed", r);
  r = await run("SELECT 1", planCheck, "CREATE INDEX idx_p_cliente ON p (cliente)", big);
  expect("plan sem índice falha com mensagem", r.status === "failed" && (r.plan?.problems.length ?? 0) > 0, r);

  for (const bad of ["COPY t TO PROGRAM 'ls'", "copy t from '/etc/passwd'", "CREATE EXTENSION dblink", "ALTER SYSTEM SET work_mem='1GB'", "SET ROLE wizard", "SET SESSION AUTHORIZATION wizard", "DO LANGUAGE plperl $$ $$", "DO $$ BEGIN END $$ LANGUAGE plpython3u", "VACUUM t", "CREATE INDEX CONCURRENTLY i ON t(id)", "COMMIT", "SELECT 1; ROLLBACK", "SET statement_timeout = 0"]) {
    expect(`recusa: ${bad}`, refuseReason(bad) !== null, refuseReason(bad));
  }
  for (const good of ["SELECT 'COPY x' AS a -- COMMIT", "DO $$ BEGIN PERFORM 1; END $$", "SELECT $q$ ROLLBACK; $q$", "/* VACUUM */ SELECT 1", "SELECT \"end\" FROM t"]) {
    expect(`aceita: ${good}`, refuseReason(good) === null, refuseReason(good));
  }
  r = await run("COMMIT", { mode: "result", ordered: false }, ref);
  expect("recusa chega como erro", r.status === "error" && r.kind === "refused", r);

  r = await run("SELECT pg_sleep(5)", { mode: "result", ordered: false }, ref);
  expect("timeout traduzido", r.status === "error" && r.message.includes("limite de 3 s"), r);
  r = await run("SELECT id, nome\nFORM t", { mode: "result", ordered: false }, ref);
  expect("sintaxe traduzida com linha", r.status === "error" && r.message === "Erro de sintaxe" && r.line === 2, r);
  r = await run("SELECT nada FROM t", { mode: "result", ordered: false }, ref);
  expect("coluna inexistente", r.status === "error" && r.message === "Coluna inexistente", r);
  r = await run("SELECT 1/0", { mode: "result", ordered: false }, ref);
  expect("divisão por zero", r.status === "error" && r.message === "Divisão por zero", r);
  r = await run("SELECT * FROM public.pg_nao_existe", { mode: "result", ordered: false }, ref);
  expect("tabela inexistente", r.status === "error" && r.message.startsWith("Tabela"), r);
  r = await run("SELECT current_user AS u, current_schema() AS s", { mode: "result", ordered: false }, "SELECT 'pw_runner' AS u, 'x' AS s");
  expect("roda como pw_runner", r.status === "failed" && r.student.rows[0][0] === "pw_runner" && r.student.rows[0][1]?.startsWith("ex_"), r);

  // nada persiste entre execuções
  await run("CREATE TABLE vazou (a int)", { mode: "result", ordered: false }, ref);
  r = await run("SELECT to_regclass('vazou')::text AS r", { mode: "result", ordered: false }, "SELECT NULL::text AS r");
  expect("nada persiste", status(r) === "passed", r);


  // teto de linhas lidas (cursor)
  const rss0 = process.memoryUsage().rss;
  const t0 = Date.now();
  r = await run("SELECT g FROM generate_series(1, 5000000) g", { mode: "result", ordered: false }, ref);
  const rssGrowthMb = (process.memoryUsage().rss - rss0) / 1024 / 1024;
  expect("5 milhões de linhas: erro claro", r.status === "error" && r.message.includes("mais de 10 000 linhas") && r.message.includes("JOINs"), r);
  expect("5 milhões de linhas: rápido e leve", Date.now() - t0 < 2500 && rssGrowthMb < 150, { ms: Date.now() - t0, rssGrowthMb });
  r = await run("SELECT g FROM generate_series(1, 10000) g", { mode: "result", ordered: false }, "SELECT g FROM generate_series(1, 10000) g");
  expect("exatamente 10 000 linhas passa", status(r) === "passed", r);
  r = await run("SELECT g FROM generate_series(1, 10001) g", { mode: "result", ordered: false }, "SELECT g FROM generate_series(1, 10000) g");
  expect("10 001 linhas recusa", r.status === "error" && r.message.includes("10 000"), r);
  r = await run("SELECT a.g FROM generate_series(1, 3000) a(g), generate_series(1, 3000) b(g) ORDER BY 1", { mode: "result", ordered: false }, ref);
  expect("produto cartesiano com ORDER BY não passa de 3 s nem estoura", r.status === "error", r);
  r = await run("CREATE TABLE x AS SELECT g FROM generate_series(1, 5) g;\nSELECT count(*) AS n FROM x; -- fim", { mode: "result", ordered: false }, "SELECT 5::bigint AS n");
  expect("instruções antes da consulta + comentário no fim", status(r) === "passed", r);
  r = await run("INSERT INTO t VALUES (9, 'z', 1) RETURNING id", { mode: "result", ordered: false }, "SELECT 9 AS id");
  expect("INSERT ... RETURNING continua sem cursor", status(r) === "passed", r);
  r = await run("WITH n AS (INSERT INTO t VALUES (9, 'z', 1) RETURNING id) SELECT id FROM n", { mode: "result", ordered: false }, "SELECT 9 AS id");
  expect("WITH com INSERT cai no caminho sem cursor", status(r) === "passed", r);
  r = await run("SELECT 'a;b' AS x; SELECT 1 AS id, $$;$$ AS p", { mode: "result", ordered: false }, "SELECT 1 AS id, ';' AS p");
  expect("ponto e vírgula em string não separa", status(r) === "passed", r);
  r = await run("SELECT 1;\nSELECT id,\n  nada FROM t", { mode: "result", ordered: false }, ref);
  expect("linha do erro na última consulta (cursor)", r.status === "error" && r.message === "Coluna inexistente" && r.line === 3, r);
  r = await run("SELECT id FROM t WHERE id = 1/0", { mode: "result", ordered: false }, ref);
  expect("erro de execução na consulta por cursor", r.status === "error" && r.message === "Divisão por zero", r);
  r = await run("VALUES (1, 'a')", { mode: "result", ordered: false }, "SELECT 1 AS column1, 'a' AS column2");
  expect("VALUES e TABLE por cursor", status(r) === "passed", r);
  r = await run("TABLE t", { mode: "result", ordered: false }, "SELECT * FROM t");
  expect("TABLE por cursor", status(r) === "passed", r);
  r = await run("SELECT id FROM t WHERE id = 1 FOR UPDATE", { mode: "result", ordered: false }, "SELECT 1 AS id");
  expect("SELECT FOR UPDATE", status(r) === "passed", r);

  // tipo do join no plano e limpeza de estado de sessão
  const antiSetup = "CREATE TABLE a (id int PRIMARY KEY); CREATE TABLE b (a_id int NOT NULL); INSERT INTO a SELECT g FROM generate_series(1, 2000) g; INSERT INTO b SELECT g * 2 FROM generate_series(1, 500) g;";
  const antiCheck: SqlCheck = { mode: "plan", query: "SELECT id FROM a WHERE NOT EXISTS (SELECT 1 FROM b WHERE b.a_id = a.id)", mustUse: ["Anti Join"], mustNotUse: [] };
  r = await run("SELECT 1", antiCheck, "SELECT 1", antiSetup);
  expect("plano mostra Anti Join", r.status === "passed" && r.plan?.nodes.some((n) => /Anti Join/.test(n)), r);
  await run("SELECT pg_advisory_lock(99)", { mode: "result", ordered: false }, ref);
  r = await run("SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND pid = pg_backend_pid()", { mode: "result", ordered: false }, "SELECT 0 AS n");
  expect("lock de sessão não vaza para a próxima execução", status(r) === "passed", r);

  console.log(failures ? `\n${failures} falha(s)` : "\ntudo certo");
  process.exitCode = failures ? 1 : 0;
}
main().finally(closeSqlPool);
