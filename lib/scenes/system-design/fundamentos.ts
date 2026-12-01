/**
 * Cenas dos módulos de fundamentos de system design (building blocks), todas isométricas.
 * cachingEmTodasAsCamadas: shell bash (curl e redis-cli). Chave: system-design-interview/caching-em-todas-as-camadas.
 * escalaDeBanco: sem terminal. Chave: system-design-interview/escala-de-banco.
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
