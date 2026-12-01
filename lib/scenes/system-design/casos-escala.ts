/**
 * Cenas dos casos de system design em escala (lote SD2), todas isométricas e sem terminal.
 * uberMatchingGeospatial, doordashRastreamento, netflixStreaming e googleSearch.
 * Chaves: system-design-interview/<slug da aula>.
 */
import type { Badge, IsoEntity, IsoLink, Metric, SceneDef, Status, Tone } from "../types";
import { box, flow, link, users, zone } from "../kit/common";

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
// Cena: Uber, matching geoespacial
// =====================================================================================

type QU = { pass?: boolean; match?: boolean; lock?: boolean; s?: St; b?: Bd };

/** Pipeline de ingestão e matching. */
function uberPipe(q: QU): IsoEntity[] {
  const s = q.s ?? {};
  const b = q.b ?? {};
  const out: IsoEntity[] = [
    users("mot", ...at(0, -9), 4, "motoristas online", { status: s.mot }),
    box("ing", ...at(6.5, -9), "server", "ingestão", { size: "md", tone: "mana", status: s.ing, badges: b.ing }),
    box("kafka", ...at(13, -9), "list", "Kafka (por região)", { size: "md", tone: "sky", status: s.kafka, badges: b.kafka }),
    box("idx", ...at(19.5, -9), "layers", "índice H3 (memória)", { size: "md", tone: "arcane", status: s.idx, badges: b.idx }),
  ];
  if (q.pass) out.push(users("pass", ...at(0, 9), 1, "passageiro", { status: s.pass }));
  if (q.match) out.push(box("match", ...at(13, 9), "cog", "serviço de matching", { size: "md", tone: "violet", status: s.match, badges: b.match }));
  if (q.lock) out.push(box("lock", ...at(19.5, 9), "lock", "lock do motorista (Redis)", { size: "md", tone: "rose", status: s.lock, badges: b.lock }));
  return out;
}

type QM = {
  ana?: boolean;
  bia?: boolean;
  cells?: Status;
  regions?: boolean;
  hot?: boolean;
  s?: St;
  b?: Bd;
  lockBox?: boolean;
};

/** Mapa de células (quadrados no lugar dos hexágonos) com motoristas e passageiros. */
function uberMap(q: QM): IsoEntity[] {
  const s = q.s ?? {};
  const b = q.b ?? {};
  const out: IsoEntity[] = [];
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      const id = `z${i}${j}`;
      let tone: Tone = "zinc";
      let status: Status | undefined = i === 1 && j === 1 ? q.cells : q.cells;
      let label: string | undefined;
      if (q.regions) {
        tone = i < 2 ? "arcane" : "sky";
        status = undefined;
        if (i === 0 && j === 0) label = "região A";
        if (i === 2 && j === 0) label = "região B";
      }
      if (q.hot && i === 2 && j === 2) {
        status = "warn";
        label = "aeroporto";
      }
      out.push(zone(id, i * 4.5, j * 4.5, 4, 4, { tone, status, label }));
    }
  }
  out.push(box("m1", 2, 2, "user", "M1", { parent: "z11", size: "sm", tone: "ember", status: s.m1, badges: b.m1 }));
  out.push(box("m2", 2, 2, "user", "M2", { parent: "z10", size: "sm", tone: "ember", status: s.m2, badges: b.m2 }));
  out.push(box("m3", 2, 2, "user", "M3", { parent: "z12", size: "sm", tone: "ember", status: s.m3, badges: b.m3 }));
  if (q.ana) out.push(box("ana", 2, 2, "user", "Ana", { parent: "z01", size: "sm", tone: "mana", status: s.ana, badges: b.ana }));
  if (q.bia) out.push(box("bia", 2, 2, "user", "Bia", { parent: "z21", size: "sm", tone: "violet", status: s.bia, badges: b.bia }));
  out.push(box("match", ...at(-17, 13.5), "cog", "matching", { size: "md", tone: "violet", status: s.match, badges: b.match }));
  if (q.lockBox) out.push(box("lock", ...at(17, 13.5), "lock", "lock (Redis)", { size: "md", tone: "rose", status: s.lock, badges: b.lock }));
  return out;
}

