/**
 * Cenas do módulo "Operação" da trilha Kubernetes, aulas 38 a 41.
 * schedulingAffinityETaints: um pod sem lugar ficando Pending, e por quê (iso, shell kubectl).
 * upgradeDoCluster: drain, upgrade e uncordon node a node (iso, shell kubectl).
 * troubleshooting: um incidente por passo, com o comando que acha a causa (iso, shell kubectl).
 * helmEGitops: chart, release, rollback e o laço do Argo CD (sequência, shell bash).
 * As saídas do terminal vêm de um k3s 1.34.1 descartável (mensagens de FailedScheduling, preempção, drain com PDB, avisos de API
 * depreciada, estados de pod) e de um Helm 4.3.2 contra ele; o kubeadm upgrade e o Argo CD seguem a documentação.
 */
import type { Badge, IsoEntity, IsoFlow, IsoLink, Metric, SceneDef, SceneStep, SeqLane, SeqMessage, SeqNote, Status, Tone } from "../types";
import { box, flow, link } from "../kit/common";
import { at, node, nodeRow, pod, podRes, service } from "../kit/k8s";

type Tone4 = "ok" | "warn" | "bad" | "info";
const badge = (text: string, tone: Tone4): Badge => ({ text, tone });

// =====================================================================================
// Cena 38: scheduling, affinity, taints e topology spread (isométrica)
// =====================================================================================

type NodeQ = { status?: Status; badges?: Badge[]; label?: string };
type Q38 = {
  n1?: NodeQ;
  n2?: NodeQ;
  n3?: NodeQ;
  pending?: { status?: Status; badges?: Badge[]; label?: string } | false;
  extra?: "batch" | "spread";
  spread?: [number, number, number];
};

const NODE_NAMES38 = ["node-1", "node-2", "node-3"] as const;
const PEND_AT = at(10.4, -9);

function entidades38(q: Q38): IsoEntity[] {
  const out: IsoEntity[] = [];
  [q.n1, q.n2, q.n3].forEach((nq, i) => {
    const z = node(`n${i + 1}`, nq?.label ?? NODE_NAMES38[i], ...nodeRow(i));
    out.push({ ...z, status: nq?.status });
  });
  out.push(
    pod("web-1", "n1", "A", "web-1", podRes("web-1", "10.42.0.4", "node-1"), { tone: "mana" }),
    pod("web-2", "n3", "A", "web-2", podRes("web-2", "10.42.2.5", "node-3"), { tone: "mana" }),
  );
  [q.n1, q.n2, q.n3].forEach((nq, i) => {
    if (nq?.badges) out.push(box(`b${i + 1}`, 3.2, 0.7, "gauge", nq.badges[0].text, { parent: `n${i + 1}`, size: "sm", tone: "zinc", status: nq.status, badges: nq.badges.slice(1) }));
  });
  if (q.extra === "batch") out.push(pod("batch", "n3", "C", "batch", podRes("batch", "10.42.2.9", "node-3"), { tone: "zinc", status: "dead", badges: [badge("prio 1000", "info")] }));
  if (q.extra === "spread" && q.spread) {
    q.spread.forEach((c, i) => out.push(box(`c${i + 1}`, 3.2, 3.2, "layers", `${c} pods`, { parent: `n${i + 1}`, size: "sm", tone: "arcane" })));
  }
  if (q.pending !== false) out.push(box("novo", ...PEND_AT, "box", q.pending?.label ?? "web-3", { size: "sm", tone: "ember", status: q.pending?.status ?? "warn", badges: q.pending?.badges ?? [badge("Pending", "warn")], res: { kind: "pod", name: "web-3", status: "Pending", ready: "0/1", restarts: 0, age: "10s" } }));
  return out;
}

const stage38 = (q: Q38, links: IsoLink[] = [], flows: IsoFlow[] = []): SceneStep["stage"] => ({ mode: "iso", entities: entidades38(q), links, flows });
const m38 = (viaveis: number | string, pending: string, tone?: Metric["tone"]): Metric[] => [
  { id: "via", label: "Nodes viáveis", value: viaveis, tone },
  { id: "pend", label: "Pod web-3", value: pending, tone },
];

const FLOWS_TO_NODES = (kind: IsoFlow["kind"] = "bad"): IsoFlow[] => [flow("novo", "n1", 1, { kind }), flow("novo", "n2", 1, { kind }), flow("novo", "n3", 1, { kind })];

