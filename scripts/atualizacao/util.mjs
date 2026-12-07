/**
 * Utilidades compartilhadas da atualização (docs/specs/atualizacao/README.md): caminhos do estado, JSON atômico,
 * processos e a trava. Só `node:*`: é importado pelo vigia (scripts/servidor.mjs), pelo script que aplica
 * (scripts/atualizar.mjs), pelo servidor Next (lib/atualizacao.ts) e pelos testes.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const WIN = process.platform === "win32";
/** A trava vale com o processo vivo e o arquivo renovado há pouco (o script renova a cada 5 s). */
export const TRAVA_VALE_MS = 60_000;

/** Onde ficam o progresso, a trava e a conversa com o vigia. Tudo em `.runner/atualizacao` (fora do git). */
export function caminhos(root) {
  const dir = path.join(root, ".runner", "atualizacao");
  return {
    dir,
    estado: path.join(dir, "estado.json"),
    trava: path.join(dir, "trava.json"),
    log: path.join(dir, "ultima.log"),
    controle: path.join(dir, "controle.json"),
    servidor: path.join(dir, "servidor.json"),
    remoto: path.join(dir, "remoto.json"),
  };
}

export function pausaSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

export const dormir = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function lerJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/** Escrita atômica (arquivo temporário + rename). No Windows o rename falha se alguém estiver lendo: tenta de novo. */
export function escreverJson(file, dados) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(dados, null, 2));
  for (let i = 0; ; i++) {
    try {
      fs.renameSync(tmp, file);
      return;
    } catch (e) {
      if (i >= 8) {
        try {
          fs.rmSync(tmp, { force: true });
        } catch {
          /* ignora */
        }
        throw e;
      }
      pausaSync(25);
    }
  }
}

export function vivo(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
}

/** Encerra o processo e todos os descendentes. Windows: taskkill /T. Unix: o grupo do processo (spawn com detached). */
export function matarArvore(pid, sinal = "SIGKILL") {
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return;
  if (WIN) {
    spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
    return;
  }
  try {
    process.kill(-pid, sinal);
  } catch {
    try {
      process.kill(pid, sinal);
    } catch {
      /* já morreu */
    }
  }
}

// ------------------------------------------------------------------ trava
/** A trava só vale com o processo vivo E o arquivo renovado há pouco: só o pid pode ter sido reaproveitado pelo sistema. */
export function travaViva(arquivo) {
  const t = lerJson(arquivo);
  if (!t || !vivo(t.pid)) return null;
  try {
    return Date.now() - fs.statSync(arquivo).mtimeMs < TRAVA_VALE_MS ? t : null;
  } catch {
    return null;
  }
}

export function adquirirTrava(arquivo) {
  fs.mkdirSync(path.dirname(arquivo), { recursive: true });
  for (let i = 0; i < 2; i++) {
    try {
      fs.writeFileSync(arquivo, JSON.stringify({ pid: process.pid, em: new Date().toISOString() }), { flag: "wx" });
      return true;
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      if (travaViva(arquivo)) return false;
      try {
        fs.rmSync(arquivo, { force: true });
      } catch {
        /* tenta de novo */
      }
    }
  }
  return false;
}

export function renovarTrava(arquivo) {
  try {
    const agora = new Date();
    fs.utimesSync(arquivo, agora, agora);
  } catch {
    /* trava já solta */
  }
}

export function soltarTrava(arquivo) {
  const t = lerJson(arquivo);
  if (!t || t.pid === process.pid) {
    try {
      fs.rmSync(arquivo, { force: true });
    } catch {
      /* ignora */
    }
  }
}

// ------------------------------------------------------------------ saída
function escapar(valor) {
  return valor.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Troca a pasta do projeto, a pasta do usuário e o nome do usuário por nomes genéricos (o log vai para a tela). */
export function limparTexto(texto, root) {
  let t = String(texto);
  const pares = [
    [root, "<projeto>"],
    [os.homedir(), "<home>"],
  ];
  try {
    pares.push([os.userInfo().username, "<usuario>"]);
  } catch {
    /* sem usuário */
  }
  for (const [valor, nome] of pares) {
    if (!valor || valor.length < 3) continue;
    const variantes = new Set([escapar(valor), escapar(valor.replaceAll("\\", "/")), escapar(valor.replaceAll("/", "\\"))]);
    for (const v of variantes) t = t.replace(new RegExp(v, "gi"), nome);
  }
  return t;
}

/** Caminho do JS do npm (sem passar por .cmd/shell, que o Node recusa no Windows sem `shell: true`). */
export function acharNpmCli() {
  const candidatos = [];
  if (process.env.npm_execpath && /npm-cli\.js$/i.test(process.env.npm_execpath)) candidatos.push(process.env.npm_execpath);
  const bin = path.dirname(process.execPath);
  candidatos.push(path.join(bin, "node_modules", "npm", "bin", "npm-cli.js"), path.join(bin, "..", "lib", "node_modules", "npm", "bin", "npm-cli.js"));
  return candidatos.find((f) => fs.existsSync(f)) ?? null;
}

/** O vigia (scripts/servidor.mjs) está de pé: o processo vive e o servidor.json foi renovado há pouco (batimento de 5 s). */
export function vigiaAtivo(root) {
  const arquivo = caminhos(root).servidor;
  const s = lerJson(arquivo);
  if (!s || !vivo(s.vigia)) return false;
  try {
    return Date.now() - fs.statSync(arquivo).mtimeMs < 15_000;
  } catch {
    return false;
  }
}
