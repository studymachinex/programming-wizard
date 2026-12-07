/**
 * Os passos de verdade da atualização (docs/specs/atualizacao/README.md, seção 2). Programas e argumentos são
 * fixos; nada que vem do navegador chega aqui além do `puxar` booleano, decidido antes.
 */
import { createGzip } from "node:zlib";
import fs from "node:fs";
import path from "node:path";
import { Falha } from "./executor.mjs";
import { conectarBanco, conexaoBanco, consultarBanco, verificarCliente } from "./detectar.mjs";
import { avancarGit, git } from "./git.mjs";
import { marcar } from "./marcar.mjs";
import { WIN, acharNpmCli, dormir } from "./util.mjs";

const BACKUPS_GUARDADOS = 5;
const NODE = process.execPath;

function pad(n) {
  return String(n).padStart(2, "0");
}

/** pw-AAAAMMDD-HHMMSS.sql.gz */
export function nomeDoBackup(data = new Date()) {
  return `pw-${data.getFullYear()}${pad(data.getMonth() + 1)}${pad(data.getDate())}-${pad(data.getHours())}${pad(data.getMinutes())}${pad(data.getSeconds())}.sql.gz`;
}

/** Mantém só os `n` backups mais recentes (o nome já ordena por data). */
export function podarBackups(dir, n = BACKUPS_GUARDADOS) {
  let nomes = [];
  try {
    nomes = fs.readdirSync(dir).filter((f) => /^pw-\d{8}-\d{6}\.sql\.gz$/.test(f));
  } catch {
    return [];
  }
  const apagar = nomes.sort().reverse().slice(n);
  for (const f of apagar) {
    try {
      fs.rmSync(path.join(dir, f), { force: true });
    } catch {
      /* ignora */
    }
  }
  return apagar;
}

