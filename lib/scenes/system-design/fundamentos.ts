/**
 * Cenas dos módulos de fundamentos de system design (building blocks), todas isométricas.
 * cachingEmTodasAsCamadas: shell bash (curl e redis-cli). Chave: system-design-interview/caching-em-todas-as-camadas.
 * escalaDeBanco, filasStreamsEAsync e rateLimitingEConsistentHashing: sem terminal; chaves com o slug da aula.
 */
import type { Badge, IsoEntity, IsoLink, Metric, SceneDef, Status } from "../types";
import { box, flow, link, users } from "../kit/common";

/** (u, v) em colunas e linhas da TELA -> (x, y) da grade isométrica. u = x - y; v = x + y. */
const at = (u: number, v: number): [number, number] => [(v + u) / 2, (v - u) / 2];

type Tone4 = "ok" | "warn" | "bad" | "info";
const badge = (text: string, tone: Tone4 = "info"): Badge => ({ text, tone });

// =====================================================================================
// Cena: caching em todas as camadas (iso, shell bash)
// =====================================================================================

type Camada = "browser" | "cdn" | "app" | "redis" | "db";
type Q1 = {
  cdn?: boolean;
  redis?: boolean;
  rajada?: boolean;
  status?: Partial<Record<Camada, Status>>;
  badges?: Partial<Record<Camada, Badge[]>>;
  meter?: Partial<Record<Camada, number>>;
};

function camadas(q: Q1): IsoEntity[] {
  const s = q.status ?? {};
  const b = q.badges ?? {};
  const m = q.meter ?? {};
  const out: IsoEntity[] = [
    box("browser", ...at(0, 0), "globe", "browser", { size: "md", tone: "mana", status: s.browser, badges: b.browser }),
    box("app", ...at(10, 0), "server", "app", { size: "md", tone: "arcane", status: s.app, badges: b.app }),
    box("db", ...at(12.5, 8.5), "database", "Postgres", { size: "md", tone: "ember", status: s.db, badges: b.db, meter: m.db }),
  ];
  if (q.cdn) out.push(box("cdn", ...at(5, 0), "cloud", "CDN", { size: "md", tone: "sky", status: s.cdn, badges: b.cdn }));
  if (q.redis) out.push(box("redis", ...at(15, 0), "zap", "Redis", { size: "md", tone: "rose", status: s.redis, badges: b.redis }));
  if (q.rajada) out.push(users("rajada", ...at(10, -10.5), 7, "10 mil req/s"));
  return out;
}

const m1 = (lat: string, resp: string, db: string, tones: { lat?: Metric["tone"]; db?: Metric["tone"] } = {}): Metric[] => [
  { id: "lat", label: "Latência da leitura", value: lat, tone: tones.lat },
  { id: "resp", label: "Quem respondeu", value: resp },
  { id: "db", label: "Carga no banco", value: db, tone: tones.db },
];

const CURL = "curl -sI https://loja.exemplo.com/api/produtos/42";
const CURL_BROWSER = ["HTTP/2 200", "content-type: application/json", "cache-control: public, max-age=60", 'etag: "v17"', "content-length: 1042"].join("\n");
const CURL_CDN = [
  "HTTP/2 200",
  "content-type: application/json",
  "cache-control: public, max-age=60",
  'etag: "v17"',
  "age: 23",
  "x-cache: HIT",
  "content-length: 1042",
].join("\n");

const GET = "redis-cli GET product:42";
const TTL = "redis-cli TTL product:42";
const PRODUTO = '"{\\"id\\":42,\\"nome\\":\\"Teclado mecânico\\",\\"preco\\":349.9,\\"v\\":17}"';
const LOCK = "redis-cli SET lock:product:42 1 NX EX 5";
const LOCK_TTL = "redis-cli TTL lock:product:42";
const DEL = "redis-cli DEL product:42";

const LINKS1_BASE: IsoLink[] = [link("browser", "app"), link("app", "db")];
const linksComRedis: IsoLink[] = [link("browser", "app"), link("app", "redis"), link("app", "db")];

