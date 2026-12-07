/**
 * Cria (de forma idempotente) o papel `pw_runner` e o banco `pw_sandbox` usados pelo executor de SQL.
 * Conecta com o DATABASE_URL do app (usuário dono do cluster) e roda no mesmo container do Postgres.
 *
 * Uso: npm run db:sandbox
 * Senha do papel: SQL_RUNNER_PASSWORD (padrão local "runner"; troque se expuser a porta).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import { marcar } from "./atualizacao/marcar.mjs";

function loadDotEnv() {
  try {
    const text = readFileSync(path.join(process.cwd(), ".env"), "utf8");
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
      if (!m || process.env[m[1]] !== undefined) continue;
      process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, "$2");
    }
  } catch {
    /* sem .env: usa só o ambiente */
  }
}
loadDotEnv();

const ROLE = "pw_runner";
const SANDBOX = "pw_sandbox";
const password = process.env.SQL_RUNNER_PASSWORD || "runner";

const adminUrl = new URL(process.env.DATABASE_URL ?? "postgresql://wizard:wizard@localhost:5434/programming_wizard");
adminUrl.search = "";
const appDatabase = decodeURIComponent(adminUrl.pathname.slice(1)) || "programming_wizard";

const client = new pg.Client({ connectionString: adminUrl.toString() });
await client.connect();
try {
  const lit = async (value) => (await client.query("SELECT quote_literal($1) AS v", [value])).rows[0].v;
  const ident = async (value) => (await client.query("SELECT quote_ident($1) AS v", [value])).rows[0].v;

  const role = await client.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [ROLE]);
  const attrs = "LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT CONNECTION LIMIT 10";
  await client.query(`${role.rowCount ? "ALTER" : "CREATE"} ROLE ${ROLE} ${attrs} PASSWORD ${await lit(password)}`);
  await client.query(`ALTER ROLE ${ROLE} SET statement_timeout = '3s'`);
  await client.query(`ALTER ROLE ${ROLE} SET idle_in_transaction_session_timeout = '5s'`);
  await client.query(`ALTER ROLE ${ROLE} SET work_mem = '8MB'`);

  const db = await client.query("SELECT 1 FROM pg_database WHERE datname = $1", [SANDBOX]);
  if (!db.rowCount) await client.query(`CREATE DATABASE ${SANDBOX} OWNER ${ROLE}`);
  else await client.query(`ALTER DATABASE ${SANDBOX} OWNER TO ${ROLE}`);

  // O CONNECT padrão vem do PUBLIC, então revogar só do pw_runner não basta: tira do PUBLIC e
  // devolve explicitamente ao dono do app (o superusuário já conecta de qualquer jeito).
  const owner = await ident(adminUrl.username ? decodeURIComponent(adminUrl.username) : "wizard");
  const app = await ident(appDatabase);
  await client.query(`REVOKE ALL ON DATABASE ${app} FROM PUBLIC`);
  await client.query(`GRANT ALL ON DATABASE ${app} TO ${owner}`);
  await client.query(`REVOKE ALL ON DATABASE ${app} FROM ${ROLE}`);
  await client.query(`REVOKE ALL ON DATABASE ${SANDBOX} FROM PUBLIC`);
  await client.query(`GRANT ALL ON DATABASE ${SANDBOX} TO ${ROLE}`);
  console.log(`✓ papel ${ROLE} e banco ${SANDBOX} prontos (timeout 3 s, sem acesso a ${appDatabase}).`);
} finally {
  await client.end();
}

// Marca no banco que este script já rodou (a plataforma usa isso para saber se há o que atualizar).
const marca = await marcar("sandbox", process.cwd());
if (!marca.ok) console.warn(`Aviso: não consegui gravar a marca do executor de SQL (${marca.erro}). Isso só faz a plataforma oferecer a atualização de novo.`);
