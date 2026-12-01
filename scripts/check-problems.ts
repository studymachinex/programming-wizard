/**
 * Verifica todos os problemas do LeetCode em content/problems/*.json:
 * existe, é gratuito, não se repete entre arquivos e a dificuldade bate com a do LeetCode.
 * Também confere a organização por padrão (agrupado, na ordem de lib/patterns.ts, do fácil ao difícil).
 *
 * Uso:
 *   npx tsx scripts/check-problems.ts                 verifica tudo (usa scripts/.cache/leetcode.json)
 *   npx tsx scripts/check-problems.ts --probe a b c   consulta slugs avulsos (candidatos) e imprime o resultado
 */
import { promises as fs } from "node:fs";
import path from "node:path";
import { patternIndex } from "../lib/patterns";

type Info = { title: string; difficulty: "Easy" | "Medium" | "Hard"; isPaidOnly: boolean };
type Problem = { slug: string; url: string; difficulty: string; pattern?: string; title: string };

const PROBLEMS_DIR = path.join("content", "problems");
const CACHE_FILE = path.join("scripts", ".cache", "leetcode.json");
const QUERY = "query q($s:String!){question(titleSlug:$s){title titleSlug difficulty isPaidOnly}}";
const DIFF: Record<string, string> = { Easy: "facil", Medium: "medio", Hard: "dificil" };
const RANK: Record<string, number> = { facil: 0, medio: 1, dificil: 2 };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function loadCache(): Promise<Record<string, Info>> {
  try {
    return JSON.parse(await fs.readFile(CACHE_FILE, "utf8"));
  } catch {
    return {};
  }
}

async function saveCache(cache: Record<string, Info>) {
  await fs.mkdir(path.dirname(CACHE_FILE), { recursive: true });
  await fs.writeFile(CACHE_FILE, JSON.stringify(cache, null, 2) + "\n");
}

