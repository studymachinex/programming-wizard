/**
 * Testes da atualização pela própria plataforma (docs/specs/atualizacao/README.md, seção 8).
 * Uso: npm run test:atualizacao   (node --test; a rota é testada por scripts/test-atualizacao-route.ts)
 *
 * Nada aqui toca no banco real, no servidor da porta 3000 ou no repositório do projeto: tudo roda em pastas
 * temporárias (projetos falsos, repositórios git criados na hora, um processo filho falso no lugar do Next).
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { criarCache, detectar, hashArquivos, hashConteudo, hashesDoProjeto, normalizar, verificarDependencias, verificarPython } from "./atualizacao/detectar.mjs";
import { Falha, executarAtualizacao } from "./atualizacao/executor.mjs";
import { avancarGit, decidirAvanco, lerContagem, lerGit } from "./atualizacao/git.mjs";
import { nomeDoBackup, podarBackups } from "./atualizacao/passos.mjs";
import { motivos, planejar, tituloDaJanela } from "./atualizacao/plano.mjs";
import { caminhos, dormir, lerJson, vivo } from "./atualizacao/util.mjs";
import { iniciarVigia } from "./servidor.mjs";

const temporarios = [];
function pasta(prefixo = "pw-atz-") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefixo));
  temporarios.push(dir);
  return dir;
}
after(() => {
  for (const d of temporarios) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

function escrever(root, rel, texto) {
  const f = path.join(root, ...rel.split("/"));
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, typeof texto === "string" ? texto : JSON.stringify(texto));
}

/** Um projeto falso com tudo o que a detecção olha. */
function projetoFalso() {
  const root = pasta();
  escrever(root, "package.json", { dependencies: { a: "^1.0.0", "@s/b": "^2.0.0" }, devDependencies: { c: "^3.0.0" }, optionalDependencies: { opc: "^1.0.0" } });
  escrever(root, "package-lock.json", { packages: { "": {}, "node_modules/a": { version: "1.2.0" }, "node_modules/@s/b": { version: "2.0.1" }, "node_modules/c": { version: "3.0.0" }, "node_modules/opc": { version: "1.0.0" } } });
  escrever(root, "node_modules/a/package.json", { version: "1.2.0" });
  escrever(root, "node_modules/@s/b/package.json", { version: "2.0.1" });
  escrever(root, "node_modules/c/package.json", { version: "3.0.0" });
  escrever(root, "prisma/schema.prisma", "model A {\n  id String @id\n}\n");
  escrever(root, "node_modules/.prisma/client/schema.prisma", "model A {\n  id String @id\n}\n");
  escrever(root, "prisma/sql/indexes.sql", "select 1;\n");
  escrever(root, "scripts/setup-sql-sandbox.mjs", "// sandbox\n");
  escrever(root, "prisma/seed.ts", "// seed\n");
  escrever(root, "lib/content-schema.ts", "// schema do conteúdo\n");
  escrever(root, "content/tracks/t/track.json", "{}\n");
  escrever(root, "content/tracks/t/aula.md", "# aula\n");
  escrever(root, "runner/python/requirements.txt", "numpy==1.0\n");
  return root;
}

const bancoComMarcas = (root, marcas) => ({ ok: true, marcas: marcas ?? hashesDoProjeto(root), temTrilhas: true });

