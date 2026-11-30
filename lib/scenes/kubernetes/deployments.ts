/**
 * Cenas do módulo "Deployments" da trilha Kubernetes, aulas 13 a 16 (isométricas, shell kubectl).
 * deploymentReplicasetPod: três níveis de controller (deployment-replicaset-pod).
 * rollingUpdate: ondas de maxSurge e maxUnavailable, com barras e rollback (rolling-update-surge-unavailable).
 * requestsLimitsEOom: requests, limits, OOMKilled e throttling (requests-limits-e-oom).
 * probesDeSaude: startup, readiness e liveness (probes-readiness-liveness-startup).
 * As saídas dos terminais vêm de um k3s 1.34 de teste (aulas 13 a 16); onde há valores ilustrativos, são do mesmo formato.
 */
import type { Badge, IsoEntity, Metric, SceneDef, Status } from "../types";
import { box, flow, link, users, zone } from "../kit/common";
import { at, node, pod, podRes } from "../kit/k8s";

type Tone4 = "ok" | "warn" | "bad" | "info";
const badge = (text: string, tone: Tone4): Badge => ({ text, tone });

// =====================================================================================
// Cena 13: Deployment, ReplicaSet e Pod
// =====================================================================================

type P13 = { id: string; n: 1 | 2; slot: "A" | "B" | "C" | "D"; ver: 1 | 2; status?: Status; podStatus?: string; age?: string };
type Q13 = {
  dep?: { status?: Status; badge?: Badge };
  rs1?: { status?: Status; badges?: Badge[]; meter?: number; label?: string };
  rs2?: { status?: Status; badges?: Badge[]; meter?: number };
  pods: P13[];
};

const H1 = "79ffc79c64";
const H2 = "755db55b9";

function entidades13(q: Q13): IsoEntity[] {
  const out: IsoEntity[] = [];
  out.push(box("dep", ...at(0, 0), "layers", "Deployment web", { size: "md", tone: "violet", status: q.dep?.status, badges: q.dep?.badge ? [q.dep.badge] : undefined }));
  if (q.rs1) out.push(box("rs1", ...at(-6, 5), "layers", q.rs1.label ?? `RS ${H1.slice(0, 5)}`, { size: "md", tone: "arcane", status: q.rs1.status, badges: q.rs1.badges, meter: q.rs1.meter }));
  if (q.rs2) out.push(box("rs2", ...at(6, 5), "layers", `RS ${H2.slice(0, 5)}`, { size: "md", tone: "mana", status: q.rs2.status, badges: q.rs2.badges, meter: q.rs2.meter }));
  out.push(node("n1", "node-1", ...at(-6, 10)));
  out.push(node("n2", "node-2", ...at(6, 10)));
  q.pods.forEach((p, i) =>
    out.push(
      pod(p.id, p.n === 1 ? "n1" : "n2", p.slot, p.id, podRes(`web-${p.ver === 1 ? H1 : H2}-${p.id}`, `10.42.${p.n}.${10 + i}`, `node-${p.n}`, { age: p.age ?? "5m", status: p.podStatus ?? "Running" }), {
        tone: p.ver === 1 ? "arcane" : "mana",
        status: p.status,
      }),
    ),
  );
  return out;
}

const m13 = (a: string, b: string, tone?: Metric["tone"]): Metric[] => [
  { id: "a", label: "Em foco", value: a },
  { id: "b", label: "Pods", value: b, tone },
];

const GET3 = [
  "NAME                  READY   UP-TO-DATE   AVAILABLE   AGE",
  "deployment.apps/web   3/3     3            3           3s",
  "",
  "NAME                             DESIRED   CURRENT   READY   AGE",
  "replicaset.apps/web-79ffc79c64   3         3         3       3s",
  "",
  "NAME                       READY   STATUS    RESTARTS   AGE",
  "pod/web-79ffc79c64-6fq9b   1/1     Running   0          3s",
  "pod/web-79ffc79c64-7l5c8   1/1     Running   0          3s",
  "pod/web-79ffc79c64-ks86c   1/1     Running   0          3s",
].join("\n");
const GET_RS_TWO = ["NAME             DESIRED   CURRENT   READY   AGE", "web-755db55b9    3         3         3       11s", "web-79ffc79c64   0         0         0       79s"].join("\n");
const HISTORY = ["deployment.apps/web ", "REVISION  CHANGE-CAUSE", "1         <none>", "3         atualiza nginx para 1.28", "4         atualiza nginx para 1.28"].join("\n");

const V1 = (extra: Partial<P13>[] = []): P13[] => [
  { id: "p-6fq9b", n: 1, slot: "A", ver: 1, ...extra[0] },
  { id: "p-7l5c8", n: 1, slot: "B", ver: 1, ...extra[1] },
  { id: "p-ks86c", n: 2, slot: "A", ver: 1, ...extra[2] },
];

