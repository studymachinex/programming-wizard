/**
 * Cenas do módulo "YAML, objetos e namespaces" da trilha Kubernetes (shell kubectl).
 * yamlSpecEStatus: camadas em faixas (yaml-spec-e-status).
 * namespacesQuotasELimits: isométrica (namespaces-quotas-e-limits).
 */
import type { Badge, IsoEntity, Layer, LayerFile, LayerStack, Metric, SceneDef, SceneStep, Status } from "../types";
import { box, flow, link, zone } from "../kit/common";
import { at, podRes } from "../kit/k8s";

type Tone4 = "ok" | "warn" | "bad" | "info";
const badge = (text: string, tone: Tone4): Badge => ({ text, tone });

// =====================================================================================
// Cena 7: YAML, spec e status (camadas)
// =====================================================================================

const layer = (id: string, label: string, sub: string | undefined, o: Partial<Layer> = {}): Layer => ({ id, label, sub, ...o });
const stack = (id: string, label: string, layers: Layer[]): LayerStack => ({ id, label, orientation: "bands", layers });
const chip = (name: string, tone?: LayerFile["tone"]): LayerFile => ({ name, tone });
type Wire = NonNullable<Extract<SceneStep["stage"], { mode: "layers" }>["wires"]>[number];
const lay = (stacks: LayerStack[], wires?: Wire[]): SceneStep["stage"] => ({ mode: "layers", stacks, wires });

const m7 = (a: string, b: string, tone?: Metric["tone"]): Metric[] => [
  { id: "a", label: "Em foco", value: a },
  { id: "b", label: "Quem escreve", value: b, tone },
];

/** O objeto inteiro, em faixas. `o` ajusta o destaque de cada faixa por passo. */
function objeto(o: { kind?: Partial<Layer>; meta?: Partial<Layer>; spec?: Partial<Layer>; status?: Partial<Layer> } = {}): LayerStack {
  return stack("obj", "Deployment web", [
    layer("kind", "apiVersion e kind", "apps/v1 · Deployment", { tone: "sky", ...o.kind }),
    layer("meta", "metadata", "name, namespace, labels, annotations", { tone: "mana", ...o.meta }),
    layer("spec", "spec", "replicas: 2 · selector · template", { tone: "arcane", ...o.spec }),
    layer("status", "status", "vazio: ninguém escreveu ainda", { tone: "rune", status: "muted", ...o.status }),
  ]);
}

const EXPLAIN = "kubectl explain deployment.spec.strategy";
const EXPLAIN_OUT = [
  "GROUP:      apps",
  "KIND:       Deployment",
  "VERSION:    v1",
  "",
  "FIELD: strategy <DeploymentStrategy>",
  "",
  "DESCRIPTION:",
  "    The deployment strategy to use to replace existing pods with new ones.",
  "    DeploymentStrategy describes how to replace existing pods with new ones.",
  "",
  "FIELDS:",
  "  rollingUpdate\t<RollingUpdateDeployment>",
  "    Rolling update config params. Present only if DeploymentStrategyType =",
  "    RollingUpdate.",
  "",
  "  type\t<string>",
  "  enum: Recreate, RollingUpdate",
  "    Type of deployment. Can be \"Recreate\" or \"RollingUpdate\". Default is",
  "    RollingUpdate.",
].join("\n");
const GEN = "kubectl -n time-b get deploy web -o jsonpath='{.metadata.generation} {.status.observedGeneration}{\"\\n\"}'";
const REPLACE_ERR = 'Error from server (Conflict): error when replacing "dep.json": Operation cannot be fulfilled on deployments.apps "web": the object has been modified; please apply your changes to the latest version and try again';
const MANAGERS = "kubectl -n time-b get deploy web --show-managed-fields -o jsonpath='{range .metadata.managedFields[*]}{.manager}{\" \"}{.operation}{\"\\n\"}{end}'";
const MANAGERS_OUT = "kubectl1.35.3.exe Update\nkubectl-create Update\nkubectl-label Update\nk3s Update";
const ROLLOUT = "kubectl -n time-b rollout status deployment/web";