export const uberMatchingGeospatial: SceneDef = {
  title: "Uber: células H3, posição em memória e lease do motorista",
  summary: "Do fluxo de 250 mil posições por segundo ao matching: índice por célula, busca na vizinhança e o lock com TTL que impede oferecer o mesmo motorista a duas corridas.",
  goals: [
    { text: "Dimensionar as atualizações de posição", step: 1 },
    { text: "Buscar candidatos por célula H3 e k-ring", step: 4 },
    { text: "Evitar o mesmo motorista em duas corridas", step: 6 },
    { text: "Tratar hotspots e fronteiras de região", step: 8 },
  ],
  steps: [
    // 1
    {
      kind: "contexto",
      nav: "Os números",
      title: "250 mil atualizações de posição por segundo",
      body: [
        "Com **1 milhão de motoristas online** enviando a posição a cada ~4 s, são **250 mil atualizações por segundo**. Com ~100 bytes cada, 25 MB/s de entrada. O pico é de 1 milhão de viagens por hora.",
        "O matching precisa responder em **menos de 2 s no p99**. Um JOIN em banco não chega lá: o caminho é um índice geoespacial em memória, atualizado por streaming.",
      ],
      metrics: m3(["Atualizações", "250 mil/s"], ["Entrada", "25 MB/s"], ["Matching (p99)", "< 2 s", "ok"]),
      focus: ["mot", "ing", "kafka", "idx"],
      stage: {
        mode: "iso",
        entities: uberPipe({ b: { ing: [badge("250 mil/s", "warn")] } }),
        links: [link("mot", "ing"), link("ing", "kafka"), link("kafka", "idx")],
        flows: [flow("mot", "ing", 3), flow("ing", "kafka", 3, { kind: "data" })],
      },
    },
    // 2
    {
      kind: "conceito",
      nav: "Células H3",
      title: "O mapa vira células de tamanho fixo",
      body: [
        "O **H3** divide o mapa em hexágonos de tamanho fixo e dá a cada um um id. Uma posição `(lat, lng)` vira o id da célula onde cai, numa resolução escolhida: a ~8, um hexágono tem ≈ 0,7 km² (valor citado na aula). Aqui os quadrados representam os hexágonos.",
        "Buscar “motoristas perto” deixa de ser um cálculo de distância contra todos: é ler as células. O H3 mantém a distância entre vizinhos constante, o que facilita os anéis de busca.",
      ],
      metrics: m3(["Posição", "(lat, lng) → célula"], ["Resolução ~8", "≈ 0,7 km²"], ["Busca", "ler células", "ok"]),
      focus: ["m1", "ana"],
      stage: {
        mode: "iso",
        entities: uberMap({ ana: true, s: { m1: "hi" }, b: { m1: [badge("célula H3", "info")] } }),
        links: [],
      },
    },
    // 3
    {
      kind: "conceito",
      nav: "Posição a cada 4 s",
      title: "O stream mantém o índice em memória",
      body: [
        "Cada posição passa pela ingestão e pelo Kafka, com **partição por região**. O consumidor atualiza o índice em memória: tira o motorista da célula antiga e o coloca na nova.",
        "O índice é leitura rápida e **reconstruível a partir do stream**: se o nó cai, relê o Kafka. São ~200 bytes por motorista, 1 milhão de motoristas ≈ 200 MB por região lógica, replicado.",
      ],
      metrics: m3(["Índice", "≈ 200 MB por região"], ["Reconstrução", "relendo o Kafka", "ok"], ["Atualização", "a cada ~4 s"]),
      focus: ["kafka", "idx"],
      stage: {
        mode: "iso",
        entities: uberPipe({ s: { idx: "hi" }, b: { idx: [badge("M1: célula A → B", "info")], kafka: [badge("partição por região", "info")] } }),
        links: [link("mot", "ing"), link("ing", "kafka"), link("kafka", "idx")],
        flows: [flow("mot", "ing", 2), flow("ing", "kafka", 2, { kind: "data" }), flow("kafka", "idx", 2, { kind: "data" })],
      },
    },
    // 4
    {
      kind: "conceito",
      nav: "k-ring",
      title: "A busca olha a célula do passageiro e as vizinhas",
      body: [
        "Ana pede uma viagem. O matching converte a posição dela em célula e consulta essa célula mais as vizinhas, o **k-ring**. Motorista na fronteira de uma célula não pode ser perdido: por isso a vizinhança.",
        "Os candidatos (M1, M2 e M3) são ordenados por distância ou ETA. Se faltarem, aumenta-se o k e busca-se de novo.",
      ],
      metrics: m3(["Consulta", "célula + k-ring"], ["Candidatos", 3], ["Ordenação", "distância ou ETA"]),
      focus: ["ana", "m1", "m2", "m3", "match"],
      stage: {
        mode: "iso",
        entities: uberMap({ ana: true, cells: "hi", s: { match: "hi", m1: "ok", m2: "ok", m3: "ok" } }),
        links: [link("ana", "match")],
        flows: [flow("ana", "match", 2)],
      },
    },
    // 5
    {
      kind: "problema",
      nav: "Mesmo motorista",
      title: "Dois passageiros, o mesmo motorista",
      body: [
        "Ana e Bia pedem corridas quase ao mesmo tempo, e o motorista **M1** é o melhor candidato para as duas. Dois processos de matching, lendo o índice sem coordenação, escolhem o mesmo M1.",
        "O resultado é uma oferta para M1 por duas viagens: ele aceita uma e a outra passageira fica esperando por um motorista que não virá. O índice é só leitura; a exclusividade precisa vir de outro lugar.",
      ],
      metrics: m3(["Ofertas ao M1", 2, "bad"], ["Motoristas livres", "só 1 disputado", "warn"], ["Exclusividade", "ninguém garante", "bad"]),
      focus: ["m1", "ana", "bia", "match"],
      stage: {
        mode: "iso",
        entities: uberMap({ ana: true, bia: true, cells: undefined, s: { m1: "bad", match: "warn" }, b: { m1: [badge("2 ofertas", "bad")] } }),
        links: [link("ana", "match"), link("bia", "match"), link("match", "m1")],
        flows: [flow("ana", "match", 1), flow("bia", "match", 1), flow("match", "m1", 3, { kind: "bad" })],
      },
    },
    // 6
    {
      kind: "solucao",
      nav: "Lock com TTL",
      title: "Lock por motorista: quem pega primeiro fica com ele",
      body: [
        "Antes de ofertar, o matching faz um **compare-and-set** por motorista, uma chave com TTL: `motorista:M1 = viagem-7`, gravada só se não existir. O matching de Ana ganha; o de Bia recebe “já reservado” e passa ao próximo candidato, M2.",
        "O TTL (15 s é um valor ilustrativo) impede que o lock fique preso para sempre se o processo morrer. É um *lease*: reserva com prazo.",
      ],
      callout: { kind: "chave", text: "Aceite da viagem usa lock ou compare-and-set por motorista: nunca dois passageiros com o mesmo." },
      metrics: m3(["M1", "reservado: viagem 7", "ok"], ["Bia", "vai para o M2", "ok"], ["TTL", "15 s (ilustrativo)"]),
      focus: ["lock", "m1", "m2", "match"],
      stage: {
        mode: "iso",
        entities: uberMap({
          ana: true,
          bia: true,
          lockBox: true,
          s: { m1: "ok", m2: "ok", lock: "hi" },
          b: { lock: [badge("SET NX + TTL", "info")], m1: [badge("viagem 7", "ok")], m2: [badge("viagem 8", "ok")] },
        }),
        links: [link("ana", "match"), link("bia", "match"), link("match", "lock"), link("match", "m1"), link("match", "m2")],
        flows: [flow("match", "lock", 2), flow("match", "m1", 1, { kind: "data" }), flow("match", "m2", 1, { kind: "data" })],
      },
    },
    // 7
    {
      kind: "conceito",
      nav: "Oferta e expira",
      title: "O motorista não responde: o lease vence e a oferta segue",
      body: [
        "A oferta fica pendente até o aceite. Se M1 não responde, o lease **expira** sozinho, M1 volta ao pool e o matching oferece a viagem ao próximo candidato, M3.",
        "Se M1 aceita, a viagem entra em uma **máquina de estados** (solicitada, aceita, em curso, concluída) com consistência por viagem, e o fluxo segue para pagamento.",
      ],
      metrics: m3(["M1", "sem resposta", "warn"], ["Lease", "expirou", "warn"], ["Próxima oferta", "M3", "ok"]),
      focus: ["m1", "m3", "lock", "match"],
      stage: {
        mode: "iso",
        entities: uberMap({
          ana: true,
          lockBox: true,
          s: { m1: "muted", m3: "hi", lock: "warn" },
          b: { lock: [badge("lease de M1 expirou", "warn")], m3: [badge("nova oferta", "ok")] },
        }),
        links: [link("ana", "match"), link("match", "lock"), link("match", "m3")],
        flows: [flow("match", "m3", 2, { kind: "data" })],
      },
    },
    // 8
    {
      kind: "tradeoff",
      nav: "Regiões e hotspots",
      title: "Partição por região isola falhas, mas tem fronteira e hotspot",
      body: [
        "Particionar por região isola hotspots (aeroporto, evento) e falhas: uma região lenta não derruba as outras. O custo são as **fronteiras**: um passageiro na divisa precisa de busca também na região vizinha.",
        "Se uma região cai, o sistema degrada para as vizinhas ou para uma fila. Para hotspots, células adaptativas (mais finas onde há muita demanda), cache, throttling e filas por região.",
      ],
      changes: ["Células separadas em região A e região B", "Hotspot no aeroporto", "Fronteira exige busca nas duas regiões"],
      metrics: m3(["Falha", "isolada por região", "ok"], ["Fronteira", "busca na vizinha", "warn"], ["Hotspot", "célula adaptativa"]),
      focus: ["z20", "z22", "z10"],
      stage: { mode: "iso", entities: uberMap({ regions: true, hot: true }), links: [] },
    },
    // 9
    {
      kind: "resumo",
      nav: "Resumo",
      title: "Índice em memória, k-ring e lock com TTL",
      body: [
        "A posição entra por streaming (Kafka por região) num **índice H3 em memória**; o matching consulta a célula e o k-ring, ordena por ETA e reserva o motorista com **lock e TTL** antes de ofertar. Se não houver aceite, o lease vence e a oferta segue adiante.",
        "A viagem vive em uma máquina de estados; o preço dinâmico é calculado por célula com limites. Gargalos: hotspots, taxa de atualização de posição e matching concorrente.",
      ],
      changes: ["Diagrama completo, sem animação", "Ingestão, índice, matching e lock"],
      metrics: m3(["Posição", "stream + índice"], ["Exclusividade", "lock com TTL", "ok"], ["Regiões", "Kafka por região"]),
      stage: {
        mode: "iso",
        entities: uberPipe({ pass: true, match: true, lock: true, s: { mot: "ok", ing: "ok", kafka: "ok", idx: "ok", pass: "ok", match: "ok", lock: "ok" } }),
        links: [link("mot", "ing"), link("ing", "kafka"), link("kafka", "idx"), link("pass", "match"), link("match", "idx"), link("match", "lock")],
      },
    },
  ],
};

