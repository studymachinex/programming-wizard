/**
 * Cenas dos designs clássicos de system design.
 * urlShortener: isométrica, shell bash (curl e redis-cli). Chave: system-design-interview/url-shortener.
 * rateLimiterDistribuido: sequência, shell bash (redis-cli). Chave: system-design-interview/rate-limiter-distribuido.
 * chatWhatsapp: isométrica, sem terminal. Chave: system-design-interview/chat-whatsapp.
 */
import type { Badge, IsoEntity, IsoLink, Metric, SceneDef, SceneStep, SeqLane, SeqMessage, SeqNote, Status } from "../types";
import { box, flow, link, users } from "../kit/common";

/** (u, v) em colunas e linhas da TELA -> (x, y) da grade isométrica. u = x - y; v = x + y. */
const at = (u: number, v: number): [number, number] => [(v + u) / 2, (v - u) / 2];

type Tone4 = "ok" | "warn" | "bad" | "info";
const badge = (text: string, tone: Tone4 = "info"): Badge => ({ text, tone });

const m3 = (a: [string, string | number, Metric["tone"]?], b: [string, string | number, Metric["tone"]?], c: [string, string | number, Metric["tone"]?]): Metric[] => [
  { id: "a", label: a[0], value: a[1], tone: a[2] },
  { id: "b", label: b[0], value: b[1], tone: b[2] },
  { id: "c", label: c[0], value: c[1], tone: c[2] },
];

// =====================================================================================
// Cena: encurtador de URL (iso, shell bash)
// =====================================================================================

type Fase = "gen" | "leitura" | "viral";
type Q5 = {
  fase: Fase;
  redis?: boolean;
  fila?: boolean;
  status?: Record<string, Status | undefined>;
  badges?: Record<string, Badge[] | undefined>;
  meter?: Record<string, number | undefined>;
};

function encurtador(q: Q5): IsoEntity[] {
  const s = q.status ?? {};
  const b = q.badges ?? {};
  const out: IsoEntity[] = [];
  if (q.fase === "gen") {
    out.push(box("app", ...at(7, -8.5), "server", "pod A", { size: "md", tone: "arcane", status: s.app, badges: b.app }));
    out.push(box("app2", ...at(7, 8.5), "server", "pod B", { size: "md", tone: "arcane", status: s.app2, badges: b.app2 }));
    out.push(box("ger", ...at(15, 0), "cog", "alocador de ranges", { size: "md", tone: "ember", status: s.ger, badges: b.ger }));
  } else {
    if (q.fase === "leitura") out.push(box("browser", ...at(0, 0), "globe", "browser", { size: "md", tone: "mana", status: s.browser, badges: b.browser }));
    if (q.fase === "viral") {
      out.push(users("viral", ...at(0, -8), 7, "link viral: 10 mil req/s"));
      out.push(users("scan", ...at(0, 8), 2, "scanners"));
    }
    out.push(box("app", ...at(7, 0), "server", "serviço de URLs", { size: "md", tone: "arcane", status: s.app, badges: b.app }));
    if (q.redis) out.push(box("redis", ...at(15, -8.5), "zap", "Redis", { size: "md", tone: "rose", status: s.redis, badges: b.redis }));
    out.push(box("db", ...at(15, 8.5), "database", "KV (code → URL)", { size: "md", tone: "ember", status: s.db, badges: b.db }));
    if (q.fila) out.push(box("fila", ...at(22, 0), "list", "cliques (Kafka)", { size: "md", tone: "sky", status: s.fila, badges: b.fila }));
  }
  return out;
}

const CURL_URL = "curl -sI https://short.exemplo.com/k7Xq2Pd";
const DESTINO = "https://www.loja.com.br/produtos/teclado-mecanico?utm_source=newsletter";
const CURL_302 = ["HTTP/2 302", `location: ${DESTINO}`, "content-length: 0"].join("\n");
const CURL_301 = ["HTTP/2 301", `location: ${DESTINO}`, "cache-control: public, max-age=31536000", "content-length: 0"].join("\n");
const R_GET = "redis-cli GET url:k7Xq2Pd";
const R_TTL = "redis-cli TTL url:k7Xq2Pd";