export function criarPassos(root) {
  const compartilhado = { backup: null };
  const cli = (...partes) => path.join(root, "node_modules", ...partes);
  const prisma = cli("prisma", "build", "index.js");
  const tsx = cli("tsx", "dist", "cli.mjs");
  const rel = (f) => path.relative(root, f).split(path.sep).join("/");

  const exigir = (arquivo, nome) => {
    if (!fs.existsSync(arquivo)) throw new Falha(`${nome} não está instalado em node_modules. Rode \`npm ci\` e tente de novo.`);
  };

  /** Um script do próprio projeto, com o mesmo node que está rodando isto. */
  const script = (api, arquivo, args = [], opcoes = {}) => api.rodar(NODE, [path.join(root, arquivo), ...args], opcoes);

  const verificarSaida = (r, titulo, minutos) => {
    if (r.timedOut) throw new Falha(`${titulo}: passou de ${minutos} minutos e foi interrompido. Tente de novo.`);
    if (r.erroInicio) throw new Falha(`${titulo}: não consegui iniciar o programa (${r.erroInicio}).`);
  };

  async function dumpPara(api, programa, args, env, destino) {
    const gz = createGzip();
    const saida = fs.createWriteStream(destino);
    gz.pipe(saida);
    const fim = new Promise((resolve) => saida.on("close", resolve));
    const r = await api.rodar(programa, args, { env, stdoutPara: gz, timeoutMs: 10 * 60_000 });
    await fim;
    return r;
  }

  return {
    compartilhado,

    async puxar() {
      const antes = await git(root, ["rev-parse", "HEAD"]);
      const r = await avancarGit(root);
      if (!r.ok) throw new Falha(`Não consegui baixar a versão nova: ${r.mensagem}`);
      const depois = await git(root, ["rev-parse", "HEAD"]);
      const mudou = antes.stdout.trim() !== depois.stdout.trim();
      return { estado: mudou ? "ok" : "pulado", detalhe: mudou ? `${r.atras} commit(s) baixados.` : "Já estava na versão mais nova.", mudou };
    },

    async banco(api) {
      const { local } = conexaoBanco(root);
      if (!local) throw new Falha("O banco não está respondendo e o DATABASE_URL aponta para outro computador. Ligue esse banco e tente de novo.");
      if (!fs.existsSync(path.join(root, "docker-compose.yml"))) throw new Falha("O banco não está respondendo e não achei o docker-compose.yml para subi-lo. Ligue o seu Postgres e tente de novo.");
      const info = await api.rodar("docker", ["info"], { timeoutMs: 30_000, silencioso: true });
      if (info.erroInicio === "ENOENT") throw new Falha("Não achei o Docker neste computador. Instale e abra o Docker Desktop (ou Rancher Desktop) e tente de novo.");
      if (info.code !== 0) throw new Falha("Abra o Docker Desktop (ou Rancher Desktop) e tente de novo.");
      const r = await api.rodar("docker", ["compose", "up", "-d", "--wait", "postgres", "redis"], { timeoutMs: 5 * 60_000 });
      verificarSaida(r, "Subir o banco", 5);
      if (r.code !== 0) throw new Falha("O Docker Compose não conseguiu subir o banco. Veja o log abaixo.");
      for (let i = 0; i < 20; i++) {
        if ((await consultarBanco(root, { timeoutMs: 2000 })).ok) return { detalhe: "Banco no ar." };
        await dormir(1000);
      }
      throw new Falha("O banco subiu, mas ainda não responde. Espere um pouco e tente de novo.");
    },

    async dependencias(api) {
      const npmCli = acharNpmCli();
      const argumentos = ["ci", "--no-audit", "--no-fund"];
      const r = npmCli ? await api.rodar(NODE, [npmCli, ...argumentos], { timeoutMs: 15 * 60_000 }) : await api.rodar("npm", argumentos, { timeoutMs: 15 * 60_000, shell: WIN });
      verificarSaida(r, "npm ci", 15);
      if (r.code !== 0) throw new Falha("O `npm ci` falhou. Veja o log abaixo (se for rede, tente de novo).");
    },

    async backup(api) {
      const c = await conectarBanco(root, 5000);
      if (!c.client) throw new Falha(`Não consegui conectar ao banco para fazer o backup: ${c.erro}`);
      let tabelas = 0;
      try {
        tabelas = Number((await c.client.query("SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = current_schema()")).rows[0].n);
      } finally {
        await c.client.end().catch(() => {});
      }
      if (tabelas === 0) return { estado: "pulado", detalhe: "O banco ainda não tem tabelas: nada para guardar." };

      const dir = path.join(root, "backups");
      fs.mkdirSync(dir, { recursive: true });
      const destino = path.join(dir, nomeDoBackup());
      const tmp = `${destino}.tmp`;
      const url = new URL(conexaoBanco(root).conexao);
      const usuario = decodeURIComponent(url.username) || "wizard";
      const banco = decodeURIComponent(url.pathname.slice(1)) || "programming_wizard";

      let r = null;
      let metodo = null;
      if (fs.existsSync(path.join(root, "docker-compose.yml"))) {
        const ps = await api.rodar("docker", ["compose", "ps", "-q", "postgres"], { timeoutMs: 30_000, silencioso: true });
        if (ps.code === 0 && ps.linhas.join("").trim()) {
          metodo = "o container do Postgres (docker compose)";
          r = await dumpPara(api, "docker", ["compose", "exec", "-T", "postgres", "pg_dump", "-U", usuario, "-d", banco], {}, tmp);
        }
      }
      if (!metodo) {
        const versao = await api.rodar("pg_dump", ["--version"], { timeoutMs: 15_000, silencioso: true });
        if (versao.code === 0) {
          metodo = "o pg_dump do seu computador";
          r = await dumpPara(api, "pg_dump", ["-h", url.hostname, "-p", url.port || "5432", "-U", usuario, "-d", banco], { PGPASSWORD: decodeURIComponent(url.password) }, tmp);
        }
      }
      if (!metodo) {
        throw new Falha("Não consegui fazer o backup do banco: não achei o Postgres do Docker Compose rodando nem o `pg_dump` no PATH. Nada foi alterado. Faça uma cópia do banco por conta própria (ou ligue o Docker) e tente de novo.");
      }
      const tamanho = (() => {
        try {
          return fs.statSync(tmp).size;
        } catch {
          return 0;
        }
      })();
      if (r.code !== 0 || r.timedOut || tamanho < 30) {
        fs.rmSync(tmp, { force: true });
        throw new Falha(`O backup falhou (${metodo}). Nada foi alterado no banco. Veja o log abaixo.`);
      }
      fs.renameSync(tmp, destino);
      compartilhado.backup = destino;
      const apagados = podarBackups(dir);
      return { detalhe: `Cópia em ${rel(destino)}${apagados.length ? ` (${apagados.length} mais antiga(s) removida(s))` : ""}.` };
    },

    async esquema(api) {
      exigir(prisma, "O Prisma");
      const r = await api.rodar(NODE, [prisma, "db", "push", "--skip-generate"], { timeoutMs: 5 * 60_000 });
      verificarSaida(r, "prisma db push", 5);
      if (r.code !== 0) {
        const onde = compartilhado.backup ? ` Uma cópia do banco está em ${rel(compartilhado.backup)}.` : "";
        throw new Falha(`O Prisma recusou a mudança do esquema (em geral porque ela apagaria dados), e nada foi alterado.${onde}\n${api.ultimasLinhas(8)}`);
      }
      const m = await marcar("esquema", root);
      if (!m.ok) throw new Falha(`O esquema foi aplicado, mas não consegui gravar a marca no banco: ${m.erro}`);
    },

    async cliente(api) {
      if (verificarCliente(root).emDia) return { estado: "pulado", detalhe: "O cliente já estava em dia." };
      exigir(prisma, "O Prisma");
      const r = await api.rodar(NODE, [prisma, "generate"], { timeoutMs: 5 * 60_000 });
      verificarSaida(r, "prisma generate", 5);
      if (r.code !== 0) {
        const trava = /EPERM|EBUSY/.test(r.linhas.join("\n"));
        throw new Falha(trava ? "O Windows está com um arquivo do Prisma em uso, provavelmente pelo servidor. Pare o servidor (Ctrl+C no terminal) e rode `npm run atualizar`." : "O `prisma generate` falhou. Veja o log abaixo.");
      }
    },

    async indices(api) {
      const r = await script(api, "scripts/apply-indexes.mjs", [], { timeoutMs: 5 * 60_000 });
      verificarSaida(r, "Índices", 5);
      if (r.code !== 0) throw new Falha("Não consegui aplicar os índices. Veja o log abaixo (o Docker precisa estar aberto).");
    },

    async sandbox(api) {
      const r = await script(api, "scripts/setup-sql-sandbox.mjs", [], { timeoutMs: 5 * 60_000 });
      verificarSaida(r, "Executor de SQL", 5);
      if (r.code !== 0) throw new Falha("Não consegui preparar o executor de SQL. Veja o log abaixo.");
    },

    async python(api) {
      const r = await script(api, "scripts/setup-python-runner.mjs", [], { timeoutMs: 15 * 60_000 });
      if (r.code !== 0 || r.timedOut) return { estado: "aviso", detalhe: "Não consegui atualizar o Python dos exercícios. A plataforma funciona; rode `npm run runner:python` depois." };
    },

    async conteudo(api) {
      exigir(tsx, "O tsx");
      const r = await api.rodar(NODE, [tsx, path.join(root, "prisma", "seed.ts")], { timeoutMs: 10 * 60_000 });
      verificarSaida(r, "Importação do conteúdo", 10);
      if (r.code !== 0) throw new Falha("A importação do conteúdo falhou. Veja o log abaixo.");
    },
  };
}
