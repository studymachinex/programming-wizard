/**
 * Cenas do módulo "Outros workloads" da trilha Kubernetes, aulas 17 a 19 (shell kubectl).
 * daemonSets: isométrica, daemonsets.
 * statefulSetEPdb: isométrica, statefulsets-e-pdb.
 * jobsECronjobs: sequência, jobs-e-cronjobs.
 * As saídas dos terminais vêm de um k3s 1.34 de teste com 4 nodes (aulas 17 a 19); onde há valores ilustrativos, são do mesmo formato.
 */
import type { Badge, IsoEntity, IsoFlow, IsoLink, Metric, SceneDef, SceneStep, SeqLane, SeqMessage, SeqNote, Status } from "../types";
import { box, flow, link } from "../kit/common";
import { SLOT, at, node, nodeRow, pod, podRes, type SlotName } from "../kit/k8s";

type Tone4 = "ok" | "warn" | "bad" | "info";
const badge = (text: string, tone: Tone4): Badge => ({ text, tone });

// =====================================================================================
// Cena 17: DaemonSet (isométrica)
// =====================================================================================

type N = 1 | 2 | 3 | 4;
type Ag = { n: N; ver?: 1 | 2; status?: Status; badges?: Badge[]; slot?: SlotName; id?: string; age?: string; ssd?: boolean };
type Q17 = {
  nodes?: 3 | 4;
  agents: Ag[];
  ds?: { status?: Status; badges?: Badge[]; label?: string };
  dsSsd?: boolean;
  taint?: boolean;
  node4?: Status;
  apps?: Partial<Record<N, Status>>;
  logs?: boolean;
  links?: boolean;
};

const NODE_AT: Record<N, [number, number]> = { 1: at(-6, 8), 2: at(6, 8), 3: at(-6, 21), 4: at(6, 21) };
const AG_NAME: Record<N, string> = { 1: "jbmrl", 2: "p6dgs", 3: "5pf2n", 4: "v68gx" };
const AG_IP: Record<N, string> = { 1: "10.42.0.7", 2: "10.42.1.5", 3: "10.42.2.4", 4: "10.42.3.2" };
const APP_IP: Record<N, string> = { 1: "10.42.0.9", 2: "10.42.1.9", 3: "10.42.2.9", 4: "10.42.3.9" };

function entidades17(q: Q17): IsoEntity[] {
  const out: IsoEntity[] = [];
  const nodes: N[] = q.nodes === 3 ? [1, 2, 3] : [1, 2, 3, 4];
  for (const n of nodes) {
    out.push(node(`n${n}`, n === 1 ? "node-1 · control plane" : `node-${n}`, ...NODE_AT[n], { status: n === 4 ? q.node4 : undefined }));
    out.push(pod(`app${n}`, `n${n}`, "B", `api-${n}`, podRes(`api-6d5f7c9b8-${n}x2k`, APP_IP[n], `node-${n}`), { tone: "zinc", status: q.apps?.[n] }));
  }
  if (q.taint) out.push(box("taint", ...SLOT.C, "lock", "taint NoSchedule", { parent: "n1", size: "sm", tone: "rose" }));
  for (const a of q.agents) {
    const id = a.id ?? `ag${a.n}`;
    out.push(
      pod(id, `n${a.n}`, a.slot ?? "A", a.ssd ? "agente-ssd" : "agente", podRes(`${a.ssd ? "agente-ssd" : "agente-logs"}-${AG_NAME[a.n]}`, AG_IP[a.n], `node-${a.n}`, { age: a.age ?? "2m" }), {
        tone: a.ver === 2 ? "mana" : "arcane",
        icon: "file-text",
        status: a.status,
        badges: a.badges,
      }),
    );
  }
  if (q.ds) out.push(box("ds", ...at(0, 0), "layers", q.ds.label ?? "DaemonSet agente-logs", { size: "md", tone: "violet", status: q.ds.status, badges: q.ds.badges }));
  return out;
}

const linksDs = (agents: Ag[]): IsoLink[] => agents.filter((a) => !a.ssd).map((a) => link("ds", a.id ?? `ag${a.n}`, { style: "dashed", tone: "violet" }));
const flowsLogs = (agents: Ag[]): IsoFlow[] => agents.filter((a) => !a.ssd && !a.id).map((a) => flow(`app${a.n}`, `ag${a.n}`, 1, { kind: "data" }));

const m17 = (nodes: number, desired: number | string, ready: number | string, tone?: Metric["tone"]): Metric[] => [
  { id: "nodes", label: "Nodes", value: nodes },
  { id: "desired", label: "DESIRED", value: desired, tone },
  { id: "ready", label: "READY", value: ready, tone },
];

const GET_DS = (desired: number, ready = desired, age = "2m"): string =>
  [
    "NAME          DESIRED   CURRENT   READY   UP-TO-DATE   AVAILABLE   NODE SELECTOR   AGE",
    `agente-logs   ${desired}         ${desired}         ${ready}       ${desired}            ${ready}           <none>          ${age}`,
  ].join("\n");

const AG = (ns: N[], o: Partial<Ag> = {}): Ag[] => ns.map((n) => ({ n, ...o }));
const AFFINITY =
  '{"nodeAffinity":{"requiredDuringSchedulingIgnoredDuringExecution":{"nodeSelectorTerms":[{"matchFields":[{"key":"metadata.name","operator":"In","values":["node-3"]}]}]}}}';
const GET_NODES4 = [
  "NAME     STATUS   ROLES           AGE     VERSION",
  "node-1   Ready    control-plane   2m30s   v1.34.1+k3s1",
  "node-2   Ready    <none>          2m11s   v1.34.1+k3s1",
  "node-3   Ready    <none>          2m9s    v1.34.1+k3s1",
  "node-4   Ready    <none>          36s     v1.34.1+k3s1",
].join("\n");

