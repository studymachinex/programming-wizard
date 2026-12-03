/**
 * Laboratórios com modelo local (Ollama). Ver docs/specs/ai-engineering/laboratorios.md.
 *
 *   npm run lab                              lista os laboratórios, estado e nota
 *   npm run lab -- <slug>                    copia o starter para labs-workspace/<slug>/ (--recomecar guarda o antigo)
 *   npm run lab -- <slug> --rodar arq.py [args]  roda um arquivo .py do workspace com o venv e o Ollama configurado
 *                                            (os scripts listados em `scriptsTreino` do lab.json usam o venv de treino)
 *   npm run lab:avaliar -- <slug>            confere Ollama e modelo, avalia o workspace e grava o resultado
 *   npm run lab:selftest [-- <slug>]         testa a pwlab e as soluções contra o servidor falso (não grava nada)
 */
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync } from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const TRACKS = path.join(ROOT, "content", "tracks");
// PW_LABS_WORKSPACE redireciona a pasta de trabalho (testes e calibração, sem tocar em labs-workspace/).
const WORKSPACE = process.env.PW_LABS_WORKSPACE ? path.resolve(ROOT, process.env.PW_LABS_WORKSPACE) : path.join(ROOT, "labs-workspace");
const RESULTADOS = path.join(WORKSPACE, ".resultados");
const PY_DIR = path.join(ROOT, "runner", "python");
const venvPython = process.platform === "win32" ? path.join(ROOT, ".runner", "py", "Scripts", "python.exe") : path.join(ROOT, ".runner", "py", "bin", "python");
const venvTreino = process.platform === "win32" ? path.join(ROOT, ".runner", "treino", "Scripts", "python.exe") : path.join(ROOT, ".runner", "treino", "bin", "python");
const TREINO_CACHE = path.join(ROOT, ".runner", "treino-cache");
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const COMANDOS = new Set(["avaliar", "selftest"]);

// Fonte única dos padrões (a mesma que runner/python/pwlab/ollama.py e scripts/ambiente.mjs leem).
const PADROES = JSON.parse(readFileSync(path.join(PY_DIR, "pwlab", "padroes.json"), "utf8"));
const MODELO_PADRAO = PADROES.modelo;
const MODELO_EMBED_PADRAO = PADROES.embeddings;

function loadDotEnv() {
  try {
    for (const line of readFileSync(path.join(ROOT, ".env"), "utf8").split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
      if (!m || process.env[m[1]] !== undefined) continue;
      process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, "$2");
    }
  } catch {
    /* sem .env */
  }
}
loadDotEnv();

function fail(message) {
  console.error(`✗ ${message}`);
  process.exit(1);
}

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function listLabs() {
  const labs = [];
  for (const track of readdirSync(TRACKS, { withFileTypes: true })) {
    const dir = path.join(TRACKS, track.name, "labs");
    if (!track.isDirectory() || !existsSync(dir)) continue;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const meta = entry.isDirectory() ? readJson(path.join(dir, entry.name, "lab.json")) : null;
      if (meta && meta.slug === entry.name) labs.push({ ...meta, track: track.name, dir: path.join(dir, entry.name) });
    }
  }
  return labs.sort((a, b) => a.order - b.order || a.slug.localeCompare(b.slug));
}

/** O slug só vira caminho depois de passar pelo regex e de existir na lista de laboratórios. */
function findLab(slug) {
  if (!slug || !SLUG.test(slug)) fail(`"${slug ?? ""}" não é um slug de laboratório válido. Rode \`npm run lab\` para ver a lista.`);
  const lab = listLabs().find((l) => l.slug === slug);
  if (!lab) fail(`Laboratório "${slug}" não existe. Rode \`npm run lab\` para ver a lista.`);
  return lab;
}

function resultOf(slug) {
  const r = readJson(path.join(RESULTADOS, `${slug}.json`));
  return r && !r.servidor_falso && typeof r.nota === "number" ? r : null;
}

function requireVenv() {
  if (!existsSync(venvPython)) fail("O Python dos exercícios ainda não foi preparado. Rode `npm run runner:python` e tente de novo.");
}

function py(args, opts = {}) {
  return spawnSync(venvPython, args, {
    cwd: ROOT,
    stdio: "inherit",
    windowsHide: true,
    env: { ...process.env, PYTHONPATH: PY_DIR, PYTHONIOENCODING: "utf-8", PYTHONUTF8: "1" },
    ...opts,
  });
}

function rel(p) {
  return path.relative(ROOT, p).split(path.sep).join("/");
}

function pct(n) {
  return `${Math.round(n * 100)}%`;
}

