import { spawn } from "node:child_process";
import path from "node:path";
import { z } from "zod";
import { criarCache, detectar } from "../scripts/atualizacao/detectar.mjs";
import { buscarRemoto, lerGit, precisaBuscar, remotoDesligado } from "../scripts/atualizacao/git.mjs";
import { motivos, planejar, tituloDaJanela } from "../scripts/atualizacao/plano.mjs";
import { caminhos, lerJson, travaViva, vigiaAtivo } from "../scripts/atualizacao/util.mjs";
import type { AvaliacaoAtualizacao, ProgressoAtualizacao, RemotoAtualizacao } from "./atualizacao-tipos";
import { cacheDelPrefix } from "./redis";

/**
 * Lado servidor da atualização pela própria plataforma (docs/specs/atualizacao/README.md). Toda a detecção mora em
 * scripts/atualizacao (sem dependências, compartilhada com os scripts); aqui ficam o gate do layout, o cache curto
 * da detecção e o disparo do script que aplica, sempre com programa e argumentos fixos.
 */

const ROOT = process.cwd();
const SCRIPT = path.join(ROOT, "scripts", "atualizar.mjs");
const ARQ = caminhos(ROOT);

/** A detecção custa uma conexão ao banco e um `stat` por arquivo do conteúdo: no máximo uma vez a cada 3 s. */
const VALIDADE_DETECCAO_MS = 3000;
const VALIDADE_REMOTO_MS = 30_000;
const MAX_CORPO = 512;

/** Hospedado, com o executor desligado ou com a atualização desligada: sem gate, sem faixa e a rota recusa tudo. */
export function atualizacaoDesligada(): boolean {
  return Boolean(process.env.VERCEL) || process.env.CODE_RUNNER === "off" || process.env.PW_ATUALIZACAO === "off";
}

/** Nada do navegador vira argumento além deste booleano. */
export const pedidoAtualizacaoSchema = z.object({ acao: z.literal("aplicar"), puxar: z.boolean().optional().default(false) }).strict();
export type PedidoAtualizacao = z.infer<typeof pedidoAtualizacaoSchema>;

export async function lerPedidoAtualizacao(request: Request): Promise<{ pedido: PedidoAtualizacao } | { erro: string }> {
  const texto = await request.text();
  if (texto.length > MAX_CORPO) return { erro: "Corpo grande demais." };
  let json: unknown;
  try {
    json = JSON.parse(texto);
  } catch {
    return { erro: "JSON inválido." };
  }
  const r = pedidoAtualizacaoSchema.safeParse(json);
  return r.success ? { pedido: r.data } : { erro: 'Pedido inválido: use {"acao":"aplicar","puxar":true|false}.' };
}

type Deteccao = Awaited<ReturnType<typeof detectar>>;
type Memoria = {
  cache: ReturnType<typeof criarCache>;
  deteccao: { em: number; valor: Promise<Deteccao> } | null;
  remoto: { em: number; valor: RemotoAtualizacao | null; emAndamento: boolean };
  ultimoIdLimpo: string | null;
};
const g = globalThis as unknown as { pwAtualizacao?: Memoria };
const memoria: Memoria = (g.pwAtualizacao ??= { cache: criarCache(), deteccao: null, remoto: { em: 0, valor: null, emAndamento: false }, ultimoIdLimpo: null });

function detectarComCache(): Promise<Deteccao> {
  const agora = Date.now();
  if (memoria.deteccao && agora - memoria.deteccao.em < VALIDADE_DETECCAO_MS) return memoria.deteccao.valor;
  const valor = detectar(ROOT, { cache: memoria.cache });
  memoria.deteccao = { em: agora, valor };
  return valor;
}

/** Depois de disparar a atualização a detecção antiga não vale mais. */
export function esquecerDeteccao(): void {
  memoria.deteccao = null;
}

/** O estado.json do script, mais o que se deduz da trava: rodando de verdade ou interrompido. */
export function lerProgressoAtualizacao(): ProgressoAtualizacao | null {
  const e = lerJson(ARQ.estado);
  if (!e || typeof e !== "object" || typeof e.id !== "string" || !Array.isArray(e.passos)) return null;
  const viva = travaViva(ARQ.trava) !== null;
  const terminou = typeof e.terminadoEm === "string";
  const interrompido = !terminou && !viva;
  return {
    ...e,
    rodando: !terminou && viva,
    ...(interrompido ? { interrompido: true, ok: false, erro: e.erro ?? "A atualização foi interrompida antes de terminar." } : {}),
  } as ProgressoAtualizacao;
}

