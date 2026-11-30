/**
 * Cenas do módulo "Arquitetura e primeiro cluster" da trilha Kubernetes (shell kubectl).
 * porQueKubernetes: isométrica (por-que-kubernetes).
 * controlPlane: sequência (control-plane).
 * dataPlane: isométrica (data-plane).
 */
import type { Badge, IsoEntity, Metric, SceneDef, SceneStep, SeqLane, SeqMessage, SeqNote, Status } from "../types";
import { box, flow, link, users } from "../kit/common";
import { at, controlPlane, node, nodeRow, pod, podRes } from "../kit/k8s";

type Tone4 = "ok" | "warn" | "bad" | "info";
const info = (text: string): Badge => ({ text, tone: "info" });
const badge = (text: string, tone: Tone4): Badge => ({ text, tone });

// =====================================================================================
// Cena 1: por que Kubernetes
// =====================================================================================

type Q1 = {
  /** Um servidor só (passos 1 e 2) ou três nodes com control plane. */
  cluster?: boolean;
  /** Pods api por id: node, slot e status. */
  pods?: { id: string; node: "n1" | "n2" | "n3"; slot: "A" | "B" | "C"; status?: Status; age?: string }[];
  n1Dead?: boolean;
  n2Dead?: boolean;
  cpBadges?: Badge[];
  cpStatus?: Status;
  /** Passos 1 e 2: três apps no servidor único. */
  apps?: boolean;
  appsDead?: boolean;
  users?: boolean;
};

const NODE_NAME = { n1: "node-1", n2: "node-2", n3: "node-3" } as const;
const IPS = { n1: "10.244.1", n2: "10.244.2", n3: "10.244.3" } as const;

function api(p: NonNullable<Q1["pods"]>[number], i: number) {
  const nm = NODE_NAME[p.node];
  return pod(p.id, p.node, p.slot, p.id, podRes(`api-7d9c8b6f5-${["x2k9p", "b8t2n", "k3v9z", "m7q4w", "h5r8c", "d4s6j"][i % 6]}`, `${IPS[p.node]}.${10 + i}`, nm, { age: p.age ?? "5m", status: p.status === "dead" ? "Terminating" : "Running" }), { status: p.status, tone: "arcane" });
}

function entidades1(q: Q1): IsoEntity[] {
  const out: IsoEntity[] = [];
  if (!q.cluster) {
    out.push(node("n1", "servidor", ...nodeRow(0), { status: q.appsDead ? "dead" : undefined }));
    if (q.apps) {
      const s = q.appsDead ? ("dead" as Status) : undefined;
      out.push(pod("web", "n1", "A", "web", podRes("web", "172.17.0.2", "servidor"), { tone: "mana", icon: "globe", status: s }));
      out.push(pod("api-1", "n1", "B", "api", podRes("api", "172.17.0.3", "servidor"), { status: s }));
      out.push(pod("worker", "n1", "C", "worker", podRes("worker", "172.17.0.4", "servidor"), { tone: "ember", icon: "cog", status: s }));
    }
    if (q.users) out.push(users("users", ...at(0, -5.5), 4, "usuários", q.appsDead ? { status: "bad" } : {}));
    return out;
  }
  out.push(node("n1", "node-1", ...nodeRow(0), { status: q.n1Dead ? "dead" : undefined }));
  out.push(node("n2", "node-2", ...nodeRow(1), { status: q.n2Dead ? "dead" : undefined }));
  out.push(node("n3", "node-3", ...nodeRow(2)));
  out.push(controlPlane("cp", ...at(10.4, -6.5), { status: q.cpStatus, badges: q.cpBadges }));
  (q.pods ?? []).forEach((p, i) => out.push(api(p, i)));
  if (q.users) out.push(users("users", ...at(23, -6), 4, "usuários"));
  return out;
}

const m1 = (desejado: string, atual: string, tone?: Metric["tone"], disp = "100%", dispTone?: Metric["tone"]): Metric[] => [
  { id: "d", label: "Réplicas desejadas", value: desejado },
  { id: "a", label: "Réplicas atuais", value: atual, tone },
  { id: "h", label: "Disponibilidade", value: disp, tone: dispTone },
];

const P3 = [
  { id: "api-1", node: "n1", slot: "A" },
  { id: "api-2", node: "n2", slot: "A" },
  { id: "api-3", node: "n3", slot: "A" },
] as const;

const CREATE = "kubectl create deployment api --image=loja/api:1.0 --replicas=3";
const GET_DEPLOY = "kubectl get deploy api";
const deployOut = (ready: string, up: string, avail: string, age: string) =>
  ["NAME   READY   UP-TO-DATE   AVAILABLE   AGE", `api    ${ready}   ${up}            ${avail}           ${age}`].join("\n");
const NODES_OUT = (extra = "Ready") =>
  ["NAME     STATUS   ROLES           AGE   VERSION", "node-1   Ready    <none>          3d    v1.34.1", `node-2   ${extra.padEnd(8)} <none>          3d    v1.34.1`, "node-3   Ready    <none>          3d    v1.34.1"].join("\n");