export const deploymentReplicasetPod: SceneDef = {
  title: "Deployment, ReplicaSet e Pod: três níveis de controller",
  summary: "O Deployment cria um ReplicaSet por versão do template e o ReplicaSet mantém os pods: apagar um pod o recria, editar o ReplicaSet é revertido, mudar o template cria outro ReplicaSet e o antigo fica guardado para o rollback.",
  shell: "kubectl",
  goals: [
    { text: "Ver os três níveis e quem é dono de quem", step: 2 },
    { text: "Apagar um pod e ver o ReplicaSet recriá-lo", step: 5 },
    { text: "Entender que só o template cria um ReplicaSet novo", step: 7 },
    { text: "Usar o ReplicaSet antigo para o rollback", step: 8 },
  ],
  steps: [
    // 1
    {
      kind: "contexto",
      nav: "Deployment web",
      title: "Um Deployment de 3 réplicas, e o que ele criou",
      body: [
        "`kubectl create deployment web --image=nginx:1.27-alpine --replicas=3` parece criar 3 pods. Na verdade, criou **três níveis**: o Deployment, um ReplicaSet e, por último, os pods.",
        "O `kubectl get deploy,rs,pods` mostra os três de uma vez, e os nomes já contam a hierarquia.",
      ],
      changes: ["Deployment web", "ReplicaSet e 3 pods"],
      metrics: m13("3 níveis", "3/3", "ok"),
      focus: ["dep", "rs1", "n1", "n2"],
      terminal: { suggest: ["kubectl get deploy,rs,pods -l app=web"], outputs: { "kubectl get deploy,rs,pods -l app=web": GET3 } },
      stage: { mode: "iso", entities: entidades13({ dep: {}, rs1: { badges: [badge("3/3", "ok")] }, pods: V1() }), links: [link("dep", "rs1", { tone: "violet" })] },
    },
    // 2
    {
      kind: "conceito",
      nav: "Quem é o dono",
      title: "Cada nível aponta para o seu dono",
      body: [
        "O pod tem em `ownerReferences` o `ReplicaSet/web-79ffc79c64`, e o ReplicaSet aponta para o `Deployment/web`. Essa cadeia faz o coletor de lixo apagar os filhos quando o pai some, e cada controller só mexer no que é seu.",
        "O Deployment decide **qual versão** deve existir; o ReplicaSet garante **quantos pods** dela; o pod é o trabalho em si.",
      ],
      changes: ["pod -> ReplicaSet -> Deployment", "Cada controller mexe só no seu nível"],
      metrics: m13("ownerReferences", "3/3", "ok"),
      focus: ["dep", "rs1", "n1"],
      terminal: {
        suggest: ["kubectl get pod -l app=web -o jsonpath='{.items[0].metadata.ownerReferences[0].kind}/{.items[0].metadata.ownerReferences[0].name}'"],
        outputs: { "kubectl get pod -l app=web -o jsonpath='{.items[0].metadata.ownerReferences[0].kind}/{.items[0].metadata.ownerReferences[0].name}'": "ReplicaSet/web-79ffc79c64" },
      },
      stage: {
        mode: "iso",
        entities: entidades13({ dep: { status: "hi", badge: badge("qual versão", "info") }, rs1: { badges: [badge("quantos pods", "info")] }, pods: V1() }),
        links: [link("dep", "rs1", { tone: "violet" }), link("rs1", "p-6fq9b", { style: "dashed" }), link("rs1", "p-7l5c8", { style: "dashed" }), link("rs1", "p-ks86c", { style: "dashed" })],
      },
    },
    // 3
    {
      kind: "conceito",
      nav: "O hash",
      title: "O pod-template-hash separa as versões",
      body: [
        "O `79ffc79c64` é um **hash do `spec.template`**. O Deployment o põe como label no ReplicaSet e nos pods, para que dois ReplicaSets do mesmo Deployment, com o mesmo selector de aplicação, não adotem os pods um do outro.",
        "O nome do pod é `<replicaset>-<sufixo>`, e o do ReplicaSet é `<deployment>-<hash>`: dá para ler a hierarquia só pelos nomes.",
      ],
      callout: { kind: "bom-saber", text: "Mude o template (imagem, env, probes, resources) e o hash muda; mude `replicas` e o hash é o mesmo." },
      changes: ["label pod-template-hash em RS e pods"],
      metrics: m13("hash 79ffc79c64", "3/3", "ok"),
      focus: ["rs1", "p-6fq9b"],
      terminal: { suggest: ["kubectl get rs -l app=web --show-labels"], outputs: { "kubectl get rs -l app=web --show-labels": "NAME             DESIRED   CURRENT   READY   AGE   LABELS\nweb-79ffc79c64   3         3         3       3s    app=web,pod-template-hash=79ffc79c64" } },
      stage: { mode: "iso", entities: entidades13({ dep: {}, rs1: { label: "RS 79ffc", badges: [badge("hash 79ffc", "info")] }, pods: V1() }), links: [link("dep", "rs1", { tone: "violet" })] },
    },
    // 4
    {
      kind: "problema",
      nav: "Um pod some",
      title: "Um pod é apagado, ou o node cai",
      body: [
        "Alguém apaga o `p-7l5c8` (ou o node dele cai). O ReplicaSet agora vê **2 pods** para **3 desejados**.",
        "Não importa o motivo: o laço é o mesmo da aula 1, comparar o desejado com o atual.",
      ],
      changes: ["p-7l5c8 apagado", "ReplicaSet: 2/3"],
      metrics: m13("2 de 3", "2/3", "warn"),
      focus: ["p-7l5c8", "rs1"],
      terminal: { suggest: ["kubectl delete pod web-79ffc79c64-7l5c8"], outputs: { "kubectl delete pod web-79ffc79c64-7l5c8": 'pod "web-79ffc79c64-7l5c8" deleted from default namespace' } },
      stage: { mode: "iso", entities: entidades13({ dep: {}, rs1: { status: "warn", badges: [badge("2/3", "warn")] }, pods: V1([{}, { status: "dead", podStatus: "Terminating" }]) }), links: [link("dep", "rs1", { tone: "violet" })] },
    },
    // 5
    {
      kind: "solucao",
      nav: "RS recria",
      title: "O ReplicaSet cria outro pod",
      body: [
        "O ReplicaSet cria um pod novo para voltar a 3. Em um teste, dois segundos depois do `delete` já havia 3 pods de novo, um deles com 8 s de idade.",
        "O pod novo tem outro nome e outro IP: o ReplicaSet repõe a **quantidade**, não a identidade do pod.",
      ],
      changes: ["+ pod novo p-5rhmb", "ReplicaSet: 3/3"],
      metrics: m13("reposição", "3/3", "ok"),
      focus: ["p-5rhmb", "rs1"],
      terminal: { suggest: ["kubectl get pods -l app=web"], outputs: { "kubectl get pods -l app=web": "NAME                   READY   STATUS    RESTARTS   AGE\nweb-79ffc79c64-5rhmb   1/1     Running   0          8s\nweb-79ffc79c64-7l5c8   1/1     Running   0          41s\nweb-79ffc79c64-ks86c   1/1     Running   0          41s" } },
      stage: {
        mode: "iso",
        entities: entidades13({ dep: {}, rs1: { badges: [badge("3/3", "ok")] }, pods: V1([{}, { id: "p-5rhmb", status: "new", age: "8s" }]) }),
        links: [link("dep", "rs1", { tone: "violet" })],
        flows: [flow("rs1", "p-5rhmb", 2, { kind: "data" })],
      },
    },
    // 6
    {
      kind: "conceito",
      nav: "Editar o RS",
      title: "Mexer no ReplicaSet à mão é revertido pelo Deployment",
      body: [
        "Se alguém roda `kubectl scale rs ... --replicas=5`, o **Deployment** percebe que o ReplicaSet saiu do que ele manda e o desfaz: o evento é `Scaled down replica set web-79ffc79c64 from 5 to 3`.",
        "Quem tem dono obedece ao dono. Para mudar o número de pods, mude o Deployment.",
      ],
      callout: { kind: "atencao", text: "Edite sempre o nível mais alto: o Deployment. Os de baixo são reconciliados." },
      changes: ["RS escalado para 5 à mão", "Deployment reverte para 3"],
      metrics: m13("reversão", "3/3", "warn"),
      focus: ["dep", "rs1"],
      terminal: { suggest: ["kubectl scale rs -l app=web --replicas=5", "kubectl get rs -l app=web"], outputs: { "kubectl scale rs -l app=web --replicas=5": "replicaset.apps/web-79ffc79c64 scaled", "kubectl get rs -l app=web": "NAME             DESIRED   CURRENT   READY   AGE\nweb-79ffc79c64   3         3         3       65s" } },
      stage: {
        mode: "iso",
        entities: entidades13({ dep: { status: "hi" }, rs1: { status: "warn", badges: [badge("5 -> 3", "warn")] }, pods: V1([{}, {}, {}]) }),
        links: [link("dep", "rs1", { tone: "violet" })],
        flows: [flow("dep", "rs1", 2, { kind: "bad" })],
      },
    },
    // 7
    {
      kind: "conceito",
      nav: "Novo template",
      title: "Mudar o template cria um ReplicaSet novo",
      body: [
        "`kubectl set image deploy/web nginx=nginx:1.28-alpine` muda o `spec.template`, e o hash passa a `755db55b9`. O Deployment cria um **ReplicaSet novo** e passa os pods para ele, aos poucos (a aula 14 mostra como).",
        "O ReplicaSet **antigo** não é apagado: fica com 0 réplicas. É o histórico.",
      ],
      changes: ["+ ReplicaSet 755db (novo)", "RS 79ffc: 0 réplicas, guardado"],
      metrics: m13("2 ReplicaSets", "3/3", "ok"),
      focus: ["rs2", "rs1", "dep"],
      terminal: { suggest: ["kubectl set image deploy/web nginx=nginx:1.28-alpine", "kubectl get rs -l app=web"], outputs: { "kubectl set image deploy/web nginx=nginx:1.28-alpine": "deployment.apps/web image updated", "kubectl get rs -l app=web": GET_RS_TWO } },
      stage: {
        mode: "iso",
        entities: entidades13({
          dep: { status: "new" },
          rs1: { status: "muted", label: "RS 79ffc", badges: [badge("0/0", "info")] },
          rs2: { status: "new", badges: [badge("3/3", "ok")] },
          pods: [
            { id: "q-hhwf7", n: 1, slot: "A", ver: 2, status: "new", age: "9s" },
            { id: "q-mgz6f", n: 1, slot: "B", ver: 2, status: "new", age: "9s" },
            { id: "q-zcl27", n: 2, slot: "A", ver: 2, status: "new", age: "9s" },
          ],
        }),
        links: [link("dep", "rs1", { tone: "violet", style: "dashed" }), link("dep", "rs2", { tone: "violet" })],
      },
    },
    // 8
    {
      kind: "solucao",
      nav: "Rollback",
      title: "O rollback troca entre ReplicaSets que já existem",
      body: [
        "`kubectl rollout undo` volta ao template anterior: o ReplicaSet antigo é reaproveitado e escalado de volta, e o novo vai a 0. Por isso é rápido, não há imagem nova a baixar nem objeto novo a criar.",
        "A revisão que volta ganha um **número novo** (no teste, a 2 virou a 4), e o `spec.revisionHistoryLimit` (padrão **10**) limita quantos ReplicaSets antigos ficam guardados.",
      ],
      callout: { kind: "atencao", text: "O undo desfaz o template, não os efeitos fora do pod, como uma migração de banco." },
      changes: ["undo: RS 755db volta a 3", "RS ruim: 0 réplicas"],
      metrics: m13("rollback", "3/3", "ok"),
      focus: ["rs1", "rs2", "dep"],
      terminal: { suggest: ["kubectl rollout undo deploy/web", "kubectl rollout history deploy/web"], outputs: { "kubectl rollout undo deploy/web": "deployment.apps/web rolled back", "kubectl rollout history deploy/web": HISTORY } },
      stage: {
        mode: "iso",
        entities: entidades13({
          dep: {},
          rs1: { status: "muted", label: "RS 6c787", badges: [badge("0/0", "info")] },
          rs2: { badges: [badge("3/3", "ok")] },
          pods: [
            { id: "q-hhwf7", n: 1, slot: "A", ver: 2 },
            { id: "q-mgz6f", n: 1, slot: "B", ver: 2 },
            { id: "q-zcl27", n: 2, slot: "A", ver: 2 },
          ],
        }),
        links: [link("dep", "rs1", { tone: "violet", style: "dashed" }), link("dep", "rs2", { tone: "violet" })],
        flows: [flow("dep", "rs2", 2, { kind: "data" })],
      },
    },
    // 9
    {
      kind: "resumo",
      nav: "Resumo",
      title: "O que você viu",
      body: [
        "O **Deployment** guarda qual versão deve existir e cria um **ReplicaSet** por versão do template (identificado pelo `pod-template-hash`); o ReplicaSet mantém os **pods**. Apagar um pod o recria, e editar o ReplicaSet à mão é revertido.",
        "Só mudar o `spec.template` cria ReplicaSet novo; os antigos ficam com 0 réplicas (até 10 por padrão) e tornam o `rollout undo` instantâneo.",
      ],
      metrics: m13("Deployment > RS > Pod", "3/3", "ok"),
      focus: ["dep", "rs1", "n1"],
      terminal: { suggest: ["kubectl get deploy,rs,pods -l app=web"], outputs: { "kubectl get deploy,rs,pods -l app=web": GET3 } },
      stage: { mode: "iso", entities: entidades13({ dep: {}, rs1: { badges: [badge("3/3", "ok")] }, pods: V1() }), links: [link("dep", "rs1", { tone: "violet" })] },
    },
  ],
};