// ------------------------------------------------------------------ hash
describe("hash", () => {
  test("\\r\\n e \\n dão o mesmo valor", () => {
    const a = pasta();
    const b = pasta();
    escrever(a, "x/um.txt", "linha 1\r\nlinha 2\r\n");
    escrever(b, "x/um.txt", "linha 1\nlinha 2\n");
    assert.equal(hashArquivos(a, ["x/um.txt"]), hashArquivos(b, ["x/um.txt"]));
    assert.deepEqual([...normalizar(Buffer.from("a\r\nb\rc\r\n"))], [...Buffer.from("a\nb\rc\n")]);
  });

  test("a ordem dos arquivos não depende de como foram criados nem da ordem pedida", () => {
    const a = pasta();
    const b = pasta();
    for (const f of ["content/z.md", "content/a/b.md", "content/a.md", "content/B.md"]) escrever(a, f, `conteudo de ${f}`);
    for (const f of ["content/B.md", "content/a.md", "content/a/b.md", "content/z.md"]) escrever(b, f, `conteudo de ${f}`);
    for (const r of [a, b]) {
      escrever(r, "prisma/seed.ts", "s");
      escrever(r, "lib/content-schema.ts", "c");
    }
    assert.equal(hashConteudo(a).hash, hashConteudo(b).hash);
    assert.equal(hashArquivos(a, ["content/z.md", "content/a.md"]), hashArquivos(a, ["content/a.md", "content/z.md"]));
  });

  test("mudar um arquivo, ou o nome dele, muda o hash", () => {
    const root = projetoFalso();
    const antes = hashConteudo(root).hash;
    escrever(root, "content/tracks/t/aula.md", "# aula editada\n");
    const depois = hashConteudo(root).hash;
    assert.notEqual(antes, depois);
    fs.renameSync(path.join(root, "content/tracks/t/aula.md"), path.join(root, "content/tracks/t/aula2.md"));
    assert.notEqual(depois, hashConteudo(root).hash);
  });

  test("seed.ts e content-schema.ts entram no hash do conteúdo; __pycache__ não", () => {
    const root = projetoFalso();
    const base = hashConteudo(root).hash;
    escrever(root, "content/tracks/t/__pycache__/x.cpython-312.pyc", "lixo");
    assert.equal(hashConteudo(root).hash, base);
    escrever(root, "prisma/seed.ts", "// seed novo\n");
    const comSeed = hashConteudo(root).hash;
    assert.notEqual(comSeed, base);
    escrever(root, "lib/content-schema.ts", "// outro\n");
    assert.notEqual(hashConteudo(root).hash, comSeed);
  });

  test("com a assinatura barata igual o hash é reaproveitado; mudou, recalcula", () => {
    const root = projetoFalso();
    const cache = criarCache();
    assert.equal(hashConteudo(root, cache).reutilizado, false);
    assert.equal(hashConteudo(root, cache).reutilizado, true);
    escrever(root, "content/tracks/t/aula.md", "# outra aula com tamanho diferente\n");
    const r = hashConteudo(root, cache);
    assert.equal(r.reutilizado, false);
    assert.equal(r.hash, hashConteudo(root).hash);
  });
});

// ------------------------------------------------------------------ dependências, cliente e python
describe("dependências", () => {
  test("em dia quando as versões instaladas batem com o lock (inclui escopo e opcional ausente)", () => {
    const root = projetoFalso();
    const r = verificarDependencias(root, criarCache());
    assert.equal(r.emDia, true, JSON.stringify(r));
  });

  test("versão instalada diferente da do lock é detectada", () => {
    const root = projetoFalso();
    escrever(root, "node_modules/@s/b/package.json", { version: "2.0.0" });
    const r = verificarDependencias(root, criarCache());
    assert.equal(r.emDia, false);
    assert.deepEqual(r.divergentes, [{ nome: "@s/b", instalada: "2.0.0", esperada: "2.0.1" }]);
  });

  test("dependência não instalada, ou sem node_modules, é detectada", () => {
    const root = projetoFalso();
    fs.rmSync(path.join(root, "node_modules", "c"), { recursive: true });
    assert.equal(verificarDependencias(root, criarCache()).emDia, false);
    fs.rmSync(path.join(root, "node_modules"), { recursive: true });
    assert.equal(verificarDependencias(root, criarCache()).divergentes.length, 3);
  });

  test("python: sem venv é ignorado; com carimbo diferente está desatualizado", () => {
    const root = projetoFalso();
    assert.deepEqual(verificarPython(root), { aplicavel: false, emDia: true });
    escrever(root, ".runner/py/.pw-stamp", "carimbo-antigo\n");
    const r = verificarPython(root);
    assert.equal(r.aplicavel, true);
    assert.equal(r.emDia, false);
  });
});

