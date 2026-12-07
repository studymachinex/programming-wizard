/**
 * O motor da atualização: roda o plano passo a passo, mantém o progresso em .runner/atualizacao/estado.json,
 * cuida da trava e do vigia (parar o servidor só quando um passo exige). Os passos de verdade ficam em passos.mjs e
 * entram aqui como funções, então os testes rodam o motor com passos falsos.
 * Ver docs/specs/atualizacao/README.md, seções 2 e 3.
 */
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { planejar, PASSO } from "./plano.mjs";
import { WIN, adquirirTrava, caminhos, escreverJson, lerJson, limparTexto, matarArvore, renovarTrava, soltarTrava, travaViva } from "./util.mjs";

const LINHAS_DO_LOG = 40;
const MAX_RODADAS = 3;

/** Processos filhos em andamento e o pedido de cancelar (Ctrl+C no terminal): quem chama liga isto aos sinais. */
const filhos = new Set();
let cancelado = false;
export function cancelarExecucao() {
  cancelado = true;
  for (const pid of filhos) matarArvore(pid);
}

/** Erro com mensagem pronta para a tela. `log` troca as últimas linhas do passo; `precisaManual` mostra os três comandos. */
export class Falha extends Error {
  constructor(mensagem, { log, precisaManual } = {}) {
    super(mensagem);
    this.log = log;
    this.precisaManual = Boolean(precisaManual);
  }
}

/**
 * @param {object} ctx
 * @param {string} ctx.root
 * @param {boolean} [ctx.puxar]               começa pelo passo `puxar`
 * @param {boolean} [ctx.viaServidor]         chamado pela rota: sem vigia e com passo que exige parada, não roda nada
 * @param {boolean} [ctx.retomar]             continuação depois de um `puxar` (trava e progresso já existem)
 * @param {() => Promise<any>} ctx.detectar
 * @param {() => boolean} ctx.vigiaAtivo
 * @param {{ parar(): Promise<void>, subir(): Promise<void> }} ctx.vigia
 * @param {Record<string, (api: any) => Promise<any>>} ctx.passos  funções dos passos (ver passos.mjs)
 * @param {(mudou: boolean) => boolean} [ctx.reexecutarDepoisDePuxar]  decide se o processo deve ser refeito com o código novo
 * @returns {Promise<{ ok: boolean, reexecutar?: boolean, motivoTrava?: boolean, estado: any }>}
 */
