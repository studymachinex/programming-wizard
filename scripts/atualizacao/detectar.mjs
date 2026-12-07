/**
 * Detecção do que está desatualizado (docs/specs/atualizacao/README.md, seção 1). Fonte única: o servidor Next
 * (lib/atualizacao.ts), os scripts e os testes importam este módulo. Só `node:*`, mais o `pg` carregado sob demanda
 * (se faltar, o banco fica "desconhecido" e a detecção continua com o que dá para ver nos arquivos).
 *
 * Tudo recebe `root` (a pasta do projeto): nenhuma função assume `process.cwd()`.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/** Marcas gravadas na tabela AppMeta por quem aplica cada coisa. */
export const MARCAS = ["esquema", "indices", "sandbox", "conteudo"];

const ARQ = {
  schema: "prisma/schema.prisma",
  indices: "prisma/sql/indexes.sql",
  sandbox: "scripts/setup-sql-sandbox.mjs",
  seed: "prisma/seed.ts",
  contentSchema: "lib/content-schema.ts",
  requisitosPython: "runner/python/requirements.txt",
};
const IGNORADOS = new Set(["__pycache__", ".DS_Store", "Thumbs.db", "desktop.ini"]);
const URL_PADRAO = "postgresql://wizard:wizard@localhost:5434/programming_wizard";

// ------------------------------------------------------------------ hashes
/** `\r\n` vira `\n` para o checkout no Windows e no Linux darem o mesmo valor. */
export function normalizar(buf) {
  if (buf.indexOf(13) === -1) return buf;
  const saida = Buffer.allocUnsafe(buf.length);
  let n = 0;
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] === 13 && buf[i + 1] === 10) continue;
    saida[n++] = buf[i];
  }
  return saida.subarray(0, n);
}

/** Hash de um conjunto de arquivos: ordem alfabética do caminho relativo (com `/`), caminho e tamanho entram junto. */
export function hashArquivos(root, rels) {
  const h = createHash("sha256");
  for (const rel of [...rels].sort(comparar)) {
    let conteudo;
    try {
      conteudo = normalizar(fs.readFileSync(path.join(root, ...rel.split("/"))));
    } catch {
      h.update(`${rel}\0ausente\0`);
      continue;
    }
    h.update(`${rel}\0${conteudo.length}\0`);
    h.update(conteudo);
    h.update("\0");
  }
  return h.digest("hex");
}

