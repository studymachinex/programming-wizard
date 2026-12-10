/**
 * O vigia do `npm run dev` (docs/specs/atualizacao/README.md, seção 3). Sobe o servidor Next e obedece a pedidos de
 * parar e subir feitos pela atualização, que precisa dele parado para reinstalar as dependências e gerar o Prisma
 * Client. Só `node:*`.
 *
 *   node scripts/servidor.mjs dev [argumentos do next dev]
 *
 * Conversa por arquivos em .runner/atualizacao: `controle.json` ({ pedido: "parar" | "subir", id, de }) é lido a cada
 * 500 ms e `servidor.json` ({ estado, pid, id, vigia }) responde.
 *
 * Pela linha de comando, o vigia também sobe o Postgres e o Redis do docker-compose.yml antes do Next e os para quando
 * o servidor é encerrado (Ctrl+C). Ver scripts/atualizacao/containers.mjs; PW_CONTAINERS=off desliga.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { WIN, caminhos, dormir, escreverJson, lerJson, matarArvore, vivo } from "./atualizacao/util.mjs";

const SIGKILL_APOS_MS = 5000;
/** Se quem pediu a parada morrer sem pedir para subir, o vigia sobe sozinho depois deste tempo. */
const ORFAO_APOS_MS = 30_000;
const BATIMENTO_MS = 5000;

/** O comando padrão do filho. Só os testes passam outro (parâmetro `comando`, nunca variável de ambiente). */
export function comandoDev(root, extras = []) {
  return { programa: process.execPath, args: [path.join(root, "node_modules", "next", "dist", "bin", "next"), "dev", "--turbopack", ...extras] };
}

/**
 * Sobe o filho e passa a vigiar os pedidos. Devolve `{ encerrado: Promise<number>, encerrar() }`.
 * @param {{ root: string, comando: { programa: string, args: string[] }, env?: object, stdio?: any, intervaloMs?: number,
 *           prontoParaSubir?: () => boolean, sigkillAposMs?: number, orfaoAposMs?: number }} opcoes
 */
