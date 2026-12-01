/**
 * Cenas dos casos de system design com produtos sociais e transacionais (lote SD2).
 * newsFeed e notificacoes: isométricas, sem terminal.
 * pagamentosEIdempotencia e airbnbReservas: sequência, sem terminal.
 * Chaves: system-design-interview/<slug da aula>.
 */
import type { Badge, IsoEntity, IsoLink, Metric, SceneDef, SceneStep, SeqLane, SeqMessage, SeqNote, Status } from "../types";
import { box, flow, link, users } from "../kit/common";

/** (u, v) em colunas e linhas da TELA -> (x, y) da grade isométrica. u = x - y; v = x + y. */
const at = (u: number, v: number): [number, number] => [(v + u) / 2, (v - u) / 2];

type Tone4 = "ok" | "warn" | "bad" | "info";
const badge = (text: string, tone: Tone4 = "info"): Badge => ({ text, tone });

type M = [string, string | number, Metric["tone"]?];
const mk = (x: M, i: number): Metric => ({ id: `${i}-${x[0].toLowerCase().replace(/[^a-z0-9]+/g, "-")}`, label: x[0], value: x[1], tone: x[2] });
const m3 = (a: M, b: M, c: M): Metric[] => [mk(a, 0), mk(b, 1), mk(c, 2)];

type St = Record<string, Status | undefined>;
type Bd = Record<string, Badge[] | undefined>;

// =====================================================================================
// Cena: news feed (iso, sem terminal)
// =====================================================================================

type QF = {
  write?: boolean;
  worker?: boolean;
  cache?: boolean;
  celeb?: boolean;
  status?: St;
  badges?: Bd;
};

function feed(q: QF): IsoEntity[] {
  const s = q.status ?? {};
  const b = q.badges ?? {};
  const out: IsoEntity[] = [
    box("pdb", ...at(6.5, 0), "database", "posts (shard por autor)", { size: "md", tone: "ember", status: s.pdb, badges: b.pdb }),
    users("leitor", ...at(0, 9), 1, "Bia (segue 200)", { status: s.leitor }),
    box("feed", ...at(13, 9), "layers", "serviço de feed", { size: "md", tone: "arcane", status: s.feed, badges: b.feed }),
  ];
  if (q.write !== false) {
    out.push(users("ana", ...at(0, -9), 1, "Ana (500 seguidores)", { status: s.ana }));
    out.push(box("posts", ...at(6.5, -9), "cog", "serviço de posts", { size: "md", tone: "mana", status: s.posts, badges: b.posts }));
  }
  if (q.worker) out.push(box("worker", ...at(13, -9), "refresh", "worker de fan-out", { size: "md", tone: "sky", status: s.worker, badges: b.worker }));
  if (q.cache) out.push(box("cache", ...at(19.5, 0), "zap", "timelines (Redis)", { size: "md", tone: "rose", status: s.cache, badges: b.cache }));
  if (q.celeb) out.push(users("celeb", ...at(0, 0), 3, "Celebridade (100 M)", { status: s.celeb }));
  return out;
}