export function atualizacaoEmAndamento(): boolean {
  return travaViva(ARQ.trava) !== null;
}

/** Estado do GitHub guardado em memória; a ida à rede e os comandos do git acontecem em segundo plano, nunca dentro de uma requisição. */
async function atualizarRemoto(): Promise<void> {
  try {
    if (precisaBuscar(ROOT)) await buscarRemoto(ROOT);
    const git = await lerGit(ROOT);
    memoria.remoto.valor = git && git.atras > 0 ? { atras: git.atras, podeAvancar: git.podeAvancar, motivo: git.motivo as RemotoAtualizacao["motivo"] } : null;
  } catch {
    memoria.remoto.valor = null;
  }
  memoria.remoto.em = Date.now();
  memoria.remoto.emAndamento = false;
}

function remotoAtual(): RemotoAtualizacao | null {
  if (remotoDesligado()) return null;
  const r = memoria.remoto;
  if (!r.emAndamento && Date.now() - r.em > VALIDADE_REMOTO_MS) {
    r.emAndamento = true;
    void atualizarRemoto();
  }
  return r.valor;
}

const SEM_ATUALIZACAO: AvaliacaoAtualizacao = {
  modo: "ok",
  titulo: "",
  motivos: [],
  plano: [],
  bancoFora: false,
  primeiraConfiguracao: false,
  precisaManual: false,
  assinatura: "",
  remoto: null,
  progresso: null,
};

/** O servidor foi iniciado pelo vigia (npm run dev) e o vigia está vivo: dá para parar e subir o Next. */
function vigiaDisponivel(): boolean {
  return process.env.PW_VIGIA === "1" && vigiaAtivo(ROOT);
}

/**
 * O gate do layout. Roda antes de qualquer consulta ao Prisma. Se a própria detecção falhar por um motivo inesperado,
 * o app abre normalmente (o gate nunca pode ser o motivo de a plataforma não abrir).
 */
export async function avaliarAtualizacao(): Promise<AvaliacaoAtualizacao> {
  if (atualizacaoDesligada()) return SEM_ATUALIZACAO;
  try {
    const progresso = lerProgressoAtualizacao();
    // O cache em memória do servidor guarda aulas por até 5 minutos: depois de importar conteúdo, começa limpo.
    if (progresso?.terminadoEm && progresso.ok && memoria.ultimoIdLimpo !== progresso.id) {
      memoria.ultimoIdLimpo = progresso.id;
      void cacheDelPrefix("pw:");
    }
    const remoto = remotoAtual();
    if (progresso?.rodando) {
      return { ...SEM_ATUALIZACAO, modo: "bloqueia", titulo: "Atualizando a plataforma", remoto, progresso };
    }
    const det = await detectarComCache();
    const plano = planejar(det, { vigia: vigiaDisponivel() });
    return {
      modo: det.bloqueia ? "bloqueia" : det.dispensavel ? "opcional" : "ok",
      titulo: tituloDaJanela(det),
      motivos: motivos(det),
      plano: plano.passos.map(({ id, titulo, exigeParada }: { id: string; titulo: string; exigeParada: boolean }) => ({ id, titulo, exigeParada })),
      bancoFora: !det.banco.ok && !det.banco.desconhecido,
      primeiraConfiguracao: det.primeiraConfiguracao,
      precisaManual: plano.precisaManual,
      assinatura: det.assinatura,
      remoto,
      progresso,
    };
  } catch (e) {
    console.error("[atualizacao] a detecção falhou; abrindo o app sem o gate:", (e as Error).message);
    return SEM_ATUALIZACAO;
  }
}

/**
 * O script roda destacado e por um lançador que sai logo: no Windows `taskkill /T` mata a árvore pelo pid do pai, e o
 * script não pode estar na árvore do Next que ele mesmo manda o vigia parar. Os argumentos são os fixos abaixo.
 */
const LANCADOR = 'const { spawn } = require("node:child_process"); spawn(process.execPath, process.argv.slice(1), { detached: true, stdio: "ignore", windowsHide: true, env: process.env }).unref();';

export function iniciarAtualizacao(puxar: boolean): void {
  const args = [SCRIPT, "aplicar", ...(puxar ? ["--puxar"] : [])];
  const lancador = spawn(process.execPath, ["-e", LANCADOR, ...args], {
    cwd: ROOT,
    detached: true,
    stdio: "ignore",
    windowsHide: true,
    env: { ...process.env, PW_ATUALIZACAO_VIA_SERVIDOR: "1" },
  });
  lancador.on("error", () => {});
  lancador.unref();
  esquecerDeteccao();
}
