/**
 * Cenas do módulo "Autoscaling" da trilha Kubernetes, aulas 30 e 31 (isométricas com gráfico, shell kubectl).
 * hpaEOAlgoritmo: a fórmula ceil(atuais x uso / alvo), a tolerância de 10%, pods sem métrica e o teto de réplicas.
 * stabilizationVpaEClusterAutoscaler: janela de estabilização, policies, VPA e Cluster Autoscaler.
 * As saídas do HPA vêm de um k3s 1.34.1 de teste (metrics-server embutido). O gráfico da aula 30 usa a simulação em Java
 * da aula (valores ilustrativos); o da janela de 300 s usa a medição do laboratório. VPA e Cluster Autoscaler seguem a
 * documentação (o k3s de teste não os instala).
 */
import type { Badge, IsoEntity, IsoFlow, IsoLink, Metric, SceneDef, SceneStep, Status } from "../types";
import type { BarsPanel, ChartPanel } from "@/lib/visualizers/types";
import { box, flow, link } from "../kit/common";
import { at, node, nodeRow, pod, podRes, SLOT } from "../kit/k8s";

type Tone4 = "ok" | "warn" | "bad" | "info";
const badge = (text: string, tone: Tone4): Badge => ({ text, tone });

type SlotName = keyof typeof SLOT;
const POD_SLOTS: [string, SlotName][] = [
  ["n1", "A"], ["n1", "B"], ["n1", "C"], ["n1", "D"],
  ["n2", "A"], ["n2", "B"], ["n2", "C"], ["n2", "D"],
];

type PodQ = { meter?: number; status?: Status; badges?: Badge[] };

// =====================================================================================
// Cena 30: HPA e o algoritmo (isométrica + gráfico)
// =====================================================================================

type Q30 = {
  pods: PodQ[];
  hpa?: { status?: Status; badges?: Badge[] };
  ms?: boolean;
  deploy?: { badges?: Badge[]; status?: Status };
};

function entidades30(q: Q30): IsoEntity[] {
  const out: IsoEntity[] = [node("n1", "node-1", ...nodeRow(0)), node("n2", "node-2", ...nodeRow(1))];
  q.pods.forEach((p, i) => {
    const [parent, slot] = POD_SLOTS[i];
    out.push(pod(`p${i + 1}`, parent, slot, `pod-${i + 1}`, podRes(`php-apache-6f9b6b7987-${i + 1}`, `10.42.0.${10 + i}`, parent === "n1" ? "node-1" : "node-2"), { tone: "arcane", meter: p.meter, status: p.status, badges: p.badges }));
  });
  if (q.ms) out.push(box("ms", ...at(-6, -9), "eye", "metrics-server", { size: "md", tone: "sky" }));
  out.push(box("hpa", ...at(5.2, -9), "gauge", "HPA php-apache", { size: "md", tone: "ember", status: q.hpa?.status, badges: q.hpa?.badges }));
  out.push(box("deploy", ...at(16.4, -9), "layers", "Deployment", { size: "md", tone: "arcane", status: q.deploy?.status, badges: q.deploy?.badges }));
  return out;
}

const stage30 = (q: Q30, links: IsoLink[] = [], flows: IsoFlow[] = []): SceneStep["stage"] => ({ mode: "iso", entities: entidades30(q), links, flows });

const podsN = (n: number, meter: number, extra: Partial<PodQ> = {}): PodQ[] => Array.from({ length: n }, () => ({ meter, ...extra }));

// simulação da aula (demanda total de 500m, 800m e 300m; request de 200m, alvo de 50%)
const SIM = [
  { r: 0, repl: 1, util: 250 },
  { r: 1, repl: 5, util: 50 },
  { r: 2, repl: 5, util: 50 },
  { r: 3, repl: 5, util: 50 },
  { r: 4, repl: 5, util: 80 },
  { r: 5, repl: 8, util: 50 },
  { r: 6, repl: 8, util: 50 },
  { r: 7, repl: 8, util: 19 },
  { r: 8, repl: 3, util: 50 },
];
const chart30 = (until: number): ChartPanel => ({
  kind: "chart",
  label: "Utilização (% do request) e réplicas por rodada de 15 s (simulação da aula)",
  xLabel: "rodada",
  yLabel: "% / réplicas",
  series: [
    { label: "Utilização", points: SIM.filter((s) => s.r <= until).map((s) => [s.r, s.util] as [number, number]), tone: "compare" },
    { label: "Réplicas", points: SIM.filter((s) => s.r <= until).map((s) => [s.r, s.repl] as [number, number]), tone: "active" },
  ],
  markerX: until,
});

const m30 = (replicas: number | string, util: string, alvo = "50%", tone?: Metric["tone"]): Metric[] => [
  { id: "repl", label: "Réplicas", value: replicas },
  { id: "util", label: "Utilização", value: util, tone },
  { id: "alvo", label: "Alvo", value: alvo },
];