export const schedulingAffinityETaints: SceneDef = {
  title: "Scheduling: filtrar, pontuar e entender o Pending",
  summary: "O scheduler elimina os nodes que não servem (recursos, taints, nodeSelector), pontua os que sobram e grava o node escolhido; quando nenhum serve, o evento diz node a node o motivo, e a preempção, a tolerância e o spread mudam o resultado.",
  shell: "kubectl",
  goals: [
    { text: "Distinguir filtragem de pontuação", step: 2 },
    { text: "Ler cada parte da mensagem 0/N nodes are available", step: 5 },
    { text: "Usar toleration, seletor e topology spread", step: 7 },
    { text: "Entender a preempção por prioridade", step: 9 },
  ],
  steps: [
    // 1
    {
      kind: "contexto",
      nav: "Pod novo",
      title: "O web-3 nasce sem node: o scheduler entra em cena",
      body: [
        "Um Deployment cria o pod `web-3`, que ainda não tem `nodeName`. O kube-scheduler observa os pods sem node e decide, um a um, onde cada um vai rodar.",
        "A cena tem três nodes: o `node-1` com folga, o `node-2` reservado (com um taint) e o `node-3` quase cheio.",
      ],
      changes: ["+ pod web-3 sem node", "3 nodes candidatos"],
      metrics: m38("?", "Pending"),
      focus: ["novo", "n1", "n3"],
      stage: stage38({ n1: { badges: [badge("3000m livres", "ok")] }, n2: { badges: [badge("taint dedicated=gpu", "warn")] }, n3: { badges: [badge("100m livres", "warn")] } }),
    },
    // 2
    {
      kind: "conceito",
      nav: "Filtrar e pontuar",
      title: "Duas fases: filtrar os que não servem, pontuar os que sobram",
      body: [
        "Na **filtragem**, cada plugin elimina nodes: recursos que não cabem, taints não tolerados, `nodeSelector` que não casa, affinity e topology spread. Sobra a lista de nodes **viáveis**.",
        "Na **pontuação**, os viáveis recebem notas (por padrão, o menos alocado e o mais espalhado) que se somam com pesos. Vence a maior nota, e o scheduler grava o `nodeName`.",
      ],
      callout: { kind: "chave", text: "Os requests decidem o filtro de recursos, e não o uso real: um pod sem requests cabe em qualquer lugar." },
      changes: ["Filtro → lista de viáveis", "Pontuação → o melhor node"],
      metrics: m38(3, "em decisão"),
      focus: ["novo", "n1", "n2", "n3"],
      stage: stage38({ n1: { badges: [badge("filtro", "info")] }, n2: { badges: [badge("filtro", "info")] }, n3: { badges: [badge("filtro", "info")] } }, [], [flow("novo", "n1", 1), flow("novo", "n2", 1), flow("novo", "n3", 1)]),
    },
    // 3
    {
      kind: "problema",
      nav: "Insufficient",
      title: "O node-3 reprova: Insufficient cpu",
      body: [
        "O `web-3` pede 500m de CPU, e o `node-3` só tem 100m livres (o que **sobra dos requests**, e não da CPU em uso). O filtro de recursos o elimina: `Insufficient cpu`.",
        "Se o pod pedisse também memória demais, a mensagem traria `Insufficient cpu, Insufficient memory`: cada recurso que falta é um motivo, e o node conta em cada um.",
      ],
      cmd: "kubectl describe pod web-3",
      changes: ["node-3: Insufficient cpu", "node-1 continua viável"],
      metrics: m38(2, "Pending", "warn"),
      focus: ["n3", "novo"],
      terminal: {
        suggest: ["kubectl get events --field-selector reason=FailedScheduling"],
        outputs: { "kubectl get events --field-selector reason=FailedScheduling": "LAST SEEN   TYPE      REASON             OBJECT      MESSAGE\n4s          Warning   FailedScheduling   pod/so-cpu  0/1 nodes are available: 1 Insufficient cpu. no new claims to deallocate, preemption: 0/1 nodes are available: 1 Preemption is not helpful for scheduling." },
      },
      stage: stage38({ n1: { badges: [badge("3000m livres", "ok")] }, n2: { badges: [badge("taint dedicated=gpu", "warn")] }, n3: { status: "bad", badges: [badge("Insufficient cpu", "bad")] } }, [], [flow("novo", "n3", 1, { kind: "bad" })]),
    },
    // 4
    {
      kind: "problema",
      nav: "Taint",
      title: "O node-2 reprova: o taint não tem toleration",
      body: [
        "O `node-2` tem o taint `dedicated=gpu:NoSchedule`: ele **repele** pods sem a toleration correspondente. A mensagem aponta a chave e o valor: `node(s) had untolerated taint {dedicated: gpu}`.",
        "O `cordon` é o mesmo mecanismo: um taint `node.kubernetes.io/unschedulable`, que vira `node(s) were unschedulable`. O taint `PreferNoSchedule` só desce a nota; o `NoExecute` também despeja os pods que já estão no node.",
      ],
      changes: ["node-2: untolerated taint {dedicated: gpu}"],
      metrics: m38(1, "Pending", "warn"),
      focus: ["n2", "novo"],
      terminal: {
        suggest: ["kubectl describe node node-2"],
        outputs: { "kubectl describe node node-2": "Name:               node-2\nTaints:             dedicated=gpu:NoSchedule\nUnschedulable:      false\nAllocatable:\n  cpu:     4\n  memory:  8192Mi\nAllocated resources:\n  cpu       500m (12%)" },
      },
      stage: stage38({ n1: { badges: [badge("3000m livres", "ok")] }, n2: { status: "bad", badges: [badge("untolerated taint", "bad")] }, n3: { status: "bad", badges: [badge("Insufficient cpu", "bad")] } }, [], [flow("novo", "n2", 1, { kind: "bad" }), flow("novo", "n3", 1, { kind: "bad" })]),
    },
    // 5
    {
      kind: "problema",
      nav: "Seletor",
      title: "O node-1 reprova: o nodeSelector pede ssd",
      body: [
        "O manifesto do `web-3` tem `nodeSelector: {disktype: ssd}`, e o `node-1` está rotulado `disktype=hdd`. Os três nodes reprovaram, cada um por um motivo, e o pod fica `Pending` com a mensagem inteira em uma linha.",
        "Cada parte da frase é um node e um plugin: 1 `Insufficient cpu`, 1 `node(s) didn't match Pod's node affinity/selector`, 1 `node(s) had untolerated taint`. As frases saem ordenadas como texto.",
      ],
      cmd: "kubectl describe pod web-3",
      changes: ["node-1: didn't match Pod's node affinity/selector", "0 de 3 nodes viáveis", "web-3 fica Pending"],
      metrics: m38(0, "Pending", "bad"),
      focus: ["n1", "n2", "n3", "novo"],
      terminal: {
        suggest: ["kubectl describe pod web-3"],
        outputs: {
          "kubectl describe pod web-3":
            "Name:             web-3\nStatus:           Pending\nNode-Selectors:   disktype=ssd\nEvents:\n  Type     Reason            Age   From               Message\n  ----     ------            ----  ----               -------\n  Warning  FailedScheduling  3s    default-scheduler  0/3 nodes are available: 1 Insufficient cpu, 1 node(s) didn't match Pod's node affinity/selector, 1 node(s) had untolerated taint {dedicated: gpu}. no new claims to deallocate, preemption: 0/3 nodes are available: 3 Preemption is not helpful for scheduling.",
        },
      },
      stage: stage38(
        { n1: { status: "bad", badges: [badge("disktype=hdd", "bad")], label: "node-1 · hdd" }, n2: { status: "bad", badges: [badge("untolerated taint", "bad")] }, n3: { status: "bad", badges: [badge("Insufficient cpu", "bad")] }, pending: { status: "bad", badges: [badge("Pending", "bad")] } },
        [],
        FLOWS_TO_NODES(),
      ),
    },
    // 6
    {
      kind: "solucao",
      nav: "Toleration",
      title: "Tolerar não atrai: o pod pode ir ao node-2, mas não é levado até lá",
      body: [
        "Acrescentar a toleration `dedicated=gpu:NoSchedule` ao pod **libera** o `node-2`: ele passa no filtro. Mas a toleration só **permite**; para o pod preferir os nodes reservados, é preciso uma node affinity (ou um nodeSelector) que o leve até eles.",
        "Por isso, um pool dedicado usa **taint e affinity juntos**: o taint afasta os outros workloads, e a affinity atrai os seus. Aqui, sem o seletor `ssd`, o `node-2` é o único que serve (e o `node-1` aceitaria o pod, se ele não pedisse ssd).",
      ],
      callout: { kind: "atencao", text: "`operator: Exists` sem chave tolera TODOS os taints, inclusive os de saúde do node. Reserve para DaemonSets de infraestrutura." },
      changes: ["+ toleration dedicated=gpu", "node-2: viável"],
      metrics: m38(1, "agendável", "ok"),
      focus: ["n2", "novo"],
      stage: stage38(
        { n1: { badges: [badge("disktype=hdd", "warn")], label: "node-1 · hdd" }, n2: { badges: [badge("tolerado", "ok")], status: "new" }, n3: { status: "bad", badges: [badge("Insufficient cpu", "bad")] }, pending: { status: "new", badges: [badge("toleration", "ok")] } },
        [],
        [flow("novo", "n2", 2), flow("novo", "n3", 1, { kind: "bad" })],
      ),
    },
    // 7
    {
      kind: "conceito",
      nav: "Pontuação",
      title: "Com dois viáveis, vence a maior nota",
      body: [
        "Liberado o seletor, o `node-1` e o `node-2` são viáveis. O `LeastAllocated` dá nota maior a quem fica **menos alocado depois** do pod: `(alocável − requisitado − pedido) × 100 ÷ alocável`, média de CPU e memória. O espalhamento, o `PreferNoSchedule` e a affinity `preferred` também somam.",
        "O node de maior nota recebe o pod; em empate, o scheduler sorteia. O resultado depende da ponderação padrão (taints pesam 3, espalhamento 2, recursos 1).",
      ],
      changes: ["node-1: nota 81", "node-2: nota 62", "web-3 → node-1"],
      metrics: m38(2, "node-1", "ok"),
      focus: ["n1", "n2", "novo"],
      stage: stage38(
        { n1: { badges: [badge("nota 81", "ok")], status: "new" }, n2: { badges: [badge("nota 62", "info")] }, n3: { status: "bad", badges: [badge("Insufficient cpu", "bad")] }, pending: { badges: [badge("→ node-1", "ok")], status: "new" } },
        [],
        [flow("novo", "n1", 2), flow("novo", "n2", 1)],
      ),
    },
    // 8
    {
      kind: "conceito",
      nav: "Topology spread",
      title: "Topology spread: limitar a diferença entre domínios",
      body: [
        "Para espalhar réplicas, a `topologySpreadConstraints` limita o **skew**: o número de pods no domínio, menos o menor número entre os domínios. Com 2, 1 e 1 pods e `maxSkew: 1`, o próximo pod não pode ir ao primeiro domínio (skew 2); pode ir a qualquer dos outros.",
        "`DoNotSchedule` é filtro (o pod fica `Pending` se não houver domínio dentro do limite), e `ScheduleAnyway` só pontua. É mais flexível e mais barato que a anti-affinity `required`.",
      ],
      callout: { kind: "bom-saber", text: "Anti-affinity `required` com mais réplicas do que nodes deixa o excedente `Pending`: no laboratório, 3 réplicas num node só deram 1 rodando e 2 Pending." },
      changes: ["+ contagem de pods por domínio: 2, 1, 1", "node-1 fora do filtro (skew 2)"],
      metrics: m38(2, "node-2 ou node-3"),
      focus: ["c1", "c2", "c3"],
      stage: stage38(
        { extra: "spread", spread: [2, 1, 1], n1: { status: "bad", badges: [badge("skew 2 > 1", "bad")] }, n2: { badges: [badge("skew 1", "ok")] }, n3: { badges: [badge("skew 1", "ok")] }, pending: { badges: [badge("maxSkew 1", "info")], status: "warn" } },
        [],
        [flow("novo", "n1", 1, { kind: "bad" }), flow("novo", "n2", 1), flow("novo", "n3", 1)],
      ),
    },
    // 9
    {
      kind: "conceito",
      nav: "Preempção",
      title: "Preempção: o pod de maior prioridade despeja o de menor",
      body: [
        "Se nenhum node cabe e o pod tem prioridade alta, o scheduler procura um node onde, **despejando pods de prioridade menor**, ele caiba. No laboratório, um `batch` (prioridade 1000, 20 de 22 CPUs) foi terminado quando chegou a `api-critica` (prioridade 100000, 10 CPUs), que passou por `nominatedNodeName` e ficou `Running`.",
        "A preempção respeita o grace period e tenta honrar PDBs, mas não os garante. Por isso poucas classes de prioridade, atribuídas de propósito: uma classe alta em tudo anula o recurso.",
      ],
      cmd: "kubectl get pods",
      changes: ["+ pod de prioridade alta", "batch (prio 1000) despejado", "api-critica: Running"],
      metrics: m38(1, "Running", "ok"),
      focus: ["batch", "novo"],
      terminal: {
        suggest: ["kubectl get pods"],
        outputs: { "kubectl get pods": "NAME          READY   STATUS        RESTARTS   AGE\napi-critica   0/1     Pending       0          10s\nbatch         1/1     Terminating   0          14s" },
      },
      stage: stage38(
        { extra: "batch", n3: { badges: [badge("22 CPUs", "info")] }, n1: { badges: [badge("cheio", "warn")] }, pending: { label: "api-critica", badges: [badge("prio 100000", "ok")], status: "new" } },
        [],
        [flow("novo", "n3", 2)],
      ),
    },
    // 10
    {
      kind: "resumo",
      nav: "Resumo",
      title: "Do Pending à mensagem: cada frase é um plugin",
      body: [
        "O scheduler filtra (recursos, taints, seletor, affinity, spread), pontua (menos alocado, mais espalhado) e, se for o caso, preempta. A mensagem `0/N nodes are available` lista cada motivo com a contagem de nodes.",
        "Tolerar não atrai; requests honestos alimentam o filtro; topology spread espalha melhor que a anti-affinity `required`; e o scheduler não rebalanceia depois.",
      ],
      metrics: m38("filtro + nota", "mensagem lida", "ok"),
      extra: [
        {
          kind: "grid",
          label: "Mensagem → causa",
          colHeaders: ["Frase do evento", "Plugin", "Correção"],
          rows: [
            ["Insufficient cpu / memory", "NodeResourcesFit", "requests, mais nodes"],
            ["had untolerated taint {k: v}", "TaintToleration", "toleration ou outro pool"],
            ["didn't match ... affinity/selector", "NodeAffinity", "label do node ou do pod"],
            ["didn't match pod anti-affinity rules", "InterPodAffinity", "preferred ou spread"],
            ["were unschedulable", "NodeUnschedulable", "uncordon"],
          ],
        },
      ],
      stage: stage38({ n1: { badges: [badge("nota 81", "ok")] }, n2: { badges: [badge("nota 62", "info")] }, n3: { badges: [badge("cheio", "warn")] }, pending: { badges: [badge("→ node-1", "ok")], status: "new" } }, [], [flow("novo", "n1", 2)]),
    },
  ],
};