const L5_GEN: IsoLink[] = [link("ger", "app", { style: "dashed", tone: "ember" }), link("ger", "app2", { style: "dashed", tone: "ember" })];
const L5_LEITURA: IsoLink[] = [link("browser", "app"), link("app", "redis"), link("app", "db")];

export const urlShortener: SceneDef = {
  title: "Encurtador de URL: IDs, cache de redirect e 301 contra 302",
  summary: "Do código em base62 ao redirect em menos de 30 ms: geração de IDs sem colisão, cache de leitura, cache negativo e o analytics fora do caminho crítico.",
  shell: "bash",
  goals: [
    { text: "Dimensionar escritas e leituras com números", step: 1 },
    { text: "Gerar códigos sem colisão (ranges e base62)", step: 3 },
    { text: "Separar o redirect do analytics", step: 8 },
    { text: "Escolher entre 301 e 302", step: 9 },
  ],
  steps: [
    // 1
    {
      kind: "contexto",
      nav: "Os números",
      title: "100 milhões de links por dia, dez leituras para cada escrita",
      body: [
        "Um encurtador recebe **100 milhões de links novos por dia**: 1.160 escritas por segundo na média e **5.000 no pico**. Com 10 leituras para cada escrita, são 11.600 redirects por segundo na média e **50.000 no pico**.",
        "O redirect tem meta de **p99 de 30 ms** e é a parte crítica. Tudo o que não for criar ou redirecionar (estatísticas, moderação) precisa ficar fora desse caminho.",
      ],
      metrics: m3(["Escritas (pico)", "5.000/s"], ["Leituras (pico)", "50.000/s"], ["Redirect (p99)", "30 ms"]),
      focus: ["browser", "app", "db"],
      stage: {
        mode: "iso",
        entities: encurtador({ fase: "leitura", badges: { db: [badge("50.000 leituras/s no pico", "warn")] } }),
        links: [link("browser", "app"), link("app", "db")],
        flows: [flow("browser", "db", 3, { via: ["app"] })],
      },
    },
    // 2
    {
      kind: "conceito",
      nav: "Base62",
      title: "O código é um ID convertido para base62",
      body: [
        "O código usa 62 símbolos (`0-9`, `A-Z`, `a-z`). Com 7 posições são 62⁷ ≈ **3,5 trilhões** de códigos: a 100 milhões por dia, quase 100 anos. Com 8 posições, 218 trilhões, ao custo de um caractere.",
        "O ID `1.000.123` vira `4CB1` em base62. Um contador puro é previsível: quem soma 1 ao código enumera os links dos outros. Por isso o ID passa por um **offset secreto** ou uma permutação antes de virar código.",
      ],
      metrics: m3(["Alfabeto", "62 símbolos"], ["7 posições", "3,5 trilhões", "ok"], ["8 posições", "218 trilhões"]),
      focus: ["app", "ger"],
      stage: {
        mode: "iso",
        entities: encurtador({ fase: "gen", status: { app: "hi" }, badges: { app: [badge("1.000.123 → 4CB1")], ger: [badge("62⁷ ≈ 3,5 trilhões", "info")] } }),
        links: L5_GEN,
      },
    },
    // 3
    {
      kind: "solucao",
      nav: "Ranges por pod",
      title: "Cada pod recebe um bloco de IDs e gera sem coordenar",
      body: [
        "Um serviço central entrega **blocos de IDs**: `[1.000.000, 1.001.000)` ao pod A e `[1.001.000, 1.002.000)` ao pod B. Cada pod gera códigos localmente, sem chamada de rede por requisição.",
        "Se um pod morre, o resto do bloco é **desperdiçado, não duplicado**: sobra ID, mas nunca há colisão. O código é `base62(id)` com o offset secreto.",
      ],
      metrics: m3(["Chamadas ao alocador", "1 a cada 1.000 links", "ok"], ["Colisões", 0, "ok"], ["Pod que morre", "desperdiça o range"]),
      focus: ["ger", "app", "app2"],
      stage: {
        mode: "iso",
        entities: encurtador({
          fase: "gen",
          status: { ger: "ok" },
          badges: { app: [badge("[1.000.000, 1.001.000)", "ok")], app2: [badge("[1.001.000, 1.002.000)", "ok")] },
        }),
        links: L5_GEN,
        flows: [flow("ger", "app", 1, { kind: "data" }), flow("ger", "app2", 1, { kind: "data" })],
      },
    },
    // 4
    {
      kind: "tradeoff",
      nav: "Hash ou contador",
      title: "Hash colide, contador é previsível, range pede coordenação",
      body: [
        "**Hash da URL** (MD5 truncado em base62) é determinístico, mas duas URLs diferentes podem gerar o mesmo código: exige teste de unicidade no banco e retry. **Aleatório** colide raramente e também precisa checar.",
        "**Contador** não colide, mas é previsível e exige coordenação; **Snowflake** distribui sem coordenar, com mais bits e um código maior. Aqui: ranges e offset secreto, e `code` como chave única na gravação (alias repetido devolve `409`).",
      ],
      changes: ["Hash: colisão e retry", "Contador puro: enumerável", "Ranges + offset secreto: a escolha da cena"],
      metrics: m3(["Hash", "colide", "warn"], ["Contador puro", "enumerável", "warn"], ["Range + offset", "sem colisão", "ok"]),
      focus: ["ger", "app", "app2"],
      stage: {
        mode: "iso",
        entities: encurtador({
          fase: "gen",
          badges: { app: [badge("hash: colisão e retry", "warn")], app2: [badge("contador puro: enumerável", "warn")], ger: [badge("ranges + offset secreto", "ok")] },
        }),
        links: L5_GEN,
      },
    },
    // 5
    {
      kind: "conceito",
      nav: "Leitura no cache",
      title: "O redirect é uma leitura por chave, e o cache responde",
      body: [
        "O redirect é uma leitura por chave: `GET /k7Xq2Pd`. O serviço consulta o **Redis** primeiro; no hit, responde `302` na hora, sem encostar no banco.",
        "Os links quentes (20% do tráfego) ficam em cache com TTL e cabem em dezenas de GB. O banco só atende o que o cache não tem.",
      ],
      metrics: m3(["Redirect (p99)", "< 30 ms", "ok"], ["Quem respondeu", "o Redis", "ok"], ["Leituras no banco", 0, "ok"]),
      focus: ["browser", "app", "redis"],
      terminal: { suggest: [CURL_URL, R_GET], outputs: { [CURL_URL]: CURL_302, [R_GET]: `"${DESTINO}"` } },
      stage: {
        mode: "iso",
        entities: encurtador({ fase: "leitura", redis: true, status: { redis: "ok" }, badges: { redis: [badge("hit", "ok")] } }),
        links: L5_LEITURA,
        flows: [flow("browser", "app", 2), flow("app", "redis", 2)],
      },
    },
    // 6
    {
      kind: "solucao",
      nav: "Miss e preenche",
      title: "No miss, lê o KV, grava no cache e responde",
      body: [
        "Sem a chave no Redis, o serviço lê o mapeamento no armazenamento (um KV ou um Postgres com `code` como PK), grava no cache com TTL e responde `302`. O próximo clique no mesmo link já vem do cache.",
        "Com 50 TB por ano, o armazenamento é dividido por hash de `code` (12 shards, por exemplo): a leitura por código é sempre de um shard só.",
      ],
      metrics: m3(["Redirect (p99)", "≈ 1 leitura a mais", "warn"], ["Quem respondeu", "o KV (1ª vez)"], ["Cache", "preenchido com TTL", "ok"]),
      focus: ["app", "redis", "db"],
      terminal: { suggest: [R_GET, R_TTL], outputs: { [R_GET]: "(nil)", [R_TTL]: "(integer) -2" } },
      stage: {
        mode: "iso",
        entities: encurtador({ fase: "leitura", redis: true, status: { redis: "warn", db: "hi" }, badges: { redis: [badge("miss", "warn")] } }),
        links: L5_LEITURA,
        flows: [flow("browser", "app", 1), flow("app", "redis", 1), flow("app", "db", 2)],
      },
    },
    // 7
    {
      kind: "problema",
      nav: "Viral e scanners",
      title: "Link viral e scanners de códigos inexistentes",
      body: [
        "Um link viral recebe **10 mil req/s** no mesmo código: sem cache, o shard dono dele derrete. Ao mesmo tempo, scanners testam códigos aleatórios que não existem, e cada um vira uma consulta ao banco.",
        "O cache absorve o link quente. Para os inexistentes, o **cache negativo** (guardar “não existe” por um TTL curto, como 30 s) evita a consulta. O TTL é curto porque um link criado depois não pode ficar inacessível. Link expirado responde `410 Gone`.",
      ],
      metrics: m3(["Link viral", "10 mil req/s"], ["Leituras no banco", "quase 0", "ok"], ["404 repetido", "cache negativo", "ok"]),
      focus: ["viral", "scan", "redis"],
      stage: {
        mode: "iso",
        entities: encurtador({
          fase: "viral",
          redis: true,
          status: { redis: "ok", db: "ok" },
          badges: { redis: [badge("link quente: hit", "ok"), badge("404 em cache (30 s)", "info")] },
        }),
        links: [link("viral", "app"), link("scan", "app"), link("app", "redis"), link("app", "db")],
        flows: [flow("viral", "app", 4), flow("scan", "app", 1, { kind: "bad" }), flow("app", "redis", 4), flow("app", "db", 1)],
      },
    },
    // 8
    {
      kind: "conceito",
      nav: "302 e analytics",
      title: "302: o navegador volta, e o clique vai para a fila",
      body: [
        "O redirect padrão é `302 Found`: o navegador **volta ao serviço a cada clique**, o que permite contar cliques e trocar o destino. O clique é publicado em uma fila de forma assíncrona e um agregador atualiza as estatísticas a cada minuto.",
        "O redirect **nunca espera** o analytics: uma escrita por clique no caminho crítico derrubaria o p99.",
      ],
      callout: { kind: "chave", text: "Redirect e analytics são caminhos separados: o primeiro é síncrono e curto, o segundo é assíncrono." },
      metrics: m3(["Redirect (p99)", "< 30 ms", "ok"], ["Clique contado", "assíncrono"], ["Agregação", "a cada minuto"]),
      focus: ["app", "fila", "redis"],
      terminal: { suggest: [CURL_URL], outputs: { [CURL_URL]: CURL_302 } },
      stage: {
        mode: "iso",
        entities: encurtador({ fase: "leitura", redis: true, fila: true, status: { fila: "new", redis: "ok" }, badges: { fila: [badge("agrega por minuto", "info")] } }),
        links: [...L5_LEITURA, link("app", "fila", { style: "dashed", tone: "sky" })],
        flows: [flow("browser", "app", 2), flow("app", "redis", 2), flow("app", "fila", 1, { kind: "data" })],
      },
    },
    // 9
    {
      kind: "tradeoff",
      nav: "301 contra 302",
      title: "301 reduz carga, mas o servidor perde os cliques",
      body: [
        "`301 Moved Permanently` reduz a carga porque navegadores e CDNs **guardam** o redirecionamento: o segundo clique nem chega ao serviço. O custo: os cliques seguintes somem do analytics e o destino deixa de poder mudar, porque o cache do navegador manda.",
        "Regra prática: `302` por padrão, e **obrigatório** para links pagos; `301` só para links permanentes sem analytics.",
      ],
      callout: { kind: "atencao", text: "301 com analytics: o navegador pode nunca mais consultar o servidor, e os cliques somem." },
      changes: ["Browser guarda o 301", "Serviço não vê os cliques seguintes"],
      metrics: m3(["Cliques vistos", "só o 1º", "bad"], ["Carga no serviço", "menor", "ok"], ["Trocar o destino", "difícil", "warn"]),
      focus: ["browser", "app"],
      terminal: { suggest: [CURL_URL], outputs: { [CURL_URL]: CURL_301 } },
      stage: {
        mode: "iso",
        entities: encurtador({
          fase: "leitura",
          redis: true,
          fila: true,
          status: { browser: "ok", app: "muted", fila: "muted" },
          badges: { browser: [badge("301 em cache", "warn")], app: [badge("não vê o clique", "bad")] },
        }),
        links: [...L5_LEITURA, link("app", "fila", { style: "dashed", tone: "sky" })],
      },
    },
    // 10
    {
      kind: "resumo",
      nav: "Resumo",
      title: "Um KV com gerador de IDs e um redirect enxuto",
      body: [
        "**Escrita:** ID de um range, `base62` com offset secreto, `code` como chave única e `409` se o alias já existe. **Leitura:** Redis, depois o KV, e `302`; cache negativo para o que não existe e `410` para o que expirou.",
        "Fora do caminho crítico: analytics e moderação, ambos assíncronos. Na criação, o serviço não busca a URL de destino: um link para `169.254.169.254` viraria SSRF.",
      ],
      changes: ["Diagrama completo, sem animação", "Cache, KV e fila de cliques"],
      metrics: m3(["Redirect (p99)", "< 30 ms", "ok"], ["Escrita", "range + base62"], ["Analytics", "fora do caminho", "ok"]),
      stage: {
        mode: "iso",
        entities: encurtador({ fase: "leitura", redis: true, fila: true, status: { browser: "ok", app: "ok", redis: "ok", db: "ok", fila: "ok" } }),
        links: [...L5_LEITURA, link("app", "fila", { style: "dashed", tone: "sky" })],
      },
    },
  ],
};

