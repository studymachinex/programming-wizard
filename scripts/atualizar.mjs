/**
 * Atualização da plataforma: detecta o que está desatualizado e roda só o que for preciso (dependências, esquema do
 * banco, índices, conteúdo, reinício do servidor). O botão "Atualizar agora" (app/api/atualizacao/route.ts) e o
 * terminal chamam este mesmo script. Ver docs/specs/atualizacao/README.md.
 *
 *   npm run atualizar                          aplica o que falta (o mesmo que `aplicar`)
 *   node scripts/atualizar.mjs estado --json   o resultado da detecção (só lê)
 *   node scripts/atualizar.mjs aplicar --simular   só imprime o plano
 *   node scripts/atualizar.mjs aplicar --puxar     antes, avança o código para o GitHub (só fast-forward)
 *
 * Programas e argumentos são fixos. O processo principal só usa `node:*` (ele pode reinstalar node_modules); o `pg`
 * é carregado sob demanda pela detecção.
 */
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { criarCache, detectar } from "./atualizacao/detectar.mjs";
import { Falha, cancelarExecucao, executarAtualizacao } from "./atualizacao/executor.mjs";
import { lerGit } from "./atualizacao/git.mjs";
import { criarPassos } from "./atualizacao/passos.mjs";
import { motivos, planejar, tituloDaJanela } from "./atualizacao/plano.mjs";
import { caminhos, dormir, escreverJson, lerJson, vigiaAtivo } from "./atualizacao/util.mjs";

const ARQUIVO = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(ARQUIVO), "..");
const arq = caminhos(ROOT);

function erro(mensagem) {
  console.error(`✗ ${mensagem}`);
  return 1;
}

/** Pede ao vigia (scripts/servidor.mjs) para parar ou subir o Next e espera ele responder. */
function criarVigia() {
  async function pedir(pedido, esperado, esperaMs) {
    const id = randomUUID();
    escreverJson(arq.controle, { pedido, id, de: process.pid });
    const limite = Date.now() + esperaMs;
    while (Date.now() < limite) {
      const s = lerJson(arq.servidor);
      if (s?.id === id && esperado.includes(s.estado)) return true;
      await dormir(300);
    }
    return false;
  }
  return {
    async parar() {
      if (!(await pedir("parar", ["parado"], 60_000))) throw new Falha("O vigia não parou o servidor a tempo. Pare o servidor (Ctrl+C) e rode `npm run atualizar`.");
    },
    async subir() {
      await pedir("subir", ["rodando"], 90_000); // demorar não é erro: o vigia espera o Next voltar para node_modules
    },
  };
}

async function cmdEstado(args) {
  const cache = criarCache();
  const det = await detectar(ROOT, { cache });
  const vigia = vigiaAtivo(ROOT);
  const remoto = process.env.PW_VERIFICAR_GITHUB === "off" ? null : await lerGit(ROOT);
  const plano = planejar(det, { vigia });
  const progresso = lerJson(arq.estado);
  const saida = {
    banco: det.banco,
    primeiraConfiguracao: det.primeiraConfiguracao,
    itens: det.itens,
    bloqueia: det.bloqueia,
    dispensavel: det.dispensavel,
    titulo: tituloDaJanela(det),
    motivos: motivos(det),
    plano: plano.passos.map(({ id, titulo, exigeParada }) => ({ id, titulo, exigeParada })),
    precisaManual: plano.precisaManual,
    vigia,
    remoto: remoto && remoto.atras > 0 ? { atras: remoto.atras, podeAvancar: remoto.podeAvancar, motivo: remoto.motivo } : null,
    progresso: progresso ?? null,
  };
  if (args.includes("--json")) {
    console.log(JSON.stringify(saida, null, 2));
    return 0;
  }
  console.log(`${saida.titulo}${det.bloqueia ? " (a tela travaria)" : det.dispensavel ? " (a janela abriria com \"Agora não\")" : ": tudo em dia"}`);
  for (const m of saida.motivos) console.log(`  - ${m}`);
  if (saida.plano.length) console.log(`\nRodaria: ${saida.plano.map((p) => p.id).join(" → ")}`);
  return 0;
}