export const porQueKubernetes: SceneDef = {
  title: "Por que Kubernetes: estado desejado e reconciliação",
  summary: "De um servidor que leva tudo consigo ao cluster em que você declara 3 réplicas e um laço de controllers corrige pods e nodes que falham, sem ninguém executar comandos.",
  shell: "kubectl",
  goals: [
    { text: "Ver por que um servidor só é um ponto único de falha", step: 2 },
    { text: "Entender o estado desejado e o laço de reconciliação", step: 4 },
    { text: "Acompanhar a correção da queda de um pod", step: 6 },
    { text: "Acompanhar a recuperação da queda de um node", step: 8 },
  ],
  steps: [
    // 1
    {
      kind: "contexto",
      nav: "Um servidor",
      title: "Três aplicações, um servidor, comandos à mão",
      body: [
        "A `loja` roda em um servidor: o site, a API e um worker, cada um iniciado com `docker run`. Funciona, e a equipe conhece cada comando de cabeça.",
        "Enquanto o tráfego é pequeno, o custo é baixo. As perguntas difíceis só aparecem quando alguma coisa falha ou quando o número de serviços cresce.",
      ],
      metrics: m1("3 (à mão)", "3", undefined, "100%", "ok"),
      focus: ["n1", "web", "api-1", "worker"],
      terminal: { suggest: ["docker ps"], outputs: { "docker ps": ["CONTAINER ID   IMAGE           STATUS         NAMES", "5d7a0c2e4b9f   loja/web:1.0    Up 12 days     web", "a3c9e1b7d205   loja/api:1.0    Up 12 days     api", "7e2b4f6a8c10   loja/worker:1.0 Up 12 days     worker"].join("\n") } },
      stage: { mode: "iso", entities: entidades1({ apps: true, users: true }), links: [link("users", "web")], flows: [flow("users", "web", 2), flow("web", "api-1", 1)] },
    },
    // 2
    {
      kind: "problema",
      nav: "Ponto único",
      title: "O servidor cai e leva tudo junto",
      body: [
        "Uma falha de disco às 3 da manhã e as três aplicações somem de uma vez. Ninguém sabe o que estava rodando em que versão, e a recuperação depende de alguém lembrar os comandos.",
        "Várias máquinas ajudariam, mas criam outro problema: quem decide em qual delas cada container roda, e quem repõe o que morrer?",
      ],
      metrics: m1("3 (à mão)", "0", "bad", "0%", "bad"),
      focus: ["n1", "users"],
      terminal: { suggest: ["docker ps"], outputs: { "docker ps": "Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?" } },
      stage: { mode: "iso", entities: entidades1({ apps: true, appsDead: true, users: true }), flows: [flow("users", "web", 2, { kind: "bad" })] },
    },
    // 3
    {
      kind: "solucao",
      nav: "Estado desejado",
      title: "Em vez de comandos, uma declaração",
      body: [
        "Agora são 3 nodes e um **control plane**. Você não escolhe onde cada container roda: **declara** o resultado (`api` com 3 réplicas) e entrega a declaração ao cluster, que a guarda como **estado desejado**.",
        "A declaração é um objeto, o **Deployment**. O que importa é a mudança de verbo: de \"execute isto\" para \"isto deve existir\".",
      ],
      callout: { kind: "chave", text: "No Kubernetes você descreve o que deve existir (spec), e o sistema escreve o que existe de fato (status)." },
      changes: ["+ 3 nodes e o control plane", "+ estado desejado: 3 réplicas"],
      metrics: m1("3", "0", "warn", "0%", "warn"),
      cmd: CREATE,
      focus: ["cp", "n1", "n2", "n3"],
      terminal: { suggest: [CREATE, GET_DEPLOY], outputs: { [CREATE]: "deployment.apps/api created", [GET_DEPLOY]: deployOut("0/3", "0", "0", "2s") } },
      stage: { mode: "iso", entities: entidades1({ cluster: true, cpBadges: [badge("desejado: 3", "info"), badge("atual: 0", "warn")], cpStatus: "new" }), flows: [] },
    },
    // 4
    {
      kind: "conceito",
      nav: "O laço",
      title: "Um laço compara o desejado com o atual",
      body: [
        "Os **controllers** do control plane repetem sempre o mesmo ciclo: ler o desejado (3), observar o atual (0), calcular a diferença e agir. Aqui, três pods são criados e o **scheduler** os espalha pelos nodes.",
        "Quando o atual alcança o desejado, a diferença é zero e nada mais acontece. O cluster está **convergido**.",
      ],
      changes: ["+ api-1, api-2 e api-3, um em cada node", "atual: 3"],
      metrics: m1("3", "3", "ok", "100%", "ok"),
      focus: ["cp", "api-1", "api-2", "api-3"],
      terminal: { suggest: ["kubectl get pods -o wide", GET_DEPLOY], outputs: { [GET_DEPLOY]: deployOut("3/3", "3", "3", "40s") } },
      stage: {
        mode: "iso",
        entities: entidades1({ cluster: true, cpBadges: [badge("desejado: 3", "info"), badge("atual: 3", "ok")], pods: P3.map((p) => ({ ...p, status: "new" as Status, age: "5s" })), users: true }),
        flows: [flow("users", "api-1", 1), flow("users", "api-2", 1), flow("users", "api-3", 1)],
      },
    },
    // 5
    {
      kind: "problema",
      nav: "Um pod morre",
      title: "Um pod morre: o atual diverge do desejado",
      body: [
        "O processo do `api-3` é morto por falta de memória. Agora há 2 pods vivos para 3 desejados.",
        "Ninguém precisou avisar o cluster. A diferença entre os dois estados existe e basta: é o que o laço enxerga na próxima leitura.",
      ],
      metrics: m1("3", "2", "warn", "67%", "warn"),
      focus: ["api-3", "cp"],
      terminal: { suggest: ["kubectl get pods -o wide"] },
      stage: {
        mode: "iso",
        entities: entidades1({ cluster: true, cpBadges: [badge("desejado: 3", "info"), badge("atual: 2", "warn")], cpStatus: "warn", pods: [P3[0], P3[1], { ...P3[2], status: "dead" }], users: true }),
        flows: [flow("users", "api-1", 1), flow("users", "api-2", 1)],
      },
    },
    // 6
    {
      kind: "solucao",
      nav: "Autocura",
      title: "O controller repõe o pod sozinho",
      body: [
        "O controller vê 2 contra 3 e cria um pod novo. O scheduler escolhe o `node-2`, que tem folga. O nome do pod muda e o IP também, mas a quantidade desejada volta a ser respeitada.",
        "Como a decisão vem da **comparação** e não de um evento isolado, mesmo que o controller estivesse reiniciando na hora da falha, a próxima leitura corrigiria do mesmo jeito.",
      ],
      changes: ["api-3 sai de cena", "+ api-4 no node-2", "atual: 3"],
      metrics: m1("3", "3", "ok", "100%", "ok"),
      focus: ["api-4", "cp", "n2"],
      terminal: { suggest: ["kubectl get pods -o wide"] },
      stage: {
        mode: "iso",
        entities: entidades1({ cluster: true, cpBadges: [badge("desejado: 3", "info"), badge("atual: 3", "ok")], pods: [P3[0], P3[1], { id: "api-4", node: "n2", slot: "B", status: "new", age: "4s" }], users: true }),
        flows: [flow("users", "api-1", 1), flow("users", "api-2", 1), flow("users", "api-4", 1)],
      },
    },
    // 7
    {
      kind: "problema",
      nav: "Um node cai",
      title: "O node inteiro some",
      body: [
        "O `node-2` perde a energia e leva consigo dois pods: `api-2` e `api-4`. O atual cai para 1, bem longe dos 3 desejados.",
        "O control plane percebe que o node parou de dar sinal de vida (o kubelet para de renovar a Lease) e, depois de um prazo de tolerância, o marca como `NotReady`.",
      ],
      callout: { kind: "bom-saber", text: "O prazo padrão para marcar um node como NotReady é de 50 s (40 s antes da 1.32), e para despejar os pods dele, de 5 minutos. O reagendamento não é instantâneo." },
      metrics: m1("3", "1", "bad", "33%", "bad"),
      focus: ["n2", "api-2", "api-4"],
      terminal: { suggest: ["kubectl get nodes"], outputs: { "kubectl get nodes": NODES_OUT("NotReady") } },
      stage: {
        mode: "iso",
        entities: entidades1({ cluster: true, n2Dead: true, cpBadges: [badge("desejado: 3", "info"), badge("atual: 1", "bad")], cpStatus: "warn", pods: [P3[0], { ...P3[1], status: "dead" }, { id: "api-4", node: "n2", slot: "B", status: "dead" }], users: true }),
        flows: [flow("users", "api-1", 1), flow("users", "api-2", 1, { kind: "bad" })],
      },
    },
    // 8
    {
      kind: "solucao",
      nav: "Reagendamento",
      title: "Os pods nascem nos nodes que restaram",
      body: [
        "Passado o prazo, os pods do node perdido são dados como perdidos e o laço age de novo: dois pods novos, `api-5` no `node-1` e `api-6` no `node-3`. O desejado volta a ser 3, sem ninguém executar um comando.",
        "O node-2 continua fora, e o cluster segue funcionando com a capacidade que tem. Quando ele voltar, pode receber novos pods.",
      ],
      changes: ["pods do node-2 removidos", "+ api-5 no node-1", "+ api-6 no node-3"],
      metrics: m1("3", "3", "ok", "100%", "ok"),
      focus: ["api-5", "api-6", "n2"],
      terminal: { suggest: ["kubectl get pods -o wide", "kubectl get nodes"], outputs: { "kubectl get nodes": NODES_OUT("NotReady") } },
      stage: {
        mode: "iso",
        entities: entidades1({ cluster: true, n2Dead: true, cpBadges: [badge("desejado: 3", "info"), badge("atual: 3", "ok")], pods: [P3[0], { id: "api-5", node: "n1", slot: "B", status: "new", age: "6s" }, { id: "api-6", node: "n3", slot: "A", status: "new", age: "6s" }], users: true }),
        flows: [flow("users", "api-1", 1), flow("users", "api-5", 1), flow("users", "api-6", 1)],
      },
    },
    // 9
    {
      kind: "tradeoff",
      nav: "O custo",
      title: "Nada disso é de graça",
      body: [
        "O ganho tem um preço fixo: o control plane (API server, etcd, scheduler e controllers) precisa de 3 réplicas em produção, atualizações de versão a cada poucos meses, backup do etcd, rede, certificados e gente que entenda tudo isso.",
        "Para dois ou três serviços em uma ou duas máquinas, o Compose da trilha Docker costuma custar bem menos. Kubernetes compensa com muitos serviços, vários times e deploys frequentes.",
      ],
      callout: { kind: "atencao", text: "Um cluster pequeno e mal operado derruba mais serviços do que o script que ele substituiu. Meça a dor antes de pagar o custo." },
      changes: ["O control plane é o custo fixo de operação"],
      metrics: m1("3", "3", "ok", "100%", "ok"),
      focus: ["cp"],
      terminal: { suggest: ["kubectl get nodes"], outputs: { "kubectl get nodes": NODES_OUT("NotReady") } },
      stage: {
        mode: "iso",
        entities: entidades1({ cluster: true, n2Dead: true, cpStatus: "hi", cpBadges: [badge("etcd + API", "warn"), badge("operar", "warn")], pods: [P3[0], { id: "api-5", node: "n1", slot: "B" }, { id: "api-6", node: "n3", slot: "A" }], users: true }),
        flows: [flow("users", "api-1", 1), flow("users", "api-5", 1), flow("users", "api-6", 1)],
      },
    },
    // 10
    {
      kind: "resumo",
      nav: "Resumo",
      title: "O que você viu",
      body: [
        "Em vez de executar comandos, você **declara o estado desejado** (spec). Os **controllers** leem o estado atual (status), calculam a diferença e agem, em laço, e por isso o cluster corrige pods e nodes que falham.",
        "Isso é o mesmo modelo do Swarm que você viu na trilha Docker, com uma API única, objetos extensíveis e muito mais ecossistema. Nas próximas aulas, os componentes que executam esse laço.",
      ],
      metrics: m1("3", "3", "ok", "100%", "ok"),
      focus: ["cp", "api-1", "api-5", "api-6"],
      terminal: { suggest: ["kubectl get pods -o wide", GET_DEPLOY], outputs: { [GET_DEPLOY]: deployOut("3/3", "3", "3", "2h") } },
      stage: {
        mode: "iso",
        entities: entidades1({ cluster: true, n2Dead: true, cpBadges: [badge("desejado: 3", "info"), badge("atual: 3", "ok")], pods: [P3[0], { id: "api-5", node: "n1", slot: "B" }, { id: "api-6", node: "n3", slot: "A" }], users: true }),
        flows: [flow("users", "api-1", 1), flow("users", "api-5", 1), flow("users", "api-6", 1)],
      },
    },
  ],
};

