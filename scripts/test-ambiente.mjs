/**
 * Testes do motor do ambiente (scripts/ambiente.mjs) em modo simulado: nada da máquina é tocado.
 * Uso: node --test scripts/test-ambiente.mjs
 */
import { spawn, spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = path.join(ROOT, "scripts", "ambiente.mjs");
const SIM_DIR = path.join(ROOT, ".runner", "ambiente-sim");
const limpa = () => fs.rmSync(SIM_DIR, { recursive: true, force: true });

function rodar(args, sim, ms = 300) {
  return spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8", env: { ...process.env, PW_AMBIENTE_SIM: sim, PW_AMBIENTE_SIM_MS: String(ms) }, timeout: 60000 });
}
const estadoJson = (sim) => JSON.parse(rodar(["estado", "--json"], sim).stdout);
const lerEstado = () => JSON.parse(fs.readFileSync(path.join(SIM_DIR, "estado.json"), "utf8"));
const vivo = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
};
const espera = (ms) => new Promise((r) => setTimeout(r, ms));
async function ate(cond, ms = 15000) {
  const fim = Date.now() + ms;
  while (Date.now() < fim) {
    try {
      const v = cond();
      if (v) return v;
    } catch {
      /* ainda não */
    }
    await espera(100);
  }
  throw new Error("tempo esgotado");
}

before(limpa);
after(limpa);

test("estado simulado: cada cenário devolve os estados esperados", () => {
  const por = (sim) => Object.fromEntries(estadoJson(sim).passos.map((p) => [p.id, p.estado]));
  assert.deepEqual(por("faltando"), { python: "faltando", ollama: "faltando", modelos: "faltando", quantizacao: "faltando", treino: "faltando" });
  assert.equal(por("parado").ollama, "parado");
  assert.equal(por("indisponivel").ollama, "indisponivel");
  assert.equal(por("indisponivel").treino, "indisponivel");
  assert.ok(Object.values(por("pronto")).every((e) => e === "pronto"));
  const e = estadoJson("faltando");
  assert.ok(e.passos.every((p) => typeof p.detalhe === "string" && "tamanhoMB" in p));
  assert.equal(e.simulado, "faltando");
});

test("com tudo pronto, instalar é no-op e não cria progresso", () => {
  limpa();
  const r = rodar(["instalar"], "pronto");
  assert.equal(r.status, 0);
  assert.match(r.stdout, /Nada a fazer/);
  assert.equal(fs.existsSync(path.join(SIM_DIR, "estado.json")), false);
});

test("passos fora da lista e remover de outro passo são recusados", () => {
  for (const args of [["instalar", "../x"], ["instalar", "ollama;calc"], ["instalar", "Python"], ["remover", "python"], ["remover"], ["remover", "treino", "python"], ["apagar"]]) {
    const r = rodar(args, "faltando");
    assert.equal(r.status, 1, args.join(" "));
  }
  assert.equal(fs.existsSync(path.join(SIM_DIR, "estado.json")), false);
});

test("erro simulado: falha no passo certo, mensagem em português e nenhum caminho local no estado gravado", () => {
  limpa();
  const r = rodar(["instalar"], "erro");
  assert.equal(r.status, 1);
  const e = lerEstado();
  assert.equal(e.status, "erro");
  assert.equal(e.erro.passo, "ollama");
  assert.match(e.erro.mensagem, /winget/);
  const texto = JSON.stringify(e);
  assert.ok(texto.includes("<projeto>") && texto.includes("<home>"), "caminhos trocados por nomes genéricos");
  for (const proibido of [ROOT, os.homedir(), ROOT.replaceAll("\\", "/"), os.homedir().replaceAll("\\", "/"), JSON.stringify(ROOT).slice(1, -1)]) assert.ok(!texto.includes(proibido), `vazou: ${proibido.slice(0, 8)}...`);
  assert.equal(fs.existsSync(path.join(SIM_DIR, "trava.json")), false, "trava solta no erro");
  // depois do erro dá para recomeçar
  limpa();
  assert.equal(rodar(["instalar"], "faltando").status, 0);
});

test("indisponível simulado: a instalação para com a orientação, sem instalar nada", () => {
  limpa();
  const r = rodar(["instalar"], "indisponivel");
  assert.equal(r.status, 1);
  const e = lerEstado();
  assert.equal(e.erro.passo, "ollama");
  assert.match(e.erro.acao, /ollama\.com\/download/);
});