// ------------------------------------------------------------------ detecção
describe("detecção", () => {
  test("tudo em dia: não bloqueia e não abre a janela", async () => {
    const root = projetoFalso();
    const det = await detectar(root, { banco: bancoComMarcas(root) });
    assert.equal(det.bloqueia, false);
    assert.equal(det.dispensavel, false);
    assert.deepEqual(planejar(det, { vigia: false }).passos, []);
  });

  test("AppMeta ausente (tabela nunca criada) bloqueia: esquema nunca aplicado", async () => {
    const root = projetoFalso();
    const det = await detectar(root, { banco: { ok: true, marcas: {}, tabelaAusente: true, temTrilhas: true } });
    assert.equal(det.bloqueia, true);
    assert.equal(det.itens.esquema.emDia, false);
    assert.equal(det.itens.esquema.detalhe, "nunca aplicado");
    assert.equal(det.primeiraConfiguracao, false);
    assert.equal(tituloDaJanela(det), "Atualização necessária");
  });

  test("tabela vazia e nenhuma trilha: primeira configuração", async () => {
    const root = projetoFalso();
    const det = await detectar(root, { banco: { ok: true, marcas: {}, tabelaAusente: true, temTrilhas: false } });
    assert.equal(det.primeiraConfiguracao, true);
    assert.equal(tituloDaJanela(det), "Primeira configuração");
  });

  test("cliente do Prisma desatualizado bloqueia", async () => {
    const root = projetoFalso();
    escrever(root, "prisma/schema.prisma", "model A {\n  id String @id\n  nome String\n}\n");
    const det = await detectar(root, { banco: bancoComMarcas(root, { ...hashesDoProjeto(root) }) });
    assert.equal(det.itens.cliente.emDia, false);
    assert.equal(det.bloqueia, true);
    assert.deepEqual(
      planejar(det, { vigia: true }).passos.map((p) => p.id),
      ["cliente"],
    );
  });

  test("cliente com fins de linha diferentes continua em dia", async () => {
    const root = projetoFalso();
    escrever(root, "node_modules/.prisma/client/schema.prisma", "model A {\r\n  id String @id\r\n}\r\n");
    const det = await detectar(root, { banco: bancoComMarcas(root) });
    assert.equal(det.itens.cliente.emDia, true);
  });

  test("só o conteúdo mudou: não bloqueia, mas a janela abre", async () => {
    const root = projetoFalso();
    const marcas = hashesDoProjeto(root);
    escrever(root, "content/tracks/t/aula.md", "# aula nova\n");
    const det = await detectar(root, { banco: bancoComMarcas(root, marcas) });
    assert.equal(det.bloqueia, false);
    assert.equal(det.dispensavel, true);
    assert.equal(det.itens.conteudo.emDia, false);
    assert.deepEqual(
      planejar(det, { vigia: false }).passos.map((p) => p.id),
      ["conteudo"],
    );
    assert.match(motivos(det)[0], /conteúdo novo/);
  });

  test("índices ou executor de SQL pendentes não bloqueiam; esquema pendente bloqueia", async () => {
    const root = projetoFalso();
    const marcas = hashesDoProjeto(root);
    const a = await detectar(root, { banco: bancoComMarcas(root, { ...marcas, indices: "velho", sandbox: "velho" }) });
    assert.equal(a.bloqueia, false);
    assert.equal(a.dispensavel, true);
    const b = await detectar(root, { banco: bancoComMarcas(root, { ...marcas, esquema: "velho" }) });
    assert.equal(b.bloqueia, true);
  });

  test("banco fora de ar bloqueia e o resto não é avaliado", async () => {
    const root = projetoFalso();
    const det = await detectar(root, { banco: { ok: false, erro: "Conexão recusada." } });
    assert.equal(det.bloqueia, true);
    assert.equal(tituloDaJanela(det), "O banco não está respondendo");
    assert.equal(det.itens.esquema.emDia, null);
    const plano = planejar(det, { vigia: false });
    assert.deepEqual(
      plano.passos.map((p) => p.id),
      ["banco"],
    );
    assert.equal(plano.incompleto, true);
  });

  test("a assinatura do 'Agora não' muda quando o hash do pendente muda", async () => {
    const root = projetoFalso();
    const marcas = hashesDoProjeto(root);
    escrever(root, "content/tracks/t/aula.md", "# v2\n");
    const a = await detectar(root, { banco: bancoComMarcas(root, marcas) });
    escrever(root, "content/tracks/t/aula.md", "# v3\n");
    const b = await detectar(root, { banco: bancoComMarcas(root, marcas) });
    assert.notEqual(a.assinatura, b.assinatura);
  });
});