// =====================================================================================
// Cena 2: control plane (sequência)
// =====================================================================================

const msg = (id: string, from: string, to: string, at: number, label: string, o: Partial<SeqMessage> = {}): SeqMessage => ({ id, from, to, at, label, ...o });
const nota = (lane: string, at: number, text: string, tone: Tone4 = "info"): SeqNote => ({ lane, at, text, tone });
const st = (text: string, tone?: Tone4) => ({ text, tone });

const LANES2: SeqLane[] = [
  { id: "cli", label: "kubectl", icon: "terminal", tone: "mana" },
  { id: "api", label: "API server", icon: "cpu", tone: "arcane" },
  { id: "etcd", label: "etcd", icon: "database", tone: "ember" },
  { id: "ctl", label: "controllers", icon: "refresh", tone: "violet" },
  { id: "sch", label: "scheduler", icon: "scale", tone: "sky" },
  { id: "kub", label: "kubelet", icon: "cog", tone: "rune" },
];
type SeqStage = Extract<SceneStep["stage"], { mode: "sequence" }>;
const s2 = (messages: SeqMessage[], o: Partial<SeqStage> = {}): SceneStep["stage"] => ({ mode: "sequence", lanes: LANES2, messages, ...o });

const APPLY = "kubectl apply -f web.yaml";
const m2 = (a: string, b: string, tone?: Metric["tone"]): Metric[] => [
  { id: "a", label: "Fase", value: a },
  { id: "b", label: "Quem age", value: b, tone },
];