export const newsFeed: SceneDef = {
  title: "News feed: fan-out na escrita, na leitura e a celebridade como exceção",
  summary: "Do custo de montar o feed de 100 milhões de usuários à solução híbrida: timeline em cache para a maioria e merge na leitura para as celebridades.",
  goals: [
    { text: "Comparar fan-out na leitura e na escrita", step: 3 },
    { text: "Ver por que a celebridade quebra o fan-out na escrita", step: 4 },
    { text: "Montar a leitura híbrida com merge", step: 6 },
    { text: "Paginar com cursor, não com offset", step: 7 },
  ],
  steps: [
    // 1
    {
      kind: "contexto",
      nav: "Os números",
      title: "100 milhões de usuários, cada um segue 200 pessoas",
      body: [
        "Um feed mostra os posts de quem o usuário segue, por tempo ou relevância. O sistema atende **100 milhões de usuários ativos por dia**, que seguem em média 200 pessoas e postam uma vez por dia. Metas: post publicado em **< 2 s** e feed em **< 300 ms**.",
        "Há duas formas de montar o feed: **na escrita** (copiar o post para a caixa de cada seguidor) e **na leitura** (buscar os posts dos seguidos ao abrir a tela). A escolha define quem paga o custo.",
      ],
      metrics: m3(["Usuários ativos/dia", "100 milhões"], ["Seguidos por usuário", 200], ["Feed (meta)", "< 300 ms", "ok"]),
      focus: ["ana", "posts", "leitor", "feed"],
      stage: {
        mode: "iso",
        entities: feed({}),
        links: [link("ana", "posts"), link("posts", "pdb"), link("leitor", "feed"), link("pdb", "feed")],
        flows: [flow("ana", "posts", 1), flow("leitor", "feed", 1)],
      },
    },
    // 2
    {
      kind: "conceito",
      nav: "Fan-out na leitura",
      title: "Na leitura: o feed busca os 200 seguidos e faz merge",
      body: [
        "Com fan-out na leitura, o serviço de feed consulta os posts recentes de cada uma das 200 pessoas seguidas e faz o **merge** por tempo. A escrita é barata: um post, uma gravação no banco de posts.",
        "O preço vem na abertura do feed: 200 consultas por usuário, e uma consulta lenta entre elas atrasa a tela toda. É a escolha certa para celebridades e para usuários inativos, que quase nunca abrem o app.",
      ],
      metrics: m3(["Escrita por post", "1 gravação", "ok"], ["Consultas por feed", 200, "bad"], ["Meta de leitura", "300 ms", "warn"]),
      focus: ["leitor", "feed", "pdb"],
      stage: {
        mode: "iso",
        entities: feed({ write: false, status: { feed: "warn" }, badges: { feed: [badge("200 consultas + merge", "warn")] } }),
        links: [link("leitor", "feed"), link("pdb", "feed")],
        flows: [flow("leitor", "feed", 1), flow("feed", "pdb", 4, { kind: "heavy" })],
      },
    },
    // 3
    {
      kind: "solucao",
      nav: "Fan-out na escrita",
      title: "Na escrita: o worker copia o post para cada seguidor",
      body: [
        "Quando Ana posta, um worker assíncrono acrescenta o `postId` na **timeline em cache** de cada seguidor: um sorted set do Redis (pontuação = horário) ou uma lista limitada aos itens mais recentes. Ana tem 500 seguidores neste exemplo (número ilustrativo).",
        "Abrir o feed vira **uma leitura em cache**, sem depender de quantos o usuário segue. O custo passou para a escrita: 500 gravações por post, feitas fora do caminho de quem postou.",
      ],
      changes: ["+ worker de fan-out", "+ timelines (Redis)", "Leitura: 200 consultas → 1 leitura no cache"],
      metrics: m3(["Gravações por post", "500 (ilustrativo)", "warn"], ["Leitura do feed", "1 leitura no cache", "ok"], ["Post visível em", "segundos"]),
      focus: ["posts", "worker", "cache", "feed"],
      stage: {
        mode: "iso",
        entities: feed({ worker: true, cache: true, status: { worker: "new", cache: "new" }, badges: { cache: [badge("sorted set por usuário", "info")] } }),
        links: [link("ana", "posts"), link("posts", "pdb"), link("posts", "worker"), link("worker", "cache"), link("leitor", "feed"), link("feed", "cache")],
        flows: [flow("ana", "posts", 1), flow("posts", "worker", 1), flow("worker", "cache", 4, { kind: "data" }), flow("leitor", "feed", 1), flow("feed", "cache", 1)],
      },
    },
    // 4
    {
      kind: "problema",
      nav: "Celebridade",
      title: "Uma celebridade com 100 milhões de seguidores",
      body: [
        "Um único post de quem tem **100 milhões de seguidores** viraria 100 milhões de gravações. A fila do worker engarrafa e os posts de todo mundo atrasam atrás dele.",
        "A conta da aula já alerta: 100 M × 200 = **20 bilhões de entradas por dia**, cerca de 230 mil gravações por segundo na média, só com fan-out para todos. Com celebridades no meio, a regra única deixa de caber.",
      ],
      callout: { kind: "atencao", text: "O fan-out na escrita custa proporcionalmente ao número de seguidores do autor." },
      changes: ["+ celebridade com 100 M de seguidores", "Worker de fan-out com falha", "Gravações por post: 500 → 100 milhões"],
      metrics: m3(["Gravações por post", "100 milhões", "bad"], ["Fan-out total", "20 bi/dia", "bad"], ["Fila do worker", "engarrafada", "bad"]),
      focus: ["celeb", "posts", "worker", "cache"],
      stage: {
        mode: "iso",
        entities: feed({
          worker: true,
          cache: true,
          celeb: true,
          status: { worker: "bad", cache: "warn", celeb: "hi" },
          badges: { worker: [badge("100 M de gravações", "bad")] },
        }),
        links: [link("celeb", "posts"), link("posts", "pdb"), link("posts", "worker"), link("worker", "cache"), link("leitor", "feed"), link("feed", "cache")],
        flows: [flow("celeb", "posts", 1), flow("posts", "worker", 3, { kind: "bad" }), flow("worker", "cache", 4, { kind: "bad" })],
      },
    },
    // 5
    {
      kind: "solucao",
      nav: "Celebridade = pull",
      title: "A celebridade é marcada como pull e fica fora do fan-out",
      body: [
        "O post da celebridade é gravado só no banco de posts e **não entra no fan-out**: ela é marcada como *pull*. O limite é uma regra de produto, por exemplo acima de algumas centenas de milhares de seguidores (valor ilustrativo).",
        "Para a maioria nada muda: Ana continua com fan-out na escrita. A exceção protege a fila do worker e deixa a escrita da celebridade em uma gravação só.",
      ],
      metrics: m3(["Gravações da celebridade", 1, "ok"], ["Fila do worker", "normal", "ok"], ["Ana (500)", "fan-out normal"]),
      focus: ["celeb", "posts", "pdb", "worker"],
      stage: {
        mode: "iso",
        entities: feed({
          worker: true,
          cache: true,
          celeb: true,
          status: { worker: "ok", cache: "ok", celeb: "hi", pdb: "hi" },
          badges: { celeb: [badge("pull", "info")], worker: [badge("só usuários comuns", "ok")] },
        }),
        links: [link("celeb", "posts"), link("ana", "posts"), link("posts", "pdb"), link("posts", "worker", { style: "dashed" }), link("worker", "cache"), link("leitor", "feed"), link("feed", "cache")],
        flows: [flow("celeb", "posts", 1), flow("posts", "pdb", 1, { kind: "data" }), flow("ana", "posts", 1), flow("worker", "cache", 2, { kind: "data" })],
      },
    },
    // 6
    {
      kind: "conceito",
      nav: "Leitura híbrida",
      title: "Ao abrir o feed: timeline em cache mais celebridades, com merge",
      body: [
        "O serviço de feed lê a **timeline em cache** de Bia (posts dos usuários comuns) e, em paralelo, busca os posts recentes das poucas celebridades que ela segue, direto do banco de posts.",
        "Os dois conjuntos passam por **merge e ranking** antes de voltar. O custo extra é limitado: Bia segue poucas celebridades, não 200 contas com posts novos.",
      ],
      metrics: m3(["Fontes do feed", "cache + posts"], ["Consultas extras", "só celebridades", "ok"], ["Feed (meta)", "< 300 ms", "ok"]),
      focus: ["leitor", "feed", "cache", "pdb"],
      stage: {
        mode: "iso",
        entities: feed({
          cache: true,
          write: false,
          status: { feed: "hi", cache: "ok", pdb: "ok" },
          badges: { feed: [badge("merge + ranking", "info")], pdb: [badge("posts das celebridades", "info")] },
        }),
        links: [link("leitor", "feed"), link("feed", "cache"), link("pdb", "feed")],
        flows: [flow("leitor", "feed", 1), flow("feed", "cache", 2, { kind: "data" }), flow("pdb", "feed", 1, { kind: "data" })],
      },
    },
    // 7
    {
      kind: "conceito",
      nav: "Cursor",
      title: "Paginação por cursor: offset repete itens quando entra post novo",
      body: [
        "O ranking pode ser calculado na leitura, com features como afinidade, recência e engajamento, e o resultado fica em cache por alguns minutos. A paginação usa um **cursor por `(score, postId)`**, não offset.",
        "Com offset, um post novo empurra a lista: a página 2 repete o último item da página 1. O cursor aponta para um item e continua dali, mesmo com a timeline mudando por baixo.",
      ],
      callout: { kind: "chave", text: "`GET /feed?cursor=...` devolve a página e o cursor da próxima: a posição é um item, não um número." },
      metrics: m3(["Paginação", "cursor (score, postId)", "ok"], ["Offset", "repete itens", "warn"], ["Ranking em cache", "alguns minutos"]),
      focus: ["leitor", "feed"],
      stage: {
        mode: "iso",
        entities: feed({
          cache: true,
          write: false,
          status: { feed: "hi", leitor: "ok" },
          badges: { feed: [badge("cursor (score, postId)", "ok")], cache: [badge("ranking em cache", "info")] },
        }),
        links: [link("leitor", "feed"), link("feed", "cache"), link("pdb", "feed")],
        flows: [flow("leitor", "feed", 2), flow("feed", "leitor", 1, { kind: "data" })],
      },
    },
    // 8
    {
      kind: "tradeoff",
      nav: "Três estratégias",
      title: "Cada estratégia move o custo para um lado",
      body: [
        "**Escrita:** leitura O(1), escrita cara; serve para usuários comuns. **Leitura:** escrita barata, leitura com merge; serve para celebridades e inativos. **Híbrido:** cada autor vai para o lado mais barato, ao custo de duas regras no código.",
        "A consistência é **eventual**: um post pode levar segundos para aparecer. Cache frio (quem volta depois de semanas) reconstrói a timeline pela leitura e a repovoa.",
      ],
      changes: ["Escrita: leitura barata, escrita cara", "Leitura: escrita barata, merge caro", "Híbrido: duas regras, custo equilibrado"],
      metrics: m3(["Escrita", "leitura O(1)", "ok"], ["Leitura", "merge caro", "warn"], ["Híbrido", "duas regras"]),
      focus: ["worker", "feed", "cache"],
      stage: {
        mode: "iso",
        entities: feed({
          worker: true,
          cache: true,
          celeb: true,
          badges: { worker: [badge("escrita: leitura O(1)", "ok")], feed: [badge("leitura: merge", "warn")], celeb: [badge("pull", "info")] },
        }),
        links: [link("ana", "posts"), link("celeb", "posts"), link("posts", "pdb"), link("posts", "worker"), link("worker", "cache"), link("leitor", "feed"), link("feed", "cache"), link("pdb", "feed")],
      },
    },
    // 9
    {
      kind: "resumo",
      nav: "Resumo",
      title: "Timeline em cache para a maioria, merge para as celebridades",
      body: [
        "Posts vão para um banco shardado por autor; um worker faz o fan-out para a **timeline em Redis** dos seguidores de contas comuns; celebridades ficam como *pull*. Na leitura, o feed junta cache e celebridades, ranqueia e pagina por cursor.",
        "Gargalos citados na aula: fan-out de celebridades, cache frio, ranking caro e picos. Mitigações: limite de fan-out, filas, cache em camadas e pré-computação.",
      ],
      changes: ["Diagrama completo, sem animação", "Escrita, leitura e celebridade"],
      metrics: m3(["Usuários comuns", "fan-out na escrita"], ["Celebridades", "merge na leitura"], ["Consistência", "eventual"]),
      stage: {
        mode: "iso",
        entities: feed({
          worker: true,
          cache: true,
          celeb: true,
          status: { ana: "ok", celeb: "ok", posts: "ok", pdb: "ok", worker: "ok", cache: "ok", feed: "ok", leitor: "ok" },
        }),
        links: [link("ana", "posts"), link("celeb", "posts"), link("posts", "pdb"), link("posts", "worker"), link("worker", "cache"), link("leitor", "feed"), link("feed", "cache"), link("pdb", "feed")],
      },
    },
  ],
};