export const daemonSets: SceneDef = {
  title: "DaemonSet: um agente por node, inclusive no node novo",
  summary: "Um DaemonSet cobre todos os nodes elegíveis: o taint do control plane deixa um node de fora até a toleration, o node novo ganha o pod sozinho, o nodeSelector restringe o conjunto, e o rolling update e o drain têm regras próprias.",
  shell: "kubectl",
  goals: [
    { text: "Ver o DESIRED acompanhar os nodes elegíveis", step: 2 },
    { text: "Cobrir o control plane com uma toleration", step: 4 },
    { text: "Ver o node novo ganhar o agente sozinho", step: 5 },
    { text: "Comparar maxUnavailable e maxSurge no rolling update", step: 8 },
  ],
  steps: [
    // 1
    {
      kind: "contexto",
      nav: "Sem agente",
      title: "Os logs ficam dentro de cada node",
      body: [
        "Cada node guarda os logs dos seus pods em `/var/log/pods`. Quando um pod é apagado, parte do histórico some com ele; sem um coletor em **cada** node, o que ficou lá se perde.",
        "Um Deployment de 3 réplicas não resolve: o scheduler pode pôr duas no mesmo node e nenhuma em outro. O `node-1` ainda tem o taint do control plane.",
      ],
      changes: ["3 nodes com um pod de aplicação cada", "node-1 com taint NoSchedule", "Nenhum coletor de logs"],
      metrics: m17(3, "—", "—"),
      focus: ["n1", "n2", "n3"],
      terminal: { suggest: ["kubectl get nodes", "kubectl describe node node-1"], outputs: { "kubectl get nodes": GET_NODES4.split("\n").slice(0, 4).join("\n"), "kubectl describe node node-1": "Name:               node-1\nRoles:              control-plane\nTaints:             node-role.kubernetes.io/control-plane:NoSchedule\nUnschedulable:      false" } },
      stage: { mode: "iso", entities: entidades17({ nodes: 3, agents: [], taint: true }) },
    },
    // 2
    {
      kind: "solucao",
      nav: "DaemonSet",
      title: "O DaemonSet cria um pod por node elegível",
      body: [
        "Um **DaemonSet** não tem `replicas`: ele recebe uma regra de **onde** rodar e cria um pod em cada node que casa com ela. O `node-2` e o `node-3` ganharam o agente.",
        "O `node-1` ficou de fora, porque o taint `NoSchedule` o protege e o DaemonSet comum não o tolera. Por isso `DESIRED` é 2, e não 3.",
      ],
      cmd: "kubectl apply -f agente-logs.yaml",
      changes: ["+ DaemonSet agente-logs", "+ agente nos nodes 2 e 3", "node-1 sem agente (taint)"],
      metrics: m17(3, 2, 2, "warn"),
      focus: ["ds", "ag2", "ag3", "n1"],
      terminal: {
        suggest: ["kubectl get ds agente-logs", "kubectl get pods -o wide"],
        outputs: { "kubectl get ds agente-logs": GET_DS(2, 2, "21s"), "kubectl apply -f agente-logs.yaml": "daemonset.apps/agente-logs created" },
      },
      stage: (() => {
        const agents = AG([2, 3], { status: "new", age: "21s" });
        return { mode: "iso" as const, entities: entidades17({ nodes: 3, agents, taint: true, ds: { status: "new", badges: [badge("DESIRED 2", "warn")] } }), links: linksDs(agents), flows: flowsLogs(agents) };
      })(),
    },
    // 3
    {
      kind: "conceito",
      nav: "Quem agenda",
      title: "O pod já nasce com o node escolhido",
      body: [
        "O controller cria cada pod com uma regra de **node affinity** que fixa o node (`metadata.name In [node-3]`). Quem confirma o lugar é o scheduler padrão: vale prioridade, preempção e a soma dos `requests`.",
        "Se o node não tem CPU livre para o pedido do agente, o pod fica `Pending` ali. O controller também acrescenta tolerations para `not-ready`, `unreachable`, `disk-pressure` e `unschedulable`: o agente fica em node doente ou isolado.",
      ],
      callout: { kind: "chave", text: "O DaemonSet escolhe o node; o scheduler padrão só confirma e aplica as regras de recursos." },
      changes: ["Pod do node-3 com node affinity por nome", "Tolerations automáticas no pod"],
      metrics: m17(3, 2, 2, "warn"),
      focus: ["ag3", "n3"],
      terminal: {
        suggest: ["kubectl get pod agente-logs-5pf2n -o jsonpath='{.spec.affinity}'"],
        outputs: { "kubectl get pod agente-logs-5pf2n -o jsonpath='{.spec.affinity}'": AFFINITY },
      },
      stage: (() => {
        const agents: Ag[] = [{ n: 2 }, { n: 3, status: "hi", badges: [badge("affinity: node-3", "info")] }];
        return { mode: "iso" as const, entities: entidades17({ nodes: 3, agents, taint: true, ds: { badges: [badge("DESIRED 2", "warn")] } }), links: linksDs(agents), flows: flowsLogs(agents) };
      })(),
    },
    // 4
    {
      kind: "solucao",
      nav: "Toleration",
      title: "Uma toleration cobre o control plane",
      body: [
        "Com `tolerations: [{key: node-role.kubernetes.io/control-plane, operator: Exists, effect: NoSchedule}]` no template, o taint deixa de barrar o agente. O pod do `node-1` aparece e `DESIRED` vai a 3.",
        "Mudar o template dispara um rolling update: os pods dos nodes 2 e 3 também são trocados, um de cada vez.",
      ],
      cmd: "kubectl patch ds agente-logs --type=json -p '[{\"op\":\"add\",\"path\":\"/spec/template/spec/tolerations\",\"value\":[{\"key\":\"node-role.kubernetes.io/control-plane\",\"operator\":\"Exists\",\"effect\":\"NoSchedule\"}]}]'",
      changes: ["+ agente no node-1", "DESIRED 2 → 3", "Template novo: pods dos nodes 2 e 3 trocados"],
      metrics: m17(3, 3, 3, "ok"),
      focus: ["ag1", "n1"],
      terminal: { suggest: ["kubectl get ds agente-logs", "kubectl get pods -o wide"], outputs: { "kubectl get ds agente-logs": GET_DS(3, 3, "38s") } },
      stage: (() => {
        const agents: Ag[] = [{ n: 1, status: "new", badges: [badge("toleration", "ok")], age: "11s" }, ...AG([2, 3], { age: "4s" })];
        return { mode: "iso" as const, entities: entidades17({ nodes: 3, agents, taint: true, ds: { badges: [badge("DESIRED 3", "ok")] } }), links: linksDs(agents), flows: flowsLogs(agents) };
      })(),
    },
    // 5
    {
      kind: "conceito",
      nav: "Node novo",
      title: "Um node entra e o agente aparece sozinho",
      body: [
        "O `node-4` entrou no cluster e, em cerca de 40 segundos, o `DESIRED` foi a 4 e o pod do agente estava rodando lá. Ninguém rodou `kubectl scale`: o controller observa a lista de nodes.",
        "Vale para qualquer reposição de máquina e para o autoscaler de cluster. O inverso também: quando o node sai, o pod sai junto.",
      ],
      callout: { kind: "bom-saber", text: "O k3s usa um DaemonSet, o `svclb-traefik`, para expor Services LoadBalancer: um pod por node." },
      changes: ["+ node-4", "+ agente no node-4", "DESIRED 3 → 4"],
      metrics: m17(4, 4, 4, "ok"),
      focus: ["n4", "ag4", "ds"],
      terminal: { suggest: ["kubectl get nodes", "kubectl get ds agente-logs"], outputs: { "kubectl get nodes": GET_NODES4, "kubectl get ds agente-logs": GET_DS(4, 4, "80s") } },
      stage: (() => {
        const agents: Ag[] = [...AG([1, 2, 3]), { n: 4, status: "new", age: "9s" }];
        return { mode: "iso" as const, entities: entidades17({ agents, taint: true, node4: "new", ds: { badges: [badge("DESIRED 4", "ok")] } }), links: linksDs(agents), flows: flowsLogs(agents) };
      })(),
    },
    // 6
    {
      kind: "conceito",
      nav: "Só alguns nodes",
      title: "nodeSelector restringe a um grupo de nodes",
      body: [
        "Um segundo DaemonSet, `agente-ssd`, tem `nodeSelector: {disco: ssd}`. Sem nenhum node com a label, o `DESIRED` é 0. Ao rodar `kubectl label node node-2 disco=ssd`, o pod aparece em poucos segundos.",
        "Remover a label (`kubectl label node node-2 disco-`) apaga o pod. A **label do node** é o que liga e desliga o agente.",
      ],
      cmd: "kubectl label node node-2 disco=ssd",
      changes: ["+ DaemonSet agente-ssd", "+ pod só no node-2", "Label disco=ssd no node-2"],
      metrics: m17(4, "4 + 1", "4 + 1", "ok"),
      focus: ["ssd", "n2"],
      terminal: {
        suggest: ["kubectl get ds agente-ssd"],
        outputs: { "kubectl get ds agente-ssd": "NAME         DESIRED   CURRENT   READY   UP-TO-DATE   AVAILABLE   NODE SELECTOR   AGE\nagente-ssd   1         1         1       1            1           disco=ssd       14s", "kubectl label node node-2 disco=ssd": "node/node-2 labeled" },
      },
      stage: (() => {
        const agents: Ag[] = [...AG([1, 2, 3, 4]), { n: 2, id: "ssd", slot: "C", ssd: true, status: "new", age: "9s", badges: [badge("disco=ssd", "info")] }];
        const ents = [...entidades17({ agents, taint: true, ds: { badges: [badge("DESIRED 4", "ok")] } })];
        ents.push(box("ds-ssd", ...at(8, 0), "layers", "DaemonSet agente-ssd", { size: "md", tone: "violet", status: "new", badges: [badge("nodeSelector disco=ssd", "info")] }));
        return { mode: "iso" as const, entities: ents, links: [...linksDs(agents), link("ds-ssd", "ssd", { style: "dashed", tone: "violet" })], flows: flowsLogs(agents) };
      })(),
    },
    // 7
    {
      kind: "problema",
      nav: "Rolling update",
      title: "A troca de versão anda um node de cada vez",
      body: [
        "O padrão é `RollingUpdate` com `maxUnavailable: 1`: o controller apaga o pod de um node, espera o novo ficar pronto e passa ao seguinte. Aqui, a versão 2 já está nos nodes 1 e 2, o `node-3` está sendo trocado e o `node-4` ainda espera.",
        "Em 4 nodes é rápido. Em 500 nodes, com `maxUnavailable: 1`, o mesmo rollout leva horas.",
      ],
      callout: { kind: "atencao", text: "Em cluster grande, use `maxUnavailable` em percentual (por exemplo, 10%) para o rollout escalar." },
      changes: ["v2 nos nodes 1 e 2", "node-3 em troca (1 indisponível)", "node-4 ainda na v1"],
      metrics: m17(4, 4, 3, "warn"),
      focus: ["ag3", "ag4", "ds"],
      terminal: {
        suggest: ["kubectl rollout status ds/agente-logs"],
        outputs: { "kubectl rollout status ds/agente-logs": ['Waiting for daemon set "agente-logs" rollout to finish: 2 out of 4 new pods have been updated...', 'Waiting for daemon set "agente-logs" rollout to finish: 3 out of 4 new pods have been updated...', 'daemon set "agente-logs" successfully rolled out'].join("\n") },
      },
      stage: (() => {
        const agents: Ag[] = [{ n: 1, ver: 2 }, { n: 2, ver: 2 }, { n: 3, ver: 2, status: "new", age: "3s", badges: [badge("subindo", "warn")] }, { n: 4, ver: 1 }];
        return { mode: "iso" as const, entities: entidades17({ agents, taint: true, ds: { badges: [badge("maxUnavailable 1", "info")] } }), links: linksDs(agents), flows: flowsLogs(agents).filter((f) => f.to !== "ag3") };
      })(),
    },
    // 8
    {
      kind: "tradeoff",
      nav: "maxSurge",
      title: "maxSurge: o pod novo sobe antes do antigo sair",
      body: [
        "Com `maxSurge: 1` e `maxUnavailable: 0`, o node recebe o pod novo **ao lado** do antigo e só depois o antigo é apagado: nunca fica sem agente. O recurso é estável desde a 1.25.",
        "O custo: dois pods por node durante a troca (mais CPU e memória) e conflito com `hostPort` ou `hostNetwork` em porta fixa. O API server recusa `maxSurge` junto de `maxUnavailable` diferente de zero.",
      ],
      changes: ["node-3 com 2 pods durante a troca", "Sem janela sem agente"],
      metrics: m17(4, 4, 4, "ok"),
      focus: ["ag3", "ag3b"],
      terminal: {
        suggest: ["kubectl patch ds agente-logs --type=merge -p '{\"spec\":{\"updateStrategy\":{\"rollingUpdate\":{\"maxSurge\":1,\"maxUnavailable\":1}}}}'"],
        outputs: { "kubectl patch ds agente-logs --type=merge -p '{\"spec\":{\"updateStrategy\":{\"rollingUpdate\":{\"maxSurge\":1,\"maxUnavailable\":1}}}}'": 'The DaemonSet "agente-logs" is invalid: spec.updateStrategy.rollingUpdate.maxSurge: Invalid value: 1: may not be set when maxUnavailable is non-zero' },
      },
      stage: (() => {
        const agents: Ag[] = [{ n: 1, ver: 2 }, { n: 2, ver: 2 }, { n: 3, ver: 1, status: "muted", badges: [badge("saindo", "warn")] }, { n: 3, id: "ag3b", ver: 2, slot: "C", status: "new", age: "3s", badges: [badge("v2", "ok")] }, { n: 4, ver: 1 }];
        return { mode: "iso" as const, entities: entidades17({ agents, taint: true, ds: { badges: [badge("maxSurge 1", "info")] } }), links: linksDs(agents), flows: flowsLogs(agents).filter((f) => f.to !== "ag3") };
      })(),
    },
    // 9
    {
      kind: "conceito",
      nav: "Drain",
      title: "kubectl drain não apaga pods de DaemonSet",
      body: [
        "Ao esvaziar o `node-4` para manutenção, o `drain` esvazia o pod de aplicação, mas recusa o pod do agente com `cannot delete DaemonSet-managed Pods`. Com `--ignore-daemonsets`, ele segue e deixa o agente no lugar.",
        "É o comportamento certo: o controller recriaria o pod na hora. O agente só sai do node quando o node sai do cluster.",
      ],
      cmd: "kubectl drain node-4 --ignore-daemonsets",
      changes: ["node-4 isolado (cordon)", "api-4 expulso", "Agente do node-4 continua"],
      metrics: m17(4, 4, 4, "ok"),
      focus: ["n4", "ag4"],
      terminal: {
        suggest: ["kubectl drain node-4", "kubectl drain node-4 --ignore-daemonsets"],
        outputs: {
          "kubectl drain node-4": 'node/node-4 cordoned\nerror: unable to drain node "node-4" due to error: cannot delete DaemonSet-managed Pods (use --ignore-daemonsets to ignore): default/agente-logs-v68gx, kube-system/svclb-traefik-b54cb56f-rk9lm, continuing command...',
          "kubectl drain node-4 --ignore-daemonsets": "node/node-4 already cordoned\nWarning: ignoring DaemonSet-managed Pods: default/agente-logs-v68gx, kube-system/svclb-traefik-b54cb56f-rk9lm\nnode/node-4 drained",
        },
      },
      stage: (() => {
        const agents: Ag[] = [...AG([1, 2, 3]), { n: 4, status: "hi", badges: [badge("ignorado no drain", "info")] }];
        return { mode: "iso" as const, entities: entidades17({ agents, taint: true, node4: "warn", apps: { 4: "muted" }, ds: { badges: [badge("DESIRED 4", "ok")] } }), links: linksDs(agents), flows: flowsLogs(agents).filter((f) => f.to !== "ag4") };
      })(),
    },
    // 10
    {
      kind: "resumo",
      nav: "Resumo",
      title: "O que ficou",
      body: [
        "O **DaemonSet** mantém um pod por node elegível: taints, tolerations, `nodeSelector` e affinity decidem quem é elegível, e o node novo ganha o pod sozinho. O scheduler padrão confirma o node que o controller escolheu.",
        "A troca de versão usa `maxUnavailable` (ou `maxSurge` com `maxUnavailable: 0`), e o `drain` exige `--ignore-daemonsets`. Agentes pedem `requests` para não ser o primeiro a cair sob pressão de memória.",
      ],
      changes: ["Um agente em cada node", "Nada em destaque"],
      metrics: m17(4, 4, 4, "ok"),
      focus: ["ds", "n1", "n4"],
      terminal: { suggest: ["kubectl get ds agente-logs", "kubectl get pods -o wide"], outputs: { "kubectl get ds agente-logs": GET_DS(4, 4, "6m") } },
      stage: (() => {
        const agents = AG([1, 2, 3, 4], { ver: 2 });
        return { mode: "iso" as const, entities: entidades17({ agents, taint: true, ds: { badges: [badge("DESIRED 4", "ok")] } }), links: linksDs(agents), flows: flowsLogs(agents) };
      })(),
    },
  ],
};