test("cancelar no meio encerra a árvore de processos, solta a trava e permite recomeçar; segunda instalação é recusada", async () => {
  limpa();
  const inst = spawn(process.execPath, [SCRIPT, "instalar"], { env: { ...process.env, PW_AMBIENTE_SIM: "faltando", PW_AMBIENTE_SIM_MS: "20000" }, stdio: "ignore", windowsHide: true });
  const saiu = new Promise((r) => inst.on("exit", (c) => r(c)));
  const info = await ate(() => {
    const e = lerEstado();
    const l = e.linhas.find((x) => /descendente neto:\d+/.test(x));
    if (!l || !e.filhoPid) return null;
    return { filho: e.filhoPid, neto: Number(l.match(/neto:(\d+)/)[1]), pid: e.pid };
  });
  assert.ok(vivo(info.filho) && vivo(info.neto) && vivo(info.pid));

  // uma segunda instalação enquanto a primeira roda: recusada e sem mexer no progresso
  const antes = fs.readFileSync(path.join(SIM_DIR, "estado.json"), "utf8");
  const segunda = rodar(["instalar"], "faltando");
  assert.equal(segunda.status, 1);
  assert.match(segunda.stderr, /em andamento/);
  assert.equal(lerEstado().pid, info.pid);
  assert.ok(antes.length > 0);

  const c = rodar(["cancelar"], "faltando");
  assert.equal(c.status, 0, c.stderr);
  await Promise.race([saiu, espera(5000)]);
  await ate(() => !vivo(info.pid) && !vivo(info.filho) && !vivo(info.neto), 8000);
  const e = lerEstado();
  assert.equal(e.status, "cancelado");
  assert.equal(fs.existsSync(path.join(SIM_DIR, "trava.json")), false);

  // recomeçar funciona
  const de_novo = rodar(["instalar"], "faltando", 300);
  assert.equal(de_novo.status, 0, de_novo.stderr);
  assert.equal(lerEstado().status, "concluido");
  assert.ok(Object.values(Object.fromEntries(estadoJson("faltando").passos.map((p) => [p.id, p.estado]))).slice(0, 3).every((s) => s === "pronto"));
});

test("trava de processo morto é descartada", () => {
  limpa();
  fs.mkdirSync(SIM_DIR, { recursive: true });
  fs.writeFileSync(path.join(SIM_DIR, "trava.json"), JSON.stringify({ pid: 2147483000, em: "2000-01-01T00:00:00Z" }));
  fs.writeFileSync(path.join(SIM_DIR, "estado.json"), JSON.stringify({ status: "instalando", pid: 2147483000, passos: ["python"], passoAtual: "python", linhas: [], erro: null }));
  const e = estadoJson("faltando");
  assert.equal(e.progresso.status, "interrompido");
  assert.equal(rodar(["instalar"], "faltando").status, 0);
});

test("trava antiga com o pid reaproveitado por outro programa: não vale, e cancelar não encerra esse programa", async () => {
  limpa();
  fs.mkdirSync(SIM_DIR, { recursive: true });
  const outro = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { stdio: "ignore", windowsHide: true });
  try {
    const trava = path.join(SIM_DIR, "trava.json");
    fs.writeFileSync(trava, JSON.stringify({ pid: outro.pid, em: "2000-01-01T00:00:00Z" }));
    const antiga = new Date(Date.now() - 10 * 60_000);
    fs.utimesSync(trava, antiga, antiga);
    fs.writeFileSync(path.join(SIM_DIR, "estado.json"), JSON.stringify({ status: "instalando", pid: outro.pid, filhoPid: outro.pid, passos: ["python"], passoAtual: "python", linhas: [], erro: null }));
    assert.equal(estadoJson("faltando").progresso.status, "interrompido");
    assert.match(rodar(["cancelar"], "faltando").stdout, /Nenhuma instalação/);
    await espera(300);
    assert.ok(vivo(outro.pid), "o programa alheio continua vivo");
    assert.equal(rodar(["instalar"], "faltando").status, 0);
    assert.ok(vivo(outro.pid));
  } finally {
    outro.kill();
  }
});