// =====================================================================================
// Cena: DoorDash, rastreamento em tempo real
// =====================================================================================

type QD = { cli?: boolean; fan?: boolean; assin?: boolean; rest?: boolean; consumers?: boolean; s?: St; b?: Bd };

function dd(q: QD): IsoEntity[] {
  const s = q.s ?? {};
  const b = q.b ?? {};
  const out: IsoEntity[] = [
    users("ent", ...at(0, 0), 4, "entregadores", { status: s.ent }),
    box("gw", ...at(6.5, 0), "server", "gateway de ingestão", { size: "md", tone: "mana", status: s.gw, badges: b.gw }),
    box("kafka", ...at(13, 0), "list", "Kafka (por entregador)", { size: "md", tone: "sky", status: s.kafka, badges: b.kafka }),
    box("ultima", ...at(19.5, -9), "zap", "última posição (Redis)", { size: "md", tone: "rose", status: s.ultima, badges: b.ultima }),
  ];
  if (q.consumers) out.push(box("hist", ...at(19.5, 0), "database", "histórico (Cassandra/S3)", { size: "md", tone: "ember", status: s.hist, badges: b.hist }));
  if (q.fan || q.consumers) out.push(box("fan", ...at(19.5, 9), "refresh", "consumidor de fan-out", { size: "md", tone: "violet", status: s.fan, badges: b.fan }));
  if (q.assin) out.push(box("assin", ...at(13, 9), "key", "assinaturas (Redis)", { size: "md", tone: "rose", status: s.assin, badges: b.assin }));
  if (q.cli) {
    out.push(box("push", ...at(26, 9), "globe", "nós de push (SSE)", { size: "md", tone: "arcane", status: s.push, badges: b.push }));
    out.push(users("cli", ...at(26, 0), 3, "clientes com a tela aberta", { status: s.cli }));
  }
  if (q.rest) out.push(box("rest", ...at(26, -9), "user", "restaurante", { size: "md", tone: "mana", status: s.rest, badges: b.rest }));
  return out;
}

const DD_K: IsoLink[] = [link("ent", "gw"), link("gw", "kafka"), link("kafka", "ultima")];
const DD_C: IsoLink[] = [...DD_K, link("kafka", "hist"), link("kafka", "fan")];