export const yamlSpecEStatus: SceneDef = {
  title: "YAML, spec, status e kubectl explain",
  summary: "A anatomia de um objeto em faixas: apiVersion e kind, metadata, spec e status; generation contra observedGeneration; o 409 Conflict da resourceVersion; labels contra annotations; kubectl explain e os field managers.",
  shell: "kubectl",
  goals: [
    { text: "Distinguir spec (desejado) de status (observado)", step: 4 },
    { text: "Usar generation e observedGeneration", step: 5 },
    { text: "Entender o 409 Conflict da resourceVersion", step: 7 },
    { text: "Escolher entre label e annotation", step: 8 },
  ],
  steps: [
    // 1
    {
      kind: "contexto",
      nav: "As cinco partes",
      title: "Todo objeto do Kubernetes tem a mesma anatomia",
      body: [
        "Um Deployment, um Pod e um Service parecem diferentes, mas todos têm cinco partes: `apiVersion` e `kind` (que tipo é), `metadata` (quem é), `spec` (o que você quer) e `status` (o que o sistema observa).",
        "Quem só copia YAML trava no primeiro erro de campo. Entender o papel de cada faixa transforma o arquivo em algo que você lê, e não em algo que você cola.",
      ],
      metrics: m7("objeto", "você e o cluster"),
      terminal: { suggest: ["kubectl -n time-b get deploy web -o yaml"], outputs: { "kubectl -n time-b get deploy web -o yaml": "apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  generation: 2\n  labels:\n    app: web\n  name: web\n  namespace: time-b\n  resourceVersion: \"796\"\nspec:\n  replicas: 3\n  selector:\n    matchLabels:\n      app: web\nstatus:\n  observedGeneration: 2\n  readyReplicas: 3" } },
      stage: lay([objeto()]),
    },
    // 2
    {
      kind: "conceito",
      nav: "apiVersion e kind",
      title: "apiVersion e kind escolhem o endereço e o esquema",
      body: [
        "`apiVersion: apps/v1` e `kind: Deployment` dizem em qual **grupo e versão** da API o tipo vive e qual é o tipo. Com eles, o servidor sabe a URL REST (`/apis/apps/v1/namespaces/<ns>/deployments`) e qual esquema valida os campos.",
        "O grupo núcleo (pods, services) é escrito só como `v1`. Quando uma versão é descontinuada, é esta faixa que você precisa mudar (aula 39).",
      ],
      changes: ["apiVersion e kind em destaque"],
      metrics: m7("apiVersion e kind", "você", "ok"),
      terminal: { suggest: ["kubectl api-resources --api-group=apps"], outputs: { "kubectl api-resources --api-group=apps": "NAME                  SHORTNAMES   APIVERSION   NAMESPACED   KIND\ncontrollerrevisions                apps/v1      true         ControllerRevision\ndaemonsets            ds           apps/v1      true         DaemonSet\ndeployments           deploy       apps/v1      true         Deployment\nreplicasets           rs           apps/v1      true         ReplicaSet\nstatefulsets          sts          apps/v1      true         StatefulSet" } },
      stage: lay([objeto({ kind: { status: "hi", sub: "grupo apps, versão v1, tipo Deployment" } })]),
    },
    // 3
    {
      kind: "conceito",
      nav: "metadata",
      title: "metadata: o que você escreve e o que o servidor preenche",
      body: [
        "Em `metadata` você escreve `name`, `namespace`, `labels` e `annotations`. O **servidor** preenche o resto: `uid`, `creationTimestamp`, `resourceVersion`, `generation`, `ownerReferences` (quem é o dono, usado pela coleta de lixo) e `managedFields`.",
        "Dois deles importam muito para scripts: `generation` e `resourceVersion`, os próximos passos.",
      ],
      changes: ["+ campos do servidor em metadata"],
      metrics: m7("metadata", "você e o servidor", "ok"),
      terminal: { suggest: ["kubectl -n time-b get deploy web -o jsonpath='{.metadata.uid}'"], outputs: { "kubectl -n time-b get deploy web -o jsonpath='{.metadata.uid}'": "f6a34c9c-1740-46f5-a1d8-b7b9387a46cc" } },
      stage: lay([
        objeto({
          meta: {
            status: "hi",
            files: [chip("name"), chip("namespace"), chip("labels"), chip("annotations"), chip("uid", "info"), chip("resourceVersion", "info"), chip("generation", "info"), chip("ownerReferences", "info")],
          },
        }),
      ]),
    },
    // 4
    {
      kind: "conceito",
      nav: "spec e status",
      title: "spec é o desejado; status é o observado",
      body: [
        "Você escreve o **spec** (`replicas: 3`). Os **controllers** escrevem o **status** (`readyReplicas: 2`, `observedGeneration`...). É a diferença que o laço da aula 1 tenta fechar.",
        "Mesmo que você inclua `status` no YAML, o API server o ignora na criação; ele só é atualizado pelo subrecurso `/status`, que tem permissão (RBAC) própria.",
      ],
      callout: { kind: "chave", text: "Você nunca escreve o status. Se o status parece errado, o problema está no controller ou no spec." },
      changes: ["spec e status separados", "controller reconcilia"],
      metrics: m7("spec e status", "você e os controllers", "ok"),
      terminal: { suggest: ["kubectl -n time-b get deploy web -o jsonpath='{.spec.replicas} {.status.readyReplicas}{\"\\n\"}'"], outputs: { "kubectl -n time-b get deploy web -o jsonpath='{.spec.replicas} {.status.readyReplicas}{\"\\n\"}'": "3 3" } },
      stage: lay(
        [
          stack("spec", "spec (desejado)", [layer("s1", "replicas: 3", "escrito por você", { tone: "arcane" }), layer("s2", "template", "imagem, portas, recursos", { tone: "arcane" })]),
          stack("status", "status (observado)", [layer("t1", "readyReplicas: 2", "escrito pelo controller", { tone: "rune", status: "warn" }), layer("t2", "conditions", "Available, Progressing", { tone: "rune" })]),
        ],
        [{ from: "spec", to: "status", label: "reconcilia", kind: "data" }],
      ),
    },
    // 5
    {
      kind: "problema",
      nav: "generation",
      title: "O status pode descrever a versão anterior do spec",
      body: [
        "Você muda `replicas` de 2 para 3. O API server incrementa `metadata.generation` para **2**. O controller ainda não processou a mudança, então `status.observedGeneration` continua em **1** e o status mostra 2 réplicas prontas.",
        "Um script que lê só o status declara sucesso antes de o controller sequer ver o novo spec. É o erro mais comum em pipelines de deploy.",
      ],
      changes: ["generation: 2", "observedGeneration: 1", "status é da versão anterior"],
      metrics: m7("generation 2 · observed 1", "controller atrasado", "bad"),
      terminal: { suggest: [GEN], outputs: { [GEN]: "2 1" } },
      stage: lay(
        [
          stack("spec", "metadata.generation", [layer("g", "generation: 2", "replicas 2 para 3", { tone: "arcane" })]),
          stack("status", "status", [layer("o", "observedGeneration: 1", undefined, { tone: "rune", status: "warn" }), layer("r", "readyReplicas: 2", "versão anterior", { tone: "rune", status: "warn" })]),
        ],
        [{ from: "spec", to: "status", label: "diferem", kind: "bad" }],
      ),
    },
    // 6
    {
      kind: "solucao",
      nav: "observedGeneration",
      title: "Compare as gerações antes de confiar no status",
      body: [
        "Quando o controller processa a mudança, ele grava `observedGeneration: 2` e atualiza o resto. Só então `readyReplicas` descreve o spec atual. É a regra que `kubectl rollout status` e `kubectl wait` aplicam: `observedGeneration >= generation`, réplicas novas e disponíveis.",
        "O código Java da aula faz a mesma decisão lendo o JSON do Deployment, e um teste de deploy decente compara as gerações em vez de dormir 30 segundos.",
      ],
      changes: ["observedGeneration: 2", "status confiável"],
      metrics: m7("generation 2 · observed 2", "convergido", "ok"),
      terminal: { suggest: [GEN, ROLLOUT], outputs: { [GEN]: "2 2", [ROLLOUT]: 'deployment "web" successfully rolled out' } },
      stage: lay(
        [
          stack("spec", "metadata.generation", [layer("g", "generation: 2", "replicas 2 para 3", { tone: "arcane" })]),
          stack("status", "status", [layer("o", "observedGeneration: 2", undefined, { tone: "rune", status: "ok" }), layer("r", "readyReplicas: 3", "spec atual", { tone: "rune", status: "ok" })]),
        ],
        [{ from: "spec", to: "status", label: "iguais", kind: "data" }],
      ),
    },
    // 7
    {
      kind: "problema",
      nav: "409 Conflict",
      title: "Duas escritas, uma resourceVersion: 409 Conflict",
      body: [
        "O cliente A leu o Deployment (`resourceVersion: 590`). Enquanto ele editava, o cliente B mudou um label, e o objeto foi para `610`. Quando A envia o `PUT` com a versão antiga, o servidor recusa: **409 Conflict**.",
        "É o controle otimista de concorrência: ninguém sobrescreve o que não viu. O padrão correto é reler, reaplicar a mudança e tentar de novo. A `resourceVersion` é opaca: não a compare nem a incremente.",
      ],
      callout: { kind: "bom-saber", text: "`kubectl apply` e `PATCH` enviam só o que você mudou, o que evita boa parte dos conflitos." },
      changes: ["B grava rv 610", "A tenta PUT com rv 590", "409 Conflict"],
      metrics: m7("resourceVersion", "o servidor recusa A", "bad"),
      terminal: { suggest: ["kubectl replace -f dep.json"], outputs: { "kubectl replace -f dep.json": REPLACE_ERR } },
      stage: lay(
        [
          stack("a", "Cliente A", [layer("a1", "rv lida: 590", "há 2 min", { tone: "ember" }), layer("a2", "replicas: 5", "local", { tone: "ember" })]),
          stack("srv", "API server", [layer("s1", "rv atual: 610", undefined, { tone: "sky", status: "ok" }), layer("s2", "tier=front", "de B", { tone: "sky" })]),
          stack("b", "Cliente B", [layer("b1", "PATCH label", "só o campo", { tone: "mana" })]),
        ],
        [
          { from: "b", to: "srv", label: "PATCH", kind: "data" },
          { from: "a", to: "srv", label: "PUT rv=590: 409", kind: "bad" },
        ],
      ),
    },
    // 8
    {
      kind: "conceito",
      nav: "Label e annotation",
      title: "Label seleciona; annotation informa",
      body: [
        "**Labels** identificam e **selecionam**: Services, Deployments e `kubectl -l` escolhem objetos por elas, e os valores são curtos (até 63 caracteres). **Annotations** guardam informação para ferramentas e pessoas (dono, link do runbook, configuração de um ingress) e nenhum seletor as consulta.",
        "Mudar uma label no `template` de um Deployment muda o spec e dispara um rollout; mudar uma annotation nos metadados do próprio Deployment, não.",
      ],
      changes: ["labels selecionam", "annotations informam"],
      metrics: m7("labels e annotations", "você", "ok"),
      terminal: { suggest: ["kubectl -n time-b get pods -l app=web"], outputs: { "kubectl -n time-b get pods -l app=web": "NAME                   READY   STATUS    RESTARTS   AGE\nweb-6d689fbfdf-8l7f9   1/1     Running   0          21m\nweb-6d689fbfdf-9htxp   1/1     Running   0          21m\nweb-6d689fbfdf-q4n2c   1/1     Running   0          15m" } },
      stage: lay([
        stack("lab", "labels (selecionam)", [layer("l1", "app: web", "o Service escolhe por esta", { tone: "arcane", files: [chip("Service", "ok"), chip("Deployment", "ok"), chip("kubectl -l", "ok")] }), layer("l2", "tier: front", "valor curto, até 63 caracteres", { tone: "arcane" })]),
        stack("ann", "annotations (informam)", [layer("n1", "deployment.kubernetes.io/revision: 1", "escrita por um controller", { tone: "ember" }), layer("n2", "time: pagamentos", "dono, runbook, configuração", { tone: "ember", files: [chip("sem seletor", "warn")] })]),
      ]),
    },
    // 9
    {
      kind: "conceito",
      nav: "Explain e managers",
      title: "kubectl explain e os donos de cada campo",
      body: [
        "`kubectl explain deployment.spec.strategy` lê o esquema do **seu** API server e mostra campos, tipos e valores aceitos, inclusive os de CRDs: é a primeira consulta quando o `apply` recusa um campo.",
        "`metadata.managedFields` guarda **quem escreveu cada campo** (*field manager*). No **server-side apply**, dois gerenciadores que tentam o mesmo campo geram um conflito explícito, em vez de um sobrescrever o outro em silêncio.",
      ],
      changes: ["+ explain", "+ managedFields"],
      metrics: m7("explain e managedFields", "servidor", "ok"),
      terminal: { suggest: [EXPLAIN, MANAGERS], outputs: { [EXPLAIN]: EXPLAIN_OUT, [MANAGERS]: MANAGERS_OUT } },
      stage: lay([
        stack("exp", "kubectl explain", [layer("e1", "deployment", "kind", { tone: "sky" }), layer("e2", "spec", "campo", { tone: "sky" }), layer("e3", "strategy", "type: Recreate | RollingUpdate", { tone: "sky", status: "hi" })]),
        stack("mf", "managedFields", [layer("m1", "kubectl-create", "criou o objeto", { tone: "mana" }), layer("m2", "kubectl-label", "escreveu a label", { tone: "mana" }), layer("m3", "controller-manager", "escreve o status", { tone: "rune" })]),
      ]),
    },
    // 10
    {
      kind: "resumo",
      nav: "Resumo",
      title: "O que você viu",
      body: [
        "Todo objeto tem **apiVersion e kind**, **metadata**, **spec** (você) e **status** (controllers). Compare `generation` e `observedGeneration` antes de confiar no status, e trate a `resourceVersion` como opaca: o 409 Conflict é o controle de concorrência, e a resposta é reler e tentar de novo.",
        "Label seleciona, annotation informa. `kubectl explain` documenta o esquema do cluster, e os field managers dizem quem escreveu cada campo.",
      ],
      metrics: m7("objeto completo", "cada parte tem dono", "ok"),
      terminal: { suggest: [EXPLAIN], outputs: { [EXPLAIN]: EXPLAIN_OUT } },
      stage: lay([objeto({ status: { sub: "readyReplicas: 3 · observedGeneration: 2", status: "ok" } })]),
    },
  ],
};