// =====================================================================================
// Cena: notificações (iso, sem terminal)
// =====================================================================================

type QN = {
  prefs?: boolean;
  dedup?: boolean;
  filas?: boolean;
  workers?: boolean;
  dlq?: boolean;
  status?: boolean;
  camp?: boolean;
  s?: St;
  b?: Bd;
};

function notif(q: QN): IsoEntity[] {
  const s = q.s ?? {};
  const b = q.b ?? {};
  const out: IsoEntity[] = [
    box("prod", ...at(0, 0), "server", "serviços produtores", { size: "md", tone: "mana", status: s.prod, badges: b.prod }),
    box("api", ...at(6.5, 0), "cog", "API de notificações", { size: "md", tone: "arcane", status: s.api, badges: b.api }),
  ];
  if (q.prefs) out.push(box("prefs", ...at(6.5, -9), "database", "preferências (cache + BD)", { size: "md", tone: "ember", status: s.prefs, badges: b.prefs }));
  if (q.dedup) out.push(box("dedup", ...at(6.5, 9), "zap", "dedup (Redis)", { size: "md", tone: "rose", status: s.dedup, badges: b.dedup }));
  if (q.filas) {
    out.push(box("q_push", ...at(13, -9), "list", "fila push", { size: "md", tone: "sky", status: s.q_push, badges: b.q_push }));
    out.push(box("q_mail", ...at(13, 0), "list", "fila e-mail", { size: "md", tone: "sky", status: s.q_mail, badges: b.q_mail }));
    out.push(box("q_sms", ...at(13, 9), "list", "fila SMS", { size: "md", tone: "sky", status: s.q_sms, badges: b.q_sms }));
  }
  if (q.workers) {
    out.push(box("w_push", ...at(19.5, -9), "mail", "worker push", { size: "md", tone: "violet", status: s.w_push, badges: b.w_push }));
    out.push(box("w_mail", ...at(19.5, 0), "mail", "worker e-mail", { size: "md", tone: "violet", status: s.w_mail, badges: b.w_mail }));
    out.push(box("w_sms", ...at(19.5, 9), "mail", "worker SMS", { size: "md", tone: "violet", status: s.w_sms, badges: b.w_sms }));
  }
  if (q.dlq) out.push(box("dlq", ...at(26, 9), "alert", "DLQ", { size: "md", tone: "rose", status: s.dlq, badges: b.dlq }));
  if (q.status) out.push(box("stat", ...at(26, -9), "database", "status de envio", { size: "md", tone: "ember", status: s.stat, badges: b.stat }));
  if (q.camp) {
    out.push(users("camp", ...at(0, 18), 6, "campanha: 10 M de usuários", { status: s.camp }));
    out.push(box("q_camp", ...at(13, 18), "list", "fila de campanha", { size: "md", tone: "zinc", status: s.q_camp, badges: b.q_camp }));
  }
  return out;
}

const NL_CORE: IsoLink[] = [link("prod", "api"), link("api", "prefs"), link("api", "dedup")];
const NL_FILAS: IsoLink[] = [...NL_CORE, link("api", "q_push"), link("api", "q_mail"), link("api", "q_sms")];
const NL_WORK: IsoLink[] = [...NL_FILAS, link("q_push", "w_push"), link("q_mail", "w_mail"), link("q_sms", "w_sms")];