const DESCRIBE_EVENTS = [
  "Events:",
  "  Type    Reason     Age   From               Message",
  "  ----    ------     ----  ----               -------",
  "  Normal  Scheduled  21s   default-scheduler  Successfully assigned default/web-6d689fbfdf-8l7f9 to node-2",
  '  Normal  Pulled     21s   kubelet            spec.containers{nginx}: Container image "nginx:alpine" already present on machine',
  "  Normal  Created    21s   kubelet            spec.containers{nginx}: Created container: nginx",
  "  Normal  Started    21s   kubelet            spec.containers{nginx}: Started container nginx",
].join("\n");
const DESCRIBE_PENDING = [
  "Events:",
  "  Type     Reason            Age   From               Message",
  "  ----     ------            ----  ----               -------",
  "  Warning  FailedScheduling  12s   default-scheduler  0/3 nodes are available: 3 Insufficient cpu. no new claims to deallocate, preemption: 0/3 nodes are available: 3 No preemption victims found for incoming pod.",
].join("\n");
const GET_PODS2 = ["NAME                   READY   STATUS    RESTARTS   AGE", "web-6d689fbfdf-8l7f9   1/1     Running   0          21s", "web-6d689fbfdf-q4n2c   1/1     Running   0          21s"].join("\n");
const LEASES = [
  "NAMESPACE     NAME                      HOLDER                                   AGE",
  "kube-system   kube-controller-manager   cp-1_6b1c0a52-8d3e-4f0a-9c1d-2f7e5a6b9c10   12d",
  "kube-system   kube-scheduler            cp-2_f3a9d7e1-1c4b-48d2-a0e6-9b8c7d6e5f40   12d",
].join("\n");