export const cachingEmTodasAsCamadas: SceneDef = {
  title: "Caching em todas as camadas: do browser ao banco",
  summary: "Siga uma leitura por browser, CDN, cache local, Redis e Postgres, veja a latência e a carga do banco mudarem a cada hit e entenda o stampede.",
  shell: "bash",
  goals: [
    { text: "Saber a latência típica de cada camada", step: 3 },
    { text: "Entender o cache-aside e o ganho do hit ratio", step: 6 },
    { text: "Reconhecer e evitar o stampede", step: 8 },
    { text: "Invalidar sem servir valor velho para sempre", step: 9 },
  ],
  steps: [
    // 1
    {
      kind: "contexto",
      nav: "O banco sozinho",
      title: "Sem cache, todo clique vira uma leitura no banco",
      body: [
        "Uma API de catálogo recebe **50 mil leituras por segundo**. O Postgres responde em 20 ms no p99, e a conta de concorrência é direta: 50 mil × 20 ms = **1.000 requisições simultâneas** no banco, com conexões e CPU no limite.",
        "Cada camada entre o usuário e o banco é uma chance de a leitura nunca chegar lá. Quanto mais perto do usuário o dado é respondido, menor a latência e menor a carga.",
      ],
      metrics: m1("20 ms (p99)", "o banco", "50 mil/s", { lat: "warn", db: "bad" }),
      focus: ["browser", "app", "db"],
      stage: {
        mode: "iso",
        entities: camadas({ status: { db: "warn" }, meter: { db: 100 }, badges: { db: [badge("1.000 simultâneas", "warn")] } }),
        links: LINKS1_BASE,
        flows: [flow("browser", "db", 3, { via: ["app"], kind: "heavy" })],
      },
    },
    // 2
    {
      kind: "conceito",
      nav: "Browser",
      title: "Browser: a leitura que nem sai da máquina",
      body: [
        "O primeiro cache fica com o usuário. Com `Cache-Control: max-age=60`, o navegador reaproveita a resposta por 60 s **sem enviar requisição**: 0 ms e nenhuma carga nos servidores. Serve para assets e respostas HTTP que toleram ficar velhas.",
        "A invalidação é por TTL ou por versão na URL (`app.3f9c.js`). O servidor não consegue mandar o navegador apagar uma cópia.",
      ],
      callout: { kind: "chave", text: "A melhor leitura é a que não acontece: browser hit = 0 ms e zero carga no servidor." },
      metrics: m1("0 ms", "o browser", "0", { lat: "ok", db: "ok" }),
      focus: ["browser", "app"],
      terminal: { suggest: [CURL], outputs: { [CURL]: CURL_BROWSER } },
      stage: {
        mode: "iso",
        entities: camadas({ status: { browser: "ok" }, badges: { browser: [badge("hit · 0 ms", "ok")] } }),
        links: LINKS1_BASE,
      },
    },
    // 3
    {
      kind: "conceito",
      nav: "CDN",
      title: "CDN: conteúdo público perto do usuário",
      body: [
        "Sem a cópia local, o pedido chega ao **CDN**, um ponto de presença próximo do usuário. No hit, a resposta sai de lá em **10–50 ms** e a aplicação nem fica sabendo da requisição.",
        "Só entra o que é público e igual para todos. A invalidação é por TTL, por *purge* ou por versão na URL. O cabeçalho `age` mostra há quantos segundos a cópia está guardada.",
      ],
      metrics: m1("10–50 ms", "o CDN", "0", { lat: "ok", db: "ok" }),
      focus: ["browser", "cdn", "app"],
      terminal: { suggest: [CURL], outputs: { [CURL]: CURL_CDN } },
      stage: {
        mode: "iso",
        entities: camadas({ cdn: true, status: { cdn: "ok", browser: "ok" }, badges: { browser: [badge("miss", "warn")], cdn: [badge("hit · 10–50 ms", "ok")] } }),
        links: [link("browser", "cdn"), link("cdn", "app"), link("app", "db")],
        flows: [flow("browser", "cdn", 2)],
      },
    },
    // 4
    {
      kind: "conceito",
      nav: "Cache local",
      title: "App: o cache local não usa a rede",
      body: [
        "Para o que o CDN não guarda (preço, estoque, configuração), a requisição chega ao app. Ali, um **cache local** em memória responde em **100 ns a 1 ms**, sem rede nenhuma.",
        "Cada instância tem a sua cópia, então ele serve para objetos quentes e com TTL curto. Quanto mais instâncias, mais cópias possivelmente diferentes.",
      ],
      metrics: m1("< 1 ms", "o cache local do app", "0", { lat: "ok", db: "ok" }),
      focus: ["cdn", "app"],
      stage: {
        mode: "iso",
        entities: camadas({
          cdn: true,
          status: { app: "ok" },
          badges: { browser: [badge("miss", "warn")], cdn: [badge("miss", "warn")], app: [badge("cache local · hit", "ok")] },
        }),
        links: [link("browser", "cdn"), link("cdn", "app"), link("app", "db")],
        flows: [flow("browser", "app", 2, { via: ["cdn"] })],
      },
    },
    // 5
    {
      kind: "solucao",
      nav: "Cache-aside",
      title: "Cache-aside: o miss lê o banco e preenche o Redis",
      body: [
        "Sem a chave no cache local, o app consulta o **Redis**. No miss, lê o Postgres, grava no Redis com **TTL de 300 s** e devolve a resposta. Essa leitura custa ≈ 20 ms, como antes, mas só a primeira paga.",
        "O padrão se chama *cache-aside*: a aplicação cuida do cache, e se o Redis cair basta ir ao banco (se o banco aguentar o tranco).",
      ],
      callout: { kind: "atencao", text: "O Redis é uma cópia descartável. Se ele for o único lugar onde o dado existe, vira um banco caro e sem durabilidade." },
      metrics: m1("≈ 20 ms", "o banco", "1 leitura", { lat: "warn" }),
      focus: ["app", "redis", "db"],
      terminal: { suggest: [GET, TTL], outputs: { [GET]: "(nil)", [TTL]: "(integer) -2" } },
      stage: {
        mode: "iso",
        entities: camadas({
          cdn: true,
          redis: true,
          status: { redis: "warn", db: "hi" },
          badges: { app: [badge("cache local · miss", "warn")], redis: [badge("miss", "warn")], db: [badge("lê e devolve", "info")] },
        }),
        links: linksComRedis,
        flows: [flow("app", "redis", 1), flow("app", "db", 2)],
      },
    },
    // 6
    {
      kind: "solucao",
      nav: "95% de acerto",
      title: "Com 95% de acerto, o banco respira",
      body: [
        "Na leitura seguinte a chave já está no Redis, que responde em ≈ **2 ms** (p99). O banco só vê o que errou: **5% de 50 mil = 2.500 leituras por segundo**, em vez de 50 mil.",
        "A concorrência no banco cai de 1.000 para 50 (2.500 × 20 ms). Por isso o cache se dimensiona pelo *working set* e pelo hit ratio, não pelo tamanho do catálogo.",
      ],
      metrics: m1("≈ 2 ms (p99)", "o Redis", "2.500/s", { lat: "ok", db: "ok" }),
      focus: ["app", "redis", "db"],
      terminal: { suggest: [GET, TTL], outputs: { [GET]: PRODUTO, [TTL]: "(integer) 287" } },
      stage: {
        mode: "iso",
        entities: camadas({
          cdn: true,
          redis: true,
          status: { redis: "ok", db: "ok" },
          badges: { redis: [badge("hit · 95%", "ok")], db: [badge("5% das leituras", "info")] },
        }),
        links: linksComRedis,
        flows: [flow("app", "redis", 4), flow("app", "db", 1)],
      },
    },
    // 7
    {
      kind: "problema",
      nav: "Stampede",
      title: "Stampede: a chave quente expira e todos vão ao banco",
      body: [
        "Uma chave quente expira. No mesmo instante, **10 mil requisições** dão miss e todas vão ao banco recalcular o mesmo valor. O Postgres, que estava tranquilo, recebe a rajada de uma vez e a latência de todo mundo sobe.",
        "A versão em escala é a **avalanche**: muitas chaves com o mesmo TTL expirando juntas, ou o Redis inteiro reiniciando. Em ambos os casos a origem recebe o tráfego que o cache escondia.",
      ],
      metrics: m1("sobe para todos", "o banco", "10 mil de uma vez", { lat: "bad", db: "bad" }),
      focus: ["rajada", "redis", "db"],
      terminal: { suggest: [TTL, GET], outputs: { [TTL]: "(integer) -2", [GET]: "(nil)" } },
      stage: {
        mode: "iso",
        entities: camadas({
          cdn: true,
          redis: true,
          rajada: true,
          status: { redis: "warn", db: "bad" },
          badges: { redis: [badge("chave expirou", "warn")], db: [badge("10 mil leituras", "bad")] },
          meter: { db: 100 },
        }),
        links: [...linksComRedis, link("rajada", "app")],
        flows: [flow("rajada", "app", 4), flow("app", "redis", 1), flow("app", "db", 4, { kind: "bad" })],
      },
    },
    // 8
    {
      kind: "solucao",
      nav: "Single-flight",
      title: "Uma requisição recalcula, as outras esperam",
      body: [
        "A defesa é o **single-flight** (ou lock por chave): uma requisição vai ao banco e as demais aguardam o resultado. No Redis, o lock é um `SET ... NX EX 5`: só quem recebe `OK` recalcula.",
        "Outras defesas: *stale-while-revalidate* (servir o valor velho enquanto um recalcula) e **TTL com jitter** (300 s ± 10%), para as chaves não expirarem juntas.",
      ],
      callout: { kind: "chave", text: "Dez mil requisições, uma leitura no banco: o resto espera o mesmo resultado." },
      metrics: m1("≈ 20 ms, uma vez", "o banco, uma vez", "1 leitura", { lat: "ok", db: "ok" }),
      focus: ["rajada", "app", "db"],
      terminal: { suggest: [LOCK, LOCK_TTL], outputs: { [LOCK]: "OK", [LOCK_TTL]: "(integer) 5" } },
      stage: {
        mode: "iso",
        entities: camadas({
          cdn: true,
          redis: true,
          rajada: true,
          status: { app: "ok", redis: "ok", db: "ok" },
          badges: { app: [badge("single-flight", "ok")], redis: [badge("lock NX", "info")], db: [badge("1 leitura", "ok")] },
        }),
        links: [...linksComRedis, link("rajada", "app")],
        flows: [flow("rajada", "app", 4), flow("app", "redis", 1), flow("app", "db", 1)],
      },
    },
    // 9
    {
      kind: "tradeoff",
      nav: "Invalidação",
      title: "Escrever: atualizar, commitar e só então deletar",
      body: [
        "Na escrita, a ordem é: atualizar o banco, **commitar** e deletar a chave. Deletar em vez de atualizar evita que duas escritas concorrentes gravem no cache fora de ordem; a próxima leitura traz o valor atual.",
        "Ainda sobra uma janela: uma leitura que buscou o valor antigo antes do commit pode gravá-lo depois do delete. Para preço, use versão na chave (`product:42:v18`) ou invalidação por CDC. O TTL é a rede de segurança.",
      ],
      callout: { kind: "atencao", text: "Invalidar antes do commit é pior: outra leitura repopula o cache com o valor antigo e ele fica lá até o TTL." },
      changes: ["+ escrita no banco, depois DEL da chave", "Janela curta de valor velho"],
      metrics: m1("≈ 2 ms (p99)", "o Redis", "só escritas", { lat: "ok" }),
      focus: ["app", "redis", "db"],
      terminal: { suggest: [DEL, GET], outputs: { [DEL]: "(integer) 1", [GET]: "(nil)" } },
      stage: {
        mode: "iso",
        entities: camadas({
          cdn: true,
          redis: true,
          status: { db: "hi", redis: "warn" },
          badges: { db: [badge("1. UPDATE + commit", "info")], redis: [badge("2. DEL product:42", "warn")] },
        }),
        links: linksComRedis,
        flows: [flow("app", "db", 2), flow("app", "redis", 1, { kind: "bad" })],
      },
    },
    // 10
    {
      kind: "resumo",
      nav: "Resumo",
      title: "Cada camada troca frescor por velocidade",
      body: [
        "Da máquina do usuário ao banco, cada camada responde mais devagar e guarda uma cópia mais fresca. Todas aceitam servir algo velho por um tempo, e é essa janela que precisa ser explícita.",
        "Em entrevista, a resposta completa diz **o que** se cacheia, com qual chave, por quanto tempo, como invalida e o que acontece quando o cache cai.",
      ],
      changes: ["Latência típica em cada camada", "Cache-aside, single-flight e invalidação após o commit"],
      metrics: m1("0 ms a 20 ms", "a camada mais próxima", "só o miss", { db: "ok" }),
      stage: {
        mode: "iso",
        entities: camadas({
          cdn: true,
          redis: true,
          status: { browser: "ok", cdn: "ok", app: "ok", redis: "ok", db: "ok" },
          badges: {
            browser: [badge("0 ms", "ok")],
            cdn: [badge("10–50 ms", "ok")],
            app: [badge("100 ns–1 ms", "ok")],
            redis: [badge("0,5–2 ms", "ok")],
            db: [badge("≈ 20 ms (p99)", "warn")],
          },
        }),
        links: linksComRedis.concat([link("browser", "cdn"), link("cdn", "app")]).filter((l) => !(l.from === "browser" && l.to === "app")),
      },
    },
  ],
};