// =====================================================================================
// Cena 14: rolling update com maxSurge e maxUnavailable
// =====================================================================================

type Q14 = {
  traffic?: boolean;
  old: { n: number; ready: number; status?: Status; tag?: string };
  new?: { n: number; ready: number; status?: Status; tag?: string; badge?: Badge };
  bad?: boolean;
};

function entidades14(q: Q14): IsoEntity[] {
  const out: IsoEntity[] = [];
  if (q.traffic !== false) {
    out.push(users("u", ...at(0, 0), 4, "usuários"));
    out.push(box("svc", ...at(0, 8), "network", "Service web", { size: "md", tone: "violet" }));
  }
  out.push(
    box("old", ...at(-6, 14), "layers", q.old.tag ?? "ReplicaSet v1", {
      size: "md",
      tone: "arcane",
      status: q.old.status,
      meter: Math.round((q.old.ready / 10) * 100),
      badges: [badge(`${q.old.n} pods (${q.old.ready} prontos)`, q.old.ready === q.old.n ? "ok" : "warn")],
    }),
  );
  if (q.new) {
    out.push(
      box("new", ...at(6, 14), "layers", q.new.tag ?? "ReplicaSet v2", {
        size: "md",
        tone: "mana",
        status: q.new.status,
        meter: Math.round((q.new.ready / 10) * 100),
        badges: [q.new.badge ?? badge(`${q.new.n} pods (${q.new.ready} prontos)`, q.new.ready === q.new.n ? "ok" : "warn")],
      }),
    );
  }
  out.push(box("dep", ...at(0, 20), "layers", "Deployment web", { size: "md", tone: "violet" }));
  return out;
}

const m14 = (total: string, ready: string, tone?: Metric["tone"], lim = "teto 13 · piso 8"): Metric[] => [
  { id: "a", label: "Total de pods", value: total },
  { id: "b", label: "Prontos", value: ready, tone },
  { id: "c", label: "Limites", value: lim },
];
const DESCRIBE14 = ["Replicas:               10 desired | 10 updated | 10 total | 10 available | 0 unavailable", "StrategyType:           RollingUpdate", "RollingUpdateStrategy:  25% max unavailable, 25% max surge"].join("\n");
const STATUS_OK = 'deployment "web" successfully rolled out';
const STATUS_BAD = ['Waiting for deployment "web" rollout to finish: 1 out of 3 new replicas have been updated...', 'error: deployment "web" exceeded its progress deadline'].join("\n");