export const controlPlane2: SceneDef = {
  title: "Control plane: do kubectl apply ao pod rodando",
  summary: "A cadeia de um kubectl apply passo a passo: a esteira do API server, o watch dos controllers, o binding do scheduler e a criação do kubelet, cada componente observando o API server e nenhum falando com o outro.",
  shell: "kubectl",
  goals: [
    { text: "Ver o que o API server faz antes de gravar no etcd", step: 2 },
    { text: "Entender o watch: ninguém faz polling", step: 3 },
    { text: "Saber que o scheduler só escreve o nodeName", step: 4 },
    { text: "Usar a coluna From dos eventos para depurar", step: 6 },
  ],
  steps: [
    // 1
    {
      kind: "contexto",
      nav: "O apply",
      title: "Um comando, e a requisição vai para o API server",
      body: [
        "`kubectl apply -f web.yaml` descreve um Deployment com 2 réplicas. O `kubectl` não fala com o scheduler, nem com os nodes: ele só faz uma requisição HTTP ao **API server**.",
        "Tudo o que vem depois é uma cadeia de componentes independentes, cada um reagindo ao que o anterior gravou.",
      ],
      cmd: APPLY,
      metrics: m2("1. Entrada", "kubectl"),
      terminal: { suggest: [APPLY], outputs: { [APPLY]: "deployment.apps/web created" } },
      stage: s2([msg("a1", "cli", "api", 0, "POST /apis/apps/v1/.../deployments", { tone: "ctrl" })], { laneState: { api: st("recebe", "info") } }),
    },
    // 2
    {
      kind: "conceito",
      nav: "A esteira",
      title: "O API server valida antes de gravar",
      body: [
        "A requisição passa por uma esteira: **autenticação** (quem é), **autorização** (RBAC), **admission mutante**, validação do esquema e **admission de validação** (cotas, políticas). Só então o API server grava o objeto no **etcd**, o único componente com acesso a ele.",
        "O `201 Created` volta ao `kubectl` assim que o objeto está gravado. Até aqui **nada rodou**: existe apenas um registro dizendo que o Deployment deve existir.",
      ],
      callout: { kind: "chave", text: "Só o API server fala com o etcd. Todos os outros componentes passam por ele." },
      changes: ["+ gravação no etcd", "+ 201 Created", "Nada rodou ainda"],
      metrics: m2("2. Persistir", "API server"),
      terminal: { suggest: ["kubectl get deploy web"], outputs: { "kubectl get deploy web": deployOut("0/2", "0", "0", "2s").replace(/api /, "web ") } },
      stage: s2(
        [
          msg("a1", "cli", "api", 0, "POST /apis/apps/v1/.../deployments", { tone: "ctrl" }),
          msg("a2", "api", "etcd", 3, "grava Deployment web", { tone: "data" }),
          msg("a3", "etcd", "api", 5, "ok · revisão 1042", { tone: "ok" }),
          msg("a4", "api", "cli", 7, "201 Created", { tone: "ok" }),
        ],
        { notes: [nota("api", 1, "autentica, autoriza, valida"), nota("cli", 8, "criado, mas ainda não roda", "warn")], laneState: { api: st("valida e grava", "info"), etcd: st("estado", "info") } },
      ),
    },
    // 3
    {
      kind: "conceito",
      nav: "Watch",
      title: "Os controllers recebem eventos, sem polling",
      body: [
        "O **controller-manager** mantém um *watch* aberto: uma conexão HTTP longa em que o API server envia cada `ADDED`, `MODIFIED` ou `DELETED`. Ele não pergunta a cada segundo.",
        "O controller do Deployment vê o novo objeto e cria um **ReplicaSet**; o do ReplicaSet vê o ReplicaSet e cria **2 pods**, ainda sem node. Cada criação passa pela mesma esteira do API server e vai para o etcd.",
      ],
      changes: ["+ watch dos controllers", "+ ReplicaSet", "+ 2 pods sem nodeName"],
      metrics: m2("3. Criar objetos", "controllers"),
      terminal: { suggest: ["kubectl get rs,pods"], outputs: { "kubectl get rs,pods": ["NAME                       DESIRED   CURRENT   READY   AGE", "replicaset.apps/web-6d689fbfdf   2         2         0       3s", "", "NAME                       READY   STATUS    RESTARTS   AGE", "pod/web-6d689fbfdf-8l7f9   0/1     Pending   0          3s", "pod/web-6d689fbfdf-q4n2c   0/1     Pending   0          3s"].join("\n") } },
      stage: s2(
        [
          msg("c1", "ctl", "api", 0, "LIST + WATCH deployments", { tone: "ctrl" }),
          msg("c2", "api", "ctl", 2, "ADDED Deployment web", { tone: "data" }),
          msg("c3", "ctl", "api", 4, "POST ReplicaSet", { tone: "ctrl" }),
          msg("c4", "api", "etcd", 6, "grava ReplicaSet", { tone: "data" }),
          msg("c5", "ctl", "api", 8, "POST 2 Pods (sem nodeName)", { tone: "ctrl" }),
          msg("c6", "api", "etcd", 10, "grava Pods", { tone: "data" }),
        ],
        { notes: [nota("ctl", 1, "sem polling"), nota("ctl", 11, "Pending", "warn")], laneState: { ctl: st("ativo", "info") } },
      ),
    },
    // 4
    {
      kind: "conceito",
      nav: "Scheduler",
      title: "O scheduler escolhe um node e só escreve o nome dele",
      body: [
        "O **scheduler** observa pods sem `spec.nodeName`. Para cada um, **filtra** os nodes que não servem (sem CPU, taints, seletores) e **pontua** os que sobram. O vencedor vai para o pod por uma chamada de *binding*.",
        "Essa é a única coisa que o scheduler escreve: o `nodeName`. Ele não cria containers, não fala com o node e não avisa ninguém. Quem vai reagir é o kubelet.",
      ],
      changes: ["+ watch do scheduler", "+ filtrar e pontuar", "+ binding: nodeName=node-2"],
      metrics: m2("4. Escolher o node", "scheduler"),
      terminal: { suggest: ["kubectl get pods -o wide"], outputs: { "kubectl get pods -o wide": ["NAME                   READY   STATUS              RESTARTS   AGE   IP       NODE", "web-6d689fbfdf-8l7f9   0/1     ContainerCreating   0          5s    <none>   node-2", "web-6d689fbfdf-q4n2c   0/1     ContainerCreating   0          5s    <none>   node-3"].join("\n") } },
      stage: s2(
        [
          msg("s1", "sch", "api", 0, "WATCH pods sem nodeName", { tone: "ctrl" }),
          msg("s2", "api", "sch", 2, "ADDED Pod web-...-8l7f9", { tone: "data" }),
          msg("s3", "sch", "sch", 4, "filtra e pontua os nodes", { tone: "ctrl" }),
          msg("s4", "sch", "api", 6, "binding: nodeName=node-2", { tone: "ok" }),
          msg("s5", "api", "etcd", 8, "grava spec.nodeName", { tone: "data" }),
        ],
        { notes: [nota("sch", 9, "só escreve o nodeName", "ok")], laneState: { sch: st("decidindo", "info") } },
      ),
    },
    // 5
    {
      kind: "conceito",
      nav: "Kubelet",
      title: "O kubelet do node escolhido cria os containers",
      body: [
        "O **kubelet** do `node-2` mantém um watch dos pods com o seu nome. Ao ver o pod novo, pede ao runtime (containerd, via CRI) que baixe a imagem e crie os containers; os detalhes ficam para a próxima aula.",
        "Quando o container sobe, o kubelet escreve o **status** (`Running`) de volta pelo API server. Agora o estado atual alcança o desejado, e o `kubectl get pods` mostra `Running`.",
      ],
      changes: ["+ watch do kubelet", "+ criação via CRI", "+ status Running"],
      metrics: m2("5. Executar", "kubelet", "ok"),
      terminal: { suggest: ["kubectl get pods"], outputs: { "kubectl get pods": GET_PODS2 } },
      stage: s2(
        [
          msg("k1", "kub", "api", 0, "WATCH pods do node-2", { tone: "ctrl" }),
          msg("k2", "api", "kub", 2, "MODIFIED Pod (nodeName=node-2)", { tone: "data" }),
          msg("k4", "kub", "api", 6, "PATCH status: Running", { tone: "ok" }),
          msg("k5", "api", "etcd", 8, "grava status", { tone: "data" }),
        ],
        { notes: [nota("kub", 3, "CRI: baixa a imagem e cria os containers"), nota("kub", 9, "pod Running", "ok")], laneState: { kub: st("node-2", "ok") } },
      ),
    },
    // 6
    {
      kind: "conceito",
      nav: "Quem fez o quê",
      title: "A coluna From dos eventos mostra o autor de cada passo",
      body: [
        "Cada componente registra **eventos** sobre o que fez. No `kubectl describe pod`, a coluna `From` diz quem: `default-scheduler` escolheu o node, `kubelet` baixou a imagem e criou os containers.",
        "É o melhor mapa para depurar: sem evento `Scheduled`, o problema está no scheduler (ou não há node que sirva); com `Scheduled` mas sem eventos do kubelet, o problema está no node.",
      ],
      callout: { kind: "bom-saber", text: "Nenhum componente chama outro. Todos observam o API server e escrevem de volta o que decidiram." },
      changes: ["Eventos de scheduler e kubelet"],
      metrics: m2("Diagnóstico", "eventos"),
      terminal: { suggest: ["kubectl describe pod web-6d689fbfdf-8l7f9"], outputs: { "kubectl describe pod web-6d689fbfdf-8l7f9": DESCRIBE_EVENTS } },
      stage: s2(
        [
          msg("e1", "sch", "api", 0, "evento Scheduled", { tone: "ok" }),
          msg("e2", "kub", "api", 2, "eventos Pulled, Created e Started", { tone: "ok" }),
        ],
        { notes: [nota("sch", 1, "From: default-scheduler"), nota("kub", 3, "From: kubelet")] },
      ),
    },
    // 7
    {
      kind: "problema",
      nav: "Pending",
      title: "Sem node que sirva, o pod fica Pending",
      body: [
        "Se nenhum node passa pelo **filtro** (falta CPU, um taint não tolerado), o scheduler não escreve nodeName nenhum. O pod fica em `Pending`, e o scheduler registra o motivo no evento `FailedScheduling`.",
        "Os componentes seguintes nem são acionados: o kubelet só age em pods com node. Por isso `Pending` quase sempre se resolve olhando o scheduler e a capacidade dos nodes.",
      ],
      changes: ["Nenhum node passa pelo filtro", "FailedScheduling"],
      metrics: m2("Pending", "scheduler", "bad"),
      terminal: { suggest: ["kubectl describe pod web-6d689fbfdf-z9x7t"], outputs: { "kubectl describe pod web-6d689fbfdf-z9x7t": DESCRIBE_PENDING } },
      stage: s2(
        [
          msg("p1", "api", "sch", 0, "ADDED Pod web-...-z9x7t", { tone: "data" }),
          msg("p2", "sch", "sch", 2, "Insufficient cpu", { tone: "bad" }),
          msg("p3", "sch", "api", 5, "evento FailedScheduling", { tone: "bad" }),
        ],
        { notes: [nota("sch", 6, "nenhum nodeName", "bad"), nota("kub", 8, "nada a fazer", "warn")], laneState: { sch: st("sem node", "bad") } },
      ),
    },
    // 8
    {
      kind: "tradeoff",
      nav: "Líder por vez",
      title: "Várias réplicas, um líder por vez",
      body: [
        "Em produção há 3 réplicas do control plane. O **API server** é *stateless* e atende nas três ao mesmo tempo. Mas dois schedulers ou dois controller-managers decidindo juntos criariam pods duplicados.",
        "Eles fazem **eleição de líder**: cada réplica tenta renovar um objeto **Lease** no API server, e só quem o detém age. As outras esperam. O **etcd** tem um quórum próprio (aula 6).",
      ],
      changes: ["+ Lease do controller-manager", "+ Lease do scheduler"],
      metrics: m2("Alta disponibilidade", "1 líder por componente"),
      terminal: { suggest: ["kubectl -n kube-system get lease"], outputs: { "kubectl -n kube-system get lease": LEASES } },
      stage: s2(
        [
          msg("l1", "ctl", "api", 0, "PUT Lease kube-controller-manager", { tone: "ok" }),
          msg("l2", "sch", "api", 2, "PUT Lease kube-scheduler", { tone: "ok" }),
        ],
        { notes: [nota("ctl", 3, "outras esperam", "warn"), nota("etcd", 5, "3 membros, quórum 2")], laneState: { ctl: st("líder cp-1", "ok"), sch: st("líder cp-2", "ok") } },
      ),
    },
    // 9
    {
      kind: "resumo",
      nav: "Resumo",
      title: "O que você viu",
      body: [
        "O `kubectl` só fala com o **API server**, que valida e grava no **etcd**. Os **controllers** criam ReplicaSet e pods ao ver o Deployment, o **scheduler** escreve o `nodeName` e o **kubelet** cria os containers e escreve o status.",
        "Ninguém chama ninguém: todos observam o API server por *watch* e escrevem de volta. Em falhas, a pergunta é qual passo da cadeia parou.",
      ],
      metrics: m2("Cadeia completa", "todos, por watch", "ok"),
      terminal: { suggest: ["kubectl get pods"], outputs: { "kubectl get pods": GET_PODS2 } },
      stage: s2(
        [
          msg("r1", "cli", "api", 0, "apply", { tone: "ctrl" }),
          msg("r2", "ctl", "api", 2, "ReplicaSet e Pods", { tone: "ctrl" }),
          msg("r3", "sch", "api", 4, "nodeName", { tone: "ctrl" }),
          msg("r4", "kub", "api", 6, "status Running", { tone: "ok" }),
          msg("r5", "api", "etcd", 8, "só o API server grava", { tone: "data" }),
        ],
        { laneState: { api: st("centro", "info") } },
      ),
    },
  ],
};