// =====================================================================================
// Cena: escala de banco (iso, sem terminal)
// =====================================================================================

type Q2 = {
  replicas?: boolean;
  shards?: boolean;
  primaryLabel?: string;
  status?: Record<string, Status | undefined>;
  badges?: Record<string, Badge[] | undefined>;
  meter?: Record<string, number | undefined>;
};

function banco(q: Q2): IsoEntity[] {
  const s = q.status ?? {};
  const b = q.badges ?? {};
  const m = q.meter ?? {};
  const out: IsoEntity[] = [
    users("user", ...at(0, 0), 5, "usuários"),
    box("app", ...at(5.5, 0), "server", "API", { size: "md", tone: "arcane", status: s.app }),
    box("primary", ...at(12, -9), "database", q.primaryLabel ?? "primário", { size: "md", tone: "ember", status: s.primary, badges: b.primary, meter: m.primary }),
  ];
  if (q.replicas) {
    out.push(box("r1", ...at(15, 0), "database", "réplica 1", { size: "md", tone: "sky", status: s.r1, badges: b.r1 }));
    out.push(box("r2", ...at(12, 9), "database", "réplica 2", { size: "md", tone: "sky", status: s.r2, badges: b.r2 }));
  }
  if (q.shards) {
    out.push(box("s1", ...at(15, 0), "database", "shard 1", { size: "md", tone: "ember", status: s.s1, badges: b.s1, meter: m.s1 }));
    out.push(box("s2", ...at(12, 9), "database", "shard 2", { size: "md", tone: "ember", status: s.s2, badges: b.s2, meter: m.s2 }));
  }
  return out;
}

const m2 = (a: [string, string | number, Metric["tone"]?], b: [string, string | number, Metric["tone"]?], c: [string, string | number, Metric["tone"]?]): Metric[] => [
  { id: "a", label: a[0], value: a[1], tone: a[2] },
  { id: "b", label: b[0], value: b[1], tone: b[2] },
  { id: "c", label: c[0], value: c[1], tone: c[2] },
];

const L_BASE: IsoLink[] = [link("user", "app"), link("app", "primary")];
const L_REPL: IsoLink[] = [...L_BASE, link("app", "r1"), link("app", "r2")];
const L_SHARD: IsoLink[] = [link("user", "app"), link("app", "primary"), link("app", "s1"), link("app", "s2")];