// =====================================================================================
// Cena 39: upgrade do cluster (isométrica)
// =====================================================================================

type Q39 = {
  cp?: { status?: Status; badges?: Badge[] };
  nodes?: [NodeQ, NodeQ, NodeQ];
  pdb?: boolean;
  podStatus?: Partial<Record<"web-1" | "web-2" | "db-0", Status>>;
  manifest?: boolean;
  moved?: boolean; // web-1 já está no node-2
};

const CP_AT = at(10.4, -9);

function entidades39(q: Q39): IsoEntity[] {
  const out: IsoEntity[] = [];
  const ns = q.nodes ?? [{}, {}, {}];
  ns.forEach((nq, i) => out.push({ ...node(`n${i + 1}`, nq.badges ? `node-${i + 1} · ${nq.badges[0].text}` : (nq.label ?? `node-${i + 1}`), ...nodeRow(i)), status: nq.status }));
  out.push(box("cp", ...CP_AT, "cpu", "control plane", { size: "md", tone: "sky", status: q.cp?.status, badges: q.cp?.badges }));
  out.push(
    pod("web-1", q.moved ? "n2" : "n1", q.moved ? "C" : "B", "web-1", podRes("web-1", "10.42.0.4", q.moved ? "node-2" : "node-1"), { tone: "mana", status: q.podStatus?.["web-1"] }),
    pod("web-2", "n2", "B", "web-2", podRes("web-2", "10.42.1.5", "node-2"), { tone: "mana", status: q.podStatus?.["web-2"] }),
    pod("db-0", "n1", "C", "db-0", podRes("db-0", "10.42.0.9", "node-1"), { tone: "rune", status: q.podStatus?.["db-0"] }),
  );
  if (q.pdb) out.push(box("pdb", ...at(-9, 4), "shield", "PDB minAvailable 1", { size: "sm", tone: "rose", status: "warn" }));
  if (q.manifest) out.push(box("manifesto", ...at(0, -9), "file-text", "Ingress extensions/v1beta1", { size: "sm", tone: "rose", status: "bad", badges: [badge("API removida", "bad")] }));
  return out;
}

const stage39 = (q: Q39, links: IsoLink[] = [], flows: IsoFlow[] = []): SceneStep["stage"] => ({ mode: "iso", entities: entidades39(q), links, flows });
const m39 = (cp: string, nodes: string, tone?: Metric["tone"]): Metric[] => [
  { id: "cp", label: "Control plane", value: cp, tone },
  { id: "nodes", label: "Kubelets", value: nodes },
];