// ------------------------------------------------------------------ planejamento
const itens = (pend = []) => ({
  dependencias: { emDia: !pend.includes("dependencias") },
  cliente: { emDia: !pend.includes("cliente") },
  esquema: { emDia: !pend.includes("esquema") },
  indices: { emDia: !pend.includes("indices") },
  sandbox: { emDia: !pend.includes("sandbox") },
  conteudo: { emDia: !pend.includes("conteudo") },
  python: { emDia: !pend.includes("python"), aplicavel: !pend.includes("python-ausente") },
});
const detFalsa = (pend = [], extra = {}) => ({ banco: { ok: true }, primeiraConfiguracao: false, itens: itens(pend), bloqueia: false, ...extra });

describe("planejamento", () => {
  test("a ordem dos passos e a janela de parada do servidor", () => {
    const plano = planejar(detFalsa(["conteudo", "indices", "esquema", "dependencias", "sandbox", "python"]), { vigia: true });
    assert.deepEqual(
      plano.passos.map((p) => p.id),
      ["dependencias", "backup", "esquema", "cliente", "indices", "sandbox", "python", "conteudo"],
    );
    assert.equal(plano.pararAntes, "dependencias");
    assert.equal(plano.subirDepois, "cliente");
    assert.deepEqual(
      plano.passos.map((p) => p.servidorParado),
      [true, true, true, true, false, false, false, false],
    );
    assert.equal(plano.precisaManual, false);
    assert.equal(plano.incompleto, false);
  });

  test("dependências novas sempre trazem o cliente (o postinstall pode não rodar)", () => {
    const plano = planejar(detFalsa(["dependencias"]), { vigia: true });
    assert.deepEqual(
      plano.passos.map((p) => p.id),
      ["dependencias", "cliente"],
    );
  });

  test("só esquema: backup e esquema sem parar o servidor", () => {
    const plano = planejar(detFalsa(["esquema"]), { vigia: false });
    assert.deepEqual(
      plano.passos.map((p) => p.id),
      ["backup", "esquema"],
    );
    assert.equal(plano.pararAntes, null);
    assert.equal(plano.precisaManual, false);
  });

  test("sem vigia e com passo que exige parada: precisaManual", () => {
    assert.equal(planejar(detFalsa(["cliente"]), { vigia: false }).precisaManual, true);
    assert.equal(planejar(detFalsa(["dependencias"]), { vigia: false }).precisaManual, true);
    assert.equal(planejar(detFalsa(["cliente"]), { vigia: true }).precisaManual, false);
    assert.equal(planejar(detFalsa(["conteudo"]), { vigia: false }).precisaManual, false);
  });

  test("python só entra se o venv existe; --puxar abre o plano", () => {
    assert.deepEqual(planejar(detFalsa(["python-ausente"]), { vigia: true }).passos, []);
    const plano = planejar(detFalsa(["conteudo"]), { vigia: true, puxar: true });
    assert.deepEqual(
      plano.passos.map((p) => p.id),
      ["puxar", "conteudo"],
    );
  });

  test("sem o pg (banco desconhecido) planeja dependências e refaz a detecção depois", () => {
    const det = detFalsa(["dependencias"], { banco: { ok: false, desconhecido: true } });
    const plano = planejar(det, { vigia: true });
    assert.deepEqual(
      plano.passos.map((p) => p.id),
      ["dependencias", "cliente"],
    );
    assert.equal(plano.incompleto, true);
  });
});

// ------------------------------------------------------------------ o motor (passos falsos)
function montarMotor(root, { vigia: temVigia = true, viaServidor = false, falharEm = null, pendencias = ["dependencias", "esquema", "cliente", "indices", "conteudo"] } = {}) {
  const pend = new Set(pendencias);
  const eventos = [];
  const quemTira = { dependencias: ["dependencias"], backup: [], esquema: ["esquema"], cliente: ["cliente"], indices: ["indices"], sandbox: ["sandbox"], conteudo: ["conteudo"] };
  const passos = {};
  for (const id of Object.keys(quemTira)) {
    passos[id] = async () => {
      eventos.push(`passo:${id}`);
      if (id === falharEm) throw new Falha(`${id} quebrou`, { log: "linha de log" });
      for (const k of quemTira[id]) pend.delete(k);
      return id === "backup" ? { estado: "pulado", detalhe: "banco vazio" } : {};
    };
  }
  return {
    eventos,
    pend,
    ctx: {
      root,
      viaServidor,
      detectar: async () => detFalsa([...pend], { bloqueia: ["dependencias", "cliente", "esquema"].some((k) => pend.has(k)) }),
      vigiaAtivo: () => temVigia,
      vigia: {
        parar: async () => void eventos.push("parar"),
        subir: async () => void eventos.push("subir"),
      },
      passos,
    },
  };
}