// =====================================================================================
// Cena 18: StatefulSet e PodDisruptionBudget (isométrica)
// =====================================================================================

type Db = { i: 0 | 1 | 2; id?: string; name?: string; ver?: 1 | 2; status?: Status; badges?: Badge[]; ip?: string; ready?: string; podStatus?: string };
type Q18 = {
  dbs: Db[];
  pvcs?: { i: 0 | 1 | 2; status?: Status; label?: string; badges?: Badge[] }[];
  svc?: { status?: Status; badges?: Badge[] };
  pdb?: { status?: Status; badges?: Badge[] };
  sharedPvc?: boolean;
  nodeStatus?: Partial<Record<1 | 2 | 3, Status>>;
};

const NODE_ROW: [number, number][] = [0, 1, 2].map((i) => nodeRow(i));
const DB_IP = ["10.42.2.13", "10.42.3.12", "10.42.1.17"];
const SVC18_AT = at(10.4, -8);
const PDB18_AT = at(0, -8);

function entidades18(q: Q18): IsoEntity[] {
  const out: IsoEntity[] = [];
  for (let k = 0; k < 3; k++) out.push(node(`n${k + 1}`, `node-${k + 1}`, ...NODE_ROW[k], { status: q.nodeStatus?.[(k + 1) as 1 | 2 | 3] }));
  for (const d of q.dbs) {
    const name = d.name ?? `db-${d.i}`;
    out.push(
      pod(d.id ?? `db${d.i}`, `n${d.i + 1}`, "A", name, podRes(name, d.ip ?? DB_IP[d.i], `node-${d.i + 1}`, { ready: d.ready ?? "1/1", status: d.podStatus ?? "Running" }), {
        tone: d.ver === 2 ? "mana" : "rune",
        icon: "database",
        status: d.status,
        badges: d.badges,
      }),
    );
  }
  for (const p of q.pvcs ?? []) out.push(box(`pvc${p.i}`, ...SLOT.B, "hard-drive", p.label ?? `dados-db-${p.i}`, { parent: `n${p.i + 1}`, size: "sm", tone: "mana", status: p.status, badges: p.badges }));
  if (q.sharedPvc) out.push(box("pvc-shared", ...SLOT.B, "hard-drive", "dados (RWO)", { parent: "n1", size: "sm", tone: "mana", badges: [badge("1 node só", "warn")] }));
  if (q.svc) out.push(service18(q.svc));
  if (q.pdb) out.push(box("pdb", ...PDB18_AT, "shield", "PDB db", { size: "md", tone: "ember", status: q.pdb.status, badges: q.pdb.badges }));
  return out;
}

