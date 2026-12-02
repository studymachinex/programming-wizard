/**
 * Testes da rota /api/ambiente: as recusas de segurança e o caminho feliz (simulado: nada é instalado).
 * Uso: npx tsx scripts/test-ambiente-route.ts
 */
process.env.PW_AMBIENTE_SIM = "pronto"; // o script que a rota chama só simula; só ele lê esta variável

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { GET, POST } from "../app/api/ambiente/route";
import { instalacaoEmAndamento } from "../lib/ambiente";

let falhas = 0;
let total = 0;
async function teste(nome: string, fn: () => Promise<void>) {
  total++;
  try {
    await fn();
    console.log(`ok   ${nome}`);
  } catch (e) {
    falhas++;
    console.log(`FALHA ${nome}\n     ${(e as Error).message}`);
  }
}

const SIM_DIR = path.join(process.cwd(), ".runner", "ambiente-sim");
const HOST = "localhost:3000";
function req(metodo: "GET" | "POST", corpo?: unknown, headers: Record<string, string> = {}, bruto?: string) {
  const base: Record<string, string> = { host: HOST, origin: `http://${HOST}`, "content-type": "application/json" };
  const h = { ...base, ...headers };
  for (const k of Object.keys(h)) if (h[k] === "") delete h[k];
  return new Request(`http://${HOST}/api/ambiente`, { method: metodo, headers: h, body: metodo === "POST" ? (bruto ?? JSON.stringify(corpo)) : undefined });
}
const instalar = { acao: "instalar", passos: ["python"] };
const estadoSimExiste = () => fs.existsSync(path.join(SIM_DIR, "estado.json"));
fs.rmSync(SIM_DIR, { recursive: true, force: true });

async function recusa(nome: string, r: Request, status: number) {
  await teste(`recusa: ${nome}`, async () => {
    const res = await POST(r);
    assert.equal(res.status, status);
    const corpo = (await res.json()) as { erro?: string };
    assert.ok(corpo.erro);
  });
}