export const notificacoes: SceneDef = {
  title: "Notificações: filas por canal, dedup em duas camadas, retry com jitter e DLQ",
  summary: "Um pipeline de 1 bilhão de notificações por dia: preferências, dedup, uma fila por canal, retry que não vira spam e a campanha que não atrasa o código de login.",
  goals: [
    { text: "Dimensionar o pipeline e separar filas por canal", step: 3 },
    { text: "Deduplicar na entrada e no envio", step: 5 },
    { text: "Tratar falha com backoff, jitter e DLQ", step: 7 },
    { text: "Isolar campanhas das transacionais", step: 8 },
  ],
  steps: [
    // 1
    {
      kind: "contexto",
      nav: "Os números",
      title: "1 bilhão de notificações por dia, 50 mil por segundo no pico",
      body: [
        "O serviço envia push, e-mail, SMS e in-app para **100 milhões de usuários**. São 1 bilhão de notificações por dia: ≈ 12 mil por segundo na média e **50 mil no pico**, com ~1 KB por evento (50 MB/s no pico).",
        "O push precisa sair em **menos de 5 s**; o e-mail pode ser assíncrono. O desafio é orquestração: preferências, spam, provedores lentos e falhas parciais.",
      ],
      metrics: m3(["Média", "12 mil/s"], ["Pico", "50 mil/s", "warn"], ["Push (meta)", "< 5 s", "ok"]),
      focus: ["prod", "api"],
      stage: {
        mode: "iso",
        entities: notif({ b: { api: [badge("50 mil/s no pico", "warn")] } }),
        links: [link("prod", "api")],
        flows: [flow("prod", "api", 3)],
      },
    },
    // 2
    {
      kind: "conceito",
      nav: "O pipeline",
      title: "A API valida, consulta preferências e deduplica antes de enfileirar",
      body: [
        "A API valida o payload e a chave de idempotência, consulta as **preferências** do usuário (canais ligados, horário de silêncio; cache curto mais banco) e passa pelo **dedup** no Redis antes de publicar na fila.",
        "O limite por usuário e canal (token bucket) também entra aqui, para uma conta não receber 40 pushes seguidos. Preferências toleram consistência eventual.",
      ],
      metrics: m3(["Preferências", "cache + BD"], ["Dedup", "Redis com TTL"], ["Rate limit", "por usuário e canal"]),
      focus: ["api", "prefs", "dedup"],
      stage: {
        mode: "iso",
        entities: notif({ prefs: true, dedup: true, s: { prefs: "new", dedup: "new" } }),
        links: NL_CORE,
        flows: [flow("prod", "api", 2), flow("api", "prefs", 1), flow("api", "dedup", 1)],
      },
    },
    // 3
    {
      kind: "solucao",
      nav: "Fila por canal",
      title: "Uma fila por canal isola o provedor lento",
      body: [
        "Cada canal tem a sua fila e os seus workers: push, e-mail e SMS. Se a operadora de SMS ficar lenta, só a fila de SMS cresce; o push segue dentro dos 5 s.",
        "Cada worker renderiza o template versionado e chama o provedor **com timeout**. Notificações transacionais (código de login) ficam em filas de prioridade própria.",
      ],
      metrics: m3(["Filas", "push, e-mail, SMS"], ["Provedor lento", "só o SMS sofre", "ok"], ["Chamada ao provedor", "com timeout"]),
      focus: ["api", "q_push", "q_sms", "w_sms"],
      stage: {
        mode: "iso",
        entities: notif({
          prefs: true,
          dedup: true,
          filas: true,
          workers: true,
          s: { q_push: "new", q_mail: "new", q_sms: "warn", w_push: "ok", w_mail: "ok", w_sms: "warn" },
          b: { q_sms: [badge("crescendo", "warn")] },
        }),
        links: NL_WORK,
        flows: [flow("api", "q_push", 2), flow("api", "q_mail", 1), flow("api", "q_sms", 1), flow("q_push", "w_push", 2, { kind: "data" })],
      },
    },
    // 4
    {
      kind: "conceito",
      nav: "Dedup na entrada",
      title: "Primeira camada: a chave do produtor descarta repetições",
      body: [
        "O produtor manda uma `idempotencyKey`, como `pedido-123:saiu-para-entrega`. A API faz `SET key NX EX 86400` no Redis: a primeira vez passa, e as repetições dentro do TTL são descartadas.",
        "Isso cobre retry de HTTP do produtor e reprocessamento de eventos do Kafka. Não cobre o que acontece depois da fila, entre o worker e o provedor.",
      ],
      metrics: m3(["Comando", "SET NX EX 86400"], ["1ª vez", "aceita", "ok"], ["Repetição", "descartada", "warn"]),
      focus: ["prod", "api", "dedup"],
      stage: {
        mode: "iso",
        entities: notif({
          prefs: true,
          dedup: true,
          filas: true,
          s: { dedup: "hi", prod: "ok" },
          b: { dedup: [badge("pedido-123:saiu-para-entrega", "info")] },
        }),
        links: NL_FILAS,
        flows: [flow("prod", "api", 2), flow("api", "dedup", 1)],
      },
    },
    // 5
    {
      kind: "conceito",
      nav: "Dedup no envio",
      title: "Segunda camada: gravar ENVIADO antes de confirmar a fila",
      body: [
        "**Exactly-once não existe** entre o sistema e a Apple, o Google ou a operadora. O worker grava `ENVIADO` por `(notificacaoId, canal)` **antes** de confirmar a mensagem da fila.",
        "Se o worker morrer depois de chamar o provedor e antes de gravar, a mensagem volta e o usuário pode receber duas vezes. A janela é pequena e aceita: o desenho é *at-least-once* com duas camadas de dedup.",
      ],
      callout: { kind: "atencao", text: "O que existe é at-least-once mais dedup. Prometer exactly-once com provedor externo é erro de entrevista." },
      metrics: m3(["Entrega", "at-least-once"], ["Dedup no envio", "(notificacaoId, canal)"], ["Janela de duplicata", "pequena, aceita", "warn"]),
      focus: ["w_push", "stat", "q_push"],
      stage: {
        mode: "iso",
        entities: notif({
          filas: true,
          workers: true,
          status: true,
          prefs: true,
          dedup: true,
          s: { w_push: "hi", stat: "new" },
          b: { stat: [badge("ENVIADO antes do ack", "ok")] },
        }),
        links: [...NL_WORK, link("w_push", "stat")],
        flows: [flow("q_push", "w_push", 1, { kind: "data" }), flow("w_push", "stat", 2, { kind: "data" })],
      },
    },
    // 6
    {
      kind: "problema",
      nav: "Provedor falha",
      title: "O provedor responde 503 e um token de push já foi invalidado",
      body: [
        "O worker de push recebe timeouts e 5xx do APNs ou do FCM: falha **transitória**. Outro usuário tem um token que o provedor responde como `Unregistered`: falha **permanente**.",
        "Tentar de novo um erro permanente queima cota e pode bloquear a conta no provedor. Tentar de novo um erro transitório sem cuidado faz mil workers voltarem juntos e derrubarem o provedor outra vez.",
      ],
      metrics: m3(["503 / timeout", "transitório", "warn"], ["Unregistered", "permanente", "bad"], ["Retry cego", "queima cota", "bad"]),
      focus: ["w_push", "q_push", "dlq"],
      stage: {
        mode: "iso",
        entities: notif({
          filas: true,
          workers: true,
          status: true,
          dlq: true,
          prefs: true,
          dedup: true,
          s: { w_push: "bad", q_push: "warn" },
          b: { w_push: [badge("503 e Unregistered", "bad")] },
        }),
        links: [...NL_WORK, link("w_push", "stat"), link("w_push", "dlq")],
        flows: [flow("q_push", "w_push", 3, { kind: "bad" })],
      },
    },
    // 7
    {
      kind: "solucao",
      nav: "Backoff e DLQ",
      title: "Retry com jitter, prazo de validade e DLQ para o resto",
      body: [
        "Erro transitório volta com **backoff exponencial e jitter**: espera aleatória entre 0 e `min(teto, base × 2^tentativa)` (full jitter). Erro permanente apaga o token e não tenta mais.",
        "Cada tipo tem um `expiraEm`: “seu entregador chegou” com 40 minutos de atraso é pior que nada. Esgotadas as tentativas ou vencido o prazo, a mensagem vai para a **DLQ**, sem envio, e fica para análise. Se o push falhou de vez em um código de login, o fallback é o SMS.",
      ],
      metrics: m3(["Espera", "0 a min(teto, base × 2^n)"], ["Erro permanente", "apaga o token", "ok"], ["Esgotou ou venceu", "DLQ", "ok"]),
      focus: ["w_push", "q_push", "dlq"],
      stage: {
        mode: "iso",
        entities: notif({
          filas: true,
          workers: true,
          status: true,
          dlq: true,
          prefs: true,
          dedup: true,
          s: { w_push: "ok", q_push: "ok", dlq: "hi" },
          b: { q_push: [badge("volta com jitter", "info")], dlq: [badge("vencidas e esgotadas", "warn")] },
        }),
        links: [...NL_WORK, link("w_push", "stat"), link("w_push", "dlq")],
        flows: [flow("w_push", "q_push", 1, { kind: "data", label: "retry" }), flow("w_push", "dlq", 1, { kind: "bad" })],
      },
    },
    // 8
    {
      kind: "tradeoff",
      nav: "Campanha 10 M",
      title: "A campanha de 10 milhões não pode atrasar um código de login",
      body: [
        "Uma campanha disparada de uma vez enche a fila e estoura as cotas do APNs e do FCM. Ela vai para uma **fila de prioridade separada**, quebrada em lotes e limitada pelo rate limit do provedor.",
        "Enviar às 10h de cada fuso espalha a carga naturalmente. O ganho é a latência das transacionais; o custo é que a campanha leva horas, e isso é aceito de propósito.",
      ],
      changes: ["+ campanha (10 M de usuários)", "+ fila de campanha, separada e com limite", "Transacionais seguem na fila de push"],
      metrics: m3(["Campanha", "em lotes, limitada", "warn"], ["Código de login", "fila própria", "ok"], ["Envio", "10h por fuso"]),
      focus: ["camp", "q_camp", "q_push", "w_push"],
      stage: {
        mode: "iso",
        entities: notif({
          prefs: true,
          dedup: true,
          filas: true,
          workers: true,
          camp: true,
          s: { q_camp: "new", q_push: "ok" },
          b: { q_push: [badge("transacional: prioridade", "ok")], q_camp: [badge("throttled", "warn")] },
        }),
        links: [...NL_WORK, link("camp", "api"), link("api", "q_camp", { style: "dashed" }), link("q_camp", "w_push", { style: "dashed" })],
        flows: [flow("camp", "q_camp", 1, { via: ["api"], kind: "heavy" }), flow("q_push", "w_push", 2, { kind: "data" })],
      },
    },
    // 9
    {
      kind: "resumo",
      nav: "Resumo",
      title: "At-least-once, dedup em camadas e falha com final",
      body: [
        "API com preferências e rate limit, **dedup na entrada** (chave do produtor) e **no envio** (`ENVIADO` antes do ack), uma fila por canal com prioridade para transacionais, retry com backoff e jitter e DLQ para o que vence ou esgota.",
        "Observabilidade: tamanho de cada fila, taxa de erro por provedor, idade da mensagem mais antiga e volume na DLQ. Campanhas vão agendadas e limitadas.",
      ],
      changes: ["Diagrama completo, sem animação", "Filas, workers, status e DLQ"],
      metrics: m3(["Entrega", "at-least-once"], ["Dedup", "entrada e envio", "ok"], ["Falha", "retry + DLQ", "ok"]),
      stage: {
        mode: "iso",
        entities: notif({
          prefs: true,
          dedup: true,
          filas: true,
          workers: true,
          status: true,
          dlq: true,
          s: { prod: "ok", api: "ok", prefs: "ok", dedup: "ok", q_push: "ok", q_mail: "ok", q_sms: "ok", w_push: "ok", w_mail: "ok", w_sms: "ok", stat: "ok", dlq: "ok" },
        }),
        links: [...NL_WORK, link("w_push", "stat"), link("w_push", "dlq")],
      },
    },
  ],
};