const HPA_EVENTS = [
  "Events:",
  "  Type     Reason                        Message",
  "  ----     ------                        -------",
  "  Warning  FailedGetResourceMetric       failed to get cpu utilization: unable to get metrics for resource cpu: no metrics returned from resource metrics API",
  "  Normal   SuccessfulRescale             New size: 4; reason: cpu resource utilization (percentage of request) above target",
  "  Normal   SuccessfulRescale             New size: 5; reason: cpu resource utilization (percentage of request) above target",
  "  Normal   SuccessfulRescale             New size: 6; reason: cpu resource utilization (percentage of request) above target",
].join("\n");

export const hpaEOAlgoritmo: SceneDef = {
  title: "HPA: metrics-server e o algoritmo de réplicas",
  summary: "O HPA mede a CPU relativa aos requests, aplica ceil(atuais × uso / alvo) com 10% de tolerância, sobe em degraus quando há pods sem métrica e para no maxReplicas.",
  shell: "kubectl",
  goals: [
    { text: "Entender a cadeia kubelet, metrics-server e HPA", step: 2 },
    { text: "Aplicar a fórmula e a tolerância de 10%", step: 6 },
    { text: "Saber por que a subida acontece em degraus", step: 5 },
    { text: "Reconhecer o teto de réplicas atingido", step: 9 },
  ],
  steps: [
    // 1
    {
      kind: "contexto",
      nav: "Um pod no limite",
      title: "O tráfego chega e um pod só não dá conta",
      body: [
        "O `php-apache` tem **1 réplica**, com `requests.cpu: 200m` e `limits.cpu: 500m`. O pico de tráfego a leva ao limite: 500m de CPU, ou **250%** do request.",
        "Em vez de alguém rodar `kubectl scale`, um **HPA** (HorizontalPodAutoscaler) vai ajustar o número de réplicas por conta própria, buscando uma utilização média de 50%.",
      ],
      changes: ["1 pod a 250% do request", "+ HPA com alvo de 50%"],
      metrics: m30(1, "250%", "50%", "bad"),
      focus: ["p1", "hpa", "deploy"],
      extra: [chart30(0)],
      terminal: { suggest: ["kubectl get hpa"], outputs: { "kubectl get hpa": "NAME         REFERENCE               TARGETS         MINPODS   MAXPODS   REPLICAS   AGE\nphp-apache   Deployment/php-apache   cpu: 250%/50%   1         6         1          68s" } },
      stage: stage30({ pods: [{ meter: 100, status: "warn", badges: [badge("500m / 200m", "warn")] }], hpa: { badges: [badge("alvo 50%", "info")] } }, [link("hpa", "deploy", { style: "dashed", tone: "ember" })]),
    },
    // 2
    {
      kind: "conceito",
      nav: "As métricas",
      title: "De onde vêm os números",
      body: [
        "O **kubelet** expõe o consumo dos containers; o **metrics-server** o coleta de todos os nodes a cada cerca de **15 s**, guarda só o valor mais recente e o serve pela API `metrics.k8s.io` (é o que alimenta o `kubectl top`). O laço do **HPA** lê essa API a cada **15 s**.",
        "Dois atrasos de até 15 s se somam antes de uma decisão, fora o tempo de o pod novo ficar pronto: o HPA não reage em segundos.",
      ],
      callout: { kind: "bom-saber", text: "Sem o metrics-server, `kubectl top` e o HPA de CPU falham com `no metrics returned from resource metrics API`." },
      changes: ["+ metrics-server (coleta a cada ~15 s)", "HPA lê a API metrics.k8s.io a cada 15 s"],
      metrics: m30(1, "250%", "50%", "bad"),
      focus: ["ms", "hpa", "p1"],
      extra: [chart30(0)],
      terminal: { suggest: ["kubectl top pods"], outputs: { "kubectl top pods": "NAME                         CPU(cores)   MEMORY(bytes)\nphp-apache-6f9b6b7987-x5w6z   403m         15Mi" } },
      stage: stage30({ pods: [{ meter: 100, status: "warn" }], ms: true, hpa: { badges: [badge("lê a cada 15 s", "info")] } }, [link("hpa", "deploy", { style: "dashed", tone: "ember" }), link("ms", "hpa", { tone: "sky" })], [flow("p1", "ms", 1, { kind: "data" }), flow("ms", "hpa", 1, { kind: "data" })]),
    },
    // 3
    {
      kind: "conceito",
      nav: "O denominador",
      title: "A utilização é relativa ao request",
      body: [
        "Um pod que consome **403m** com `requests.cpu: 200m` está a **201%**: a conta é consumo dividido pelo request, **somada entre os containers** do pod. Um sidecar sem request invalida a métrica.",
        "Sem `requests.cpu`, o HPA não tem denominador e mostra `<unknown>` com o evento `missing request for cpu`.",
      ],
      callout: { kind: "atencao", text: "O request é o denominador: um valor alto demais faz a utilização parecer baixa, e o HPA nunca escala." },
      changes: ["403m ÷ 200m = 201%", "Sem request: <unknown>"],
      metrics: m30(1, "201%", "50%", "bad"),
      focus: ["p1", "hpa"],
      extra: [chart30(0)],
      terminal: { suggest: ["kubectl get hpa"], outputs: { "kubectl get hpa": "NAME         REFERENCE               TARGETS         MINPODS   MAXPODS   REPLICAS   AGE\nphp-apache   Deployment/php-apache   cpu: 201%/50%   1         6         1          68s" } },
      stage: stage30({ pods: [{ meter: 100, status: "warn", badges: [badge("403m / 200m", "warn")] }], ms: true, hpa: { badges: [badge("201% / 50%", "warn")] } }, [link("hpa", "deploy", { style: "dashed", tone: "ember" }), link("ms", "hpa", { tone: "sky" })]),
    },
    // 4
    {
      kind: "solucao",
      nav: "A fórmula",
      title: "ceil(atuais × uso ÷ alvo)",
      body: [
        "O HPA calcula `desiredReplicas = ceil(1 × 250 / 50) = 5`. O `ceil` arredonda sempre **para cima**: o HPA prefere um pod a mais.",
        "O Deployment recebe 5 réplicas, e o ReplicaSet cria os pods. Cada um passa a consumir uma fatia da demanda: 100m, ou 50% do request.",
      ],
      cmd: "kubectl get hpa php-apache -w",
      changes: ["ceil(1 × 250 ÷ 50) = 5", "+ 4 pods", "Utilização cai para 50%"],
      metrics: m30(5, "50%", "50%", "ok"),
      focus: ["hpa", "deploy", "p5"],
      extra: [chart30(1)],
      stage: stage30(
        { pods: [...podsN(1, 50), ...podsN(4, 50, { status: "new" })], ms: true, hpa: { status: "new", badges: [badge("ceil(1×250/50)=5", "info")] }, deploy: { badges: [badge("replicas 5", "info")] } },
        [link("hpa", "deploy", { tone: "ember" }), link("ms", "hpa", { tone: "sky" })],
        [flow("hpa", "deploy", 1, { kind: "data" })],
      ),
    },
    // 5
    {
      kind: "conceito",
      nav: "Em degraus",
      title: "No laboratório, a subida foi em degraus",
      body: [
        "No k3s, a sequência foi **1 → 4 → 5 → 6**, e não direto ao número final. Os pods novos ainda não têm métrica: na subida, o HPA os trata como se consumissem **0%** do alvo, o que **amortece** a decisão; na descida, como 100%.",
        "O `<unknown>` do começo também aparece: é o metrics-server ainda sem dados, com o evento `FailedGetResourceMetric`. Some sozinho em cerca de um minuto.",
      ],
      changes: ["Pods novos sem métrica: 0% (subida)", "Eventos: New size 4, 5 e 6"],
      metrics: m30("4 → 5 → 6", "250% → 118%", "50%", "warn"),
      focus: ["p2", "p3", "p4"],
      extra: [chart30(1)],
      terminal: { suggest: ["kubectl describe hpa php-apache"], outputs: { "kubectl describe hpa php-apache": HPA_EVENTS } },
      stage: stage30(
        { pods: [{ meter: 100 }, { meter: 0, status: "muted", badges: [badge("sem métrica", "warn")] }, { meter: 0, status: "muted" }, { meter: 0, status: "muted" }], ms: true, hpa: { badges: [badge("4 pods: 1 com métrica", "info")] } },
        [link("hpa", "deploy", { tone: "ember" }), link("ms", "hpa", { tone: "sky" })],
        [flow("hpa", "deploy", 1, { kind: "data" })],
      ),
    },
    // 6
    {
      kind: "conceito",
      nav: "Tolerância",
      title: "Dentro de 10%, o HPA não faz nada",
      body: [
        "Com 5 réplicas a 50%, a razão é 1,0 e o HPA **para**. A tolerância (`--horizontal-pod-autoscaler-tolerance`, padrão 0,1) evita mexer por ruído: 4 réplicas a 54% (razão 1,08) ficam como estão, e a 56% (razão 1,12) viram `ceil(4 × 1,12) = 5`.",
        "Esse é o equilíbrio: a mesma demanda em outro número de pods dá a mesma utilização por pod.",
      ],
      changes: ["razão = 1,0: sem mudança", "|1 − razão| ≤ 0,1 não age"],
      metrics: m30(5, "50%", "50%", "ok"),
      focus: ["hpa", "p3"],
      extra: [chart30(3)],
      stage: stage30(
        { pods: podsN(5, 50), ms: true, hpa: { badges: [badge("dentro da tolerância", "ok")] } },
        [link("hpa", "deploy", { tone: "ember" }), link("ms", "hpa", { tone: "sky" })],
      ),
    },
    // 7
    {
      kind: "problema",
      nav: "A demanda sobe",
      title: "A demanda sobe de 500m para 800m",
      body: [
        "Com a mesma quantidade de pods, cada um passa a consumir 160m: **80%** do request, contra um alvo de 50%. A razão é 1,6, fora da tolerância.",
        "O HPA pede `ceil(5 × 80 / 50) = ceil(8) = 8` réplicas. A cada 15 s ele repete o cálculo, e a cada resultado diferente de 5 ele age.",
      ],
      changes: ["Utilização 50% → 80%", "ceil(5 × 80 ÷ 50) = 8"],
      metrics: m30(5, "80%", "50%", "warn"),
      focus: ["hpa", "p3"],
      extra: [chart30(4)],
      stage: stage30(
        { pods: podsN(5, 80, { status: "warn" }), ms: true, hpa: { status: "warn", badges: [badge("ceil(5×80/50)=8", "warn")] } },
        [link("hpa", "deploy", { tone: "ember" }), link("ms", "hpa", { tone: "sky" })],
      ),
    },
    // 8
    {
      kind: "solucao",
      nav: "Novo equilíbrio",
      title: "Oito réplicas, 50% de novo",
      body: [
        "Com 8 réplicas, a mesma demanda de 800m se divide em 100m por pod, e a utilização volta a **50%**. O HPA para de novo.",
        "Quando a demanda cai para 300m, a utilização por pod vai a 19% (18,75%) e o pedido é `ceil(8 × 18,75 / 50) = 3`: a descida passa por uma **janela de estabilização** de 5 minutos (aula 31), e por isso o gráfico mostra o pedido, não o que o HPA aplica na hora.",
      ],
      changes: ["+ 3 pods (8 réplicas)", "Utilização 50%"],
      metrics: m30(8, "50%", "50%", "ok"),
      focus: ["hpa", "p8"],
      extra: [chart30(6)],
      stage: stage30(
        { pods: [...podsN(5, 50), ...podsN(3, 50, { status: "new" })], ms: true, hpa: { badges: [badge("8 réplicas", "ok")] }, deploy: { badges: [badge("replicas 8", "info")] } },
        [link("hpa", "deploy", { tone: "ember" }), link("ms", "hpa", { tone: "sky" })],
      ),
    },
    // 9
    {
      kind: "tradeoff",
      nav: "O teto",
      title: "maxReplicas atingido: o HPA não resolve o que falta",
      body: [
        "No laboratório (`maxReplicas: 6`), a carga contínua deixou os 6 pods a **105%-117%** para um alvo de 50%: o HPA queria uns 13 e não podia. O serviço satura, e a condição `ScalingLimited` com `TooManyReplicas` é o sinal.",
        "É um alerta que vale ter: o HPA nunca ultrapassa o `maxReplicas`, mesmo que o serviço esteja caindo. Os limites são decisão de custo e de capacidade, e não do algoritmo.",
      ],
      callout: { kind: "atencao", text: "Alerte sobre `ScalingLimited: TooManyReplicas`: o teto foi atingido e a utilização continua acima do alvo." },
      changes: ["6 pods, 105%-117% do request", "ScalingLimited: TooManyReplicas"],
      metrics: m30(6, "112%", "50%", "bad"),
      focus: ["hpa", "p6"],
      extra: [chart30(8)],
      terminal: { suggest: ["kubectl get hpa"], outputs: { "kubectl get hpa": "NAME         REFERENCE               TARGETS          MINPODS   MAXPODS   REPLICAS   AGE\nphp-apache   Deployment/php-apache   cpu: 112%/50%    1         6         6          9m" } },
      stage: stage30(
        { pods: podsN(6, 100, { status: "warn" }), ms: true, hpa: { status: "bad", badges: [badge("maxReplicas 6", "bad")] }, deploy: { badges: [badge("replicas 6", "info")] } },
        [link("hpa", "deploy", { tone: "rose" }), link("ms", "hpa", { tone: "sky" })],
      ),
    },
    // 10
    {
      kind: "resumo",
      nav: "Resumo",
      title: "O que o HPA faz, e o que ele não faz",
      body: [
        "`desiredReplicas = ceil(atuais × atual ÷ alvo)`, a cada 15 s, com 10% de tolerância, limitado a `min` e `max`. A CPU é relativa ao **request**, e pods sem métrica entram de forma conservadora.",
        "Requests honestos, alvo com folga (50% a 70%) e readiness séria. O HPA muda réplicas; **capacidade** dos nodes e **tamanho** dos requests são outros assuntos (aula 31).",
      ],
      metrics: m30("min 1, max 6", "~50%", "50%"),
      extra: [
        {
          kind: "grid",
          label: "Os ritmos do HPA",
          colHeaders: ["Peça", "Período", "Observação"],
          rows: [
            ["metrics-server", "~15 s", "só o valor mais recente"],
            ["laço do HPA", "15 s", "`--horizontal-pod-autoscaler-sync-period`"],
            ["tolerância", "10%", "`--horizontal-pod-autoscaler-tolerance`"],
            ["janela de descida", "300 s (padrão)", "a subida usa 0 s"],
          ],
        },
      ],
      focus: ["hpa", "deploy"],
      stage: stage30({ pods: podsN(5, 50), ms: true, hpa: { badges: [badge("alvo 50%", "info")] } }, [link("hpa", "deploy", { tone: "ember" }), link("ms", "hpa", { tone: "sky" })]),
    },
  ],
};