export const upgradeDoCluster: SceneDef = {
  title: "Upgrade do cluster: control plane primeiro, depois node a node",
  summary: "O upgrade segue uma ordem fixa (backup do etcd, control plane um minor por vez, depois drain, kubelet e uncordon em cada node), respeita o version skew, esbarra em PDBs que travam o drain e em APIs removidas que quebram manifestos.",
  shell: "kubectl",
  goals: [
    { text: "Ver a ordem: etcd, control plane, nodes", step: 3 },
    { text: "Percorrer cordon, drain e uncordon em um node", step: 5 },
    { text: "Diagnosticar um drain travado por PDB", step: 6 },
    { text: "Achar as APIs removidas antes do upgrade", step: 9 },
  ],
  steps: [
    // 1
    {
      kind: "contexto",
      nav: "Cluster na 1.33",
      title: "Um cluster na 1.33 que precisa chegar à 1.34",
      body: [
        "O control plane e os três nodes estão na `v1.33`. O Kubernetes publica três versões por ano, e cada uma tem cerca de 14 meses de suporte: o upgrade é uma rotina, e não um evento.",
        "A pergunta é a ordem: quem sobe primeiro, quantas versões se pode pular, e como não derrubar o serviço no caminho.",
      ],
      changes: ["control plane v1.33", "3 nodes v1.33"],
      metrics: m39("v1.33", "v1.33 ×3"),
      focus: ["cp", "n1"],
      stage: stage39({ cp: { badges: [badge("v1.33.5", "info")] }, nodes: [{ badges: [badge("kubelet v1.33", "info")] }, { badges: [badge("kubelet v1.33", "info")] }, { badges: [badge("kubelet v1.33", "info")] }] }),
    },
    // 2
    {
      kind: "conceito",
      nav: "Backup e plan",
      title: "Antes de tudo: backup do etcd e kubeadm upgrade plan",
      body: [
        "O Kubernetes **não suporta downgrade** do control plane: o backup do etcd (aula 6) é o plano de volta. Leia as notas da versão e varra as APIs removidas (mais adiante), e ensaie em um cluster de teste.",
        "O `kubeadm upgrade plan` é seguro: lista as versões possíveis, os componentes que mudam e as configurações depreciadas. O control plane sobe **um minor por vez**: da 1.31 para a 1.33, passa-se pela 1.32.",
      ],
      cmd: "kubeadm upgrade plan",
      changes: ["+ snapshot do etcd", "kubeadm upgrade plan lista as versões"],
      metrics: m39("v1.33", "v1.33 ×3"),
      focus: ["cp"],
      terminal: {
        suggest: ["kubeadm upgrade plan"],
        outputs: { "kubeadm upgrade plan": "[upgrade/versions] Cluster version: v1.33.5\n[upgrade/versions] kubeadm version: v1.34.2\n\nComponents that must be upgraded manually after you have upgraded the control plane with 'kubeadm upgrade apply':\nCOMPONENT   NODE     CURRENT   TARGET\nkubelet     node-1   v1.33.5   v1.34.2\nkubelet     node-2   v1.33.5   v1.34.2\nkubelet     node-3   v1.33.5   v1.34.2\n\nYou can now apply the upgrade by executing: kubeadm upgrade apply v1.34.2" },
      },
      stage: stage39({ cp: { badges: [badge("etcd snapshot", "ok"), badge("v1.33.5", "info")] }, nodes: [{ badges: [badge("kubelet v1.33", "info")] }, { badges: [badge("kubelet v1.33", "info")] }, { badges: [badge("kubelet v1.33", "info")] }] }),
    },
    // 3
    {
      kind: "conceito",
      nav: "Control plane 1º",
      title: "O control plane sobe primeiro; os kubelets antigos continuam valendo",
      body: [
        "`kubeadm upgrade apply v1.34.2` atualiza API server, controller manager, scheduler, etcd e CoreDNS. Os kubelets seguem na `1.33`: a política de **version skew** aceita kubelets até **três minors** atrás do API server, e **nunca mais novos**.",
        "É por isso que a ordem é control plane, depois nodes: um kubelet à frente do API server é proibido.",
      ],
      callout: { kind: "chave", text: "Kubelet e kube-proxy: de N-3 até N. kubectl: de N-1 a N+1. Control plane: um minor por vez." },
      changes: ["control plane v1.34.2", "kubelets v1.33 (skew 1: ok)"],
      metrics: m39("v1.34", "v1.33 ×3 (skew 1)", "ok"),
      focus: ["cp", "n1"],
      terminal: {
        suggest: ["kubectl get nodes"],
        outputs: { "kubectl get nodes": "NAME     STATUS   ROLES           AGE    VERSION\ncp-1     Ready    control-plane   400d   v1.34.2\nnode-1   Ready    <none>          400d   v1.33.5\nnode-2   Ready    <none>          400d   v1.33.5\nnode-3   Ready    <none>          400d   v1.33.5" },
      },
      stage: stage39({ cp: { status: "new", badges: [badge("v1.34.2", "ok")] }, nodes: [{ badges: [badge("kubelet v1.33", "info")] }, { badges: [badge("kubelet v1.33", "info")] }, { badges: [badge("kubelet v1.33", "info")] }] }, [link("cp", "n1", { style: "dashed", tone: "sky" })]),
    },
    // 4
    {
      kind: "conceito",
      nav: "Cordon",
      title: "Node-1: cordon marca como não agendável",
      body: [
        "Para atualizar o `node-1`, o primeiro passo é o **cordon** (que o `drain` faz sozinho): o node ganha o taint `node.kubernetes.io/unschedulable` e aparece como `Ready,SchedulingDisabled`. Os pods que já estão nele continuam rodando.",
        "Nenhum pod **novo** cai ali. O scheduler (aula 38) responde `node(s) were unschedulable` para quem tentar.",
      ],
      cmd: "kubectl cordon node-1",
      changes: ["node-1: SchedulingDisabled", "Pods atuais continuam"],
      metrics: m39("v1.34", "node-1 cordon"),
      focus: ["n1"],
      terminal: {
        suggest: ["kubectl cordon node-1", "kubectl get nodes"],
        outputs: {
          "kubectl cordon node-1": "node/node-1 cordoned",
          "kubectl get nodes": "NAME     STATUS                     ROLES           AGE    VERSION\ncp-1     Ready                      control-plane   400d   v1.34.2\nnode-1   Ready,SchedulingDisabled   <none>          400d   v1.33.5\nnode-2   Ready                      <none>          400d   v1.33.5\nnode-3   Ready                      <none>          400d   v1.33.5",
        },
      },
      stage: stage39({ cp: { badges: [badge("v1.34.2", "ok")] }, nodes: [{ status: "warn", badges: [badge("SchedulingDisabled", "warn")] }, { badges: [badge("kubelet v1.33", "info")] }, { badges: [badge("kubelet v1.33", "info")] }] }),
    },
    // 5
    {
      kind: "conceito",
      nav: "Drain",
      title: "Drain: os pods saem pela API de eviction",
      body: [
        "O `kubectl drain` **evicta** os pods, um a um, respeitando o grace period e os PodDisruptionBudgets. O `web-1` é recriado no `node-2` por seu ReplicaSet, sem derrubar a aplicação (há outra réplica no ar). DaemonSets ficam (`--ignore-daemonsets`), e `emptyDir` pede `--delete-emptydir-data`.",
        "Com o node vazio, é seguro atualizar o kubelet: `apt-get install kubelet=1.34.2-1.1`, reiniciar o serviço e fazer o `uncordon`.",
      ],
      cmd: "kubectl drain node-1 --ignore-daemonsets --delete-emptydir-data",
      changes: ["web-1 evictado e recriado no node-2", "node-1 vazio", "kubelet do node-1 → v1.34.2"],
      metrics: m39("v1.34", "node-1 v1.34", "ok"),
      focus: ["n1", "web-1"],
      terminal: {
        suggest: ["kubectl drain node-1 --ignore-daemonsets --delete-emptydir-data"],
        outputs: { "kubectl drain node-1 --ignore-daemonsets --delete-emptydir-data": "node/node-1 cordoned\nevicting pod default/web-1-6d5f7c9b8-x2k9p\npod/web-1-6d5f7c9b8-x2k9p evicted\nnode/node-1 drained" },
      },
      stage: stage39(
        { moved: true, cp: { badges: [badge("v1.34.2", "ok")] }, nodes: [{ status: "new", badges: [badge("kubelet v1.34", "ok")] }, { badges: [badge("kubelet v1.33", "info")] }, { badges: [badge("kubelet v1.33", "info")] }], podStatus: { "web-1": "new" } },
        [],
        [flow("n1", "web-1", 1)],
      ),
    },
    // 6
    {
      kind: "problema",
      nav: "PDB trava o drain",
      title: "O PDB que bloqueia: o drain não termina",
      body: [
        "O `db-0` é uma **única** réplica, com um PodDisruptionBudget `minAvailable: 1`. Evictá-lo derrubaria a disponibilidade abaixo do mínimo, então a API recusa: `Cannot evict pod as it would violate the pod's disruption budget`.",
        "O drain repete a cada 5 segundos e, sem `--timeout`, espera para sempre. A correção é na aplicação: mais réplicas e um PDB coerente (`maxUnavailable: 1`), e não `--disable-eviction`, que ignora a proteção.",
      ],
      callout: { kind: "atencao", text: "Réplica única com `minAvailable: 1` torna o node impossível de drenar. Planeje a disponibilidade antes do upgrade." },
      cmd: "kubectl drain node-1 --ignore-daemonsets --timeout=20s",
      changes: ["db-0 com PDB minAvailable 1", "Eviction recusada", "Drain preso, repetindo a cada 5 s"],
      metrics: m39("v1.34", "drain parado", "bad"),
      focus: ["db-0", "pdb", "n1"],
      terminal: {
        suggest: ["kubectl drain node-1 --ignore-daemonsets --timeout=20s"],
        outputs: { "kubectl drain node-1 --ignore-daemonsets --timeout=20s": 'evicting pod sched/api-6588678d9d-jwz8r\nerror when evicting pods/"api-6588678d9d-jwz8r" -n "sched" (will retry after 5s): Cannot evict pod as it would violate the pod\'s disruption budget.\nevicting pod sched/api-6588678d9d-jwz8r\nerror when evicting pods/"api-6588678d9d-jwz8r" -n "sched" (will retry after 5s): Cannot evict pod as it would violate the pod\'s disruption budget.\nerror: unable to drain node "node-1" due to error: ... global timeout reached: 20s' },
      },
      stage: stage39({ pdb: true, podStatus: { "db-0": "bad" }, cp: { badges: [badge("v1.34.2", "ok")] }, nodes: [{ status: "warn", badges: [badge("drain parado", "bad")] }, { badges: [badge("kubelet v1.33", "info")] }, { badges: [badge("kubelet v1.33", "info")] }] }, [link("pdb", "db-0", { style: "dashed", tone: "rose" })], [flow("n1", "db-0", 1, { kind: "bad" })]),
    },
    // 7
    {
      kind: "solucao",
      nav: "Uncordon e rodízio",
      title: "Uncordon e o próximo node, um de cada vez",
      body: [
        "Com o PDB coerente (réplicas suficientes), o drain termina, o kubelet sobe para `v1.34.2` e o `kubectl uncordon` devolve o node ao pool. Ele volta **vazio**: o scheduler não rebalanceia, só os pods novos o ocupam.",
        "Repete-se o ciclo no `node-2` e no `node-3`, **um de cada vez** ou em lotes pequenos, olhando a latência e os erros do serviço entre uma etapa e outra.",
      ],
      cmd: "kubectl uncordon node-1",
      changes: ["node-1: uncordon, v1.34.2", "node-2 e node-3 na fila"],
      metrics: m39("v1.34", "1 de 3 atualizado", "ok"),
      focus: ["n1", "n2", "n3"],
      terminal: {
        suggest: ["kubectl uncordon node-1"],
        outputs: { "kubectl uncordon node-1": "node/node-1 uncordoned" },
      },
      stage: stage39({ moved: true, cp: { badges: [badge("v1.34.2", "ok")] }, nodes: [{ status: "new", badges: [badge("kubelet v1.34", "ok")] }, { badges: [badge("próximo", "warn")] }, { badges: [badge("kubelet v1.33", "info")] }] }),
    },
    // 8
    {
      kind: "tradeoff",
      nav: "In-place ou surge",
      title: "Atualizar no lugar ou trocar o node por um novo",
      body: [
        "Atualizar o node **no lugar** (kubeadm) é simples e economiza máquinas, mas o node muda de estado. A alternativa, comum em nuvem, é o **surge**: criar nodes novos já na versão nova, drenar os antigos e removê-los. O rollback é parar de usar os novos.",
        "Em serviços gerenciados (EKS, GKE, AKS), o provedor atualiza o control plane, e os grupos de nodes costumam usar o surge, com um limite de nodes extras (`maxSurge`) como no Deployment da aula 14.",
      ],
      changes: ["In-place: kubeadm, kubelet no mesmo node", "Surge: nodes novos, drain dos antigos"],
      metrics: m39("v1.34", "2 de 3 atualizados"),
      focus: ["n1", "n2"],
      stage: stage39({ moved: true, cp: { badges: [badge("v1.34.2", "ok")] }, nodes: [{ badges: [badge("kubelet v1.34", "ok")] }, { badges: [badge("kubelet v1.34", "ok")] }, { badges: [badge("kubelet v1.33", "info")] }] }),
    },
    // 9
    {
      kind: "problema",
      nav: "APIs removidas",
      title: "O manifesto que usava uma API que já não existe",
      body: [
        "Um Helm chart antigo ainda declara `Ingress` em `extensions/v1beta1`, removida na 1.22; um CronJob `batch/v1beta1` foi removido na 1.25. Ao aplicar, o erro é `no matches for kind ... in version ...`, e o deploy quebra, de preferência **depois** do upgrade.",
        "Antes, varra o cluster (a métrica `apiserver_requested_deprecated_apis` e os avisos do `kubectl`), os manifestos e charts (`pluto`, `kubent`) e os operadores. No laboratório, `kubectl get endpoints` avisou: `v1 Endpoints is deprecated in v1.33+`.",
      ],
      callout: { kind: "atencao", text: "O upgrade de um minor por vez dá tempo de corrigir: as remoções vêm anunciadas em cada versão." },
      cmd: "kubectl get endpoints",
      changes: ["+ manifesto com API removida", "Aviso de depreciação do API server", "Métrica apiserver_requested_deprecated_apis"],
      metrics: m39("v1.34", "manifesto quebra", "bad"),
      focus: ["manifesto", "cp"],
      terminal: {
        suggest: ["kubectl get endpoints"],
        outputs: { "kubectl get endpoints": "Warning: v1 Endpoints is deprecated in v1.33+; use discovery.k8s.io/v1 EndpointSlice\nNAME         ENDPOINTS         AGE\nkubernetes   172.27.0.2:6443   47m" },
      },
      stage: stage39({ manifest: true, moved: true, cp: { status: "warn", badges: [badge("apiserver_requested_deprecated_apis", "warn")] }, nodes: [{ badges: [badge("kubelet v1.34", "ok")] }, { badges: [badge("kubelet v1.34", "ok")] }, { badges: [badge("kubelet v1.34", "ok")] }] }, [link("manifesto", "cp", { style: "dashed", tone: "rose" })], [flow("manifesto", "cp", 1, { kind: "bad" })]),
    },
    // 10
    {
      kind: "resumo",
      nav: "Resumo",
      title: "Upgrade: ordem, skew, PDB e APIs",
      body: [
        "Backup do etcd, control plane um minor por vez, depois cada node com cordon, drain, kubelet e uncordon, respeitando o skew (kubelet até 3 minors atrás). O drain só é seguro com aplicações preparadas (réplicas, PDB coerente).",
        "Varra as APIs removidas antes, atualize os complementos e ensaie. Um upgrade por quatro a seis meses é muito mais fácil do que um grande salto a cada dois anos.",
      ],
      metrics: m39("v1.34", "3 de 3 atualizados", "ok"),
      extra: [
        {
          kind: "grid",
          label: "Antes de cada upgrade",
          colHeaders: ["Item", "Comando ou fonte", "Por quê"],
          rows: [
            ["Backup do etcd", "etcdctl snapshot save", "não há downgrade"],
            ["Plano e skew", "kubeadm upgrade plan", "um minor por vez"],
            ["APIs removidas", "pluto, kubent, métrica", "manifestos quebram"],
            ["Drain seguro", "PDB e réplicas ≥ 2", "evita o drain preso"],
          ],
        },
      ],
      stage: stage39({ moved: true, cp: { status: "new", badges: [badge("v1.34.2", "ok")] }, nodes: [{ badges: [badge("kubelet v1.34", "ok")] }, { badges: [badge("kubelet v1.34", "ok")] }, { badges: [badge("kubelet v1.34", "ok")] }] }),
    },
  ],
};