/** Comparação por unidade de código (não por idioma): a ordem tem que ser igual em qualquer máquina. */
function comparar(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

export const hashArquivo = (root, rel) => hashArquivos(root, [rel]);

/** Lista de `content/**` (sem lixo gerado, como __pycache__) mais o seed e o schema do conteúdo, com stat de cada um. */
export function listarConteudo(root) {
  const achados = [];
  const andar = (dirAbs, dirRel) => {
    let entradas;
    try {
      entradas = fs.readdirSync(dirAbs, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entradas) {
      if (IGNORADOS.has(e.name) || e.name.endsWith(".pyc")) continue;
      const rel = `${dirRel}/${e.name}`;
      const abs = path.join(dirAbs, e.name);
      if (e.isDirectory()) andar(abs, rel);
      else if (e.isFile()) achados.push({ rel, abs });
    }
  };
  andar(path.join(root, "content"), "content");
  for (const rel of [ARQ.seed, ARQ.contentSchema]) achados.push({ rel, abs: path.join(root, ...rel.split("/")) });
  achados.sort((a, b) => comparar(a.rel, b.rel));
  return achados;
}

/**
 * "Assinatura barata" do conteúdo: caminho + tamanho + mtime de cada arquivo (só `stat`). Se não mudou, o hash
 * de 15 MB não precisa ser recalculado.
 */
function assinar(lista) {
  const h = createHash("sha1");
  for (const f of lista) {
    let s;
    try {
      s = fs.statSync(f.abs);
    } catch {
      h.update(`${f.rel}:ausente\n`);
      continue;
    }
    h.update(`${f.rel}:${s.size}:${Math.trunc(s.mtimeMs)}\n`);
  }
  return h.digest("hex");
}

export function criarCache() {
  return { conteudo: null, dependencias: null };
}

/** Hash do conteúdo, reaproveitando o último quando a assinatura barata não mudou. */
export function hashConteudo(root, cache = criarCache()) {
  const lista = listarConteudo(root);
  const assinatura = assinar(lista);
  if (cache.conteudo?.assinatura === assinatura) return { hash: cache.conteudo.hash, arquivos: lista.length, reutilizado: true };
  const hash = hashArquivos(
    root,
    lista.map((f) => f.rel),
  );
  cache.conteudo = { assinatura, hash };
  return { hash, arquivos: lista.length, reutilizado: false };
}

export function hashesDoProjeto(root, cache = criarCache()) {
  return {
    esquema: hashArquivo(root, ARQ.schema),
    indices: hashArquivo(root, ARQ.indices),
    sandbox: hashArquivo(root, ARQ.sandbox),
    conteudo: hashConteudo(root, cache).hash,
  };
}

/** Hash de uma marca, calculado sob demanda (é o valor que `marcar.mjs` grava). */
export function hashDaMarca(root, marca, cache) {
  if (marca === "conteudo") return hashConteudo(root, cache).hash;
  const rel = { esquema: ARQ.schema, indices: ARQ.indices, sandbox: ARQ.sandbox }[marca];
  if (!rel) throw new Error(`Marca desconhecida: ${marca}`);
  return hashArquivo(root, rel);
}

// ------------------------------------------------------------------ dependências, cliente e Python
const lerTexto = (file) => {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
};

function mtime(file) {
  try {
    return Math.trunc(fs.statSync(file).mtimeMs);
  } catch {
    return 0;
  }
}

/** Versão instalada em node_modules de cada dependência direta do package.json contra a do package-lock.json. */
export function verificarDependencias(root, cache = criarCache()) {
  const pkgFile = path.join(root, "package.json");
  const lockFile = path.join(root, "package-lock.json");
  const nm = path.join(root, "node_modules");
  const assinatura = [pkgFile, lockFile, nm, path.join(nm, ".package-lock.json")].map(mtime).join(":");
  if (cache.dependencias?.assinatura === assinatura) return cache.dependencias.resultado;

  const resultado = calcularDependencias(root);
  cache.dependencias = { assinatura, resultado };
  return resultado;
}

export function calcularDependencias(root) {
  let pkg;
  let lock;
  try {
    pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  } catch {
    return { emDia: true, divergentes: [], detalhe: "Sem package.json." };
  }
  try {
    lock = JSON.parse(fs.readFileSync(path.join(root, "package-lock.json"), "utf8"));
  } catch {
    return { emDia: true, divergentes: [], detalhe: "Sem package-lock.json: nada para comparar." };
  }
  const opcionais = new Set(Object.keys(pkg.optionalDependencies ?? {}));
  const nomes = [...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.devDependencies ?? {}), ...opcionais];
  const divergentes = [];
  for (const nome of nomes) {
    const esperada = lock.packages?.[`node_modules/${nome}`]?.version ?? null;
    let instalada = null;
    try {
      instalada = JSON.parse(fs.readFileSync(path.join(root, "node_modules", ...nome.split("/"), "package.json"), "utf8")).version ?? null;
    } catch {
      /* não instalada */
    }
    if (instalada === null && opcionais.has(nome)) continue;
    if (instalada !== esperada) divergentes.push({ nome, instalada, esperada });
  }
  return {
    emDia: divergentes.length === 0,
    divergentes,
    detalhe: divergentes.length ? `${divergentes.length} dependência(s) diferem do package-lock.json (ex.: ${divergentes[0].nome}).` : undefined,
  };
}

/** O Prisma Client gerado tem que ter sido gerado a partir do schema atual. */
export function verificarCliente(root) {
  const atual = lerTexto(path.join(root, ARQ.schema));
  const gerado = lerTexto(path.join(root, "node_modules", ".prisma", "client", "schema.prisma"));
  if (gerado === null) return { emDia: false, detalhe: "O Prisma Client ainda não foi gerado." };
  const igual = atual !== null && atual.replace(/\r\n/g, "\n") === gerado.replace(/\r\n/g, "\n");
  return { emDia: igual, detalhe: igual ? undefined : "O schema do Prisma mudou desde que o client foi gerado." };
}

/** Só se o venv já existir: o carimbo tem que bater com o hash do requirements.txt (mesma regra do setup-python-runner). */
export function verificarPython(root) {
  const venv = path.join(root, ".runner", "py");
  if (!fs.existsSync(venv)) return { aplicavel: false, emDia: true };
  const carimbo = lerTexto(path.join(venv, ".pw-stamp"));
  let hash = null;
  try {
    hash = createHash("sha256").update(fs.readFileSync(path.join(root, ...ARQ.requisitosPython.split("/")))).digest("hex");
  } catch {
    return { aplicavel: false, emDia: true };
  }
  const emDia = carimbo !== null && carimbo.trim() === hash;
  return { aplicavel: true, emDia, detalhe: emDia ? undefined : "As bibliotecas Python dos exercícios mudaram." };
}

// ------------------------------------------------------------------ .env e banco
/** Lê o .env sem sobrescrever o que já está no ambiente (mesma regra dos outros scripts). */
export function carregarDotEnv(root) {
  try {
    for (const line of fs.readFileSync(path.join(root, ".env"), "utf8").split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
      if (!m || process.env[m[1]] !== undefined) continue;
      process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, "$2");
    }
  } catch {
    /* sem .env */
  }
}