function service18(o: { status?: Status; badges?: Badge[] }): IsoEntity {
  return box("svc-db", ...SVC18_AT, "network", "Service db", { size: "md", tone: "violet", status: o.status, badges: o.badges ?? [badge("clusterIP: None", "info")] });
}

const m18 = (ready: string, pvcs: number | string, allowed: string, tone?: Metric["tone"]): Metric[] => [
  { id: "ready", label: "Pods prontos", value: ready, tone },
  { id: "pvc", label: "PVCs", value: pvcs },
  { id: "pdb", label: "Disrupções permitidas", value: allowed },
];

const linksPvc = (ids: number[]): IsoLink[] => ids.map((i) => link(`db${i}`, `pvc${i}`, { style: "dashed", tone: "mana" }));
const linksSvc = (ids: number[]): IsoLink[] => ids.map((i) => link("svc-db", `db${i}`, { style: "dashed", tone: "violet" }));
const THREE: Db[] = [{ i: 0 }, { i: 1 }, { i: 2 }];
const PVC3 = [{ i: 0 as const }, { i: 1 as const }, { i: 2 as const }];

const GET_PODS18 = [
  "NAME   READY   STATUS    RESTARTS   AGE    IP           NODE",
  "db-0   1/1     Running   0          41s    10.42.2.13   node-1",
  "db-1   1/1     Running   0          31s    10.42.3.12   node-2",
  "db-2   1/1     Running   0          19s    10.42.1.17   node-3",
].join("\n");
const GET_PVC = [
  "NAME         STATUS   VOLUME                                     CAPACITY   ACCESS MODES   STORAGECLASS",
  "dados-db-0   Bound    pvc-c504cfc2-5a86-4fe5-b689-72c3f2a2fd5f   1Gi        RWO            local-path",
  "dados-db-1   Bound    pvc-f4996939-e0d4-4c37-806f-70c4c3a3ddeb   1Gi        RWO            local-path",
  "dados-db-2   Bound    pvc-a3da3241-6aca-464a-b4a7-9befdb5ac9bf   1Gi        RWO            local-path",
].join("\n");
const PDB_OUT = (minAvailable: number, allowed: number): string =>
  ["NAME   MIN AVAILABLE   MAX UNAVAILABLE   ALLOWED DISRUPTIONS   AGE", `db     ${minAvailable}               N/A               ${allowed}                     23s`].join("\n");
const EVICT_ERR = 'error when evicting pods/"db-0" -n "default" (will retry after 5s): Cannot evict pod as it would violate the pod\'s disruption budget.';