export const rollingUpdate: SceneDef = {
  title: "Rolling update: v1 para v2 em ondas",
  summary: "Com 10 réplicas e 25%/25%, o rollout sobe até 3 pods a mais, nunca fica com menos de 8 prontos e avança quando os pods novos ficam prontos: quatro ondas, um rollout que trava com uma versão ruim e o rollback.",
  shell: "kubectl",
  goals: [
    { text: "Calcular surge e unavailable a partir dos percentuais", step: 2 },
    { text: "Acompanhar as quatro ondas do rollout", step: 5 },
    { text: "Ver a readiness segurar um rollout com versão ruim", step: 7 },
    { text: "Reverter com rollout undo", step: 8 },
  ],
  steps: [
    // 1
    {
      kind: "contexto",
      nav: "v1 no ar",
      title: "A v1 roda com 10 réplicas, atendendo tráfego",
      body: [
        "O Deployment `web` tem 10 réplicas da v1, todas prontas, e o Service as usa. Vai ser publicada a v2.",
        "Trocar os 10 de uma vez derrubaria o serviço; trocar um por vez é lento. O `RollingUpdate` é o meio-termo ajustável.",
      ],
      changes: ["v1: 10 pods prontos"],
      metrics: m14("10", "10", "ok", "100% disponível"),
      focus: ["svc", "old"],
      terminal: { suggest: ["kubectl get rs -l app=web"], outputs: { "kubectl get rs -l app=web": "NAME             DESIRED   CURRENT   READY   AGE\nweb-79ffc79c64   10        10        10      37s" } },
      stage: { mode: "iso", entities: entidades14({ old: { n: 10, ready: 10 } }), links: [link("u", "svc"), link("svc", "old")], flows: [flow("u", "svc", 3, { kind: "req" }), flow("svc", "old", 3, { kind: "req" })] },
    },
    // 2
    {
      kind: "conceito",
      nav: "Os limites",
      title: "maxSurge e maxUnavailable: 25% e 25% de 10",
      body: [
        "O padrão é **25% e 25%**. O `maxSurge` arredonda **para cima**: `ceil(2,5) = 3` pods a mais, teto de **13** no total. O `maxUnavailable` arredonda **para baixo**: `floor(2,5) = 2`, piso de **8** pods disponíveis.",
        "Os dois não podem ser 0 ao mesmo tempo: o rollout nunca andaria.",
      ],
      callout: { kind: "chave", text: "Surge para cima, unavailable para baixo: a conta favorece a segurança." },
      changes: ["surge = 3 (teto 13)", "unavailable = 2 (piso 8)"],
      metrics: m14("10", "10", "ok", "teto 13 · piso 8"),
      focus: ["dep", "old"],
      terminal: { suggest: ["kubectl describe deploy web"], outputs: { "kubectl describe deploy web": DESCRIBE14 } },
      stage: { mode: "iso", entities: entidades14({ old: { n: 10, ready: 10, tag: "v1 (piso 8)" }, new: { n: 0, ready: 0, status: "muted", tag: "v2 (teto 13)", badge: badge("0 pods", "info") } }), links: [link("dep", "old", { tone: "violet", style: "dashed" }), link("dep", "new", { tone: "violet", style: "dashed" })] },
    },
    // 3
    {
      kind: "solucao",
      nav: "Onda 1",
      title: "Onda 1: sobem 3 pods novos e saem 2 antigos",
      body: [
        "O Deployment cria até o teto (3 pods v2) e apaga até o piso (2 pods v1). Agora há **11** pods, mas só **8** estão prontos: os 3 novos ainda estão iniciando.",
        "É essa a capacidade mínima durante o rollout: 80%. A próxima onda só começa quando os pods novos ficarem prontos.",
      ],
      changes: ["v2: +3 pods (iniciando)", "v1: 10 -> 8 pods"],
      metrics: m14("11", "8", "warn", "teto 13 · piso 8"),
      focus: ["old", "new"],
      cmd: "kubectl set image deploy/web nginx=nginx:1.28-alpine",
      terminal: { suggest: ["kubectl set image deploy/web nginx=nginx:1.28-alpine"], outputs: { "kubectl set image deploy/web nginx=nginx:1.28-alpine": "deployment.apps/web image updated" } },
      stage: {
        mode: "iso",
        entities: entidades14({ old: { n: 8, ready: 8 }, new: { n: 3, ready: 0, status: "new" } }),
        links: [link("u", "svc"), link("svc", "old"), link("dep", "old", { tone: "violet", style: "dashed" }), link("dep", "new", { tone: "violet" })],
        flows: [flow("u", "svc", 3, { kind: "req" }), flow("svc", "old", 3, { kind: "req" })],
      },
    },
    // 4
    {
      kind: "conceito",
      nav: "Onda 2",
      title: "Onda 2: os 3 novos ficam prontos, e a troca avança",
      body: [
        "Com a readiness dos 3 pods novos passando, eles entram no Service. O Deployment sobe mais 2 (teto 13) e apaga 3 antigos: resultado `(novos 5, antigos 5)`.",
        "Os pods novos já recebem parte do tráfego: nessa fase, **duas versões** atendem ao mesmo tempo.",
      ],
      changes: ["3 pods v2 prontos", "v2: 5 pods", "v1: 5 pods"],
      metrics: m14("10", "8", "warn", "teto 13 · piso 8"),
      focus: ["old", "new"],
      terminal: { suggest: ["kubectl get rs -l app=web"], outputs: { "kubectl get rs -l app=web": "NAME             DESIRED   CURRENT   READY   AGE\nweb-755db55b9    5         5         3       9s\nweb-79ffc79c64   5         5         5       46s" } },
      stage: {
        mode: "iso",
        entities: entidades14({ old: { n: 5, ready: 5 }, new: { n: 5, ready: 3 } }),
        links: [link("u", "svc"), link("svc", "old"), link("svc", "new"), link("dep", "old", { tone: "violet", style: "dashed" }), link("dep", "new", { tone: "violet" })],
        flows: [flow("u", "svc", 3, { kind: "req" }), flow("svc", "old", 2, { kind: "req" }), flow("svc", "new", 2, { kind: "req" })],
      },
    },
    // 5
    {
      kind: "conceito",
      nav: "Ondas 3 e 4",
      title: "Ondas 3 e 4: 8 novos, depois 10",
      body: [
        "Onda 3: sobem 3 novos (total 13) e saem 2 antigos, `(8, 3)`. Onda 4: sobem os 2 últimos e saem os 3 antigos, `(10, 0)`. Quatro ondas, no lugar de dez trocas individuais.",
        "O ReplicaSet v1 fica com 0 réplicas, guardado para o rollback. No teste de 10 réplicas, as amostras dos dois ReplicaSets seguiram exatamente essa sequência.",
      ],
      changes: ["(8, 3)", "(10, 0)", "v1: 0 pods, guardado"],
      metrics: m14("10", "10", "ok", "100% disponível"),
      focus: ["old", "new"],
      terminal: { suggest: ["kubectl rollout status deploy/web"], outputs: { "kubectl rollout status deploy/web": STATUS_OK } },
      stage: {
        mode: "iso",
        entities: entidades14({ old: { n: 0, ready: 0, status: "muted" }, new: { n: 10, ready: 10, status: "ok" } }),
        links: [link("u", "svc"), link("svc", "new"), link("dep", "old", { tone: "violet", style: "dashed" }), link("dep", "new", { tone: "violet" })],
        flows: [flow("u", "svc", 3, { kind: "req" }), flow("svc", "new", 3, { kind: "req" })],
      },
    },
    // 6
    {
      kind: "problema",
      nav: "Versão ruim",
      title: "A v3 não fica pronta: o rollout trava",
      body: [
        "A v3 usa uma imagem que não existe. Os 3 pods da primeira onda ficam em `ErrImagePull`, **nunca prontos**, e o Deployment não avança: a readiness segura a troca.",
        "A v2 segue atendendo com 8 pods prontos (o piso). O serviço continua no ar, com capacidade reduzida, e nada é revertido sozinho.",
      ],
      callout: { kind: "atencao", text: "Sem readiness probe, o pod vira \"pronto\" ao iniciar e o rollout avança com a versão quebrada." },
      changes: ["v3: 3 pods em ErrImagePull", "v2: 8 pods prontos", "Rollout parado"],
      metrics: m14("11", "8", "bad", "piso 8"),
      focus: ["new", "old"],
      terminal: { suggest: ["kubectl rollout status deploy/web --timeout=50s"], outputs: { "kubectl rollout status deploy/web --timeout=50s": STATUS_BAD } },
      stage: {
        mode: "iso",
        entities: entidades14({ old: { n: 8, ready: 8, tag: "ReplicaSet v2" }, new: { n: 3, ready: 0, status: "bad", tag: "ReplicaSet v3", badge: badge("3 em ErrImagePull", "bad") } }),
        links: [link("u", "svc"), link("svc", "old"), link("dep", "old", { tone: "violet", style: "dashed" }), link("dep", "new", { tone: "violet" })],
        flows: [flow("u", "svc", 3, { kind: "req" }), flow("svc", "old", 3, { kind: "req" }), flow("svc", "new", 1, { kind: "bad" })],
      },
    },
    // 7
    {
      kind: "conceito",
      nav: "O prazo",
      title: "progressDeadlineSeconds: o Kubernetes marca, não desfaz",
      body: [
        "Passados **600 s** (o padrão de `progressDeadlineSeconds`) sem progresso, a condição `Progressing` vira `False` com a razão `ProgressDeadlineExceeded`, e o `kubectl rollout status` sai com erro.",
        "Só isso: o Kubernetes **não reverte** sozinho. Quem age é você ou a pipeline, que lê o status e decide.",
      ],
      changes: ["Progressing: False", "ProgressDeadlineExceeded"],
      metrics: m14("11", "8", "bad", "prazo 600 s"),
      focus: ["new", "dep"],
      terminal: { suggest: ["kubectl get deploy web -o jsonpath='{range .status.conditions[*]}{.type}={.status} {.reason}{\"\\n\"}{end}'"], outputs: { "kubectl get deploy web -o jsonpath='{range .status.conditions[*]}{.type}={.status} {.reason}{\"\\n\"}{end}'": "Available=True MinimumReplicasAvailable\nProgressing=False ProgressDeadlineExceeded" } },
      stage: {
        mode: "iso",
        entities: entidades14({ old: { n: 8, ready: 8, tag: "ReplicaSet v2" }, new: { n: 3, ready: 0, status: "bad", tag: "ReplicaSet v3", badge: badge("600 s sem progresso", "bad") } }),
        links: [link("u", "svc"), link("svc", "old"), link("dep", "old", { tone: "violet", style: "dashed" }), link("dep", "new", { tone: "violet" })],
      },
    },
    // 8
    {
      kind: "solucao",
      nav: "Rollback",
      title: "rollout undo: a v2 volta e a v3 vai a zero",
      body: [
        "`kubectl rollout undo deploy/web` reaproveita o ReplicaSet da v2, que ainda existe, e o devolve às 10 réplicas, enquanto a v3 desce a 0. No teste, o Deployment voltou ao estado bom em segundos.",
        "Como o ReplicaSet antigo já estava lá, não há o que baixar nem criar do zero.",
      ],
      changes: ["undo: v2 volta a 10", "v3: 0 pods"],
      metrics: m14("10", "10", "ok", "100% disponível"),
      focus: ["old", "new"],
      terminal: { suggest: ["kubectl rollout undo deploy/web"], outputs: { "kubectl rollout undo deploy/web": "deployment.apps/web rolled back" } },
      stage: {
        mode: "iso",
        entities: entidades14({ old: { n: 10, ready: 10, tag: "ReplicaSet v2" }, new: { n: 0, ready: 0, status: "muted", tag: "ReplicaSet v3", badge: badge("0 pods", "info") } }),
        links: [link("u", "svc"), link("svc", "old"), link("dep", "old", { tone: "violet" }), link("dep", "new", { tone: "violet", style: "dashed" })],
        flows: [flow("u", "svc", 3, { kind: "req" }), flow("svc", "old", 3, { kind: "req" })],
      },
    },
    // 9
    {
      kind: "tradeoff",
      nav: "Sem perda",
      title: "maxUnavailable: 0 não perde capacidade, mas precisa de folga",
      body: [
        "Com `maxUnavailable: 0`, o piso é 10: o rollout sobe pods novos e só apaga um antigo depois que um novo fica pronto. A capacidade nunca cai, mas exige **espaço no cluster** para os pods do surge, e a quota do namespace conta os pods extras.",
        "Sem CPU livre, o surge fica `Pending` e o rollout para sem que a versão tenha defeito algum.",
      ],
      callout: { kind: "bom-saber", text: "Com 3 réplicas, o padrão já dá surge 1 e unavailable 0: o rollout nunca reduz a capacidade." },
      changes: ["piso 10 (unavailable 0)", "surge precisa de espaço"],
      metrics: m14("12", "10", "ok", "teto 12 · piso 10"),
      focus: ["old", "new"],
      terminal: { suggest: ["kubectl patch deploy web -p '{\"spec\":{\"strategy\":{\"rollingUpdate\":{\"maxSurge\":2,\"maxUnavailable\":0}}}}'"], outputs: { "kubectl patch deploy web -p '{\"spec\":{\"strategy\":{\"rollingUpdate\":{\"maxSurge\":2,\"maxUnavailable\":0}}}}'": "deployment.apps/web patched" } },
      stage: {
        mode: "iso",
        entities: entidades14({ old: { n: 10, ready: 10 }, new: { n: 2, ready: 0, status: "new" } }),
        links: [link("u", "svc"), link("svc", "old"), link("dep", "old", { tone: "violet", style: "dashed" }), link("dep", "new", { tone: "violet" })],
        flows: [flow("u", "svc", 3, { kind: "req" }), flow("svc", "old", 3, { kind: "req" })],
      },
    },
    // 10
    {
      kind: "resumo",
      nav: "Resumo",
      title: "O que você viu",
      body: [
        "O rollout anda em **ondas**: sobe até `replicas + maxSurge` pods e desce até restarem `replicas - maxUnavailable` **prontos**. Com 10 réplicas e 25%/25%, são 3 de surge (para cima), 2 de unavailable (para baixo) e quatro ondas.",
        "A **readiness** segura cada onda, e uma versão que não fica pronta trava o rollout sem derrubar o serviço; depois de `progressDeadlineSeconds` (600 s), o status avisa, e o `rollout undo` reverte.",
      ],
      metrics: m14("10", "10", "ok", "25% / 25%"),
      focus: ["old", "svc"],
      terminal: { suggest: ["kubectl rollout status deploy/web"], outputs: { "kubectl rollout status deploy/web": STATUS_OK } },
      stage: { mode: "iso", entities: entidades14({ old: { n: 10, ready: 10 } }), links: [link("u", "svc"), link("svc", "old")], flows: [flow("u", "svc", 3, { kind: "req" }), flow("svc", "old", 3, { kind: "req" })] },
    },
  ],
};

// =====================================================================================
// Cena 15: requests, limits, QoS e OOMKilled
// =====================================================================================

