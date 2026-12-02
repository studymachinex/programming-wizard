/** Resultado de execução compartilhado pelos runners de testes (Java/JUnit e Python/pytest). */

export type TestResult = {
  name: string;
  display: string;
  status: "passed" | "failed" | "error" | "timeout";
  ms: number;
  message: string | null;
  output: string;
};

export type Diagnostic = { file: "solution" | "tests"; line: number; message: string };

export type RunResult =
  | { status: "passed" | "failed"; tests: TestResult[]; durationMs: number; compileMs: number }
  | { status: "compile_error"; diagnostics: Diagnostic[]; raw: string; durationMs: number }
  | { status: "error"; message: string; durationMs: number };
