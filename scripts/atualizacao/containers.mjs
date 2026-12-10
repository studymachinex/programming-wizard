/**
 * Os containers do projeto (Postgres e Redis do docker-compose.yml) acompanham o `npm run dev`: o vigia
 * (scripts/servidor.mjs) sobe os dois antes do Next e para os dois quando o servidor é encerrado, para não gastar
 * memória quando a plataforma não está em uso. Os dados ficam no volume: parar não apaga nada.
 *
 * Só mexe quando faz sentido: existe docker-compose.yml, o DATABASE_URL aponta para este computador na porta que o
 * compose publica, e ninguém desligou com PW_CONTAINERS=off (nem VERCEL / CODE_RUNNER=off).
 * Se o Docker não estiver aberto, tenta abrir o Docker Desktop ou o Rancher Desktop e espera até 2 minutos.
 * Só `node:*`.
 */
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { conexaoBanco } from "./detectar.mjs";
import { WIN, dormir } from "./util.mjs";

export const SERVICOS = ["postgres", "redis"];
const ESPERA_DOCKER_MS = 120_000;

const aviso = (msg) => console.log(`[pw] ${msg}`);

/** A porta do host que o compose publica para o Postgres ("5434:5432" -> "5434"). */
function portaDoCompose(texto) {
  const m = texto.match(/postgres:[\s\S]*?ports:\s*\n\s*-\s*["']?(\d+):5432/);
  return m ? m[1] : null;
}

/** Decide se o vigia cuida dos containers. Devolve `{ cuidar, motivo }`. */
export function deveCuidar(root) {
  const arquivo = path.join(root, "docker-compose.yml");
  if (!fs.existsSync(arquivo)) return { cuidar: false, motivo: "sem docker-compose.yml" };
  // conexaoBanco lê o .env para dentro de process.env (vale também para PW_CONTAINERS escrito lá); desfaz depois,
  // senão o Next herdaria o .env por cima do .env.local (variável do ambiente ganha dos arquivos).
  const antes = new Set(Object.keys(process.env));
  const { conexao, local } = conexaoBanco(root);
  const env = { ...process.env };
  for (const k of Object.keys(process.env)) if (!antes.has(k)) delete process.env[k];
  if (env.VERCEL || env.CODE_RUNNER === "off" || env.PW_CONTAINERS === "off") return { cuidar: false, motivo: "desligado por variável de ambiente" };
  if (!local) return { cuidar: false, motivo: "o DATABASE_URL aponta para outro computador" };
  let porta = "5432";
  try {
    porta = new URL(conexao).port || "5432";
  } catch {
    /* sem URL válida: segue com a padrão */
  }
  const doCompose = portaDoCompose(fs.readFileSync(arquivo, "utf8"));
  if (doCompose && doCompose !== porta) return { cuidar: false, motivo: `o DATABASE_URL usa a porta ${porta}, não a do compose (${doCompose})` };
  return { cuidar: true };
}

function dockerResponde() {
  const r = spawnSync("docker", ["info", "--format", "{{.ServerVersion}}"], { stdio: "ignore", timeout: 15_000, windowsHide: true });
  if (r.error?.code === "ENOENT") return "ausente";
  return r.status === 0 ? "ok" : "fechado";
}

/** Os aplicativos que trazem o Docker, na ordem em que tentamos abrir. */
function aplicativosDocker() {
  if (WIN) {
    const pf = process.env.ProgramFiles || "C:\\Program Files";
    const local = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    return [
      { nome: "Rancher Desktop", exe: path.join(local, "Programs", "Rancher Desktop", "Rancher Desktop.exe") },
      { nome: "Rancher Desktop", exe: path.join(pf, "Rancher Desktop", "Rancher Desktop.exe") },
      { nome: "Docker Desktop", exe: path.join(pf, "Docker", "Docker", "Docker Desktop.exe") },
    ].filter((a) => fs.existsSync(a.exe));
  }
  if (process.platform === "darwin") {
    return [
      { nome: "Rancher Desktop", app: "/Applications/Rancher Desktop.app" },
      { nome: "Docker Desktop", app: "/Applications/Docker.app" },
    ].filter((a) => fs.existsSync(a.app));
  }
  return [];
}

function abrir(aplicativo) {
  const c = aplicativo.exe
    ? spawn(aplicativo.exe, [], { detached: true, stdio: "ignore", windowsHide: false })
    : spawn("open", ["-g", "-a", aplicativo.app], { detached: true, stdio: "ignore" });
  c.on("error", () => {});
  c.unref();
}

/** Garante o Docker de pé, abrindo o aplicativo se preciso. Devolve true se ele responde. */
async function garantirDocker() {
  const agora = dockerResponde();
  if (agora === "ok") return true;
  if (agora === "ausente") {
    aviso("Não achei o Docker. Instale o Docker Desktop ou o Rancher Desktop; sem ele a plataforma abre sem banco.");
    return false;
  }
  const [aplicativo] = aplicativosDocker();
  if (!aplicativo) {
    aviso("O Docker não está respondendo. Abra o seu Docker; a plataforma mostra o aviso de banco até ele subir.");
    return false;
  }
  aviso(`O Docker está fechado: abrindo o ${aplicativo.nome} (pode levar 1 ou 2 minutos)...`);
  abrir(aplicativo);
  const limite = Date.now() + ESPERA_DOCKER_MS;
  while (Date.now() < limite) {
    await dormir(3000);
    if (dockerResponde() === "ok") return true;
  }
  aviso(`O ${aplicativo.nome} não respondeu em 2 minutos. O servidor sobe assim mesmo; quando o Docker abrir, use o botão da plataforma.`);
  return false;
}

/** Sobe Postgres e Redis e espera ficarem saudáveis. Devolve true se subiram (o vigia só para o que subiu). */
export async function subirContainers(root) {
  if (!(await garantirDocker())) return false;
  aviso("Subindo o banco (Postgres e Redis)...");
  const r = await new Promise((resolve) => {
    const c = spawn("docker", ["compose", "up", "-d", "--wait", ...SERVICOS], { cwd: root, stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
    let erro = "";
    c.stderr.on("data", (d) => (erro += d));
    c.on("error", (e) => resolve({ code: 1, erro: String(e) }));
    c.on("exit", (code) => resolve({ code, erro }));
  });
  if (r.code !== 0) {
    aviso("O Docker Compose não conseguiu subir o banco:");
    console.log(r.erro.trim().split("\n").slice(-6).join("\n"));
    return false;
  }
  aviso("Banco no ar.");
  return true;
}

/** Para Postgres e Redis (síncrono: roda na saída, depois que o Next já caiu). Os dados ficam no volume. */
export function pararContainers(root) {
  aviso("Parando o banco (Postgres e Redis). Os dados ficam guardados.");
  const r = spawnSync("docker", ["compose", "stop", ...SERVICOS], { cwd: root, stdio: "ignore", timeout: 30_000, windowsHide: true });
  if (r.status !== 0) aviso("Não consegui parar o banco; ele segue rodando (rode `docker compose stop` se quiser).");
}