export const statefulSetEPdb: SceneDef = {
  title: "StatefulSet e PodDisruptionBudget: identidade estável e drain seguro",
  summary: "Pods com nome ordinal, DNS próprio e volume por ordinal que sobrevive à recriação, atualização de trás para a frente com partition, e um PodDisruptionBudget que trava ou libera o drain de um node.",
  shell: "kubectl",
  goals: [
    { text: "Ver nome, DNS e volume estáveis por ordinal", step: 3 },
    { text: "Apagar um pod e ver o mesmo volume voltar", step: 6 },
    { text: "Usar partition para atualizar de trás para a frente", step: 7 },
    { text: "Ver o PDB travar e liberar o drain", step: 9 },
  ],
  steps: [
    // 1
    {
      kind: "problema",
      nav: "Gado, não bicho",
      title: "Um banco não cabe no molde do Deployment",
      body: [
        "Em um Deployment, os pods têm nomes aleatórios, IPs que mudam e nenhum volume que seja só deles. Um banco com réplica precisa saber **quem é o primário**, em qual endereço fixo cada membro responde e qual disco é de quem.",
        "Com um único volume `ReadWriteOnce` compartilhado, só um node o monta: as outras réplicas não sobem, ou brigam pelo mesmo dado.",
      ],
      metrics: m18("3/3", 1, "—"),
      focus: ["db0", "pvc-shared"],
      terminal: { suggest: ["kubectl get pods -o wide"] },
      stage: {
        mode: "iso",
        entities: entidades18({
          dbs: [
            { i: 0, name: "db-7d9f-x2k", id: "db0" },
            { i: 1, name: "db-7d9f-q8m", id: "db1" },
            { i: 2, name: "db-7d9f-t4p", id: "db2" },
          ],
          sharedPvc: true,
        }),
        links: [link("db0", "pvc-shared", { style: "dashed", tone: "mana" }), link("db1", "pvc-shared", { style: "dashed", tone: "rose" })],
        flows: [flow("db1", "pvc-shared", 1, { kind: "bad" })],
      },
    },
    // 2
    {
      kind: "solucao",
      nav: "Nasce em ordem",
      title: "StatefulSet: db-0 primeiro, depois db-1",
      body: [
        "O **StatefulSet** cria os pods `db-0`, `db-1`, `db-2` em ordem: com `OrderedReady`, o pod N só nasce depois que o pod N-1 está **Running e Ready**. No teste, o `db-0` tinha 41 s de vida quando o `db-2` tinha 19 s.",
        "Cada pod ganha o **seu** PVC, criado do `volumeClaimTemplates`. A ordem é a que um banco espera: o primário existe antes das réplicas.",
      ],
      callout: { kind: "atencao", text: "Se o `db-0` nunca fica pronto, nenhum outro pod é criado." },
      cmd: "kubectl apply -f db.yaml",
      changes: ["+ StatefulSet db", "db-0 pronto, db-1 subindo", "+ PVC por pod"],
      metrics: m18("1/3", 2, "—", "warn"),
      focus: ["db1", "pvc1", "n2"],
      terminal: { suggest: ["kubectl get pods -o wide", "kubectl get pvc"], outputs: { "kubectl get pvc": GET_PVC.split("\n").slice(0, 3).join("\n") } },
      stage: {
        mode: "iso",
        entities: entidades18({ dbs: [{ i: 0 }, { i: 1, status: "new", ready: "0/1", podStatus: "ContainerCreating", badges: [badge("subindo", "warn")] }], pvcs: [{ i: 0 }, { i: 1, status: "new" }] }),
        links: linksPvc([0, 1]),
      },
    },
    // 3
    {
      kind: "conceito",
      nav: "DNS por pod",
      title: "O Service headless dá um nome a cada pod",
      body: [
        "O `serviceName: db` aponta para um Service com `clusterIP: None`. Ele não tem IP virtual: o DNS de `db` devolve os IPs de **todos** os pods prontos, e cada pod ganha um nome próprio, `db-0.db.default.svc.cluster.local`.",
        "O IP do pod pode mudar, mas o nome continua o mesmo. É esse nome que vai na configuração das réplicas e dos clientes (\"replique de `db-0.db`\").",
      ],
      callout: { kind: "atencao", text: "O StatefulSet não cria o Service headless nem avisa se ele não existe: sem ele, os nomes `db-0.db` não resolvem." },
      changes: ["+ Service db (headless)", "db-2 pronto", "Nome DNS por pod"],
      metrics: m18("3/3", 3, "—", "ok"),
      focus: ["svc-db", "db0"],
      terminal: {
        suggest: ["kubectl exec cli -- nslookup db-0.db.default.svc.cluster.local", "kubectl get pods -o wide"],
        outputs: {
          "kubectl exec cli -- nslookup db-0.db.default.svc.cluster.local": "Name:\tdb-0.db.default.svc.cluster.local\nAddress: 10.42.2.13",
          "kubectl get pods -o wide": GET_PODS18,
        },
      },
      stage: { mode: "iso", entities: entidades18({ dbs: THREE, pvcs: PVC3, svc: { status: "new", badges: [badge("clusterIP: None", "info"), badge("db-N.db", "info")] } }), links: [...linksPvc([0, 1, 2]), ...linksSvc([0, 1, 2])] },
    },
    // 4
    {
      kind: "conceito",
      nav: "Um PVC por pod",
      title: "Cada ordinal monta o seu volume",
      body: [
        "O `volumeClaimTemplates` gera `dados-db-0`, `dados-db-1`, `dados-db-2`. O pod `db-1` sempre monta o `dados-db-1`, não importa em qual node nasça.",
        "Os PVCs **não** são apagados com o pod, nem ao escalar para baixo por padrão: é proteção de dados. O campo `persistentVolumeClaimRetentionPolicy` (estável desde a 1.32) muda isso com `whenScaled` e `whenDeleted`.",
      ],
      changes: ["Links pod → PVC por ordinal"],
      metrics: m18("3/3", 3, "—", "ok"),
      focus: ["pvc1", "db1"],
      terminal: { suggest: ["kubectl get pvc"], outputs: { "kubectl get pvc": GET_PVC } },
      stage: { mode: "iso", entities: entidades18({ dbs: THREE.map((d) => ({ ...d, status: undefined })), pvcs: PVC3.map((p) => ({ ...p, badges: [badge("RWO", "info")] })), svc: {} }), links: [...linksPvc([0, 1, 2]), ...linksSvc([0, 1, 2])] },
    },
    // 5
    {
      kind: "problema",
      nav: "Pod apagado",
      title: "O db-1 é apagado",
      body: [
        "`kubectl delete pod db-1` marca o pod como `Terminating`. Em um Deployment, o ReplicaSet criaria outro pod com nome novo. Aqui o StatefulSet vai repor **o mesmo ordinal**.",
        "O volume `dados-db-1` continua ali, intacto: o dado não estava no pod.",
      ],
      cmd: "kubectl delete pod db-1",
      changes: ["db-1: Terminating", "PVC dados-db-1 continua Bound"],
      metrics: m18("2/3", 3, "—", "warn"),
      focus: ["db1", "pvc1"],
      terminal: { suggest: ["kubectl delete pod db-1"], outputs: { "kubectl delete pod db-1": 'pod "db-1" deleted from default namespace' } },
      stage: { mode: "iso", entities: entidades18({ dbs: [{ i: 0 }, { i: 1, status: "dead", podStatus: "Terminating", ready: "1/1" }, { i: 2 }], pvcs: PVC3, svc: {} }), links: [...linksPvc([0, 1, 2]), ...linksSvc([0, 2])] },
    },
    // 6
    {
      kind: "solucao",
      nav: "Volta igual",
      title: "Mesmo nome, mesmo volume, IP novo",
      body: [
        "O `db-1` voltou com o **mesmo nome** e remontou o `dados-db-1`. O arquivo de histórico no volume tinha duas linhas, uma por vida do pod. O IP mudou (de `10.42.2.7` para `10.42.2.8`), e o nome DNS passou a apontar para o IP novo.",
        "Clientes que usam `db-1.db` continuam funcionando; clientes que guardaram o IP, não.",
      ],
      changes: ["db-1 de volta, mesmo nome", "Mesmo PVC remontado", "IP novo"],
      metrics: m18("3/3", 3, "—", "ok"),
      focus: ["db1", "pvc1"],
      terminal: {
        suggest: ["kubectl exec db-1 -- cat /dados/historico.txt", "kubectl get pods -o wide"],
        outputs: { "kubectl exec db-1 -- cat /dados/historico.txt": "db-1 iniciou em 20:18:07\ndb-1 iniciou em 20:19:17" },
      },
      stage: { mode: "iso", entities: entidades18({ dbs: [{ i: 0 }, { i: 1, status: "new", ip: "10.42.3.31", badges: [badge("mesmo volume", "ok")] }, { i: 2 }], pvcs: PVC3, svc: {} }), links: [...linksPvc([0, 1, 2]), ...linksSvc([0, 1, 2])] },
    },
    // 7
    {
      kind: "conceito",
      nav: "Atualização",
      title: "Atualiza de trás para a frente, e partition faz canário",
      body: [
        "Na atualização, o StatefulSet vai do **maior ordinal ao menor**, um pod de cada vez. Com `partition: 2`, só os pods de ordinal **maior ou igual a 2** são trocados: aqui, apenas o `db-2` passou à versão nova.",
        "Para um banco, é útil: as réplicas (ordinais altos) vão primeiro e o primário, o `db-0`, por último. Baixar a partition para 0 libera o resto.",
      ],
      cmd: "kubectl patch sts db --type=merge -p '{\"spec\":{\"updateStrategy\":{\"rollingUpdate\":{\"partition\":2}}}}'",
      changes: ["db-2 na versão nova", "db-0 e db-1 retidos pela partition"],
      metrics: m18("3/3", 3, "—", "ok"),
      focus: ["db2", "db0"],
      terminal: {
        suggest: ["kubectl get pods -o custom-columns=NAME:.metadata.name,IMAGE:.spec.containers[0].image"],
        outputs: { "kubectl get pods -o custom-columns=NAME:.metadata.name,IMAGE:.spec.containers[0].image": "NAME   IMAGE\ndb-0   busybox:1.37\ndb-1   busybox:1.37\ndb-2   busybox:1.36" },
      },
      stage: { mode: "iso", entities: entidades18({ dbs: [{ i: 0, badges: [badge("v1 · partition", "info")] }, { i: 1 }, { i: 2, ver: 2, status: "new", badges: [badge("v2", "ok")] }], pvcs: PVC3, svc: {} }), links: [...linksPvc([0, 1, 2]), ...linksSvc([0, 1, 2])] },
    },
    // 8
    {
      kind: "problema",
      nav: "Drain trava",
      title: "O PDB com minAvailable 3 trava o drain",
      body: [
        "Um **PodDisruptionBudget** limita as disrupções **voluntárias**, as que passam pela Eviction API (`kubectl drain`, autoscaler, upgrades). Com `minAvailable: 3` e três pods, nenhum pode sair: `ALLOWED DISRUPTIONS` é 0.",
        "O `drain` do node-3 repete `Cannot evict pod as it would violate the pod's disruption budget` a cada 5 segundos, e o upgrade do cluster fica parado.",
      ],
      cmd: "kubectl drain node-3 --ignore-daemonsets",
      changes: ["+ PDB db (minAvailable 3)", "node-3 isolado (cordon)", "Eviction recusada"],
      metrics: m18("3/3", 3, "0", "bad"),
      focus: ["pdb", "db2", "n3"],
      terminal: {
        suggest: ["kubectl get pdb db", "kubectl drain node-3 --ignore-daemonsets --timeout=20s"],
        outputs: { "kubectl get pdb db": PDB_OUT(3, 0), "kubectl drain node-3 --ignore-daemonsets --timeout=20s": `${EVICT_ERR}\nevicting pod default/db-2\n${EVICT_ERR}` },
      },
      stage: {
        mode: "iso",
        entities: entidades18({ dbs: [{ i: 0 }, { i: 1 }, { i: 2, status: "warn", badges: [badge("não pode sair", "bad")] }], pvcs: PVC3, svc: {}, pdb: { status: "bad", badges: [badge("minAvailable 3", "bad")] }, nodeStatus: { 3: "warn" } }),
        links: [...linksPvc([0, 1, 2]), ...linksSvc([0, 1, 2]), link("pdb", "db2", { style: "dashed", tone: "rose" })],
        flows: [flow("n3", "db2", 1, { kind: "bad" })],
      },
    },
    // 9
    {
      kind: "solucao",
      nav: "PDB 2 de 3",
      title: "Com minAvailable 2, um pod pode sair",
      body: [
        "Com `minAvailable: 2`, `ALLOWED DISRUPTIONS` passa a 1 e o `drain` retira o pod do node-3 (`pod/db-2 evicted`). O PDB garante que, durante a manutenção, dois membros continuam de pé.",
        "Dois limites: o PDB não vale contra **falha de node**, que não passa pela Eviction API; e, com volume local, o pod fica `Pending` (`didn't match PersistentVolume's node affinity`) até o node voltar.",
      ],
      callout: { kind: "atencao", text: "PDB protege contra drain, não contra hardware. `maxUnavailable: 0` ou `minAvailable: 100%` travam todo upgrade." },
      changes: ["PDB: minAvailable 2", "db-2 expulso do node-3", "db-2 Pending (PV local)"],
      metrics: m18("2/3", 3, "1", "warn"),
      focus: ["pdb", "db2"],
      terminal: {
        suggest: ["kubectl get pdb db", "kubectl drain node-3 --ignore-daemonsets"],
        outputs: {
          "kubectl get pdb db": PDB_OUT(2, 1),
          "kubectl drain node-3 --ignore-daemonsets": "node/node-3 already cordoned\nevicting pod default/db-2\npod/db-2 evicted\nnode/node-3 drained",
        },
      },
      stage: {
        mode: "iso",
        entities: entidades18({ dbs: [{ i: 0 }, { i: 1 }, { i: 2, status: "muted", ready: "0/1", podStatus: "Pending", badges: [badge("Pending: PV local", "warn")] }], pvcs: PVC3, svc: {}, pdb: { status: "ok", badges: [badge("minAvailable 2", "ok")] }, nodeStatus: { 3: "warn" } }),
        links: [...linksPvc([0, 1, 2]), ...linksSvc([0, 1]), link("pdb", "db2", { style: "dashed", tone: "mana" })],
      },
    },
    // 10
    {
      kind: "resumo",
      nav: "Resumo",
      title: "O que ficou",
      body: [
        "O **StatefulSet** dá nome ordinal, DNS próprio (via Service headless) e um PVC por pod, que sobrevive à recriação. Sobe em ordem, atualiza de trás para a frente e usa `partition` para canário.",
        "O **PDB** limita o drain e os upgrades, mas não protege contra falha de node. Volume local prende o pod ao node, e replicação e backup continuam sendo trabalho do banco.",
      ],
      changes: ["Tudo saudável", "Nada em destaque"],
      metrics: m18("3/3", 3, "1", "ok"),
      focus: ["n1", "n2", "n3"],
      terminal: { suggest: ["kubectl get pods -o wide", "kubectl get pdb db"], outputs: { "kubectl get pdb db": PDB_OUT(2, 1) } },
      stage: { mode: "iso", entities: entidades18({ dbs: THREE.map((d) => ({ ...d, ver: 2 as const })), pvcs: PVC3, svc: {}, pdb: { badges: [badge("minAvailable 2", "ok")] } }), links: [...linksPvc([0, 1, 2]), ...linksSvc([0, 1, 2])] },
    },
  ],
};

