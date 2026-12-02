import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { PASSOS_AMBIENTE, type EstadoAmbiente, type PassoAmbiente } from "./ambiente-tipos";

/**
 * Lado servidor do painel "Configurar ambiente" (docs/specs/ai-engineering/ambiente.md). A lógica de verdade vive
 * em scripts/ambiente.mjs; aqui só se valida o pedido e se chama o script, sempre com programa e argumentos fixos.
 */

const ROOT = process.cwd();
const SCRIPT = path.join(ROOT, "scripts", "ambiente.mjs");
const TRAVA = path.join(ROOT, ".runner", "ambiente", "trava.json");
/** A trava vale com o processo vivo e o arquivo renovado há pouco (igual a TRAVA_VALE_MS em scripts/ambiente.mjs). */
const TRAVA_VALE_MS = 60_000;
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Nada do navegador vira argumento: só valores destas listas chegam ao spawn. */
export const pedidoSchema = z.discriminatedUnion("acao", [
  z.object({ acao: z.literal("instalar"), passos: z.array(z.enum(PASSOS_AMBIENTE)).min(1).max(PASSOS_AMBIENTE.length) }).strict(),
  z.object({ acao: z.literal("cancelar") }).strict(),
  z.object({ acao: z.literal("remover"), passos: z.tuple([z.literal("treino")]) }).strict(),
]);
export type PedidoAmbiente = z.infer<typeof pedidoSchema>;

const MAX_CORPO = 2048;
const HOSTS_LOCAIS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Hospedado ou com o executor desligado: o painel some e a rota recusa tudo. */
export function ambienteDesligado(): boolean {
  return process.env.CODE_RUNNER === "off" || Boolean(process.env.VERCEL);
}

function hostname(hostPort: string): string {
  if (hostPort.startsWith("[")) return hostPort.slice(0, hostPort.indexOf("]") + 1);
  return hostPort.split(":")[0];
}

/** Recusa páginas de outros sites e acessos por nome que não seja da própria máquina (inclui DNS rebinding). */
export function recusarOrigem(request: Request, { exigirOrigem }: { exigirOrigem: boolean }): string | null {
  const host = request.headers.get("host") ?? "";
  if (!host || !HOSTS_LOCAIS.has(hostname(host).toLowerCase())) return "Esta função só responde em localhost.";
  const origin = request.headers.get("origin");
  if (origin === null) return exigirOrigem ? "Requisição sem Origin." : null;
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return "Origin inválido.";
  }
  if ((url.protocol !== "http:" && url.protocol !== "https:") || url.host.toLowerCase() !== host.toLowerCase()) return "Origin diferente do host.";
  const site = request.headers.get("sec-fetch-site");
  if (site !== null && site !== "same-origin") return "Requisição de outro site.";
  return null;
}

export function recusarPost(request: Request): string | null {
  const tipo = (request.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (tipo !== "application/json") return "Content-Type deve ser application/json.";
  return null;
}

export async function lerPedido(request: Request): Promise<{ pedido: PedidoAmbiente } | { erro: string }> {
  const texto = await request.text();
  if (texto.length > MAX_CORPO) return { erro: "Corpo grande demais." };
  let json: unknown;
  try {
    json = JSON.parse(texto);
  } catch {
    return { erro: "JSON inválido." };
  }
  const r = pedidoSchema.safeParse(json);
  return r.success ? { pedido: r.data } : { erro: "Pedido inválido: ação ou passos fora da lista." };
}

function pidVivo(pid: unknown): boolean {
  if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

export function instalacaoEmAndamento(): boolean {
  try {
    return pidVivo(JSON.parse(fs.readFileSync(TRAVA, "utf8")).pid) && Date.now() - fs.statSync(TRAVA).mtimeMs < TRAVA_VALE_MS;
  } catch {
    return false;
  }
}

function executar(args: string[], timeoutMs: number): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SCRIPT, ...args], { cwd: ROOT, windowsHide: true, env: process.env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.on("error", () => {
      clearTimeout(timer);
      resolve({ code: -1, stdout, stderr });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

let emVoo: Promise<EstadoAmbiente | null> | null = null;

/** Estado de cada passo + progresso. Chamadas simultâneas dividem a mesma execução do script. */
export function lerEstadoAmbiente(): Promise<EstadoAmbiente | null> {
  emVoo ??= executar(["estado", "--json"], 20_000)
    .then((r) => {
      try {
        return r.code === 0 ? (JSON.parse(r.stdout) as EstadoAmbiente) : null;
      } catch {
        return null;
      }
    })
    .finally(() => {
      emVoo = null;
    });
  return emVoo;
}

/** O instalador roda destacado: sobrevive a recarregar a página e ao servidor de desenvolvimento reiniciar. */
export function iniciarInstalacao(passos: PassoAmbiente[]): void {
  const child = spawn(process.execPath, [SCRIPT, "instalar", ...passos], { cwd: ROOT, detached: true, stdio: "ignore", windowsHide: true, env: process.env });
  child.on("error", () => {});
  child.unref();
}

export async function cancelarInstalacao(): Promise<boolean> {
  return (await executar(["cancelar"], 30_000)).code === 0;
}

export async function removerTreino(): Promise<{ ok: boolean; mensagem: string }> {
  const r = await executar(["remover", "treino"], 120_000);
  return { ok: r.code === 0, mensagem: (r.code === 0 ? r.stdout : r.stderr).trim().slice(0, 300) };
}

// ------------------------------------------------------------------ dados da trilha e dos laboratórios
/** `ambiente: true` no track.json liga o painel (lido do arquivo, como lib/labs.ts faz com os laboratórios). */
export function trilhaTemAmbiente(trackSlug: string): boolean {
  if (!SLUG.test(trackSlug) || ambienteDesligado()) return false;
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT, "content", "tracks", trackSlug, "track.json"), "utf8")).ambiente === true;
  } catch {
    return false;
  }
}

const EXTRAS_POR_LAB: Record<string, PassoAmbiente[]> = {
  "benchmark-quantizacao": ["quantizacao"],
  "qlora-tarefa-estreita": ["treino"],
};

/** Passos de que um laboratório depende: o Python e o Ollama com os modelos padrão, mais o que é só dele. */
export function passosDoLab(labSlug: string): PassoAmbiente[] {
  return ["python", "ollama", "modelos", ...(EXTRAS_POR_LAB[labSlug] ?? [])];
}
