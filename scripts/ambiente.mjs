/**
 * Ambiente da trilha AI Engineering: confere e instala o que ela precisa. Fonte única da lógica: o botão
 * "Configurar ambiente" (app/api/ambiente/route.ts) e o terminal chamam este mesmo script.
 * Ver docs/specs/ai-engineering/ambiente.md.
 *
 *   npm run ambiente                          estado de cada passo (só lê; não instala nem inicia nada)
 *   npm run ambiente -- estado --json         o mesmo, em JSON
 *   npm run ambiente -- instalar              instala os passos essenciais que faltam
 *   npm run ambiente -- instalar treino       instala passos escolhidos (python ollama modelos quantizacao treino)
 *   npm run ambiente -- remover treino        apaga o venv de treino e o cache dele (.runner/treino e .runner/treino-cache)
 *   npm run ambiente -- cancelar              cancela a instalação em andamento
 *
 * Nenhum argumento vira caminho, URL ou comando: os passos vêm de uma lista fixa e os comandos são fixos.
 * Teste: PW_AMBIENTE_SIM=faltando|instalando|erro|indisponivel|parado|pronto troca a verificação e a instalação por
 * uma simulação (estado em .runner/ambiente-sim/), sem tocar em nada da máquina. PW_AMBIENTE_SIM_MS regula a
 * duração de cada passo simulado (padrão 6000).
 */
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RUNNER = path.join(ROOT, "runner");
const SETUP_PYTHON = path.join(ROOT, "scripts", "setup-python-runner.mjs");
const REQ_PY = path.join(RUNNER, "python", "requirements.txt");
const REQ_TREINO = path.join(RUNNER, "treino", "requirements.txt");
const VENV_PY = path.join(ROOT, ".runner", "py");
const VENV_TREINO = path.join(ROOT, ".runner", "treino");
const CACHE_TREINO = path.join(ROOT, ".runner", "treino-cache"); // modelo base e conversor baixados pelo laboratório de QLoRA
const venvPython = (dir) => (process.platform === "win32" ? path.join(dir, "Scripts", "python.exe") : path.join(dir, "bin", "python"));

function loadDotEnv() {
  try {
    for (const line of fs.readFileSync(path.join(ROOT, ".env"), "utf8").split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
      if (!m || process.env[m[1]] !== undefined) continue;
      process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, "$2");
    }
  } catch {
    /* sem .env */
  }
}
loadDotEnv();

const SIM = ["faltando", "instalando", "erro", "indisponivel", "parado", "pronto"].includes(process.env.PW_AMBIENTE_SIM ?? "") ? process.env.PW_AMBIENTE_SIM : null;
const SIM_MS = Math.max(200, Number(process.env.PW_AMBIENTE_SIM_MS) || 6000);
const STATE_DIR = path.join(ROOT, ".runner", SIM ? "ambiente-sim" : "ambiente");
const ESTADO = path.join(STATE_DIR, "estado.json");
const TRAVA = path.join(STATE_DIR, "trava.json");
const FEITOS_SIM = path.join(STATE_DIR, "feitos.json");

// Padrões de modelo: a mesma fonte que runner/python/pwlab/ollama.py e scripts/lab.mjs leem.
const PADROES = JSON.parse(fs.readFileSync(path.join(RUNNER, "python", "pwlab", "padroes.json"), "utf8"));
const MODELO = process.env.OLLAMA_MODEL || PADROES.modelo;
const MODELO_EMBED = process.env.OLLAMA_EMBED_MODEL || PADROES.embeddings;
const MODELO_QUANT = PADROES.quantizacao;
const OLLAMA_URL = (process.env.OLLAMA_URL || "http://localhost:11434").replace(/\/+$/, "");

/** Tamanhos conferidos no Ollama (campo `size` de /api/tags) em 02/12/2026; modelos fora desta lista ficam sem tamanho. */
const TAMANHO_MODELO_MB = { [PADROES.modelo]: 3324, [PADROES.embeddings]: 622, [PADROES.quantizacao]: 5158 };
const FOLGA_MB = 2048;
/** Igual a TRAVA_VALE_MS em lib/ambiente.ts. */
const TRAVA_VALE_MS = 60_000;
/** Versão principal do CUDA do torch fixado em runner/treino/requirements.txt (cu132). */
const CUDA_MINIMO = 13;
/** Espaço em disco do venv de treino depois de instalado (medido: 3,8 GB no Windows com Python 3.14). */
const TREINO_DISCO_MB = 3800;
const WIN = process.platform === "win32";

const LIC_OLLAMA = { nome: "Ollama (licença MIT)", url: "https://github.com/ollama/ollama/blob/main/LICENSE" };
const LIC_QWEN = { nome: "Qwen3.5 (Apache 2.0)", url: "https://www.apache.org/licenses/LICENSE-2.0" };
const LIC_GEMMA = { nome: "EmbeddingGemma (termos de uso do Gemma)", url: "https://ai.google.dev/gemma/terms" };
const LIC_PYTORCH = { nome: "PyTorch (licença BSD)", url: "https://github.com/pytorch/pytorch/blob/main/LICENSE" };