// =====================================================================================
// Cena: rate limiter distribuído (sequência, shell bash)
// =====================================================================================

const LANES6: SeqLane[] = [
  { id: "gwa", label: "Gateway A", icon: "server", tone: "arcane" },
  { id: "redis", label: "Redis (shard)", icon: "zap", tone: "rose" },
  { id: "gwb", label: "Gateway B", icon: "server", tone: "mana" },
];

function seq6(messages: SeqMessage[], extra: Partial<Extract<SceneStep["stage"], { mode: "sequence" }>> = {}): SceneStep["stage"] {
  return { mode: "sequence", lanes: LANES6, messages, ...extra };
}

const m6 = (a: [string, string | number, Metric["tone"]?], b: [string, string | number, Metric["tone"]?], c: [string, string | number, Metric["tone"]?]): Metric[] => m3(a, b, c);

const HGETALL = "redis-cli HGETALL rl:acme:/pedidos";
const HGETALL_OUT = ["1) \"tokens\"", "2) \"998\"", "3) \"ts\"", "4) \"1795798931000\""].join("\n");
const PTTL = "redis-cli PTTL rl:acme:/pedidos";
const CURL_429 = "curl -si https://api.exemplo.com/v1/pedidos";
const CURL_429_OUT = [
  "HTTP/2 429",
  "content-type: application/json",
  "retry-after: 1",
  "ratelimit-limit: 1000",
  "ratelimit-remaining: 0",
  "ratelimit-reset: 1",
  "",
  '{"erro":"limite_excedido","retry_after_s":1}',
].join("\n");