// =====================================================================================
// Cena 40: troubleshooting, um incidente por passo (isométrica)
// =====================================================================================

type PodState = { status?: Status; badges?: Badge[] };
type Q40 = {
  api1?: PodState;
  api2?: PodState;
  api3?: PodState;
  svc?: { status?: Status; badges?: Badge[] };
  event?: boolean;
};

const SVC40_AT = at(10.4, -9);
const USERS40_AT = at(10.4, -18);

function entidades40(q: Q40): IsoEntity[] {
  const out: IsoEntity[] = [node("n1", "node-1", ...nodeRow(0)), node("n2", "node-2", ...nodeRow(1))];
  const p = (id: "api-1" | "api-2" | "api-3", parent: string, slot: "B" | "C", ps?: PodState) => pod(id, parent, slot, id, podRes(id, "10.42.0.1", parent === "n1" ? "node-1" : "node-2"), { tone: "mana", status: ps?.status, badges: ps?.badges });
  out.push(p("api-1", "n1", "B", q.api1), p("api-2", "n1", "C", q.api2), p("api-3", "n2", "B", q.api3));
  out.push(service("svc", ...SVC40_AT, "api", { type: "ClusterIP", ip: "10.43.0.50", ports: "80/TCP", age: "1d" }, { status: q.svc?.status, badges: q.svc?.badges }));
  out.push(box("users", ...USERS40_AT, "user", "usuários", { size: "sm", tone: "sky" }));
  return out;
}

const stage40 = (q: Q40, links: IsoLink[] = [], flows: IsoFlow[] = []): SceneStep["stage"] => ({ mode: "iso", entities: entidades40(q), links, flows });
const m40 = (ready: string, sintoma: string, tone?: Metric["tone"]): Metric[] => [
  { id: "ready", label: "Pods prontos", value: ready, tone },
  { id: "sintoma", label: "Sintoma", value: sintoma },
];
const SVC_LINKS: IsoLink[] = [link("svc", "api-1", { style: "dashed", tone: "violet" }), link("svc", "api-2", { style: "dashed", tone: "violet" }), link("svc", "api-3", { style: "dashed", tone: "violet" })];
const USERS_TO_SVC = (kind: IsoFlow["kind"] = "req") => flow("users", "svc", 1, { kind });