const PASSOS = [
  {
    id: "python",
    titulo: "Python dos exercícios",
    grupo: "essencial",
    paraQue: "Roda os exercícios de código da trilha e os laboratórios.",
    necessarioPara: "exercícios e laboratórios",
    dependeDe: [],
    licencas: [],
  },
  {
    id: "ollama",
    titulo: "Ollama",
    grupo: "essencial",
    paraQue: "Programa que roda os modelos de IA no seu computador. Os laboratórios conversam com ele.",
    necessarioPara: "laboratórios",
    dependeDe: [],
    licencas: [LIC_OLLAMA],
  },
  {
    id: "modelos",
    titulo: "Modelos padrão",
    grupo: "essencial",
    paraQue: "Um modelo de chat e um de embeddings (busca por significado), os que as notas dos laboratórios usam.",
    necessarioPara: "laboratórios",
    dependeDe: ["ollama"],
    licencas: [LIC_QWEN, LIC_GEMMA],
  },
  {
    id: "quantizacao",
    titulo: "Modelo em precisão maior (q8_0)",
    grupo: "opcional",
    paraQue: "Só para o laboratório Benchmark de quantizações, que compara esta versão com o modelo padrão.",
    necessarioPara: "laboratório benchmark-quantizacao",
    dependeDe: ["ollama"],
    licencas: [LIC_QWEN],
  },
  {
    id: "treino",
    titulo: "Ambiente de treino (PyTorch com GPU)",
    grupo: "opcional",
    paraQue: "Só para o laboratório de QLoRA, que ajusta um modelo pequeno na sua placa. Exige GPU NVIDIA com 6 GB ou mais.",
    necessarioPara: "laboratório qlora-tarefa-estreita",
    dependeDe: [],
    licencas: [LIC_PYTORCH],
  },
];
const IDS = PASSOS.map((p) => p.id);
const ESSENCIAIS = PASSOS.filter((p) => p.grupo === "essencial").map((p) => p.id);
const META = Object.fromEntries(PASSOS.map((p) => [p.id, p]));

