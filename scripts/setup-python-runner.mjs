/**
 * Prepara o ambiente Python dos exercícios: venv em .runner/py com as versões fixas de
 * runner/python/requirements.txt. Idempotente: um carimbo com o hash do requirements evita reinstalar.
 *
 * Uso: npm run runner:python            (prepara o venv)
 *      npm run runner:python -- --self-test   (também roda os testes da lib pwai)
 * Python: variável PYTHON (do .env ou do ambiente), senão `python`, senão `py -3`. Exige >= 3.11.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const VENV = path.join(ROOT, ".runner", "py");
const REQUIREMENTS = path.join(ROOT, "runner", "python", "requirements.txt");
const STAMP = path.join(VENV, ".pw-stamp");
const venvPython = process.platform === "win32" ? path.join(VENV, "Scripts", "python.exe") : path.join(VENV, "bin", "python");

function loadDotEnv() {
  try {
    const text = readFileSync(path.join(ROOT, ".env"), "utf8");
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
      if (!m || process.env[m[1]] !== undefined) continue;
      process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, "$2");
    }
  } catch {
    /* sem .env */
  }
}
loadDotEnv();

function run(cmd, args, opts = {}) {
  return spawnSync(cmd, args, { encoding: "utf8", windowsHide: true, ...opts });
}

function findPython() {
  const candidates = [];
  if (process.env.PYTHON) candidates.push([process.env.PYTHON, []]);
  candidates.push(["python", []], ["python3", []]);
  if (process.platform === "win32") candidates.push(["py", ["-3"]]);
  for (const [cmd, pre] of candidates) {
    const r = run(cmd, [...pre, "-c", "import sys; print('%d.%d.%d' % sys.version_info[:3])"]);
    if (r.status !== 0) continue;
    const version = r.stdout.trim();
    const [major, minor] = version.split(".").map(Number);
    if (major > 3 || (major === 3 && minor >= 11)) return { cmd, pre, version };
  }
  return null;
}

function fail(message) {
  console.error(`✗ ${message}`);
  process.exit(1);
}

const requirementsHash = createHash("sha256").update(readFileSync(REQUIREMENTS)).digest("hex");
const stamped = existsSync(STAMP) && readFileSync(STAMP, "utf8").trim() === requirementsHash && existsSync(venvPython);

if (stamped) {
  console.log("✓ Python dos exercícios já está pronto (.runner/py).");
} else {
  const python = findPython();
  if (!python) fail("Não achei Python >= 3.11. Instale o Python ou aponte PYTHON=<caminho> no .env.");
  console.log(`Python ${python.version} (${[python.cmd, ...python.pre].join(" ")})`);
  // Sem pip, o venv ficou pela metade (criação interrompida): refaz do zero.
  if (!existsSync(venvPython) || run(venvPython, ["-m", "pip", "--version"]).status !== 0) {
    mkdirSync(path.dirname(VENV), { recursive: true });
    console.log("Criando o venv em .runner/py ...");
    const r = run(python.cmd, [...python.pre, "-m", "venv", "--clear", VENV], { stdio: "inherit" });
    if (r.status !== 0) fail("Falha ao criar o venv.");
  }
  console.log("Instalando dependências (pode demorar na primeira vez) ...");
  const pip = run(venvPython, ["-m", "pip", "install", "--disable-pip-version-check", "-q", "-r", REQUIREMENTS], { stdio: "inherit" });
  if (pip.status !== 0) fail("pip install falhou.");
  const check = run(venvPython, ["-c", "import numpy, pandas, scipy, sklearn, pydantic, pytest"]);
  if (check.status !== 0) fail(`As bibliotecas não importam:\n${check.stderr}`);
  writeFileSync(STAMP, requirementsHash + "\n");
}

const versions = run(venvPython, [
  "-c",
  "import numpy, pandas, scipy, sklearn, pydantic, pytest, sys; print('python', sys.version.split()[0], '| numpy', numpy.__version__, '| pandas', pandas.__version__, '| scipy', scipy.__version__, '| scikit-learn', sklearn.__version__, '| pydantic', pydantic.__version__, '| pytest', pytest.__version__)",
]);
console.log(versions.stdout.trim());

if (process.argv.includes("--self-test")) {
  const tests = path.join(ROOT, "runner", "python", "tests");
  const r = run(venvPython, ["-m", "pytest", "-q", "-p", "no:cacheprovider", tests], {
    cwd: path.join(ROOT, "runner", "python"),
    stdio: "inherit",
    env: { ...process.env, PYTHONPATH: path.join(ROOT, "runner", "python") },
  });
  process.exit(r.status ?? 1);
}