export const doordashRastreamento: SceneDef = {
  title: "DoorDash: 125 mil updates por segundo e fan-out só para quem olha",
  summary: "Ingestão de posição em alta frequência com Kafka, última posição em Redis, fan-out seletivo por assinatura e ponto atrasado descartado por número de sequência.",
  goals: [
    { text: "Calcular a escrita (125 mil/s) e a leitura", step: 1 },
    { text: "Fazer fan-out só para assinantes ativos", step: 4 },
    { text: "Descartar ponto atrasado com seq", step: 6 },
    { text: "Escolher SSE, WebSocket ou polling", step: 7 },
  ],
  steps: [
    // 1
    {
      kind: "contexto",
      nav: "Os números",
      title: "500 mil entregadores, uma posição a cada 4 segundos",
      body: [
        "No pico do jantar são **500 mil entregadores ativos** e 2 milhões de pedidos em andamento. Cada entregador envia a posição a cada ~4 s: 500 mil ÷ 4 = **125 mil updates por segundo**, ~100 bytes cada, ≈ 12 MB/s de entrada.",
        "O cliente quer ver o ponto andando em menos de 2 s. Perder um ponto isolado é aceitável; **mostrar um ponto velho como se fosse novo, não**.",
      ],
      metrics: m3(["Entregadores", "500 mil"], ["Updates", "125 mil/s", "warn"], ["Entrada", "≈ 12 MB/s"]),
      focus: ["ent", "gw", "kafka"],
      stage: {
        mode: "iso",
        entities: dd({ b: { gw: [badge("125 mil/s", "warn")] } }),
        links: DD_K,
        flows: [flow("ent", "gw", 3), flow("gw", "kafka", 3, { kind: "data" })],
      },
    },
    // 2
    {
      kind: "conceito",
      nav: "Consumidores",
      title: "Partição por entregador, três consumidores independentes",
      body: [
        "O Kafka é particionado por `entregadorId`: preserva a ordem dos pontos de cada entregador, a única ordem que importa. Três consumidores leem o mesmo stream: **última posição** (Redis, TTL 60 s), **histórico** (Cassandra ou S3) e **fan-out**.",
        "O histórico guarda a trilha para suporte e disputas: 125 mil/s × 86.400 s × 100 B ≈ **1 TB por dia**, em armazenamento barato, particionado por entregador e dia.",
      ],
      metrics: m3(["Partição", "entregadorId"], ["Última posição", "Redis, TTL 60 s"], ["Histórico", "≈ 1 TB/dia"]),
      focus: ["kafka", "ultima", "hist", "fan"],
      stage: {
        mode: "iso",
        entities: dd({ consumers: true, s: { kafka: "hi" } }),
        links: DD_C,
        flows: [flow("kafka", "ultima", 1, { kind: "data" }), flow("kafka", "hist", 1, { kind: "data" }), flow("kafka", "fan", 1, { kind: "data" })],
      },
    },
    // 3
    {
      kind: "problema",
      nav: "Ninguém olhando",
      title: "80% das atualizações não têm ninguém olhando",
      body: [
        "Dos 2 milhões de pedidos, uns 20% estão com a tela aberta: **400 mil conexões**, cada uma recebendo um update a cada 4 s, ou **100 mil mensagens por segundo** de saída.",
        "Isso significa que a maior parte das 125 mil escritas por segundo não tem leitor. Empurrar tudo para todos os nós de conexão desperdiça rede e CPU em posições que ninguém vai ver.",
      ],
      metrics: m3(["Conexões abertas", "400 mil"], ["Saída", "100 mil msg/s"], ["Escritas sem leitor", "80%", "warn"]),
      focus: ["fan", "push", "cli"],
      stage: {
        mode: "iso",
        entities: dd({ consumers: true, cli: true, s: { fan: "warn" }, b: { fan: [badge("publica tudo?", "warn")] } }),
        links: [...DD_C, link("fan", "push"), link("push", "cli")],
        flows: [flow("fan", "push", 4, { kind: "heavy" }), flow("push", "cli", 1, { kind: "data" })],
      },
    },
    // 4
    {
      kind: "solucao",
      nav: "Fan-out seletivo",
      title: "O fan-out só publica para quem tem assinante",
      body: [
        "Quando o cliente abre a tela, o serviço de push registra `pedido → nó de conexão` (Redis com TTL renovado por heartbeat) e `entregador → pedidos assinados`. O consumidor de fan-out consulta essa assinatura antes de publicar.",
        "Entregador sem assinante custa **uma consulta ao mapa** e nada mais. Um entregador com dois pedidos (batching) notifica os dois clientes.",
      ],
      metrics: m3(["Sem assinante", "1 consulta, nada mais", "ok"], ["Assinatura", "pedido → nó"], ["Dois pedidos", "dois clientes"]),
      focus: ["assin", "fan", "push", "cli"],
      stage: {
        mode: "iso",
        entities: dd({ consumers: true, assin: true, cli: true, s: { assin: "new", fan: "ok" }, b: { assin: [badge("TTL + heartbeat", "info")] } }),
        links: [...DD_C, link("assin", "fan"), link("fan", "push"), link("push", "cli")],
        flows: [flow("assin", "fan", 1), flow("fan", "push", 1, { kind: "data" }), flow("push", "cli", 2, { kind: "data" })],
      },
    },
    // 5
    {
      kind: "problema",
      nav: "Ponto atrasado",
      title: "A rede entrega o ponto 41 depois do 42",
      body: [
        "Redes móveis reentregam pacotes atrasados. O consumidor já gravou o ponto de `seq=42` quando chega o de `seq=41`, mais antigo. Se ele sobrescrever, o pontinho **volta para trás** no mapa.",
        "O Kafka preserva a ordem por partição, mas o atraso acontece antes, entre o celular e a ingestão, e uma reentrega pode furar a ordem.",
      ],
      metrics: m3(["Posição atual", "seq 42"], ["Chega agora", "seq 41", "warn"], ["Se sobrescrever", "o ponto volta", "bad"]),
      focus: ["ultima", "kafka"],
      stage: {
        mode: "iso",
        entities: dd({ s: { ultima: "bad" }, b: { ultima: [badge("tem 42, chega 41", "bad")] } }),
        links: DD_K,
        flows: [flow("kafka", "ultima", 2, { kind: "bad" })],
      },
    },
    // 6
    {
      kind: "solucao",
      nav: "Seq monotônico",
      title: "O número de sequência descarta o que for mais antigo",
      body: [
        "Cada ponto traz um `seq` gerado no celular. Quem grava a última posição aplica o ponto **só se o `seq` for maior** que o atual; o 41 é descartado e o 42 permanece.",
        "No Redis, a regra vira um script Lua (compara `seq` e grava), para ser atômica entre várias instâncias do consumidor. Perder um ponto isolado é aceitável; regredir, não.",
      ],
      callout: { kind: "chave", text: "A ordem que importa é a de cada entregador: seq monotônico por entregador, aplicado de forma atômica." },
      metrics: m3(["seq 42", "aplicado", "ok"], ["seq 41", "descartado", "ok"], ["Atomicidade", "script Lua"]),
      focus: ["ultima"],
      stage: {
        mode: "iso",
        entities: dd({ s: { ultima: "ok" }, b: { ultima: [badge("42 ok, 41 descartado", "ok")] } }),
        links: DD_K,
        flows: [flow("kafka", "ultima", 1, { kind: "data" })],
      },
    },
    // 7
    {
      kind: "conceito",
      nav: "SSE ou WebSocket",
      title: "O tráfego é de um sentido só: SSE basta",
      body: [
        "Como o fluxo é quase todo do servidor para o cliente, **SSE** basta: mais simples atrás de proxies e reconecta sozinho. WebSocket vale se o cliente também envia (chat com o entregador). Polling a cada 4 s com 400 mil clientes seria 100 mil requisições HTTP completas por segundo.",
        "Cada nó de push segura ~50 a 100 mil conexões, e a escala é por **número de conexões**, não por CPU. Após deploy, a reconexão em massa usa jitter.",
      ],
      metrics: m3(["Conexões por nó", "50 a 100 mil"], ["Polling de 4 s", "100 mil req/s", "warn"], ["Reconexão", "com jitter"]),
      focus: ["push", "cli"],
      stage: {
        mode: "iso",
        entities: dd({ consumers: true, assin: true, cli: true, s: { push: "hi" }, b: { push: [badge("50–100 mil conexões", "info")] } }),
        links: [...DD_C, link("assin", "fan"), link("fan", "push"), link("push", "cli")],
        flows: [flow("push", "cli", 3, { kind: "data" })],
      },
    },
    // 8
    {
      kind: "conceito",
      nav: "ETA e geofence",
      title: "ETA estável e o aviso ao restaurante",
      body: [
        "Recalcular a rota a cada ponto faz o ETA oscilar e custa caro. A rota é recalculada **a cada 30 s ou ao sair do trajeto**, o valor é suavizado (média móvel) e o cliente vê uma faixa, como “12–15 min”.",
        "O restaurante recebe o aviso por **geofence**: entrar num raio de ~500 m dispara o evento **uma vez só**. O app do entregador envia menos pontos parado ou longe e mais perto do destino, para poupar bateria.",
      ],
      metrics: m3(["Recalcula", "30 s ou fora da rota"], ["ETA mostrado", "faixa 12–15 min", "ok"], ["Geofence", "~500 m, uma vez"]),
      focus: ["push", "cli", "rest"],
      stage: {
        mode: "iso",
        entities: dd({ consumers: true, assin: true, cli: true, rest: true, b: { cli: undefined, rest: [badge("geofence ~500 m", "info")], push: [badge("ETA 12–15 min", "ok")] } }),
        links: [...DD_C, link("assin", "fan"), link("fan", "push"), link("push", "cli"), link("fan", "rest")],
        flows: [flow("push", "cli", 1, { kind: "data" }), flow("fan", "rest", 1, { kind: "data" })],
      },
    },
    // 9
    {
      kind: "resumo",
      nav: "Resumo",
      title: "Ingestão por Kafka, três consumidores e fan-out seletivo",
      body: [
        "O gateway recebe 125 mil updates/s e publica no Kafka por entregador. Um consumidor mantém a **última posição** (descartando `seq` atrasado), outro grava o **histórico** e o de **fan-out** só publica para pedidos com assinante, via SSE.",
        "Picos de 3 a 4 vezes a média no jantar são absorvidos pelo Kafka; os consumidores escalam por partição. Particionar por região, em vez de por entregador, criaria hotspots no centro da cidade.",
      ],
      changes: ["Diagrama completo, sem animação", "Ingestão, três consumidores e push"],
      metrics: m3(["Escrita", "125 mil/s"], ["Fan-out", "só assinantes", "ok"], ["Ordem", "seq por entregador"]),
      stage: {
        mode: "iso",
        entities: dd({ consumers: true, assin: true, cli: true, rest: true, s: { ent: "ok", gw: "ok", kafka: "ok", ultima: "ok", hist: "ok", fan: "ok", assin: "ok", push: "ok", cli: "ok", rest: "ok" } }),
        links: [...DD_C, link("assin", "fan"), link("fan", "push"), link("push", "cli"), link("fan", "rest")],
      },
    },
  ],
};

// =====================================================================================
// Cena: Netflix, streaming
// =====================================================================================

type QN = { oca?: boolean; oca2?: boolean; api?: boolean; pipe?: boolean; viewers?: boolean; player?: boolean; s?: St; b?: Bd; cloud?: Status };