function imprimirPlano(det, plano, remoto, puxar) {
  console.log("Simulação: nada foi executado.\n");
  console.log(`Banco: ${det.banco.ok ? "responde" : `NÃO responde${det.banco.erro ? ` (${det.banco.erro})` : ""}`}`);
  if (det.primeiraConfiguracao) console.log("Situação: primeira configuração (banco vazio).");
  const marca = (k) => {
    const i = det.itens[k];
    if (i.emDia === null) return "desconhecido";
    if (k === "python" && !i.aplicavel) return "não instalado (ignorado)";
    return i.emDia ? "em dia" : `PENDENTE${i.detalhe ? ` (${i.detalhe})` : ""}`;
  };
  for (const k of ["dependencias", "cliente", "esquema", "indices", "sandbox", "conteudo", "python"]) console.log(`  ${k.padEnd(13)} ${marca(k)}`);
  if (puxar) {
    console.log(remoto ? `\nGitHub: ${remoto.atras} commit(s) à frente do seu; ${remoto.podeAvancar ? "pode avançar (fast-forward)" : `NÃO pode avançar (${remoto.motivo ?? "nada a baixar"})`}.` : "\nGitHub: sem branch com upstream, sem git ou nada a baixar.");
  }
  console.log(`\nA tela ${det.bloqueia ? "TRAVARIA" : det.dispensavel ? "mostraria a janela dispensável" : "ficaria livre"}.`);
  if (!plano.passos.length && !puxar) {
    console.log("\nNada a fazer.");
    return;
  }
  console.log("\nPlano:");
  const passos = puxar ? [{ id: "puxar", titulo: "Baixar a versão nova do GitHub", exigeParada: false }, ...plano.passos] : plano.passos;
  passos.forEach((p, n) => console.log(`  ${n + 1}. ${p.id.padEnd(13)} ${p.titulo}${p.exigeParada ? "  [servidor parado]" : ""}${p.servidorParado && !p.exigeParada ? "  [servidor segue parado]" : ""}`));
  if (plano.pararAntes) console.log(`\nServidor: ${plano.precisaManual ? "sem vigia; seria preciso parar o servidor à mão (Ctrl+C), `npm run atualizar`, `npm run dev`." : `o vigia para o servidor antes de "${plano.pararAntes}" e sobe de novo depois de "${plano.subirDepois}".`}`);
  if (plano.incompleto) console.log("Depois desses passos a detecção é refeita para ver o que sobrou.");
}

async function cmdAplicar(args) {
  const puxar = args.includes("--puxar");
  const simular = args.includes("--simular");
  const continuar = args.includes("--continuar");
  if (simular) {
    const det = await detectar(ROOT, { cache: criarCache() });
    const remoto = puxar ? await lerGit(ROOT) : null;
    imprimirPlano(det, planejar(det, { vigia: vigiaAtivo(ROOT) }), remoto, puxar);
    return 0;
  }

  const viaServidor = process.env.PW_ATUALIZACAO_VIA_SERVIDOR === "1";
  if (!viaServidor && !continuar && !vigiaAtivo(ROOT)) {
    console.log("Aviso: se o servidor (`npm run dev` ou `npm start`) estiver rodando, pare-o antes (Ctrl+C); o npm e o Prisma precisam dos arquivos livres.\n");
  }
  const cache = criarCache();
  const passos = criarPassos(ROOT);
  process.on("SIGINT", cancelarExecucao);
  process.on("SIGTERM", cancelarExecucao);

  let progressoImpresso = 0;
  const imprimir = setInterval(() => {
    const e = lerJson(arq.estado);
    if (!e) return;
    for (const p of e.passos.slice(progressoImpresso)) {
      if (p.estado === "pendente" || p.estado === "rodando") break;
      console.log(`${{ ok: "✓", erro: "✗", aviso: "!", pulado: "-" }[p.estado] ?? "·"} ${p.titulo}${p.detalhe ? `: ${p.detalhe}` : ""}`);
      progressoImpresso++;
    }
  }, 500);
  imprimir.unref();

  const r = await executarAtualizacao({
    root: ROOT,
    puxar,
    viaServidor,
    retomar: continuar,
    detectar: () => detectar(ROOT, { cache }),
    vigiaAtivo: () => vigiaAtivo(ROOT),
    vigia: criarVigia(),
    passos,
    reexecutarDepoisDePuxar: (mudou) => mudou,
  });
  clearInterval(imprimir);

  if (r.motivoTrava) return erro("Já existe uma atualização em andamento. Espere ela terminar.");
  if (r.reexecutar) {
    // O código acabou de mudar no disco: o resto roda num processo novo, com os módulos novos. A trava passa para ele.
    const filho = spawn(process.execPath, [ARQUIVO, "aplicar", "--continuar"], { stdio: "inherit", env: process.env, windowsHide: true });
    try {
      fs.writeFileSync(arq.trava, JSON.stringify({ pid: filho.pid, em: new Date().toISOString() }));
    } catch {
      /* o filho espera um pouco e desiste: o erro aparece lá */
    }
    return await new Promise((resolve) => filho.on("close", (code) => resolve(code ?? 1)));
  }
  const e = r.estado;
  // O que ainda não foi impresso (o último passo pode ter acabado antes do próximo ciclo).
  for (const p of (e?.passos ?? []).slice(progressoImpresso)) console.log(`${{ ok: "✓", erro: "✗", aviso: "!", pulado: "-", pendente: "·" }[p.estado] ?? "·"} ${p.titulo}${p.detalhe ? `: ${p.detalhe}` : ""}`);
  if (r.ok) {
    console.log("\n✓ Tudo em dia.");
    return 0;
  }
  if (e?.precisaManual) console.log("\nFaça assim:\n  1. pare o servidor (Ctrl+C no terminal do `npm run dev`)\n  2. npm run atualizar\n  3. npm run dev");
  return erro(r.erro ?? "A atualização falhou.");
}

const [comando = "aplicar", ...resto] = process.argv.slice(2);
let codigo;
if (comando === "estado") codigo = await cmdEstado(resto);
else if (comando === "aplicar") codigo = await cmdAplicar(resto);
else codigo = erro(`Comando desconhecido: "${comando.slice(0, 30)}". Use: estado [--json] ou aplicar [--puxar] [--simular].`);
process.exit(codigo);