export const escalaDeBanco: SceneDef = {
  title: "Escala de banco: réplicas, lag e sharding",
  summary: "Veja o primário saturar, as réplicas aliviarem a leitura, o lag quebrar o read-your-own-writes e o sharding dividir a escrita.",
  goals: [
    { text: "Separar leitura (réplicas) de escrita (shards)", step: 2 },
    { text: "Entender lag e read-your-own-writes", step: 5 },
    { text: "Comparar replicação síncrona e assíncrona", step: 6 },
    { text: "Escolher a chave de shard pelo padrão de acesso", step: 9 },
  ],
  steps: [
    // 1
    {
      kind: "contexto",
      nav: "Primário a 100%",
      title: "O primário está em 100% de CPU",
      body: [
        "O Postgres primário chegou a **100% de CPU**. As leituras são 90% do tráfego, e todas passam pelo mesmo servidor que recebe as escritas.",
        "Antes de falar em sharding, a pergunta é qual parte do tráfego pode ir para outro lugar. Aqui, a maior parte é leitura.",
      ],
      metrics: m2(["CPU do primário", "100%", "bad"], ["Leituras", "90%"], ["Escritas", "10%"]),
      focus: ["app", "primary"],
      stage: {
        mode: "iso",
        entities: banco({ status: { primary: "warn" }, meter: { primary: 100 } }),
        links: L_BASE,
        flows: [flow("user", "app", 2), flow("app", "primary", 4, { kind: "heavy" })],
      },
    },
    // 2
    {
      kind: "solucao",
      nav: "Réplicas",
      title: "Réplicas de leitura absorvem 90% do tráfego",
      body: [
        "Duas **réplicas** recebem uma cópia dos dados. O app manda as escritas ao primário e espalha as leituras entre as réplicas: o primário volta a respirar.",
        "A solução funciona por meses, porque a leitura é a parte do tráfego mais fácil de distribuir. As escritas, não.",
      ],
      metrics: m2(["Leituras no primário", "0%", "ok"], ["Leituras nas réplicas", "90%"], ["Escritas no primário", "10%"]),
      focus: ["primary", "r1", "r2"],
      stage: {
        mode: "iso",
        entities: banco({ replicas: true, status: { r1: "new", r2: "new" }, meter: { primary: 20 } }),
        links: L_REPL,
        flows: [flow("user", "app", 2), flow("app", "primary", 1), flow("app", "r1", 2), flow("app", "r2", 2)],
      },
    },
    // 3
    {
      kind: "conceito",
      nav: "Replicação",
      title: "Replicação assíncrona: o commit não espera",
      body: [
        "O primário grava cada mudança num log (WAL, no Postgres) e o envia às réplicas. Na replicação **assíncrona**, o commit responde ao cliente **antes** de a réplica confirmar: latência baixa, mas as últimas transações podem se perder se o primário morrer.",
        "O atraso entre primário e réplica é o **lag**: de dezenas de milissegundos a alguns segundos sob carga.",
      ],
      metrics: m2(["Lag", "dezenas de ms", "ok"], ["Commit espera a réplica?", "não"], ["Risco se o primário cair", "últimas transações"]),
      focus: ["primary", "r1", "r2"],
      stage: {
        mode: "iso",
        entities: banco({ replicas: true, badges: { primary: [badge("grava no WAL", "info")] } }),
        links: [...L_REPL, link("primary", "r1", { style: "dashed", tone: "sky", label: "WAL" }), link("primary", "r2", { style: "dashed", tone: "sky" })],
        flows: [flow("app", "primary", 1), flow("primary", "r1", 2, { kind: "data" }), flow("primary", "r2", 2, { kind: "data" })],
      },
    },
    // 4
    {
      kind: "problema",
      nav: "Lê o que salvou",
      title: "O usuário salva e a tela mostra o dado antigo",
      body: [
        "O usuário 7 edita o perfil. A escrita vai ao primário e responde 200; a leitura seguinte cai na réplica 1, que está **2 s atrás**, e devolve o perfil antigo. O dado não se perdeu, mas a tela diz que a alteração não aconteceu.",
        "Isso quebra o *read-your-own-writes*: o usuário confia mais no que acabou de fazer do que em qualquer garantia de consistência eventual.",
      ],
      metrics: m2(["Lag da réplica 1", "2 s", "warn"], ["Escrita (primário)", "perfil v2", "ok"], ["Leitura (réplica 1)", "perfil v1", "bad"]),
      focus: ["primary", "r1"],
      stage: {
        mode: "iso",
        entities: banco({
          replicas: true,
          status: { r1: "warn" },
          badges: { primary: [badge("perfil v2", "ok")], r1: [badge("lag 2 s", "warn"), badge("perfil v1", "bad")] },
        }),
        links: L_REPL,
        flows: [flow("app", "primary", 1, { label: "salva" }), flow("app", "r1", 2, { kind: "bad", label: "lê o antigo" })],
      },
    },
    // 5
    {
      kind: "solucao",
      nav: "Janela no primário",
      title: "Ler do primário por uma janela depois de escrever",
      body: [
        "O app guarda o instante da última escrita de cada usuário. Enquanto `última escrita + lag` ainda estiver no futuro, as leituras **desse usuário** vão ao primário; as dos demais seguem nas réplicas.",
        "Alternativa: devolver um token de versão na escrita e só ler de uma réplica que já o alcançou. Nos dois casos, o preço é um pouco de carga extra no primário.",
      ],
      metrics: m2(["Lag da réplica 1", "2 s", "warn"], ["Leituras do usuário 7", "primário", "ok"], ["Leituras dos outros", "réplicas"]),
      focus: ["app", "primary", "r1"],
      stage: {
        mode: "iso",
        entities: banco({
          replicas: true,
          status: { primary: "hi" },
          badges: { primary: [badge("perfil v2", "ok"), badge("lê: usuário 7", "info")], r1: [badge("lag 2 s", "warn")] },
        }),
        links: L_REPL,
        flows: [flow("app", "primary", 2, { label: "lê (usuário 7)" }), flow("app", "r1", 1), flow("app", "r2", 1)],
      },
    },
    // 6
    {
      kind: "tradeoff",
      nav: "Síncrona ou não",
      title: "Replicação síncrona compra durabilidade e custa latência",
      body: [
        "Na **síncrona**, o commit espera ao menos uma réplica: não perde transações confirmadas, mas cada escrita paga uma ida e volta. Em pagamentos é comum uma réplica síncrona em outra zona, e as réplicas de leitura nunca decidem saldo.",
        "Na assíncrona, promover uma réplica após a queda do primário pode perder o que ainda não replicou, e o primário antigo, se voltar, cria *split-brain* sem fencing. O RPO precisa ter número.",
      ],
      metrics: m2(["Commit síncrono", "+ 1 ida e volta", "warn"], ["RPO síncrona", "≈ 0", "ok"], ["RPO assíncrona", "o lag", "warn"]),
      focus: ["primary", "r1", "r2"],
      stage: {
        mode: "iso",
        entities: banco({
          replicas: true,
          status: { r1: "ok", r2: "warn" },
          badges: { r1: [badge("síncrona · outra zona", "ok")], r2: [badge("assíncrona", "warn")] },
        }),
        links: [...L_REPL, link("primary", "r1", { tone: "rune" }), link("primary", "r2", { style: "dashed", tone: "sky" })],
        flows: [flow("app", "primary", 1), flow("primary", "r1", 1, { kind: "data" }), flow("primary", "r2", 1, { kind: "data" })],
      },
    },
    // 7
    {
      kind: "problema",
      nav: "Escrita satura",
      title: "Meses depois, a escrita satura o primário de novo",
      body: [
        "As escritas crescem e o primário volta a 100%. As réplicas não ajudam: toda escrita ainda passa por **um** primário, e cada réplica reaplica todas elas.",
        "Réplica resolve leitura. Para dividir a escrita, é preciso dividir os dados em partições, cada uma com o seu primário: **sharding**.",
      ],
      callout: { kind: "chave", text: "Réplica escala leitura; só o sharding escala escrita." },
      metrics: m2(["CPU do primário", "100%", "bad"], ["Escritas", "só no primário", "bad"], ["Réplicas", "reaplicam tudo", "warn"]),
      focus: ["app", "primary"],
      stage: {
        mode: "iso",
        entities: banco({ replicas: true, status: { primary: "warn" }, meter: { primary: 100 } }),
        links: L_REPL,
        flows: [flow("app", "primary", 4, { kind: "heavy", label: "escritas" }), flow("app", "r1", 1), flow("app", "r2", 1)],
      },
    },
    // 8
    {
      kind: "solucao",
      nav: "Sharding por hash",
      title: "Sharding: cada usuário sempre no mesmo shard",
      body: [
        "Três shards independentes, cada um com seu primário (e suas réplicas). O app calcula `hash(user_id) % 3` e manda cada usuário sempre ao mesmo shard: as escritas se dividem e as consultas por usuário continuam locais.",
        "A chave precisa ter **alta cardinalidade** e aparecer na maioria das consultas. Em troca, nascem transações entre shards, joins e chaves únicas globais, e mudar o número de shards exige mover dados.",
      ],
      changes: ["+ shard 1", "+ shard 2", "− réplicas soltas (cada shard tem as suas)"],
      metrics: m2(["Shards", 3], ["Escritas por shard", "≈ 1/3", "ok"], ["Consulta por user_id", "1 shard", "ok"]),
      focus: ["primary", "s1", "s2"],
      stage: {
        mode: "iso",
        entities: banco({
          shards: true,
          primaryLabel: "shard 0",
          status: { s1: "new", s2: "new" },
          badges: { primary: [badge("hash % 3 = 0")], s1: [badge("hash % 3 = 1")], s2: [badge("hash % 3 = 2")] },
        }),
        links: L_SHARD,
        flows: [flow("user", "app", 2), flow("app", "primary", 1), flow("app", "s1", 1), flow("app", "s2", 1)],
      },
    },
    // 9
    {
      kind: "tradeoff",
      nav: "A chave decide",
      title: "Faixa de data cria hotspot; hash cria scatter-gather",
      body: [
        "Shardar por **faixa de `created_at`** parece natural, mas todas as escritas novas caem no shard do mês corrente: ele derrete enquanto os outros ficam parados. O hash distribui por igual, mas um relatório por período vira *scatter-gather* nos três shards.",
        "Não existe chave perfeita: ela sai do padrão de acesso. Chat: `conversation_id`. SaaS: `tenant_id`. Feed: `user_id`.",
      ],
      metrics: m2(["Escritas no shard do mês", "100%", "bad"], ["Por hash", "≈ 1/3 cada", "ok"], ["Relatório por período (hash)", "3 shards", "warn"]),
      focus: ["s2", "primary"],
      stage: {
        mode: "iso",
        entities: banco({
          shards: true,
          primaryLabel: "shard 0",
          status: { primary: "muted", s1: "muted", s2: "warn" },
          badges: { primary: [badge("meses antigos")], s1: [badge("meses antigos")], s2: [badge("mês corrente", "bad")] },
          meter: { s2: 100 },
        }),
        links: L_SHARD,
        flows: [flow("app", "s2", 4, { kind: "heavy" })],
      },
    },
    // 10
    {
      kind: "resumo",
      nav: "Resumo",
      title: "Leitura com réplica, escrita com shard",
      body: [
        "Antes de shardar, esgote índice, cache e réplica: o sharding é a alavanca mais cara. Réplica atrasada exige tratar o *read-your-own-writes*; shard exige uma chave boa e um plano para mover dados.",
        "Em entrevista, parta do padrão de acesso: o que se lê por id, o que se escreve, o que se consulta por período. O banco certo e a chave certa saem daí.",
      ],
      changes: ["Diagrama final: três shards", "Cada shard com suas réplicas"],
      metrics: m2(["Leitura", "réplicas"], ["Escrita", "shards"], ["Chave", "pelo padrão de acesso"]),
      stage: {
        mode: "iso",
        entities: banco({
          shards: true,
          primaryLabel: "shard 0",
          status: { primary: "ok", s1: "ok", s2: "ok" },
          badges: { primary: [badge("escrita", "ok")], s1: [badge("escrita", "ok")], s2: [badge("escrita", "ok")] },
        }),
        links: L_SHARD,
      },
    },
  ],
};

// =====================================================================================
// Cena: filas, streams e async (iso, sem terminal)
// =====================================================================================

type Q3 = {
  grupo?: boolean; // tópico com 2 partições e 3 consumidores (um ocioso)
  fila?: boolean;
  worker?: boolean;
  provX?: number;
  processed?: boolean;
  dlq?: boolean;
  status?: Record<string, Status | undefined>;
  badges?: Record<string, Badge[] | undefined>;
  meter?: Record<string, number | undefined>;
};