function nf(q: QN): IsoEntity[] {
  const s = q.s ?? {};
  const b = q.b ?? {};
  const out: IsoEntity[] = [zone("cloud", 0, 10, 8, 8, { tone: "sky", label: "nuvem (controle)", status: q.cloud })];
  out.push(box("api", 2, 2, "cog", "catálogo e API", { parent: "cloud", size: "md", tone: "arcane", status: s.api, badges: b.api }));
  if (q.pipe) {
    out.push(box("s3", 2, 6, "database", "S3 (origem)", { parent: "cloud", size: "md", tone: "ember", status: s.s3, badges: b.s3 }));
    out.push(box("enc", 6, 6, "cpu", "encoding (fila)", { parent: "cloud", size: "md", tone: "violet", status: s.enc, badges: b.enc }));
    out.push(box("estudio", ...at(-10, 4), "file", "estúdio", { size: "md", tone: "mana", status: s.estudio }));
  }
  out.push(zone("isp", 10, 0, 8, 8, { tone: "mana", label: "provedor (ISP)" }));
  if (q.oca !== false) out.push(box("oca", 2, 5, "hard-drive", "Open Connect (OCA)", { parent: "isp", size: "md", tone: "rose", status: s.oca, badges: b.oca }));
  if (q.oca2) out.push(box("oca2", 6, 3, "hard-drive", "OCA reserva", { parent: "isp", size: "md", tone: "rose", status: s.oca2, badges: b.oca2 }));
  if (q.viewers) out.push(users("viewers", ...at(10, 30), 6, "100 M assistindo", { status: s.viewers }));
  if (q.player) out.push(box("player", ...at(10, 30), "user", "player (TV)", { size: "md", tone: "mana", status: s.player, badges: b.player }));
  return out;
}