export const troubleshooting: SceneDef = {
  title: "Troubleshooting: um incidente por passo, o comando que acha a causa",
  summary: "Cada sintoma (Pending, ImagePullBackOff, CrashLoopBackOff, OOMKilled, Service sem endpoints) tem poucas causas e uma sequência curta de comandos que as separa: status, describe, logs --previous, eventos e endpoints.",
  shell: "kubectl",
  goals: [
    { text: "Seguir a escada de comandos até a causa", step: 2 },
    { text: "Diagnosticar CrashLoopBackOff e OOMKilled pelo exit code", step: 5 },
    { text: "Achar por que um Service não tem endpoints", step: 7 },
    { text: "Ler os eventos em ordem", step: 9 },
  ],
  steps: [
    // 1
    {
      kind: "contexto",
      nav: "0/3 réplicas",
      title: "Três da manhã: o painel mostra 0/3 réplicas prontas",
      body: [
        "A `api` tem três réplicas e um Service na frente. O alerta diz que não há nenhuma pronta, e os usuários recebem erro.",
        "O método é descer a escada de fora para dentro: o STATUS de cada pod diz em que fase travou, e o `describe`, os eventos e os logs dizem por quê. Cada passo desta cena é um sintoma diferente.",
      ],
      cmd: "kubectl get pods -o wide",
      changes: ["3 réplicas, nenhuma pronta", "Usuários recebem erro"],
      metrics: m40("0/3", "5xx", "bad"),
      focus: ["svc", "api-1", "api-3"],
      terminal: {
        suggest: ["kubectl get pods"],
        outputs: { "kubectl get pods": "NAME       READY   STATUS             RESTARTS      AGE\napi-1      0/1     CrashLoopBackOff   3 (28s ago)   67s\napi-2      0/1     ImagePullBackOff   0             41s\napi-3      0/1     Pending            0             41s" },
      },
      stage: stage40({ api1: { status: "bad" }, api2: { status: "bad" }, api3: { status: "warn" }, svc: { status: "warn" } }, SVC_LINKS, [USERS_TO_SVC("bad")]),
    },
    // 2
    {
      kind: "problema",
      nav: "Pending",
      title: "Pending: o pod não achou lugar",
      body: [
        "`api-3` está `Pending`: ainda sem node. O `describe pod` mostra o evento `FailedScheduling` com a razão em uma linha, e a aula 38 ensina a lê-la: `Insufficient cpu`, `untolerated taint`, `didn't match Pod's node affinity/selector`.",
        "Outras causas de `Pending`: um PVC que não vincula (aula 28) e quota esgotada (o erro vem na criação do ReplicaSet). Se há node mas o STATUS é `ContainerCreating`, o problema é de volume, CNI ou imagem.",
      ],
      cmd: "kubectl describe pod api-3",
      changes: ["api-3: Pending, 0 nodes viáveis", "Evento FailedScheduling"],
      metrics: m40("0/3", "Pending"),
      focus: ["api-3"],
      terminal: {
        suggest: ["kubectl describe pod api-3"],
        outputs: { "kubectl describe pod api-3": "Status:           Pending\nEvents:\n  Type     Reason            Age   From               Message\n  ----     ------            ----  ----               -------\n  Warning  FailedScheduling  3s    default-scheduler  0/1 nodes are available: 1 node(s) didn't match Pod's node affinity/selector. no new claims to deallocate, preemption: 0/1 nodes are available: 1 Preemption is not helpful for scheduling." },
      },
      stage: stage40({ api1: { status: "muted" }, api2: { status: "muted" }, api3: { status: "warn", badges: [badge("Pending", "warn")] } }, [], []),
    },
    // 3
    {
      kind: "problema",
      nav: "ImagePullBackOff",
      title: "ImagePullBackOff: a imagem não veio",
      body: [
        "O kubelet tenta baixar a imagem, falha (`ErrImagePull`) e espera com intervalos crescentes. A causa está no evento `Failed`: `not found` (tag inexistente), `no such host` (registry inalcançável), `unauthorized` (falta um `imagePullSecret`) ou `429` (limite de pulls).",
        "No laboratório, a tag `busybox:9.99-nao-existe` deu `not found`, e um registry inexistente deu `lookup ...: no such host`.",
      ],
      cmd: "kubectl get events --field-selector involvedObject.name=api-2",
      changes: ["api-2: ErrImagePull → ImagePullBackOff", "Evento Failed com a causa: not found"],
      metrics: m40("0/3", "ImagePullBackOff"),
      focus: ["api-2"],
      terminal: {
        suggest: ["kubectl get events --field-selector involvedObject.name=api-2"],
        outputs: { "kubectl get events --field-selector involvedObject.name=api-2": 'Warning  Failed   Failed to pull image "busybox:9.99-nao-existe": ... docker.io/library/busybox:9.99-nao-existe: not found\nWarning  Failed   Error: ErrImagePull\nNormal   BackOff  Back-off pulling image "busybox:9.99-nao-existe"\nWarning  Failed   Error: ImagePullBackOff' },
      },
      stage: stage40({ api1: { status: "muted" }, api2: { status: "bad", badges: [badge("ImagePullBackOff", "bad")] }, api3: { status: "muted" } }, [], []),
    },
    // 4
    {
      kind: "problema",
      nav: "CrashLoopBackOff",
      title: "CrashLoopBackOff: o container morre e é reiniciado",
      body: [
        "`CrashLoopBackOff` é o estado de **espera** entre reinícios (10 s, 20 s, 40 s, até 5 min), e não a causa. A causa está em por que o processo saiu: leia o `Last State` do `describe` (motivo e exit code) e os logs do container **anterior** com `logs --previous`.",
        "Aqui o log diz `variavel DB_URL ausente`, e o exit code é 3: erro da aplicação. Sem o `--previous`, o `logs` mostraria o container recém-criado, ainda vazio.",
      ],
      cmd: "kubectl logs api-1 --previous",
      changes: ["api-1: Last State Error, exit code 3", "Log anterior: variável ausente"],
      metrics: m40("0/3", "CrashLoopBackOff"),
      focus: ["api-1"],
      terminal: {
        suggest: ["kubectl logs api-1 --previous", "kubectl describe pod api-1"],
        outputs: {
          "kubectl logs api-1 --previous": "iniciando\nERRO: variavel DB_URL ausente",
          "kubectl describe pod api-1": "    Last State:     Terminated\n      Reason:       Error\n      Exit Code:    3\nEvents:\n  Warning  BackOff  2s (x4 over 40s)  kubelet  Back-off restarting failed container app in pod crash_inc(0fac1b5f-0645-4c13-965c-3538d0b3c91d)",
        },
      },
      stage: stage40({ api1: { status: "bad", badges: [badge("exit 3", "bad")] }, api2: { status: "muted" }, api3: { status: "muted" } }, [], []),
    },
    // 5
    {
      kind: "problema",
      nav: "OOMKilled",
      title: "OOMKilled: a memória estourou o limite (exit 137)",
      body: [
        "Se o `Last State` diz `Reason: OOMKilled` e `Exit Code: 137` (128 + SIGKILL), o container passou do `limits.memory`. No laboratório, um limite de 50 Mi com uma alocação de 200 Mi levou o pod de `OOMKilled` a `CrashLoopBackOff`.",
        "Para Java, o suspeito é a JVM sem `MaxRAMPercentage`: heap, metaspace, threads e memória nativa passam do limite. Um 137 sem OOM pode ser a liveness probe matando o container.",
      ],
      cmd: "kubectl get pod api-2 -o jsonpath='{.status.containerStatuses[0].lastState}'",
      changes: ["api-2: Reason OOMKilled, exit code 137", "limits.memory abaixo do consumo"],
      metrics: m40("0/3", "OOMKilled"),
      focus: ["api-2"],
      terminal: {
        suggest: ["kubectl get pod oom -o jsonpath='{.status.containerStatuses[0].lastState}'"],
        outputs: { "kubectl get pod oom -o jsonpath='{.status.containerStatuses[0].lastState}'": '{"terminated":{"exitCode":137,"finishedAt":"2026-12-01T00:48:48Z","reason":"OOMKilled","startedAt":"2026-12-01T00:48:47Z"}}' },
      },
      stage: stage40({ api1: { status: "muted" }, api2: { status: "bad", badges: [badge("OOMKilled", "bad"), badge("exit 137", "bad")] }, api3: { status: "muted" } }, [], []),
    },
    // 6
    {
      kind: "conceito",
      nav: "Sem tráfego",
      title: "Os pods sobem, mas o Service continua sem tráfego",
      body: [
        "Corrigidos os três, os pods estão `Running`, mas os usuários ainda recebem erro. Agora a pergunta é só uma: **o Service enxerga algum pod pronto?** O comando é `kubectl get endpoints api`.",
        "`<none>` nos endpoints aponta para três causas, na ordem: o `selector` não casa com os labels, os pods não estão `Ready` (readiness) ou, com endpoints existentes, o `targetPort` está errado.",
      ],
      cmd: "kubectl get endpoints api",
      changes: ["Pods Running", "Service sem endpoints"],
      metrics: m40("1/3", "Service sem endpoints", "warn"),
      focus: ["svc", "users"],
      terminal: {
        suggest: ["kubectl get endpoints api api-selector"],
        outputs: { "kubectl get endpoints api api-selector": "NAME           ENDPOINTS         AGE\napi            10.42.0.29:8080   22s\napi-selector   <none>            22s" },
      },
      stage: stage40({ api1: { status: "ok" }, api2: { status: "ok" }, api3: { status: "ok" }, svc: { status: "warn", badges: [badge("endpoints: ?", "warn")] } }, SVC_LINKS, [USERS_TO_SVC("bad")]),
    },
    // 7
    {
      kind: "problema",
      nav: "Selector errado",
      title: "O selector do Service não casa com os labels",
      body: [
        "O Service `api-selector` procura `app=apii`, e os pods se chamam `app=api`: nenhum casa, e os endpoints ficam `<none>`. O `describe svc` mostra `Selector: app=apii` e `Endpoints:` vazio.",
        "Confira com `kubectl get pods --show-labels` e corrija o selector. Não é preciso reiniciar nada: o controller de EndpointSlice reage na hora.",
      ],
      cmd: "kubectl describe svc api-selector",
      changes: ["Service procura app=apii", "Nenhum pod casa: endpoints <none>"],
      metrics: m40("3/3", "endpoints <none>", "bad"),
      focus: ["svc", "api-1"],
      terminal: {
        suggest: ["kubectl describe svc api-selector"],
        outputs: { "kubectl describe svc api-selector": "Name:      api-selector\nSelector:  app=apii\nType:      ClusterIP\nPort:      <unset>  80/TCP\nTargetPort: 8080/TCP\nEndpoints:" },
      },
      stage: stage40({ api1: { status: "ok", badges: [badge("app=api", "info")] }, api2: { status: "ok" }, api3: { status: "ok" }, svc: { status: "bad", badges: [badge("selector app=apii", "bad")] } }, [link("svc", "api-1", { style: "dashed", tone: "rose" })], [USERS_TO_SVC("bad")]),
    },
    // 8
    {
      kind: "problema",
      nav: "Readiness e porta",
      title: "Readiness falhando e targetPort errado",
      body: [
        "Outra causa: o pod está `Running` mas `0/1`, porque a **readiness** falha (`HTTP probe failed with statuscode: 404`). Na EndpointSlice, `ready=false`: ele fica fora da distribuição. No laboratório, um dos dois pods era `api-ok` e o outro, `api-doente`: só um endpoint.",
        "E, quando os endpoints **existem** mas a conexão é recusada (um 502), o `targetPort` está errado: confirme a porta em que o container realmente escuta, com um `port-forward` direto ao pod.",
      ],
      cmd: "kubectl describe pod api-doente",
      changes: ["api-doente: Running 0/1 (readiness 404)", "EndpointSlice: ready=false", "targetPort errado: endpoints existem, conexão recusada"],
      metrics: m40("2/3", "1 endpoint", "warn"),
      focus: ["api-2", "svc"],
      terminal: {
        suggest: ["kubectl describe pod api-doente"],
        outputs: { "kubectl describe pod api-doente": "    Readiness:      http-get http://:8080/pronto delay=0s timeout=1s period=3s #success=1 #failure=3\nEvents:\n  Warning  Unhealthy  2s (x8 over 21s)  kubelet  Readiness probe failed: HTTP probe failed with statuscode: 404" },
      },
      stage: stage40({ api1: { status: "ok" }, api2: { status: "warn", badges: [badge("0/1 readiness", "warn")] }, api3: { status: "ok" }, svc: { badges: [badge("2 endpoints", "info")] } }, SVC_LINKS, [USERS_TO_SVC(), flow("svc", "api-2", 1, { kind: "bad" })]),
    },
    // 9
    {
      kind: "conceito",
      nav: "Eventos",
      title: "Os eventos contam a história, em ordem",
      body: [
        "`kubectl get events --sort-by=.lastTimestamp` mostra o que o cluster fez, na ordem: agendou, baixou a imagem, iniciou, falhou, esperou. Eles duram cerca de **1 hora**: exporte-os durante um incidente.",
        "Se muitos Deployments falham juntos, olhe o que é compartilhado antes de cada aplicação: o node (`describe node`), o DNS (aula 33), a NetworkPolicy (aula 34) e o RBAC (aula 35, o `Forbidden`).",
      ],
      cmd: "kubectl get events --sort-by=.lastTimestamp",
      changes: ["Eventos ordenados por tempo", "Eventos expiram em cerca de 1 hora"],
      metrics: m40("3/3", "história lida", "ok"),
      focus: ["n1", "n2"],
      terminal: {
        suggest: ["kubectl get events --sort-by=.lastTimestamp"],
        outputs: { "kubectl get events --sort-by=.lastTimestamp": "LAST SEEN   TYPE      REASON      OBJECT      MESSAGE\n10s         Warning   Failed      pod/registro   Error: ImagePullBackOff\n8s          Normal    BackOff     pod/imagem     Back-off pulling image \"busybox:9.99-nao-existe\"\n5s          Warning   BackOff     pod/oom        Back-off restarting failed container app in pod oom_inc(...)\n5s          Warning   BackOff     pod/crash      Back-off restarting failed container app in pod crash_inc(...)" },
      },
      stage: stage40({ api1: { status: "ok" }, api2: { status: "ok" }, api3: { status: "ok" }, svc: { status: "ok" } }, SVC_LINKS, [USERS_TO_SVC()]),
    },
    // 10
    {
      kind: "resumo",
      nav: "Resumo",
      title: "O sintoma aponta o comando",
      body: [
        "Pending: `describe pod` e a mensagem do scheduler. ImagePullBackOff: o evento `Failed`. CrashLoopBackOff: `logs --previous` e o exit code. OOMKilled: o limite contra o consumo. Service sem tráfego: `get endpoints`, o selector, a readiness e o `targetPort`.",
        "Não reinicie por reflexo: o `rollout restart` esconde a evidência. Colete status, `describe`, logs e eventos primeiro.",
      ],
      metrics: m40("3/3", "resolvido", "ok"),
      extra: [
        {
          kind: "grid",
          label: "Sintoma → primeiro comando",
          colHeaders: ["Sintoma", "Comando", "O que procurar"],
          rows: [
            ["Pending", "describe pod", "FailedScheduling"],
            ["ImagePullBackOff", "get events", "not found, no such host"],
            ["CrashLoopBackOff", "logs --previous", "exit code e log"],
            ["OOMKilled", "describe, top", "limits.memory, 137"],
            ["Sem tráfego", "get endpoints", "selector, readiness"],
          ],
        },
      ],
      stage: stage40({ api1: { status: "ok" }, api2: { status: "ok" }, api3: { status: "ok" }, svc: { status: "ok" } }, SVC_LINKS, [USERS_TO_SVC()]),
    },
  ],
};