// =====================================================================================
// Helpers de sequência
// =====================================================================================

type SeqStage = Extract<SceneStep["stage"], { mode: "sequence" }>;
const seqOf = (lanes: SeqLane[], messages: SeqMessage[], extra: Partial<SeqStage> = {}): SceneStep["stage"] => ({ mode: "sequence", lanes, messages, ...extra });
const note = (lane: string, at: number, text: string, tone: SeqNote["tone"] = "info"): SeqNote => ({ lane, at, text, tone });

// =====================================================================================
// Cena: pagamentos e idempotência (sequência, sem terminal)
// =====================================================================================

const LP: SeqLane[] = [
  { id: "app", label: "App do cliente", icon: "user", tone: "mana" },
  { id: "api", label: "API de pagamentos", icon: "cog", tone: "arcane" },
  { id: "adq", label: "Adquirente", icon: "server", tone: "rose" },
  { id: "db", label: "Chaves (BD)", icon: "database", tone: "ember" },
];

export const pagamentosEIdempotencia: SceneDef = {
  title: "Pagamentos: timeout no meio da cobrança e Idempotency-Key",
  summary: "Acompanhe um pagamento cujo retorno se perde: o retry cego cobra duas vezes, e a chave de idempotência devolve o mesmo resultado sem tocar no adquirente.",
  goals: [
    { text: "Ver por que timeout não é falha", step: 2 },
    { text: "Enxergar a cobrança duplicada do retry cego", step: 3 },
    { text: "Gravar a chave antes de chamar o adquirente", step: 4 },
    { text: "Devolver o mesmo resultado no retry", step: 6 },
  ],
  steps: [
    // 1
    {
      kind: "contexto",
      nav: "Caminho feliz",
      title: "10 mil pagamentos por segundo e nenhuma cobrança duplicada",
      body: [
        "O sistema de pagamentos chega a **10 mil pagamentos por segundo** no pico, com autorização em menos de 2 s no p99. Todo pagamento passa pela API, que chama o adquirente e devolve o resultado.",
        "No caminho feliz, tudo funciona. O requisito inegociável é o efeito financeiro **exactly-once**: o cliente nunca paga duas vezes, mesmo com falhas parciais.",
      ],
      metrics: m3(["Pico", "10 mil/s"], ["Autorização (p99)", "< 2 s", "ok"], ["Cobrança duplicada", "inaceitável", "bad"]),
      stage: seqOf(LP, [
        { id: "h1", from: "app", to: "api", at: 0, label: "POST /pagamentos R$ 120,00" },
        { id: "h2", from: "api", to: "adq", at: 1, label: "autoriza R$ 120,00" },
        { id: "h3", from: "adq", to: "api", at: 2, label: "aprovado", tone: "ok" },
        { id: "h4", from: "api", to: "app", at: 3, label: "201: pago", tone: "ok" },
      ], { laneState: { db: { text: "sem uso ainda", tone: "warn" } } }),
    },
    // 2
    {
      kind: "problema",
      nav: "Timeout",
      title: "O adquirente cobra, mas a resposta se perde",
      body: [
        "O adquirente aprova e cobra, só que a resposta não chega: o timeout estoura na API. Para a API, o resultado é **desconhecido**; para o cliente, o pagamento deu erro.",
        "Timeout **não** é falha. O dinheiro pode ter saído mesmo sem confirmação, e tratar o silêncio como recusa é o primeiro passo para cobrar duas vezes.",
      ],
      callout: { kind: "atencao", text: "Timeout significa “não sei”. Nunca assuma que o adquirente não processou." },
      metrics: m3(["Cobrança no adquirente", "feita", "warn"], ["Resposta à API", "perdida", "bad"], ["Estado conhecido", "nenhum", "bad"]),
      stage: seqOf(LP, [
        { id: "t1", from: "app", to: "api", at: 0, label: "POST /pagamentos R$ 120,00" },
        { id: "t2", from: "api", to: "adq", at: 1, label: "autoriza R$ 120,00" },
        { id: "t3", from: "adq", to: "api", at: 3, label: "aprovado", tone: "ok", lost: true },
        { id: "t4", from: "api", to: "app", at: 6, label: "erro: timeout", tone: "bad" },
      ], {
        notes: [note("adq", 2, "cobrou R$ 120,00", "warn"), note("api", 5, "timeout: resultado desconhecido", "warn")],
      }),
    },
    // 3
    {
      kind: "problema",
      nav: "Retry cego",
      title: "O app tenta de novo e o cliente paga duas vezes",
      body: [
        "Sem nenhuma chave, o `POST` repetido é um pagamento novo para a API. Ela chama o adquirente outra vez, e o adquirente cobra de novo.",
        "O cliente tinha **uma** compra e agora tem **duas** cobranças de R$ 120,00. Retry é correto na rede; sem idempotência, é incorreto no dinheiro.",
      ],
      metrics: m3(["Compras", 1], ["Cobranças", 2, "bad"], ["Valor cobrado", "R$ 240,00", "bad"]),
      stage: seqOf(LP, [
        { id: "t4", from: "api", to: "app", at: 0, label: "erro: timeout", tone: "bad" },
        { id: "r1", from: "app", to: "api", at: 2, label: "POST /pagamentos (retry)" },
        { id: "r2", from: "api", to: "adq", at: 3, label: "autoriza R$ 120,00" },
        { id: "r3", from: "adq", to: "api", at: 4, label: "aprovado (2ª cobrança)", tone: "bad" },
        { id: "r4", from: "api", to: "app", at: 5, label: "201: pago", tone: "ok" },
      ], { notes: [note("adq", 6, "R$ 240,00 cobrados", "bad")] }),
    },
    // 4
    {
      kind: "solucao",
      nav: "Gravar a chave",
      title: "Idempotency-Key: a chave é gravada antes de chamar o adquirente",
      body: [
        "O cliente gera um UUID e o envia em `Idempotency-Key`. A API grava a chave **antes** de chamar o adquirente, em estado `PENDENTE`, com chave única por cliente e o hash do payload (Redis na frente, unique no banco).",
        "Quem chega primeiro cria a chave e processa; os demais encontram a chave já registrada. É a mesma operação lógica, identificada por quem a iniciou.",
      ],
      metrics: m3(["Chave", "gravada antes", "ok"], ["Estado inicial", "PENDENTE"], ["Unicidade", "cliente + chave", "ok"]),
      stage: seqOf(LP, [
        { id: "k1", from: "app", to: "api", at: 0, label: "POST /pagamentos R$ 120,00", detail: "Idempotency-Key: k-81" },
        { id: "k2", from: "api", to: "db", at: 2, label: "INSERT chave k-81 PENDENTE", detail: "unique (cliente, chave) + hash do corpo" },
        { id: "k3", from: "db", to: "api", at: 4, label: "criada: primeira vez", tone: "ok" },
        { id: "k4", from: "api", to: "adq", at: 5, label: "autoriza R$ 120,00 (ref. k-81)" },
      ], { notes: [note("db", 3, "grava antes de chamar o adquirente", "ok")] }),
    },
    // 5
    {
      kind: "solucao",
      nav: "Consultar status",
      title: "Depois do timeout, consulta o status em vez de repetir",
      body: [
        "Com a chave `PENDENTE` e um timeout, a API **consulta o status** da cobrança no adquirente, pela referência `k-81`, antes de qualquer retry cego. A resposta diz que ela foi aprovada.",
        "A API grava o resultado na chave (`APROVADO` mais a resposta) e responde ao cliente. Se o adquirente disser “não existe”, aí sim é seguro tentar de novo com a mesma referência.",
      ],
      metrics: m3(["Após timeout", "consulta status", "ok"], ["Adquirente", "aprovada"], ["Chave", "APROVADO", "ok"]),
      stage: seqOf(LP, [
        { id: "s1", from: "api", to: "adq", at: 0, label: "autoriza R$ 120,00 (ref. k-81)" },
        { id: "s2", from: "adq", to: "api", at: 1, label: "aprovado", tone: "ok", lost: true },
        { id: "s3", from: "api", to: "adq", at: 4, label: "consulta status de k-81" },
        { id: "s4", from: "adq", to: "api", at: 5, label: "aprovada", tone: "ok" },
        { id: "s5", from: "api", to: "db", at: 6, label: "grava APROVADO + resposta" },
        { id: "s6", from: "api", to: "app", at: 8, label: "201: pago", tone: "ok" },
      ], { notes: [note("api", 2, "timeout: continua PENDENTE", "warn")] }),
    },
    // 6
    {
      kind: "conceito",
      nav: "Mesmo resultado",
      title: "O retry com a mesma chave devolve a mesma resposta",
      body: [
        "Se o app reenviar o `POST` com `Idempotency-Key: k-81`, a API acha a chave já `APROVADO` e devolve **a mesma resposta guardada**, com o mesmo id de pagamento. O adquirente não é chamado.",
        "O retry deixa de ser perigoso: pode ser repetido quantas vezes a rede exigir, e o efeito financeiro continua um só.",
      ],
      callout: { kind: "chave", text: "Mesma chave, mesma operação, mesma resposta. O retry é seguro porque a repetição não executa de novo." },
      metrics: m3(["Cobranças", 1, "ok"], ["Chamadas ao adquirente", 0, "ok"], ["Resposta", "a mesma"]),
      stage: seqOf(LP, [
        { id: "i1", from: "app", to: "api", at: 0, label: "POST (retry)", detail: "Idempotency-Key: k-81" },
        { id: "i2", from: "api", to: "db", at: 2, label: "busca chave k-81" },
        { id: "i3", from: "db", to: "api", at: 3, label: "APROVADO + resposta guardada", tone: "ok" },
        { id: "i4", from: "api", to: "app", at: 4, label: "201: mesmo pagamento (pgto_81)", tone: "ok" },
      ], { notes: [note("adq", 5, "não é chamado", "ok")] }),
    },
    // 7
    {
      kind: "conceito",
      nav: "Corpo diferente",
      title: "Mesma chave com corpo diferente é conflito",
      body: [
        "Reusar `k-81` com **outro valor** (R$ 150,00) não é um retry: é um erro do cliente. O hash do payload não bate com o gravado, e a API responde `409 Conflict`, sem processar nada.",
        "Um retry que chega enquanto a primeira requisição ainda está `PENDENTE` também não deve executar de novo: espera o resultado ou responde que a operação está em andamento.",
      ],
      metrics: m3(["Corpo igual", "mesma resposta", "ok"], ["Corpo diferente", "409", "warn"], ["Ainda PENDENTE", "não reexecuta"]),
      stage: seqOf(LP, [
        { id: "c1", from: "app", to: "api", at: 0, label: "POST k-81 com R$ 150,00" },
        { id: "c2", from: "api", to: "db", at: 1, label: "busca chave k-81" },
        { id: "c3", from: "db", to: "api", at: 2, label: "hash do corpo difere", tone: "bad" },
        { id: "c4", from: "api", to: "app", at: 3, label: "409 Conflict", tone: "bad" },
      ], { notes: [note("adq", 4, "não é chamado", "ok")] }),
    },
    // 8
    {
      kind: "conceito",
      nav: "TTL e webhook",
      title: "A chave tem prazo, o webhook tem dedup e a conciliação fecha a conta",
      body: [
        "A chave é guardada por um **TTL** (24 h é um valor comum, ilustrativo aqui): depois dele, o mesmo UUID passa a valer como pagamento novo. Por isso o app não reutiliza chaves.",
        "O adquirente também avisa por **webhook**: a API verifica a assinatura, deduplica por `eventId`, responde 2xx rápido e processa em async. A **conciliação** compara o extrato do adquirente com o ledger e acha o que escapou.",
      ],
      metrics: m3(["TTL da chave", "24 h (ilustrativo)"], ["Webhook", "dedup por eventId", "ok"], ["Conciliação", "extrato × ledger"]),
      stage: seqOf(LP, [
        { id: "w1", from: "adq", to: "api", at: 0, label: "webhook: evento ev-9 aprovado" },
        { id: "w2", from: "api", to: "db", at: 1, label: "ev-9 já visto?" },
        { id: "w3", from: "db", to: "api", at: 2, label: "novo: processa", tone: "ok" },
        { id: "w4", from: "api", to: "adq", at: 3, label: "2xx rápido", tone: "ok" },
      ], { notes: [note("db", 4, "chave k-81 expira após o TTL", "info"), note("adq", 6, "conciliação: extrato × ledger", "info")] }),
    },
    // 9
    {
      kind: "resumo",
      nav: "Resumo",
      title: "Chave antes, consulta depois do timeout, mesma resposta no retry",
      body: [
        "A chave é gravada antes da chamada ao adquirente. Timeout vira consulta de status, nunca retry cego. O retry com a mesma chave devolve o resultado guardado; corpo diferente dá `409`. O estado do pagamento segue uma máquina (`CRIADO → AUTORIZANDO → APROVADO → CAPTURADO → LIQUIDADO`) e o ledger é imutável, com correção por estorno.",
        "Consistência forte no pagamento, eventual em notificações e relatórios.",
      ],
      changes: ["Diagrama final do fluxo com chave", "Gravação, adquirente e resposta"],
      metrics: m3(["Cobranças", 1, "ok"], ["Retry", "seguro", "ok"], ["Auditoria", "ledger imutável"]),
      stage: seqOf(LP, [
        { id: "z1", from: "app", to: "api", at: 0, label: "POST + Idempotency-Key" },
        { id: "z2", from: "api", to: "db", at: 1, label: "grava PENDENTE" },
        { id: "z3", from: "api", to: "adq", at: 2, label: "autoriza (ref. da chave)" },
        { id: "z4", from: "adq", to: "api", at: 3, label: "aprovado ou status", tone: "ok" },
        { id: "z5", from: "api", to: "db", at: 4, label: "grava resultado" },
        { id: "z6", from: "api", to: "app", at: 5, label: "mesma resposta em qualquer retry", tone: "ok" },
      ]),
    },
  ],
};