type Q15 = {
  node?: { meter: number; badge?: Badge; status?: Status };
  cont?: { status?: Status; meter?: number; badges?: Badge[]; label?: string };
  heap?: { meter: number; badge?: Badge; status?: Status; label?: string };
  fora?: { meter: number; badge?: Badge; status?: Status };
  oom?: boolean;
  limit?: string;
  cpu?: { meter: number; badge?: Badge; status?: Status };
  qos?: boolean;
  qosEvict?: boolean;
  sched?: boolean;
};

function entidades15(q: Q15): IsoEntity[] {
  const out: IsoEntity[] = [];
  if (q.sched) {
    out.push(box("sched", ...at(-9, 0), "scale", "scheduler", { size: "sm", tone: "sky" }));
    out.push(box("nodeCap", ...at(-9, 10), "server", "node (requests)", { size: "md", tone: "zinc", meter: q.node?.meter, badges: q.node?.badge ? [q.node.badge] : undefined, status: q.node?.status }));
  }
  if (q.cont || q.heap) {
    out.push(zone("ct", ...at(q.sched ? 4 : 0, 0), 6.6, 6.6, { label: q.limit ?? "container", tone: q.oom ? "rose" : "arcane", dashed: true, status: q.cont?.status }));
    if (q.heap) out.push(box("heap", 0.9, 4.3, "database", q.heap.label ?? "heap", { parent: "ct", size: "sm", tone: "mana", meter: q.heap.meter, status: q.heap.status, badges: q.heap.badge ? [q.heap.badge] : undefined }));
    if (q.fora) out.push(box("fora", 4.3, 0.9, "layers", "fora do heap", { parent: "ct", size: "sm", tone: "violet", meter: q.fora.meter, status: q.fora.status, badges: q.fora.badge ? [q.fora.badge] : undefined }));
    if (q.cont?.badges) out.push(box("cg", 0.9, 0.9, "gauge", "cgroup", { parent: "ct", size: "sm", tone: "ember", meter: q.cont.meter, badges: q.cont.badges }));
  }
  if (q.oom) out.push(box("oomk", ...at(q.sched ? 15 : 11, 6), "alert", "OOM killer", { size: "sm", tone: "rose", status: "bad", badges: [badge("exit 137", "bad")] }));
  if (q.cpu) out.push(box("cpu", ...at(q.sched ? 4 : 0, 0), "cpu", "container (CPU)", { size: "md", tone: "sky", meter: q.cpu.meter, status: q.cpu.status, badges: q.cpu.badge ? [q.cpu.badge] : undefined }));
  if (q.qos) {
    out.push(node("nq", "node com pouca memória", ...at(0, 0)));
    out.push(pod("g", "nq", "A", "Guaranteed", podRes("g", "10.42.0.20", "node-1", {}), { tone: "rune", status: q.qosEvict ? undefined : "ok" }));
    out.push(pod("b", "nq", "B", "Burstable", podRes("b", "10.42.0.21", "node-1", {}), { tone: "arcane", status: q.qosEvict ? "warn" : undefined }));
    out.push(pod("e", "nq", "C", "BestEffort", podRes("e", "10.42.0.22", "node-1", {}), { tone: "mana", status: q.qosEvict ? "dead" : undefined, badges: q.qosEvict ? [badge("Evicted", "bad")] : undefined }));
  }
  return out;
}

const m15 = (a: string, b: string, tone?: Metric["tone"]): Metric[] => [
  { id: "a", label: "Em foco", value: a },
  { id: "b", label: "Resultado", value: b, tone },
];
const LIMITES_A = ["cgroup memory.max   = 536870912 (512 MiB)", "cgroup cpu.max      = 200000 100000", "JVM maxMemory()     = 123 MiB  (teto do heap)", "JVM availableProcs  = 2", "heap / limite       = 24%"].join("\n");
const LIMITES_B = ["cgroup memory.max   = 536870912 (512 MiB)", "cgroup cpu.max      = 200000 100000", "JVM maxMemory()     = 348 MiB  (teto do heap)", "JVM availableProcs  = 2", "heap / limite       = 68%"].join("\n");
const CPU_STAT = ["nr_periods 209", "nr_throttled 207", "throttled_usec 1857457"].join("\n");