function filas(q: Q3): IsoEntity[] {
  const s = q.status ?? {};
  const b = q.badges ?? {};
  const m = q.meter ?? {};
  const g = q.grupo;
  const out: IsoEntity[] = [box("api", ...at(0, 0), "server", "API de checkout", { size: "md", tone: "arcane", status: s.api, badges: b.api })];
  if (q.fila) out.push(box("fila", ...at(6.5, 0), "list", "fila", { size: "md", tone: "sky", status: s.fila, badges: b.fila, meter: m.fila }));
  if (g) {
    out.push(box("p0", ...at(6.5, -5), "list", "partição 0", { size: "sm", tone: "sky", status: s.p0, badges: b.p0 }));
    out.push(box("p1", ...at(6.5, 5), "list", "partição 1", { size: "sm", tone: "sky", status: s.p1, badges: b.p1 }));
  }
  if (q.worker) out.push(box("c0", ...at(13, g ? -5 : 0), "cog", "consumidor 1", { size: "md", tone: "rune", status: s.c0, badges: b.c0 }));
  if (g) {
    out.push(box("c1", ...at(13, 5), "cog", "consumidor 2", { size: "md", tone: "rune", status: s.c1, badges: b.c1 }));
    out.push(box("c2", ...at(13, 15), "cog", "consumidor 3", { size: "md", tone: "rune", status: s.c2, badges: b.c2 }));
  }
  out.push(box("prov", ...at(q.provX ?? 19.5, g ? -5 : 0), "mail", "provedor de e-mail", { size: "md", tone: "ember", status: s.prov, badges: b.prov }));
  if (q.processed) out.push(box("proc", ...at(19.5, 5), "database", "processed(event_id)", { size: "md", tone: "violet", status: s.proc, badges: b.proc }));
  if (q.dlq) out.push(box("dlq", ...at(13, -15), "alert", "DLQ", { size: "md", tone: "rose", status: s.dlq, badges: b.dlq }));
  return out;
}

const m3 = (a: [string, string | number, Metric["tone"]?], b: [string, string | number, Metric["tone"]?], c: [string, string | number, Metric["tone"]?]): Metric[] => [
  { id: "a", label: a[0], value: a[1], tone: a[2] },
  { id: "b", label: b[0], value: b[1], tone: b[2] },
  { id: "c", label: c[0], value: c[1], tone: c[2] },
];

const L3_SYNC: IsoLink[] = [link("api", "prov")];
const L3_FILA: IsoLink[] = [link("api", "fila"), link("fila", "c0"), link("c0", "prov")];
const L3_GRUPO: IsoLink[] = [link("api", "p0"), link("api", "p1"), link("p0", "c0"), link("p1", "c1"), link("c0", "prov"), link("c1", "prov")];