describe("motor da atualização", () => {
  test("para o servidor antes do primeiro passo que exige, sobe depois do último e grava o progresso", async () => {
    const root = pasta();
    const m = montarMotor(root);
    const r = await executarAtualizacao(m.ctx);
    assert.equal(r.ok, true, JSON.stringify(r.estado));
    assert.deepEqual(m.eventos, ["parar", "passo:dependencias", "passo:backup", "passo:esquema", "passo:cliente", "subir", "passo:indices", "passo:conteudo"]);
    const e = lerJson(caminhos(root).estado);
    assert.equal(e.ok, true);
    assert.equal(e.servidor, "rodando");
    assert.ok(e.terminadoEm);
    assert.deepEqual(
      e.passos.map((p) => `${p.id}:${p.estado}`),
      ["dependencias:ok", "backup:pulado", "esquema:ok", "cliente:ok", "indices:ok", "conteudo:ok"],
    );
    assert.equal(fs.existsSync(caminhos(root).trava), false, "a trava é solta no fim");
  });

  test("falha no meio da janela: o servidor sobe de volta e o resto fica pendente", async () => {
    const root = pasta();
    const m = montarMotor(root, { falharEm: "esquema" });
    const r = await executarAtualizacao(m.ctx);
    assert.equal(r.ok, false);
    assert.deepEqual(m.eventos, ["parar", "passo:dependencias", "passo:backup", "passo:esquema", "subir"]);
    const e = lerJson(caminhos(root).estado);
    assert.equal(e.ok, false);
    assert.equal(e.passos.find((p) => p.id === "esquema").estado, "erro");
    assert.equal(e.passos.find((p) => p.id === "esquema").log, "linha de log");
    assert.equal(e.passos.find((p) => p.id === "conteudo").estado, "pendente");
    assert.equal(fs.existsSync(caminhos(root).trava), false);
  });

  test("sem passo que exige parada o servidor nunca é tocado", async () => {
    const root = pasta();
    const m = montarMotor(root, { pendencias: ["indices", "conteudo"] });
    const r = await executarAtualizacao(m.ctx);
    assert.equal(r.ok, true);
    assert.deepEqual(m.eventos, ["passo:indices", "passo:conteudo"]);
  });

  test("chamado pelo servidor, sem vigia e com passo que exige parada: não roda nada e pede o caminho manual", async () => {
    const root = pasta();
    const m = montarMotor(root, { vigia: false, viaServidor: true });
    const r = await executarAtualizacao(m.ctx);
    assert.equal(r.ok, false);
    assert.deepEqual(m.eventos, []);
    assert.equal(lerJson(caminhos(root).estado).precisaManual, true);
  });

  test("pelo terminal, sem vigia, roda tudo (a pessoa já parou o servidor)", async () => {
    const root = pasta();
    const m = montarMotor(root, { vigia: false, viaServidor: false });
    const r = await executarAtualizacao(m.ctx);
    assert.equal(r.ok, true);
    assert.ok(!m.eventos.includes("parar"));
    assert.ok(m.eventos.includes("passo:cliente"));
  });

  test("a conferência final reprova se o que bloqueia continua pendente", async () => {
    const root = pasta();
    const m = montarMotor(root, { pendencias: ["esquema"] });
    m.ctx.passos.esquema = async () => ({}); // "aplicou", mas a marca não foi gravada
    const r = await executarAtualizacao(m.ctx);
    assert.equal(r.ok, false);
    assert.match(r.erro, /conferência final/);
  });

  test("segunda execução com a trava viva é recusada", async () => {
    const root = pasta();
    fs.mkdirSync(caminhos(root).dir, { recursive: true });
    fs.writeFileSync(caminhos(root).trava, JSON.stringify({ pid: process.pid }));
    const m = montarMotor(root);
    const r = await executarAtualizacao(m.ctx);
    assert.equal(r.motivoTrava, true);
    assert.deepEqual(m.eventos, []);
  });

  test("a saída do programa vai para o log do passo, e o tempo limite mata o processo", async () => {
    const root = pasta();
    const m = montarMotor(root, { pendencias: ["indices"] });
    let sobra;
    m.ctx.passos.indices = async (api) => {
      const r = await api.rodar(process.execPath, ["-e", "console.log('saida um'); console.error('saida dois')"]);
      assert.equal(r.code, 0);
      sobra = await api.rodar(process.execPath, ["-e", "setInterval(()=>{},1000)"], { timeoutMs: 400 });
      return {};
    };
    m.ctx.detectar = async () => detFalsa(sobra ? [] : ["indices"]);
    await executarAtualizacao(m.ctx);
    const e = lerJson(caminhos(root).estado);
    assert.match(e.passos[0].log, /saida um/);
    assert.match(e.passos[0].log, /saida dois/);
    assert.equal(sobra.timedOut, true);
    assert.match(fs.readFileSync(caminhos(root).log, "utf8"), /saida um/);
  });
});