// =====================================================================================
// Cena 31: estabilização, VPA e Cluster Autoscaler (isométrica + gráfico)
// =====================================================================================

type Q31 = {
  nodes?: 2 | 3;
  pods?: (PodQ | null)[]; // p1..p12; null = não existe
  pendentes?: number[]; // índices (0-based) de pods Pending, fora dos nodes
  hpa?: { status?: Status; badges?: Badge[] };
  ca?: { status?: Status; badges?: Badge[] };
  cloud?: boolean;
  vpa?: { status?: Status; badges?: Badge[] };
  node3Status?: Status;
  podsLabel?: string;
};

const POD_SLOTS31: [string, SlotName][] = [
  ["n1", "A"], ["n1", "B"], ["n1", "C"], ["n1", "D"],
  ["n2", "A"], ["n2", "B"], ["n2", "C"], ["n2", "D"],
  ["n3", "A"], ["n3", "B"], ["n3", "C"], ["n3", "D"],
];

function entidades31(q: Q31): IsoEntity[] {
  const out: IsoEntity[] = [node("n1", "node-1", ...nodeRow(0)), node("n2", "node-2", ...nodeRow(1))];
  if ((q.nodes ?? 2) === 3) out.push(node("n3", "node-3", ...nodeRow(2), { status: q.node3Status }));
  (q.pods ?? []).forEach((p, i) => {
    if (!p) return;
    if (q.pendentes?.includes(i)) {
      out.push(box(`p${i + 1}`, ...at(-4 + (i % 3) * 8, -18), "box", `pod-${i + 1}`, { size: "sm", tone: "arcane", status: "warn", badges: [badge("Pending", "warn")], res: { kind: "pod", name: `api-6d5f7c9b8-${i + 1}`, ready: "0/1", status: "Pending", restarts: 0, age: "20s" } }));
      return;
    }
    const [parent, slot] = POD_SLOTS31[i];
    out.push(pod(`p${i + 1}`, parent, slot, `pod-${i + 1}`, podRes(`api-6d5f7c9b8-${i + 1}`, `10.42.0.${10 + i}`, `node-${parent.slice(1)}`), { tone: "arcane", meter: p.meter, status: p.status, badges: p.badges }));
  });
  out.push(box("hpa", ...at(-6, -9), "gauge", "HPA api", { size: "md", tone: "ember", status: q.hpa?.status, badges: q.hpa?.badges }));
  if (q.ca) out.push(box("ca", ...at(16.4, -9), "scale", "Cluster Autoscaler", { size: "md", tone: "sky", status: q.ca.status, badges: q.ca.badges }));
  if (q.cloud) out.push(box("cloud", ...at(27, -9), "cloud", "API da nuvem", { size: "md", tone: "zinc" }));
  if (q.vpa) out.push(box("vpa", ...at(5.2, -9), "eye", "VPA api", { size: "md", tone: "mana", status: q.vpa.status, badges: q.vpa.badges }));
  return out;
}