const M6_SHARED: SeqMessage[] = [
  { id: "s1", from: "gwa", to: "redis", at: 0, label: "consome 1 token de rl:acme:/pedidos" },
  { id: "s2", from: "redis", to: "gwa", at: 1, label: "999 restantes", tone: "ok" },
  { id: "s3", from: "gwb", to: "redis", at: 3, label: "consome 1 token do mesmo balde" },
  { id: "s4", from: "redis", to: "gwb", at: 4, label: "998 restantes", tone: "ok" },
];

const M6_RACE: SeqMessage[] = [
  { id: "r1", from: "gwa", to: "redis", at: 0, label: "GET tokens" },
  { id: "r2", from: "redis", to: "gwa", at: 1, label: "1 token", tone: "ok" },
  { id: "r3", from: "gwb", to: "redis", at: 2, label: "GET tokens" },
  { id: "r4", from: "redis", to: "gwb", at: 3, label: "1 token", tone: "ok" },
  { id: "r5", from: "gwa", to: "redis", at: 4, label: "SET tokens = 0" },
  { id: "r6", from: "gwb", to: "redis", at: 5, label: "SET tokens = 0" },
];

const M6_LUA: SeqMessage[] = [
  { id: "l1", from: "gwa", to: "redis", at: 0, label: "EVAL script (tenant acme)" },
  { id: "l2", from: "gwb", to: "redis", at: 1, label: "EVAL script (tenant acme)" },
  { id: "l3", from: "redis", to: "gwa", at: 3, label: "{1, 0}: libera", tone: "ok" },
  { id: "l4", from: "redis", to: "gwb", at: 5, label: "{0, 0}: nega", tone: "bad" },
];