export const filasStreamsEAsync: SceneDef = {
  title: "Filas, streams e async: absorver o pico sem perder o controle",
  summary: "Acompanhe o checkout trocar uma chamada síncrona por uma fila e veja o lag, o consumer group, a idempotência, o retry e a DLQ.",
  goals: [
    { text: "Entender o que a fila resolve e o que ela cobra", step: 4 },
    { text: "Ligar partições ao paralelismo do consumer group", step: 5 },
    { text: "Projetar o consumidor para sobreviver à reentrega", step: 7 },
    { text: "Usar backoff, jitter e DLQ em vez de retry infinito", step: 9 },
  ],
  steps: [
    // 1
    {
      kind: "contexto",
      nav: "Tudo síncrono",
      title: "O checkout espera o provedor de e-mail",
      body: [
        "No checkout, a API cria o pedido, reserva estoque, debita o cartão e **chama o provedor de e-mail antes de responder**. O provedor tem p99 de 2 s; quando ele degrada, o checkout inteiro degrada junto.",
        "E o cliente que clica duas vezes porque o botão não responde acaba criando dois pedidos. Publicar um evento e responder rápido parece a saída óbvia.",
      ],
      metrics: m3(["Checkout (p99)", "≥ 2 s", "bad"], ["E-mail", "no caminho crítico", "warn"], ["Acoplamento", "total"]),
      focus: ["api", "prov"],
      stage: {
        mode: "iso",
        entities: filas({ provX: 13, status: { prov: "warn" }, badges: { prov: [badge("p99 de 2 s", "warn")] } }),
        links: L3_SYNC,
        flows: [flow("api", "prov", 2, { kind: "heavy" })],
      },
    },
    // 2
    {
      kind: "solucao",
      nav: "Publica e responde",
      title: "Publicar na fila e responder",
      body: [
        "A API grava o pedido, **publica `order.created` na fila** e responde: o checkout cai para ≈ **150 ms**. Um consumidor lê a fila e chama o provedor no seu próprio ritmo.",
        "A fila não elimina o trabalho: ela só muda quando e onde ele acontece, e cobra por isso com duplicatas, ordem e operação.",
      ],
      metrics: m3(["Checkout", "≈ 150 ms", "ok"], ["E-mail", "assíncrono"], ["Lag da fila", 0, "ok"]),
      focus: ["api", "fila", "c0"],
      stage: {
        mode: "iso",
        entities: filas({ fila: true, worker: true, status: { fila: "new", c0: "new" } }),
        links: L3_FILA,
        flows: [flow("api", "fila", 2), flow("fila", "c0", 2), flow("c0", "prov", 1)],
      },
    },
    // 3
    {
      kind: "problema",
      nav: "Lag crescendo",
      title: "O produtor é mais rápido que o consumidor",
      body: [
        "No pico, o checkout publica **100 pedidos por segundo**. O provedor degradou e o consumidor só consegue enviar **50 por segundo**. A diferença de 50 por segundo vira **lag**: a fila cresce, e em um minuto são 3.000 mensagens esperando.",
        "Os números são ilustrativos; o ponto é que o lag precisa ser medido. Se ele cresce para sempre, o SLA acaba e a retenção estoura antes de as mensagens serem lidas.",
      ],
      metrics: m3(["Entrada", "100/s"], ["Saída", "50/s", "bad"], ["Lag", "+ 50/s", "bad"]),
      focus: ["fila", "c0"],
      stage: {
        mode: "iso",
        entities: filas({
          fila: true,
          worker: true,
          status: { fila: "warn", c0: "warn" },
          badges: { fila: [badge("lag 3.000 em 1 min", "warn")], c0: [badge("50/s", "warn")] },
          meter: { fila: 75 },
        }),
        links: L3_FILA,
        flows: [flow("api", "fila", 4), flow("fila", "c0", 1), flow("c0", "prov", 1)],
      },
    },
    // 4
    {
      kind: "tradeoff",
      nav: "Absorve, não cura",
      title: "A fila absorve o pico, mas não cria capacidade",
      body: [
        "Enquanto o pico dura, a fila **absorve** a diferença e o checkout continua em 150 ms. Passado o pico (média de ≈ 12 pedidos por segundo), o consumidor drena o acúmulo e o lag volta a zero.",
        "Se o excesso for permanente, é preciso escalar consumidores. Sem capacidade, a saída é **backpressure** na entrada: limitar o tamanho da fila, responder `429` ou descartar tráfego de baixa prioridade (*load shedding*).",
      ],
      callout: { kind: "atencao", text: "Fila para esconder latência só adia o trabalho. Se o usuário precisa do resultado agora, assíncrono não resolve." },
      metrics: m3(["Entrada", "≈ 12/s (média)", "ok"], ["Saída", "50/s", "ok"], ["Lag", "drenando", "ok"]),
      focus: ["fila", "c0"],
      stage: {
        mode: "iso",
        entities: filas({
          fila: true,
          worker: true,
          status: { fila: "ok", c0: "ok" },
          badges: { fila: [badge("lag 3.000 → 0", "ok")], c0: [badge("50/s", "ok")] },
          meter: { fila: 30 },
        }),
        links: L3_FILA,
        flows: [flow("api", "fila", 1), flow("fila", "c0", 3), flow("c0", "prov", 2)],
      },
    },
    // 5
    {
      kind: "conceito",
      nav: "Consumer group",
      title: "Partições dividem o trabalho entre os consumidores",
      body: [
        "O tópico é dividido em **partições**, e as partições são distribuídas entre os consumidores de um **grupo**. Cada partição é lida por **um** consumidor do grupo, então o paralelismo escala sem dois consumidores lerem a mesma mensagem.",
        "A chave de partição (`order_id`) manda sempre o mesmo pedido para a mesma partição, e a ordem se mantém por pedido. Aqui, com 2 partições e 3 consumidores, o terceiro fica **ocioso**.",
      ],
      callout: { kind: "chave", text: "Paralelismo máximo = número de partições. Um grupo com 12 consumidores e 6 partições deixa 6 ociosos." },
      changes: ["+ 2 partições (chave order_id)", "+ consumidor 2 e 3 no grupo", "Consumidor 3 ocioso"],
      metrics: m3(["Partições", 2], ["Consumidores", 3], ["Ociosos", 1, "warn"]),
      focus: ["p0", "p1", "c2"],
      stage: {
        mode: "iso",
        entities: filas({
          grupo: true,
          worker: true,
          status: { p0: "new", p1: "new", c1: "new", c2: "muted" },
          badges: { c2: [badge("ocioso", "warn")] },
        }),
        links: L3_GRUPO,
        flows: [flow("api", "p0", 1), flow("api", "p1", 1), flow("p0", "c0", 2), flow("p1", "c1", 2), flow("c0", "prov", 1), flow("c1", "prov", 1)],
      },
    },
    // 6
    {
      kind: "problema",
      nav: "At-least-once",
      title: "O consumidor cai antes do commit e a mensagem volta",
      body: [
        "O consumidor lê a mensagem, envia o e-mail e só depois **confirma o offset**. Se ele cair entre o envio e o commit, a mensagem **é entregue de novo** e o cliente recebe o mesmo e-mail duas vezes.",
        "É a garantia **at-least-once**, a padrão: nada se perde, mas pode repetir. *Exactly-once* de ponta a ponta é ilusório quando o efeito é externo, como e-mail ou cobrança.",
      ],
      metrics: m3(["Entregas da mesma mensagem", 2, "warn"], ["E-mails enviados", 2, "bad"], ["Offset", "não confirmado", "warn"]),
      focus: ["c0", "prov", "p0"],
      stage: {
        mode: "iso",
        entities: filas({
          grupo: true,
          worker: true,
          status: { c0: "bad", prov: "warn", c2: "muted" },
          badges: { c0: [badge("caiu antes do commit", "bad")], prov: [badge("2 e-mails iguais", "warn")], c2: [badge("ocioso", "warn")] },
        }),
        links: L3_GRUPO,
        flows: [flow("p0", "c0", 2, { kind: "bad" }), flow("c0", "prov", 1), flow("p1", "c1", 1)],
      },
    },
    // 7
    {
      kind: "solucao",
      nav: "Idempotência",
      title: "Entrega pode repetir; o efeito acontece uma vez",
      body: [
        "A saída é separar **entrega** de **efeito**. O consumidor registra o `event_id` numa tabela `processed` na mesma transação do efeito (ou envia o id ao provedor como chave de idempotência) e só age se o registro for novo.",
        "Na segunda entrega, o `event_id` já existe: o consumidor descarta a repetição e confirma o offset. O cliente recebe um e-mail só.",
      ],
      metrics: m3(["Entregas da mensagem", 2], ["E-mails enviados", 1, "ok"], ["Repetições", "descartadas", "ok"]),
      focus: ["c0", "proc"],
      stage: {
        mode: "iso",
        entities: filas({
          grupo: true,
          worker: true,
          processed: true,
          status: { c0: "ok", proc: "new", c2: "muted" },
          badges: { proc: [badge("event_id repetido: ignora", "ok")], c2: [badge("ocioso", "warn")] },
        }),
        links: [...L3_GRUPO, link("c0", "proc")],
        flows: [flow("p0", "c0", 2), flow("c0", "proc", 2), flow("c0", "prov", 1), flow("p1", "c1", 1)],
      },
    },
    // 8
    {
      kind: "problema",
      nav: "Retry sem fim",
      title: "Uma mensagem ruim trava a partição",
      body: [
        "Uma mensagem com endereço inválido faz o provedor responder erro toda vez. O consumidor tenta de novo, **sem pausa e sem limite**, e a partição inteira fica presa atrás dela enquanto o lag das demais cresce.",
        "Retry imediato e infinito transforma um erro em tempestade: se muitos consumidores repetem no mesmo instante, derrubam o serviço que tentavam proteger.",
      ],
      metrics: m3(["Tentativas", "sem limite", "bad"], ["Partição 0", "travada", "bad"], ["Lag", "crescendo", "bad"]),
      focus: ["c0", "prov", "p0"],
      stage: {
        mode: "iso",
        entities: filas({
          grupo: true,
          worker: true,
          processed: true,
          status: { p0: "bad", c0: "warn", prov: "bad", c2: "muted" },
          badges: { p0: [badge("presa na mensagem ruim", "bad")], prov: [badge("erro 4xx", "bad")], c2: [badge("ocioso", "warn")] },
        }),
        links: [...L3_GRUPO, link("c0", "proc")],
        flows: [flow("p0", "c0", 1), flow("c0", "prov", 4, { kind: "bad" }), flow("p1", "c1", 1)],
      },
    },
    // 9
    {
      kind: "solucao",
      nav: "Backoff e DLQ",
      title: "Backoff com jitter e, depois de N tentativas, a DLQ",
      body: [
        "Cada nova tentativa espera mais que a anterior (**backoff exponencial**) e com um sorteio a mais (**jitter**), para os consumidores não tentarem juntos. Depois de N tentativas, a mensagem vai para a **dead-letter queue** com o contexto do erro, e a partição volta a andar.",
        "DLQ sem alarme é um cemitério silencioso: alerta na profundidade da DLQ e um caminho de reprocessamento fazem parte do desenho.",
      ],
      callout: { kind: "chave", text: "Cada mensagem tem um número máximo de tentativas. Depois dele, vai para a DLQ e alguém é avisado." },
      metrics: m3(["Tentativas", "1 s, 2 s, 4 s (± jitter)"], ["Partição 0", "liberada", "ok"], ["DLQ", "1 mensagem + alarme", "warn"]),
      focus: ["c0", "dlq", "p0"],
      stage: {
        mode: "iso",
        entities: filas({
          grupo: true,
          worker: true,
          processed: true,
          dlq: true,
          status: { p0: "ok", c0: "ok", dlq: "new", c2: "muted" },
          badges: { dlq: [badge("alarme de profundidade", "warn")], c2: [badge("ocioso", "warn")] },
        }),
        links: [...L3_GRUPO, link("c0", "proc"), link("c0", "dlq", { style: "dashed", tone: "rose" })],
        flows: [flow("p0", "c0", 2), flow("c0", "dlq", 1, { kind: "bad" }), flow("c0", "prov", 1), flow("p1", "c1", 1)],
      },
    },
    // 10
    {
      kind: "resumo",
      nav: "Resumo",
      title: "A fila desacopla, e o desacoplamento tem custo",
      body: [
        "A fila absorve picos e isola falhas, e cobra com duplicatas (**consumidor idempotente**), ordem só por partição, **lag** para monitorar, retries com limite e uma DLQ com alarme.",
        "Com 1 milhão de pedidos por dia (≈ 12/s na média, 100/s no pico), o broker sobra. O gargalo real é o consumidor que depende do provedor externo, limitado a 500/s: ele precisa de rate limit próprio e de DLQ.",
      ],
      changes: ["Diagrama completo", "Partição, consumidor, idempotência e DLQ"],
      metrics: m3(["Entrega", "at-least-once"], ["Efeito", "idempotente", "ok"], ["Falha", "DLQ com alarme", "ok"]),
      stage: {
        mode: "iso",
        entities: filas({
          grupo: true,
          worker: true,
          processed: true,
          dlq: true,
          status: { p0: "ok", p1: "ok", c0: "ok", c1: "ok", proc: "ok", dlq: "ok", c2: "muted" },
          badges: { c2: [badge("ocioso", "warn")] },
        }),
        links: [...L3_GRUPO, link("c0", "proc"), link("c0", "dlq", { style: "dashed", tone: "rose" })],
      },
    },
  ],
};

// =====================================================================================
// Cena: rate limiting e consistent hashing (iso, sem terminal)
// =====================================================================================

type Q4 = {
  pods?: boolean;
  redis?: boolean;
  shards?: boolean;
  shardD?: boolean;
  badges?: Record<string, Badge[] | undefined>;
  status?: Record<string, Status | undefined>;
};

function limitador(q: Q4): IsoEntity[] {
  const b = q.badges ?? {};
  const s = q.status ?? {};
  const out: IsoEntity[] = [];
  if (q.pods) {
    out.push(users("tenant", ...at(0, 0), 6, "tenant: 40 mil req/s"));
    out.push(box("pod1", ...at(8, -9), "server", "pod 1", { size: "md", tone: "arcane", badges: b.pod1 }));
    out.push(box("pod2", ...at(10.5, 0), "server", "pod 2", { size: "md", tone: "arcane", badges: b.pod2 }));
    out.push(box("pod3", ...at(8, 9), "server", "pod 3", { size: "md", tone: "arcane", badges: b.pod3 }));
  }
  if (q.redis) out.push(box("redis", ...at(20, 0), "zap", "Redis", { size: "md", tone: "rose", badges: b.redis }));
  if (q.shards) {
    out.push(box("A", ...at(0, 0), "database", "shard A", { size: "md", tone: "arcane", status: s.A, badges: b.A }));
    out.push(box("B", ...at(6.5, 0), "database", "shard B", { size: "md", tone: "mana", status: s.B, badges: b.B }));
    out.push(box("C", ...at(13, 0), "database", "shard C", { size: "md", tone: "rune", status: s.C, badges: b.C }));
    if (q.shardD) out.push(box("D", ...at(19.5, 0), "database", "shard D", { size: "md", tone: "ember", status: s.D ?? "new", badges: b.D }));
  }
  return out;
}