export const netflixStreaming: SceneDef = {
  title: "Netflix: Open Connect nos provedores e ABR adaptando o bitrate",
  summary: "Por que 500 Tbps não saem de um datacenter: caches dentro dos provedores, conteúdo pré-posicionado e um player que troca de bitrate segundo a banda e o buffer.",
  goals: [
    { text: "Dimensionar o tráfego de vídeo", step: 1 },
    { text: "Separar controle (nuvem) e dados (Open Connect)", step: 2 },
    { text: "Pré-posicionar conteúdo fora do pico", step: 5 },
    { text: "Entender o ABR trocando de bitrate", step: 8 },
  ],
  steps: [
    // 1
    {
      kind: "contexto",
      nav: "Os números",
      title: "100 milhões de pessoas assistindo a 5 Mbps: 500 Tbps",
      body: [
        "Com **200 milhões de assinantes** e 100 milhões assistindo ao mesmo tempo a ~5 Mbps, o pico passa de **500 Tbps**. Não existe datacenter central nem link de saída que aguente isso.",
        "A meta é começar a reproduzir em menos de 2 s, com buffering mínimo. A solução precisa levar o vídeo para perto do espectador, e não buscar tudo na nuvem.",
      ],
      metrics: m3(["Assinantes", "200 milhões"], ["Pico", "500 Tbps", "bad"], ["Início", "< 2 s", "ok"]),
      focus: ["viewers", "api"],
      stage: {
        mode: "iso",
        entities: nf({ oca: false, viewers: true, s: { api: "warn" }, b: { api: [badge("500 Tbps?", "bad")] } }),
        links: [link("viewers", "api")],
        flows: [flow("viewers", "api", 4, { kind: "bad" })],
      },
    },
    // 2
    {
      kind: "conceito",
      nav: "Controle e dados",
      title: "A nuvem cuida do controle, o vídeo vem de outro caminho",
      body: [
        "A Netflix separa o **plano de controle** (catálogo, recomendações, licenças, login) do **plano de dados** (os bytes do vídeo). O primeiro roda na nuvem e é leve; o segundo é o que gera os Tbps.",
        "O player pergunta à API o que assistir e recebe um **manifest** (`manifest.mpd`); o vídeo em si vem de caches fora da nuvem. O catálogo fica em banco com cache, e DRM não bloqueia o caminho crítico.",
      ],
      metrics: m3(["Controle", "nuvem (API)"], ["Dados", "Open Connect", "ok"], ["API", "catálogo + manifest"]),
      focus: ["api", "player", "oca"],
      stage: {
        mode: "iso",
        entities: nf({ player: true, s: { api: "hi", oca: "ok" } }),
        links: [link("player", "api", { style: "dashed" }), link("player", "oca")],
        flows: [flow("player", "api", 1, { kind: "hc" }), flow("oca", "player", 3, { kind: "data" })],
      },
    },
    // 3
    {
      kind: "solucao",
      nav: "Open Connect",
      title: "Servidores da Netflix dentro dos provedores de internet",
      body: [
        "O **Open Connect** instala servidores (OCAs) **dentro** da rede dos provedores. O vídeo sai de um OCA a poucos saltos da casa do espectador, sem cruzar o backbone nem a nuvem.",
        "Reduz o custo de egress e dá controle sobre a qualidade de serviço. O preço é presença e operação própria de uma CDN, em milhares de locais.",
      ],
      metrics: m3(["Origem do vídeo", "OCA no ISP", "ok"], ["Backbone", "não atravessa", "ok"], ["Custo", "operar a CDN", "warn"]),
      focus: ["oca", "player"],
      stage: {
        mode: "iso",
        entities: nf({ player: true, s: { oca: "hi" }, b: { oca: [badge("dentro do provedor", "ok")] } }),
        links: [link("player", "oca")],
        flows: [flow("oca", "player", 4, { kind: "data" })],
      },
    },
    // 4
    {
      kind: "conceito",
      nav: "Encoding",
      title: "O título vira dezenas de arquivos antes de qualquer play",
      body: [
        "O estúdio entrega o arquivo mestre; a ingestão o grava no S3 e o **encoding** o fatia em chunks que processam em paralelo, gerando ~10 perfis de bitrate e resolução, com segmentos e manifests. É um trabalho de CPU intenso, que roda em instâncias spot ou preemptíveis.",
        "Um filme em 10 bitrates ocupa ≈ 50 GB, e 100 mil títulos chegam a ≈ **5 PB**. Cada perfil precisa de validação de qualidade e tamanho.",
      ],
      metrics: m3(["Filme em 10 perfis", "≈ 50 GB"], ["100 mil títulos", "≈ 5 PB"], ["Encoding", "paralelo por chunk"]),
      focus: ["estudio", "s3", "enc"],
      stage: {
        mode: "iso",
        entities: nf({ pipe: true, oca: false, s: { enc: "hi", s3: "ok" } }),
        links: [link("estudio", "s3"), link("s3", "enc")],
        flows: [flow("estudio", "s3", 2, { kind: "data" }), flow("s3", "enc", 2, { kind: "data" })],
      },
    },
    // 5
    {
      kind: "solucao",
      nav: "Pré-posicionar",
      title: "Os OCAs são abastecidos fora do horário de pico",
      body: [
        "Os OCAs não buscam o vídeo na hora do play. De madrugada, quando a rede do provedor está ociosa, a Netflix **pré-posiciona** nos OCAs os títulos que a previsão de audiência indica, a partir do S3.",
        "Assim, no pico do jantar ou no lançamento de uma série, o tráfego de preenchimento não compete com o de reprodução. Um título raro que não esteja no OCA vem de outro cache ou da origem.",
      ],
      metrics: m3(["Preenchimento", "de madrugada", "ok"], ["No pico", "só reprodução", "ok"], ["Título raro", "outro cache ou origem"]),
      focus: ["s3", "oca"],
      stage: {
        mode: "iso",
        entities: nf({ pipe: true, s: { oca: "new", s3: "hi" }, b: { oca: [badge("preenche fora do pico", "info")] } }),
        links: [link("s3", "oca", { style: "dashed" }), link("enc", "s3")],
        flows: [flow("s3", "oca", 3, { kind: "data" })],
      },
    },
    // 6
    {
      kind: "conceito",
      nav: "Manifest e ABR",
      title: "O manifest lista perfis e o player pede segmentos curtos",
      body: [
        "O **manifest** descreve os perfis disponíveis (por exemplo 480p, 720p, 1080p e 4K) e onde estão os segmentos de poucos segundos. O player baixa um segmento por vez e, a cada um, decide o **próximo perfil** pela banda medida e pelo nível do buffer (**ABR**, bitrate adaptativo).",
        "Com banda sobrando e buffer cheio, sobe a qualidade; com buffer baixo, desce. Segmentos curtos permitem trocar de perfil rápido, sem reiniciar o vídeo.",
      ],
      metrics: m3(["Banda", "25 Mbps", "ok"], ["Buffer", "30 s (ilustrativo)", "ok"], ["Perfil", "4K", "ok"]),
      focus: ["player", "oca"],
      stage: {
        mode: "iso",
        entities: nf({ player: true, s: { oca: "ok", player: "ok" }, b: { player: [badge("4K · buffer cheio", "ok")] } }),
        links: [link("player", "oca")],
        flows: [flow("oca", "player", 3, { kind: "data" })],
      },
    },
    // 7
    {
      kind: "problema",
      nav: "A banda cai",
      title: "A banda despenca no meio do filme",
      body: [
        "Alguém começa um download na mesma rede e a banda do espectador cai de 25 para 3 Mbps. Se o player insistisse em segmentos de 4K, cada um levaria mais tempo para baixar do que para tocar.",
        "O buffer esvazia, o vídeo congela e a imagem vira o círculo de carregamento. É o **rebuffering**, o que mais derruba a satisfação em streaming.",
      ],
      metrics: m3(["Banda", "3 Mbps", "bad"], ["Buffer", "caindo", "warn"], ["Segmento 4K", "demora demais", "bad"]),
      focus: ["player"],
      stage: {
        mode: "iso",
        entities: nf({ player: true, s: { player: "bad" }, b: { player: [badge("buffer esvaziando", "bad")] } }),
        links: [link("player", "oca")],
        flows: [flow("oca", "player", 4, { kind: "bad" })],
      },
    },
    // 8
    {
      kind: "solucao",
      nav: "ABR troca",
      title: "O player desce de perfil e o vídeo continua",
      body: [
        "Medindo a banda e o buffer, o player passa a pedir o **próximo segmento em 720p** (menos bytes por segundo). A imagem perde nitidez por alguns segundos, mas **não para**.",
        "Quando a banda volta e o buffer se recupera, o player sobe de novo, passo a passo. Trocar de qualidade custa menos do que travar: por isso o ABR é a decisão do player, não do servidor.",
      ],
      callout: { kind: "chave", text: "O ABR troca qualidade por continuidade: o manifest oferece vários perfis, e o player escolhe segmento a segmento." },
      metrics: m3(["Banda", "3 Mbps", "warn"], ["Perfil", "720p", "ok"], ["Rebuffering", 0, "ok"]),
      focus: ["player"],
      stage: {
        mode: "iso",
        entities: nf({ player: true, s: { player: "ok", oca: "ok" }, b: { player: [badge("720p · sem travar", "ok")] } }),
        links: [link("player", "oca")],
        flows: [flow("oca", "player", 2, { kind: "data" })],
      },
    },
    // 9
    {
      kind: "tradeoff",
      nav: "Falha e custo",
      title: "O OCA falha: outro cache assume, e CDN própria tem custo",
      body: [
        "Se o OCA local falha ou lota, o **steering** (DNS e controle na nuvem) aponta o player para outro OCA ou para outra CDN e região. Por isso a arquitetura tem múltiplas rotas para o mesmo vídeo.",
        "A CDN própria reduz egress e dá controle de QoS, mas exige presença física, parceria com cada provedor e operação. Em picos de lançamento, pré-posicionar, reservar capacidade e limitar são as defesas.",
      ],
      changes: ["+ OCA reserva no provedor", "OCA principal fora do ar", "O player passa ao OCA reserva"],
      metrics: m3(["OCA principal", "fora do ar", "bad"], ["Steering", "outro OCA", "ok"], ["CDN própria", "menos egress, mais operação"]),
      focus: ["oca", "oca2", "player"],
      stage: {
        mode: "iso",
        entities: nf({ player: true, oca2: true, s: { oca: "dead", oca2: "ok", player: "ok" }, b: { oca2: [badge("steering", "info")] } }),
        links: [link("player", "oca", { style: "dashed" }), link("player", "oca2")],
        flows: [flow("oca2", "player", 3, { kind: "data" })],
      },
    },
    // 10
    {
      kind: "resumo",
      nav: "Resumo",
      title: "Controle na nuvem, vídeo no provedor, qualidade pelo player",
      body: [
        "Estúdio → S3 → encoding em paralelo → segmentos e manifests → **Open Connect** nos provedores, abastecido fora do pico. O player lê o manifest, usa **ABR** por banda e buffer e o steering cuida das falhas.",
        "Gargalos citados na aula: egress, picos de lançamento, encoding e licenciamento. Mitigações: pré-posicionar conteúdo, cache, capacidade reservada e throttling.",
      ],
      changes: ["Diagrama completo, sem animação", "Nuvem, pipeline, OCA e player"],
      metrics: m3(["Vídeo", "do OCA no ISP", "ok"], ["Preenchimento", "fora do pico"], ["Qualidade", "ABR no player"]),
      stage: {
        mode: "iso",
        entities: nf({ pipe: true, player: true, oca2: true, s: { api: "ok", s3: "ok", enc: "ok", oca: "ok", oca2: "ok", player: "ok" } }),
        links: [link("estudio", "s3"), link("s3", "enc"), link("s3", "oca", { style: "dashed" }), link("player", "oca"), link("player", "api", { style: "dashed" })],
      },
    },
  ],
};

// =====================================================================================
// Cena: Google Search
// =====================================================================================

type QG = { off?: boolean; serv?: boolean; shards?: number; rank?: boolean; cache?: boolean; rep?: boolean; one?: boolean; s?: St; b?: Bd; meter?: Record<string, number | undefined> };