const stage31 = (q: Q31, links: IsoLink[] = [], flows: IsoFlow[] = []): SceneStep["stage"] => ({ mode: "iso", entities: entidades31(q), links, flows });
const pods31 = (n: number, o: PodQ = {}): PodQ[] => Array.from({ length: n }, () => ({ ...o }));

// simulação em Java da aula: demanda alterna entre 600 e 200 (% de um pod) a cada 30 s
const JANELA0 = [6, 2, 6, 2, 6, 2, 6, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2];
const JANELA300 = [6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 2, 2, 2, 2, 2];
const flapChart = (comJanela: boolean): ChartPanel => ({
  kind: "chart",
  label: "Réplicas a cada 30 s com a demanda alternando entre pico e vale (simulação da aula)",
  xLabel: "segundos",
  yLabel: "réplicas",
  series: [
    { label: "janela 0 s", points: JANELA0.map((v, i) => [i * 30, v] as [number, number]), tone: "bad" },
    ...(comJanela ? [{ label: "janela 300 s", points: JANELA300.map((v, i) => [i * 30, v] as [number, number]), tone: "done" as const }] : []),
  ],
});
const janelaBars: BarsPanel = {
  kind: "bars",
  label: "Recomendações dentro da janela de 300 s (t = 310 s)",
  values: [4, 2, 2],
  tones: { 0: "done", 1: "default", 2: "default" },
  pointers: [{ index: 0, label: "maior: piso da descida" }, { index: 1, label: "t=200 s" }, { index: 2, label: "agora" }],
};
// medição do laboratório depois de remover a carga (t = 0 é a remoção)
const realChart: ChartPanel = {
  kind: "chart",
  label: "Laboratório: depois de remover a carga (segundos)",
  xLabel: "segundos",
  yLabel: "% e réplicas ×10",
  series: [
    { label: "utilização %", points: [[0, 104], [34, 101], [50, 82], [66, 11], [83, 0], [600, 0]], tone: "compare" },
    { label: "réplicas ×10", points: [[0, 60], [356, 60], [373, 20], [391, 10], [600, 10]], tone: "active" },
  ],
  markerX: 373,
};