// =====================================================================================
// Cena 41: Helm e GitOps (sequência)
// =====================================================================================

const msg = (id: string, from: string, to: string, atRow: number, label: string, o: Partial<SeqMessage> = {}): SeqMessage => ({ id, from, to, at: atRow, label, ...o });
const nota = (lane: string, atRow: number, text: string, tone: Tone4 = "info"): SeqNote => ({ lane, at: atRow, text, tone });
const st = (text: string, tone?: Tone4) => ({ text, tone });
type SeqStage = Extract<SceneStep["stage"], { mode: "sequence" }>;

const LANES41_H: SeqLane[] = [
  { id: "helm", label: "helm (CLI)", icon: "ship", tone: "ember" },
  { id: "api", label: "API server", icon: "cpu", tone: "sky" },
  { id: "pods", label: "Pods", icon: "box", tone: "arcane" },
];
const LANES41_G: SeqLane[] = [
  { id: "ci", label: "Dev / CI", icon: "git-branch", tone: "mana" },
  { id: "git", label: "Git (config)", icon: "folder", tone: "zinc" },
  { id: "argo", label: "Argo CD", icon: "refresh", tone: "ember" },
  { id: "k8s", label: "Cluster", icon: "cpu", tone: "sky" },
];
const sH = (messages: SeqMessage[], o: Partial<SeqStage> = {}): SceneStep["stage"] => ({ mode: "sequence", lanes: LANES41_H, messages, ...o });
const sG = (messages: SeqMessage[], o: Partial<SeqStage> = {}): SceneStep["stage"] => ({ mode: "sequence", lanes: LANES41_G, messages, ...o });
const m41 = (revisao: string, estado: string, tone?: Metric["tone"]): Metric[] => [
  { id: "rev", label: "Revisão / commit", value: revisao },
  { id: "est", label: "Estado", value: estado, tone },
];

const INSTALL: SeqMessage[] = [
  msg("i1", "helm", "helm", 0, "values + chart → manifestos", { tone: "ctrl" }),
  msg("i2", "helm", "api", 1, "apply Deployment, Service", { tone: "data" }),
  msg("i3", "api", "pods", 2, "2 pods nginx:1.27", { tone: "ok" }),
  msg("i4", "helm", "api", 3, "Secret sh.helm.release.v1.loja.v1", { tone: "ctrl" }),
];