// =====================================================================================
// Cena 8: namespaces, ResourceQuota e LimitRange (isométrica)
// =====================================================================================

type Q8 = {
  /** Pods de cada time: cada um com status e rótulo. */
  a: { id: string; slot: "A" | "B" | "C" | "D"; status?: Status; badge?: Badge; ready?: string; podStatus?: string }[];
  b: { id: string; slot: "A" | "B" | "C" | "D"; status?: Status; badge?: Badge; ready?: string; podStatus?: string }[];
  quota?: boolean;
  quotaA?: { meter: number; badge: Badge };
  quotaB?: { meter: number; badge: Badge };
  limitRange?: boolean;
  pool?: boolean;
  poolBadge?: Badge;
  poolStatus?: Status;
  nsAStatus?: Status;
};

const NS_SIZE = 5.2;
const NS_SLOT = { A: [0.7, 0.7], B: [3.5, 0.7], C: [0.7, 3.5], D: [3.5, 3.5] } as const;
const NS_X = 7.5;

function podOf(ns: "time-a" | "time-b", parent: string, p: Q8["a"][number], i: number) {
  const [x, y] = NS_SLOT[p.slot];
  return box(p.id, x, y, "box", p.id, {
    parent,
    size: "sm",
    tone: ns === "time-a" ? "arcane" : "mana",
    status: p.status,
    badges: p.badge ? [p.badge] : undefined,
    res: { kind: "pod", ...podRes(`${p.id}-6d5f7c9b8-${ns === "time-a" ? "x2k9p" : "b8t2n"}`, `10.244.${ns === "time-a" ? 1 : 2}.${10 + i}`, "node-1", { namespace: ns, ready: p.ready ?? "1/1", status: p.podStatus ?? "Running", age: "5m" }) },
  });
}