export const requestsLimitsEOom: SceneDef = {
  title: "Requests, limits e OOMKilled",
  summary: "Requests reservam no scheduler e limits viram cgroup no kernel: uma JVM que usa só 25% do limite, outra com o heap perto do teto sendo morta com exit 137, o throttling de CPU e as classes de QoS.",
  shell: "kubectl",
  goals: [
    { text: "Separar requests (scheduler) de limits (kernel)", step: 2 },
    { text: "Ver que a JVM lê o limite do cgroup e usa 25% por padrão", step: 3 },
    { text: "Entender o OOMKilled e a memória fora do heap", step: 5 },
    { text: "Medir o throttling e conhecer as classes de QoS", step: 8 },
  ],
  steps: [
    // 1
    {
      kind: "contexto",
      nav: "O pod da API",
      title: "Uma API Java com requests e limits",
      body: [
        "O pod pede `requests: cpu 500m, memory 512Mi` e declara `limits: cpu 2, memory 512Mi`. São dois pares de números com papéis diferentes, e um erro de leitura vira reinício em produção.",
        "O primeiro par vai para o **scheduler**; o segundo, para o **kernel**.",
      ],
      changes: ["requests: 500m / 512Mi", "limits: 2 CPU / 512Mi"],
      metrics: m15("requests e limits", "dois papéis"),
      focus: ["sched", "nodeCap", "ct"],
      terminal: { suggest: ["kubectl get pod api -o jsonpath='{.spec.containers[0].resources}'"], outputs: { "kubectl get pod api -o jsonpath='{.spec.containers[0].resources}'": '{"limits":{"cpu":"2","memory":"512Mi"},"requests":{"cpu":"500m","memory":"512Mi"}}' } },
      stage: { mode: "iso", entities: entidades15({ sched: true, node: { meter: 0 }, cont: { badges: [badge("limits", "info")] }, limit: "container: limit 512 Mi", heap: { meter: 0 } }) },
    },
    // 2
    {
      kind: "conceito",
      nav: "Requests e limits",
      title: "Requests reservam; limits cortam",
      body: [
        "O **scheduler** soma os `requests` e só põe o pod em um node onde cabem (se não couber, `Pending`). Na CPU, o request vira `cpu.weight`, a fatia em caso de disputa. Já o `limit` é do **kernel**: `cpu.max` (teto por período) e `memory.max` (ao passar, o container é morto).",
        "CPU é **compressível** (passar do teto só desacelera); memória é **incompressível** (o único remédio é matar).",
      ],
      callout: { kind: "chave", text: "request = reserva no scheduler. limit = teto no kernel. Não são a mesma coisa." },
      changes: ["+ reserva no node", "cgroup: memory.max e cpu.max"],
      metrics: m15("memory.max", "512 MiB", "ok"),
      focus: ["nodeCap", "cg"],
      terminal: { suggest: ["kubectl exec api -- cat /sys/fs/cgroup/cpu.max /sys/fs/cgroup/cpu.weight"], outputs: { "kubectl exec api -- cat /sys/fs/cgroup/cpu.max /sys/fs/cgroup/cpu.weight": "200000 100000\n20" } },
      stage: {
        mode: "iso",
        entities: entidades15({ sched: true, node: { meter: 25, badge: badge("reservado 500m", "info") }, cont: { meter: 100, badges: [badge("memory.max", "info")] }, limit: "limit 512 Mi", heap: { meter: 0 } }),
        links: [link("sched", "nodeCap", { tone: "sky" })],
      },
    },
    // 3
    {
      kind: "conceito",
      nav: "A JVM lê o cgroup",
      title: "A JVM lê o limite e usa 25% dele como heap",
      body: [
        "Desde o JDK 10 a JVM é *container-aware*: lê `memory.max` (512 MiB) e `cpu.max`. O padrão `MaxRAMPercentage` é **25%**: o teto do heap foi de **123 MiB**, 24% do limite, e `availableProcessors` deu 2.",
        "Três quartos do que o pod reserva ficam sem uso, o que leva muita gente ao `-Xmx` \"para dar folga\".",
      ],
      changes: ["JVM lê memory.max", "heap = 25% do limite (123 MiB)"],
      metrics: m15("MaxRAMPercentage", "25%", "warn"),
      focus: ["heap", "ct"],
      terminal: { suggest: ["kubectl logs limites"], outputs: { "kubectl logs limites": LIMITES_A } },
      stage: { mode: "iso", entities: entidades15({ cont: { badges: [badge("512 MiB", "info")], meter: 100 }, limit: "limit 512 Mi", heap: { meter: 25, badge: badge("heap 123 MiB", "info") }, fora: { meter: 20, badge: badge("pouco usado", "info") } }) },
    },
    // 4
    {
      kind: "problema",
      nav: "Heap grande",
      title: "O time sobe o heap para 90% do limite",
      body: [
        "Para \"aproveitar\" a memória, alguém põe `-Xmx460m`, ou `-XX:MaxRAMPercentage=90`. O heap pode agora crescer até **460 MiB** dos 512 MiB do container.",
        "Sobram 52 MiB para tudo que **não é heap**: metaspace, code cache, pilhas das threads, buffers diretos e o overhead da JVM. Isso já não cabe.",
      ],
      changes: ["heap sobe para ~90%", "sobra pouco fora do heap"],
      metrics: m15("heap 90%", "52 MiB fora", "bad"),
      focus: ["heap", "fora"],
      terminal: { suggest: ["java -XX:MaxRAMPercentage=85 OrcamentoDeMemoria"], outputs: { "java -XX:MaxRAMPercentage=85 OrcamentoDeMemoria": "MaxRAMPercentage=25%  heap=128 MiB  sobra=384 MiB  estimativa=214 MiB  cabe\nMaxRAMPercentage=50%  heap=256 MiB  sobra=256 MiB  estimativa=214 MiB  cabe\nMaxRAMPercentage=70%  heap=358 MiB  sobra=154 MiB  estimativa=214 MiB  OOMKilled provável\nMaxRAMPercentage=85%  heap=435 MiB  sobra= 77 MiB  estimativa=214 MiB  OOMKilled provável" } },
      stage: { mode: "iso", entities: entidades15({ cont: { status: "warn", badges: [badge("512 MiB", "warn")], meter: 95 }, limit: "limit 512 Mi", heap: { meter: 90, status: "warn", badge: badge("heap 460 MiB", "warn") }, fora: { meter: 100, status: "warn", badge: badge("214 MiB precisam", "warn") } }) },
    },
    // 5
    {
      kind: "problema",
      nav: "OOMKilled",
      title: "O kernel mata o processo: exit 137, sem OutOfMemoryError",
      body: [
        "Sob carga, o heap cresce, o metaspace também, e a soma passa de `memory.max`. O **OOM killer do kernel** envia SIGKILL: o container sai com **137** e o kubelet registra `OOMKilled`. A JVM não chega a escrever uma linha de log.",
        "`OutOfMemoryError` é do **heap**, dentro da JVM; `OOMKilled` é do **processo inteiro**, fora dela. Um teste com `-Xmx600m` em um limite de 256 Mi terminou assim.",
      ],
      changes: ["+ OOM killer", "container morto: exit 137"],
      metrics: m15("OOMKilled", "exit 137", "bad"),
      focus: ["oomk", "ct"],
      terminal: { suggest: ["kubectl get pod oom", "kubectl describe pod oom"], outputs: { "kubectl get pod oom": "NAME   READY   STATUS      RESTARTS   AGE\noom    0/1     OOMKilled   0          28s", "kubectl describe pod oom": "    Last State:     Terminated\n      Reason:       OOMKilled\n      Exit Code:    137" } },
      stage: {
        mode: "iso",
        entities: entidades15({ oom: true, cont: { status: "bad", badges: [badge("memory.max", "bad")], meter: 100 }, limit: "limit 512 Mi", heap: { meter: 95, status: "bad", badge: badge("heap 460 MiB", "bad") }, fora: { meter: 100, status: "bad", badge: badge("estourou", "bad") } }),
        flows: [flow("oomk", "ct", 2, { kind: "bad" })],
      },
    },
    // 6
    {
      kind: "solucao",
      nav: "Orçamento",
      title: "Um heap de 50% do limite deixa espaço para o resto",
      body: [
        "Com `-XX:MaxRAMPercentage=50`, o heap máximo vai a **256 MiB** dos 512, e restam 256 MiB para o que a JVM usa fora dele (a estimativa deste app é 214). Com 70%, medido no pod de teste, o heap foi de 348 MiB e sobrariam só ~154, que não cabem.",
        "A medida certa vem de `-XX:NativeMemoryTracking=summary` e `jcmd VM.native_memory`. Para ajudar: `-XX:+ExitOnOutOfMemoryError`, para a JVM sair e o pod reiniciar em vez de ficar meio morta.",
      ],
      changes: ["heap 50% (256 MiB)", "256 MiB para fora do heap"],
      metrics: m15("MaxRAMPercentage", "50%", "ok"),
      focus: ["heap", "fora"],
      terminal: { suggest: ["kubectl logs limites-b"], outputs: { "kubectl logs limites-b": LIMITES_B } },
      stage: { mode: "iso", entities: entidades15({ cont: { status: "ok", badges: [badge("512 MiB", "ok")], meter: 80 }, limit: "limit 512 Mi", heap: { meter: 50, status: "ok", badge: badge("heap 256 MiB", "ok") }, fora: { meter: 42, status: "ok", badge: badge("214 MiB", "ok") } }) },
    },
    // 7
    {
      kind: "conceito",
      nav: "Throttling",
      title: "Limite de CPU: ao estourar a cota, as threads param",
      body: [
        "Com `limits.cpu: 200m`, o `cpu.max` é `20000 100000`: **20 ms de CPU a cada 100 ms**. Gastou os 20, **todas as threads param** até o próximo período, mesmo com CPU sobrando no node.",
        "Um laço de CPU de teste foi *throttled* em **207 de 209** períodos. Para uma JVM, JIT e GC na partida e rajadas de requisições sofrem: a latência de cauda sobe.",
      ],
      changes: ["+ cota de CPU: 20 ms / 100 ms", "throttled: 207 de 209 períodos"],
      metrics: m15("cpu.max", "200m", "warn"),
      focus: ["cpu"],
      terminal: { suggest: ["kubectl exec thr -- cat /sys/fs/cgroup/cpu.max", "kubectl exec thr -- cat /sys/fs/cgroup/cpu.stat"], outputs: { "kubectl exec thr -- cat /sys/fs/cgroup/cpu.max": "20000 100000", "kubectl exec thr -- cat /sys/fs/cgroup/cpu.stat": CPU_STAT } },
      stage: { mode: "iso", entities: entidades15({ cpu: { meter: 100, status: "warn", badge: badge("throttled 207/209", "warn") } }) },
    },
    // 8
    {
      kind: "conceito",
      nav: "QoS",
      title: "Classes de QoS: quem é despejado primeiro",
      body: [
        "O Kubernetes classifica o pod: **Guaranteed** (requests = limits em CPU e memória), **Burstable** (algum request ou limit) e **BestEffort** (nenhum). Quando o node fica sem memória, o kubelet despeja nesta ordem: BestEffort, depois Burstable acima dos requests, e Guaranteed por último.",
        "É `Evicted` (o node sem recursos), diferente de `OOMKilled` (o container passou do próprio limite).",
      ],
      changes: ["+ 3 pods, 3 classes", "BestEffort despejado primeiro"],
      metrics: m15("QoS", "BestEffort primeiro", "warn"),
      focus: ["nq", "g", "b", "e"],
      terminal: { suggest: ["kubectl get pods -o custom-columns=NAME:.metadata.name,QOS:.status.qosClass"], outputs: { "kubectl get pods -o custom-columns=NAME:.metadata.name,QOS:.status.qosClass": "NAME        QOS\nbestef      BestEffort\nguar        Guaranteed\nlimites-a   Burstable" } },
      stage: { mode: "iso", entities: entidades15({ qos: true, qosEvict: true }) },
    },
    // 9
    {
      kind: "tradeoff",
      nav: "O que escolher",
      title: "Memória: request = limit. CPU: depende",
      body: [
        "Para **memória**, `requests` = `limits` é a regra segura: ela não é compressível, e um request menor só adia a surpresa para quando o node estiver cheio. Para **CPU**, muita gente define só o request e deixa o limit livre, para evitar o throttling, em troca de perder o teto contra vizinhos barulhentos.",
        "Meça antes de decidir: `kubectl top`, o `nr_throttled` e o p95 de uso sob carga.",
      ],
      callout: { kind: "bom-saber", text: "Valores: 512M é 512 000 000 bytes; 512Mi é 536 870 912. E 500m é meio núcleo; 500 são 500 núcleos." },
      changes: ["memória: request = limit", "CPU: só request, ou limit generoso"],
      metrics: m15("regra de partida", "mem request = limit", "ok"),
      focus: ["heap", "fora", "ct"],
      terminal: { suggest: ["kubectl top pod api --containers"], outputs: { "kubectl top pod api --containers": "POD   NAME   CPU(cores)   MEMORY(bytes)\napi   api    142m         371Mi" } },
      stage: { mode: "iso", entities: entidades15({ cont: { status: "ok", badges: [badge("req = limit", "ok")], meter: 72 }, limit: "limit 768 Mi", heap: { meter: 60, badge: badge("heap 65%", "ok") }, fora: { meter: 40, badge: badge("folga", "ok") } }) },
    },
    // 10
    {
      kind: "resumo",
      nav: "Resumo",
      title: "O que você viu",
      body: [
        "**Requests** vão para o scheduler (e viram `cpu.weight`); **limits** viram `cpu.max` (throttling) e `memory.max` (**OOMKilled**, exit 137). A classe de QoS (Guaranteed, Burstable, BestEffort) define a ordem de despejo.",
        "A JVM lê o cgroup: o padrão de 25% desperdiça memória, e um heap perto de 100% do limite é morto pelo kernel, sem `OutOfMemoryError`. Fique entre 50 e 75%, medindo o que há fora do heap.",
      ],
      metrics: m15("resumo", "50 a 75%", "ok"),
      focus: ["heap", "fora", "ct"],
      terminal: { suggest: ["kubectl logs limites-b"], outputs: { "kubectl logs limites-b": LIMITES_B } },
      stage: { mode: "iso", entities: entidades15({ cont: { status: "ok", badges: [badge("512 MiB", "ok")], meter: 80 }, limit: "limit 512 Mi", heap: { meter: 50, badge: badge("heap 50%", "ok") }, fora: { meter: 42, badge: badge("214 MiB", "ok") } }) },
    },
  ],
};