const m31 = (a: string | number, b: string, c: string, toneB?: Metric["tone"]): Metric[] => [
  { id: "a", label: "Réplicas", value: a },
  { id: "b", label: "Nodes", value: b, tone: toneB },
  { id: "c", label: "Situação", value: c },
];

const DESCRIBE_BEHAVIOR = [
  "Behavior:",
  "  Scale Up:",
  "    Stabilization Window: 0 seconds",
  "    Select Policy: Max",
  "    Policies:",
  "      - Type: Percent  Value: 100  Period: 15 seconds",
  "  Scale Down:",
  "    Stabilization Window: 60 seconds",
  "    Select Policy: Max",
  "    Policies:",
  "      - Type: Pods  Value: 1  Period: 30 seconds",
].join("\n");

export const stabilizationVpaEClusterAutoscaler: SceneDef = {
  title: "Janela de estabilização, VPA e Cluster Autoscaler",
  summary: "A janela de 300 s evita o flapping ao descer só até a maior recomendação recente; o HPA não cria nodes (o Cluster Autoscaler cria) e o VPA ajusta os requests.",
  shell: "kubectl",
  goals: [
    { text: "Ver o flapping e a janela de estabilização", step: 2 },
    { text: "Ler behavior: janela e policies", step: 4 },
    { text: "Entender quando faltam nodes (Pending) e o Cluster Autoscaler", step: 7 },
    { text: "Saber o que o VPA faz e quando não combiná-lo com o HPA", step: 9 },
  ],
  steps: [
    // 1
    {
      kind: "problema",
      nav: "Flapping",
      title: "A demanda oscila, e as réplicas também",
      body: [
        "O tráfego alterna a cada 30 s entre um pico (6 réplicas) e um vale (2 réplicas). Sem janela, o HPA acompanha **cada** recomendação: sobe para 6, desce para 2, sobe de novo, com um pod sendo criado e destruído a cada rodada.",
        "É o **flapping**: cada subida paga o início do pod (e o aquecimento da JVM), e cada descida joga fora essa capacidade logo antes do próximo pico.",
      ],
      changes: ["Réplicas: 6, 2, 6, 2, 6...", "8 mudanças em 4 minutos"],
      metrics: m31("6 ↔ 2", "2", "oscilando", "warn"),
      focus: ["hpa", "p1"],
      extra: [flapChart(false)],
      stage: stage31({ pods: pods31(6, { meter: 60 }), hpa: { status: "warn", badges: [badge("janela 0 s", "warn")] } }, [link("hpa", "p1", { style: "dashed", tone: "rose" })]),
    },
    // 2
    {
      kind: "solucao",
      nav: "Janela de 300 s",
      title: "A janela de estabilização segura a descida",
      body: [
        "Com `stabilizationWindowSeconds: 300` (o padrão da **descida**), o HPA guarda as recomendações dos últimos 5 minutos e só reduz até a **maior** delas. Enquanto um pico recente estiver na janela, as 6 réplicas ficam.",
        "No fim da série, quando o vale dura mais de 300 s, a descida acontece de uma vez. A **subida** não usa janela (0 s por padrão): reagir ao pico é urgente, e esperar é o que se quer só na descida.",
      ],
      callout: { kind: "chave", text: "Subir é imediato; descer só até o maior valor recomendado nos últimos 300 s." },
      changes: ["janela 300 s: 6 réplicas estáveis", "2 mudanças no total"],
      metrics: m31("6 → 2", "2", "estável", "ok"),
      focus: ["hpa"],
      extra: [flapChart(true)],
      stage: stage31({ pods: pods31(6, { meter: 60 }), hpa: { status: "ok", badges: [badge("janela 300 s", "ok")] } }, [link("hpa", "p1", { style: "dashed", tone: "ember" })]),
    },
    // 3
    {
      kind: "conceito",
      nav: "O piso da descida",
      title: "O piso é o maior valor recomendado na janela",
      body: [
        "A cada rodada, o HPA guarda `(instante, recomendação)`. A recomendação para a descida é o **maior** valor com instante **depois** de `agora − janela`. Aos 310 s, o 8 de t=0 já saiu: sobram 4 (t=100 s), 2 e 2, e o piso é 4.",
        "O exercício do módulo, `k8s-algoritmo-do-hpa`, implementa exatamente isso, com o relógio injetado.",
      ],
      changes: ["recomendações: 8 (t=0, fora), 4, 2, 2", "piso da descida = 4"],
      metrics: m31("8 → 4", "2", "desce até 4"),
      focus: ["hpa"],
      extra: [janelaBars],
      stage: stage31({ pods: pods31(8, { meter: 25 }), hpa: { badges: [badge("piso 4", "info")] } }, [link("hpa", "p1", { style: "dashed", tone: "ember" })]),
    },
    // 4
    {
      kind: "conceito",
      nav: "behavior",
      title: "behavior: janela, policies e selectPolicy",
      body: [
        "O campo `behavior` do HPA v2 configura a subida e a descida separadamente: a **janela** e uma lista de **policies** (`Pods` ou `Percent` por `periodSeconds`), com `selectPolicy: Max` (padrão), `Min` ou `Disabled`.",
        "O `describe` mostra o que vale: aqui a subida pode dobrar a cada 15 s, e a descida remove **1 pod a cada 30 s**, depois de uma janela de 60 s. Isso suaviza a descida, mesmo depois que a janela libera.",
      ],
      cmd: "kubectl describe hpa php-apache",
      changes: ["+ behavior.scaleDown: janela 60 s", "+ policy: 1 pod a cada 30 s"],
      metrics: m31("6 → 1", "2", "descida gradual"),
      focus: ["hpa"],
      terminal: { suggest: ["kubectl describe hpa php-apache"], outputs: { "kubectl describe hpa php-apache": DESCRIBE_BEHAVIOR } },
      extra: [
        {
          kind: "grid",
          label: "Padrões do behavior",
          colHeaders: ["", "Janela", "Policies (selectPolicy Max)"],
          rows: [
            ["Subida", "0 s", "+100% ou +4 pods a cada 15 s"],
            ["Descida", "300 s", "−100% a cada 15 s"],
          ],
        },
      ],
      stage: stage31({ pods: pods31(6, { meter: 20 }), hpa: { badges: [badge("1 pod / 30 s", "info")] } }, [link("hpa", "p1", { style: "dashed", tone: "ember" })]),
    },
    // 5
    {
      kind: "conceito",
      nav: "A medição real",
      title: "No laboratório: 5 minutos depois do último pico",
      body: [
        "Depois de remover a carga, a utilização caiu a **0% em cerca de 80 s**, mas as 6 réplicas **só desceram aos ~370 s**: a recomendação alta mais recente tinha ~300 s, e saiu da janela. Em seguida, `New size: 2` e, 15 s depois, `New size: 1` (*All metrics below target*).",
        "O custo é capacidade ociosa por 5 minutos; o ganho é não perder réplicas para um pico que volta. Para tráfego muito variável, esse tempo costuma valer a pena.",
      ],
      changes: ["utilização 0% aos ~80 s", "réplicas 6 até ~370 s", "6 → 2 → 1"],
      metrics: m31("6 → 2 → 1", "2", "janela de 300 s"),
      focus: ["hpa"],
      terminal: {
        suggest: ["kubectl get events --field-selector reason=SuccessfulRescale"],
        outputs: { "kubectl get events --field-selector reason=SuccessfulRescale": "LAST SEEN   TYPE     REASON              OBJECT                          MESSAGE\n8m32s        Normal   SuccessfulRescale   horizontalpodautoscaler/php-apache   New size: 2; reason: All metrics below target\n8m17s        Normal   SuccessfulRescale   horizontalpodautoscaler/php-apache   New size: 1; reason: All metrics below target" },
      },
      extra: [realChart],
      stage: stage31({ pods: pods31(6, { meter: 2 }), hpa: { badges: [badge("0% há 5 min", "info")] } }, [link("hpa", "p1", { style: "dashed", tone: "ember" })]),
    },
    // 6
    {
      kind: "problema",
      nav: "Sem lugar",
      title: "O HPA pediu mais pods, e não há nodes",
      body: [
        "O HPA escalou a `api` para 9 réplicas, mas os dois nodes têm requests demais reservados. Três pods ficam **Pending**, com o evento do scheduler `0/2 nodes are available: 2 Insufficient cpu`.",
        "O HPA muda o **número de pods**; criar **nodes** não é com ele. Sem outra peça, o serviço continua sem a capacidade que o gráfico pediu.",
      ],
      changes: ["+ 3 pods Pending (Insufficient cpu)", "2 nodes sem espaço"],
      metrics: m31(9, "2", "3 Pending", "bad"),
      focus: ["p7", "p9", "p10"],
      terminal: {
        suggest: ["kubectl get pods"],
        outputs: { "kubectl get pods": "NAME            READY   STATUS    RESTARTS   AGE\napi-6d5f7c9b8-1   1/1     Running   0          9m\napi-6d5f7c9b8-8   1/1     Running   0          40s\napi-6d5f7c9b8-9   0/1     Pending   0          20s\napi-6d5f7c9b8-10  0/1     Pending   0          20s\napi-6d5f7c9b8-11  0/1     Pending   0          20s" },
      },
      stage: stage31(
        { pods: [...pods31(8, { meter: 90, status: "warn" }), {}, {}, {}], pendentes: [8, 9, 10], hpa: { status: "warn", badges: [badge("desejado 11", "warn")] } },
        [link("hpa", "p1", { style: "dashed", tone: "ember" })],
      ),
    },
    // 7
    {
      kind: "solucao",
      nav: "Cluster Autoscaler",
      title: "O Cluster Autoscaler cria o node",
      body: [
        "O **Cluster Autoscaler** observa pods **Pending por falta de recursos** e, se um novo node resolveria, aumenta o tamanho do grupo de nodes pela API da nuvem. O node entra, o scheduler agenda os 3 pods nele, e a capacidade chega.",
        "Ele só funciona onde há integração com um provedor (EKS, GKE, AKS e outros): o k3s do laboratório não o instala. O **Karpenter** é uma alternativa que escolhe e cria as instâncias diretamente, sem grupos de nodes pré-definidos.",
      ],
      callout: { kind: "bom-saber", text: "O Cluster Autoscaler reage a pods Pending e a nodes subutilizados, e não a CPU de node." },
      changes: ["+ node-3 criado pela nuvem", "3 pods Pending agendados"],
      metrics: m31(11, "3", "tudo Running", "ok"),
      focus: ["ca", "n3", "p9"],
      terminal: {
        suggest: ["kubectl get events --field-selector reason=TriggeredScaleUp"],
        outputs: { "kubectl get events --field-selector reason=TriggeredScaleUp": "LAST SEEN   TYPE     REASON             OBJECT                MESSAGE\n1m           Normal   TriggeredScaleUp   pod/api-6d5f7c9b8-9   pod triggered scale-up: [{ng-workers 2->3 (max: 10)}]" },
      },
      stage: stage31(
        { nodes: 3, node3Status: "new", pods: [...pods31(8, { meter: 60 }), { status: "new" }, { status: "new" }, { status: "new" }], hpa: { badges: [badge("11 réplicas", "ok")] }, ca: { status: "new", badges: [badge("2 → 3 nodes", "info")] }, cloud: true },
        [link("hpa", "p1", { style: "dashed", tone: "ember" }), link("ca", "cloud", { tone: "sky" })],
        [flow("ca", "cloud", 1, { kind: "data" }), flow("cloud", "n3", 1, { kind: "data" })],
      ),
    },
    // 8
    {
      kind: "conceito",
      nav: "Node de volta",
      title: "Nodes subutilizados saem do cluster",
      body: [
        "Quando a demanda cai e o HPA reduz as réplicas, o `node-3` fica quase vazio. Depois de um tempo (cerca de 10 minutos, configurável) abaixo de um limite de utilização dos **requests**, o Cluster Autoscaler o **esvazia** (drain) e o remove, se os pods puderem ser reagendados.",
        "O **PodDisruptionBudget** (aula 18) e a anotação `cluster-autoscaler.kubernetes.io/safe-to-evict: \"false\"` impedem a remoção; pods com `emptyDir` ou volumes locais também podem bloquear.",
      ],
      changes: ["node-3 subutilizado", "drain respeitando o PDB", "node-3 removido"],
      metrics: m31(6, "3 → 2", "economia", "ok"),
      focus: ["n3", "ca"],
      stage: stage31(
        { nodes: 3, node3Status: "muted", pods: [...pods31(6, { meter: 35 }), null, null, { status: "muted" }, null, null], ca: { badges: [badge("subutilizado", "info")] }, cloud: true, hpa: { badges: [badge("6 réplicas", "info")] } },
        [link("ca", "cloud", { tone: "sky" })],
        [flow("ca", "n3", 1, { kind: "data" })],
      ),
    },
    // 9
    {
      kind: "conceito",
      nav: "VPA",
      title: "VPA: ajusta o tamanho do request, não o número de pods",
      body: [
        "O **Vertical Pod Autoscaler** (um add-on com CRD, fora do Kubernetes) tem um *recommender* que observa o uso real e sugere `requests`, um *updater* que os aplica e um *admission controller* que os injeta em pods novos. O modo `Off` só **recomenda**; `Recreate`/`Auto` recria o pod; `InPlaceOrRecreate` tenta redimensionar sem recriar (beta no VPA 1.5, apoiado no *in-place resize* do Kubernetes, estável desde o 1.35).",
        "**Não** combine VPA e HPA na mesma métrica de CPU ou memória: um muda o denominador enquanto o outro mede com ele. O uso comum é o VPA em modo `Off` para descobrir os requests certos, e o HPA para as réplicas.",
      ],
      callout: { kind: "atencao", text: "VPA e HPA no mesmo recurso (CPU ou memória) brigam: escolha um por dimensão." },
      changes: ["+ VPA api (recomendação)", "request: 200m → 350m (sugestão)"],
      metrics: m31(6, "2", "requests ajustados"),
      focus: ["vpa", "p1"],
      stage: stage31(
        { pods: pods31(6, { meter: 55 }), vpa: { status: "new", badges: [badge("200m → 350m", "info")] }, hpa: { badges: [badge("alvo 50%", "info")] } },
        [link("vpa", "p1", { style: "dashed", tone: "mana" })],
      ),
    },
    // 10
    {
      kind: "resumo",
      nav: "Resumo",
      title: "Quem faz o quê no autoscaling",
      body: [
        "O **HPA** muda réplicas; a **janela de estabilização** protege a descida (300 s por padrão); o **Cluster Autoscaler** (ou o Karpenter) cria e remove **nodes**; o **VPA** ajusta os **requests**.",
        "Cada peça resolve uma dimensão: se uma falta, a outra não compensa. Pods Pending depois de uma subida do HPA apontam para o Cluster Autoscaler, e utilização estranha aponta para os requests.",
      ],
      metrics: m31("HPA", "CA", "VPA"),
      extra: [
        {
          kind: "grid",
          label: "As quatro peças",
          colHeaders: ["Peça", "O que muda", "Reage a"],
          rows: [
            ["HPA", "número de pods", "métrica relativa ao request"],
            ["VPA", "requests dos pods", "uso real de CPU e memória"],
            ["Cluster Autoscaler", "número de nodes", "pods Pending e nodes ociosos"],
            ["Karpenter", "instâncias (nodes)", "pods Pending, consolidação"],
          ],
        },
      ],
      focus: ["hpa", "vpa"],
      stage: stage31({ pods: pods31(6, { meter: 50 }), hpa: { badges: [badge("réplicas", "info")] }, vpa: { badges: [badge("requests", "info")] } }, [link("hpa", "p1", { style: "dashed", tone: "ember" }), link("vpa", "p1", { style: "dashed", tone: "mana" })]),
    },
  ],
};
