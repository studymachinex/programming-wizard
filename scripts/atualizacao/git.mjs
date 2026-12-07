/**
 * Versão nova no GitHub (docs/specs/atualizacao/README.md, seção 5). Só leitura e, quando pedido, fast-forward:
 * nunca pull com merge, rebase, stash, reset ou checkout.
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { caminhos, escreverJson, lerJson } from "./util.mjs";

export const INTERVALO_FETCH_MS = 6 * 60 * 60 * 1000;
export const TIMEOUT_FETCH_MS = 20_000;

/** Roda o git com argumentos fixos e sem nunca pedir senha no terminal. Devolve `{ code, stdout, stderr }`. */
export function git(root, args, { timeoutMs = 15_000 } = {}) {
  return new Promise((resolve) => {
    execFile(
      "git",
      ["-C", root, ...args],
      {
        encoding: "utf8",
        windowsHide: true,
        timeout: timeoutMs,
        maxBuffer: 4 * 1024 * 1024,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", GCM_INTERACTIVE: "never", LC_ALL: "C" },
      },
      (erro, stdout, stderr) => {
        const code = erro ? (typeof erro.code === "number" ? erro.code : -1) : 0;
        resolve({ code, stdout: String(stdout ?? ""), stderr: String(stderr ?? ""), ausente: erro?.code === "ENOENT" });
      },
    );
  });
}

/** `git rev-list --count` imprime só o número. */
export function lerContagem(texto) {
  const n = Number.parseInt(String(texto).trim(), 10);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/** A regra: só avança com a árvore limpa (arquivos rastreados) e o HEAD dentro do histórico do upstream. */
export function decidirAvanco({ atras, sujo, ancestral }) {
  if (atras <= 0) return { podeAvancar: false, motivo: null };
  if (sujo) return { podeAvancar: false, motivo: "alteracoes-locais" };
  if (!ancestral) return { podeAvancar: false, motivo: "historico-divergente" };
  return { podeAvancar: true, motivo: null };
}

/**
 * Estado local em relação ao upstream, sem ir à rede. `null` quando não se aplica (sem .git, sem git no PATH,
 * sem branch com upstream).
 */
export async function lerGit(root) {
  if (!fs.existsSync(path.join(root, ".git"))) return null;
  const up = await git(root, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
  if (up.ausente || up.code !== 0) return null;
  const [contagem, status, ancestral] = await Promise.all([
    git(root, ["rev-list", "--count", "HEAD..@{u}"]),
    git(root, ["status", "--porcelain", "--untracked-files=no"]),
    git(root, ["merge-base", "--is-ancestor", "HEAD", "@{u}"]),
  ]);
  const atras = contagem.code === 0 ? lerContagem(contagem.stdout) : null;
  if (atras === null || status.code !== 0) return null;
  const sujo = status.stdout.trim().length > 0;
  return { upstream: up.stdout.trim(), atras, sujo, ancestral: ancestral.code === 0, ...decidirAvanco({ atras, sujo, ancestral: ancestral.code === 0 }) };
}

export function remotoDesligado() {
  return process.env.PW_VERIFICAR_GITHUB === "off";
}

/** Quando foi a última ida à rede (remoto.json). */
export function precisaBuscar(root, agora = Date.now()) {
  const ultima = Date.parse(lerJson(caminhos(root).remoto)?.ultimaChecagem ?? "");
  return !Number.isFinite(ultima) || agora - ultima >= INTERVALO_FETCH_MS;
}

/** `git fetch` com timeout. Falha (offline, sem acesso) é silenciosa; o momento é gravado de qualquer forma, para não insistir. */
export async function buscarRemoto(root) {
  const r = await git(root, ["fetch", "--quiet"], { timeoutMs: TIMEOUT_FETCH_MS });
  try {
    escreverJson(caminhos(root).remoto, { ultimaChecagem: new Date().toISOString(), ok: r.code === 0 });
  } catch {
    /* sem permissão de escrita: tenta de novo na próxima */
  }
  return r.code === 0;
}

/** Fast-forward para o upstream, depois de reconferir as condições. Nada além de `git merge --ff-only`. */
export async function avancarGit(root) {
  const estado = await lerGit(root);
  if (!estado) return { ok: false, mensagem: "Este projeto não tem um branch com upstream para atualizar." };
  if (estado.atras === 0) return { ok: true, atras: 0, mensagem: "Já está na versão mais nova." };
  if (!estado.podeAvancar) {
    return { ok: false, mensagem: estado.motivo === "alteracoes-locais" ? "Há arquivos modificados no projeto. Salve ou desfaça as alterações antes." : "O seu histórico diverge do GitHub: o avanço automático não é seguro." };
  }
  const r = await git(root, ["merge", "--ff-only", "@{u}"], { timeoutMs: 60_000 });
  return r.code === 0 ? { ok: true, atras: estado.atras, mensagem: r.stdout.trim() } : { ok: false, mensagem: (r.stderr || r.stdout).trim().slice(0, 400) };
}
