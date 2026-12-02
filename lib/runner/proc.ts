import { spawn } from "node:child_process";

export type Proc = { code: number | null; stdout: string; stderr: string; timedOut: boolean };

/** Roda um processo com limite de tempo e de saída (2 MB por fluxo). Nunca lança. */
export function run(
  cmd: string,
  args: string[],
  opts: { cwd?: string; timeoutMs: number; shell?: boolean; env?: NodeJS.ProcessEnv },
): Promise<Proc> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd: opts.cwd, shell: opts.shell ?? false, windowsHide: true, env: opts.env });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const limit = 2_000_000;
    child.stdout.on("data", (d) => {
      if (stdout.length < limit) stdout += d;
    });
    child.stderr.on("data", (d) => {
      if (stderr.length < limit) stderr += d;
    });
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, opts.timeoutMs);
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: stderr + error.message, timedOut });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut });
    });
  });
}