describe("backups", () => {
  test("nome com data e hora, e só os 5 mais recentes ficam", () => {
    assert.equal(nomeDoBackup(new Date(2026, 11, 7, 9, 5, 3)), "pw-20261207-090503.sql.gz");
    const dir = pasta();
    for (let d = 1; d <= 8; d++) fs.writeFileSync(path.join(dir, `pw-2026120${d}-100000.sql.gz`), "x");
    fs.writeFileSync(path.join(dir, "outro.txt"), "x");
    const apagados = podarBackups(dir, 5);
    assert.equal(apagados.length, 3);
    assert.deepEqual(fs.readdirSync(dir).sort(), ["outro.txt", "pw-20261204-100000.sql.gz", "pw-20261205-100000.sql.gz", "pw-20261206-100000.sql.gz", "pw-20261207-100000.sql.gz", "pw-20261208-100000.sql.gz"]);
  });
});

// ------------------------------------------------------------------ git
// Configuração global vazia: o teste não depende (nem herda) a configuração do git de quem roda.
const CONFIG_VAZIA = path.join(pasta("pw-gitcfg-"), "config");
fs.writeFileSync(CONFIG_VAZIA, "");
const AMBIENTE_GIT = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com", GIT_CONFIG_GLOBAL: CONFIG_VAZIA, GIT_CONFIG_NOSYSTEM: "1" };
const g = (cwd, ...args) => execFileSync("git", ["-c", "commit.gpgsign=false", "-c", "core.autocrlf=false", ...args], { cwd, env: AMBIENTE_GIT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], windowsHide: true });

/** Um "GitHub" (repositório nu) e um clone com um commit; devolve também uma função para publicar commits no remoto. */
function repositorioComUpstream() {
  const base = pasta("pw-git-");
  const remoto = path.join(base, "remoto.git");
  const clone = path.join(base, "clone");
  const outro = path.join(base, "outro");
  fs.mkdirSync(remoto);
  g(remoto, "init", "-q", "--bare", "-b", "main");
  g(base, "clone", "-q", remoto, "clone");
  escrever(clone, "a.txt", "um\n");
  g(clone, "add", "a.txt");
  g(clone, "commit", "-q", "-m", "um");
  g(clone, "branch", "-M", "main");
  g(clone, "push", "-q", "-u", "origin", "main");
  g(base, "clone", "-q", remoto, "outro");
  const publicar = (arquivo, texto) => {
    escrever(outro, arquivo, texto);
    g(outro, "add", arquivo);
    g(outro, "commit", "-q", "-m", `muda ${arquivo}`);
    g(outro, "push", "-q", "origin", "HEAD:main");
    g(clone, "fetch", "-q");
  };
  return { clone, publicar };
}