// =====================================================================================
// Cena 3: data plane (isométrica)
// =====================================================================================

const S3 = 10;
/** Posição relativa ao canto do node (zona 10x10): u = coluna da tela, v = linha (0 no topo; o centro é v = 10). */
const rel = (u: number, v: number): [number, number] => at(u, v);

type Q3 = {
  dockershim?: boolean;
  chain?: boolean | "old";
  runcPod?: boolean;
  webStatus?: Status;
  proxyStatus?: Status;
  iptStatus?: Status;
  iptBadges?: Badge[];
  cache?: boolean;
  cache2?: boolean;
  apiBadges?: Badge[];
  apiStatus?: Status;
};

function entidades3(q: Q3): IsoEntity[] {
  const out: IsoEntity[] = [
    box("api", ...at(0, -6), "cpu", "API server", { size: "md", tone: "sky", badges: q.apiBadges, status: q.apiStatus }),
    node("n1", "node-1", 0, 0, {}),
  ];
  // node de 8x8 em vez dos 3,9 do kit
  out[1] = { id: "n1", type: "zone", x: 0, y: 0, w: S3, d: S3, label: "node-1", tone: "zinc" };
  out.push(box("kubelet", ...rel(-2.4, 5), "cog", "kubelet", { parent: "n1", size: "sm", tone: "rune" }));
  out.push(box("kproxy", ...rel(2.4, 5), "cog", "kube-proxy", { parent: "n1", size: "sm", tone: "zinc", status: q.proxyStatus }));
  out.push(box("ctrd", ...rel(-3.1, 10), "container", "containerd", { parent: "n1", size: "sm", tone: "mana" }));
  if (q.dockershim) out.push(box("dshim", ...rel(-6.3, 10), "ship", "dockerd", { parent: "n1", size: "sm", tone: "zinc", status: "dead" }));
  if (q.chain) {
    out.push(box("shim", ...rel(0, 10), "layers", "shim", { parent: "n1", size: "sm", tone: "violet", status: q.chain === "old" ? undefined : "new" }));
    out.push(box("runc", ...rel(3.1, 10), "zap", "runc", { parent: "n1", size: "sm", tone: "ember", status: q.chain === "old" ? undefined : "new" }));
  }
  if (q.iptStatus !== undefined || q.iptBadges || q.cache) out.push(box("ipt", ...rel(6.2, 10), "router", "iptables", { parent: "n1", size: "sm", tone: "ember", status: q.iptStatus, badges: q.iptBadges }));
  out.push(
    box("web", ...rel(-3.2, 15), "globe", "web", {
      parent: "n1",
      size: "sm",
      tone: "mana",
      status: q.webStatus,
      res: { kind: "pod", ...podRes("web-6d689fbfdf-8l7f9", "10.244.1.12", "node-1", { age: "40s" }) },
    }),
  );
  if (q.cache) out.push(box("cache", ...rel(0, 15), "database", "cache", { parent: "n1", size: "sm", tone: "arcane", res: { kind: "pod", ...podRes("cache-5c7d9b6f4-h8j2d", "10.244.1.15", "node-1", { age: "40s" }) } }));
  if (q.cache2) out.push(box("cache2", ...rel(3.2, 15), "database", "cache-2", { parent: "n1", size: "sm", tone: "arcane", status: "new", res: { kind: "pod", ...podRes("cache-5c7d9b6f4-m7q4w", "10.244.1.21", "node-1", { age: "3s" }) } }));
  return out;
}