function entidades8(q: Q8): IsoEntity[] {
  const out: IsoEntity[] = [
    zone("nsA", ...at(-NS_X, 0), NS_SIZE, NS_SIZE, { label: "namespace time-a", tone: "arcane", dashed: true, status: q.nsAStatus }),
    zone("nsB", ...at(NS_X, 0), NS_SIZE, NS_SIZE, { label: "namespace time-b", tone: "mana", dashed: true }),
  ];
  q.a.forEach((p, i) => out.push(podOf("time-a", "nsA", p, i)));
  q.b.forEach((p, i) => out.push(podOf("time-b", "nsB", p, i)));
  if (q.quotaA) out.push(box("quotaA", ...at(-NS_X, -5), "gauge", "quota time-a", { size: "sm", tone: "ember", meter: q.quotaA.meter, badges: [q.quotaA.badge] }));
  if (q.quotaB) out.push(box("quotaB", ...at(NS_X, -5), "gauge", "quota time-b", { size: "sm", tone: "ember", meter: q.quotaB.meter, badges: [q.quotaB.badge] }));
  if (q.limitRange) out.push(box("lr", ...at(-NS_X, 15), "list", "LimitRange", { size: "sm", tone: "violet", status: "new", badges: [badge("padrão 250m / 256Mi", "info")] }));
  if (q.pool) out.push(box("pool", ...at(0, 13), "server", "3 nodes compartilhados", { size: "md", tone: "zinc", status: q.poolStatus, badges: q.poolBadge ? [q.poolBadge] : undefined }));
  return out;
}