export const rateLimiterDistribuido: SceneDef = {
  title: "Rate limiter distribuído: dois gateways, um balde atômico",
  summary: "Veja dois gateways disputando o mesmo balde de tokens no Redis, a corrida do GET mais SET, o script atômico, o lease local e o que fazer quando o Redis cai.",
  shell: "bash",
  goals: [
    { text: "Ver por que contar em cada gateway não limita o cluster", step: 1 },
    { text: "Enxergar a corrida do GET mais SET", step: 3 },
    { text: "Entender por que o script atômico a resolve", step: 4 },
    { text: "Decidir fail-open ou fail-closed por tráfego", step: 7 },
  ],
  steps: [
    // 1
    {
      kind: "contexto",
      nav: "Contar sozinho",
      title: "Cada gateway conta por conta própria",
      body: [
        "A API pública recebe 100 mil req/s, e um cliente mal configurado responde por 40% disso. O limite é de **1.000 req/s** por cliente, mas cada gateway aplica 1.000 localmente, sem saber do outro.",
        "Com 2 gateways, o cliente passa 2.000 req/s; com as **80 instâncias** da frota, passa 80 mil. Ninguém segurou nada.",
      ],
      metrics: m6(["Limite configurado", "1.000/s"], ["Com 2 gateways", "2.000/s", "bad"], ["Com 80 instâncias", "80.000/s", "bad"]),
      stage: seq6(
        [
          { id: "a1", from: "gwa", to: "gwa", at: 0, label: "conta aqui" },
          { id: "b1", from: "gwb", to: "gwb", at: 0, label: "conta aqui" },
        ],
        {
          notes: [
            { lane: "gwa", at: 2, text: "libera até 1.000/s", tone: "warn" },
            { lane: "gwb", at: 2, text: "libera até 1.000/s", tone: "warn" },
            { lane: "redis", at: 4, text: "ninguém soma os dois", tone: "bad" },
          ],
          laneState: { redis: { text: "não usado", tone: "warn" } },
        },
      ),
    },
    // 2
    {
      kind: "conceito",
      nav: "Balde único",
      title: "O estado sai dos gateways e vai para um balde só",
      body: [
        "O contador passa para o Redis, com uma chave por cliente e rota (`rl:acme:/pedidos`) guardando `tokens` e `ts`. Os dois gateways consomem do **mesmo balde**, então o limite passa a valer para o cluster.",
        "É um **token bucket**: capacidade de 1.000 e reposição de 1.000 por segundo. Cada requisição consome um token, e a decisão custa uma ida e volta ao Redis (meta de ≈ 2 ms no p99).",
      ],
      metrics: m6(["Decisão", "≈ 2 ms (p99)", "ok"], ["Balde", "compartilhado", "ok"], ["Chamadas ao Redis", "1 por requisição"]),
      stage: seq6(M6_SHARED, {
        notes: [{ lane: "redis", at: 5, text: "rl:acme:/pedidos { tokens, ts }", tone: "info" }],
      }),
    },
    // 3
    {
      kind: "problema",
      nav: "GET + SET",
      title: "GET seguido de SET: os dois leem 1 e os dois liberam",
      body: [
        "Resta 1 token. O gateway A lê `1`; antes de ele gravar, o gateway B também lê `1`. Cada um conclui que há token, libera a requisição e grava `0`.",
        "Foram **duas** requisições liberadas para **um** token: o limite estourou. Ler, decidir e gravar em passos separados no cliente é uma *race condition*, e a janela é de uma ida e volta de rede.",
      ],
      callout: { kind: "atencao", text: "Rate limiting distribuído é um problema de atomicidade, mais do que de algoritmo." },
      metrics: m6(["Tokens no balde", 1], ["Requisições liberadas", 2, "bad"], ["Limite", "estourou", "bad"]),
      stage: seq6(M6_RACE, {
        notes: [
          { lane: "gwa", at: 2, text: "viu 1 token: libera", tone: "warn" },
          { lane: "gwb", at: 4, text: "viu 1 token: libera", tone: "warn" },
          { lane: "redis", at: 6, text: "2 liberadas para 1 token", tone: "bad" },
        ],
      }),
    },
    // 4
    {
      kind: "solucao",
      nav: "Script atômico",
      title: "Um script Lua lê, decide e grava de uma vez",
      body: [
        "O gateway envia a decisão inteira ao Redis num `EVAL`. O script lê o balde, repõe tokens, decide e grava **sem que outro comando se intercale**: o Redis executa um script por vez.",
        "Agora, com um token no balde, o primeiro `EVAL` leva o token (`{1, 0}`) e o segundo encontra o balde vazio (`{0, 0}`). Cada token é gasto uma vez só.",
      ],
      callout: { kind: "chave", text: "Nada de GET seguido de SET no cliente: a decisão acontece dentro do Redis, numa operação indivisível." },
      metrics: m6(["Tokens no balde", 0], ["Requisições liberadas", 1, "ok"], ["Requisições negadas", 1, "ok"]),
      stage: seq6(M6_LUA, { notes: [{ lane: "redis", at: 2, text: "um script por vez: atômico", tone: "ok" }] }),
    },
    // 5
    {
      kind: "conceito",
      nav: "Por dentro",
      title: "O que o script faz, e quem diz que horas são",
      body: [
        "Dentro do Redis, o script lê `tokens` e `ts`, **repõe** os tokens pelo tempo decorrido (limitado à capacidade), consome um se houver, grava e renova o `PEXPIRE` em 120 s, duas janelas. Sem o TTL, chaves de clientes que sumiram ficam para sempre.",
        "O tempo vem do `TIME` do Redis, dentro do script, e não do relógio do pod: um pod com o relógio adiantado consumiria tokens que ainda não existem.",
      ],
      metrics: m6(["Tokens", 998], ["TTL da chave", "120 s"], ["Relógio", "do Redis", "ok"]),
      terminal: { suggest: [HGETALL, PTTL], outputs: { [HGETALL]: HGETALL_OUT, [PTTL]: "(integer) 119874" } },
      stage: seq6(
        [
          { id: "e1", from: "gwa", to: "redis", at: 0, label: "EVAL script", detail: "HMGET, repõe, decide, HSET, PEXPIRE" },
          { id: "e2", from: "redis", to: "redis", at: 3, label: "TIME: relógio do Redis" },
          { id: "e3", from: "redis", to: "gwa", at: 5, label: "{1, 998}", tone: "ok" },
        ],
        { notes: [{ lane: "redis", at: 6, text: "chave com TTL de 120 s", tone: "info" }] },
      ),
    },
    // 6
    {
      kind: "tradeoff",
      nav: "Lease local",
      title: "Lease local: menos viagens ao Redis, mais erro",
      body: [
        "Com 100 mil req/s, cada decisão no Redis é uma ida e volta. O gateway (ou um sidecar) pode reservar um **lease** de 1.000 tokens e gastar localmente, cortando as chamadas ao Redis em 10 vezes.",
        "O preço é o *overshoot*: 80 pods reservando ao mesmo tempo podem estourar o limite global em até 80 mil tokens na troca. Para login e pagamento, lease pequeno; para leitura, aceita-se o erro.",
      ],
      metrics: m6(["Chamadas ao Redis", "÷ 10", "ok"], ["Erro possível", "até 80 mil tokens", "warn"], ["Decisão local", "sem rede", "ok"]),
      stage: seq6(
        [
          { id: "p1", from: "gwa", to: "redis", at: 0, label: "reserva 1.000 tokens (lease)" },
          { id: "p2", from: "redis", to: "gwa", at: 1, label: "lease concedido", tone: "ok" },
          { id: "p3", from: "gwa", to: "gwa", at: 3, label: "gasta do lease" },
          { id: "p4", from: "gwa", to: "gwa", at: 4, label: "gasta do lease" },
          { id: "p5", from: "gwa", to: "gwa", at: 5, label: "gasta do lease" },
        ],
        {
          notes: [
            { lane: "redis", at: 3, text: "sem chamadas durante o lease", tone: "ok" },
            { lane: "gwb", at: 1, text: "também reserva: overshoot", tone: "warn" },
          ],
        },
      ),
    },
    // 7
    {
      kind: "problema",
      nav: "Redis caiu",
      title: "Se o Redis cai: aberto ou fechado, conforme o tráfego",
      body: [
        "Sem resposta do Redis, a decisão depende do tráfego. **Catálogo:** *fail-open* com bucket local a 70% do limite e load shedding, porque indisponibilidade dói mais que abuso. **Login e pagamento:** *fail-closed*, porque abrir tudo facilita credential stuffing e fraude.",
        "*Fail-open* sem fallback é desligar o limitador, justamente no incidente. Aqui, o gateway A atende catálogo e o gateway B atende login.",
      ],
      metrics: m6(["Redis", "indisponível", "bad"], ["Catálogo", "abre, limite local 70%", "warn"], ["Login e pagamento", "fecha: 503", "bad"]),
      stage: seq6(
        [
          { id: "f1", from: "gwa", to: "redis", at: 0, label: "EVAL", lost: true },
          { id: "f2", from: "gwb", to: "redis", at: 1, label: "EVAL", lost: true },
        ],
        {
          laneState: { redis: { text: "indisponível", tone: "bad" } },
          notes: [
            { lane: "gwa", at: 3, text: "catálogo: libera com bucket local (70%)", tone: "warn" },
            { lane: "gwb", at: 3, text: "login: rejeita com 503", tone: "bad" },
          ],
        },
      ),
    },
    // 8
    {
      kind: "conceito",
      nav: "429 e Retry-After",
      title: "Negar com 429, e dizer quando voltar",
      body: [
        "Quando o script devolve `allowed=0`, o gateway responde **429** com `Retry-After` (calculado pelo custo e pela taxa de reposição) e os cabeçalhos `RateLimit-Limit`, `Remaining` e `Reset`. Sem isso, o cliente tenta de novo na hora e troca excesso por tempestade.",
        "Duas regras: a requisição rejeitada **não** consome token, senão o cliente punido nunca se recupera, e o limitador roda **antes** de autenticar e de consultar o banco.",
      ],
      metrics: m6(["Resposta", "429", "warn"], ["Retry-After", "1 s"], ["Requisição negada", "não consome token", "ok"]),
      terminal: { suggest: [CURL_429, HGETALL], outputs: { [CURL_429]: CURL_429_OUT, [HGETALL]: ["1) \"tokens\"", "2) \"0\"", "3) \"ts\"", "4) \"1795798931000\""].join("\n") } },
      stage: seq6(
        [
          { id: "h1", from: "gwb", to: "redis", at: 0, label: "EVAL script" },
          { id: "h2", from: "redis", to: "gwb", at: 1, label: "{0, 0}: allowed=0", tone: "bad" },
          { id: "h3", from: "gwb", to: "gwb", at: 3, label: "429 + Retry-After: 1", tone: "bad" },
        ],
        { notes: [{ lane: "gwb", at: 5, text: "RateLimit-Remaining: 0", tone: "info" }] },
      ),
    },
    // 9
    {
      kind: "resumo",
      nav: "Resumo",
      title: "Token bucket, EVAL atômico e política de falha",
      body: [
        "O algoritmo é o **token bucket**; o estado mora no Redis (4 shards, cada um com réplica, na estimativa da aula); a decisão é um `EVAL` atômico; a falha tem política por tráfego e o contrato é o `429` com `Retry-After`.",
        "No rollout, comece em *shadow mode*, contando o que seria bloqueado sem bloquear, e só ative depois de ver que os limites não cortam clientes legítimos.",
      ],
      changes: ["Diagrama final: EVAL atômico", "Cada gateway com seu papel"],
      metrics: m6(["Estado", "Redis, 4 shards"], ["Decisão", "EVAL atômico", "ok"], ["Falha", "por tipo de tráfego"]),
      stage: seq6(
        [
          { id: "z1", from: "gwa", to: "redis", at: 0, label: "EVAL script" },
          { id: "z2", from: "redis", to: "gwa", at: 1, label: "{1, 0}: libera", tone: "ok" },
          { id: "z3", from: "gwb", to: "redis", at: 3, label: "EVAL script" },
          { id: "z4", from: "redis", to: "gwb", at: 4, label: "{0, 0}: 429", tone: "bad" },
        ],
        {
          laneState: {
            gwa: { text: "pergunta, não conta", tone: "info" },
            redis: { text: "dono do balde", tone: "ok" },
            gwb: { text: "pergunta, não conta", tone: "info" },
          },
        },
      ),
    },
  ],
};