export const helmEGitops: SceneDef = {
  title: "Helm e GitOps: do chart à release e do Git ao cluster",
  summary: "O Helm renderiza um chart com values e instala uma release com revisões e rollback; o GitOps faz o Git ser a fonte da verdade, com o Argo CD puxando o repositório, detectando drift e aplicando sync, self-heal e prune.",
  shell: "bash",
  goals: [
    { text: "Ver chart e values virarem uma release", step: 2 },
    { text: "Reverter uma release falha com helm rollback", step: 4 },
    { text: "Entender o modelo pull do Argo CD", step: 6 },
    { text: "Corrigir drift com self-heal e rollback por git revert", step: 8 },
  ],
  steps: [
    // 1
    {
      kind: "contexto",
      nav: "Chart + values",
      title: "O mesmo conjunto de manifestos, valores diferentes por ambiente",
      body: [
        "Em vez de 40 YAMLs quase iguais, um **chart** guarda os manifestos como templates, e os **values** trazem o que muda (réplicas, imagem, domínio). `helm template` renderiza sem instalar, o que serve para revisar e para o CI.",
        "O Helm 3 (e o 4) não tem servidor: o cliente fala direto com a API, com as suas credenciais.",
      ],
      cmd: "helm template loja ./loja --set replicaCount=2",
      changes: ["chart + values → manifestos renderizados"],
      metrics: m41("—", "só renderizado"),
      terminal: {
        suggest: ["helm lint ./loja"],
        outputs: { "helm lint ./loja": "==> Linting ./loja\n[INFO] Chart.yaml: icon is recommended\n\n1 chart(s) linted, 0 chart(s) failed" },
      },
      stage: sH([msg("t1", "helm", "helm", 0, "helm template (sem instalar)", { tone: "ctrl" })], { notes: [nota("helm", 1, "Deployment, Service, SA", "info")], laneState: { helm: st("chart loja 0.1.0", "info"), api: st("nada ainda", "info") } }),
    },
    // 2
    {
      kind: "conceito",
      nav: "Release",
      title: "helm upgrade --install cria a release, revisão 1",
      body: [
        "`helm upgrade --install` instala se a release não existe e atualiza se existe (idempotente). O Helm aplica os manifestos e grava o estado **no cluster**, em um Secret `sh.helm.release.v1.<nome>.v<N>` por revisão.",
        "No laboratório (Helm 4.3.2), `--wait` esperou os pods ficarem prontos, e o `STATUS: deployed` / `REVISION: 1` veio depois.",
      ],
      cmd: "helm upgrade --install loja ./loja -n helm-lab --create-namespace --set replicaCount=2 --wait",
      changes: ["+ Deployment e Service aplicados", "+ Secret da revisão 1", "STATUS: deployed"],
      metrics: m41("1", "deployed", "ok"),
      terminal: {
        suggest: ["helm history loja -n helm-lab"],
        outputs: { "helm history loja -n helm-lab": "REVISION\tUPDATED                 \tSTATUS  \tCHART     \tAPP VERSION\tDESCRIPTION\n1       \tTue Dec  1 00:52:23 2026\tdeployed\tloja-0.1.0\t1.16.0     \tInstall complete" },
      },
      stage: sH(INSTALL, { laneState: { helm: st("revisão 1", "ok"), pods: st("2/2 Running", "ok") } }),
    },
    // 3
    {
      kind: "problema",
      nav: "Upgrade falha",
      title: "Uma tag inexistente: a revisão 3 fica failed",
      body: [
        "O upgrade para `image.tag=1.99-inexistente` cria o pod novo em `ImagePullBackOff`. O rolling update (aula 14) **protege** o serviço (os três pods antigos seguem `Running`), mas a release vira `failed`: `UPGRADE FAILED: resource Deployment/helm-lab/loja not ready. status: InProgress, message: Updated: 1/3`.",
        "A espera por recursos (`--wait`) usa o `kstatus` no Helm 4. Sem `--wait`, o Helm marcaria `deployed` antes de os pods ficarem prontos.",
      ],
      cmd: "helm upgrade loja ./loja -n helm-lab --reuse-values --set image.tag=1.99-inexistente --wait --timeout 40s",
      changes: ["revisão 3: pod novo em ImagePullBackOff", "Release: failed", "Pods antigos seguem no ar"],
      metrics: m41("3", "failed", "bad"),
      terminal: {
        suggest: ["helm history loja -n helm-lab"],
        outputs: { "helm history loja -n helm-lab": "REVISION\tUPDATED                 \tSTATUS    \tCHART     \tDESCRIPTION\n1       \tTue Dec  1 00:52:23 2026\tsuperseded\tloja-0.1.0\tInstall complete\n2       \tTue Dec  1 00:52:39 2026\tdeployed  \tloja-0.1.0\tUpgrade complete\n3       \tTue Dec  1 00:52:43 2026\tfailed    \tloja-0.1.0\tUpgrade \"loja\" failed: resource Deployment/helm-lab/loja not ready..." },
      },
      stage: sH(
        [msg("u1", "helm", "api", 0, "upgrade: tag 1.99-inexistente", { tone: "data" }), msg("u2", "api", "pods", 1, "1 pod novo + 3 antigos", { tone: "ctrl" }), msg("u3", "pods", "api", 2, "ImagePullBackOff", { tone: "bad" }), msg("u4", "api", "helm", 3, "Updated: 1/3 (timeout)", { tone: "bad" })],
        { laneState: { helm: st("failed", "bad"), pods: st("3 ok + 1 falha", "warn") } },
      ),
    },
    // 4
    {
      kind: "solucao",
      nav: "Rollback",
      title: "helm rollback cria uma revisão nova: Rollback to 2",
      body: [
        "`helm rollback loja 2` reaplica o estado da revisão 2 e registra a **revisão 4**, com a descrição `Rollback to 2`: a história não é apagada, ela cresce. Em pipelines, a opção que faz isso sozinho, na falha, é a `--rollback-on-failure` (a `--atomic` do Helm 3, depreciada no 4).",
        "O laboratório mostrou as duas: o rollback manual (revisão 4) e o automático (revisão 5 `failed`, 6 `Rollback to 4`), com a frase `rolled back due to rollback-on-failure being set`.",
      ],
      cmd: "helm rollback loja 2 -n helm-lab --wait",
      changes: ["+ revisão 4: Rollback to 2", "3 pods antigos de volta como estado desejado"],
      metrics: m41("4", "deployed", "ok"),
      terminal: {
        suggest: ["helm history loja -n helm-lab"],
        outputs: { "helm history loja -n helm-lab": "REVISION\tUPDATED                 \tSTATUS    \tCHART     \tDESCRIPTION\n3       \tTue Dec  1 00:52:43 2026\tfailed    \tloja-0.1.0\tUpgrade \"loja\" failed: resource Deployment/helm-lab/loja not ready...\n4       \tTue Dec  1 00:53:29 2026\tdeployed  \tloja-0.1.0\tRollback to 2" },
      },
      stage: sH(
        [msg("r1", "helm", "api", 0, "rollback para a revisão 2", { tone: "data" }), msg("r2", "api", "pods", 1, "remove o pod novo", { tone: "ctrl" }), msg("r3", "pods", "api", 2, "3/3 Running", { tone: "ok" }), msg("r4", "api", "helm", 3, "revisão 4: Rollback to 2", { tone: "ok" })],
        { laneState: { helm: st("deployed (rev 4)", "ok"), pods: st("3/3 Running", "ok") } },
      ),
    },
    // 5
    {
      kind: "problema",
      nav: "Deploy por push",
      title: "O limite do Helm: alguém precisa rodar o comando, com credenciais",
      body: [
        "O `helm upgrade` é um comando **imperativo**: o CI precisa de um token do cluster, e nada garante que o cluster continue igual ao repositório. Alguém corrige a produção com `kubectl edit` de madrugada e a mudança nunca volta ao Git.",
        "Seis meses depois, ninguém sabe por que a produção tem `replicas: 7` e a homologação, `2`: o **drift**. Falta uma fonte da verdade que o cluster **obedeça**.",
      ],
      callout: { kind: "atencao", text: "Credencial de cluster dentro do CI é um alvo: quem compromete o pipeline compromete o cluster." },
      changes: ["CI com token do cluster", "kubectl edit sem registro no Git", "Git ≠ cluster"],
      metrics: m41("manual", "drift", "bad"),
      stage: sG(
        [msg("p1", "ci", "k8s", 0, "helm upgrade (token do cluster)", { tone: "data" }), msg("p2", "ci", "k8s", 2, "kubectl edit: replicas 7", { tone: "bad" }), msg("p3", "git", "git", 4, "Git ainda diz replicas: 2", { tone: "ctrl" })],
        { notes: [nota("k8s", 5, "produção diverge do Git", "bad")], laneState: { ci: st("com credencial", "warn"), git: st("replicas 2", "info"), k8s: st("replicas 7", "bad") } },
      ),
    },
    // 6
    {
      kind: "conceito",
      nav: "Pull do Argo CD",
      title: "GitOps: o agente dentro do cluster puxa o Git",
      body: [
        "O **Argo CD** (ou o Flux) roda **dentro** do cluster, observa o repositório de configuração e compara o que o Git renderiza com o que está no cluster. Se há diferença, a aplicação fica `OutOfSync` e, com o sync automático, o agente aplica.",
        "O CI **nunca recebe credencial do cluster**: o modelo é *pull*. É o laço da aula 1 (spec contra status) com o Git como `spec`.",
      ],
      cmd: "kubectl get application loja -n argocd",
      changes: ["+ Argo CD observando o repositório", "Compara Git renderizado com o cluster", "CI sem credencial de cluster"],
      metrics: m41("a1b2c3d", "Synced", "ok"),
      terminal: {
        suggest: ["kubectl get application loja -n argocd"],
        outputs: { "kubectl get application loja -n argocd": "NAME   SYNC STATUS   HEALTH STATUS\nloja   Synced        Healthy" },
      },
      stage: sG(
        [msg("g1", "argo", "git", 0, "lê o repositório (a cada ~3 min ou webhook)", { tone: "ctrl" }), msg("g2", "git", "argo", 1, "manifestos @ a1b2c3d", { tone: "data" }), msg("g3", "argo", "k8s", 3, "compara com o cluster", { tone: "ctrl" }), msg("g4", "k8s", "argo", 4, "estado atual", { tone: "ok" })],
        { laneState: { argo: st("Synced", "ok"), git: st("fonte da verdade", "info"), k8s: st("= Git", "ok") } },
      ),
    },
    // 7
    {
      kind: "solucao",
      nav: "Deploy é um commit",
      title: "O deploy é um commit: o CI altera o Git, e o Argo aplica",
      body: [
        "O CI constrói e publica a imagem `1.4.2` e abre um commit (ou um pull request) no repositório de **configuração**, trocando a tag. **O merge é o deploy**, com autor, revisão e histórico.",
        "O Argo CD vê o commit novo, marca `OutOfSync` e aplica (`sync`). Segredos não entram em texto claro: Sealed Secrets, SOPS ou External Secrets Operator (aula 27).",
      ],
      changes: ["+ commit: image tag 1.4.2", "Argo: OutOfSync → sync", "Cluster na 1.4.2"],
      metrics: m41("e4f5a6b", "Synced (1.4.2)", "ok"),
      stage: sG(
        [msg("d1", "ci", "git", 0, "commit: tag 1.4.2", { tone: "data" }), msg("d2", "argo", "git", 2, "detecta commit novo", { tone: "ctrl" }), msg("d3", "argo", "k8s", 3, "sync: aplica 1.4.2", { tone: "ok" }), msg("d4", "k8s", "argo", 4, "Healthy", { tone: "ok" })],
        { laneState: { git: st("e4f5a6b", "info"), argo: st("Synced", "ok"), k8s: st("loja/web:1.4.2", "ok") } },
      ),
    },
    // 8
    {
      kind: "conceito",
      nav: "Drift e self-heal",
      title: "Drift: o kubectl edit é detectado e desfeito",
      body: [
        "Alguém muda o cluster à mão. O Argo CD vê que o estado vivo diverge do Git e marca `OutOfSync`; com **`selfHeal: true`**, ele **reverte** a mudança em segundos. Sem o self-heal, o drift fica visível, mas continua lá.",
        "O preço é que a correção de emergência pelo `kubectl` deixa de valer: o time precisa de um caminho rápido pelo Git (um commit direto, ou uma pausa temporária do sync).",
      ],
      cmd: "argocd app diff loja",
      changes: ["kubectl edit no cluster", "Argo: OutOfSync", "selfHeal reverte ao estado do Git"],
      metrics: m41("e4f5a6b", "drift corrigido", "ok"),
      stage: sG(
        [msg("h1", "k8s", "k8s", 0, "kubectl edit: replicas 7", { tone: "bad" }), msg("h2", "argo", "k8s", 2, "observa o estado vivo", { tone: "ctrl" }), msg("h3", "argo", "git", 3, "Git diz replicas 2", { tone: "ctrl" }), msg("h4", "argo", "k8s", 4, "self-heal: replicas 2", { tone: "ok" })],
        { notes: [nota("argo", 1, "OutOfSync", "warn")], laneState: { argo: st("selfHeal: true", "ok"), k8s: st("replicas 2", "ok") } },
      ),
    },
    // 9
    {
      kind: "conceito",
      nav: "Prune e revert",
      title: "prune remove o que saiu do Git; o rollback é git revert",
      body: [
        "Se um recurso é apagado do repositório, o `prune: true` o remove do cluster; sem ele, o recurso fica órfão e a aplicação, `OutOfSync` para sempre. Com cuidado: confirme o que o repositório contém antes de ligar.",
        "Para reverter um deploy ruim, `git revert` do commit: o Argo aplica o estado anterior, com histórico e revisão. Cuidado com campos que outros controllers mudam, como o `replicas` com HPA (aula 30): use `ignoreDifferences`.",
      ],
      changes: ["Recurso removido do Git → prune", "git revert → Argo aplica o anterior"],
      metrics: m41("c7d8e9f", "revertido", "ok"),
      stage: sG(
        [msg("v1", "ci", "git", 0, "git revert e4f5a6b", { tone: "data" }), msg("v2", "argo", "git", 2, "commit novo: c7d8e9f", { tone: "ctrl" }), msg("v3", "argo", "k8s", 3, "sync + prune do que saiu", { tone: "ok" })],
        { laneState: { argo: st("prune: true", "info"), k8s: st("loja/web:1.4.1", "ok") } },
      ),
    },
    // 10
    {
      kind: "resumo",
      nav: "Resumo",
      title: "Helm empacota e versiona; GitOps reconcilia",
      body: [
        "O Helm separa o que é igual (o chart) do que muda (os values), instala releases com revisões e volta com `rollback`. O Helm 4 trouxe plugins, server-side apply e a espera por `kstatus`, com flags renomeadas.",
        "O GitOps põe o Git como fonte da verdade, com um agente em modelo pull: deploy é commit, rollback é `git revert`, drift é detectado (e desfeito com self-heal), e o CI não tem credencial do cluster.",
      ],
      metrics: m41("Git", "Synced", "ok"),
      extra: [
        {
          kind: "grid",
          label: "Helm e GitOps",
          colHeaders: ["Pergunta", "Helm", "GitOps (Argo CD)"],
          rows: [
            ["O que versiona?", "revisões da release", "commits do Git"],
            ["Quem aplica?", "o cliente (push)", "o agente (pull)"],
            ["Rollback", "helm rollback", "git revert"],
            ["Drift", "não detecta", "OutOfSync, self-heal"],
          ],
        },
      ],
      stage: sG([msg("z1", "ci", "git", 0, "commit", { tone: "data" }), msg("z2", "argo", "git", 2, "lê", { tone: "ctrl" }), msg("z3", "argo", "k8s", 3, "reconcilia", { tone: "ok" })], { laneState: { argo: st("Synced", "ok") } }),
    },
  ],
};