// =====================================================================================
// Cena 16: probes
// =====================================================================================

type Q16 = {
  boot?: number;
  app?: { status?: Status; badges?: Badge[]; label?: string };
  app2?: { status?: Status; badges?: Badge[] };
  app3?: { status?: Status; badges?: Badge[] };
  db?: { status?: Status; badge?: Badge };
  kubelet?: { badge?: Badge; status?: Status };
  traffic?: boolean;
};

function entidades16(q: Q16): IsoEntity[] {
  const out: IsoEntity[] = [];
  if (q.traffic) {
    out.push(users("u", ...at(-2, -16), 4, "usuários"));
    out.push(box("svc", ...at(-2, -8), "network", "Service api", { size: "md", tone: "violet" }));
  }
  out.push(node("nd", "node", ...at(q.traffic ? -2 : -1, 0)));
  out.push(box("a1", 0.7, 0.7, "globe", q.app?.label ?? "api-1", { parent: "nd", size: "sm", tone: "mana", status: q.app?.status, badges: q.app?.badges, meter: q.boot, res: { kind: "pod", ...podRes("api-1", "10.42.0.31", "node-1", {}) } }));
  if (q.app2) out.push(box("a2", 3.2, 0.7, "globe", "api-2", { parent: "nd", size: "sm", tone: "mana", status: q.app2.status, badges: q.app2.badges }));
  if (q.app3) out.push(box("a3", 0.7, 3.2, "globe", "api-3", { parent: "nd", size: "sm", tone: "mana", status: q.app3.status, badges: q.app3.badges }));
  out.push(box("kl", ...at(q.traffic ? 10 : 9, 1), "cog", "kubelet", { size: "sm", tone: "rune", status: q.kubelet?.status, badges: q.kubelet?.badge ? [q.kubelet.badge] : undefined }));
  if (q.db) out.push(box("db", ...at(q.traffic ? 10 : 9, 10), "database", "banco", { size: "md", tone: "ember", status: q.db.status, badges: q.db.badge ? [q.db.badge] : undefined }));
  return out;
}

const m16 = (a: string, b: string, tone?: Metric["tone"]): Metric[] => [
  { id: "a", label: "Em foco", value: a },
  { id: "b", label: "Resultado", value: b, tone },
];
const GET_PODS16 = (ready: string, status: string, restarts: string, age: string) => `NAME   READY   STATUS    RESTARTS      AGE\napi    ${ready}   ${status.padEnd(8)}  ${restarts.padEnd(12)}  ${age}`;
const EVENTS_LIVE = [
  "Warning  Unhealthy  33s (x3 over 39s)  kubelet  Liveness probe failed: Get \"http://10.42.0.50:8080/health\": dial tcp 10.42.0.50:8080: connect: connection refused",
  "Normal   Killing    33s                kubelet  Container app failed liveness probe, will be restarted",
].join("\n");