describe("git", () => {
  test("parsing da contagem e a regra de decisão", () => {
    assert.equal(lerContagem("3\n"), 3);
    assert.equal(lerContagem(""), null);
    assert.equal(lerContagem("x"), null);
    assert.deepEqual(decidirAvanco({ atras: 0, sujo: false, ancestral: true }), { podeAvancar: false, motivo: null });
    assert.deepEqual(decidirAvanco({ atras: 2, sujo: false, ancestral: true }), { podeAvancar: true, motivo: null });
    assert.deepEqual(decidirAvanco({ atras: 2, sujo: true, ancestral: true }), { podeAvancar: false, motivo: "alteracoes-locais" });
    assert.deepEqual(decidirAvanco({ atras: 2, sujo: false, ancestral: false }), { podeAvancar: false, motivo: "historico-divergente" });
  });

  test("em dia: atrás 0, nada a avançar", async () => {
    const { clone } = repositorioComUpstream();
    const e = await lerGit(clone);
    assert.equal(e.atras, 0);
    assert.equal(e.podeAvancar, false);
  });

  test("atrás, árvore limpa e histórico em linha: pode avançar, e o fast-forward funciona", async () => {
    const { clone, publicar } = repositorioComUpstream();
    publicar("b.txt", "dois\n");
    publicar("c.txt", "tres\n");
    const e = await lerGit(clone);
    assert.equal(e.atras, 2);
    assert.equal(e.sujo, false);
    assert.equal(e.ancestral, true);
    assert.equal(e.podeAvancar, true);
    const r = await avancarGit(clone);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.ok(fs.existsSync(path.join(clone, "c.txt")));
    assert.equal((await lerGit(clone)).atras, 0);
  });

  test("árvore suja (arquivo rastreado modificado): não avança e não toca em nada", async () => {
    const { clone, publicar } = repositorioComUpstream();
    publicar("b.txt", "dois\n");
    escrever(clone, "a.txt", "um, editado\n");
    const e = await lerGit(clone);
    assert.equal(e.atras, 1);
    assert.equal(e.sujo, true);
    assert.equal(e.podeAvancar, false);
    assert.equal(e.motivo, "alteracoes-locais");
    const r = await avancarGit(clone);
    assert.equal(r.ok, false);
    assert.ok(!fs.existsSync(path.join(clone, "b.txt")));
    assert.equal(fs.readFileSync(path.join(clone, "a.txt"), "utf8"), "um, editado\n");
  });

  test("arquivo novo não rastreado não conta como sujo", async () => {
    const { clone, publicar } = repositorioComUpstream();
    publicar("b.txt", "dois\n");
    escrever(clone, "rascunho.txt", "meu\n");
    const e = await lerGit(clone);
    assert.equal(e.sujo, false);
    assert.equal(e.podeAvancar, true);
  });

  test("histórico divergente (commit local e commit no remoto): não avança", async () => {
    const { clone, publicar } = repositorioComUpstream();
    escrever(clone, "local.txt", "meu commit\n");
    g(clone, "add", "local.txt");
    g(clone, "commit", "-q", "-m", "local");
    publicar("b.txt", "dois\n");
    const e = await lerGit(clone);
    assert.equal(e.atras, 1);
    assert.equal(e.ancestral, false);
    assert.equal(e.podeAvancar, false);
    assert.equal(e.motivo, "historico-divergente");
    assert.equal((await avancarGit(clone)).ok, false);
  });

  test("só adiantado em relação ao remoto: nada a baixar", async () => {
    const { clone } = repositorioComUpstream();
    escrever(clone, "local.txt", "meu commit\n");
    g(clone, "add", "local.txt");
    g(clone, "commit", "-q", "-m", "local");
    const e = await lerGit(clone);
    assert.equal(e.atras, 0);
    assert.equal(e.podeAvancar, false);
  });

  test("sem .git ou sem upstream: não se aplica", async () => {
    assert.equal(await lerGit(pasta()), null);
    const dir = pasta();
    g(dir, "init", "-q");
    assert.equal(await lerGit(dir), null);
  });
});

// ------------------------------------------------------------------ vigia
const FILHO_FALSO = `
import net from "node:net";
import fs from "node:fs";
import { spawn } from "node:child_process";
const info = process.argv[2];
const neto = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
const srv = net.createServer((s) => s.end());
srv.listen(0, "127.0.0.1", () => fs.writeFileSync(info, JSON.stringify({ pid: process.pid, neto: neto.pid, port: srv.address().port })));
setInterval(() => {}, 1000);
`;
const SAI_SOZINHO = "setTimeout(() => process.exit(7), 300);";