const m8 = (a: string, b: string, tone?: Metric["tone"]): Metric[] => [
  { id: "a", label: "time-a", value: a },
  { id: "b", label: "time-b", value: b, tone },
];

const DESC_QUOTA = ["Name:            cota", "Namespace:       time-a", "Resource         Used   Hard", "--------         ----   ----", "count/pods       4      4", "limits.memory    2Gi    2Gi", "requests.cpu     1      1", "requests.memory  1Gi    1Gi"].join("\n");
const DESC_QUOTA_HALF = ["Name:            cota", "Namespace:       time-a", "Resource         Used   Hard", "--------         ----   ----", "count/pods       2      4", "limits.memory    1Gi    2Gi", "requests.cpu     500m   1", "requests.memory  512Mi  1Gi"].join("\n");
const NO_REQ = 'Error from server (Forbidden): pods "web" is forbidden: failed quota: cota: must specify limits.memory for: web; requests.cpu for: web; requests.memory for: web';
const EXCEEDED = 'Error from server (Forbidden): pods "web5" is forbidden: exceeded quota: cota, requested: count/pods=1,limits.memory=512Mi,requests.cpu=250m,requests.memory=256Mi, used: count/pods=4,limits.memory=2Gi,requests.cpu=1,requests.memory=1Gi, limited: count/pods=4,limits.memory=2Gi,requests.cpu=1,requests.memory=1Gi';
const GET_DEPLOY8 = ["NAME   READY   UP-TO-DATE   AVAILABLE   AGE", "api    0/2     0            0           7s"].join("\n");
const RS_EVENT = 'Warning  FailedCreate  replicaset-controller  Error creating: pods "api-7cf765fbc9-ths5j" is forbidden: exceeded quota: cota, requested: count/pods=1,limits.memory=512Mi,requests.cpu=250m,requests.memory=256Mi, used: count/pods=4,limits.memory=2Gi,requests.cpu=1,requests.memory=1Gi, limited: count/pods=4,limits.memory=2Gi,requests.cpu=1,requests.memory=1Gi';
const DESC_LR = ["Name:       padroes", "Namespace:  time-a", "Type        Resource  Min  Max  Default Request  Default Limit  Max Limit/Request Ratio", "----        --------  ---  ---  ---------------  -------------  -----------------------", "Container   cpu       -    1    250m             500m           -", "Container   memory    -    1Gi  256Mi            512Mi          -"].join("\n");

const P_A2 = [{ id: "web-a1", slot: "A" as const }, { id: "web-a2", slot: "B" as const }];
const P_A4 = [...P_A2, { id: "web-a3", slot: "C" as const }, { id: "web-a4", slot: "D" as const }];
const P_B2 = [{ id: "api-b1", slot: "A" as const }, { id: "api-b2", slot: "B" as const }];