function gs(q: QG): IsoEntity[] {
  const s = q.s ?? {};
  const b = q.b ?? {};
  const out: IsoEntity[] = [];
  if (q.off) {
    out.push(box("web", ...at(0, 0), "cloud", "a web", { size: "md", tone: "sky", status: s.web, badges: b.web }));
    out.push(box("crawler", ...at(6.5, 0), "search", "crawler", { size: "md", tone: "mana", status: s.crawler, badges: b.crawler }));
    out.push(box("indexer", ...at(13, 0), "cog", "indexador", { size: "md", tone: "violet", status: s.indexer, badges: b.indexer }));
  }
  if (q.one) out.push(box("idx", ...at(19.5, 0), "database", "índice invertido", { size: "md", tone: "ember", status: s.idx, badges: b.idx, meter: q.meter?.idx }));
  if (q.serv) {
    out.push(users("user", ...at(0, 0), 3, "consultas: 100 mil/s", { status: s.user }));
    out.push(box("router", ...at(13, 0), "network", "roteador (scatter-gather)", { size: "md", tone: "arcane", status: s.router, badges: b.router }));
  }
  if (q.cache) out.push(box("cache", ...at(6.5, 0), "zap", "cache de consultas", { size: "md", tone: "rose", status: s.cache, badges: b.cache }));
  if (q.rank) out.push(box("rank", ...at(6.5, 9), "scale", "reranking", { size: "md", tone: "violet", status: s.rank, badges: b.rank }));
  const n = q.shards ?? 0;
  const rows = [-13.5, -4.5, 4.5, 13.5];
  for (let i = 0; i < n; i++) {
    out.push(box(`sh${i + 1}`, ...at(19.5, rows[i]), "layers", `shard ${i + 1}`, { size: "md", tone: "ember", status: s[`sh${i + 1}`], badges: b[`sh${i + 1}`] }));
  }
  if (q.rep) out.push(box("sh3b", ...at(26, 4.5), "layers", "réplica do shard 3", { size: "md", tone: "ember", status: s.sh3b, badges: b.sh3b }));
  return out;
}

const GS_SHARDS = (n: number): IsoLink[] => Array.from({ length: n }, (_, i) => link("router", `sh${i + 1}`));