export async function executarAtualizacao(ctx) {
  const { root } = ctx;
  const arq = caminhos(root);
  let E;
  if (ctx.retomar) {
    // Quem nos iniciou passa a trava para o nosso pid logo depois do spawn: espera um instante por isso.
    for (let i = 0; i < 50 && travaViva(arq.trava)?.pid !== process.pid; i++) await new Promise((r) => setTimeout(r, 100));
    E = lerJson(arq.estado);
    if (!E || travaViva(arq.trava)?.pid !== process.pid) return { ok: false, motivoTrava: true, estado: E };
  } else {
    if (!adquirirTrava(arq.trava)) return { ok: false, motivoTrava: true, estado: null };
    E = { id: randomUUID(), iniciadoEm: new Date().toISOString(), servidor: "rodando", puxar: Boolean(ctx.puxar), passos: [] };
    try {
      fs.writeFileSync(arq.log, "");
    } catch {
      /* sem log completo: o resto segue */
    }
  }
  const renovador = setInterval(() => renovarTrava(arq.trava), 5000);
  renovador.unref();

  let ultimaEscrita = 0;
  const salvar = (forcar = false) => {
    const agora = Date.now();
    if (!forcar && agora - ultimaEscrita < 300) return;
    ultimaEscrita = agora;
    try {
      escreverJson(arq.estado, E);
    } catch {
      /* o progresso é só informação: não derruba a atualização */
    }
  };
  salvar(true);

  let parado = false;
  let reexecutar = false;

  /** Roda um programa fixo, com a saída indo para o log do passo (últimas linhas) e para ultima.log. */
  const rodarPara = (passo) => (programa, args, { cwd = root, env = {}, timeoutMs = 10 * 60_000, shell = false, stdoutPara = null, silencioso = false } = {}) =>
    new Promise((resolve) => {
      const linhas = [];
      let timedOut = false;
      let erroInicio = null;
      if (cancelado) return resolve({ code: -1, timedOut: false, erroInicio: "cancelado", linhas });
      const c = spawn(programa, args, { cwd, shell, windowsHide: true, detached: !WIN, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ...env } });
      const receber = (buf) => {
        const texto = limparTexto(buf.toString("utf8").replace(/\x1b\[[0-9;?]*[A-Za-z]/g, ""), root);
        for (const l of texto.split(/[\r\n]+/)) {
          if (!l.trim()) continue;
          linhas.push(l.slice(0, 400));
          if (!silencioso) {
            passo.log = [...(passo.log ? passo.log.split("\n") : []), l.slice(0, 400)].slice(-LINHAS_DO_LOG).join("\n");
            try {
              fs.appendFileSync(arq.log, `${l}\n`);
            } catch {
              /* ignora */
            }
          }
        }
        salvar();
      };
      if (stdoutPara) c.stdout.pipe(stdoutPara);
      else c.stdout.on("data", receber);
      c.stderr.on("data", receber);
      const timer = setTimeout(() => {
        timedOut = true;
        matarArvore(c.pid);
      }, timeoutMs);
      if (c.pid) filhos.add(c.pid);
      c.on("error", (e) => {
        erroInicio = e.code ?? e.message;
      });
      c.on("close", (code) => {
        clearTimeout(timer);
        filhos.delete(c.pid);
        salvar(true);
        resolve({ code: erroInicio ? -1 : code, timedOut, erroInicio, linhas });
      });
    });

  const executarPasso = async (passo) => {
    if (cancelado) throw new Falha("Interrompido.");
    passo.estado = "rodando";
    salvar(true);
    const api = { root, passo, rodar: rodarPara(passo), detalhe: (t) => ((passo.detalhe = t), salvar()), ultimasLinhas: (n = 6) => (passo.log ?? "").split("\n").slice(-n).join("\n") };
    let resultado;
    try {
      resultado = (await ctx.passos[passo.id](api)) ?? {};
      passo.estado = resultado.estado ?? "ok";
      if (resultado.detalhe) passo.detalhe = resultado.detalhe;
    } catch (e) {
      passo.estado = "erro";
      passo.detalhe = e instanceof Falha ? e.message : `Erro inesperado: ${limparTexto(e?.message ?? e, root)}`;
      if (e instanceof Falha && e.log) passo.log = e.log;
      if (e instanceof Falha && e.precisaManual) E.precisaManual = true;
      salvar(true);
      throw e;
    }
    salvar(true);
    return resultado;
  };

  const adicionar = (p) => {
    const existente = E.passos.find((x) => x.id === p.id);
    if (existente) return existente;
    const novo = { id: p.id, titulo: p.titulo, estado: "pendente" };
    E.passos.push(novo);
    return novo;
  };

  try {
    if (ctx.puxar && !ctx.retomar) {
      const passo = adicionar(PASSO.puxar);
      const r = await executarPasso(passo);
      if (passo.estado === "ok" && ctx.reexecutarDepoisDePuxar?.(Boolean(r.mudou))) {
        reexecutar = true;
        return { ok: true, reexecutar: true, estado: E };
      }
    }
    for (let rodada = 0; rodada < MAX_RODADAS; rodada++) {
      const det = await ctx.detectar();
      const vigia = ctx.vigiaAtivo();
      const plano = planejar(det, { vigia });
      if (!plano.passos.length) break;
      if (plano.precisaManual && ctx.viaServidor) {
        E.precisaManual = true;
        throw new Falha("Esta atualização precisa parar o servidor, e ele não foi iniciado por `npm run dev`. Siga os três comandos abaixo.", { precisaManual: true });
      }
      for (const p of plano.passos) adicionar(p);
      salvar(true);
      for (const p of plano.passos) {
        if (p.id === plano.pararAntes && vigia) {
          E.servidor = "parando";
          salvar(true);
          await ctx.vigia.parar();
          parado = true;
          E.servidor = "parado";
          salvar(true);
        }
        await executarPasso(E.passos.find((x) => x.id === p.id));
        if (p.id === plano.subirDepois && parado) {
          E.servidor = "subindo";
          salvar(true);
          await ctx.vigia.subir();
          parado = false;
          E.servidor = "rodando";
          salvar(true);
        }
      }
      if (!plano.incompleto) break;
    }
    // Conferência final: o que bloqueia a tela tem que ter ficado em dia (as marcas são gravadas por quem aplica).
    const fim = await ctx.detectar();
    if (fim.bloqueia) {
      throw new Falha("A atualização terminou, mas a conferência final ainda aponta pendências. Veja os passos acima ou rode `npm run atualizar` de novo.");
    }
    E.ok = true;
    return { ok: true, estado: E };
  } catch (e) {
    E.ok = false;
    if (!(e instanceof Falha)) E.erro = limparTexto(e?.message ?? e, root);
    else E.erro = e.message;
    return { ok: false, estado: E, erro: E.erro };
  } finally {
    clearInterval(renovador);
    if (parado) {
      E.servidor = "subindo";
      salvar(true);
      try {
        await ctx.vigia.subir();
      } catch {
        /* o vigia sobe sozinho se quem pediu a parada morrer */
      }
      E.servidor = "rodando";
    }
    if (!reexecutar) {
      E.terminadoEm = new Date().toISOString();
      salvar(true);
      soltarTrava(arq.trava);
    } else {
      salvar(true);
    }
  }
}