// =====================================================================================
// Cena 19: Jobs e CronJobs (sequência)
// =====================================================================================

const msg = (id: string, from: string, to: string, atRow: number, label: string, o: Partial<SeqMessage> = {}): SeqMessage => ({ id, from, to, at: atRow, label, ...o });
const nota = (lane: string, atRow: number, text: string, tone: Tone4 = "info"): SeqNote => ({ lane, at: atRow, text, tone });
const st = (text: string, tone?: Tone4) => ({ text, tone });
type SeqStage = Extract<SceneStep["stage"], { mode: "sequence" }>;

const LANES19: SeqLane[] = [
  { id: "cron", label: "CronJob", icon: "clock", tone: "violet" },
  { id: "job", label: "Job controller", icon: "refresh", tone: "arcane" },
  { id: "w1", label: "pod 1", icon: "box", tone: "mana" },
  { id: "w2", label: "pod 2", icon: "box", tone: "mana" },
  { id: "w3", label: "pod 3", icon: "box", tone: "mana" },
];
const s19 = (messages: SeqMessage[], o: Partial<SeqStage> = {}): SceneStep["stage"] => ({ mode: "sequence", lanes: LANES19, messages, ...o });
const m19 = (done: string, active: number | string, failed: number | string, tone?: Metric["tone"]): Metric[] => [
  { id: "done", label: "Completions", value: done },
  { id: "active", label: "Pods ativos", value: active },
  { id: "failed", label: "Pods com falha", value: failed, tone },
];

const GET_JOB = (completions: string, status = "Running", duration = "12s", age = "12s"): string =>
  ["NAME   STATUS    COMPLETIONS   DURATION   AGE", `lote   ${status.padEnd(9)} ${completions.padEnd(13)} ${duration.padEnd(10)} ${age}`].join("\n");
const FALHA_PODS = [
  "NAME          READY   STATUS   RESTARTS   AGE",
  "falha-2l7qn   0/1     Error    0          100s",
  "falha-4v5kq   0/1     Error    0          130s",
  "falha-5dgkh   0/1     Error    0          140s",
  "falha-x85cg   0/1     Error    0          60s",
].join("\n");