// ---------- anel de hash ----------

type RingNode = { id: string; deg: number; phys: string };
const PHYS_TONE: Record<string, "arcane" | "mana" | "rune" | "ember"> = { A: "arcane", B: "mana", C: "rune", D: "ember" };
const KEYS = [40, 80, 150, 185, 220, 270, 320];
const RU = 14;
const RV = 14;
const ringAt = (deg: number): [number, number] => {
  const t = (deg * Math.PI) / 180;
  return at(RU * Math.sin(t), -RV * Math.cos(t));
};

/** Dono de uma chave: o primeiro nó no sentido horário (ângulo maior, com volta ao início). */
function ownerOf(deg: number, nodes: RingNode[]): RingNode {
  const sorted = [...nodes].sort((a, b) => a.deg - b.deg);
  return sorted.find((n) => n.deg >= deg) ?? sorted[0];
}

function anel(nodes: RingNode[], o: { newIds?: string[]; moved?: number[]; sizeNodes?: "sm" | "md" } = {}): { entities: IsoEntity[]; links: IsoLink[] } {
  const entities: IsoEntity[] = [];
  const links: IsoLink[] = [];
  for (const n of nodes) {
    entities.push(
      box(n.id, ...ringAt(n.deg), "database", n.id.length > 1 ? n.id : `nó ${n.id}`, {
        size: o.sizeNodes ?? "md",
        tone: PHYS_TONE[n.phys],
        status: o.newIds?.includes(n.id) ? "new" : undefined,
      }),
    );
  }
  KEYS.forEach((deg, i) => {
    const owner = ownerOf(deg, nodes);
    const id = `k${i + 1}`;
    const moved = o.moved?.includes(i + 1);
    entities.push(box(id, ...ringAt(deg), "file", id, { size: "sm", tone: PHYS_TONE[owner.phys], status: moved ? "hi" : undefined }));
    links.push(link(id, owner.id, { style: "dashed", tone: PHYS_TONE[owner.phys] }));
  });
  return { entities, links };
}

const countOwners = (nodes: RingNode[]): Record<string, number> => {
  const c: Record<string, number> = { A: 0, B: 0, C: 0, D: 0 };
  for (const deg of KEYS) c[ownerOf(deg, nodes).phys] += 1;
  return c;
};

const N_EVEN: RingNode[] = [
  { id: "A", deg: 0, phys: "A" },
  { id: "B", deg: 120, phys: "B" },
  { id: "C", deg: 240, phys: "C" },
];
const N_EVEN_D: RingNode[] = [...N_EVEN, { id: "D", deg: 200, phys: "D" }];
const N_SKEW: RingNode[] = [
  { id: "A", deg: 20, phys: "A" },
  { id: "B", deg: 110, phys: "B" },
  { id: "C", deg: 130, phys: "C" },
];
const N_VN: RingNode[] = [
  { id: "A1", deg: 167, phys: "A" },
  { id: "A2", deg: 300, phys: "A" },
  { id: "B1", deg: 60, phys: "B" },
  { id: "B2", deg: 200, phys: "B" },
  { id: "C1", deg: 125, phys: "C" },
  { id: "C2", deg: 240, phys: "C" },
];
const N_VN_D: RingNode[] = [...N_VN, { id: "D1", deg: 105, phys: "D" }, { id: "D2", deg: 355, phys: "D" }];

const movedKeys = (before: RingNode[], after: RingNode[]): number[] =>
  KEYS.flatMap((deg, i) => (ownerOf(deg, before).phys !== ownerOf(deg, after).phys ? [i + 1] : []));

const R_EVEN = anel(N_EVEN);
const R_EVEN_D = anel(N_EVEN_D, { newIds: ["D"], moved: movedKeys(N_EVEN, N_EVEN_D) });
const R_SKEW = anel(N_SKEW);
const R_VN = anel(N_VN, { sizeNodes: "sm" });
const R_VN_D = anel(N_VN_D, { sizeNodes: "sm", newIds: ["D1", "D2"], moved: movedKeys(N_VN, N_VN_D) });

const CNT_SKEW = countOwners(N_SKEW);
const CNT_VN = countOwners(N_VN);
const MOVED_EVEN = movedKeys(N_EVEN, N_EVEN_D).length;
const MOVED_VN = movedKeys(N_VN, N_VN_D).length;