// ---------------------------------------------------------------- comandos
function cmdList() {
  const labs = listLabs();
  if (!labs.length) return console.log("Nenhum laboratório encontrado.");
  console.log("Laboratórios:\n");
  for (const lab of labs) {
    const r = resultOf(lab.slug);
    let estado = existsSync(path.join(WORKSPACE, lab.slug)) ? "em andamento" : "não iniciado";
    if (r) estado = r.nota >= lab.notaMinima ? `concluído (nota ${pct(r.nota)})` : `nota ${pct(r.nota)}, mínimo ${pct(lab.notaMinima)}`;
    console.log(`  ${lab.slug.padEnd(26)} ${String(lab.estimatedMinutes).padStart(4)} min  ${estado}${lab.calibrado ? "" : "  [nota mínima provisória]"}`);
    console.log(`  ${" ".repeat(26)} ${lab.title}`);
  }
  console.log("\nComeçar: npm run lab -- <slug>");
}

function cmdStart(slug, flags) {
  const lab = findLab(slug);
  const dest = path.join(WORKSPACE, lab.slug);
  if (existsSync(dest)) {
    if (!flags.includes("--recomecar")) {
      console.log(`O workspace de ${lab.slug} já existe (${rel(dest)}); não vou sobrescrever.`);
      console.log("Para começar de novo guardando o atual como cópia: npm run lab -- " + `${lab.slug} --recomecar`);
      return nextSteps(lab);
    }
    let n = 1;
    while (existsSync(`${dest}.bak-${n}`)) n += 1;
    renameSync(dest, `${dest}.bak-${n}`);
    console.log(`Workspace anterior guardado como ${rel(dest)}.bak-${n}`);
  }
  mkdirSync(WORKSPACE, { recursive: true });
  cpSync(path.join(lab.dir, "starter"), dest, { recursive: true });
  console.log(`✓ Starter copiado para ${rel(dest)}`);
  nextSteps(lab);
}

function nextSteps(lab) {
  console.log(`\nPróximos passos:\n  1. leia o enunciado: /trilhas/${lab.track}/laboratorios/${lab.slug} (ou o README.md do laboratório)`);
  console.log(`  2. edite labs-workspace/${lab.slug}/solucao.py`);
  console.log(`  3. avalie: npm run lab:avaliar -- ${lab.slug}`);
}

function cmdRun(slug, flags) {
  const lab = findLab(slug);
  const i = flags.indexOf("--rodar");
  const file = flags[i + 1];
  const extra = flags.slice(i + 2);
  if (!file || !/^[A-Za-z0-9_]+\.py$/.test(file)) fail("Use: npm run lab -- <slug> --rodar <arquivo.py> (um arquivo .py da pasta do workspace).");
  const dir = path.join(WORKSPACE, lab.slug);
  if (!existsSync(path.join(dir, file))) fail(`${rel(path.join(dir, file))} não existe. Rode \`npm run lab -- ${lab.slug}\` para criar o workspace.`);
  if ((lab.scriptsTreino ?? []).includes(file)) {
    // Scripts de treino: venv opcional com PyTorch (passo "treino" do painel), cache do Hugging Face dentro do projeto.
    if (!existsSync(venvTreino)) {
      fail("O ambiente de treino não está instalado.\n  Abra o painel \"Configurar ambiente\" da trilha e instale o passo \"Ambiente de treino\", ou rode `npm run ambiente -- instalar treino`.\n  Este laboratório é opcional e exige GPU NVIDIA com 6 GB ou mais.");
    }
    const env = { ...process.env, PYTHONPATH: dir, PYTHONIOENCODING: "utf-8", PYTHONUTF8: "1", HF_HOME: TREINO_CACHE, HF_HUB_DISABLE_TELEMETRY: "1", USE_HUB_KERNELS: "0", PYTHONUNBUFFERED: "1", TOKENIZERS_PARALLELISM: "false" };
    const r = spawnSync(venvTreino, [file, ...extra], { cwd: dir, stdio: "inherit", windowsHide: true, env });
    process.exit(r.status ?? 1);
  }
  requireVenv();
  const r = py([file, ...extra], { cwd: dir, env: { ...process.env, PYTHONPATH: [dir, PY_DIR].join(path.delimiter), PYTHONIOENCODING: "utf-8", PYTHONUTF8: "1" } });
  process.exit(r.status ?? 1);
}