export const jobsECronjobs: SceneDef = {
  title: "Jobs e CronJobs: tarefas com começo, meio e fim",
  summary: "Um Job de 6 conclusões e paralelismo 3, o backoffLimit com atraso de 10 s dobrando, o podFailurePolicy que falha na hora, o CronJob com concurrencyPolicy Forbid e a idempotência que protege contra a execução repetida.",
  shell: "kubectl",
  goals: [
    { text: "Acompanhar completions e parallelism de um Indexed Job", step: 2 },
    { text: "Ver o backoffLimit com atraso de 10, 20 e 40 s", step: 4 },
    { text: "Falhar na hora com podFailurePolicy", step: 5 },
    { text: "Entender Forbid, horários perdidos e idempotência", step: 8 },
  ],
  steps: [
    // 1
    {
      kind: "contexto",
      nav: "Um Job",
      title: "Seis tarefas, três de cada vez",
      body: [
        "Um **Job** roda pods até que `completions` deles terminem com sucesso. Com `completions: 6` e `parallelism: 3`, o controller cria três pods ao mesmo tempo, no modo `Indexed`: cada um recebe o seu índice em `JOB_COMPLETION_INDEX`.",
        "Diferente de um Deployment, terminar com sucesso é o objetivo: o pod que sai com código 0 não é reiniciado.",
      ],
      cmd: "kubectl apply -f lote.yaml",
      changes: ["+ Job lote (6 conclusões, paralelismo 3)", "3 pods criados, índices 0 a 2"],
      metrics: m19("0/6", 3, 0, "ok"),
      terminal: { suggest: ["kubectl get job lote", "kubectl get pods -l job-name=lote"], outputs: { "kubectl get job lote": GET_JOB("0/6", "Running", "6s", "6s"), "kubectl get pods -l job-name=lote": "NAME           READY   STATUS    RESTARTS   AGE\nlote-0-txd8v   1/1     Running   0          6s\nlote-1-mkfvq   1/1     Running   0          6s\nlote-2-wvbzh   1/1     Running   0          6s" } },
      stage: s19(
        [msg("a1", "job", "w1", 0, "cria lote-0", { tone: "data" }), msg("a2", "job", "w2", 1, "cria lote-1", { tone: "data" }), msg("a3", "job", "w3", 2, "cria lote-2", { tone: "data" })],
        { notes: [nota("w1", 0, "índice 0"), nota("w2", 1, "índice 1"), nota("w3", 2, "índice 2")], laneState: { job: st("0/6", "info") } },
      ),
    },
    // 2
    {
      kind: "conceito",
      nav: "Em levas",
      title: "Cada leva termina e abre espaço para a seguinte",
      body: [
        "Os três primeiros pods terminam com sucesso (6 s de trabalho) e o controller abre a segunda leva, os índices 3 a 5. O Job só termina quando **todos os índices** têm um sucesso: no teste, `completedIndexes: 0-5` em 19 segundos.",
        "No modo padrão (`NonIndexed`), os pods são intercambiáveis e só se conta quantos acabaram: serve para consumir uma fila externa.",
      ],
      changes: ["Primeira leva concluída (3/6)", "+ segunda leva, índices 3 a 5", "Job Complete 6/6"],
      metrics: m19("6/6", 0, 0, "ok"),
      terminal: { suggest: ["kubectl get job lote", "kubectl logs -l job-name=lote --prefix"], outputs: { "kubectl get job lote": GET_JOB("6/6", "Complete", "19s", "24s"), "kubectl logs -l job-name=lote --prefix": ["[pod/lote-0-txd8v/w] indice=0", "[pod/lote-1-mkfvq/w] indice=1", "[pod/lote-2-wvbzh/w] indice=2", "[pod/lote-3-jfh7d/w] indice=3", "[pod/lote-4-4qhbr/w] indice=4", "[pod/lote-5-nz2jj/w] indice=5"].join("\n") } },
      stage: s19(
        [
          msg("a1", "job", "w1", 0, "cria lote-0", { tone: "data" }),
          msg("a2", "job", "w2", 1, "cria lote-1", { tone: "data" }),
          msg("a3", "job", "w3", 2, "cria lote-2", { tone: "data" }),
          msg("b1", "w1", "job", 4, "lote-0: sucesso", { tone: "ok" }),
          msg("b2", "w2", "job", 5, "lote-1: sucesso", { tone: "ok" }),
          msg("b3", "w3", "job", 6, "lote-2: sucesso", { tone: "ok" }),
          msg("c1", "job", "w1", 8, "cria lote-3", { tone: "data" }),
          msg("c2", "job", "w2", 9, "cria lote-4", { tone: "data" }),
          msg("c3", "job", "w3", 10, "cria lote-5", { tone: "data" }),
        ],
        { notes: [nota("job", 7, "3/6", "info"), nota("job", 11, "6/6 Complete", "ok")], laneState: { job: st("Complete 6/6", "ok") } },
      ),
    },
    // 3
    {
      kind: "problema",
      nav: "Falha e espera",
      title: "Um pod falha: o controller espera e tenta de novo",
      body: [
        "Com `restartPolicy: Never`, um pod que falha é **substituído** por outro, depois de um atraso que dobra: **10 s**, **20 s**, **40 s**, com teto de 6 minutos. No teste, os pods nasceram com cerca de 11, 20 e 40 segundos de diferença.",
        "O atraso evita martelar um banco que já está de joelhos. O limite de tentativas é o `backoffLimit`.",
      ],
      callout: { kind: "bom-saber", text: "`restartPolicy` de um Job só aceita `Never` ou `OnFailure`: o `Always` é recusado." },
      changes: ["pod 1 falha (exit 1)", "Espera de 10 s, depois 20 s", "Pods 2 e 3 criados"],
      metrics: m19("0/1", 1, 2, "warn"),
      terminal: { suggest: ["kubectl get pods -l job-name=falha"], outputs: { "kubectl get pods -l job-name=falha": FALHA_PODS.split("\n").slice(0, 3).join("\n") } },
      stage: s19(
        [
          msg("f1", "job", "w1", 0, "cria pod (1ª vez)", { tone: "data" }),
          msg("f2", "w1", "job", 1, "exit 1", { tone: "bad" }),
          msg("f3", "job", "w2", 3, "cria pod (retry 1)", { tone: "data" }),
          msg("f4", "w2", "job", 4, "exit 1", { tone: "bad" }),
          msg("f5", "job", "w3", 7, "cria pod (retry 2)", { tone: "data" }),
          msg("f6", "w3", "job", 8, "exit 1", { tone: "bad" }),
        ],
        { brackets: [{ fromAt: 1, toAt: 3, label: "10 s" }, { fromAt: 4, toAt: 7, label: "20 s" }], laneState: { job: st("falhas 3 de 3", "warn") } },
      ),
    },
    // 4
    {
      kind: "problema",
      nav: "backoffLimit",
      title: "O backoffLimit acaba e o Job falha",
      body: [
        "Com `backoffLimit: 3`, a quarta falha encerra o Job: foram **4 pods** (a execução inicial mais 3 tentativas) e o evento `BackoffLimitExceeded`. O padrão do campo é **6**, o que soma mais de 10 minutos de espera.",
        "Dois limites completam a rede: `activeDeadlineSeconds` (tempo total do Job, que vence o `backoffLimit`) e `ttlSecondsAfterFinished` (apaga o Job depois de terminar).",
      ],
      callout: { kind: "atencao", text: "Sem `ttlSecondsAfterFinished`, Jobs e pods terminados se acumulam para sempre no cluster." },
      changes: ["4º pod falha", "BackoffLimitExceeded", "Job: Failed"],
      metrics: m19("0/1", 0, 4, "bad"),
      terminal: {
        suggest: ["kubectl get job falha", "kubectl get pods -l job-name=falha"],
        outputs: { "kubectl get job falha": "NAME    STATUS   COMPLETIONS   DURATION   AGE\nfalha   Failed   0/1           107s       107s", "kubectl get pods -l job-name=falha": FALHA_PODS },
      },
      stage: s19(
        [
          msg("f1", "job", "w1", 0, "cria pod (1ª vez)", { tone: "data" }),
          msg("f2", "w1", "job", 1, "exit 1", { tone: "bad" }),
          msg("f3", "job", "w2", 3, "cria pod (retry 1)", { tone: "data" }),
          msg("f4", "w2", "job", 4, "exit 1", { tone: "bad" }),
          msg("f5", "job", "w3", 7, "cria pod (retry 2)", { tone: "data" }),
          msg("f6", "w3", "job", 8, "exit 1", { tone: "bad" }),
          msg("f7", "job", "w1", 13, "cria pod (retry 3)", { tone: "data" }),
          msg("f8", "w1", "job", 14, "exit 1", { tone: "bad" }),
          msg("f9", "job", "job", 16, "BackoffLimitExceeded", { tone: "bad" }),
        ],
        { brackets: [{ fromAt: 1, toAt: 3, label: "10 s" }, { fromAt: 4, toAt: 7, label: "20 s" }, { fromAt: 8, toAt: 13, label: "40 s" }], laneState: { job: st("Failed", "bad") } },
      ),
    },
    // 5
    {
      kind: "solucao",
      nav: "podFailurePolicy",
      title: "Falhar na hora quando repetir não adianta",
      body: [
        "Um erro de configuração falha de novo e de novo. Com `podFailurePolicy`, uma regra `FailJob` para `onExitCodes: [42]` derruba o Job **imediatamente**, sem passar pelo atraso: `Container w ... failed with exit code 42 matching FailJob rule at index 0`.",
        "A ação `Ignore` com `DisruptionTarget` evita que um drain ou uma preempção gaste as tentativas. `backoffLimitPerIndex` (estável na 1.33) isola o índice que falha, sem repetir o Job inteiro.",
      ],
      cmd: "kubectl get job politica -o jsonpath='{.status.conditions[*].reason}'",
      changes: ["exit 42 casa com FailJob", "Job falha sem retry e sem espera"],
      metrics: m19("0/1", 0, 1, "warn"),
      terminal: {
        suggest: ["kubectl get job politica -o jsonpath='{.status.conditions[*].reason}'"],
        outputs: { "kubectl get job politica -o jsonpath='{.status.conditions[*].reason}'": "PodFailurePolicy PodFailurePolicy" },
      },
      stage: s19(
        [
          msg("p1", "job", "w1", 0, "cria pod", { tone: "data" }),
          msg("p2", "w1", "job", 1, "exit 42", { tone: "bad" }),
          msg("p3", "job", "job", 3, "FailJob: não repete", { tone: "ok" }),
        ],
        { notes: [nota("w1", 2, "configuração inválida", "warn"), nota("job", 5, "5 s, não 10 min", "ok")], laneState: { job: st("Failed", "bad") } },
      ),
    },
    // 6
    {
      kind: "conceito",
      nav: "CronJob",
      title: "O CronJob cria um Job por horário",
      body: [
        "O **CronJob** guarda um `schedule` e um modelo de Job, e cria um Job por horário (`relatorio-29934510`, em que o número é o minuto desde 1970). Com `timeZone: America/Sao_Paulo` (estável desde a 1.27), o horário não depende do UTC do controller.",
        "Com `concurrencyPolicy: Forbid`, se a execução anterior ainda roda, o horário seguinte é **pulado** (evento `JobAlreadyActive`). Aqui, o job atrasado começou assim que o anterior terminou, dentro do `startingDeadlineSeconds` de 30 s.",
      ],
      changes: ["+ Job relatorio-29934510", "Horário seguinte pulado (Forbid)", "Atrasado iniciado dentro do prazo"],
      metrics: m19("1/1", 1, 0, "ok"),
      terminal: {
        suggest: ["kubectl get cronjob relatorio", "kubectl get events --field-selector involvedObject.name=relatorio"],
        outputs: {
          "kubectl get cronjob relatorio": "NAME        SCHEDULE    TIMEZONE            SUSPEND   ACTIVE   LAST SCHEDULE   AGE\nrelatorio   * * * * *   America/Sao_Paulo   False     1        41s             89s",
          "kubectl get events --field-selector involvedObject.name=relatorio": "LAST SEEN   TYPE     REASON             OBJECT              MESSAGE\n113s        Normal   SuccessfulCreate   cronjob/relatorio   Created job relatorio-29934510\n35s         Normal   JobAlreadyActive   cronjob/relatorio   Not starting job because prior execution is running and concurrency policy is Forbid\n35s         Normal   SawCompletedJob    cronjob/relatorio   Saw completed job: relatorio-29934510, condition: Complete\n35s         Normal   SuccessfulCreate   cronjob/relatorio   Created job relatorio-29934511",
        },
      },
      stage: s19(
        [
          msg("k1", "cron", "job", 0, "13:00 cria Job", { tone: "data" }),
          msg("k2", "job", "w1", 1, "cria pod (78 s)", { tone: "data" }),
          msg("k3", "cron", "cron", 3, "13:01: já roda, pula", { tone: "bad" }),
          msg("k4", "w1", "job", 6, "sucesso", { tone: "ok" }),
          msg("k5", "job", "cron", 7, "Complete", { tone: "ok" }),
          msg("k6", "cron", "job", 8, "cria o de 13:01 (atrasado)", { tone: "data" }),
        ],
        { notes: [nota("cron", 4, "JobAlreadyActive", "warn"), nota("cron", 9, "dentro de 30 s", "ok")], laneState: { cron: st("Forbid", "info") } },
      ),
    },
    // 7
    {
      kind: "tradeoff",
      nav: "concurrencyPolicy",
      title: "Allow, Forbid ou Replace",
      body: [
        "O que fazer quando um horário chega com a execução anterior ainda rodando? `Allow` (padrão) deixa as duas correrem juntas; `Forbid` pula o horário novo; `Replace` apaga a execução antiga e começa a nova.",
        "A escolha depende da tarefa: `Forbid` para quem não tolera sobreposição, como um fechamento; `Replace` quando a execução nova torna a antiga inútil, como recarregar um cache.",
      ],
      callout: { kind: "atencao", text: "Fuso implícito é UTC no controller: um `0 2 * * *` sem `timeZone` pode rodar às 23h de Brasília." },
      changes: ["Allow: dois Jobs juntos", "Forbid: pula", "Replace: apaga o antigo"],
      metrics: m19("—", 2, 0, "warn"),
      terminal: { suggest: ["kubectl get cronjob relatorio -o jsonpath='{.spec.concurrencyPolicy}'"], outputs: { "kubectl get cronjob relatorio -o jsonpath='{.spec.concurrencyPolicy}'": "Forbid" } },
      stage: s19(
        [
          msg("t1", "cron", "job", 0, "tick 1: cria Job A", { tone: "data" }),
          msg("t2", "job", "w1", 1, "Job A roda", { tone: "data" }),
          msg("t3", "cron", "job", 3, "tick 2 chega", { tone: "ctrl" }),
        ],
        { notes: [nota("w2", 3, "Allow: Job B junto", "warn"), nota("w3", 4, "Replace: apaga A", "info"), nota("cron", 5, "Forbid: pula o tick", "ok")], laneState: { cron: st("tick 2", "info") } },
      ),
    },
    // 8
    {
      kind: "problema",
      nav: "Duas vezes",
      title: "Horário perdido, execução repetida: idempotência",
      body: [
        "Se o controller fica fora e perde **mais de 100 horários**, ele registra `TooManyMissedTimes` e inicia **só o mais recente**. O inverso também ocorre: um node que perde contato faz o Job criar o substituto, e o mesmo trabalho roda **duas vezes**.",
        "O worker idempotente resolve: grava em arquivo temporário e renomeia. Na repetição, `parte 1 já existe, nada a fazer`. Erro de configuração sai com o código 42.",
      ],
      callout: { kind: "chave", text: "Job e CronJob dão pelo menos uma execução, não exatamente uma. A idempotência é parte do código." },
      changes: ["Dois pods para o mesmo índice", "Segundo detecta a parte pronta e sai"],
      metrics: m19("1/1", 0, 0, "ok"),
      terminal: {
        suggest: ["kubectl logs lote-1-mkfvq", "kubectl logs lote-1-9k2pz"],
        outputs: { "kubectl logs lote-1-mkfvq": "parte 1 gravada: itens=[333334,666667) soma=999999", "kubectl logs lote-1-9k2pz": "parte 1 já existe, nada a fazer" },
      },
      stage: s19(
        [
          msg("d1", "job", "w1", 0, "cria pod (índice 1)", { tone: "data" }),
          msg("d2", "job", "w2", 1, "node isolado: cria outro", { tone: "bad" }),
          msg("d3", "w1", "w1", 3, "grava parte-1.txt", { tone: "ok" }),
          msg("d4", "w2", "w2", 5, "parte-1 existe: sai", { tone: "ok" }),
          msg("d5", "w2", "job", 7, "exit 0", { tone: "ok" }),
        ],
        { notes: [nota("job", 8, "índice 1 concluído", "ok")], laneState: { w1: st("grava", "info"), w2: st("repetido", "warn") } },
      ),
    },
    // 9
    {
      kind: "resumo",
      nav: "Resumo",
      title: "O que ficou",
      body: [
        "O **Job** roda até `completions` sucessos, com `parallelism` ao mesmo tempo e, no modo `Indexed`, um índice por pod. As falhas são repetidas com atraso crescente até o `backoffLimit`; `activeDeadlineSeconds` e `ttlSecondsAfterFinished` põem prazo e limpeza.",
        "O `podFailurePolicy` falha rápido. O **CronJob** cria um Job por horário (`timeZone`, `concurrencyPolicy`, `startingDeadlineSeconds`). Como a execução pode se repetir, o trabalho precisa ser idempotente.",
      ],
      changes: ["Tudo concluído", "Nada em destaque"],
      metrics: m19("6/6", 0, 0, "ok"),
      terminal: { suggest: ["kubectl get job lote", "kubectl get cronjob relatorio"], outputs: { "kubectl get job lote": GET_JOB("6/6", "Complete", "19s", "24s"), "kubectl get cronjob relatorio": "NAME        SCHEDULE    TIMEZONE            SUSPEND   ACTIVE   LAST SCHEDULE   AGE\nrelatorio   * * * * *   America/Sao_Paulo   False     0        2m              5m" } },
      stage: s19(
        [
          msg("r1", "cron", "job", 0, "um Job por horário", { tone: "data" }),
          msg("r2", "job", "w1", 1, "pods até completions", { tone: "data" }),
          msg("r3", "w1", "job", 2, "sucesso (idempotente)", { tone: "ok" }),
        ],
        { laneState: { cron: st("agenda", "info"), job: st("conta sucessos", "ok") } },
      ),
    },
  ],
};