async function query(slug: string): Promise<Info | null> {
  const res = await fetch("https://leetcode.com/graphql", {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": "Mozilla/5.0 (compatible; problem-checker)" },
    body: JSON.stringify({ query: QUERY, variables: { s: slug } }),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} ao consultar ${slug}`);
  const json = (await res.json()) as { data?: { question: (Info & { titleSlug: string }) | null } };
  const q = json.data?.question;
  return q ? { title: q.title, difficulty: q.difficulty, isPaidOnly: q.isPaidOnly } : null;
}

/** Consulta os slugs que ainda não estão no cache (pausa de ~300 ms entre chamadas). */
async function resolve(slugs: string[], cache: Record<string, Info>) {
  const missing: string[] = [];
  const pending = slugs.filter((s) => !cache[s]);
  let first = true;
  for (const slug of pending) {
    if (!first) await sleep(300);
    first = false;
    const info = await query(slug);
    if (info) cache[slug] = info;
    else missing.push(slug);
  }
  if (pending.length) await saveCache(cache);
  return missing;
}

function leetcodeSlug(url: string): string | null {
  const u = new URL(url);
  if (!/(^|\.)leetcode\.com$/.test(u.hostname)) return null;
  return /^\/problems\/([a-z0-9-]+)/.exec(u.pathname)?.[1] ?? null;
}

async function probe(slugs: string[]) {
  const used = new Map<string, string>();
  for (const file of (await fs.readdir(PROBLEMS_DIR)).filter((f) => f.endsWith(".json"))) {
    for (const p of JSON.parse(await fs.readFile(path.join(PROBLEMS_DIR, file), "utf8")) as Problem[]) {
      const lc = leetcodeSlug(p.url);
      if (lc) used.set(lc, `${file}/${p.slug}`);
    }
  }
  const cache = await loadCache();
  const missing = await resolve(slugs, cache);
  for (const s of slugs) {
    const i = cache[s];
    console.log(
      (i ? `${i.isPaidOnly ? "PAGO   " : "gratis "} ${i.difficulty.padEnd(6)} ${s}  (${i.title})` : `NAO EXISTE ${s}`) +
        (used.has(s) ? `  <-- JA USADO em ${used.get(s)}` : "")
    );
  }
  if (missing.length) process.exitCode = 1;
}

async function main() {
  const probeAt = process.argv.indexOf("--probe");
  if (probeAt !== -1) return probe(process.argv.slice(probeAt + 1));

  const errors: string[] = [];
  const files = (await fs.readdir(PROBLEMS_DIR)).filter((f) => f.endsWith(".json")).sort();
  const all: { file: string; problem: Problem; lc: string | null }[] = [];
  for (const file of files) {
    const list = JSON.parse(await fs.readFile(path.join(PROBLEMS_DIR, file), "utf8")) as Problem[];
    for (const problem of list) all.push({ file, problem, lc: leetcodeSlug(problem.url) });
  }

  // duplicatas (mesmo slug do LeetCode). Entre arquivos organizados por padrão (as trilhas de algoritmos)
  // é erro. Reuso de um problema clássico em outra trilha (docker, redes...) é antigo e só gera aviso.
  const byPattern = new Set(all.filter((a) => a.problem.pattern).map((a) => a.file));
  const seen = new Map<string, { file: string; slug: string }>();
  const warnings: string[] = [];
  for (const { file, problem, lc } of all) {
    if (!lc) continue;
    const prev = seen.get(lc);
    if (!prev) {
      seen.set(lc, { file, slug: problem.slug });
      continue;
    }
    const msg = `duplicado: ${lc} (${prev.file}/${prev.slug} e ${file}/${problem.slug})`;
    if (byPattern.has(prev.file) && byPattern.has(file)) errors.push(msg);
    else warnings.push(msg);
  }

  // existência, gratuidade e dificuldade
  const cache = await loadCache();
  const lcSlugs = [...seen.keys()];
  const cachedBefore = lcSlugs.filter((s) => cache[s]).length;
  const missing = await resolve(lcSlugs, cache);
  for (const s of missing) errors.push(`não existe no LeetCode: ${s} (${seen.get(s)?.file}/${seen.get(s)?.slug})`);
  for (const { file, problem, lc } of all) {
    if (!lc || !cache[lc]) continue;
    const info = cache[lc];
    if (info.isPaidOnly) errors.push(`pago: ${lc} (${file}/${problem.slug})`);
    if (DIFF[info.difficulty] !== problem.difficulty) {
      errors.push(`dificuldade divergente: ${file}/${problem.slug} está "${problem.difficulty}", LeetCode diz ${info.difficulty}`);
    }
  }

  // organização por padrão: agrupado, na ordem de lib/patterns.ts, do fácil ao difícil
  for (const file of files) {
    const list = all.filter((a) => a.file === file).map((a) => a.problem);
    if (!list.some((p) => p.pattern)) continue;
    let lastPattern = -1;
    let lastRank = 0;
    for (const p of list) {
      if (!p.pattern) {
        errors.push(`${file}/${p.slug}: sem pattern em arquivo organizado por padrão`);
        continue;
      }
      const idx = patternIndex(p.pattern);
      if (idx < lastPattern) errors.push(`${file}/${p.slug}: padrão "${p.pattern}" fora da ordem de lib/patterns.ts`);
      if (idx !== lastPattern) lastRank = 0;
      lastPattern = Math.max(lastPattern, idx);
      const rank = RANK[p.difficulty] ?? 0;
      if (rank < lastRank) errors.push(`${file}/${p.slug}: ${p.difficulty} depois de dificuldade maior no padrão "${p.pattern}"`);
      lastRank = Math.max(lastRank, rank);
    }
  }

  const nonLc = all.filter((a) => !a.lc && /leetcode/i.test(a.problem.url));
  for (const a of nonLc) errors.push(`URL do LeetCode fora do formato /problems/<slug>: ${a.problem.url}`);

  console.log(
    `${lcSlugs.length} problemas do LeetCode em ${files.length} arquivos (${cachedBefore} do cache, ${lcSlugs.length - cachedBefore} consultados).`
  );
  if (warnings.length) console.log(`⚠ ${warnings.length} reuso(s) de problema em outras trilhas (aviso, use --verbose para listar).`);
  if (process.argv.includes("--verbose")) for (const w of warnings) console.log(`   ${w}`);
  if (errors.length) {
    for (const e of errors) console.error(`❌ ${e}`);
    process.exit(1);
  }
  console.log("✅ Todos gratuitos, existentes, sem duplicatas e com a dificuldade do LeetCode.");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
