import { randomBytes } from "node:crypto";
import pg from "pg";
import type { SqlCheck } from "@/lib/content-schema";

/**
 * Executor de exercícios de SQL (docs/specs/pratica/sql.md).
 *
 * O código do aluno roda no banco `pw_sandbox`, com o papel `pw_runner` (sem superusuário, com
 * statement_timeout de 3 s), dentro de BEGIN ... ROLLBACK e de um schema novo por execução. A
 * referência roda numa segunda transação idêntica e os resultados são comparados. O Prisma do app
 * não é usado aqui: o sandbox é outro banco e outro papel.
 */

export type SqlTable = {
  columns: string[];
  /** Até DISPLAY_ROWS linhas; `null` é NULL do banco. */
  rows: (string | null)[][];
  total: number;
  truncated: boolean;
};

export type SqlRunResult =
  | {
      language: "sql";
      status: "passed" | "failed";
      mode: SqlCheck["mode"];
      durationMs: number;
      student: SqlTable;
      /** Diferenças resumidas, sem revelar os valores esperados. */
      diff: string[];
      plan?: { nodes: string[]; problems: string[] };
      /** Só vem quando falhou e o aluno pediu (`showExpected`). */
      expected?: SqlTable;
    }
  | {
      language: "sql";
      status: "error";
      kind: "refused" | "postgres" | "internal";
      durationMs: number;
      message: string;
      detail?: string;
      hint?: string;
      /** Linha (1-based) do código do aluno, quando o Postgres informa a posição. */
      line?: number;
    };

export const MAX_CODE_CHARS = 20_000;
const DISPLAY_ROWS = 50;
/** Teto de linhas lidas em memória por consulta (aluno e referência): além disso, a consulta é recusada. */
export const MAX_ROWS = 10_000;
const STATEMENT_TIMEOUT_MS = 3_000;

// ------------------------------------------------------------------ conexão

function runnerUrl(): string {
  if (process.env.SQL_RUNNER_URL) return process.env.SQL_RUNNER_URL;
  let host = "localhost";
  let port = "5434";
  try {
    const db = new URL(process.env.DATABASE_URL ?? "");
    host = db.hostname || host;
    port = db.port || port;
  } catch {
    /* usa o padrão do docker-compose */
  }
  const password = encodeURIComponent(process.env.SQL_RUNNER_PASSWORD || "runner");
  return `postgresql://pw_runner:${password}@${host}:${port}/pw_sandbox`;
}

const globalForPool = globalThis as unknown as { __pwSqlPool?: pg.Pool };

function getPool(): pg.Pool {
  if (!globalForPool.__pwSqlPool) {
    const pool = new pg.Pool({
      connectionString: runnerUrl(),
      max: 2,
      idleTimeoutMillis: 10_000,
      connectionTimeoutMillis: 4_000,
      query_timeout: STATEMENT_TIMEOUT_MS + 3_000,
    });
    pool.on("error", () => {
      /* conexões ociosas que caem não devem derrubar o processo */
    });
    globalForPool.__pwSqlPool = pool;
  }
  return globalForPool.__pwSqlPool;
}

/** Encerra o pool (scripts de linha de comando precisam disso para o processo terminar). */
export async function closeSqlPool(): Promise<void> {
  const pool = globalForPool.__pwSqlPool;
  globalForPool.__pwSqlPool = undefined;
  await pool?.end().catch(() => {});
}

// ------------------------------------------------------------------ recusas