// ------------------------------------------------------------------ utilidades
function sha(file) {
  return createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function limparRe(valor) {
  return valor.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Troca a pasta do projeto, a pasta do usuário, o nome de usuário e o da máquina por nomes genéricos. */
function limpar(texto) {
  let t = String(texto);
  const pares = [
    [ROOT, "<projeto>"],
    [os.homedir(), "<home>"],
  ];
  try {
    pares.push([os.userInfo().username, "<usuario>"], [os.hostname(), "<maquina>"]);
  } catch {
    /* sem usuário */
  }
  for (const [valor, nome] of pares) {
    if (!valor || valor.length < 3) continue;
    const v = limparRe(valor);
    const variantes = new Set([v, limparRe(valor.replaceAll("\\", "/")), limparRe(valor.replaceAll("/", "\\"))]);
    for (const x of variantes) t = t.replace(new RegExp(x, "gi"), nome);
  }
  return t;
}

function pausaSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function lerJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/** Escrita atômica (arquivo temporário + rename), com algumas tentativas porque no Windows o rename falha se alguém estiver lendo. */
function escreverJson(file, dados) {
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

function vivo(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
}

/** Encerra o processo e todos os descendentes. No Windows, taskkill /T; em POSIX, o grupo do processo (spawn com detached). */
function matarArvore(pid) {
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return;
  if (WIN) {
    spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
    return;
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      /* já morreu */
    }
  }
}

function achar(cmd) {
  const exts = WIN ? (process.env.PATHEXT || ".EXE;.CMD").split(";") : [""];
  for (const dir of (process.env.PATH || "").split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const f = path.join(dir, cmd + ext);
      try {
        if (fs.statSync(f).isFile()) return f;
      } catch {
        /* próximo */
      }
    }
  }
  // O winget (e outros apps da Microsoft Store) fica no PATH como "alias de execução" em WindowsApps: o
  // Node não consegue dar stat nesse tipo de arquivo, mas o `where` acha e o comando roda normalmente.
  if (WIN) {
    const r = spawnSync("where.exe", [cmd], { encoding: "utf8", windowsHide: true, timeout: 5000 });
    const f = r.status === 0 ? r.stdout.split(/\r?\n/).find((l) => l.trim()) : null;
    if (f) return f.trim();
  }
  return null;
}

function acharOllama() {
  const noPath = achar("ollama");
  if (noPath) return noPath;
  const lugares = WIN
    ? [path.join(process.env.LOCALAPPDATA || "", "Programs", "Ollama", "ollama.exe"), path.join(process.env.ProgramFiles || "", "Ollama", "ollama.exe")]
    : process.platform === "darwin"
      ? ["/Applications/Ollama.app/Contents/Resources/ollama", "/opt/homebrew/bin/ollama", "/usr/local/bin/ollama"]
      : ["/usr/local/bin/ollama", "/usr/bin/ollama"];
  return lugares.find((f) => f && fs.existsSync(f)) ?? null;
}

function run(cmd, args, opts = {}) {
  return spawnSync(cmd, args, { encoding: "utf8", windowsHide: true, ...opts });
}

function findPython() {
  const candidatos = [];
  if (process.env.PYTHON) candidatos.push([process.env.PYTHON, []]);
  candidatos.push(["python", []], ["python3", []]);
  if (WIN) candidatos.push(["py", ["-3"]]);
  for (const [cmd, pre] of candidatos) {
    const r = run(cmd, [...pre, "-c", "import sys; print('%d.%d' % sys.version_info[:2])"], { timeout: 8000 });
    if (r.status !== 0) continue;
    const [maior, menor] = r.stdout.trim().split(".").map(Number);
    if (maior > 3 || (maior === 3 && menor >= 11)) return { cmd, pre, versao: r.stdout.trim() };
  }
  return null;
}

function espacoLivreMB() {
  const livres = [];
  for (const dir of [ROOT, os.homedir()]) {
    try {
      const s = fs.statfsSync(dir);
      livres.push(Math.floor((Number(s.bavail) * Number(s.bsize)) / 1048576));
    } catch {
      /* sem statfs */
    }
  }
  return livres.length ? Math.min(...livres) : null;
}

function gpuNvidia() {
  const r = run("nvidia-smi", ["--query-gpu=name,memory.total", "--format=csv,noheader,nounits"], { timeout: 6000 });
  if (r.status !== 0 || !r.stdout.trim()) return null;
  let melhor = 0;
  for (const linha of r.stdout.trim().split(/\r?\n/)) {
    const mb = Number(linha.split(",").pop());
    if (Number.isFinite(mb)) melhor = Math.max(melhor, mb);
  }
  // "CUDA Version" é a mais nova que o driver aceita. Conferir aqui evita baixar 2 GB para descobrir no fim.
  const cuda = run("nvidia-smi", [], { timeout: 6000 }).stdout?.match(/CUDA[^:|]*Version:\s*(\d+)\.(\d+)/);
  return melhor > 0 ? { memoriaMB: melhor, cuda: cuda ? `${cuda[1]}.${cuda[2]}` : null } : null;
}

async function ollamaGet(caminho, ms = 1500) {
  try {
    const res = await fetch(OLLAMA_URL + caminho, { signal: AbortSignal.timeout(ms) });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

function ollamaRemoto() {
  try {
    return !["localhost", "127.0.0.1", "[::1]", "::1"].includes(new URL(OLLAMA_URL).hostname);
  } catch {
    return false;
  }
}

const temModelo = (nomes, n) => nomes.includes(n) || nomes.includes(`${n}:latest`);

// ------------------------------------------------------------------ verificação (só lê)
/** Devolve { estado, detalhe, downloadMB, discoMB, acaoManual? } sem instalar nem iniciar nada. */
async function verificarReal(id, ctx) {
  const mb = (n) => (n >= 1000 ? `${(n / 1000).toFixed(1).replace(".", ",")} GB` : `${n} MB`);
  if (id === "python") {
    const carimbo = path.join(VENV_PY, ".pw-stamp");
    const ok = fs.existsSync(venvPython(VENV_PY)) && fs.existsSync(carimbo) && fs.readFileSync(carimbo, "utf8").trim() === sha(REQ_PY);
    if (ok) return { estado: "pronto", detalhe: "Venv dos exercícios pronto (.runner/py).", downloadMB: null, discoMB: 365 };
    ctx.python ??= findPython();
    if (!ctx.python) {
      return {
        estado: "indisponivel",
        detalhe: "Não achei o Python 3.11 ou mais novo neste computador.",
        downloadMB: null,
        discoMB: 365,
        acaoManual: { texto: "Instale o Python em python.org (ou aponte PYTHON no .env) e verifique de novo.", link: "https://www.python.org/downloads/" },
      };
    }
    return { estado: "faltando", detalhe: `Vai criar o venv dos exercícios com o Python ${ctx.python.versao}.`, downloadMB: null, discoMB: 365 };
  }

  if (id === "ollama") {
    const download = WIN ? 1954 : null;
    const disco = WIN ? 3369 : 0;
    if (ctx.ollama.versao) return { estado: "pronto", detalhe: `Ollama ${ctx.ollama.versao} respondendo.`, downloadMB: download, discoMB: disco };
    if (ollamaRemoto()) {
      return {
        estado: "indisponivel",
        detalhe: "O servidor configurado em OLLAMA_URL não respondeu. Esta tela não instala nada em servidor remoto: confira se ele está ligado.",
        downloadMB: null,
        discoMB: 0,
      };
    }
    const bin = acharOllama();
    if (bin) return { estado: "parado", detalhe: "O Ollama está instalado, mas o servidor não está rodando. A configuração inicia o servidor.", downloadMB: 0, discoMB: 0 };
    const link = "https://ollama.com/download";
    if (WIN && achar("winget")) return { estado: "faltando", detalhe: "Vai instalar o Ollama com o winget (confere o hash do instalador).", downloadMB: download, discoMB: disco };
    if (process.platform === "darwin" && achar("brew")) return { estado: "faltando", detalhe: "Vai instalar o Ollama com o Homebrew.", downloadMB: null, discoMB: 0 };
    return {
      estado: "indisponivel",
      detalhe: "Não consigo instalar o Ollama sozinho aqui, porque isso exigiria rodar um script baixado ou pedir senha de administrador. Instale pelo site oficial e clique em verificar de novo.",
      downloadMB: null,
      discoMB: 0,
      acaoManual: {
        texto: process.platform === "linux" ? "No terminal, o comando oficial é o abaixo." : "Baixe o instalador oficial.",
        link,
        comando: process.platform === "linux" ? "curl -fsSL https://ollama.com/install.sh | sh" : undefined,
      },
    };
  }

  if (id === "modelos" || id === "quantizacao") {
    const alvo = id === "modelos" ? [MODELO, MODELO_EMBED] : [MODELO_QUANT];
    const tamanhos = alvo.map((n) => TAMANHO_MODELO_MB[n] ?? null);
    if (!ctx.ollama.versao) {
      const down = tamanhos.every((t) => t !== null) ? tamanhos.reduce((a, b) => a + b, 0) : null;
      return { estado: "faltando", detalhe: "Depende do Ollama estar rodando.", downloadMB: down, discoMB: 0 };
    }
    const faltam = alvo.filter((n) => !temModelo(ctx.ollama.nomes, n));
    const down = faltam.length === 0 ? 0 : faltam.every((n) => TAMANHO_MODELO_MB[n]) ? faltam.reduce((a, n) => a + TAMANHO_MODELO_MB[n], 0) : null;
    if (!faltam.length) return { estado: "pronto", detalhe: `Já baixado: ${alvo.join(", ")}.`, downloadMB: down, discoMB: 0 };
    return {
      estado: "faltando",
      detalhe: `Falta baixar: ${faltam.join(", ")}${down === null ? " (tamanho desconhecido)" : ` (${mb(down)})`}.`,
      downloadMB: down,
      discoMB: 0,
    };
  }

  if (id === "treino") {
    const carimbo = path.join(VENV_TREINO, ".pw-stamp");
    const ok = fs.existsSync(venvPython(VENV_TREINO)) && fs.existsSync(carimbo) && fs.readFileSync(carimbo, "utf8").trim() === sha(REQ_TREINO);
    if (ok) return { estado: "pronto", detalhe: "Venv de treino pronto (.runner/treino), com a GPU conferida na instalação.", downloadMB: 2200, discoMB: TREINO_DISCO_MB };
    const base = { downloadMB: 2200, discoMB: TREINO_DISCO_MB };
    if (process.platform !== "win32" && process.platform !== "linux") {
      return { estado: "indisponivel", detalhe: "O treino com GPU NVIDIA só é suportado no Windows e no Linux.", ...base };
    }
    ctx.gpu ??= gpuNvidia() ?? false;
    if (!ctx.gpu) return { estado: "indisponivel", detalhe: "Não encontrei uma GPU NVIDIA (o nvidia-smi não respondeu). O treino precisa de uma placa NVIDIA com 6 GB ou mais.", ...base };
    if (ctx.gpu.memoriaMB < 6000) {
      return { estado: "indisponivel", detalhe: `A GPU tem ${(ctx.gpu.memoriaMB / 1024).toFixed(1).replace(".", ",")} GB; o treino precisa de pelo menos 6 GB.`, ...base };
    }
    if (ctx.gpu.cuda && Number(ctx.gpu.cuda.split(".")[0]) < CUDA_MINIMO) {
      return {
        estado: "indisponivel",
        detalhe: `O driver da NVIDIA aceita até o CUDA ${ctx.gpu.cuda}, e o PyTorch deste ambiente usa o CUDA ${CUDA_MINIMO}.`,
        ...base,
        acaoManual: { texto: "Atualize o driver da NVIDIA, reinicie o computador e verifique de novo.", link: "https://www.nvidia.com/drivers" },
      };
    }
    ctx.python ??= findPython();
    if (!ctx.python) return { estado: "indisponivel", detalhe: "Não achei o Python 3.11 ou mais novo neste computador.", ...base, acaoManual: { texto: "Instale o Python e verifique de novo.", link: "https://www.python.org/downloads/" } };
    return {
      estado: "faltando",
      detalhe: `GPU NVIDIA com ${Math.round(ctx.gpu.memoriaMB / 1024)} GB encontrada. Vai criar o venv de treino com o Python ${ctx.python.versao}.`,
      ...base,
    };
  }
  throw new Error(`passo desconhecido: ${id}`);
}

function feitosSim() {
  return lerJson(FEITOS_SIM)?.passos ?? [];
}

function verificarSim(id) {
  const base = {
    python: { downloadMB: null, discoMB: 365 },
    ollama: { downloadMB: 1954, discoMB: 3369 },
    modelos: { downloadMB: 3946, discoMB: 0 },
    quantizacao: { downloadMB: 5158, discoMB: 0 },
    treino: { downloadMB: 2200, discoMB: TREINO_DISCO_MB },
  }[id];
  const faltando = (detalhe) => ({ estado: "faltando", detalhe: `[simulado] ${detalhe}`, ...base });
  if (SIM === "pronto" || feitosSim().includes(id)) return { estado: "pronto", detalhe: "[simulado] Pronto.", ...base };
  if (SIM === "indisponivel" && id === "python") return { estado: "pronto", detalhe: "[simulado] Pronto.", ...base };
  if (SIM === "indisponivel" && id === "ollama") {
    return {
      estado: "indisponivel",
      detalhe: "[simulado] Não consigo instalar o Ollama sozinho aqui, porque isso exigiria rodar um script baixado ou pedir senha de administrador. Instale pelo site oficial e clique em verificar de novo.",
      ...base,
      acaoManual: { texto: "No terminal, o comando oficial é o abaixo.", link: "https://ollama.com/download", comando: "curl -fsSL https://ollama.com/install.sh | sh" },
    };
  }
  if (SIM === "indisponivel" && id === "treino") return { estado: "indisponivel", detalhe: "[simulado] Não encontrei uma GPU NVIDIA. O treino precisa de uma placa NVIDIA com 6 GB ou mais.", ...base };
  if (SIM === "parado" && id === "python") return { estado: "pronto", detalhe: "[simulado] Pronto.", ...base };
  if (SIM === "parado" && id === "ollama") return { estado: "parado", detalhe: "[simulado] O Ollama está instalado, mas o servidor não está rodando. A configuração inicia o servidor.", ...base, downloadMB: 0 };
  if (id === "modelos" || id === "quantizacao") return faltando("Depende do Ollama estar rodando.");
  return faltando(`Falta instalar ${META[id].titulo}.`);
}

/** Estado de todos os passos + progresso da instalação (se houver). Só lê. */
async function coletar() {
  const ctx = { ollama: { versao: null, nomes: [] } };
  const passos = [];
  if (!SIM) {
    const v = await ollamaGet("/api/version");
    if (v?.version) {
      ctx.ollama.versao = String(v.version);
      const t = await ollamaGet("/api/tags", 3000);
      ctx.ollama.nomes = (t?.models ?? []).map((m) => m.name ?? m.model).filter(Boolean);
    }
  }
  const progresso = lerProgresso();
  for (const meta of PASSOS) {
    const r = SIM ? verificarSim(meta.id) : await verificarReal(meta.id, ctx);
    let estado = r.estado;
    let naFila = false;
    if (progresso?.status === "instalando" && progresso.passos.includes(meta.id) && estado !== "pronto") {
      if (progresso.passoAtual === meta.id) estado = "instalando";
      else naFila = progresso.passos.indexOf(meta.id) > progresso.passos.indexOf(progresso.passoAtual ?? "");
    }
    passos.push({
      id: meta.id,
      titulo: meta.titulo,
      grupo: meta.grupo,
      paraQue: meta.paraQue,
      necessarioPara: meta.necessarioPara,
      dependeDe: meta.dependeDe,
      licencas: meta.licencas,
      estado,
      detalhe: r.detalhe,
      tamanhoMB: r.downloadMB ?? null,
      discoMB: r.discoMB ?? 0,
      naFila,
      ...(r.acaoManual ? { acaoManual: r.acaoManual } : {}),
    });
  }
  return { simulado: SIM, plataforma: process.platform, espacoLivreMB: SIM ? 200000 : espacoLivreMB(), folgaMB: FOLGA_MB, passos, progresso };
}

// ------------------------------------------------------------------ progresso e trava
function lerProgresso() {
  const p = lerJson(ESTADO);
  if (!p || typeof p !== "object") return null;
  if (p.status === "instalando" && trava()?.pid !== p.pid) return { ...p, status: "interrompido", erro: p.erro ?? { passo: p.passoAtual ?? null, mensagem: "A instalação foi interrompida antes de terminar.", acao: "Clique em tentar de novo: o que já foi baixado é aproveitado." } };
  return p;
}

/**
 * A trava só vale com o processo vivo E o arquivo renovado há pouco (o instalador o renova a cada 5 s). Só o pid não
 * basta: depois de uma queda de energia o sistema pode dar o mesmo número a outro programa, e cancelar o encerraria.
 */
function trava() {
  const t = lerJson(TRAVA);
  if (!t || !vivo(t.pid)) return null;
  try {
    return Date.now() - fs.statSync(TRAVA).mtimeMs < TRAVA_VALE_MS ? t : null;
  } catch {
    return null;
  }
}

function renovarTrava() {
  try {
    const agora = new Date();
    fs.utimesSync(TRAVA, agora, agora);
  } catch {
    /* trava já solta */
  }
}

function adquirirTrava() {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  for (let i = 0; i < 2; i++) {
    try {
      fs.writeFileSync(TRAVA, JSON.stringify({ pid: process.pid, em: new Date().toISOString() }), { flag: "wx" });
      return true;
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      if (trava()) return false;
      try {
        fs.rmSync(TRAVA, { force: true });
      } catch {
        /* tenta de novo */
      }
    }
  }
  return false;
}

function soltarTrava() {
  const t = lerJson(TRAVA);
  if (!t || t.pid === process.pid) {
    try {
      fs.rmSync(TRAVA, { force: true });
    } catch {
      /* ignora */
    }
  }
}

let P = null;
let ultimaEscrita = 0;
function salvar(patch = {}, forcar = false) {
  Object.assign(P, patch, { atualizadoEm: new Date().toISOString() });
  const agora = Date.now();
  if (!forcar && agora - ultimaEscrita < 300) return;
  ultimaEscrita = agora;
  escreverJson(ESTADO, P);
}

function linha(texto) {
  for (const bruta of String(texto).split(/[\r\n]+/)) {
    const l = limpar(bruta).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").trim();
    if (l.length < 2 || /^Progress \d+ of \d+/.test(l) || /^[-\\|/]+$/.test(l)) continue;
    P.linhas.push(l.slice(0, 300));
  }
  if (P.linhas.length > 15) P.linhas.splice(0, P.linhas.length - 15);
  salvar();
}

class Falha extends Error {
  constructor(mensagem, acao) {
    super(mensagem);
    this.acao = acao;
  }
}

let cancelado = false;
let filho = null;
let abortador = null;

/** Roda um programa fixo, mandando as linhas de saída para o progresso. */
function rodar(cmd, args, { cwd = ROOT, env = {}, aoLinha } = {}) {
  return new Promise((resolve) => {
    const c = spawn(cmd, args, { cwd, windowsHide: true, detached: !WIN, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8", PIP_DISABLE_PIP_VERSION_CHECK: "1", ...env } });
    filho = c;
    salvar({ filhoPid: c.pid ?? null }, true);
    const ler = (buf) => {
      const texto = buf.toString("utf8");
      aoLinha?.(texto);
      linha(texto);
    };
    c.stdout.on("data", ler);
    c.stderr.on("data", ler);
    c.on("error", (e) => {
      linha(`Erro ao iniciar o programa: ${e.code ?? e.message}`);
      resolve({ code: -1 });
    });
    c.on("close", (code) => {
      filho = null;
      salvar({ filhoPid: null }, true);
      resolve({ code });
    });
  });
}

function pip(requisitos, python) {
  return rodar(python, ["-m", "pip", "install", "--progress-bar", "raw", "-r", requisitos], {
    aoLinha: (texto) => {
      const m = [...texto.matchAll(/Progress (\d+) of (\d+)/g)].pop();
      if (m && Number(m[2]) > 0) salvar({ porcentagem: Math.min(99, Math.floor((Number(m[1]) / Number(m[2])) * 100)) });
    },
  });
}

// ------------------------------------------------------------------ instalação de cada passo
async function esperarServidor(ms = 45000) {
  const ate = Date.now() + ms;
  while (Date.now() < ate) {
    if (cancelado) throw new Falha("Cancelado.");
    if ((await ollamaGet("/api/version", 1500))?.version) return true;
    await new Promise((r) => setTimeout(r, 700));
  }
  return false;
}

function iniciarServidor(bin) {
  const c = spawn(bin, ["serve"], { detached: true, stdio: "ignore", windowsHide: true, env: process.env });
  c.on("error", () => {});
  c.unref();
}

async function instalarPython() {
  salvar({ rotulo: "Preparando o Python dos exercícios", porcentagem: null });
  const r = await rodar(process.execPath, [SETUP_PYTHON]);
  if (r.code !== 0) throw new Falha("Não consegui preparar o Python dos exercícios.", "Veja as últimas linhas abaixo. Se o erro for de rede, tente de novo: o que já foi baixado é aproveitado.");
}

async function instalarOllama() {
  if ((await ollamaGet("/api/version"))?.version) return;
  let bin = acharOllama();
  if (!bin) {
    if (WIN && achar("winget")) {
      salvar({ rotulo: "Instalando o Ollama (winget)", porcentagem: null });
      const r = await rodar("winget", ["install", "--id", "Ollama.Ollama", "-e", "--silent", "--accept-package-agreements", "--accept-source-agreements"]);
      if (cancelado) throw new Falha("Cancelado.");
      bin = acharOllama();
      if (r.code !== 0 && !bin) throw new Falha("O winget não conseguiu instalar o Ollama.", "Instale pelo site oficial (ollama.com/download) e clique em verificar de novo.");
    } else if (process.platform === "darwin" && achar("brew")) {
      salvar({ rotulo: "Instalando o Ollama (Homebrew)", porcentagem: null });
      const r = await rodar("brew", ["install", "ollama"]);
      if (cancelado) throw new Falha("Cancelado.");
      bin = acharOllama();
      if (r.code !== 0 && !bin) throw new Falha("O Homebrew não conseguiu instalar o Ollama.", "Instale pelo site oficial (ollama.com/download) e clique em verificar de novo.");
    } else {
      throw new Falha("Não consigo instalar o Ollama sozinho neste computador.", "Instale pelo site oficial (ollama.com/download) e clique em verificar de novo.");
    }
  }
  if (!bin) throw new Falha("O Ollama foi instalado, mas não achei o programa.", "Abra o aplicativo do Ollama uma vez e clique em tentar de novo.");
  if (!(await ollamaGet("/api/version"))?.version) {
    salvar({ rotulo: "Iniciando o servidor do Ollama", porcentagem: null });
    linha("Iniciando o servidor do Ollama...");
    iniciarServidor(bin);
    if (!(await esperarServidor())) throw new Falha("O servidor do Ollama não respondeu depois de iniciado.", "Abra o aplicativo do Ollama e clique em tentar de novo.");
  }
}

async function baixarModelos(modelos) {
  const t = await ollamaGet("/api/tags", 4000);
  const nomes = (t?.models ?? []).map((m) => m.name ?? m.model);
  const faltam = modelos.filter((m) => !temModelo(nomes, m));
  for (const [i, modelo] of faltam.entries()) {
    const rotulo = `Baixando ${modelo}${faltam.length > 1 ? ` (${i + 1} de ${faltam.length})` : ""}`;
    salvar({ rotulo, porcentagem: 0 });
    abortador = new AbortController();
    let res;
    try {
      res = await fetch(`${OLLAMA_URL}/api/pull`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: modelo, stream: true }), signal: abortador.signal });
    } catch {
      if (cancelado) throw new Falha("Cancelado.");
      throw new Falha("Não consegui falar com o Ollama para baixar o modelo.", "Confira se o Ollama está rodando e tente de novo.");
    }
    if (!res.ok || !res.body) throw new Falha(`O Ollama recusou o download de ${modelo} (HTTP ${res.status}).`, "Confira o nome do modelo em OLLAMA_MODEL / OLLAMA_EMBED_MODEL no .env.");
    const camadas = new Map();
    let sucesso = false;
    let ultimoStatus = "";
    let resto = "";
    const dec = new TextDecoder();
    try {
      for await (const pedaco of res.body) {
        resto += dec.decode(pedaco, { stream: true });
        const linhas = resto.split("\n");
        resto = linhas.pop() ?? "";
        for (const l of linhas) {
          if (!l.trim()) continue;
          let ev;
          try {
            ev = JSON.parse(l);
          } catch {
            continue;
          }
          if (ev.error) throw new Falha(`O Ollama não conseguiu baixar ${modelo}: ${limpar(String(ev.error)).slice(0, 200)}`, "Confira a conexão com a internet e o nome do modelo, e tente de novo: o download continua de onde parou.");
          if (ev.status === "success") sucesso = true;
          if (ev.digest && ev.total) camadas.set(ev.digest, { total: ev.total, feito: ev.completed ?? 0 });
          if (camadas.size) {
            let total = 0;
            let feito = 0;
            for (const c of camadas.values()) {
              total += c.total;
              feito += c.feito;
            }
            const pct = Math.min(99, Math.floor((feito / total) * 100));
            salvar({ porcentagem: Math.max(P.porcentagem ?? 0, pct) });
          }
          if (ev.status && ev.status !== ultimoStatus && !ev.digest) {
            ultimoStatus = ev.status;
            linha(ev.status);
          }
        }
      }
    } catch (e) {
      if (e instanceof Falha) throw e;
      if (cancelado) throw new Falha("Cancelado.");
      throw new Falha("A conexão com o Ollama caiu no meio do download.", "Tente de novo: o download continua de onde parou.");
    } finally {
      abortador = null;
    }
    if (!sucesso) throw new Falha(`O download de ${modelo} terminou sem confirmação.`, "Tente de novo: o download continua de onde parou.");
    salvar({ porcentagem: 100 }, true);
  }
}

async function instalarTreino() {
  const python = findPython();
  if (!python) throw new Falha("Não achei o Python 3.11 ou mais novo.", "Instale o Python e tente de novo.");
  const py = venvPython(VENV_TREINO);
  const carimbo = path.join(VENV_TREINO, ".pw-stamp");
  const hash = sha(REQ_TREINO);
  if (fs.existsSync(VENV_TREINO) && !(fs.existsSync(carimbo) && fs.readFileSync(carimbo, "utf8").trim() === hash && fs.existsSync(py))) {
    // Venv incompleto (sem carimbo) ou de outra versão das dependências: refaz do zero.
    linha("Refazendo o venv de treino incompleto...");
    await fs.promises.rm(VENV_TREINO, { recursive: true, force: true });
  }
  if (!fs.existsSync(py)) {
    salvar({ rotulo: "Criando o venv de treino", porcentagem: null });
    fs.mkdirSync(path.dirname(VENV_TREINO), { recursive: true });
    const r = await rodar(python.cmd, [...python.pre, "-m", "venv", VENV_TREINO]);
    if (r.code !== 0) throw new Falha("Não consegui criar o venv de treino.", "Veja as últimas linhas abaixo.");
  }
  salvar({ rotulo: "Baixando o PyTorch e as bibliotecas de treino (cerca de 2,2 GB, dos quais 2,1 GB são só do PyTorch)", porcentagem: 0 });
  const r = await pip(REQ_TREINO, py);
  if (cancelado) throw new Falha("Cancelado.");
  if (r.code !== 0) throw new Falha("A instalação das bibliotecas de treino falhou.", "Veja as últimas linhas abaixo. Se o erro for de rede, tente de novo: o que já foi baixado é aproveitado.");
  salvar({ rotulo: "Conferindo a GPU", porcentagem: null });
  const teste = await rodar(py, ["-c", "import torch,sys; sys.exit(0 if torch.cuda.is_available() else 3); "]);
  if (teste.code !== 0) throw new Falha("O PyTorch foi instalado, mas não enxerga a GPU.", "Atualize o driver da NVIDIA (o torch desta versão pede CUDA 13.2 ou mais novo), reinicie o computador e tente de novo.");
  fs.writeFileSync(carimbo, hash + "\n");
}

// ------------------------------------------------------------------ simulação
const SLEEPER = "const {spawn}=require('node:child_process');const n=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});console.log('neto:'+n.pid);setInterval(()=>{},1000)";

async function simularPasso(id) {
  const indisponivel = verificarSim(id).estado === "indisponivel";
  if (indisponivel) throw new Falha(limpar(verificarSim(id).detalhe.replace("[simulado] ", "")), "Siga a orientação do painel e clique em verificar de novo.");
  salvar({ rotulo: `[simulado] ${META[id].titulo}`, porcentagem: 0 });
  const c = spawn(process.execPath, ["-e", SLEEPER], { detached: !WIN, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
  filho = c;
  salvar({ filhoPid: c.pid ?? null }, true);
  c.stdout.on("data", (b) => linha(`processo ${c.pid} com descendente ${String(b).trim()}`));
  const inicio = Date.now();
  try {
    while (Date.now() - inicio < SIM_MS) {
      if (cancelado) throw new Falha("Cancelado.");
      salvar({ porcentagem: Math.min(99, Math.floor(((Date.now() - inicio) / SIM_MS) * 100)) });
      await new Promise((r) => setTimeout(r, 120));
    }
    if (SIM === "erro" && id === "ollama") {
      linha("[simulado] winget: falha ao baixar o instalador (0x80072ee7)");
      linha(`[simulado] sem permissão em ${path.join(ROOT, ".runner", "ambiente")} (pasta do usuário: ${os.homedir()})`);
      throw new Falha("O winget não conseguiu instalar o Ollama.", "Confira a conexão com a internet e tente de novo, ou instale pelo site oficial (ollama.com/download).");
    }
  } finally {
    matarArvore(c.pid);
    filho = null;
    salvar({ filhoPid: null }, true);
  }
  salvar({ porcentagem: 100 }, true);
  const feitos = new Set(feitosSim());
  feitos.add(id);
  escreverJson(FEITOS_SIM, { passos: [...feitos] });
}

// ------------------------------------------------------------------ comandos
const RUNNERS = { python: instalarPython, ollama: instalarOllama, modelos: () => baixarModelos([MODELO, MODELO_EMBED]), quantizacao: () => baixarModelos([MODELO_QUANT]), treino: instalarTreino };

function fmtMB(n) {
  return n >= 1000 ? `${(n / 1000).toFixed(1).replace(".", ",")} GB` : `${n} MB`;
}

async function cmdEstado(json) {
  const e = await coletar();
  if (json) return console.log(JSON.stringify(e));
  const marca = { pronto: "✓", faltando: "·", indisponivel: "✗", parado: "!", instalando: "…" };
  console.log(`Ambiente da trilha AI Engineering${SIM ? ` [simulação: ${SIM}]` : ""}\n`);
  for (const p of e.passos) {
    console.log(`  ${marca[p.estado] ?? "?"} ${p.id.padEnd(12)} ${p.estado.padEnd(12)} ${p.grupo.padEnd(9)} ${p.detalhe}`);
    if (p.estado !== "pronto" && p.tamanhoMB) console.log(`  ${" ".repeat(26)}download de cerca de ${fmtMB(p.tamanhoMB)}`);
    if (p.acaoManual) console.log(`  ${" ".repeat(26)}${p.acaoManual.texto} ${p.acaoManual.link}${p.acaoManual.comando ? `\n  ${" ".repeat(26)}${p.acaoManual.comando}` : ""}`);
  }
  if (e.espacoLivreMB !== null) console.log(`\nEspaço livre em disco: ${fmtMB(e.espacoLivreMB)}`);
  const faltaEssencial = e.passos.filter((p) => p.grupo === "essencial" && p.estado !== "pronto");
  const faltaOpcional = e.passos.filter((p) => p.grupo === "opcional" && p.estado !== "pronto" && p.estado !== "indisponivel").map((p) => p.id);
  console.log(
    faltaEssencial.length
      ? "\nPara instalar o que falta: npm run ambiente -- instalar"
      : `\nTudo o que a trilha precisa está pronto.${faltaOpcional.length ? ` Opcionais: npm run ambiente -- instalar ${faltaOpcional.join(" ")}` : ""}`,
  );
}

async function cmdInstalar(args) {
  for (const a of args) if (!IDS.includes(a)) return erro(`Passo desconhecido: "${a.slice(0, 30)}". Passos válidos: ${IDS.join(", ")}.`);
  const pedidos = args.length ? IDS.filter((id) => args.includes(id)) : ESSENCIAIS;
  const e = await coletar();
  const porId = Object.fromEntries(e.passos.map((p) => [p.id, p]));
  const pendentes = pedidos.filter((id) => porId[id].estado !== "pronto");
  if (!pendentes.length) {
    console.log("Nada a fazer: tudo o que foi pedido já está pronto.");
    return 0;
  }
  if (!adquirirTrava()) return erro("Já existe uma instalação em andamento. Espere ela terminar ou cancele com `npm run ambiente -- cancelar`.");
  P = { status: "instalando", pid: process.pid, iniciadoEm: new Date().toISOString(), atualizadoEm: "", passos: pendentes, indice: 0, passoAtual: null, rotulo: "Começando", porcentagem: null, linhas: [], erro: null, filhoPid: null, simulado: SIM };
  salvar({}, true);
  setInterval(renovarTrava, 5000).unref();
  const sair = (codigo) => {
    soltarTrava();
    return codigo;
  };
  const aoCancelar = () => {
    cancelado = true;
    matarArvore(filho?.pid);
    abortador?.abort();
    try {
      P.status = "cancelado";
      P.rotulo = "Instalação cancelada";
      P.porcentagem = null;
      P.filhoPid = null;
      salvar({}, true);
    } catch {
      /* ignora */
    }
    soltarTrava();
    process.exit(130);
  };
  process.on("SIGINT", aoCancelar);
  process.on("SIGTERM", aoCancelar);
  try {
    for (const [i, id] of pendentes.entries()) {
      salvar({ indice: i, passoAtual: id, rotulo: META[id].titulo, porcentagem: null, filhoPid: null }, true);
      const agora = SIM ? verificarSim(id) : await verificarReal(id, { ollama: await ollamaInfo() });
      if (agora.estado === "pronto") continue;
      if (agora.estado === "indisponivel") throw new Falha(`${META[id].titulo}: ${limpar(agora.detalhe.replace("[simulado] ", ""))}`, agora.acaoManual ? `${agora.acaoManual.texto} ${agora.acaoManual.link}` : "Resolva isso e clique em verificar de novo.");
      for (const dep of META[id].dependeDe) {
        const d = SIM ? verificarSim(dep) : await verificarReal(dep, { ollama: await ollamaInfo() });
        if (d.estado !== "pronto" && !(dep === "ollama" && d.estado === "parado" && pendentes.includes("ollama"))) throw new Falha(`Antes de "${META[id].titulo}" é preciso ter o passo "${META[dep].titulo}" pronto.`, "Rode a configuração dos passos essenciais primeiro.");
      }
      const livre = SIM ? Infinity : espacoLivreMB();
      const preciso = (agora.downloadMB ?? 0) + agora.discoMB + FOLGA_MB;
      if (livre !== null && livre < preciso) throw new Falha(`Falta espaço em disco para "${META[id].titulo}": são necessários cerca de ${fmtMB(preciso)} (inclui folga de 2 GB) e há ${fmtMB(livre)} livres.`, "Libere espaço e tente de novo.");
      linha(`Passo ${i + 1} de ${pendentes.length}: ${META[id].titulo}`);
      await (SIM ? simularPasso(id) : RUNNERS[id]());
      if (!SIM) {
        const depois = await verificarReal(id, { ollama: await ollamaInfo() });
        if (depois.estado !== "pronto") throw new Falha(`${META[id].titulo}: a instalação terminou, mas a conferência final não passou.`, "Veja as últimas linhas abaixo e tente de novo.");
      }
      linha(`${META[id].titulo}: pronto.`);
    }
    salvar({ status: "concluido", passoAtual: null, rotulo: "Tudo pronto", porcentagem: 100, filhoPid: null }, true);
    console.log("✓ Instalação concluída.");
    return sair(0);
  } catch (err) {
    const f = err instanceof Falha ? err : new Falha("Erro inesperado durante a instalação.", "Veja as últimas linhas abaixo e tente de novo.");
    if (!(err instanceof Falha)) linha(`${err?.code ?? ""} ${err?.message ?? err}`);
    matarArvore(filho?.pid);
    salvar({ status: cancelado ? "cancelado" : "erro", erro: { passo: P.passoAtual, mensagem: limpar(f.message), acao: f.acao ?? "" }, filhoPid: null }, true);
    console.error(`✗ ${limpar(f.message)}${f.acao ? `\n  ${f.acao}` : ""}`);
    return sair(1);
  }
}

async function ollamaInfo() {
  const v = await ollamaGet("/api/version");
  if (!v?.version) return { versao: null, nomes: [] };
  const t = await ollamaGet("/api/tags", 3000);
  return { versao: String(v.version), nomes: (t?.models ?? []).map((m) => m.name ?? m.model).filter(Boolean) };
}

function cmdCancelar() {
  const t = trava();
  const p = lerJson(ESTADO);
  if (!t) {
    console.log("Nenhuma instalação em andamento.");
    return 0;
  }
  if (p?.pid && p.pid !== t.pid) return erro("O estado e a trava não batem; nada foi encerrado.");
  // O filho primeiro (em POSIX ele tem grupo próprio), depois o instalador e tudo o que sobrou da árvore.
  matarArvore(p?.filhoPid);
  matarArvore(t.pid);
  for (let i = 0; i < 40 && vivo(t.pid); i++) pausaSync(100);
  const estado = { ...(p ?? {}), status: "cancelado", rotulo: "Instalação cancelada", porcentagem: null, filhoPid: null, erro: null, atualizadoEm: new Date().toISOString() };
  escreverJson(ESTADO, estado);
  try {
    fs.rmSync(TRAVA, { force: true });
  } catch {
    /* ignora */
  }
  console.log("Instalação cancelada. Para retomar, rode a instalação de novo: o que já foi baixado é aproveitado.");
  return 0;
}

function cmdRemover(args) {
  if (args.length !== 1 || args[0] !== "treino") return erro("Só o passo `treino` pode ser removido: npm run ambiente -- remover treino");
  if (trava()) return erro("Há uma instalação em andamento. Cancele antes de remover.");
  if (SIM) {
    const feitos = feitosSim().filter((x) => x !== "treino");
    escreverJson(FEITOS_SIM, { passos: feitos });
    console.log("[simulado] Ambiente de treino removido.");
    return 0;
  }
  if (!fs.existsSync(VENV_TREINO) && !fs.existsSync(CACHE_TREINO)) {
    console.log("O ambiente de treino não está instalado.");
    return 0;
  }
  try {
    fs.rmSync(VENV_TREINO, { recursive: true, force: true });
    fs.rmSync(CACHE_TREINO, { recursive: true, force: true });
  } catch (e) {
    return erro(`Não consegui apagar .runner/treino (${e.code ?? "erro"}). Feche programas que estejam usando esse Python e tente de novo.`);
  }
  console.log("✓ Ambiente de treino removido (.runner/treino e .runner/treino-cache).");
  return 0;
}

function erro(mensagem) {
  console.error(`✗ ${mensagem}`);
  return 1;
}

const [comando = "estado", ...resto] = process.argv.slice(2);
let codigo;
if (comando === "estado") codigo = (await cmdEstado(resto.includes("--json")), 0);
else if (comando === "instalar") codigo = await cmdInstalar(resto);
else if (comando === "remover") codigo = cmdRemover(resto);
else if (comando === "cancelar") codigo = cmdCancelar();
else codigo = erro(`Comando desconhecido: "${comando.slice(0, 30)}". Use: estado, instalar, remover, cancelar.`);
process.exit(codigo);