export const googleSearch: SceneDef = {
  title: "Google Search: índice invertido, scatter-gather e corte de cauda",
  summary: "Do crawler ao índice invertido particionado e a consulta que consulta todos os shards em paralelo: ranking em duas fases e o p99 protegido contra shard lento.",
  goals: [
    { text: "Dimensionar o índice e a consulta", step: 1 },
    { text: "Entender o índice invertido", step: 3 },
    { text: "Particionar com scatter-gather", step: 5 },
    { text: "Cortar a cauda com timeout e hedged requests", step: 8 },
  ],
  steps: [
    // 1
    {
      kind: "contexto",
      nav: "Os números",
      title: "10 bilhões de documentos, 100 mil consultas por segundo",
      body: [
        "O índice cobre **10 bilhões de documentos** e atende **100 mil consultas por segundo**, com resposta em menos de **200 ms no p99**. O índice invertido comprimido ocupa ~100 GB por bilhão de documentos (ordem de grandeza): ≈ **1 TB**, replicado 3 vezes.",
        "Rastrear e indexar são pipelines offline e caros; o que o usuário sente é a latência de servir. A entrevista foca na consulta: análise, posting lists, ranking e resposta.",
      ],
      metrics: m3(["Documentos", "10 bilhões"], ["Consultas", "100 mil/s"], ["Resposta (p99)", "< 200 ms", "ok"]),
      focus: ["user", "router"],
      stage: {
        mode: "iso",
        entities: gs({ serv: true, b: { router: [badge("< 200 ms (p99)", "ok")] } }),
        links: [link("user", "router")],
        flows: [flow("user", "router", 3)],
      },
    },
    // 2
    {
      kind: "conceito",
      nav: "Crawl e índice",
      title: "O caminho offline: rastrear, analisar, indexar",
      body: [
        "O **crawler** baixa as páginas da web, o *parser* extrai texto e links, e o **indexador** monta o índice invertido e os sinais de ranking (grafo de links, qualidade). Tudo isso roda em lotes, fora do caminho da consulta.",
        "A atualização é contínua: um índice *near-real-time* cobre notícias, e o restante é atualizado em batch. Um documento novo pode demorar a aparecer, e isso é consistência eventual aceita.",
      ],
      metrics: m3(["Pipeline", "offline, em lotes"], ["Notícias", "near-real-time"], ["Consistência", "eventual", "warn"]),
      focus: ["web", "crawler", "indexer", "idx"],
      stage: {
        mode: "iso",
        entities: gs({ off: true, one: true, s: { indexer: "hi" } }),
        links: [link("web", "crawler"), link("crawler", "indexer"), link("indexer", "idx")],
        flows: [flow("web", "crawler", 2, { kind: "data" }), flow("crawler", "indexer", 2, { kind: "data" }), flow("indexer", "idx", 2, { kind: "data" })],
      },
    },
    // 3
    {
      kind: "conceito",
      nav: "Índice invertido",
      title: "Cada termo aponta para a lista de documentos que o contêm",
      body: [
        "O **índice invertido** liga cada termo à sua *posting list*: `gato → docs 3, 17, 42`. Uma consulta com 3 termos busca as 3 listas e as **interseciona**, sem varrer documento por documento.",
        "As listas podem ter milhões de entradas: *skip pointers* pulam trechos na interseção e a compressão reduz o espaço e a leitura de disco.",
      ],
      metrics: m3(["Termo", "→ posting list"], ["Consulta de 3 termos", "interseção"], ["Lista", "milhões de entradas", "warn"]),
      focus: ["idx", "indexer"],
      stage: {
        mode: "iso",
        entities: gs({ off: true, one: true, s: { idx: "hi" }, b: { idx: [badge("gato → docs 3, 17, 42", "info"), badge("skip pointers + compressão", "info")] } }),
        links: [link("web", "crawler"), link("crawler", "indexer"), link("indexer", "idx")],
      },
    },
    // 4
    {
      kind: "problema",
      nav: "Não cabe em um",
      title: "Um terabyte não cabe numa máquina e uma só não aguenta",
      body: [
        "Um índice de ≈ 1 TB, com listas de milhões de entradas, não cabe na memória de um servidor, e uma máquina só não atende 100 mil consultas por segundo.",
        "Replicar ajuda a escalar leitura, mas não resolve o tamanho: o índice precisa ser **dividido**, e cada consulta precisa passar por todas as partes.",
      ],
      metrics: m3(["Índice", "≈ 1 TB", "bad"], ["Consultas", "100 mil/s", "bad"], ["Uma máquina", "não aguenta", "bad"]),
      focus: ["router", "idx"],
      stage: {
        mode: "iso",
        entities: gs({ serv: true, one: true, meter: { idx: 100 }, s: { idx: "bad" }, b: { idx: [badge("1 TB, tudo aqui", "bad")] } }),
        links: [link("user", "router"), link("router", "idx")],
        flows: [flow("user", "router", 3), flow("router", "idx", 4, { kind: "bad" })],
      },
    },
    // 5
    {
      kind: "solucao",
      nav: "Scatter-gather",
      title: "Particionar por documento e consultar todos os shards em paralelo",
      body: [
        "O índice é dividido **por documento** (hash do id): cada shard tem o índice completo dos seus documentos. O roteador envia a consulta a **todos os shards em paralelo** (*scatter*), cada um devolve o seu top-k local, e o roteador junta e ordena (*gather*).",
        "Particionar por termo (cada shard com uma parte do vocabulário) concentra listas enormes e obriga a trafegar posting lists pela rede; por isso a escolha aqui é por documento. O diagrama usa 4 shards por clareza; na prática são centenas.",
      ],
      metrics: m3(["Partição", "por documento"], ["Cada shard", "top-k local"], ["Merge", "no roteador", "ok"]),
      focus: ["router", "sh1", "sh2", "sh3", "sh4"],
      stage: {
        mode: "iso",
        entities: gs({ serv: true, shards: 4, s: { router: "hi" } }),
        links: [link("user", "router"), ...GS_SHARDS(4)],
        flows: [flow("user", "router", 2), flow("router", "sh1", 1), flow("router", "sh2", 1), flow("router", "sh3", 1), flow("router", "sh4", 1)],
      },
    },
    // 6
    {
      kind: "conceito",
      nav: "Duas fases",
      title: "Ranking em duas fases: recuperar barato, reordenar caro",
      body: [
        "Na primeira fase, **retrieve**: cada shard pontua os documentos com BM25 e devolve só os melhores. Barato o bastante para rodar em milhões de candidatos.",
        "Na segunda, **rerank**: um modelo mais caro, com sinais como links, cliques e qualidade, reordena só o que sobrou do merge (algumas centenas, número ilustrativo). Parar cedo no top-k é o que mantém os 200 ms.",
      ],
      metrics: m3(["Fase 1", "BM25 por shard"], ["Fase 2", "sinais + modelo"], ["Candidatos", "poucas centenas (ilustrativo)"]),
      focus: ["router", "rank", "sh1"],
      stage: {
        mode: "iso",
        entities: gs({ serv: true, shards: 4, rank: true, s: { rank: "hi" }, b: { sh1: [badge("BM25: top-k", "info")], rank: [badge("links, cliques", "info")] } }),
        links: [link("user", "router"), ...GS_SHARDS(4), link("router", "rank")],
        flows: [flow("sh1", "router", 1, { kind: "data" }), flow("sh2", "router", 1, { kind: "data" }), flow("router", "rank", 2, { kind: "data" })],
      },
    },
    // 7
    {
      kind: "problema",
      nav: "A cauda",
      title: "Um shard lento arrasta a consulta inteira",
      body: [
        "O roteador só responde quando **todos** os shards respondem, então o tempo da consulta é o do mais lento. Se cada servidor passa de 1 s em 1% das chamadas, com 100 servidores cerca de **63%** das consultas pegam ao menos um lento (1 − 0,99¹⁰⁰); a conta é de *The Tail at Scale*, de Dean e Barroso.",
        "Aqui, o shard 3 está em pausa de GC. O p99 da consulta passa a ser o p99 do pior shard, e o limite de 200 ms vai embora.",
      ],
      callout: { kind: "atencao", text: "Com fan-out grande, o raro vira o comum: a cauda de um shard define o p99 da consulta." },
      metrics: m3(["Chance de pegar um lento (100 shards)", "≈ 63%", "bad"], ["Tempo da consulta", "o do mais lento", "bad"], ["p99 (meta)", "200 ms", "warn"]),
      focus: ["sh3", "router"],
      stage: {
        mode: "iso",
        entities: gs({ serv: true, shards: 4, s: { sh3: "bad", router: "warn" }, b: { sh3: [badge("pausa de GC", "bad")] } }),
        links: [link("user", "router"), ...GS_SHARDS(4)],
        flows: [flow("router", "sh1", 1), flow("router", "sh2", 1), flow("router", "sh3", 3, { kind: "bad" }), flow("router", "sh4", 1)],
      },
    },
    // 8
    {
      kind: "solucao",
      nav: "Corte de cauda",
      title: "Timeout por shard, resultado parcial e hedged requests",
      body: [
        "Cada shard tem um **timeout** próprio (80 ms é um valor ilustrativo). Se um estoura, o roteador responde com o que tem, um **resultado parcial**: perder uma fração dos documentos custa menos que perder o prazo.",
        "Cada shard tem **réplicas**. Com *hedged requests*, se a réplica principal passa do tempo normal (por exemplo o p95), o roteador manda o pedido a uma segunda réplica e usa quem responder primeiro, cancelando a outra.",
      ],
      metrics: m3(["Timeout por shard", "80 ms (ilustrativo)"], ["Shard lento", "réplica responde", "ok"], ["Resposta", "pode ser parcial", "warn"]),
      focus: ["sh3", "sh3b", "router"],
      stage: {
        mode: "iso",
        entities: gs({ serv: true, shards: 4, rep: true, s: { sh3: "warn", sh3b: "new", router: "ok" }, b: { sh3b: [badge("hedged request", "info")], sh3: [badge("passou do timeout", "warn")] } }),
        links: [link("user", "router"), ...GS_SHARDS(4), link("router", "sh3b")],
        flows: [flow("router", "sh3b", 2, { kind: "data" }), flow("router", "sh1", 1), flow("router", "sh2", 1), flow("router", "sh4", 1)],
      },
    },
    // 9
    {
      kind: "tradeoff",
      nav: "Cache e frescor",
      title: "Cache de consultas: respostas rápidas com dado um pouco velho",
      body: [
        "Consultas populares repetem muito: o **cache** de resultados por consulta, invalidado por TTL, responde sem tocar nos shards. As **sugestões** vêm de uma trie ou FSM em memória, atualizada periodicamente.",
        "O preço é o **frescor**: um resultado em cache ou um documento recém-publicado podem demorar a aparecer. Para notícias, o TTL é curto e há índice near-real-time; para o resto, vale o batch.",
      ],
      changes: ["+ cache de consultas antes do roteador", "Consulta popular não chega aos shards"],
      metrics: m3(["Consulta popular", "responde do cache", "ok"], ["Invalidação", "TTL"], ["Frescor", "eventual", "warn"]),
      focus: ["cache", "router"],
      stage: {
        mode: "iso",
        entities: gs({ serv: true, cache: true, shards: 4, s: { cache: "hi" }, b: { cache: [badge("hit: sem shards", "ok")] } }),
        links: [link("user", "cache"), link("cache", "router"), ...GS_SHARDS(4)],
        flows: [flow("user", "cache", 2), flow("cache", "user", 1, { kind: "data" })],
      },
    },
    // 10
    {
      kind: "resumo",
      nav: "Resumo",
      title: "Índice particionado, ranking em duas fases e p99 protegido",
      body: [
        "Crawler → parser → indexador → **índice invertido particionado por documento**; consulta passa pelo cache, vai ao roteador, faz *scatter* nos shards, *gather* dos top-k e **rerank**. A cauda é contida com timeout por shard, resultado parcial e hedged requests em réplicas.",
        "Gargalos: fan-out de posting lists, cauda longa, ranking e atualização. Mitigações: top-k cedo, cache e poda.",
      ],
      changes: ["Diagrama completo, sem animação", "Cache, roteador, shards e reranking"],
      metrics: m3(["Partição", "por documento"], ["Cauda", "timeout + hedge", "ok"], ["Ranking", "duas fases"]),
      stage: {
        mode: "iso",
        entities: gs({ serv: true, cache: true, rank: true, shards: 4, rep: true, s: { user: "ok", cache: "ok", router: "ok", rank: "ok", sh1: "ok", sh2: "ok", sh3: "ok", sh4: "ok", sh3b: "ok" } }),
        links: [link("user", "cache"), link("cache", "router"), ...GS_SHARDS(4), link("router", "rank"), link("router", "sh3b")],
      },
    },
  ],
};
