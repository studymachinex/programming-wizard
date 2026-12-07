/**
 * Testes da rota /api/atualizacao: só as recusas (nada é executado, nada toca no banco nem no servidor).
 * Uso: npx tsx scripts/test-atualizacao-route.ts
 */
import assert from "node:assert/strict";
import { GET, POST } from "../app/api/atualizacao/route";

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

const HOST = "localhost:3000";
function req(metodo: "GET" | "POST", corpo?: unknown, headers: Record<string, string> = {}, bruto?: string) {
  const base: Record<string, string> = { host: HOST, origin: `http://${HOST}`, "content-type": "application/json" };
  const h = { ...base, ...headers };
  for (const k of Object.keys(h)) if (h[k] === "") delete h[k];
  return new Request(`http://${HOST}/api/atualizacao`, { method: metodo, headers: h, body: metodo === "POST" ? (bruto ?? JSON.stringify(corpo)) : undefined });
}
const valido = { acao: "aplicar", puxar: false };

async function recusaPost(nome: string, r: Request, status: number) {
  await teste(`POST recusa: ${nome}`, async () => {
    const res = await POST(r);
    assert.equal(res.status, status);
    assert.ok(((await res.json()) as { erro?: string }).erro);
  });
}

(async () => {
  await recusaPost("Origin de outro site", req("POST", valido, { origin: "https://evil.example" }), 403);
  await recusaPost("Origin de outra porta local", req("POST", valido, { origin: "http://localhost:4000" }), 403);
  await recusaPost("sem Origin", req("POST", valido, { origin: "" }), 403);
  await recusaPost("Sec-Fetch-Site de outro site", req("POST", valido, { "sec-fetch-site": "cross-site" }), 403);
  await recusaPost("host que não é local (DNS rebinding)", req("POST", valido, { host: "evil.example:3000", origin: "http://evil.example:3000" }), 403);
  await recusaPost("Content-Type que não é JSON", req("POST", valido, { "content-type": "text/plain" }), 415);
  await recusaPost("JSON quebrado", req("POST", undefined, {}, "{nao-e-json"), 400);
  await recusaPost("ação desconhecida", req("POST", { acao: "apagar", puxar: false }), 400);
  await recusaPost("campo extra (schema estrito)", req("POST", { acao: "aplicar", puxar: false, comando: "rm -rf /" }), 400);
  await recusaPost("puxar com tipo errado", req("POST", { acao: "aplicar", puxar: "sim" }), 400);
  await recusaPost("corpo vazio", req("POST", undefined, {}, ""), 400);
  await recusaPost("corpo grande demais", req("POST", undefined, {}, JSON.stringify({ acao: "aplicar", puxar: false, lixo: "x".repeat(2000) })), 400);

  await teste("GET recusa host que não é local", async () => {
    const res = await GET(req("GET", undefined, { host: "evil.example:3000", origin: "" }));
    assert.equal(res.status, 403);
  });

  for (const [nome, valor] of [["PW_ATUALIZACAO", "off"], ["CODE_RUNNER", "off"], ["VERCEL", "1"]] as const) {
    await teste(`desligado por ${nome}: GET e POST respondem 403`, async () => {
      const antes = process.env[nome];
      process.env[nome] = valor;
      try {
        const get = await GET(req("GET"));
        const post = await POST(req("POST", valido));
        assert.equal(get.status, 403);
        assert.equal(post.status, 403);
        assert.equal(((await get.json()) as { desligado?: boolean }).desligado, true);
      } finally {
        if (antes === undefined) delete process.env[nome];
        else process.env[nome] = antes;
      }
    });
  }

  console.log(`\n${total - falhas}/${total} testes passaram.`);
  process.exit(falhas ? 1 : 0);
})();