/** Conexão do banco do app. O `?schema=` do Prisma não é parâmetro do pg: vira search_path. */
export function conexaoBanco(root) {
  carregarDotEnv(root);
  const bruta = process.env.DATABASE_URL || URL_PADRAO;
  let schema = null;
  let conexao = bruta;
  let host = "localhost";
  try {
    const url = new URL(bruta);
    host = url.hostname;
    const s = url.searchParams.get("schema");
    if (s && /^[A-Za-z_][A-Za-z0-9_]*$/.test(s)) schema = s;
    url.search = "";
    conexao = url.toString();
  } catch {
    /* deixa o pg reclamar */
  }
  return { conexao, schema, host, local: ["localhost", "127.0.0.1", "[::1]", "::1"].includes(host) };
}

async function carregarPg() {
  try {
    const mod = await import("pg");
    return mod.default ?? mod;
  } catch {
    return null;
  }
}

/** Abre uma conexão com `timeoutMs` para conectar. Devolve `{ client }` ou `{ erro, semPg? }`. */
export async function conectarBanco(root, timeoutMs = 2000) {
  const pg = await carregarPg();
  if (!pg) return { erro: "O módulo pg não está instalado.", semPg: true };
  const { conexao, schema } = conexaoBanco(root);
  const client = new pg.Client({
    connectionString: conexao,
    connectionTimeoutMillis: timeoutMs,
    query_timeout: timeoutMs + 1000,
    ...(schema ? { options: `-c search_path=${schema}` } : {}),
  });
  client.on("error", () => {
    /* queda da conexão depois de aberta: quem usa já terminou */
  });
  try {
    await client.connect();
    return { client };
  } catch (e) {
    try {
      await client.end();
    } catch {
      /* ignora */
    }
    return { erro: e?.code === "ECONNREFUSED" || e?.code === "ETIMEDOUT" ? "Conexão recusada." : String(e?.message ?? e).slice(0, 200) };
  }
}

/**
 * Lê o que a detecção precisa do banco com UMA conexão: se responde, as marcas de AppMeta (tabela ausente = nunca
 * aplicado) e se há trilhas (para distinguir a primeira configuração).
 */