(async () => {
  await recusa("Origin de outro site", req("POST", instalar, { origin: "https://evil.example" }), 403);
  await recusa("Origin de outra porta local", req("POST", instalar, { origin: "http://localhost:4000" }), 403);
  await recusa("sem Origin", req("POST", instalar, { origin: "" }), 403);
  await recusa("Origin null", req("POST", instalar, { origin: "null" }), 403);
  await recusa("Origin com esquema estranho", req("POST", instalar, { origin: `file://${HOST}` }), 403);
  await recusa("Host externo (mesmo com Origin igual)", req("POST", instalar, { host: "meusite.example", origin: "http://meusite.example" }), 403);
  await recusa("Host com prefixo de localhost", req("POST", instalar, { host: "localhost.evil.example", origin: "http://localhost.evil.example" }), 403);
  await recusa("Host ausente", req("POST", instalar, { host: "" }), 403);
  await recusa("Sec-Fetch-Site cross-site", req("POST", instalar, { "sec-fetch-site": "cross-site" }), 403);
  await recusa("Content-Type text/plain", req("POST", instalar, { "content-type": "text/plain" }), 415);
  await recusa("Content-Type de formulário", req("POST", instalar, { "content-type": "application/x-www-form-urlencoded" }), 415);
  await recusa("sem Content-Type", req("POST", instalar, { "content-type": "" }), 415);
  await recusa("passo fora da lista", req("POST", { acao: "instalar", passos: ["rm -rf"] }), 400);
  await recusa("passo com caminho", req("POST", { acao: "instalar", passos: ["../../x"] }), 400);
  await recusa("passo em maiúsculas", req("POST", { acao: "instalar", passos: ["Python"] }), 400);
  await recusa("passos vazios", req("POST", { acao: "instalar", passos: [] }), 400);
  await recusa("passos que não são lista", req("POST", { acao: "instalar", passos: "python" }), 400);
  await recusa("ação fora da lista", req("POST", { acao: "apagar", passos: ["python"] }), 400);
  await recusa("remover outro passo", req("POST", { acao: "remover", passos: ["python"] }), 400);
  await recusa("remover vários", req("POST", { acao: "remover", passos: ["treino", "python"] }), 400);
  await recusa("campo extra (modelo, url, comando)", req("POST", { ...instalar, modelo: "x", url: "http://x", comando: "calc" }), 400);
  await recusa("JSON inválido", req("POST", null, {}, "{acao:"), 400);
  await recusa("corpo gigante", req("POST", null, {}, JSON.stringify({ acao: "instalar", passos: ["python"], lixo: "x".repeat(5000) })), 400);
  await recusa("corpo vazio", req("POST", null, {}, ""), 400);

  await teste("recusas não iniciam nem gravam nada", async () => {
    assert.equal(estadoSimExiste(), false);
  });

  for (const [nome, headers] of [
    ["Host externo", { host: "meusite.example", origin: "" }],
    ["Origin de outro site", { origin: "https://evil.example" }],
    ["Sec-Fetch-Site cross-site", { "sec-fetch-site": "cross-site" }],
  ] as const) {
    await teste(`GET recusado: ${nome}`, async () => {
      const res = await GET(req("GET", undefined, headers as Record<string, string>));
      assert.equal(res.status, 403);
    });
  }

  for (const [nome, env] of [
    ["CODE_RUNNER=off", { CODE_RUNNER: "off" }],
    ["hospedado (VERCEL)", { VERCEL: "1" }],
  ] as const) {
    await teste(`desligado com ${nome}: GET e POST dão 403 e o painel some`, async () => {
      Object.assign(process.env, env);
      try {
        const g = await GET(req("GET"));
        const p = await POST(req("POST", instalar));
        assert.equal(g.status, 403);
        assert.equal(p.status, 403);
        assert.equal(((await g.json()) as { desligado?: boolean }).desligado, true);
        assert.equal(estadoSimExiste(), false);
      } finally {
        for (const k of Object.keys(env)) delete process.env[k];
      }
    });
  }

  await teste("GET local devolve o estado dos 5 passos", async () => {
    const res = await GET(req("GET", undefined, { origin: "" }));
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store");
    const d = (await res.json()) as { passos: { id: string }[]; simulado: string };
    assert.deepEqual(d.passos.map((p) => p.id), ["python", "ollama", "modelos", "quantizacao", "treino"]);
    assert.equal(d.simulado, "pronto");
  });

  for (const host of ["localhost:3000", "127.0.0.1:3000", "[::1]:3000", "localhost"]) {
    await teste(`GET aceita o host local ${host}`, async () => {
      assert.equal((await GET(req("GET", undefined, { host, origin: "" }))).status, 200);
    });
  }

  if (instalacaoEmAndamento()) {
    console.log("(há uma instalação real em andamento: pulo o caminho feliz do POST)");
  } else {
    await teste("POST válido (simulado, tudo pronto): aceito com 202 e não deixa progresso", async () => {
      const res = await POST(req("POST", { acao: "instalar", passos: ["python", "ollama", "modelos"] }));
      assert.equal(res.status, 202);
      await new Promise((r) => setTimeout(r, 1500));
      assert.equal(estadoSimExiste(), false); // tudo pronto: no-op
    });
    await teste("POST cancelar sem instalação: ok", async () => {
      const res = await POST(req("POST", { acao: "cancelar" }));
      assert.equal(res.status, 200);
    });
    await teste("POST remover treino (simulado)", async () => {
      const res = await POST(req("POST", { acao: "remover", passos: ["treino"] }));
      assert.equal(res.status, 200);
    });
  }

  fs.rmSync(SIM_DIR, { recursive: true, force: true });
  console.log(`\n${total - falhas}/${total} testes passaram`);
  process.exit(falhas ? 1 : 0);
})();