export const rateLimitingEConsistentHashing: SceneDef = {
  title: "Rate limiting e consistent hashing: limite global e anel de hash",
  summary: "Do contador por pod ao limite atômico no Redis, e de `hash % N` ao anel com nós virtuais, em que um nó novo move só ≈ K/N das chaves.",
  goals: [
    { text: "Ver por que o limite por pod não vale para o cluster", step: 1 },
    { text: "Entender por que hash % N remapeia quase tudo", step: 4 },
    { text: "Entender o anel e o movimento de ≈ K/N", step: 6 },
    { text: "Ver o que os nós virtuais resolvem", step: 8 },
  ],
  steps: [
    // 1
    {
      kind: "contexto",
      nav: "Limite por pod",
      title: "Cada pod conta por conta própria",
      body: [
        "Um tenant mal configurado manda 40 mil requisições por segundo e derruba os vizinhos. O limite é de **1.000 por minuto**, mas cada pod conta sozinho, em memória.",
        "Com 100 pods, cada um libera 1.000 por minuto: o tenant passa **100 mil por minuto**, cem vezes o limite configurado.",
      ],
      metrics: m3(["Limite configurado", "1.000/min"], ["Limite efetivo", "100.000/min", "bad"], ["Pods", "100 (3 no desenho)"]),
      focus: ["tenant", "pod1", "pod2", "pod3"],
      stage: {
        mode: "iso",
        entities: limitador({
          pods: true,
          badges: { pod1: [badge("1.000/min", "warn")], pod2: [badge("1.000/min", "warn")], pod3: [badge("1.000/min", "warn")] },
        }),
        links: [link("tenant", "pod1"), link("tenant", "pod2"), link("tenant", "pod3")],
        flows: [flow("tenant", "pod1", 3, { kind: "heavy" }), flow("tenant", "pod2", 3, { kind: "heavy" }), flow("tenant", "pod3", 3, { kind: "heavy" })],
      },
    },
    // 2
    {
      kind: "solucao",
      nav: "Estado atômico",
      title: "O contador sai do pod e vai para o Redis",
      body: [
        "O estado do limite passa para um lugar compartilhado. No Redis, um **script Lua** lê o balde de tokens (*token bucket*), decide e grava numa única execução atômica: nada de `GET` seguido de `SET`, em que duas instâncias leem 999 e ambas liberam.",
        "A chave é o tenant (`rl:tenant-42`), não o pod, então o limite vale para o cluster. O preço é uma chamada de rede por requisição: a 100 mil RPS, um Redis só não basta, e o cluster tem **10 shards**.",
      ],
      metrics: m3(["Limite efetivo", "1.000/min", "ok"], ["Decisão", "atômica", "ok"], ["Shards de Redis", 10]),
      focus: ["pod2", "redis"],
      stage: {
        mode: "iso",
        entities: limitador({ pods: true, redis: true, badges: { redis: [badge("EVAL atômico", "ok")] } }),
        links: [link("tenant", "pod1"), link("tenant", "pod2"), link("tenant", "pod3"), link("pod1", "redis"), link("pod2", "redis"), link("pod3", "redis")],
        flows: [flow("tenant", "pod2", 2), flow("pod1", "redis", 1), flow("pod2", "redis", 1), flow("pod3", "redis", 1)],
      },
    },
    // 3
    {
      kind: "problema",
      nav: "Quem guarda?",
      title: "Qual shard guarda a chave rl:tenant-42?",
      body: [
        "Com vários shards, cada chave precisa de um dono. O jeito ingênuo é `hash(chave) % N`. No exemplo, 12 chaves têm hash de 0 a 11, e com 3 shards cada um guarda 4.",
        "Funciona enquanto N não muda. O problema aparece quando a frota cresce ou perde um nó.",
      ],
      metrics: m3(["Regra", "hash % 3"], ["Chaves", 12], ["Por shard", "4 cada", "ok"]),
      focus: ["A", "B", "C"],
      stage: {
        mode: "iso",
        entities: limitador({
          shards: true,
          badges: { A: [badge("0 · 3 · 6 · 9")], B: [badge("1 · 4 · 7 · 10")], C: [badge("2 · 5 · 8 · 11")] },
        }),
      },
    },
    // 4
    {
      kind: "problema",
      nav: "Entra o quarto",
      title: "Mudar N remapeia quase todas as chaves",
      body: [
        "Entra o shard D e a regra vira `hash % 4`. Das 12 chaves, só **3** (0, 1 e 2) continuam onde estavam: **9 de 12 (75%) mudam de dono**.",
        "Em um cache, é um *miss storm*: quase tudo precisa ser recarregado de uma vez. Em dados, é mover três quartos do conjunto. Era preciso um esquema em que o dono de uma chave não dependa de N.",
      ],
      callout: { kind: "atencao", text: "Com hash % N, trocar de 3 para 4 nós move 75% das chaves." },
      metrics: m3(["Regra", "hash % 4", "warn"], ["Chaves que mudaram", "9 de 12", "bad"], ["Hit ratio do cache", "despenca", "bad"]),
      focus: ["A", "D"],
      stage: {
        mode: "iso",
        entities: limitador({
          shards: true,
          shardD: true,
          status: { A: "warn", B: "warn", C: "warn" },
          badges: { A: [badge("0 · 4 · 8", "warn")], B: [badge("1 · 5 · 9", "warn")], C: [badge("2 · 6 · 10", "warn")], D: [badge("3 · 7 · 11", "warn")] },
        }),
      },
    },
    // 5
    {
      kind: "conceito",
      nav: "O anel",
      title: "Nós e chaves no mesmo anel de hash",
      body: [
        "No **consistent hashing**, nós e chaves ocupam posições de um mesmo anel. Cada chave pertence ao **primeiro nó no sentido horário**. Como o dono depende dos vizinhos no anel e não de N, mudar a frota mexe só numa parte do anel.",
        "Aqui, 3 nós e 7 chaves: a chave segue o tracejado até o nó que a guarda, e a cor mostra o dono.",
      ],
      changes: ["+ anel com 3 nós e 7 chaves", "Dono = próximo nó no sentido horário"],
      metrics: m3(["Nós", 3], ["Chaves", 7], ["Dono da chave", "1º nó horário"]),
      stage: { mode: "iso", entities: R_EVEN.entities, links: R_EVEN.links },
    },
    // 6
    {
      kind: "solucao",
      nav: "Entra um nó",
      title: "Um nó novo leva só as chaves do seu trecho",
      body: [
        `O nó D entra no anel entre B e C. Só as chaves **entre o antecessor (B) e D** mudam de dono: aqui, ${MOVED_EVEN} das 7. Em média, adicionar um nó move ≈ **K/N** chaves (K = número de chaves, N = número de nós).`,
        "As demais continuam onde estavam: no cache, o hit ratio cai um pouco, não desaba; nos dados, migra-se só o trecho vizinho.",
      ],
      callout: { kind: "chave", text: `Com hash % N, trocar de 3 para 4 nós move 75% das chaves; no anel, move ≈ K/N (aqui, ${MOVED_EVEN} de 7).` },
      changes: ["+ nó D no anel", `${MOVED_EVEN} de 7 chaves mudam de dono`],
      metrics: m3(["Chaves que mudaram", `${MOVED_EVEN} de 7`, "ok"], ["Esperado", "≈ K/N"], ["Com hash % N", "75%", "bad"]),
      focus: ["D", "k3", "k4"],
      stage: { mode: "iso", entities: R_EVEN_D.entities, links: R_EVEN_D.links },
    },
    // 7
    {
      kind: "problema",
      nav: "Sem nós virtuais",
      title: "Um nó por posição: o azar do hash desequilibra",
      body: [
        `Cada nó cai numa posição aleatória do anel. Com poucos nós, é fácil um deles ficar com um arco enorme: aqui, o nó A guarda **${CNT_SKEW.A} das 7 chaves** e o nó C não guarda **nenhuma**.`,
        "Sem nós virtuais a distribuição fica irregular e um nó vira hotspot, justamente o que o hashing deveria evitar.",
      ],
      changes: ["Nós em posições desiguais", `A guarda ${CNT_SKEW.A} chaves; C, nenhuma`],
      metrics: m3(["Chaves no nó A", `${CNT_SKEW.A} de 7`, "bad"], ["Chaves no nó B", `${CNT_SKEW.B} de 7`], ["Chaves no nó C", `${CNT_SKEW.C} de 7`, "bad"]),
      stage: { mode: "iso", entities: R_SKEW.entities, links: R_SKEW.links },
    },
    // 8
    {
      kind: "solucao",
      nav: "Nós virtuais",
      title: "Cada nó físico aparece em várias posições",
      body: [
        `Com **nós virtuais** (*vnodes*), cada servidor ocupa várias posições do anel (aqui 2; em produção, dezenas ou centenas, como 150). Os arcos ficam curtos e a carga se espalha: A, B e C passam a guardar ${CNT_VN.A}, ${CNT_VN.B} e ${CNT_VN.C} chaves.`,
        "Os vnodes também permitem **pesos**: uma máquina maior recebe mais posições e, com elas, mais chaves.",
      ],
      changes: ["Nós A, B e C com 2 posições cada", `Distribuição ${CNT_VN.A} / ${CNT_VN.B} / ${CNT_VN.C}`],
      metrics: m3(["Chaves no nó A", `${CNT_VN.A} de 7`, "ok"], ["Chaves no nó B", `${CNT_VN.B} de 7`, "ok"], ["Chaves no nó C", `${CNT_VN.C} de 7`, "ok"]),
      stage: { mode: "iso", entities: R_VN.entities, links: R_VN.links },
    },
    // 9
    {
      kind: "solucao",
      nav: "Entra com vnodes",
      title: "O nó novo tira um pouco de cada vizinho",
      body: [
        `O nó D também entra com 2 posições, e cada uma captura um trecho pequeno: uma chave vem de C e outra vem de B. Movem-se **${MOVED_VN} de 7** (≈ K/N), e o custo da migração se divide entre vários nós em vez de cair sobre um só.`,
        "É o que a aula usa nas duas pontas: o anel distribui as chaves do limitador entre os shards de Redis e o mesmo anel serve ao cache de sessão.",
      ],
      changes: ["+ nó D com 2 posições", `${MOVED_VN} chaves mudam de dono, de nós diferentes`],
      metrics: m3(["Chaves que mudaram", `${MOVED_VN} de 7`, "ok"], ["Vindas de", "C e B"], ["Migração", "dividida", "ok"]),
      stage: { mode: "iso", entities: R_VN_D.entities, links: R_VN_D.links },
    },
    // 10
    {
      kind: "resumo",
      nav: "Resumo",
      title: "Limite atômico, chaves estáveis",
      body: [
        "Rate limiting distribuído é um problema de **atomicidade**: o estado vive num lugar compartilhado e a decisão é uma operação única (script Lua), não `GET` mais `SET`. O consistent hashing distribui as chaves entre os shards e sobrevive a mudanças na frota.",
        "Na aula: 10 shards, ≈ 150 vnodes por shard e, se um shard cair, bucket local com 20% da cota e load shedding. Para pagamento, a política é *fail-closed*: sem limitador, a requisição é rejeitada.",
      ],
      changes: ["Anel com vnodes e 4 nós", "Chave estável: só ≈ K/N muda"],
      metrics: m3(["Limite", "atômico no Redis", "ok"], ["Chaves", "anel com vnodes", "ok"], ["Falha do shard", "bucket local 20%"]),
      stage: { mode: "iso", entities: R_VN_D.entities.map((e) => (e.type === "box" && e.status === "new" ? { ...e, status: undefined } : e)), links: R_VN_D.links },
    },
  ],
};