// =====================================================================================
// Cena: Airbnb, reservas (sequência, sem terminal)
// =====================================================================================

const LA: SeqLane[] = [
  { id: "ana", label: "Ana", icon: "user", tone: "mana" },
  { id: "beto", label: "Beto", icon: "user", tone: "violet" },
  { id: "booking", label: "Serviço de reservas", icon: "cog", tone: "arcane" },
  { id: "pg", label: "Postgres", icon: "database", tone: "ember" },
  { id: "pay", label: "Pagamento", icon: "key", tone: "rose" },
];

export const airbnbReservas: SceneDef = {
  title: "Airbnb: dois hóspedes, mesma noite, e a restrição do banco decidindo",
  summary: "Como evitar double booking sem travar a busca: a garantia mora numa restrição do Postgres, o pagamento lento vira reserva pendente com expiração e o retry é idempotente.",
  goals: [
    { text: "Separar busca eventual de reserva forte", step: 1 },
    { text: "Ver a corrida do SELECT seguido de INSERT", step: 2 },
    { text: "Deixar o banco escolher quem reserva", step: 3 },
    { text: "Usar reserva pendente com expiração", step: 5 },
  ],
  steps: [
    // 1
    {
      kind: "contexto",
      nav: "Busca e reserva",
      title: "A busca é eventual, a reserva é forte",
      body: [
        "A busca consulta um índice e um bitmap de disponibilidade em memória: 8 milhões de anúncios × 365 noites são ≈ 2,9 bilhões de linhas, mas só **≈ 370 MB** como bitmaps. O índice pode atrasar segundos, e tudo bem.",
        "Ana e Beto veem as noites de 12 a 15 de janeiro livres e clicam em reservar quase juntos. A reserva consulta a **fonte da verdade**, o Postgres, e é ali que o conflito precisa ser resolvido.",
      ],
      metrics: m3(["Anúncios", "8 milhões"], ["Bitmap de disponibilidade", "≈ 370 MB"], ["Busca (p99)", "< 500 ms", "ok"]),
      stage: seqOf(LA, [
        { id: "b1", from: "ana", to: "booking", at: 0, label: "POST /reservas 12–15 jan" },
        { id: "b2", from: "beto", to: "booking", at: 1, label: "POST /reservas 12–15 jan" },
      ], { laneState: { ana: { text: "viu: livre", tone: "info" }, beto: { text: "viu: livre", tone: "info" } } }),
    },
    // 2
    {
      kind: "problema",
      nav: "Corrida",
      title: "SELECT para conferir e INSERT para gravar: os dois passam",
      body: [
        "O serviço confere se as noites estão livres e, se estiverem, grava. Entre o `SELECT` de Ana e o `INSERT` dela, o `SELECT` de Beto também vê as noites livres.",
        "Os dois gravam: **duas reservas para as mesmas noites**. Conferir na aplicação e gravar depois é uma condição de corrida, e a janela é uma ida e volta de rede.",
      ],
      callout: { kind: "atencao", text: "Um SELECT antes do INSERT não garante nada: a garantia precisa estar numa restrição do banco." },
      metrics: m3(["Noites livres no SELECT", "para os dois", "warn"], ["Reservas gravadas", 2, "bad"], ["Double booking", "sim", "bad"]),
      stage: seqOf(LA, [
        { id: "s1", from: "booking", to: "pg", at: 0, label: "SELECT livre? (Ana)" },
        { id: "s2", from: "booking", to: "pg", at: 1, label: "SELECT livre? (Beto)" },
        { id: "s3", from: "pg", to: "booking", at: 2, label: "livre", tone: "ok" },
        { id: "s4", from: "pg", to: "booking", at: 3, label: "livre", tone: "ok" },
        { id: "s5", from: "booking", to: "pg", at: 5, label: "INSERT reserva (Ana)" },
        { id: "s6", from: "booking", to: "pg", at: 6, label: "INSERT reserva (Beto)" },
      ], { notes: [note("pg", 7, "duas reservas, as mesmas noites", "bad")] }),
    },
    // 3
    {
      kind: "solucao",
      nav: "Restrição do banco",
      title: "A restrição no banco escolhe quem fica com as noites",
      body: [
        "Com chave única por noite, o `INSERT` de Ana passa e o de Beto viola a restrição (SQLSTATE `23505`). O banco serializa as escritas: quem chega segundo, falha, sem janela de corrida.",
        "O serviço traduz a violação em conflito de negócio: **409, datas indisponíveis**, e não um erro 500. Ana recebe a reserva criada.",
      ],
      callout: { kind: "chave", text: "A garantia de zero double booking mora no banco, não na aplicação." },
      metrics: m3(["INSERT de Ana", "ok", "ok"], ["INSERT de Beto", "23505", "bad"], ["Resposta a Beto", "409"]),
      stage: seqOf(LA, [
        { id: "u1", from: "booking", to: "pg", at: 0, label: "INSERT noites 12, 13, 14 (Ana)" },
        { id: "u2", from: "booking", to: "pg", at: 1, label: "INSERT noites 12, 13, 14 (Beto)" },
        { id: "u3", from: "pg", to: "booking", at: 2, label: "ok", tone: "ok" },
        { id: "u4", from: "pg", to: "booking", at: 3, label: "23505: violação", tone: "bad" },
        { id: "u5", from: "booking", to: "beto", at: 4, label: "409: datas indisponíveis", tone: "bad" },
        { id: "u6", from: "booking", to: "ana", at: 5, label: "reserva criada", tone: "ok" },
      ], { notes: [note("pg", 6, "quem chega segundo, falha", "info")] }),
    },
    // 4
    {
      kind: "tradeoff",
      nav: "Duas restrições",
      title: "Uma linha por noite ou um intervalo com EXCLUDE",
      body: [
        "**Uma linha por noite:** tabela `noite_reservada` com `PRIMARY KEY (anuncio_id, noite)`. Simples e portátil, mas uma estadia de 30 noites são 30 linhas na mesma transação.",
        "**Intervalo:** `EXCLUDE USING gist (anuncio_id WITH =, daterange(checkin, checkout) WITH &&) WHERE (status IN ('PENDENTE', 'CONFIRMADA'))`, com a extensão `btree_gist`. Uma linha por reserva; o intervalo é semiaberto, então o checkout de um hóspede não colide com o checkin do próximo.",
      ],
      changes: ["Opção 1: PK por noite", "Opção 2: EXCLUDE com daterange"],
      metrics: m3(["Opção 1", "PK (anuncio, noite)"], ["Opção 2", "EXCLUDE gist + daterange"], ["Checkout", "não é noite", "ok"]),
      stage: seqOf(LA, [
        { id: "o1", from: "booking", to: "pg", at: 0, label: "INSERT noite_reservada (anuncio, noite)" },
        { id: "o2", from: "booking", to: "pg", at: 3, label: "INSERT reserva (checkin, checkout)" },
      ], { notes: [note("pg", 1, "PK por noite: 3 linhas", "info"), note("pg", 4, "EXCLUDE gist + daterange: 1 linha", "info")] }),
    },
    // 5
    {
      kind: "solucao",
      nav: "Hold pendente",
      title: "O pagamento demora: a reserva nasce PENDENTE e já ocupa as noites",
      body: [
        "A autorização do pagamento leva segundos e pode falhar. A reserva é criada como `PENDENTE`, com `expira_em = agora + 10 min` (valor da aula), e **já ocupa as noites**.",
        "Enquanto o hold existe, Beto não consegue as mesmas datas: recebe `409`. É a mesma ideia de lease do matching do Uber: reservar com prazo.",
      ],
      metrics: m3(["Estado", "PENDENTE", "warn"], ["Hold", "10 min"], ["Beto", "409 enquanto durar", "warn"]),
      stage: seqOf(LA, [
        { id: "p1", from: "ana", to: "booking", at: 0, label: "POST /reservas 12–15 jan" },
        { id: "p2", from: "booking", to: "pg", at: 1, label: "INSERT reserva PENDENTE", detail: "expira_em = agora + 10 min" },
        { id: "p3", from: "booking", to: "pay", at: 3, label: "autoriza o pagamento" },
        { id: "p4", from: "beto", to: "booking", at: 5, label: "POST mesmas noites" },
        { id: "p5", from: "booking", to: "beto", at: 6, label: "409: indisponível (hold)", tone: "bad" },
      ], { notes: [note("pay", 4, "leva ≈ 20 s", "warn")] }),
    },
    // 6
    {
      kind: "solucao",
      nav: "Confirmar",
      title: "O pagamento confirma e a reserva vira CONFIRMADA",
      body: [
        "Com a autorização aprovada, o serviço atualiza a reserva para `CONFIRMADA`. As noites já eram dela; mudou só o estado, e o hold deixa de expirar.",
        "A **captura** do pagamento acontece só depois da confirmação da reserva. Assim, uma falha entre os dois passos não cobra um hóspede sem estadia.",
      ],
      metrics: m3(["Estado", "CONFIRMADA", "ok"], ["Pagamento", "autorizado, depois capturado"], ["Noites", "da Ana", "ok"]),
      stage: seqOf(LA, [
        { id: "c1", from: "pay", to: "booking", at: 0, label: "autorização aprovada", tone: "ok" },
        { id: "c2", from: "booking", to: "pg", at: 1, label: "UPDATE reserva CONFIRMADA" },
        { id: "c3", from: "booking", to: "pay", at: 2, label: "captura o pagamento" },
        { id: "c4", from: "booking", to: "ana", at: 3, label: "reserva confirmada", tone: "ok" },
      ], { notes: [note("pg", 4, "outbox atualiza a busca e avisa o anfitrião", "info")] }),
    },
    // 7
    {
      kind: "solucao",
      nav: "Hold expira",
      title: "Se o pagamento não chega, o job libera as noites",
      body: [
        "Se o pagamento falha ou Ana abandona, um job marca como `EXPIRADA` as reservas `PENDENTE` com `expira_em` vencido. Como a restrição vale só para `PENDENTE` e `CONFIRMADA`, as noites voltam a ficar livres.",
        "Beto tenta de novo e passa. O job precisa ser **idempotente e observável**: noites presas sem reserva são um defeito silencioso.",
      ],
      metrics: m3(["Estado", "EXPIRADA", "warn"], ["Noites", "liberadas", "ok"], ["Job", "idempotente"]),
      stage: seqOf(LA, [
        { id: "e1", from: "booking", to: "booking", at: 0, label: "job: PENDENTE vencidas" },
        { id: "e2", from: "booking", to: "pg", at: 1, label: "UPDATE EXPIRADA (expira_em < agora)" },
        { id: "e3", from: "beto", to: "booking", at: 4, label: "POST mesmas noites" },
        { id: "e4", from: "booking", to: "pg", at: 5, label: "INSERT reserva PENDENTE" },
        { id: "e5", from: "pg", to: "booking", at: 6, label: "ok", tone: "ok" },
        { id: "e6", from: "booking", to: "beto", at: 7, label: "reserva criada", tone: "ok" },
      ], { notes: [note("pg", 2, "EXPIRADA sai da restrição", "ok")] }),
    },
    // 8
    {
      kind: "conceito",
      nav: "Idempotência",
      title: "O app reenvia o POST, e a mesma reserva volta",
      body: [
        "A rede cai depois de o serviço criar a reserva, e o app reenvia o `POST /reservas` com a mesma `Idempotency-Key`. Com chave única no banco, o serviço devolve a **mesma reserva**.",
        "Sem a chave, o retry bateria na própria restrição e Ana ouviria “datas indisponíveis” sobre uma reserva que é dela.",
      ],
      metrics: m3(["Retry", "mesma reserva", "ok"], ["Sem chave", "409 enganoso", "warn"], ["Preço", "congelado na cotação"]),
      stage: seqOf(LA, [
        { id: "d1", from: "ana", to: "booking", at: 0, label: "POST /reservas", detail: "Idempotency-Key: r-81" },
        { id: "d2", from: "ana", to: "booking", at: 2, label: "POST (retry), mesma chave" },
        { id: "d3", from: "booking", to: "pg", at: 3, label: "busca a chave r-81" },
        { id: "d4", from: "pg", to: "booking", at: 4, label: "reserva r-81 já criada", tone: "ok" },
        { id: "d5", from: "booking", to: "ana", at: 5, label: "mesma reserva r-81", tone: "ok" },
      ]),
    },
    // 9
    {
      kind: "resumo",
      nav: "Resumo",
      title: "Busca eventual, reserva no banco, hold com prazo",
      body: [
        "A **busca** é eventual (índice mais bitmap). A **reserva** é forte: restrição de exclusão ou unique por noite no Postgres, `PENDENTE` com expiração enquanto o pagamento anda, e `Idempotency-Key` na criação.",
        "O banco é particionado por `anuncio_id`: a escrita toca um anúncio só, numa transação em um shard, sem transação distribuída. A taxa de “indisponível” na reserva é o SLI que mostra o atraso do índice.",
      ],
      changes: ["Diagrama final da reserva", "Banco decide, hold expira, retry é idempotente"],
      metrics: m3(["Double booking", 0, "ok"], ["Partição", "por anuncio_id"], ["SLI", "taxa de indisponível"]),
      stage: seqOf(LA, [
        { id: "f1", from: "ana", to: "booking", at: 0, label: "POST + Idempotency-Key" },
        { id: "f2", from: "booking", to: "pg", at: 1, label: "INSERT PENDENTE (restrição)" },
        { id: "f3", from: "booking", to: "pay", at: 2, label: "autoriza" },
        { id: "f4", from: "pay", to: "booking", at: 3, label: "aprovado", tone: "ok" },
        { id: "f5", from: "booking", to: "pg", at: 4, label: "CONFIRMADA" },
        { id: "f6", from: "booking", to: "ana", at: 5, label: "reserva confirmada", tone: "ok" },
      ], { notes: [note("pg", 6, "shard por anuncio_id", "info")] }),
    },
  ],
};
