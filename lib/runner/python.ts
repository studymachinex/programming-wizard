import { existsSync, promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { run } from "./proc";
import type { Diagnostic, RunResult, TestResult } from "./types";

/**
 * Runner de exercícios Python: grava solution.py + test_solution.py + conftest.py num diretório temporário e
 * roda o pytest do venv em .runner/py (criado por `npm run runner:python`).
 *
 * Como no Java, o código roda na própria máquina (plataforma local, de usuário único). A rede é bloqueada
 * pelo conftest, mas isso não é um sandbox: não exponha o endpoint na internet.
 */

const ROOT = process.cwd();
const VENV = path.join(ROOT, ".runner", "py");
const PY_DIR = path.join(ROOT, "runner", "python");
const PYTHON = process.platform === "win32" ? path.join(VENV, "Scripts", "python.exe") : path.join(VENV, "bin", "python");

const PER_TEST_TIMEOUT_S = 6;
const PROCESS_TIMEOUT_MS = 45_000;
const MAX_PARALLEL = 2;

let active = 0;
const waiting: (() => void)[] = [];

async function withSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (active >= MAX_PARALLEL) await new Promise<void>((resolve) => waiting.push(resolve));
  active++;
  try {
    return await fn();
  } finally {
    active--;
    waiting.shift()?.();
  }
}

/** Compila os dois arquivos sem executá-los; devolve os erros de sintaxe como JSON na saída padrão. */
const SYNTAX_CHECK = `
import json, sys
out = []
for label, name in (("solution", "solution.py"), ("tests", "test_solution.py")):
    src = open(name, encoding="utf-8").read()
    try:
        compile(src, name, "exec")
    except SyntaxError as e:
        lines = src.splitlines()
        line = e.lineno or 1
        out.append({"file": label, "line": line, "kind": type(e).__name__, "message": e.msg or str(e),
                    "text": lines[line - 1] if 0 < line <= len(lines) else ""})
print(json.dumps(out))
`;

type SyntaxProblem = { file: "solution" | "tests"; line: number; kind: string; message: string; text: string };

type PwEvent =
  | { type: "plan"; tests: { name: string; display: string }[] }
  | { type: "start"; name: string }
  | ({ type: "result"; name: string } & Omit<TestResult, "name"> & { display: string })
  | { type: "collect_error"; message: string; line: number | null };

/** Roda `tests` (pytest) contra `code` (solution.py). Nunca lança: erros viram `status: "error"`. */
export async function runPythonTests({ code, tests }: { code: string; tests: string }): Promise<RunResult> {
  const started = Date.now();
  if (!existsSync(PYTHON)) {
    return { status: "error", message: "Rode `npm run runner:python` para preparar o Python.", durationMs: 0 };
  }
  return withSlot(async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pw-py-"));
    try {
      await fs.writeFile(path.join(dir, "solution.py"), code, "utf8");
      await fs.writeFile(path.join(dir, "test_solution.py"), tests, "utf8");
      await fs.copyFile(path.join(PY_DIR, "pw_conftest.py"), path.join(dir, "conftest.py"));
      const resultsFile = path.join(dir, ".pw-results.jsonl");
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        PYTHONPATH: [dir, PY_DIR].join(path.delimiter),
        PYTHONHASHSEED: "0",
        PYTHONUTF8: "1",
        PYTHONIOENCODING: "utf-8",
        PYTHONDONTWRITEBYTECODE: "1",
        PW_RESULTS_FILE: resultsFile,
        OMP_NUM_THREADS: "1",
        OPENBLAS_NUM_THREADS: "1",
      };

      const syntax = await run(PYTHON, ["-c", SYNTAX_CHECK], { cwd: dir, timeoutMs: 15_000, env });
      if (syntax.code !== 0) {
        return { status: "error", message: `Falha ao verificar a sintaxe:\n${(syntax.stderr || syntax.stdout).slice(-2000)}`, durationMs: Date.now() - started } as RunResult;
      }
      const problems = JSON.parse(syntax.stdout.trim().split("\n").pop() || "[]") as SyntaxProblem[];
      if (problems.length) {
        const diagnostics: Diagnostic[] = problems.map((p) => ({ file: p.file, line: p.line, message: p.message }));
        const raw = problems
          .map((p) => `${p.file === "solution" ? "solution.py" : "test_solution.py"}, linha ${p.line}: ${p.kind}: ${p.message}${p.text ? `\n    ${p.text.trim()}` : ""}`)
          .join("\n");
        return { status: "compile_error", diagnostics, raw, durationMs: Date.now() - started };
      }

      const proc = await run(
        PYTHON,
        ["-m", "pytest", "-q", "-p", "no:cacheprovider", `--timeout=${PER_TEST_TIMEOUT_S}`, "--timeout-method=thread", "test_solution.py"],
        { cwd: dir, timeoutMs: PROCESS_TIMEOUT_MS, env },
      );

      const events: PwEvent[] = [];
      try {
        for (const line of (await fs.readFile(resultsFile, "utf8")).split(/\r?\n/)) {
          if (line.trim()) events.push(JSON.parse(line) as PwEvent);
        }
      } catch {
        /* sem arquivo: o pytest nem chegou a iniciar */
      }

      const plan = events.find((e): e is Extract<PwEvent, { type: "plan" }> => e.type === "plan");
      const results = new Map<string, TestResult>();
      const startedNames: string[] = [];
      for (const e of events) {
        if (e.type === "start") startedNames.push(e.name);
        else if (e.type === "result") results.set(e.name, { name: e.name, display: e.display, status: e.status, ms: e.ms, message: e.message, output: e.output });
      }
      const collect = events.find((e): e is Extract<PwEvent, { type: "collect_error" }> => e.type === "collect_error");

      if (collect && (!plan || plan.tests.length === 0)) {
        const t: TestResult = { name: "carregar_solution", display: "Carregar o solution.py e os testes", status: "error", ms: 0, message: collect.message, output: "" };
        return { status: "failed", tests: [t], durationMs: Date.now() - started, compileMs: 0 };
      }
      if (!plan) {
        const why = proc.timedOut ? `A execução passou de ${PROCESS_TIMEOUT_MS / 1000} s (laço infinito fora de um teste?).` : (proc.stderr || proc.stdout || "o pytest terminou sem rodar nenhum teste").slice(-3000);
        return { status: "error", message: why, durationMs: Date.now() - started };
      }

      if (!plan.tests.length) return { status: "error", message: "Nenhum teste foi encontrado no arquivo de testes.", durationMs: Date.now() - started };
      const list: TestResult[] = plan.tests.map(({ name, display }) => {
        const done = results.get(name);
        if (done) return done;
        if (startedNames.includes(name)) {
          return { name, display, status: "timeout", ms: PER_TEST_TIMEOUT_S * 1000, message: `O teste passou de ${PER_TEST_TIMEOUT_S} s e foi interrompido (laço infinito ou algoritmo lento demais?).`, output: "" };
        }
        return { name, display, status: "error", ms: 0, message: proc.timedOut ? "Não executou: a execução toda passou do tempo limite." : "Não executou: um teste anterior passou do tempo e interrompeu a rodada.", output: "" };
      });
      return {
        status: list.every((t) => t.status === "passed") ? "passed" : "failed",
        tests: list,
        durationMs: Date.now() - started,
        compileMs: 0,
      };
    } finally {
      fs.rm(dir, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
    }
  });
}