/** Troca comentários, strings e corpos entre `$$` por espaços/marcadores, mantendo o resto. */
function stripSql(code: string): string {
  let out = "";
  let i = 0;
  while (i < code.length) {
    const c = code[i];
    const next = code[i + 1];
    if (c === "-" && next === "-") {
      while (i < code.length && code[i] !== "\n") i++;
      out += " ";
    } else if (c === "/" && next === "*") {
      let depth = 1;
      i += 2;
      while (i < code.length && depth > 0) {
        if (code[i] === "/" && code[i + 1] === "*") (depth++, (i += 2));
        else if (code[i] === "*" && code[i + 1] === "/") (depth--, (i += 2));
        else i++;
      }
      out += " ";
    } else if (c === "'") {
      i++;
      while (i < code.length) {
        if (code[i] === "'" && code[i + 1] === "'") i += 2;
        else if (code[i] === "'") break;
        else i++;
      }
      i++;
      out += "''";
    } else if (c === "$") {
      const tag = /^\$[A-Za-z_\u0080-￿]*[A-Za-z0-9_\u0080-￿]*\$/.exec(code.slice(i));
      const m = tag && !/^\$\d/.test(tag[0]) ? tag[0] : null;
      if (m) {
        const end = code.indexOf(m, i + m.length);
        i = end === -1 ? code.length : end + m.length;
        out += "''";
      } else {
        out += c;
        i++;
      }
    } else if (c === '"') {
      let j = i + 1;
      while (j < code.length && !(code[j] === '"' && code[j + 1] !== '"')) j += code[j] === '"' ? 2 : 1;
      out += code.slice(i, j + 1);
      i = j + 1;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

/**
 * Acha a última instrução do código (separada por `;` fora de strings, comentários e `$$`).
 * Devolve o texto dela, sem comentários/strings (para classificar), e a posição de início em `code`.
 */
function lastStatement(code: string): { start: number; end: number; plain: string } | null {
  const cuts: number[] = [];
  let i = 0;
  while (i < code.length) {
    const c = code[i];
    const next = code[i + 1];
    if (c === "-" && next === "-") {
      while (i < code.length && code[i] !== "\n") i++;
    } else if (c === "/" && next === "*") {
      let depth = 1;
      i += 2;
      while (i < code.length && depth > 0) {
        if (code[i] === "/" && code[i + 1] === "*") (depth++, (i += 2));
        else if (code[i] === "*" && code[i + 1] === "/") (depth--, (i += 2));
        else i++;
      }
    } else if (c === "'") {
      i++;
      while (i < code.length) {
        if (code[i] === "'" && code[i + 1] === "'") i += 2;
        else if (code[i] === "'") break;
        else i++;
      }
      i++;
    } else if (c === '"') {
      i++;
      while (i < code.length) {
        if (code[i] === '"' && code[i + 1] === '"') i += 2;
        else if (code[i] === '"') break;
        else i++;
      }
      i++;
    } else if (c === "$") {
      const tag = /^\$[A-Za-z_\u0080-\uffff]*[A-Za-z0-9_\u0080-\uffff]*\$/.exec(code.slice(i, i + 80));
      const m = tag && !/^\$\d/.test(tag[0]) ? tag[0] : null;
      if (m) {
        const end = code.indexOf(m, i + m.length);
        i = end === -1 ? code.length : end + m.length;
      } else i++;
    } else {
      if (c === ";") cuts.push(i);
      i++;
    }
  }
  const bounds = [-1, ...cuts, code.length];
  for (let k = bounds.length - 1; k > 0; k--) {
    const start = bounds[k - 1] + 1;
    const end = bounds[k];
    const plain = stripSql(code.slice(start, end)).trim();
    if (plain) return { start, end, plain };
  }
  return null;
}

const REFUSALS: { test: RegExp; message: string }[] = [
  { test: /^copy\b/, message: "COPY não é permitido aqui (lê e escreve arquivos do servidor). Use INSERT ... SELECT." },
  { test: /^create\s+(or\s+replace\s+)?extension\b/, message: "CREATE EXTENSION não é permitido no ambiente de prática." },
  { test: /^alter\s+system\b/, message: "ALTER SYSTEM não é permitido: ele mudaria a configuração do servidor." },
  { test: /^(set|reset)\s+(session\s+|local\s+)?role\b/, message: "SET ROLE não é permitido: o exercício roda sempre com o mesmo papel." },
  { test: /^(set|reset)\s+(session\s+|local\s+)?session\s+authorization\b/, message: "SET SESSION AUTHORIZATION não é permitido." },
  { test: /^(set|reset)\s+(session\s+)?authorization\b/, message: "SET SESSION AUTHORIZATION não é permitido." },
  { test: /^vacuum\b/, message: "VACUUM não é permitido aqui (ele não roda dentro de uma transação)." },
  { test: /^create\s+(unique\s+)?index\s+concurrently\b/, message: "CREATE INDEX CONCURRENTLY não é permitido aqui: use CREATE INDEX comum." },
  { test: /^(commit|rollback|end|abort|prepare\s+transaction)\b/, message: "COMMIT, ROLLBACK e END não são permitidos: o ambiente controla a transação e desfaz tudo no final." },
  { test: /^(set|reset)\s+(session\s+|local\s+)?(statement_timeout|lock_timeout|idle_in_transaction_session_timeout)\b/, message: "Os limites de tempo do ambiente não podem ser alterados." },
];

/** Devolve a mensagem de recusa (em português) ou null se o código pode rodar. */
export function refuseReason(code: string): string | null {
  const stripped = stripSql(code);
  if (/\bset_config\s*\(/i.test(stripped)) return "set_config() não é permitido no ambiente de prática.";
  for (const raw of stripped.split(";")) {
    const statement = raw.trim().replace(/\s+/g, " ").toLowerCase();
    if (!statement) continue;
    for (const rule of REFUSALS) if (rule.test.test(statement)) return rule.message;
    if (/^do\b/.test(statement)) {
      const lang = /\blanguage\s+("?)(\w+)\1/.exec(statement)?.[2];
      if (lang && lang !== "plpgsql") return `DO com linguagem ${lang} não é permitido; use plpgsql.`;
    }
  }
  return null;
}

// ------------------------------------------------------------------ erros do Postgres

const ERROR_TITLES: Record<string, string> = {
  "42601": "Erro de sintaxe",
  "42703": "Coluna inexistente",
  "42P01": "Tabela ou visão inexistente",
  "42P07": "Esse nome já existe (tabela, índice ou visão)",
  "42883": "Função ou operador inexistente para esses tipos",
  "42702": "Nome de coluna ambíguo: qualifique com o alias da tabela",
  "42803": "Coluna fora do GROUP BY e sem agregação",
  "42804": "Tipos incompatíveis",
  "42809": "Objeto de tipo errado para essa operação",
  "42P10": "Coluna inválida no ORDER BY, GROUP BY ou ON CONFLICT",
  "42P18": "Não consegui deduzir o tipo de um parâmetro ou valor",
  "42501": "Sem permissão para essa operação",
  "22012": "Divisão por zero",
  "22P02": "Valor com formato inválido para o tipo",
  "22007": "Data ou hora com formato inválido",
  "22003": "Número fora do intervalo do tipo",
  "22001": "Texto longo demais para a coluna",
  "21000": "A subconsulta devolveu mais de uma linha onde só cabe uma",
  "23502": "Violação de NOT NULL",
  "23503": "Violação de chave estrangeira",
  "23505": "Violação de unicidade (UNIQUE ou chave primária)",
  "23514": "Violação de CHECK",
  "23P01": "Violação de constraint de exclusão",
  "40P01": "Deadlock detectado",
  "55P03": "Não foi possível obter o lock",
  "57014": `A consulta passou do limite de ${STATEMENT_TIMEOUT_MS / 1000} s e foi cancelada`,
  "25P02": "A transação já estava abortada por um erro anterior",
};

function lineOf(code: string, position: number): number {
  return code.slice(0, Math.max(0, position - 1)).split("\n").length;
}

type PgError = Error & { code?: string; position?: string; hint?: string; detail?: string; severity?: string };

function translateError(error: unknown, code: string | null): Extract<SqlRunResult, { status: "error" }> {
  const e = error as PgError;
  const sqlstate = e.code && /^[0-9A-Z]{5}$/.test(e.code) ? e.code : undefined;
  if (!sqlstate) {
    const refused = /ECONNREFUSED|ENOTFOUND|password authentication|does not exist|timeout exceeded when trying to connect|Connection terminated/i.test(e.message ?? "");
    const timedOut = /Query read timeout/i.test(e.message ?? "");
    return {
      language: "sql",
      status: "error",
      kind: "internal",
      durationMs: 0,
      message: timedOut
        ? `A execução passou do limite de ${STATEMENT_TIMEOUT_MS / 1000} s.`
        : refused
          ? "Não consegui conectar ao banco de prática. Rode `npm run db:sandbox` e confira se o container pw-postgres está de pé."
          : "Falha inesperada ao executar a consulta.",
      detail: e.message,
    };
  }
  const title = ERROR_TITLES[sqlstate] ?? `Erro do PostgreSQL (${sqlstate})`;
  const position = e.position ? Number(e.position) : NaN;
  return {
    language: "sql",
    status: "error",
    kind: "postgres",
    durationMs: 0,
    message: title,
    detail: [e.message, e.detail].filter(Boolean).join("\n"),
    hint: e.hint,
    line: code && Number.isFinite(position) ? lineOf(code, position) : undefined,
  };
}

// ------------------------------------------------------------------ execução

type Cell = string | null;
type RawTable = { columns: string[]; types: number[]; rows: Cell[][] };

const NUMERIC_OIDS = new Set([20, 21, 23, 700, 701, 1700, 26, 790]);

const typeParsers = {
  getTypeParser: (oid: number) => (oid === 16 ? (v: string) => (v === "t" ? "true" : v === "f" ? "false" : v) : (v: string) => v),
};

/** Valor canônico para comparar: números sem zeros à direita, floats sem ruído de arredondamento. */
function canonical(value: Cell, oid: number): Cell {
  if (value === null) return null;
  if (NUMERIC_OIDS.has(oid)) {
    if (oid === 700 || oid === 701) {
      const n = Number(value);
      return Number.isFinite(n) ? String(Number(n.toPrecision(12))) : value;
    }
    if (/^-?\d+\.\d+$/.test(value)) return value.replace(/0+$/, "").replace(/\.$/, "").replace(/^-0$/, "0");
    if (/^-0$/.test(value)) return "0";
  }
  return value;
}

type Tx = {
  client: pg.PoolClient;
  schema: string;
  /** Posição do código do aluno no texto enviado, para traduzir `position`. */
  query: (text: string) => Promise<pg.QueryResult[]>;
};

async function query(client: pg.PoolClient, text: string): Promise<pg.QueryResult[]> {
  const res = (await client.query({ text, rowMode: "array", types: typeParsers } as pg.QueryConfig)) as unknown as pg.QueryResult | pg.QueryResult[];
  return Array.isArray(res) ? res : [res];
}

function toTable(results: pg.QueryResult[]): RawTable | null {
  for (let i = results.length - 1; i >= 0; i--) {
    const r = results[i];
    if (r.fields && r.fields.length > 0) return fromResult(r);
  }
  return null;
}

function fromResult(r: pg.QueryResult): RawTable {
  return {
    columns: r.fields.map((f) => f.name),
    types: r.fields.map((f) => f.dataTypeID),
    rows: (r.rows as Cell[][]).map((row) => row.map((v, c) => canonical(v === undefined ? null : v, r.fields[c].dataTypeID))),
  };
}

const CURSOR = "pw_cursor";
const CURSOR_PREFIX = `DECLARE ${CURSOR} NO SCROLL CURSOR FOR `;

/** A instrução é uma consulta que cabe num cursor (SELECT/WITH/VALUES/TABLE, sem INTO nem escrita). */
function isCursorQuery(plain: string): boolean {
  const p = plain.replace(/\s+/g, " ").toLowerCase();
  if (!/^(select|with|values|table|\()/.test(p)) return false;
  if (/\b(insert|update|delete|merge)\b/.test(p.replace(/\bfor\s+(no\s+key\s+)?update\b/g, ""))) return false;
  if (/^select\b/.test(p) && /\binto\b/.test(p)) return false;
  if (/\bbegin\s+atomic\b/.test(p)) return false;
  return true;
}

const tooManyRows = (who: "student" | "reference" | "check") =>
  new RunnerError({
    language: "sql",
    status: "error",
    kind: who === "student" ? "refused" : "internal",
    durationMs: 0,
    message:
      who === "student"
        ? `A consulta devolveu mais de ${MAX_ROWS.toLocaleString("pt-BR").replace(/\u00a0|\./g, " ")} linhas; confira os JOINs e os filtros, ou agregue o resultado.`
        : "A solução de referência ou a verificação do exercício devolveu linhas demais. Avise o autor do exercício.",
  });

/**
 * Roda o código e devolve a tabela da última instrução que devolve linhas. Se a última instrução é uma
 * consulta, ela roda por cursor e só lê `MAX_ROWS + 1` linhas: uma consulta que gera milhões de linhas
 * falha rápido, sem encher a memória do Node. O restante do código roda como antes.
 */
async function runCapped(client: pg.PoolClient, code: string, who: "student" | "reference" | "check"): Promise<RawTable | null> {
  const last = lastStatement(code);
  if (!last || !isCursorQuery(last.plain)) return toTable(await query(client, code));
  if (last.start > 0 && code.slice(0, last.start).trim()) await query(client, code.slice(0, last.start));
  try {
    await client.query(CURSOR_PREFIX + code.slice(last.start, last.end));
  } catch (error) {
    const e = error as PgError;
    if (e.position) e.position = String(Number(e.position) - CURSOR_PREFIX.length + last.start);
    throw error;
  }
  const res = (await client.query({ text: `FETCH FORWARD ${MAX_ROWS + 1} FROM ${CURSOR}`, rowMode: "array", types: typeParsers } as pg.QueryConfig)) as unknown as pg.QueryResult;
  if (res.rows.length > MAX_ROWS) throw tooManyRows(who);
  await client.query(`CLOSE ${CURSOR}`);
  return fromResult(res);
}

class RunnerError extends Error {
  constructor(public readonly result: Extract<SqlRunResult, { status: "error" }>) {
    super(result.message);
  }
}

/** Abre BEGIN, cria o schema, roda `setupSql` e entrega o cliente a `body`; sempre faz ROLLBACK. */
async function inTransaction<T>(setupSql: string, body: (tx: Tx) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  let broken = false;
  try {
    const schema = `ex_${randomBytes(6).toString("hex")}`;
    await client.query("BEGIN");
    await client.query(`SET LOCAL statement_timeout = '${STATEMENT_TIMEOUT_MS}ms'`);
    await client.query("SET LOCAL TimeZone = 'UTC'");
    await client.query(`CREATE SCHEMA ${schema}`);
    await client.query(`SET LOCAL search_path = ${schema}`);
    try {
      await query(client, setupSql);
    } catch (error) {
      const translated = translateError(error, null);
      throw new RunnerError({ ...translated, message: `Falha no esquema do exercício: ${translated.message}`, line: undefined });
    }
    return await body({ client, schema, query: (text) => query(client, text) });
  } catch (error) {
    if ((error as { code?: string }).code === undefined && !(error instanceof RunnerError)) broken = true;
    throw error;
  } finally {
    try {
      if (!broken) {
        await client.query("ROLLBACK");
        // locks de sessão (advisory) e estado de sessão não são desfeitos pelo ROLLBACK e vazariam para a próxima execução
        await client.query("DISCARD ALL");
      }
    } catch {
      broken = true;
    }
    client.release(broken);
  }
}

type Outcome = { table: RawTable | null; planNodes?: string[] };

/** Roda o código e, conforme o modo, a consulta de verificação. */
async function runOnce(code: string, setupSql: string, check: SqlCheck, who: "student" | "reference"): Promise<Outcome> {
  return inTransaction(setupSql, async (tx) => {
    let table: RawTable | null;
    try {
      table = await runCapped(tx.client, code, who);
    } catch (error) {
      if (error instanceof RunnerError) throw error;
      throw new RunnerError(translateError(error, code));
    }
    if (check.mode === "result") return { table };
    try {
      if (check.mode === "plan") {
        const tables = await tx.client.query("SELECT quote_ident(tablename) AS t FROM pg_tables WHERE schemaname = $1", [tx.schema]);
        for (const row of tables.rows) await tx.client.query(`ANALYZE ${tx.schema}.${row.t}`);
        const explain = await tx.client.query(`EXPLAIN (FORMAT JSON) ${check.query}`);
        const plan = explain.rows[0]["QUERY PLAN"];
        const root = (Array.isArray(plan) ? plan[0] : plan).Plan;
        const nodes: string[] = [];
        const walk = (node: Record<string, unknown>) => {
          // O JSON do EXPLAIN separa o tipo do join (Anti, Semi, Left...) do nome do nó: junta como no texto ("Hash Anti Join").
          let type = String(node["Node Type"]);
          const joinType = node["Join Type"] ? String(node["Join Type"]) : "Inner";
          if (joinType !== "Inner" && /(Hash|Merge) Join$|^Nested Loop$/.test(type)) type = `${type.replace(/ Join$/, "")} ${joinType} Join`;
          const parts = [type];
          if (node["Index Name"]) parts.push(`using ${node["Index Name"]}`);
          if (node["Relation Name"]) parts.push(`on ${node["Relation Name"]}`);
          nodes.push(parts.join(" "));
          for (const child of (node["Plans"] as Record<string, unknown>[] | undefined) ?? []) walk(child);
        };
        walk(root);
        return { table: await runCapped(tx.client, check.query, "check"), planNodes: nodes };
      }
      return { table: await runCapped(tx.client, check.query, "check") };
    } catch (error) {
      if (error instanceof RunnerError) throw error;
      const translated = translateError(error, null);
      throw new RunnerError({ ...translated, message: `Falha na verificação do resultado: ${translated.message}`, line: undefined });
    }
  });
}

// ------------------------------------------------------------------ comparação

const q = (name: string) => `\`${name}\``;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const rowKey = (row: Cell[]) => JSON.stringify(row);

function compare(student: RawTable, reference: RawTable, ordered: boolean): string[] {
  const diff: string[] = [];
  const same = student.columns.length === reference.columns.length && student.columns.every((c, i) => c === reference.columns[i]);
  if (student.columns.length !== reference.columns.length) {
    diff.push(`Esperava ${plural(reference.columns.length, "coluna", "colunas")}, mas a consulta devolveu ${student.columns.length}.`);
  }
  if (!same) {
    const missing = reference.columns.filter((c) => !student.columns.includes(c));
    const extra = student.columns.filter((c) => !reference.columns.includes(c));
    if (missing.length) diff.push(`Faltam as colunas ${missing.map(q).join(", ")}.`);
    if (extra.length) diff.push(`Colunas que não foram pedidas: ${extra.map(q).join(", ")}.`);
    if (!missing.length && !extra.length) diff.push("As colunas estão certas, mas fora da ordem pedida no enunciado.");
    return diff;
  }

  const delta = student.rows.length - reference.rows.length;
  if (delta > 0) diff.push(`${plural(delta, "linha a mais", "linhas a mais")} do que o esperado.`);
  else if (delta < 0) diff.push(`${plural(-delta, "linha a menos", "linhas a menos")} do que o esperado.`);

  const counts = new Map<string, number>();
  for (const row of reference.rows) counts.set(rowKey(row), (counts.get(rowKey(row)) ?? 0) + 1);
  let unexpected = 0;
  for (const row of student.rows) {
    const key = rowKey(row);
    const left = counts.get(key) ?? 0;
    if (left > 0) counts.set(key, left - 1);
    else unexpected++;
  }
  const missingRows = [...counts.values()].reduce((a, b) => a + b, 0);

  if (unexpected > 0 || missingRows > 0) {
    if (unexpected > 0 && missingRows > 0) {
      diff.push(`${plural(unexpected, "linha devolvida não bate", "linhas devolvidas não batem")} com o esperado e ${plural(missingRows, "linha esperada não apareceu", "linhas esperadas não apareceram")}.`);
    } else if (unexpected > 0 && delta <= 0) diff.push(`${plural(unexpected, "linha devolvida não bate", "linhas devolvidas não batem")} com o esperado.`);
    else if (missingRows > 0 && delta >= 0) diff.push(`${plural(missingRows, "linha esperada não apareceu", "linhas esperadas não apareceram")}.`);
    if (ordered && delta === 0) {
      const n = Math.min(student.rows.length, reference.rows.length);
      for (let i = 0; i < n; i++) {
        const col = student.rows[i].findIndex((v, c) => v !== reference.rows[i][c]);
        if (col !== -1) {
          diff.push(`Primeira diferença: coluna ${q(student.columns[col])} na linha ${i + 1}.`);
          break;
        }
      }
    }
    return diff;
  }

  if (ordered && delta === 0) {
    for (let i = 0; i < student.rows.length; i++) {
      const col = student.rows[i].findIndex((v, c) => v !== reference.rows[i][c]);
      if (col !== -1) {
        diff.push(`As linhas estão certas, mas na ordem errada: coluna ${q(student.columns[col])} diferente na linha ${i + 1}.`);
        break;
      }
    }
  }
  return diff;
}

function display(table: RawTable): SqlTable {
  return { columns: table.columns, rows: table.rows.slice(0, DISPLAY_ROWS), total: table.rows.length, truncated: table.rows.length > DISPLAY_ROWS };
}

// ------------------------------------------------------------------ API

export async function runSqlExercise({
  code,
  setupSql,
  solutionCode,
  check,
  showExpected = false,
}: {
  code: string;
  setupSql: string;
  solutionCode: string;
  check: SqlCheck;
  showExpected?: boolean;
}): Promise<SqlRunResult> {
  const started = Date.now();
  const fail = (partial: Omit<Extract<SqlRunResult, { status: "error" }>, "language" | "status" | "durationMs">): SqlRunResult => ({
    language: "sql",
    status: "error",
    durationMs: Date.now() - started,
    ...partial,
  });

  if (!code.trim()) return fail({ kind: "refused", message: "Escreva a consulta antes de rodar." });
  if (code.length > MAX_CODE_CHARS) return fail({ kind: "refused", message: `Código grande demais (máximo ${MAX_CODE_CHARS} caracteres).` });
  const refusal = refuseReason(code);
  if (refusal) return fail({ kind: "refused", message: refusal });

  try {
    const studentOutcome = await runOnce(code, setupSql, check, "student");
    const referenceOutcome = await runOnce(solutionCode, setupSql, check, "reference");
    const reference = referenceOutcome.table;
    const student = studentOutcome.table;

    if (!reference) return fail({ kind: "internal", message: "A solução de referência não devolveu resultado. Avise o autor do exercício." });
    if (!student) {
      return fail({
        kind: "postgres",
        message: check.mode === "result" ? "Sua consulta não devolveu um resultado" : "A consulta de verificação não devolveu resultado",
        detail: check.mode === "result" ? "O último comando precisa ser um SELECT (ou devolver linhas com RETURNING)." : undefined,
      });
    }
    const ordered = check.mode === "result" ? check.ordered : check.mode === "state";
    const diff = compare(student, reference, ordered);

    let planProblems: string[] = [];
    if (check.mode === "plan") {
      const nodes = studentOutcome.planNodes ?? [];
      for (const pattern of check.mustUse) {
        if (!nodes.some((n) => new RegExp(pattern).test(n))) planProblems.push(`O plano da consulta deveria usar ${q(pattern.replaceAll("|", " ou "))}, e não usou.`);
      }
      for (const pattern of check.mustNotUse) {
        const hit = nodes.find((n) => new RegExp(pattern).test(n));
        if (hit) planProblems.push(`O plano ainda contém ${q(hit)}.`);
      }
      planProblems = [...new Set(planProblems)];
    }

    const passed = diff.length === 0 && planProblems.length === 0;
    return {
      language: "sql",
      status: passed ? "passed" : "failed",
      mode: check.mode,
      durationMs: Date.now() - started,
      student: display(student),
      diff,
      plan: check.mode === "plan" ? { nodes: studentOutcome.planNodes ?? [], problems: planProblems } : undefined,
      expected: !passed && showExpected ? display(reference) : undefined,
    };
  } catch (error) {
    if (error instanceof RunnerError) return { ...error.result, durationMs: Date.now() - started };
    return { ...translateError(error, null), durationMs: Date.now() - started };
  }
}