export const probesDeSaude: SceneDef = {
  title: "Probes: startup, readiness e liveness",
  summary: "Uma liveness sem startup que mata uma JVM saudável em ciclo, a startup que a protege, a readiness que tira o pod do Service sem reiniciar e a liveness que consulta o banco e derruba todas as réplicas de uma vez.",
  shell: "kubectl",
  goals: [
    { text: "Ver uma liveness sem startup matar uma aplicação lenta em ciclo", step: 3 },
    { text: "Usar a startupProbe para proteger a partida", step: 4 },
    { text: "Entender que a readiness tira do Service sem reiniciar", step: 6 },
    { text: "Saber por que a liveness nunca consulta o banco", step: 7 },
  ],
  steps: [
    // 1
    {
      kind: "contexto",
      nav: "JVM lenta",
      title: "Uma API Java que leva 20 segundos para ficar pronta",
      body: [
        "Entre carregar classes, aquecer o JIT e abrir o pool de conexões, a `api` leva **20 s** para responder à primeira requisição. O kubelet precisa saber quando ela terminou de subir, quando pode receber tráfego e se travou.",
        "São três perguntas, e cada uma tem uma probe e uma consequência.",
      ],
      changes: ["pod api iniciando", "kubelet com 3 tipos de probe"],
      metrics: m16("3 probes", "3 perguntas"),
      focus: ["a1", "kl"],
      terminal: { suggest: ["kubectl get pod api"], outputs: { "kubectl get pod api": GET_PODS16("0/1", "Running", "0", "5s") } },
      stage: { mode: "iso", entities: entidades16({ boot: 10, app: { status: "new", badges: [badge("iniciando", "info")] } }) },
    },
    // 2
    {
      kind: "conceito",
      nav: "As três probes",
      title: "Startup, readiness e liveness",
      body: [
        "**Startup**: \"já subiu?\"; se estoura o limite, reinicia. **Readiness**: \"pode receber tráfego?\"; se falha, o pod sai dos endpoints do Service, **sem reiniciar**. **Liveness**: \"travou?\"; se falha, o container é **reiniciado**.",
        "Enquanto a startup não passa, a readiness e a liveness ficam **desligadas**. Os testes são `httpGet`, `tcpSocket`, `exec` ou `grpc`, e o tempo até agir é, aproximadamente, `failureThreshold × periodSeconds`.",
      ],
      callout: { kind: "chave", text: "Startup: esperar. Readiness: tirar do tráfego. Liveness: reiniciar." },
      changes: ["+ três probes no kubelet", "startup desliga as outras até passar"],
      metrics: m16("failureThreshold", "× periodSeconds"),
      focus: ["kl", "a1"],
      terminal: { suggest: ["kubectl explain pod.spec.containers.startupProbe.failureThreshold"], outputs: { "kubectl explain pod.spec.containers.startupProbe.failureThreshold": "KIND:       Pod\nVERSION:    v1\n\nFIELD: failureThreshold <integer>\n\nDESCRIPTION:\n    Minimum consecutive failures for the probe to be considered failed after\n    having succeeded. Defaults to 3. Minimum value is 1." } },
      stage: { mode: "iso", entities: entidades16({ boot: 30, app: { badges: [badge("startup", "info")] }, kubelet: { status: "hi", badge: badge("3 probes", "info") } }), flows: [flow("kl", "a1", 2, { kind: "hc" })] },
    },
    // 3
    {
      kind: "problema",
      nav: "Liveness cedo",
      title: "Sem startup, a liveness mata a JVM antes de ela subir",
      body: [
        "A `livenessProbe` começa logo (`periodSeconds: 3`, `failureThreshold: 3`). Aos 9 s, a aplicação ainda está subindo: **3 falhas seguidas** (`connection refused`) e o kubelet decide que o container está travado e o **reinicia**.",
        "No teste, o `restart` aconteceu aos ~40 s de vida, antes de a aplicação ficar pronta uma única vez.",
      ],
      changes: ["liveness: connection refused x3", "container reiniciado"],
      metrics: m16("liveness", "falhou x3", "bad"),
      focus: ["a1", "kl"],
      terminal: { suggest: ["kubectl describe pod api", "kubectl get pod api"], outputs: { "kubectl describe pod api": "Events:\n  Type     Reason     Age                From     Message\n  ----     ------     ----               ----     -------\n  " + EVENTS_LIVE.split("\n").join("\n  "), "kubectl get pod api": GET_PODS16("1/1", "Running", "1 (2s ago)", "41s") } },
      stage: {
        mode: "iso",
        entities: entidades16({ boot: 45, app: { status: "bad", badges: [badge("refused x3", "bad")] }, kubelet: { status: "hi", badge: badge("liveness", "bad") } }),
        flows: [flow("kl", "a1", 2, { kind: "bad" })],
      },
    },
    // 4
    {
      kind: "problema",
      nav: "O ciclo",
      title: "A nova instância também leva 20 s, e o ciclo se repete",
      body: [
        "O container reiniciado leva os mesmos 20 s e é morto de novo. Cada ciclo conta um restart, e o backoff do kubelet (10 s dobrando até 5 min) vai espaçando as tentativas.",
        "O pod entra em `CrashLoopBackOff` sem nunca ficar pronto, embora a aplicação esteja perfeitamente saudável. Aumentar o `initialDelaySeconds` da liveness \"resolve\", mas atrasa a detecção de travas reais pelo resto da vida do pod.",
      ],
      changes: ["restarts sobem", "CrashLoopBackOff"],
      metrics: m16("restarts", "5", "bad"),
      focus: ["a1"],
      terminal: { suggest: ["kubectl get pod api"], outputs: { "kubectl get pod api": GET_PODS16("0/1", "CrashLoopBackOff", "5 (2m13s ago)", "5m14s") } },
      stage: { mode: "iso", entities: entidades16({ boot: 10, app: { status: "bad", badges: [badge("restarts 5", "bad")] }, kubelet: { badge: badge("mata de novo", "bad") } }) },
    },
    // 5
    {
      kind: "solucao",
      nav: "startupProbe",
      title: "A startupProbe dá tempo, e só depois a liveness vale",
      body: [
        "Com `startupProbe` (`periodSeconds: 3`, `failureThreshold: 20`: **60 s** de orçamento), a liveness e a readiness ficam **desligadas** até a startup passar. A aplicação sobe em 20 s, a startup passa na primeira tentativa que funciona, e as outras duas assumem.",
        "No teste: `Running`, **0 restarts**, e `READY 1/1` só depois de a startup passar. Uma aplicação rápida não espera nada: passou, acabou.",
      ],
      changes: ["+ startupProbe: 60 s de orçamento", "liveness e readiness só depois", "0 restarts"],
      metrics: m16("startup", "passou aos 20 s", "ok"),
      focus: ["a1", "kl"],
      terminal: { suggest: ["kubectl get pod api"], outputs: { "kubectl get pod api": GET_PODS16("1/1", "Running", "0", "41s") } },
      stage: {
        mode: "iso",
        entities: entidades16({ boot: 100, app: { status: "ok", badges: [badge("startup ok", "ok")] }, kubelet: { badge: badge("startup", "ok") } }),
        flows: [flow("kl", "a1", 2, { kind: "hc" })],
      },
    },
    // 6
    {
      kind: "conceito",
      nav: "Readiness",
      title: "A readiness tira o pod do Service, sem reiniciar",
      body: [
        "Com a dependência fora do ar, a readiness do `api-1` falha: ele sai dos endpoints (`ready: false`, o endereço continua na lista, marcado como não pronto) e o tráfego vai só para as outras réplicas. **Nenhum restart.**",
        "Quando a probe voltar a passar, o pod volta a receber tráfego. É o mecanismo para \"estou aquecendo, ocupado ou sem a dependência: não me mande requisições\".",
      ],
      changes: ["api-1 sai dos endpoints", "tráfego só em api-2 e api-3", "sem restart"],
      metrics: m16("api-1", "READY 0/1", "warn"),
      focus: ["a1", "svc"],
      terminal: { suggest: ["kubectl get endpointslices -l kubernetes.io/service-name=api -o jsonpath='{.items[0].endpoints[0].conditions}'"], outputs: { "kubectl get endpointslices -l kubernetes.io/service-name=api -o jsonpath='{.items[0].endpoints[0].conditions}'": '{"ready":false,"serving":false,"terminating":false}' } },
      stage: {
        mode: "iso",
        entities: entidades16({ traffic: true, app: { status: "warn", badges: [badge("0/1", "warn")] }, app2: {}, app3: {} }),
        links: [link("u", "svc"), link("svc", "a2"), link("svc", "a3"), link("svc", "a1", { style: "dashed" })],
        flows: [flow("u", "svc", 3, { kind: "req" }), flow("svc", "a2", 2, { kind: "req" }), flow("svc", "a3", 2, { kind: "req" })],
      },
    },
    // 7
    {
      kind: "problema",
      nav: "Liveness e banco",
      title: "Liveness que consulta o banco derruba todas as réplicas",
      body: [
        "O endpoint de health faz um `SELECT 1`, e é usado como **liveness**. O banco tem um pico de latência, a consulta passa do `timeoutSeconds` e as **3 réplicas falham ao mesmo tempo**: o kubelet reinicia todas.",
        "Cada reinício abre novas conexões em um banco que já sofria. Uma lentidão virou uma queda total, e reiniciar a aplicação nunca resolveria um problema do banco.",
      ],
      callout: { kind: "atencao", text: "A liveness existe para o caso em que só um restart ajuda. Dependência externa não é esse caso." },
      changes: ["banco lento", "3 liveness falham juntas", "3 reinícios em cascata"],
      metrics: m16("3 réplicas", "reiniciadas juntas", "bad"),
      focus: ["db", "a1", "a2", "a3"],
      terminal: { suggest: ["kubectl get pods"], outputs: { "kubectl get pods": "NAME    READY   STATUS             RESTARTS      AGE\napi-1   0/1     Running            4 (9s ago)    2h\napi-2   0/1     Running            4 (9s ago)    2h\napi-3   0/1     CrashLoopBackOff   4 (9s ago)    2h" } },
      stage: {
        mode: "iso",
        entities: entidades16({ app: { status: "bad", badges: [badge("reinicia", "bad")] }, app2: { status: "bad", badges: [badge("reinicia", "bad")] }, app3: { status: "bad", badges: [badge("reinicia", "bad")] }, db: { status: "warn", badge: badge("lento", "warn") }, kubelet: { badge: badge("liveness falha", "bad") } }),
        flows: [flow("a1", "db", 1, { kind: "bad" }), flow("a2", "db", 1, { kind: "bad" })],
      },
    },
    // 8
    {
      kind: "solucao",
      nav: "Endpoints certos",
      title: "Liveness só olha para dentro; readiness usa o valor em cache",
      body: [
        "A liveness vira um **batimento do laço principal** (nunca toca no banco). A readiness lê um `bancoOk` que uma **thread em segundo plano** atualiza, responde rápido (o `timeout` padrão é 1 s) e passa a `503` quando o SIGTERM chega. A startup passa uma vez, depois do aquecimento.",
        "Os três endpoints são **diferentes**: `/health/started`, `/health/live` e `/health/ready`. Em Quarkus, `/q/health/live`, `/ready` e `/started`; no Spring, `/actuator/health/liveness` e `readiness`.",
      ],
      changes: ["+ três endpoints distintos", "liveness: só dentro do processo", "readiness: banco em cache"],
      metrics: m16("3 endpoints", "papéis separados", "ok"),
      focus: ["a1", "kl"],
      terminal: { suggest: ["curl -s -w ' %{http_code}' localhost:8080/health/live", "curl -s -w ' %{http_code}' localhost:8080/health/ready"], outputs: { "curl -s -w ' %{http_code}' localhost:8080/health/live": "live UP\n 200", "curl -s -w ' %{http_code}' localhost:8080/health/ready": "ready UP\n 200" } },
      stage: {
        mode: "iso",
        entities: entidades16({ app: { status: "ok", badges: [badge("live: só dentro", "ok")] }, app2: { status: "ok" }, app3: { status: "ok" }, db: { badge: badge("lento", "warn") }, kubelet: { badge: badge("liveness ok", "ok") } }),
        flows: [flow("kl", "a1", 2, { kind: "hc" })],
      },
    },
    // 9
    {
      kind: "tradeoff",
      nav: "Calibrar",
      title: "Readiness rápida, liveness paciente, startup generosa",
      body: [
        "A **readiness** pode ser rápida a falhar e a voltar (`periodSeconds` 3 a 5, `failureThreshold` 2 a 3): tirar uma instância ruim do tráfego é barato. A **liveness** deve ser lenta e tolerante (`periodSeconds` 10, `failureThreshold` 3 ou mais): reiniciar é caro, e uma pausa de GC de 2 s não deve matar o container.",
        "A **startup** usa o pior caso de partida com margem: `periodSeconds: 5` e `failureThreshold: 20` dão 100 s.",
      ],
      changes: ["readiness: 3 s x 2", "liveness: 10 s x 3", "startup: 5 s x 20"],
      metrics: m16("startup", "5 s x 20 = 100 s"),
      focus: ["kl", "a1"],
      terminal: { suggest: ["kubectl describe pod api"], outputs: { "kubectl describe pod api": "    Liveness:   http-get http://:8080/health/live delay=0s timeout=2s period=10s #success=1 #failure=3\n    Readiness:  http-get http://:8080/health/ready delay=0s timeout=1s period=3s #success=1 #failure=2\n    Startup:    http-get http://:8080/health/started delay=0s timeout=1s period=5s #success=1 #failure=20" } },
      stage: { mode: "iso", entities: entidades16({ app: { status: "ok" }, kubelet: { badge: badge("5 s x 20", "info") } }) },
    },
    // 10
    {
      kind: "resumo",
      nav: "Resumo",
      title: "O que você viu",
      body: [
        "**Startup** espera a partida (desliga as outras até passar), **readiness** tira o pod do Service sem reiniciar, **liveness** reinicia o container travado. O tempo até agir é `failureThreshold × periodSeconds`.",
        "A liveness olha **só para dentro** do processo: nunca o banco, que causa reinícios em cascata. E o `HEALTHCHECK` do Dockerfile não é usado pelo Kubernetes: as probes são recriadas no spec do pod.",
      ],
      metrics: m16("probes", "papéis separados", "ok"),
      focus: ["a1", "kl"],
      terminal: { suggest: ["kubectl get pod api"], outputs: { "kubectl get pod api": GET_PODS16("1/1", "Running", "0", "41s") } },
      stage: { mode: "iso", entities: entidades16({ app: { status: "ok", badges: [badge("startup ok", "ok")] }, kubelet: { badge: badge("3 probes", "ok") } }) },
    },
  ],
};