async function preflight(lab) {
  const url = (process.env.OLLAMA_URL || "http://localhost:11434").replace(/\/+$/, "");
  const model = process.env.OLLAMA_MODEL || MODELO_PADRAO;
  const embed = process.env.OLLAMA_EMBED_MODEL || MODELO_EMBED_PADRAO;
  let version;
  let names;
  try {
    const get = async (p) => {
      const res = await fetch(url + p, { signal: AbortSignal.timeout(4000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    };
    version = (await get("/api/version")).version ?? "";
    names = ((await get("/api/tags")).models ?? []).map((m) => m.name ?? m.model);
  } catch {
    fail(
      `O Ollama não respondeu em ${url}.\n  Inicie o servidor (abra o aplicativo ou rode \`ollama serve\`) e tente de novo.\n  Se ele roda em outro endereço, defina OLLAMA_URL no .env (veja o .env.example).\n  Nada foi avaliado nem gravado.`,
    );
  }
  if (version.includes("pwlab-fake")) fail("Esse servidor é o servidor falso da pwlab (só para testes); ele não vale para avaliar. Aponte OLLAMA_URL para um Ollama de verdade.");
  const has = (n) => names.includes(n) || names.includes(`${n}:latest`);
  // Laboratórios sem "chat" (ex.: o de QLoRA, que avalia modelos criados pelo aluno) não exigem o modelo de chat padrão.
  const usaChat = (lab.requer ?? []).some((r) => r === "chat" || r === "tools");
  const needed = [...(usaChat ? [[model, "o modelo de chat"]] : []), ...((lab.requer ?? []).includes("embeddings") ? [[embed, "o modelo de embeddings"]] : [])];
  for (const extra of lab.modelos ?? []) needed.push([extra, "um modelo extra que este laboratório compara"]);
  for (const [n, what] of needed) {
    if (!has(n)) fail(`${what} "${n}" não foi baixado neste Ollama.\n  Rode: ollama pull ${n}\n  (ou escolha outro com OLLAMA_MODEL / OLLAMA_EMBED_MODEL no .env). Nada foi avaliado nem gravado.`);
  }
  console.log(`Ollama ${version} em ${url} | modelo ${model}\n`);
}

async function cmdEvaluate(slug) {
  const lab = findLab(slug);
  const dir = path.join(WORKSPACE, lab.slug);
  if (!existsSync(path.join(dir, "solucao.py"))) fail(`Não achei ${rel(path.join(dir, "solucao.py"))}. Rode \`npm run lab -- ${lab.slug}\` para criar o workspace.`);
  requireVenv();
  await preflight(lab);
  const saida = path.join(RESULTADOS, `${lab.slug}.json`);
  const r = py(["-m", "pwlab.cli", "avaliar", rel(lab.dir), rel(dir), "--saida", rel(saida)]);
  if (r.status !== 0) fail("A avaliação terminou com erro; nenhum resultado foi gravado.");
  const res = resultOf(lab.slug);
  if (res) {
    const ok = res.nota >= lab.notaMinima;
    console.log(`\n${ok ? "✓ Concluído" : "Ainda abaixo do mínimo"}: nota ${pct(res.nota)} (mínimo ${pct(lab.notaMinima)}${lab.calibrado ? "" : ", provisório até a calibração"}).`);
  }
}

function cmdSelftest(slug) {
  requireVenv();
  const labs = slug ? [findLab(slug)] : listLabs();
  let ok = true;
  if (!slug) {
    console.log("== pwlab (cliente, servidor falso, avaliação) ==");
    const t = py(["-m", "pytest", "-q", "-p", "no:cacheprovider", "runner/python/tests/test_pwlab.py"]);
    ok = t.status === 0;
  }
  for (const lab of labs) {
    if (existsSync(path.join(lab.dir, "teste_dados.py"))) {
      console.log(`\n== ${lab.slug}: testes dos dados (sem GPU, sem Ollama) ==`);
      ok = py(["-m", "pytest", "-q", "-p", "no:cacheprovider", rel(path.join(lab.dir, "teste_dados.py"))]).status === 0 && ok;
    }
    console.log(`\n== ${lab.slug}: solução de referência (esperado >= 99%) ==`);
    ok = py(["-m", "pwlab.cli", "avaliar", rel(lab.dir), rel(path.join(lab.dir, "solucao")), "--selftest", "--minimo", "0.99"]).status === 0 && ok;
    console.log(`\n== ${lab.slug}: starter (esperado <= 50%) ==`);
    const starterOk = py(["-m", "pwlab.cli", "avaliar", rel(lab.dir), rel(path.join(lab.dir, "starter")), "--selftest", "--maximo", "0.5"], { stdio: ["inherit", "ignore", "inherit"] }).status === 0;
    if (starterOk) console.log("starter reprovado, como deve ser");
    ok = starterOk && ok;
  }
  console.log(ok ? "\n✓ selftest verde (contra o servidor falso: prova o encanamento, não a qualidade do modelo)" : "\n✗ selftest falhou");
  process.exit(ok ? 0 : 1);
}

const [first, ...rest] = process.argv.slice(2);
if (!first) cmdList();
else if (first === "avaliar") await cmdEvaluate(rest[0]);
else if (first === "selftest") cmdSelftest(rest[0]);
else if (COMANDOS.has(first)) fail("comando inválido");
else if (rest.includes("--rodar")) cmdRun(first, rest);
else cmdStart(first, rest);