const esperar = async (condicao, ms = 15000) => {
  const limite = Date.now() + ms;
  while (Date.now() < limite) {
    const v = await condicao();
    if (v) return v;
    await dormir(50);
  }
  throw new Error("tempo esgotado esperando a condição");
};
const abre = (port) =>
  new Promise((resolve) => {
    const s = net.connect({ port, host: "127.0.0.1" }, () => {
      s.destroy();
      resolve(true);
    });
    s.on("error", () => resolve(false));
  });

describe("vigia", () => {
  test("parar mata a árvore (filho e neto) e subir traz o servidor de volta", async () => {
    const root = pasta();
    const info = path.join(root, "info.json");
    const fake = path.join(root, "filho.mjs");
    fs.writeFileSync(fake, FILHO_FALSO);
    const arq = caminhos(root);
    const vigia = iniciarVigia({ root, comando: { programa: process.execPath, args: [fake, info] }, stdio: "ignore", prontoParaSubir: () => true, intervaloMs: 50, sigkillAposMs: 1500 });
    try {
      const antes = await esperar(() => lerJson(info));
      await esperar(() => abre(antes.port));
      assert.equal(lerJson(arq.servidor).vigia, process.pid);
      await esperar(() => lerJson(arq.servidor)?.estado === "rodando");

      fs.mkdirSync(arq.dir, { recursive: true });
      fs.writeFileSync(arq.controle, JSON.stringify({ pedido: "parar", id: "p1", de: process.pid }));
      await esperar(() => lerJson(arq.servidor)?.id === "p1" && lerJson(arq.servidor)?.estado === "parado");
      await esperar(() => !vivo(antes.pid) && !vivo(antes.neto));
      assert.equal(await abre(antes.port), false, "a porta fecha");

      fs.rmSync(info);
      fs.writeFileSync(arq.controle, JSON.stringify({ pedido: "subir", id: "s1", de: process.pid }));
      const depois = await esperar(() => lerJson(info));
      await esperar(() => abre(depois.port));
      assert.notEqual(depois.pid, antes.pid);
      await esperar(() => lerJson(arq.servidor)?.id === "s1" && lerJson(arq.servidor)?.estado === "rodando");
      assert.equal(lerJson(arq.servidor).pid, depois.pid);

      await vigia.encerrar();
      await esperar(() => !vivo(depois.pid) && !vivo(depois.neto));
    } finally {
      await vigia.encerrar();
    }
  });

  test("se o servidor cair sozinho, o vigia sai com o mesmo código (sem laço de reinício)", async () => {
    const root = pasta();
    const vigia = iniciarVigia({ root, comando: { programa: process.execPath, args: ["-e", SAI_SOZINHO] }, stdio: "ignore", prontoParaSubir: () => true, intervaloMs: 50 });
    const codigo = await Promise.race([vigia.encerrado, dormir(10000).then(() => "demorou")]);
    assert.equal(codigo, 7);
  });

  test("enquanto o Next não existe (npm ci no meio), espera antes de subir", async () => {
    const root = pasta();
    let pronto = false;
    const info = path.join(root, "info.json");
    const fake = path.join(root, "filho.mjs");
    fs.writeFileSync(fake, FILHO_FALSO);
    const vigia = iniciarVigia({ root, comando: { programa: process.execPath, args: [fake, info] }, stdio: "ignore", prontoParaSubir: () => pronto, intervaloMs: 50 });
    try {
      await dormir(400);
      assert.equal(fs.existsSync(info), false);
      pronto = true;
      await esperar(() => lerJson(info));
    } finally {
      await vigia.encerrar();
    }
  });

  test("um pedido antigo, de outra execução, não vale", async () => {
    const root = pasta();
    const arq = caminhos(root);
    fs.mkdirSync(arq.dir, { recursive: true });
    fs.writeFileSync(arq.controle, JSON.stringify({ pedido: "parar", id: "velho", de: 1 }));
    const info = path.join(root, "info.json");
    const fake = path.join(root, "filho.mjs");
    fs.writeFileSync(fake, FILHO_FALSO);
    const vigia = iniciarVigia({ root, comando: { programa: process.execPath, args: [fake, info] }, stdio: "ignore", prontoParaSubir: () => true, intervaloMs: 50 });
    try {
      const i = await esperar(() => lerJson(info));
      await dormir(300);
      assert.equal(vivo(i.pid), true);
    } finally {
      await vigia.encerrar();
    }
  });
});