export const namespacesQuotasELimits: SceneDef = {
  title: "Namespaces, ResourceQuota e LimitRange",
  summary: "Dois times dividem o mesmo cluster: um consome tudo, a quota põe um teto por namespace, o LimitRange preenche os valores que faltam e a criação além do limite é recusada com 403, sem isolar a rede nem os nodes.",
  shell: "kubectl",
  goals: [
    { text: "Ver o problema de um time consumir o cluster inteiro", step: 2 },
    { text: "Aplicar um teto com ResourceQuota", step: 4 },
    { text: "Entender por que pods sem requests são recusados e o papel do LimitRange", step: 6 },
    { text: "Saber o que o namespace não isola", step: 9 },
  ],
  steps: [
    // 1
    {
      kind: "contexto",
      nav: "Dois times",
      title: "Dois times, um cluster",
      body: [
        "O time `time-a` e o `time-b` dividem os mesmos nodes. Cada um ganhou um **namespace**: um espaço de nomes onde os objetos são criados e onde dá para aplicar permissões e limites. Dois Deployments chamados `web` podem existir, um em cada.",
        "Por enquanto cada time tem 2 pods e todo mundo consegue o que pede. A pergunta é o que acontece quando alguém pede demais.",
      ],
      metrics: m8("2 pods", "2 pods", "ok"),
      focus: ["nsA", "nsB"],
      terminal: { suggest: ["kubectl get pods -n time-a", "kubectl get ns"], outputs: { "kubectl get ns": ["NAME              STATUS   AGE", "default           Active   42d", "kube-node-lease   Active   42d", "kube-public       Active   42d", "kube-system       Active   42d", "time-a            Active   3d", "time-b            Active   3d"].join("\n") } },
      stage: { mode: "iso", entities: entidades8({ a: P_A2, b: P_B2, pool: true }) },
    },
    // 2
    {
      kind: "problema",
      nav: "Um time engole",
      title: "O time-a escala para 50 réplicas \"para testar\"",
      body: [
        "Sem nenhum teto, o `time-a` cria dezenas de réplicas. O scheduler as acomoda enquanto houver CPU, e o que sobra para o `time-b` desaparece: os pods novos do outro time ficam `Pending`.",
        "O Kubernetes não tem como saber que isso é abuso: cada pod, individualmente, é um pedido válido. É preciso uma regra **por namespace**.",
      ],
      changes: ["time-a cresce", "time-b: pods Pending", "CPU dos nodes esgotada"],
      metrics: m8("50 pods", "Pending", "bad"),
      focus: ["nsA", "nsB", "pool"],
      terminal: { suggest: ["kubectl get pods -n time-b"] },
      stage: {
        mode: "iso",
        entities: entidades8({ a: P_A4.map((p) => ({ ...p, status: "new" as Status })), b: [{ ...P_B2[0] }, { ...P_B2[1] }, { id: "api-b3", slot: "C", status: "bad", badge: badge("Pending", "bad"), ready: "0/1", podStatus: "Pending" }], pool: true, poolStatus: "warn", poolBadge: badge("CPU 100%", "bad") }),
        flows: [flow("pool", "web-a1", 2, { kind: "heavy" })],
      },
    },
    // 3
    {
      kind: "conceito",
      nav: "O namespace",
      title: "O namespace separa nomes, permissões e cotas",
      body: [
        "O namespace é a unidade de **três controles**: o **RBAC** (conceder um papel só dentro dele), a **quota** (o teto de consumo) e as **políticas** (Pod Security, NetworkPolicy). Também aparece no DNS: `api.time-a.svc.cluster.local`.",
        "Nem tudo tem namespace: `Node`, `PersistentVolume`, `Namespace`, `StorageClass` e `ClusterRole` são do cluster (`kubectl api-resources --namespaced=false`). Apagar um namespace apaga tudo dentro dele.",
      ],
      changes: ["Escopos de nome, RBAC e quota"],
      metrics: m8("namespace", "namespace", "ok"),
      focus: ["nsA", "nsB"],
      terminal: { suggest: ["kubectl api-resources --namespaced=false"], outputs: { "kubectl api-resources --namespaced=false": "NAME                SHORTNAMES   APIVERSION   NAMESPACED   KIND\ncomponentstatuses   cs           v1           false        ComponentStatus\nnamespaces          ns           v1           false        Namespace\nnodes               no           v1           false        Node\npersistentvolumes   pv           v1           false        PersistentVolume" } },
      stage: { mode: "iso", entities: entidades8({ a: P_A2, b: P_B2, pool: true }) },
    },
    // 4
    {
      kind: "solucao",
      nav: "ResourceQuota",
      title: "ResourceQuota: um teto por namespace",
      body: [
        "Um `ResourceQuota` define limites **agregados**: `requests.cpu`, `requests.memory`, `limits.memory` e contagens como `count/pods`. Aqui o `time-a` ganha 1 CPU, 1 Gi de memória pedida e no máximo 4 pods.",
        "A quota é conferida **na criação**, e olha o que foi **pedido** (requests e limits), não o uso real. Ela não derruba o que já existe.",
      ],
      changes: ["+ ResourceQuota em cada namespace", "time-a: 2 de 4 pods"],
      metrics: m8("2/4 pods", "2/4 pods", "ok"),
      focus: ["quotaA", "quotaB", "nsA"],
      terminal: { suggest: ["kubectl -n time-a describe quota cota"], outputs: { "kubectl -n time-a describe quota cota": DESC_QUOTA_HALF } },
      stage: { mode: "iso", entities: entidades8({ a: P_A2, b: P_B2, quota: true, quotaA: { meter: 50, badge: badge("pods 2/4", "info") }, quotaB: { meter: 50, badge: badge("pods 2/4", "info") } }) },
    },
    // 5
    {
      kind: "problema",
      nav: "Sem requests",
      title: "Pod sem requests é recusado",
      body: [
        "Há uma regra que surpreende: se o namespace tem quota de CPU ou memória, **todo pod precisa declarar** `requests` e `limits` desses recursos. Sem isso o API server não tem o que somar e responde `403`: `must specify limits.memory ... requests.cpu ... requests.memory`.",
        "O pod nem chega a existir: a recusa acontece no *admission*, antes do scheduler.",
      ],
      changes: ["+ tentativa de criar o pod web", "403: must specify requests"],
      metrics: m8("2/4 pods", "2/4 pods", "warn"),
      focus: ["web", "quotaA"],
      terminal: { suggest: ["kubectl -n time-a run web --image=nginx:alpine"], outputs: { "kubectl -n time-a run web --image=nginx:alpine": NO_REQ } },
      stage: {
        mode: "iso",
        entities: entidades8({ a: [...P_A2, { id: "web", slot: "C", status: "bad", badge: badge("403", "bad"), ready: "0/1", podStatus: "Forbidden" }], b: P_B2, quota: true, quotaA: { meter: 50, badge: badge("pods 2/4", "info") }, quotaB: { meter: 50, badge: badge("pods 2/4", "info") } }),
        flows: [flow("web", "quotaA", 1, { kind: "bad" })],
      },
    },
    // 6
    {
      kind: "solucao",
      nav: "LimitRange",
      title: "LimitRange preenche os valores que faltam",
      body: [
        "O `LimitRange` atua **por container**: preenche `defaultRequest` (o `requests` padrão) e `default` (o `limits` padrão) quando faltam, e valida `min` e `max`. Ele roda **antes** da quota, então o mesmo `kubectl run`, sem nenhum valor, passa a funcionar.",
        "O pod criado ganha `requests: 250m / 256Mi` e `limits: 500m / 512Mi`. Não é retroativo: pods que já existiam mantêm o que tinham.",
      ],
      callout: { kind: "bom-saber", text: "`default` é o limit padrão, e `defaultRequest` é o request padrão. Os nomes confundem." },
      changes: ["+ LimitRange com padrões", "+ pod web admitido", "uso: 3 de 4 pods"],
      metrics: m8("3/4 pods", "2/4 pods", "ok"),
      focus: ["lr", "web", "quotaA"],
      terminal: { suggest: ["kubectl -n time-a describe limitrange padroes", "kubectl -n time-a run web --image=nginx:alpine"], outputs: { "kubectl -n time-a describe limitrange padroes": DESC_LR, "kubectl -n time-a run web --image=nginx:alpine": "pod/web created" } },
      stage: {
        mode: "iso",
        entities: entidades8({ a: [...P_A2, { id: "web", slot: "C", status: "new" }], b: P_B2, quota: true, limitRange: true, quotaA: { meter: 75, badge: badge("pods 3/4", "info") }, quotaB: { meter: 50, badge: badge("pods 2/4", "info") } }),
        flows: [flow("lr", "web", 1, { kind: "data" })],
      },
    },
    // 7
    {
      kind: "problema",
      nav: "Estourou a cota",
      title: "Além do teto: 403 exceeded quota",
      body: [
        "O quarto pod cabe, o quinto não: `exceeded quota`, com o que foi pedido, o que já está em uso e o limite. Pode haver nodes vazios, e o pod é recusado do mesmo jeito, porque a quota é uma regra **administrativa**, não de capacidade.",
        "O time-b não é afetado: tem a sua própria quota e continua criando pods normalmente.",
      ],
      changes: ["time-a: 4 de 4 pods", "5º pod recusado", "time-b segue normal"],
      metrics: m8("4/4 pods", "2/4 pods", "bad"),
      focus: ["web-a4", "quotaA", "nsB"],
      terminal: { suggest: ["kubectl -n time-a run web5 --image=nginx:alpine", "kubectl -n time-a describe quota cota"], outputs: { "kubectl -n time-a run web5 --image=nginx:alpine": EXCEEDED, "kubectl -n time-a describe quota cota": DESC_QUOTA } },
      stage: {
        mode: "iso",
        entities: entidades8({ a: [...P_A4.slice(0, 3), { id: "web-a4", slot: "D", status: "hi" }], b: P_B2, quota: true, limitRange: true, quotaA: { meter: 100, badge: badge("pods 4/4", "bad") }, quotaB: { meter: 50, badge: badge("pods 2/4", "info") }, nsAStatus: "warn" }),
        flows: [flow("quotaA", "web-a4", 1, { kind: "bad" })],
      },
    },
    // 8
    {
      kind: "conceito",
      nav: "Deployment em 0/2",
      title: "O erro de quota de um Deployment aparece no ReplicaSet",
      body: [
        "Se você aplica um **Deployment** em um namespace com a cota esgotada, o `kubectl apply` **funciona**: o Deployment é aceito. É o ReplicaSet que não consegue criar os pods, e o sintoma é `READY 0/2` sem nenhum pod listado.",
        "O erro está nos **eventos do ReplicaSet** (`FailedCreate ... exceeded quota`), não nos do Deployment. Diagnóstico: `get deploy`, `describe rs`, `describe quota`.",
      ],
      callout: { kind: "atencao", text: "Quota esgotada não derruba o apply: o sintoma é 0/N e a causa está no ReplicaSet." },
      changes: ["+ Deployment api em 0/2", "ReplicaSet: FailedCreate"],
      metrics: m8("4/4 pods", "api 0/2", "bad"),
      focus: ["quotaA", "web-a4"],
      terminal: { suggest: ["kubectl -n time-a get deploy api", "kubectl -n time-a describe rs -l app=api"], outputs: { "kubectl -n time-a get deploy api": GET_DEPLOY8, "kubectl -n time-a describe rs -l app=api": "Events:\n  Type     Reason        Age   From                   Message\n  ----     ------        ----  ----                   -------\n  " + RS_EVENT } },
      stage: {
        mode: "iso",
        entities: entidades8({ a: P_A4, b: P_B2, quota: true, limitRange: true, quotaA: { meter: 100, badge: badge("pods 4/4", "bad") }, quotaB: { meter: 50, badge: badge("pods 2/4", "info") }, nsAStatus: "warn" }),
        flows: [flow("quotaA", "web-a3", 1, { kind: "bad" })],
      },
    },
    // 9
    {
      kind: "tradeoff",
      nav: "O que não isola",
      title: "O namespace não isola a rede nem os nodes",
      body: [
        "Mesmo com quotas, um pod do `time-a` fala com um pod do `time-b`: a rede do cluster é plana e **aberta por padrão**. Só uma **NetworkPolicy** (aula 34) restringe isso.",
        "E os dois times dividem os **mesmos nodes**, kernel e disco. O namespace é um escopo administrativo, não uma fronteira de segurança forte: multitenancy hostil exige mais camadas.",
      ],
      callout: { kind: "atencao", text: "Namespace + quota + RBAC + NetworkPolicy + Pod Security: cada um cobre uma parte." },
      changes: ["+ tráfego entre namespaces", "nodes compartilhados"],
      metrics: m8("4/4 pods", "2/4 pods", "warn"),
      focus: ["web-a1", "api-b1", "pool"],
      terminal: { suggest: ["kubectl get pods -A -o wide"] },
      stage: {
        mode: "iso",
        entities: entidades8({ a: P_A2, b: P_B2, pool: true, quota: true, quotaA: { meter: 50, badge: badge("pods 2/4", "info") }, quotaB: { meter: 50, badge: badge("pods 2/4", "info") } }),
        links: [link("pool", "nsA", { style: "dashed" }), link("pool", "nsB", { style: "dashed" })],
        flows: [flow("web-a1", "api-b1", 2, { kind: "data" })],
      },
    },
    // 10
    {
      kind: "resumo",
      nav: "Resumo",
      title: "O que você viu",
      body: [
        "O **namespace** separa nomes, RBAC e quotas. O **ResourceQuota** põe um teto por namespace (computação e contagem) e recusa a criação além dele com `403 exceeded quota`. O **LimitRange** preenche os padrões por container, e é o par da quota.",
        "Nada disso isola rede ou nodes: para isso, NetworkPolicy e outras camadas. E um Deployment num namespace com a cota esgotada fica em `0/N`, com o erro nos eventos do ReplicaSet.",
      ],
      metrics: m8("teto de 4 pods", "teto de 4 pods", "ok"),
      focus: ["quotaA", "quotaB", "lr"],
      terminal: { suggest: ["kubectl -n time-a describe quota cota"], outputs: { "kubectl -n time-a describe quota cota": DESC_QUOTA_HALF } },
      stage: { mode: "iso", entities: entidades8({ a: P_A2, b: P_B2, quota: true, limitRange: true, quotaA: { meter: 50, badge: badge("pods 2/4", "info") }, quotaB: { meter: 50, badge: badge("pods 2/4", "info") } }) },
    },
  ],
};