export function iniciarVigia({ root, comando, env = process.env, stdio = ["ignore", "inherit", "inherit"], intervaloMs = 500, prontoParaSubir, sigkillAposMs = SIGKILL_APOS_MS, orfaoAposMs = ORFAO_APOS_MS }) {
  const arq = caminhos(root);
  const pronto = prontoParaSubir ?? (() => fs.existsSync(path.join(root, "node_modules", "next", "dist", "bin", "next")));
  let filho = null;
  let estado = "parado";
  let idAtual = null;
  let ultimoPedido = null;
  let paradaPedida = false;
  let paradoPor = null;
  let paradoEm = 0;
  let encerrando = false;
  let ultimoBatimento = 0;
  let resolverEncerrado;
  const encerrado = new Promise((resolve) => (resolverEncerrado = resolve));

  const responder = () => {
    try {
      escreverJson(arq.servidor, { estado, pid: filho?.pid ?? null, id: idAtual, vigia: process.pid });
      ultimoBatimento = Date.now();
    } catch {
      /* disco cheio ou sem permissão: o vigia segue sem responder */
    }
  };

  const subir = () => {
    if (filho) return;
    estado = "subindo";
    responder();
    const c = spawn(comando.programa, comando.args, { cwd: root, stdio, env: { ...env, PW_VIGIA: "1" }, detached: !WIN, windowsHide: true });
    filho = c;
    c.on("error", () => {});
    c.on("exit", (code, sinal) => {
      if (filho !== c) return;
      filho = null;
      if (paradaPedida) {
        paradaPedida = false;
        estado = "parado";
        responder();
        return;
      }
      // Caiu sozinho: o vigia acaba com o mesmo código. Nada de laço de reinício.
      estado = "parado";
      responder();
      finalizar(typeof code === "number" ? code : sinal ? 1 : 0);
    });
    setTimeout(() => {
      if (filho === c && estado === "subindo") {
        estado = "rodando";
        responder();
      }
    }, 1500).unref();
  };

  /** Mata a árvore inteira e espera o filho sair. */
  const parar = async () => {
    const c = filho;
    if (!c) return;
    paradaPedida = true;
    estado = "parando";
    responder();
    const saiu = new Promise((resolve) => c.once("exit", resolve));
    if (WIN) {
      matarArvore(c.pid);
    } else {
      matarArvore(c.pid, "SIGTERM");
      const limite = Date.now() + sigkillAposMs;
      while (filho === c && Date.now() < limite) await dormir(100);
      if (filho === c) matarArvore(c.pid, "SIGKILL");
    }
    await Promise.race([saiu, dormir(10_000)]);
  };

  let finalizado = false;
  const finalizar = (codigo) => {
    if (finalizado) return;
    finalizado = true;
    clearInterval(timer);
    resolverEncerrado(codigo);
  };

  const encerrar = async (codigo = 0) => {
    if (encerrando) return;
    encerrando = true;
    await parar();
    estado = "parado";
    responder();
    finalizar(codigo);
  };

  const vigiar = async () => {
    const pedido = lerJson(arq.controle);
    if (pedido && typeof pedido.id === "string" && pedido.id !== ultimoPedido && (pedido.pedido === "parar" || pedido.pedido === "subir")) {
      ultimoPedido = pedido.id;
      idAtual = pedido.id;
      if (pedido.pedido === "parar") {
        paradoPor = Number.isInteger(pedido.de) ? pedido.de : null;
        paradoEm = Date.now();
        await parar();
        responder();
      } else {
        paradoPor = null;
        if (!filho) await esperarESubir();
        responder();
      }
    } else if (!filho && estado === "parado" && paradoPor !== null && !vivo(paradoPor) && Date.now() - paradoEm > orfaoAposMs) {
      paradoPor = null;
      await esperarESubir();
    } else if (Date.now() - ultimoBatimento > BATIMENTO_MS) {
      responder(); // o batimento mostra que o vigia está vivo
    }
  };

  const esperarESubir = async () => {
    // Enquanto o npm ci reinstala, o Next some de node_modules: espera ele voltar.
    while (!pronto() && !encerrando) await dormir(intervaloMs);
    if (!encerrando) subir();
  };

  // Um pedido antigo, de outra execução, não vale.
  try {
    fs.rmSync(arq.controle, { force: true });
  } catch {
    /* ignora */
  }
  let ocupado = false;
  const timer = setInterval(() => {
    if (ocupado || encerrando) return;
    ocupado = true;
    vigiar()
      .catch(() => {})
      .finally(() => {
        ocupado = false;
      });
  }, intervaloMs);
  esperarESubir().catch(() => {});

  return { encerrado, encerrar, arquivos: arq, pidFilho: () => filho?.pid ?? null };
}

// ------------------------------------------------------------------ linha de comando
const principal = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (principal) {
  const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const [modo, ...extras] = process.argv.slice(2);
  if (modo !== "dev") {
    console.error('Uso: node scripts/servidor.mjs dev [argumentos do next dev]. (O "start" roda direto: next start.)');
    process.exit(1);
  }
  // Ctrl+C durante a subida do banco: só marca, e o vigia nem chega a subir o Next.
  let vigia = null;
  let saindo = false;
  const sair = () => {
    saindo = true;
    if (vigia) void vigia.encerrar(130);
  };
  process.on("SIGINT", sair);
  process.on("SIGTERM", sair);
  process.on("SIGHUP", sair);

  // Postgres e Redis acompanham o servidor: sobem antes e param depois (scripts/atualizacao/containers.mjs).
  const { deveCuidar, subirContainers, pararContainers } = await import("./atualizacao/containers.mjs");
  const subiu = deveCuidar(raiz).cuidar ? await subirContainers(raiz) : false;

  let codigo = 130;
  if (!saindo) {
    vigia = iniciarVigia({ root: raiz, comando: comandoDev(raiz, extras) });
    codigo = await vigia.encerrado;
  }
  if (subiu) pararContainers(raiz);
  process.exit(codigo);
}