const m3 = (a: string, b: string, tone?: Metric["tone"]): Metric[] => [
  { id: "a", label: "Em foco", value: a },
  { id: "b", label: "Fala com", value: b, tone },
];

const GET_NODES_WIDE = [
  "NAME     STATUS   ROLES    AGE   VERSION   INTERNAL-IP   OS-IMAGE           KERNEL-VERSION   CONTAINER-RUNTIME",
  "node-1   Ready    <none>   3d    v1.34.1   192.168.1.11  Ubuntu 24.04 LTS   6.8.0-45-generic containerd://2.1.4",
].join("\n");
const CRICTL_PS = [
  "CONTAINER      IMAGE          CREATED         STATE     NAME        POD ID         POD",
  "e4a17c9b2d03   a9d2f0b1c5e8   40 seconds ago  Running   nginx       7f3b1c2d9e40   web-6d689fbfdf-8l7f9",
].join("\n");

export const dataPlane: SceneDef = {
  title: "Data plane: o que roda em cada node",
  summary: "O kubelet que observa os pods do node, a CRI que o liga ao containerd e ao runc (a cadeia da trilha Docker sem o dockerd), e o kube-proxy que programa as regras de rede sem ficar no caminho dos pacotes.",
  shell: "kubectl",
  goals: [
    { text: "Ver o laço do kubelet dentro de um node", step: 2 },
    { text: "Traçar o caminho CRI, containerd, shim e runc", step: 4 },
    { text: "Entender por que o dockerd saiu do caminho", step: 5 },
    { text: "Saber que o kube-proxy programa o kernel e não encaminha pacotes", step: 7 },
  ],
  steps: [
    // 1
    {
      kind: "contexto",
      nav: "Um node",
      title: "Em cada node, três programas",
      body: [
        "O control plane decide; o **node** executa. Dentro de cada node rodam o **kubelet** (o agente do cluster naquela máquina), um **container runtime** (aqui o containerd) e o **kube-proxy** (as regras de rede dos Services).",
        "Quando um pod fica em `ContainerCreating` ou um Service falha só em alguns nodes, o defeito está aqui, e o `kubectl get pods` sozinho não explica.",
      ],
      metrics: m3("3 programas", "API server"),
      focus: ["n1", "kubelet", "ctrd", "kproxy"],
      terminal: { suggest: ["kubectl get nodes -o wide"], outputs: { "kubectl get nodes -o wide": GET_NODES_WIDE } },
      stage: { mode: "iso", entities: entidades3({}), links: [link("api", "kubelet", { style: "dashed", tone: "sky" }), link("api", "kproxy", { style: "dashed", tone: "sky" })] },
    },
    // 2
    {
      kind: "conceito",
      nav: "O kubelet",
      title: "O kubelet observa os pods destinados ao node",
      body: [
        "O kubelet mantém um *watch* no API server pelos pods com `spec.nodeName` igual ao nome do node. O scheduler acabou de escolher este node para o pod `web`, e o kubelet o vê aparecer.",
        "O laço é o mesmo da aula 1, restrito a uma máquina: comparar os pods que deveriam existir com os containers que existem e agir. Depois, ele escreve o `status` de volta.",
      ],
      changes: ["+ pod web destinado ao node", "O kubelet observa o API server"],
      metrics: m3("kubelet", "API server", "ok"),
      focus: ["api", "kubelet", "web"],
      terminal: { suggest: ["kubectl get pods -o wide"] },
      stage: {
        mode: "iso",
        entities: entidades3({ webStatus: "new", apiBadges: [badge("watch de pods", "info")] }),
        links: [link("api", "kubelet", { tone: "sky", label: "watch" }), link("api", "kproxy", { style: "dashed", tone: "sky" })],
        flows: [flow("api", "kubelet", 2, { kind: "data" })],
      },
    },
    // 3
    {
      kind: "conceito",
      nav: "A CRI",
      title: "O kubelet não cria containers: pede ao runtime pela CRI",
      body: [
        "O kubelet fala com o runtime por uma API gRPC, a **CRI** (*Container Runtime Interface*): criar o sandbox do pod, baixar a imagem, iniciar os containers. O runtime mais usado é o **containerd**.",
        "A CRI deixa o kubelet agnóstico: trocar o containerd pelo CRI-O não muda nada para o resto do cluster.",
      ],
      callout: { kind: "chave", text: "kubelet --CRI (gRPC)--> containerd --> shim --> runc --> processo do container." },
      changes: ["+ chamada CRI do kubelet ao containerd", "+ containerd-shim e runc"],
      metrics: m3("CRI", "containerd", "ok"),
      focus: ["kubelet", "ctrd", "shim", "runc"],
      terminal: { suggest: ["crictl ps"], outputs: { "crictl ps": CRICTL_PS } },
      stage: {
        mode: "iso",
        entities: entidades3({ chain: true, webStatus: "new" }),
        links: [link("kubelet", "ctrd", { tone: "rune" }), link("ctrd", "shim", { tone: "mana" }), link("shim", "runc", { tone: "ember" })],
        flows: [flow("kubelet", "ctrd", 2, { kind: "data" })],
      },
    },
    // 4
    {
      kind: "conceito",
      nav: "runc cria",
      title: "O runc cria o processo, como na trilha Docker",
      body: [
        "Aqui reaparece a cadeia da trilha Docker: o containerd inicia um **shim** por container, e o shim chama o **runc**, que monta os namespaces e cgroups e executa o processo. O pod `web` passa a `Running`.",
        "O shim fica vivo como pai do processo: se o containerd reiniciar, os containers do node continuam rodando. O kubelet escreve o status e o API server o registra.",
      ],
      changes: ["O runc cria o container", "web passa a Running"],
      metrics: m3("runc", "kernel", "ok"),
      focus: ["runc", "web", "shim"],
      terminal: { suggest: ["crictl ps", "kubectl get pods -o wide"], outputs: { "crictl ps": CRICTL_PS } },
      stage: {
        mode: "iso",
        entities: entidades3({ chain: true }),
        links: [link("ctrd", "shim"), link("shim", "runc"), link("runc", "web", { tone: "ember" })],
        flows: [flow("runc", "web", 2, { kind: "data" })],
      },
    },
    // 5
    {
      kind: "problema",
      nav: "Sem dockerd",
      title: "O Docker Engine saiu do caminho na 1.24",
      body: [
        "Antes, o kubelet tinha uma adaptação interna, o **dockershim**, que traduzia a CRI para a API do `dockerd`. O Docker oferecia recursos de que o Kubernetes não precisa (build, redes e volumes do Docker), então era uma camada a mais.",
        "O dockershim foi **removido na 1.24**. Quem ainda quer o Docker Engine como runtime usa o adaptador `cri-dockerd`. As imagens não mudam: o containerd executa a mesma imagem OCI do `docker build`.",
      ],
      callout: { kind: "atencao", text: "No node, `docker ps` não enxerga os pods. Use `crictl ps` ou `kubectl`." },
      changes: ["dockerd/dockershim fora do caminho"],
      metrics: m3("dockershim", "removido (1.24)", "warn"),
      focus: ["dshim", "kubelet", "ctrd"],
      terminal: { suggest: ["crictl ps"], outputs: { "crictl ps": CRICTL_PS } },
      stage: {
        mode: "iso",
        entities: entidades3({ chain: "old", dockershim: true }),
        links: [link("kubelet", "ctrd", { tone: "rune" }), link("kubelet", "dshim", { style: "dashed", tone: "rose" }), link("ctrd", "shim"), link("shim", "runc")],
      },
    },
    // 6
    {
      kind: "conceito",
      nav: "kube-proxy",
      title: "O kube-proxy programa o kernel para os Services",
      body: [
        "O **kube-proxy** observa Services e EndpointSlices no API server e escreve regras de rede do kernel: `iptables`, IPVS ou nftables (modo GA a partir da 1.33). Um pacote para o IP virtual do Service é reescrito (DNAT) para o IP de um pod.",
        "Quem encaminha é o **kernel**, e o kube-proxy não está no caminho dos pacotes. A linha da cena passa pelas regras, não pelo processo.",
      ],
      callout: { kind: "chave", text: "Nos modos iptables e nftables, o kube-proxy só escreve as regras. O encaminhamento é do kernel." },
      changes: ["+ regras iptables", "+ pod cache", "O tráfego web → cache passa pelas regras"],
      metrics: m3("kube-proxy", "API server e kernel", "ok"),
      focus: ["kproxy", "ipt", "web", "cache"],
      terminal: { suggest: ["kubectl get pods -o wide"] },
      stage: {
        mode: "iso",
        entities: entidades3({ chain: "old", iptStatus: "new", cache: true, apiBadges: [badge("Services e Endpoints", "info")] }),
        links: [link("api", "kproxy", { tone: "sky", label: "watch" }), link("kproxy", "ipt", { tone: "ember", style: "dashed" }), link("ctrd", "shim"), link("shim", "runc")],
        flows: [flow("web", "cache", 2, { via: ["ipt"] })],
      },
    },
    // 7
    {
      kind: "problema",
      nav: "kube-proxy cai",
      title: "O processo cai, mas as regras continuam",
      body: [
        "O `kube-proxy` morre. As regras que ele já instalou seguem no kernel, e o tráfego existente continua a fluir entre `web` e `cache`.",
        "O que para é a **atualização**: o pod novo `cache-2` não entra nas regras, e quem chama o Service pode cair em um destino sem regra. Reiniciar o kube-proxy retoma a sincronização.",
      ],
      changes: ["kube-proxy fora", "Regras antigas seguem válidas", "+ pod cache-2 sem regra"],
      metrics: m3("kube-proxy", "caiu", "bad"),
      focus: ["kproxy", "ipt", "cache2"],
      terminal: { suggest: ["kubectl -n kube-system get pods -l k8s-app=kube-proxy"], outputs: { "kubectl -n kube-system get pods -l k8s-app=kube-proxy": ["NAME               READY   STATUS             RESTARTS      AGE", "kube-proxy-9q7xk   0/1     CrashLoopBackOff   4 (30s ago)   3d"].join("\n") } },
      stage: {
        mode: "iso",
        entities: entidades3({ chain: "old", proxyStatus: "dead", iptStatus: "warn", iptBadges: [badge("regras antigas", "warn")], cache: true, cache2: true }),
        links: [link("kproxy", "ipt", { tone: "rose", style: "dashed" })],
        flows: [flow("web", "cache", 2, { via: ["ipt"] }), flow("web", "cache2", 1, { via: ["ipt"], kind: "bad" })],
      },
    },
    // 8
    {
      kind: "conceito",
      nav: "Batimentos",
      title: "O node avisa que está vivo",
      body: [
        "O kubelet renova a cada poucos segundos uma **Lease** do node e atualiza as condições do objeto `Node` (`Ready`, `MemoryPressure`, `DiskPressure`). Se esses sinais param, o control plane marca o node como `NotReady` e, depois do prazo, despeja os pods.",
        "O kubelet também age sozinho: sob pressão de memória ou disco do node, ele despeja pods (*eviction*) para proteger a máquina.",
      ],
      changes: ["+ Lease e status do node", "API server registra Ready"],
      metrics: m3("kubelet", "API server", "ok"),
      focus: ["kubelet", "api"],
      terminal: { suggest: ["kubectl get nodes -o wide"], outputs: { "kubectl get nodes -o wide": GET_NODES_WIDE } },
      stage: {
        mode: "iso",
        entities: entidades3({ chain: "old", iptStatus: undefined, cache: true, apiBadges: [badge("node-1 Ready", "ok")] }),
        links: [link("kubelet", "api", { tone: "rune" })],
        flows: [flow("kubelet", "api", 2, { kind: "hc" })],
      },
    },
    // 9
    {
      kind: "resumo",
      nav: "Resumo",
      title: "O que você viu",
      body: [
        "O **kubelet** observa os pods do node, fala com o runtime pela **CRI**, executa as probes e reporta o status. O **containerd** e o **runc** criam os containers, e o **dockerd** não faz parte do caminho desde o 1.24.",
        "O **kube-proxy** programa o kernel para os Services e não encaminha pacotes. Para depurar um node: `kubectl describe node`, o log do kubelet e o `crictl`.",
      ],
      metrics: m3("3 programas", "API server", "ok"),
      focus: ["n1", "kubelet", "ctrd", "kproxy"],
      terminal: { suggest: ["crictl ps", "kubectl get nodes -o wide"], outputs: { "crictl ps": CRICTL_PS, "kubectl get nodes -o wide": GET_NODES_WIDE } },
      stage: {
        mode: "iso",
        entities: entidades3({ chain: "old", iptStatus: undefined, cache: true }),
        links: [link("api", "kubelet", { style: "dashed", tone: "sky" }), link("api", "kproxy", { style: "dashed", tone: "sky" }), link("kubelet", "ctrd", { tone: "rune" })],
      },
    },
  ],
};