export async function consultarBanco(root, { timeoutMs = 2000 } = {}) {
  const c = await conectarBanco(root, timeoutMs);
  if (!c.client) return { ok: false, desconhecido: Boolean(c.semPg), erro: c.erro };
  const { client } = c;
  try {
    await client.query("SELECT 1");
    const marcas = {};
    let tabelaAusente = false;
    try {
      const r = await client.query('SELECT "key", "value" FROM "AppMeta"');
      for (const linha of r.rows) marcas[linha.key] = linha.value;
    } catch (e) {
      if (e?.code !== "42P01") throw e;
      tabelaAusente = true;
    }
    let temTrilhas = false;
    if (Object.keys(marcas).length === 0) {
      try {
        temTrilhas = Number((await client.query('SELECT count(*)::int AS n FROM "Track"')).rows[0].n) > 0;
      } catch (e) {
        if (e?.code !== "42P01") throw e;
      }
    }
    return { ok: true, marcas, tabelaAusente, temTrilhas };
  } catch (e) {
    return { ok: false, erro: String(e?.message ?? e).slice(0, 200) };
  } finally {
    try {
      await client.end();
    } catch {
      /* ignora */
    }
  }
}

/** Grava uma marca em AppMeta (cria a tabela, com o mesmo formato do Prisma, se ainda não existir). */
export async function gravarMarca(client, chave, valor) {
  await client.query('CREATE TABLE IF NOT EXISTS "AppMeta" ("key" TEXT NOT NULL, "value" TEXT NOT NULL, "updatedAt" TIMESTAMP(3) NOT NULL, CONSTRAINT "AppMeta_pkey" PRIMARY KEY ("key"))');
  await client.query('INSERT INTO "AppMeta" ("key", "value", "updatedAt") VALUES ($1, $2, now()) ON CONFLICT ("key") DO UPDATE SET "value" = EXCLUDED."value", "updatedAt" = now()', [chave, valor]);
}

// ------------------------------------------------------------------ resultado
/**
 * @typedef {{ emDia: boolean | null, detalhe?: string }} Item
 * Resultado da detecção. `bloqueia`: a tela trava. `dispensavel`: só índices/sandbox/conteúdo/Python pendentes.
 */
export async function detectar(root, { cache = criarCache(), timeoutBancoMs = 2000, banco } = {}) {
  const dependencias = verificarDependencias(root, cache);
  const cliente = verificarCliente(root);
  const python = verificarPython(root);
  const hashes = hashesDoProjeto(root, cache);
  const b = banco ?? (await consultarBanco(root, { timeoutMs: timeoutBancoMs }));

  const itens = {
    dependencias: { emDia: dependencias.emDia, detalhe: dependencias.detalhe },
    cliente: { emDia: cliente.emDia, detalhe: cliente.detalhe },
    esquema: { emDia: null },
    indices: { emDia: null },
    sandbox: { emDia: null },
    conteudo: { emDia: null },
    python: { emDia: python.emDia, aplicavel: python.aplicavel, detalhe: python.detalhe },
  };
  let primeiraConfiguracao = false;
  if (b.ok) {
    for (const m of MARCAS) {
      const gravado = b.marcas[m];
      itens[m] = { emDia: gravado === hashes[m], detalhe: gravado === undefined ? "nunca aplicado" : gravado === hashes[m] ? undefined : "mudou" };
    }
    primeiraConfiguracao = Object.keys(b.marcas).length === 0 && !b.temTrilhas;
  }

  const bancoFora = !b.ok;
  const bloqueia = bancoFora || !itens.dependencias.emDia || !itens.cliente.emDia || itens.esquema.emDia === false;
  const pendentesDispensaveis = ["indices", "sandbox", "conteudo", "python"].filter((k) => itens[k].emDia === false);
  const dispensavel = !bloqueia && pendentesDispensaveis.length > 0;
  const pendentes = ["dependencias", "cliente", "esquema", ...pendentesDispensaveis].filter((k) => itens[k].emDia === false);
  const assinatura = createHash("sha1")
    .update(bancoFora ? "banco" : pendentes.map((k) => `${k}=${hashes[k] ?? ""}`).join("|"))
    .digest("hex")
    .slice(0, 16);

  return {
    banco: { ok: Boolean(b.ok), desconhecido: Boolean(b.desconhecido), erro: b.ok ? undefined : b.erro },
    primeiraConfiguracao,
    itens,
    hashes,
    bloqueia,
    dispensavel,
    assinatura,
  };
}
