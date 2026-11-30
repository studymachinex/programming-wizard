/**
 * Cenas do módulo "Arquitetura e primeiro cluster" da trilha Kubernetes, aulas 4 a 6 (isométricas, shell kubectl).
 * clusterLocalComKind: cluster-local-com-kind.
 * kubectlKubeconfigEApi: sequência, kubectl-kubeconfig-e-api.
 * etcdBackupERestore: etcd-backup-e-restore.
 */
import type { Badge, IsoEntity, Metric, SceneDef, SceneStep, SeqLane, SeqMessage, SeqNote, Status } from "../types";
import { box, flow, link, zone } from "../kit/common";
import { SLOT, at, node, nodeRow, pod, podRes } from "../kit/k8s";

type Tone4 = "ok" | "warn" | "bad" | "info";
const badge = (text: string, tone: Tone4): Badge => ({ text, tone });

// =====================================================================================
// Cena 4: cluster local com kind
// =====================================================================================

const SZ = 12;
/** Posição relativa ao canto de uma zona SZ x SZ: u = coluna da tela, v = linha (o centro é v = 12). */
const rel = (u: number, v: number): [number, number] => at(u, v);

type Q4 = {
  /** "host": containers do kind no Docker. "no": o interior do kind-control-plane. "cluster": três nodes. */
  vista: "host" | "no" | "cluster";
  nodes?: boolean;
  kubeadm?: boolean;
  pki?: boolean;
  estaticos?: boolean;
  join?: boolean;
  imagem?: boolean;
  pod?: { status?: Status; badge?: Badge; ready?: string; podStatus?: string };
  workerDead?: boolean;
  cpBadge?: Badge;
};

function entidades4(q: Q4): IsoEntity[] {
  const out: IsoEntity[] = [];
  if (q.vista === "host") {
    out.push(zone("h", 0, 0, SZ, SZ, { label: "Docker (host)", tone: "sky", dashed: true }));
    out.push(box("dockerd", ...rel(0, 7), "ship", "dockerd", { parent: "h", size: "sm", tone: "sky" }));
    out.push(box("voce", ...at(0, -6), "terminal", "kind create cluster", { size: "md", tone: "mana" }));
    if (q.nodes) {
      const s = "new" as Status;
      out.push(box("kcp", ...rel(-6, 13), "container", "kind-control-plane", { parent: "h", size: "sm", tone: "arcane", status: s }));
      out.push(box("kw1", ...rel(0, 13), "container", "kind-worker", { parent: "h", size: "sm", tone: "mana", status: s }));
      out.push(box("kw2", ...rel(6, 13), "container", "kind-worker2", { parent: "h", size: "sm", tone: "mana", status: s }));
    }
    return out;
  }
  if (q.vista === "no") {
    out.push(zone("n", 0, 0, SZ, SZ, { label: "kind-control-plane", tone: "arcane" }));
    out.push(box("systemd", ...rel(-4.8, 11), "cog", "systemd", { parent: "n", size: "sm", tone: "zinc" }));
    out.push(box("kubelet", ...rel(-1.6, 11), "cog", "kubelet", { parent: "n", size: "sm", tone: "rune" }));
    out.push(box("ctrd", ...rel(1.6, 11), "container", "containerd", { parent: "n", size: "sm", tone: "mana" }));
    if (q.kubeadm) out.push(box("kubeadm", ...rel(4.8, 11), "terminal", "kubeadm", { parent: "n", size: "sm", tone: "ember", status: "new" }));
    if (q.pki) {
      out.push(box("pki", ...rel(-3.2, 6), "key", "pki/", { parent: "n", size: "sm", tone: "ember", status: "new" }));
      out.push(box("manif", ...rel(3.2, 6), "folder", "manifests/", { parent: "n", size: "sm", tone: "violet", status: q.estaticos ? undefined : "new" }));
    }
    if (q.estaticos) {
      out.push(box("etcd", ...rel(-4.5, 16), "database", "etcd", { parent: "n", size: "sm", tone: "ember", status: "new" }));
      out.push(box("apisrv", ...rel(-1.5, 16), "cpu", "apiserver", { parent: "n", size: "sm", tone: "sky", status: "new" }));
      out.push(box("sched", ...rel(1.5, 16), "scale", "scheduler", { parent: "n", size: "sm", tone: "sky", status: "new" }));
      out.push(box("cm", ...rel(4.5, 16), "refresh", "controllers", { parent: "n", size: "sm", tone: "violet", status: "new" }));
    }
    return out;
  }
  // cluster: três nodes (kind-control-plane, kind-worker, kind-worker2)
  out.push(node("n1", "kind-control-plane", ...nodeRow(0), { tone: "arcane" }));
  out.push(node("n2", "kind-worker", ...nodeRow(1)));
  out.push(node("n3", "kind-worker2", ...nodeRow(2), { status: q.workerDead ? "dead" : undefined }));
  out.push(box("apisrv", ...pos("n1", "A"), "cpu", "apiserver", { parent: "n1", size: "sm", tone: "sky", badges: q.cpBadge ? [q.cpBadge] : undefined }));
  out.push(box("kl2", ...pos("n2", "A"), "cog", "kubelet", { parent: "n2", size: "sm", tone: "rune" }));
  out.push(box("kl3", ...pos("n3", "A"), "cog", "kubelet", { parent: "n3", size: "sm", tone: "rune", status: q.workerDead ? "dead" : undefined }));
  if (q.imagem) out.push(box("img", ...at(10.4, -9), "hard-drive", "loja-api:dev (host)", { size: "md", tone: "ember" }));
  if (q.pod) {
    const nodeName = "kind-worker";
    out.push(
      pod("api", "n2", "B", "api", podRes("api-6d5f7c9b8-x2k9p", "10.244.1.7", nodeName, { status: q.pod.podStatus ?? "Running", ready: q.pod.ready ?? "1/1", age: "30s" }), {
        status: q.pod.status,
        badges: q.pod.badge ? [q.pod.badge] : undefined,
      }),
    );
  }
  return out;
}

function pos(_n: string, slot: "A" | "B"): [number, number] {
  return [SLOT[slot][0], SLOT[slot][1]];
}

const m4 = (a: string, b: string, tone?: Metric["tone"]): Metric[] => [
  { id: "a", label: "Em foco", value: a },
  { id: "b", label: "Detalhe", value: b, tone },
];

const KIND_CREATE = "kind create cluster --name estudo --config kind.yaml";
const DOCKER_PS = "docker ps --format '{{.Names}}'";
const KUBECTL_NODES = "kubectl get nodes";
const NODES4 = ["NAME                  STATUS   ROLES           AGE   VERSION", "estudo-control-plane   Ready    control-plane   62s   v1.34.1", "estudo-worker         Ready    <none>          42s   v1.34.1", "estudo-worker2        Ready    <none>          42s   v1.34.1"].join("\n");
const LS_MANIF = "docker exec estudo-control-plane ls /etc/kubernetes/manifests";
const LS_PKI = "docker exec estudo-control-plane ls /etc/kubernetes/pki";
const KUBE_SYSTEM = [
  "NAME                                          READY   STATUS    RESTARTS   AGE",
  "coredns-7896679cc-4kx2d                       1/1     Running   0          80s",
  "etcd-estudo-control-plane                      1/1     Running   0          88s",
  "kube-apiserver-estudo-control-plane            1/1     Running   0          88s",
  "kube-controller-manager-estudo-control-plane   1/1     Running   0          88s",
  "kube-proxy-5j7cw                               1/1     Running   0          80s",
  "kube-scheduler-estudo-control-plane            1/1     Running   0          88s",
].join("\n");
const LOAD = "kind load docker-image loja-api:dev --name estudo";
const PULL_ERR = [
  "Events:",
  "  Type     Reason     Age   From               Message",
  "  ----     ------     ----  ----               -------",
  "  Normal   Scheduled  18s   default-scheduler  Successfully assigned default/api-6d5f7c9b8-x2k9p to estudo-worker",
  '  Normal   Pulling    5s    kubelet            Pulling image "loja-api:dev"',
  '  Warning  Failed     4s    kubelet            Failed to pull image "loja-api:dev": failed to resolve reference "docker.io/library/loja-api:dev": pull access denied, repository does not exist or may require authorization',
  "  Warning  Failed     4s    kubelet            Error: ErrImagePull",
].join("\n");

export const clusterLocalComKind: SceneDef = {
  title: "Cluster local com kind e o que o kubeadm faz",
  summary: "Nós que são containers Docker, o interior do kind-control-plane (systemd, containerd, kubelet), as fases do kubeadm com certificados e pods estáticos, o join dos workers e o problema da imagem que só existe no Docker do host.",
  shell: "kubectl",
  goals: [
    { text: "Ver que cada node do kind é um container", step: 2 },
    { text: "Entender o que o kubeadm gera: pki, kubeconfigs e manifestos", step: 4 },
    { text: "Ver o control plane subir como pods estáticos", step: 5 },
    { text: "Carregar uma imagem local no cluster", step: 8 },
  ],
  steps: [
    // 1
    {
      kind: "contexto",
      nav: "Cluster local",
      title: "Estudar Kubernetes pede um cluster de verdade",
      body: [
        "Montar 3 máquinas com certificados e rede só para estudar é caro. O Docker Desktop traz um cluster de um nó, mas esconde como o cluster se forma.",
        "O **kind** (*Kubernetes in Docker*) cria um cluster completo, com control plane e workers, usando só o Docker que você já tem. É muito usado em CI: um cluster descartável por pipeline.",
      ],
      metrics: m4("Docker", "sem nós ainda"),
      focus: ["h", "voce"],
      terminal: { suggest: [DOCKER_PS], outputs: { [DOCKER_PS]: "" } },
      stage: { mode: "iso", entities: entidades4({ vista: "host" }), links: [link("voce", "dockerd", { style: "dashed", tone: "mana" })] },
    },
    // 2
    {
      kind: "solucao",
      nav: "Nós em containers",
      title: "Cada node é um container Docker",
      body: [
        "`kind create cluster` baixa a imagem `kindest/node` e inicia **um container por node**: um control plane e dois workers. Cada container é privilegiado e se comporta como uma mini-máquina, com systemd, containerd e kubelet.",
        "Os pods ficam em containers **dentro** desses containers, todos no mesmo kernel do host. O API server é publicado em `127.0.0.1` e o kubeconfig ganha o contexto `kind-estudo`.",
      ],
      cmd: KIND_CREATE,
      changes: ["+ 3 containers kindest/node", "+ contexto kind-estudo no kubeconfig"],
      metrics: m4("3 nodes", "3 containers", "ok"),
      focus: ["kcp", "kw1", "kw2"],
      terminal: { suggest: [KIND_CREATE, DOCKER_PS, KUBECTL_NODES], outputs: { [KIND_CREATE]: 'Creating cluster "estudo" ...\n ✓ Ensuring node image (kindest/node)\n ✓ Preparing nodes 📦 📦 📦\n ✓ Writing configuration 📜\n ✓ Starting control-plane 🕹️\n ✓ Installing CNI 🔌\n ✓ Joining worker nodes 🚜\nSet kubectl context to "kind-estudo"', [DOCKER_PS]: "estudo-worker2\nestudo-worker\nestudo-control-plane", [KUBECTL_NODES]: NODES4 } },
      stage: { mode: "iso", entities: entidades4({ vista: "host", nodes: true }), links: [link("dockerd", "kcp", { tone: "sky" }), link("dockerd", "kw1", { tone: "sky" }), link("dockerd", "kw2", { tone: "sky" })] },
    },
    // 3
    {
      kind: "conceito",
      nav: "Dentro do node",
      title: "Por dentro de um node: systemd, containerd e kubelet",
      body: [
        "Entrando no `kind-control-plane` (`docker exec`), o processo 1 é o **systemd**, que mantém o **containerd** e o **kubelet** como serviços, como em uma VM. O kubelet usa o containerd pela CRI, exatamente como num servidor real.",
        "A imagem já traz os binários e as imagens do control plane embutidos, então o cluster sobe sem internet. Quem forma o cluster é o **kubeadm**, o assunto dos próximos passos.",
      ],
      changes: ["Visão de dentro do container do node"],
      metrics: m4("kind-control-plane", "systemd, containerd, kubelet"),
      focus: ["systemd", "kubelet", "ctrd"],
      terminal: { suggest: ["docker exec estudo-control-plane crictl ps"], outputs: { "docker exec estudo-control-plane crictl ps": "CONTAINER      IMAGE          CREATED        STATE     NAME                      POD ID         POD\n4d1a8c7e2b90   2f6c9a1d3e78   2 minutes ago  Running   kube-apiserver            9a3c1e5b7d20   kube-apiserver-estudo-control-plane\n8b2e4f6a0c13   5e7a9c1b3d46   2 minutes ago  Running   etcd                      1c4e6a8b0d22   etcd-estudo-control-plane" } },
      stage: { mode: "iso", entities: entidades4({ vista: "no" }), links: [link("systemd", "kubelet", { style: "dashed" }), link("systemd", "ctrd", { style: "dashed" }), link("kubelet", "ctrd", { tone: "rune" })] },
    },
    // 4
    {
      kind: "conceito",
      nav: "kubeadm init",
      title: "O kubeadm init gera certificados e manifestos",
      body: [
        "O `kubeadm init` roda em **fases**. Depois do preflight, cria uma CA e os certificados em `/etc/kubernetes/pki` (apiserver, etcd, clientes do kubelet), os kubeconfigs (`admin.conf`, `kubelet.conf`...) e escreve os manifestos do control plane em `/etc/kubernetes/manifests`.",
        "Os certificados dos componentes valem **1 ano** e a CA, 10. Sem renovar (um upgrade renova), o control plane para quando o prazo acaba: API server, scheduler e controller-manager passam a usar certificados vencidos (o certificado de cliente do kubelet, esse, se renova sozinho).",
      ],
      callout: { kind: "atencao", text: "`kubeadm certs check-expiration` mostra os prazos. Um cluster esquecido por um ano para de funcionar." },
      changes: ["+ kubeadm", "+ /etc/kubernetes/pki", "+ /etc/kubernetes/manifests"],
      metrics: m4("kubeadm init", "pki e manifests", "ok"),
      focus: ["kubeadm", "pki", "manif"],
      terminal: { suggest: [LS_PKI, LS_MANIF], outputs: { [LS_PKI]: "apiserver-etcd-client.crt\napiserver-etcd-client.key\napiserver-kubelet-client.crt\napiserver-kubelet-client.key\napiserver.crt\napiserver.key\nca.crt\nca.key\netcd\nfront-proxy-ca.crt\nfront-proxy-ca.key\nfront-proxy-client.crt\nfront-proxy-client.key\nsa.key\nsa.pub", [LS_MANIF]: "etcd.yaml\nkube-apiserver.yaml\nkube-controller-manager.yaml\nkube-scheduler.yaml" } },
      stage: { mode: "iso", entities: entidades4({ vista: "no", kubeadm: true, pki: true }), links: [link("kubeadm", "pki", { tone: "ember" }), link("kubeadm", "manif", { tone: "ember" })] },
    },
    // 5
    {
      kind: "conceito",
      nav: "Pods estáticos",
      title: "O kubelet sobe o control plane a partir dos arquivos",
      body: [
        "O API server ainda não existe, então ninguém pode dizer ao kubelet quais pods rodar. A saída: o kubelet **lê o diretório de manifestos** e inicia esses pods por conta própria, os **pods estáticos**: `etcd`, `kube-apiserver`, `scheduler` e `controller-manager`.",
        "Quando o API server sobe, o kubelet cria um **mirror pod** de cada um, só para você enxergá-los (`etcd-estudo-control-plane`). Apagá-los pelo `kubectl` não derruba nada; para mudar, edite o arquivo.",
      ],
      changes: ["+ etcd, apiserver, scheduler e controllers", "O kubelet lê o diretório de manifestos"],
      metrics: m4("pods estáticos", "4 componentes", "ok"),
      focus: ["manif", "kubelet", "etcd", "apisrv"],
      terminal: { suggest: ["kubectl -n kube-system get pods"], outputs: { "kubectl -n kube-system get pods": KUBE_SYSTEM } },
      stage: {
        mode: "iso",
        entities: entidades4({ vista: "no", kubeadm: true, pki: true, estaticos: true }),
        links: [link("manif", "kubelet", { tone: "violet" }), link("kubelet", "etcd", { tone: "rune", style: "dashed" }), link("kubelet", "apisrv", { tone: "rune", style: "dashed" }), link("kubelet", "sched", { tone: "rune", style: "dashed" }), link("kubelet", "cm", { tone: "rune", style: "dashed" })],
      },
    },
    // 6
    {
      kind: "conceito",
      nav: "kubeadm join",
      title: "Os workers entram com um token e o hash da CA",
      body: [
        "Cada worker roda `kubeadm join <endereço>:6443 --token ... --discovery-token-ca-cert-hash sha256:...`. O **token** prova que o node foi autorizado a entrar; o **hash da CA** impede que ele confie em um API server falso.",
        "Depois do join, o kubelet do worker recebe um certificado próprio e passa a renovar a Lease do node. O kind ainda instala o CNI (`kindnet`), CoreDNS e kube-proxy.",
      ],
      changes: ["+ kubelet nos workers", "workers autenticados no control plane"],
      metrics: m4("3 nodes", "workers Ready", "ok"),
      focus: ["apisrv", "kl2", "kl3"],
      terminal: { suggest: [KUBECTL_NODES], outputs: { [KUBECTL_NODES]: NODES4 } },
      stage: {
        mode: "iso",
        entities: entidades4({ vista: "cluster", cpBadge: badge("token + hash da CA", "info") }),
        links: [link("kl2", "apisrv", { tone: "rune" }), link("kl3", "apisrv", { tone: "rune" })],
        flows: [flow("kl2", "apisrv", 2, { kind: "data" }), flow("kl3", "apisrv", 2, { kind: "data" })],
      },
    },
    // 7
    {
      kind: "problema",
      nav: "ErrImagePull",
      title: "A imagem existe no host, mas o node não a enxerga",
      body: [
        "Você construiu `loja-api:dev` com `docker build` e criou um Deployment. O pod fica em `ErrImagePull`. A imagem está no `docker images` do host, mas cada node tem o **seu próprio containerd**, com armazenamento separado.",
        "Sem registry com essa imagem, o kubelet tenta o `docker.io/library/loja-api:dev` e falha. Rodar `docker build` no host não afeta o cluster.",
      ],
      changes: ["+ pod api em ErrImagePull", "A imagem só existe no Docker do host"],
      metrics: m4("api", "ErrImagePull", "bad"),
      focus: ["img", "api", "n2"],
      terminal: { suggest: ["kubectl get pods", "kubectl describe pod api-6d5f7c9b8-x2k9p"], outputs: { "kubectl describe pod api-6d5f7c9b8-x2k9p": PULL_ERR } },
      stage: {
        mode: "iso",
        entities: entidades4({ vista: "cluster", imagem: true, pod: { status: "bad", badge: badge("ErrImagePull", "bad"), ready: "0/1", podStatus: "ErrImagePull" } }),
        links: [link("img", "n2", { style: "dashed", tone: "rose" })],
        flows: [flow("img", "api", 1, { kind: "bad" })],
      },
    },
    // 8
    {
      kind: "solucao",
      nav: "kind load",
      title: "kind load docker-image copia a imagem para os nodes",
      body: [
        "`kind load docker-image loja-api:dev` exporta a imagem do Docker do host e a **importa no containerd de cada node**. O pod, que tentava de novo com backoff, encontra a imagem e passa a `Running`.",
        "Use uma tag explícita (`:dev`): com `:latest`, o `imagePullPolicy` padrão é `Always` e o kubelet vai tentar baixar de um registry de qualquer jeito. Outra saída é um registry local ligado ao cluster.",
      ],
      callout: { kind: "bom-saber", text: "Com tag diferente de latest, o imagePullPolicy padrão é IfNotPresent: o kubelet usa a imagem que já está no node." },
      cmd: LOAD,
      changes: ["+ imagem carregada em cada node", "api passa a Running"],
      metrics: m4("api", "Running", "ok"),
      focus: ["img", "api", "n2"],
      terminal: { suggest: [LOAD, "kubectl get pods"], outputs: { [LOAD]: 'Image: "loja-api:dev" with ID "sha256:5e7a9c1b3d46f2e80a1c9b7d4e6f3a2b" not yet present on node "estudo-worker", loading...\nImage: "loja-api:dev" with ID "sha256:5e7a9c1b3d46f2e80a1c9b7d4e6f3a2b" not yet present on node "estudo-worker2", loading...' } },
      stage: {
        mode: "iso",
        entities: entidades4({ vista: "cluster", imagem: true, pod: { status: "new" } }),
        links: [link("img", "n2", { tone: "ember" }), link("img", "n3", { tone: "ember" })],
        flows: [flow("img", "api", 2, { kind: "data" })],
      },
    },
    // 9
    {
      kind: "tradeoff",
      nav: "Falhas e limites",
      title: "Ótimo para experimentar falhas, ruim para produção",
      body: [
        "`docker stop estudo-worker2` simula a queda de um node: o control plane o marca `NotReady` e os pods são reagendados, algo que você jamais faria em um cluster real. `kind delete cluster` apaga tudo em segundos.",
        "Mas é um só host: se o Docker cair, o \"cluster\" inteiro cai, não há discos de verdade nem alta disponibilidade. Em produção, o `kubeadm` roda em máquinas, com 3 ou 5 control planes atrás de um balanceador, ou você usa um serviço gerenciado.",
      ],
      callout: { kind: "atencao", text: "Confira `kubectl config current-context` antes de aplicar: o kind troca o contexto atual ao criar o cluster." },
      changes: ["kind-worker2 parado", "O resto do cluster continua"],
      metrics: m4("kind-worker2", "NotReady", "warn"),
      focus: ["n3", "kl3"],
      terminal: { suggest: ["docker stop estudo-worker2", KUBECTL_NODES], outputs: { "docker stop estudo-worker2": "estudo-worker2", [KUBECTL_NODES]: NODES4.replace("estudo-worker2        Ready    <none>          42s", "estudo-worker2        NotReady <none>          9m") } },
      stage: { mode: "iso", entities: entidades4({ vista: "cluster", workerDead: true, pod: {} }), links: [link("kl2", "apisrv", { tone: "rune" })] },
    },
    // 10
    {
      kind: "resumo",
      nav: "Resumo",
      title: "O que você viu",
      body: [
        "O **kind** cria um cluster com **um container Docker por node**, cada um com systemd, containerd e kubelet. O **kubeadm** gera os certificados em `/etc/kubernetes/pki`, escreve os manifestos do control plane e o kubelet os sobe como **pods estáticos**.",
        "Os workers entram com **token e hash da CA**. Imagens locais precisam de `kind load docker-image`. É a mesma estrutura de um cluster `kubeadm` de produção, só que em containers.",
      ],
      metrics: m4("kind", "3 containers, 1 host", "ok"),
      focus: ["n1", "n2", "n3"],
      terminal: { suggest: [KUBECTL_NODES], outputs: { [KUBECTL_NODES]: NODES4 } },
      stage: { mode: "iso", entities: entidades4({ vista: "cluster", pod: {} }), links: [link("kl2", "apisrv", { tone: "rune" }), link("kl3", "apisrv", { tone: "rune" })] },
    },
  ],
};

// =====================================================================================
// Cena 5: kubectl, kubeconfig e a API REST (sequência)
// =====================================================================================

const msg = (id: string, from: string, to: string, at: number, label: string, o: Partial<SeqMessage> = {}): SeqMessage => ({ id, from, to, at, label, ...o });
const nota = (lane: string, at: number, text: string, tone: Tone4 = "info"): SeqNote => ({ lane, at, text, tone });
const st = (text: string, tone?: Tone4) => ({ text, tone });

const LANES5: SeqLane[] = [
  { id: "cli", label: "kubectl", icon: "terminal", tone: "mana" },
  { id: "cfg", label: "kubeconfig", icon: "file-text", tone: "ember" },
  { id: "api", label: "API server", icon: "cpu", tone: "arcane" },
  { id: "rbac", label: "RBAC", icon: "shield", tone: "rose" },
  { id: "etcd", label: "etcd", icon: "database", tone: "violet" },
];
type SeqStage = Extract<SceneStep["stage"], { mode: "sequence" }>;
const s5 = (messages: SeqMessage[], o: Partial<SeqStage> = {}): SceneStep["stage"] => ({ mode: "sequence", lanes: LANES5, messages, ...o });
const m5 = (a: string, b: string, tone?: Metric["tone"]): Metric[] => [
  { id: "a", label: "Etapa", value: a },
  { id: "b", label: "Resultado", value: b, tone },
];

const GET_CTX = "kubectl config get-contexts";
const GET_CTX_OUT = ["CURRENT   NAME         CLUSTER      AUTHINFO     NAMESPACE", "*         kind-estudo  kind-estudo  kind-estudo  pedidos", "          prod-sa-east prod         prod-admin"].join("\n");
const V8 = "kubectl get ns default -v=8";
const V8_OUT = [
  'I1130 12:38:48.264116   34308 loader.go:405] Config loaded from file:  /home/dev/.kube/config',
  'I1130 12:38:48.305812   34308 round_trippers.go:527] "Request" verb="GET" url="https://127.0.0.1:6551/api/v1/namespaces/default" headers=<',
  "\tAccept: application/json;as=Table;v=v1;g=meta.k8s.io,application/json;as=Table;v=v1beta1;g=meta.k8s.io,application/json",
  "\tUser-Agent: kubectl1.35.3/v1.35.3 (linux/amd64) kubernetes/6c1cd99",
  " >",
  'I1130 12:38:48.318215   34308 round_trippers.go:632] "Response" status="200 OK" headers=<',
  "\tContent-Type: application/json",
  "\tCache-Control: no-cache, private",
  " > milliseconds=12",
  "NAME      STATUS   AGE",
  "default   Active   52s",
].join("\n");
const WHOAMI = ["ATTRIBUTE   VALUE", "Username    system:serviceaccount:default:leitor", "Groups      [system:serviceaccounts system:serviceaccounts:default system:authenticated]"].join("\n");
const FORBIDDEN = 'Error from server (Forbidden): secrets is forbidden: User "system:serviceaccount:default:leitor" cannot list resource "secrets" in API group "" in the namespace "default"';
const API_RES = [
  "NAME                  SHORTNAMES   APIVERSION   NAMESPACED   KIND                 VERBS",
  "controllerrevisions                apps/v1      true         ControllerRevision   create,delete,deletecollection,get,list,patch,update,watch",
  "daemonsets            ds           apps/v1      true         DaemonSet            create,delete,deletecollection,get,list,patch,update,watch",
  "deployments           deploy       apps/v1      true         Deployment           create,delete,deletecollection,get,list,patch,update,watch",
  "replicasets           rs           apps/v1      true         ReplicaSet           create,delete,deletecollection,get,list,patch,update,watch",
  "statefulsets          sts          apps/v1      true         StatefulSet          create,delete,deletecollection,get,list,patch,update,watch",
].join("\n");

export const kubectlKubeconfigEApi: SceneDef = {
  title: "kubectl, kubeconfig e a API REST",
  summary: "O caminho de um kubectl get pods: o contexto do kubeconfig, a requisição HTTP, a autenticação, o RBAC, os erros 401 e 403, o -v=8 mostrando o HTTP e o mesmo pedido feito por um cliente Java.",
  shell: "kubectl",
  goals: [
    { text: "Ler clusters, users e contexts do kubeconfig", step: 2 },
    { text: "Ver a requisição HTTP que o kubectl envia", step: 3 },
    { text: "Distinguir 401 (identidade) de 403 (permissão)", step: 6 },
    { text: "Ver o mesmo pedido feito por um cliente Java", step: 9 },
  ],
  steps: [
    // 1
    {
      kind: "contexto",
      nav: "O comando",
      title: "kubectl get pods é só uma requisição HTTP",
      body: [
        "Você roda `kubectl get pods`. O `kubectl` não tem poderes especiais: é um **cliente HTTP** da API do cluster. Antes de enviar qualquer coisa, ele precisa descobrir **para onde** ir e **como** se identificar.",
        "Essa informação está no kubeconfig. Quase todo \"Forbidden\" ou \"apliquei no cluster errado\" nasce entre estas duas pontas, e não no comando.",
      ],
      metrics: m5("Entrada", "kubectl get pods"),
      terminal: { suggest: ["kubectl get pods"], outputs: { "kubectl get pods": "NAME                   READY   STATUS    RESTARTS   AGE\nweb-6d689fbfdf-8l7f9   1/1     Running   0          21s" } },
      stage: s5([msg("c1", "cli", "cfg", 0, "qual cluster, usuário e namespace?", { tone: "ctrl" })], { laneState: { cli: st("get pods", "info") } }),
    },
    // 2
    {
      kind: "conceito",
      nav: "kubeconfig",
      title: "Cluster, usuário e contexto",
      body: [
        "O kubeconfig (`~/.kube/config`, ou a variável `KUBECONFIG`) tem três listas: **clusters** (endereço do API server e a CA), **users** (certificado, token ou um plugin que gera tokens) e **contexts** (um cluster, um usuário e um namespace padrão). O `current-context` diz qual vale agora.",
        "Aqui o contexto é `kind-estudo`, com namespace `pedidos`. Trocar de contexto troca cluster, identidade e namespace de uma vez, e é por isso que errar o contexto é perigoso.",
      ],
      callout: { kind: "atencao", text: "Um kubeconfig com certificado de administrador é uma credencial de root do cluster. Trate como senha." },
      changes: ["+ contexto kind-estudo", "namespace padrão: pedidos"],
      metrics: m5("Contexto", "kind-estudo", "ok"),
      terminal: { suggest: [GET_CTX, "kubectl config current-context"], outputs: { [GET_CTX]: GET_CTX_OUT, "kubectl config current-context": "kind-estudo" } },
      stage: s5(
        [msg("c1", "cli", "cfg", 0, "qual cluster, usuário e namespace?", { tone: "ctrl" }), msg("c2", "cfg", "cli", 2, "contexto kind-estudo", { tone: "ok", detail: "https://127.0.0.1:6551 · user kind-estudo · ns pedidos" })],
        { notes: [nota("cfg", 4, "clusters, users e contexts")], laneState: { cfg: st("~/.kube/config", "info") } },
      ),
    },
    // 3
    {
      kind: "conceito",
      nav: "A requisição",
      title: "O kubectl monta a URL REST",
      body: [
        "Agora o `kubectl` abre uma conexão TLS (confiando na CA do kubeconfig) e envia `GET /api/v1/namespaces/pedidos/pods`. Pods ficam no grupo **núcleo**, sob `/api/v1`; Deployments ficam em `/apis/apps/v1`.",
        "O cabeçalho `Accept` pede o resultado como uma **Table**: as colunas do `get` vêm montadas pelo servidor, não pelo `kubectl`.",
      ],
      changes: ["+ GET /api/v1/namespaces/pedidos/pods", "TLS validado com a CA do kubeconfig"],
      metrics: m5("Requisição", "GET /api/v1/.../pods"),
      terminal: { suggest: [V8], outputs: { [V8]: V8_OUT } },
      stage: s5(
        [
          msg("c1", "cli", "cfg", 0, "qual cluster, usuário e namespace?", { tone: "ctrl" }),
          msg("c2", "cfg", "cli", 2, "contexto kind-estudo", { tone: "ok" }),
          msg("c3", "cli", "api", 4, "GET /api/v1/namespaces/pedidos/pods", { tone: "ctrl", detail: "Accept: application/json;as=Table" }),
        ],
        { laneState: { api: st("recebe", "info") } },
      ),
    },
    // 4
    {
      kind: "conceito",
      nav: "Quem e o quê",
      title: "O API server autentica e autoriza antes de ler",
      body: [
        "O API server primeiro descobre **quem** é você (certificado de cliente, token ou OIDC) e só então pergunta ao **RBAC** se essa identidade pode fazer `list` em `pods` no namespace `pedidos`. Com o sim, lê do etcd e devolve `200`.",
        "`kubectl auth whoami` mostra a identidade que a API enxerga, e `kubectl auth can-i list pods -n pedidos` pergunta ao RBAC sem executar nada.",
      ],
      changes: ["+ autenticação", "+ RBAC: permitido", "+ leitura no etcd", "+ 200 OK"],
      metrics: m5("Autorizado", "200 OK", "ok"),
      terminal: { suggest: ["kubectl auth whoami", "kubectl auth can-i list pods -n pedidos"], outputs: { "kubectl auth whoami": WHOAMI, "kubectl auth can-i list pods -n pedidos": "yes" } },
      stage: s5(
        [
          msg("c3", "cli", "api", 0, "GET /api/v1/namespaces/pedidos/pods", { tone: "ctrl" }),
          msg("a1", "api", "rbac", 3, "pode list pods em pedidos?", { tone: "ctrl" }),
          msg("a2", "rbac", "api", 5, "permitido", { tone: "ok" }),
          msg("a3", "api", "etcd", 7, "lê os pods", { tone: "data" }),
          msg("a4", "api", "cli", 9, "200 OK", { tone: "ok" }),
        ],
        { notes: [nota("api", 1, "quem é você? (autenticação)")], laneState: { api: st("autentica", "info") } },
      ),
    },
    // 5
    {
      kind: "problema",
      nav: "401",
      title: "401 Unauthorized: o servidor não sabe quem você é",
      body: [
        "Um token vencido, um kubeconfig de outro cluster ou um certificado que a CA não reconhece: a **autenticação** falha e o API server devolve `401 Unauthorized`, antes de consultar o RBAC.",
        "O remédio é de identidade: renovar o token, refazer o login do provedor (`aws eks update-kubeconfig`, `gcloud container clusters get-credentials`) ou apontar para o kubeconfig certo.",
      ],
      metrics: m5("Autenticação", "401", "bad"),
      terminal: { suggest: ["kubectl auth whoami"], outputs: { "kubectl auth whoami": "error: You must be logged in to the server (Unauthorized)" } },
      stage: s5(
        [
          msg("c3", "cli", "api", 0, "GET /api/v1/namespaces/pedidos/pods", { tone: "ctrl", detail: "Authorization: Bearer (vencido)" }),
          msg("e1", "api", "cli", 3, "401 Unauthorized", { tone: "bad" }),
        ],
        { notes: [nota("rbac", 4, "nem foi consultado", "warn"), nota("cli", 4, "token vencido", "bad")], laneState: { api: st("não autentica", "bad") } },
      ),
    },
    // 6
    {
      kind: "problema",
      nav: "403",
      title: "403 Forbidden: sabe quem você é, mas não deixa",
      body: [
        "Aqui a identidade é válida (`leitor`), mas o RBAC nega: ela não tem permissão de `list` em `secrets`. O API server devolve `403 Forbidden`, e a mensagem diz o que faltou: usuário, verbo, recurso, grupo e namespace.",
        "O remédio é de permissão: um Role e um RoleBinding (aula 35). Dar `cluster-admin` \"para funcionar\" resolve o sintoma e cria um problema maior.",
      ],
      callout: { kind: "chave", text: "401 é identidade (autenticação). 403 é permissão (RBAC). Cada um tem seu remédio." },
      changes: ["+ RBAC nega", "+ 403 Forbidden"],
      metrics: m5("Autorização", "403", "bad"),
      terminal: { suggest: ["kubectl --as=system:serviceaccount:default:leitor get secrets"], outputs: { "kubectl --as=system:serviceaccount:default:leitor get secrets": FORBIDDEN } },
      stage: s5(
        [
          msg("c3", "cli", "api", 0, "GET /api/v1/namespaces/pedidos/secrets", { tone: "ctrl" }),
          msg("a1", "api", "rbac", 2, "pode list secrets?", { tone: "ctrl" }),
          msg("a2", "rbac", "api", 4, "negado", { tone: "bad" }),
          msg("e1", "api", "cli", 6, "403 Forbidden", { tone: "bad" }),
        ],
        { notes: [nota("cli", 7, "cannot list resource secrets", "bad")], laneState: { rbac: st("nega", "bad") } },
      ),
    },
    // 7
    {
      kind: "conceito",
      nav: "kubectl -v=8",
      title: "-v mostra o HTTP de qualquer comando",
      body: [
        "O melhor depurador do `kubectl` é a verbosidade: `-v=6` imprime cada requisição com o status; `-v=8` mostra também cabeçalhos e corpo. Num `kubectl get deploy web -n time-b`, a requisição é `GET /apis/apps/v1/namespaces/time-b/deployments/web`.",
        "Cada verbo do `kubectl` corresponde a um verbo HTTP, e os mesmos nomes aparecem no RBAC: `get`, `list`, `watch`, `create`, `update`, `patch`, `delete`.",
      ],
      changes: ["+ GET /apis/apps/v1/.../deployments/web", "+ verbos HTTP e do RBAC"],
      metrics: m5("Depuração", "-v=8", "ok"),
      cmd: V8,
      terminal: { suggest: [V8], outputs: { [V8]: V8_OUT } },
      stage: s5(
        [
          msg("v1", "cli", "api", 0, "GET /apis/apps/v1/.../deployments/web", { tone: "ctrl" }),
          msg("v2", "api", "cli", 2, "200 OK", { tone: "ok" }),
        ],
        { notes: [nota("cli", 3, "-v=6: uma linha por requisição"), nota("cli", 5, "-v=8: cabeçalhos e corpo")] },
      ),
    },
    // 8
    {
      kind: "conceito",
      nav: "Grupos de API",
      title: "A API se descreve: grupos, versões e verbos",
      body: [
        "`/api/v1` é o grupo núcleo (pods, services, namespaces, nodes); os demais ficam em `/apis/<grupo>/<versão>` (`apps/v1`, `batch/v1`, `networking.k8s.io/v1`). Os CRDs entram do mesmo jeito.",
        "`kubectl api-resources` lista tipos, grupos, se são por namespace e os verbos aceitos; `kubectl explain` documenta os campos. Os dois leem o **discovery** do próprio servidor.",
      ],
      changes: ["+ GET /apis (discovery)", "+ lista de recursos e verbos"],
      metrics: m5("Discovery", "grupos e verbos"),
      terminal: { suggest: ["kubectl api-resources --api-group=apps -o wide", "kubectl get --raw /api"], outputs: { "kubectl api-resources --api-group=apps -o wide": API_RES, "kubectl get --raw /api": '{"kind":"APIVersions","versions":["v1"],"serverAddressByClientCIDRs":[{"clientCIDR":"0.0.0.0/0","serverAddress":"172.17.0.2:6443"}]}' } },
      stage: s5(
        [
          msg("d1", "cli", "api", 0, "GET /api e GET /apis", { tone: "ctrl" }),
          msg("d2", "api", "cli", 2, "grupos, versões, recursos e verbos", { tone: "ok" }),
        ],
        { notes: [nota("api", 3, "/api/v1: núcleo"), nota("api", 5, "/apis/apps/v1: Deployments")] },
      ),
    },
    // 9
    {
      kind: "solucao",
      nav: "Cliente Java",
      title: "Um programa Java faz a mesma requisição",
      body: [
        "O `HttpClient` do JDK monta o mesmo `GET /api/v1/namespaces` com um cabeçalho `Authorization: Bearer <token>` e um `SSLContext` que confia só na **CA do cluster**, o equivalente do `certificate-authority-data`.",
        "Dentro de um pod, o endereço é `https://kubernetes.default.svc` e o token e a CA ficam em `/var/run/secrets/kubernetes.io/serviceaccount/`. Num teste real, um token válido devolveu `HTTP 200` e um inválido, `HTTP 401`.",
      ],
      callout: { kind: "atencao", text: "Nunca desligue a verificação de TLS para \"fazer funcionar\": aponte a CA correta." },
      changes: ["O cliente passa a ser um programa Java", "Token e CA em vez do kubeconfig"],
      metrics: m5("Cliente", "HttpClient", "ok"),
      terminal: { suggest: ["kubectl create token leitor"], outputs: { "kubectl create token leitor": "eyJhbGciOiJSUzI1NiIsImtpZCI6IjR2... (token de vida curta)" } },
      stage: s5(
        [
          msg("j1", "cli", "api", 0, "GET /api/v1/namespaces", { tone: "ctrl", detail: "Bearer token · TLS com a CA do cluster" }),
          msg("j2", "api", "rbac", 3, "pode list namespaces?", { tone: "ctrl" }),
          msg("j3", "rbac", "api", 5, "permitido (papel view)", { tone: "ok" }),
          msg("j4", "api", "cli", 7, "HTTP 200", { tone: "ok" }),
        ],
        { laneState: { cli: st("app Java", "info") } },
      ),
    },
    // 10
    {
      kind: "resumo",
      nav: "Resumo",
      title: "O que você viu",
      body: [
        "O kubeconfig diz **onde** (cluster), **quem** (usuário) e **em qual namespace** (contexto). O `kubectl` converte cada comando em uma requisição REST; o API server autentica (401 se falhar), autoriza pelo RBAC (403 se negar) e lê o etcd.",
        "Com `-v=8`, `get --raw`, `api-resources` e `auth can-i`, você vê tudo isso. Qualquer cliente com um token e a CA, em Java inclusive, faz o mesmo pedido.",
      ],
      metrics: m5("Do clique ao 200", "tudo é HTTP", "ok"),
      terminal: { suggest: [GET_CTX], outputs: { [GET_CTX]: GET_CTX_OUT } },
      stage: s5(
        [
          msg("r1", "cli", "cfg", 0, "contexto", { tone: "ctrl" }),
          msg("r2", "cli", "api", 2, "requisição REST", { tone: "ctrl" }),
          msg("r3", "api", "rbac", 4, "autoriza", { tone: "ctrl" }),
          msg("r4", "api", "etcd", 6, "lê", { tone: "data" }),
          msg("r5", "api", "cli", 8, "200, 401 ou 403", { tone: "ok" }),
        ],
        {},
      ),
    },
  ],
};

// =====================================================================================
// Cena 6: etcd, backup e restore (isométrica)
// =====================================================================================

type Q6 = {
  /** Estado de cada membro: ok, dead ou new. */
  m1?: Status;
  m2?: Status;
  m3?: Status;
  leader?: 1 | 2 | 3;
  apiBadge?: Badge;
  apiStatus?: Status;
  snapshot?: Status | "off";
  volume?: boolean;
  ns?: boolean;
  restoredNew?: boolean;
};

function entidades6(q: Q6): IsoEntity[] {
  const cp = (i: number, st: Status | undefined) => node(`cp${i}`, `control plane ${i}`, ...nodeRow(i - 1), { status: st === "dead" ? "dead" : undefined });
  const etcd = (i: 1 | 2 | 3, st: Status | undefined) =>
    box(`e${i}`, ...SLOT_A, "database", `etcd-${i}`, {
      parent: `cp${i}`,
      size: "sm",
      tone: "violet",
      status: st,
      badges: q.leader === i ? [badge("líder", "ok")] : undefined,
    });
  const out: IsoEntity[] = [cp(1, q.m1), cp(2, q.m2), cp(3, q.m3), etcd(1, q.m1), etcd(2, q.m2), etcd(3, q.m3)];
  out.push(box("api", ...at(10.4, -6.5), "cpu", "API server", { size: "md", tone: "sky", badges: q.apiBadge ? [q.apiBadge] : undefined, status: q.apiStatus }));
  if (q.snapshot && q.snapshot !== "off") out.push(box("snap", ...at(-5, -9), "file", "etcd.db (snapshot)", { size: "md", tone: "ember", status: q.snapshot }));
  if (q.volume) out.push(box("vol", ...at(22, -6), "hard-drive", "volume do banco", { size: "md", tone: "mana", badges: [badge("fora do backup", "warn")] }));
  if (q.ns) out.push(box("nsprod", ...at(10.4, -13), "layers", "namespace producao", { size: "md", tone: "arcane", status: q.ns ? undefined : "dead" }));
  return out;
}
const SLOT_A: [number, number] = [SLOT.A[0], SLOT.A[1]];

const m6 = (a: string, b: string, tone?: Metric["tone"]): Metric[] => [
  { id: "a", label: "Membros vivos", value: a },
  { id: "b", label: "Escritas", value: b, tone },
];

const SNAP_SAVE = [
  "ETCDCTL_API=3 etcdctl snapshot save /backup/etcd-2026-11-30.db \\",
  "  --endpoints=https://127.0.0.1:2379 \\",
  "  --cacert=/etc/kubernetes/pki/etcd/ca.crt \\",
  "  --cert=/etc/kubernetes/pki/etcd/server.crt \\",
  "  --key=/etc/kubernetes/pki/etcd/server.key",
].join("\n");
const SNAP_SAVE_CMD = SNAP_SAVE.replace(/ \\\n\s+/g, " ").replace(/^ETCDCTL_API=3 /, "ETCDCTL_API=3 ");
const MEMBERS = ["ID                 STATUS   NAME   PEER ADDRS                  CLIENT ADDRS", "8e9e05c52164694d   started  cp-1   https://10.0.0.11:2380      https://10.0.0.11:2379", "91bc3c398fb3c146   started  cp-2   https://10.0.0.12:2380      https://10.0.0.12:2379", "fd422379fda50e48   started  cp-3   https://10.0.0.13:2380      https://10.0.0.13:2379"].join("\n");
const ENDPOINT_HEALTH = ["https://10.0.0.11:2379 is healthy: successfully committed proposal: took = 8.1ms", "https://10.0.0.12:2379 is healthy: successfully committed proposal: took = 9.4ms", "https://10.0.0.13:2379 is healthy: successfully committed proposal: took = 9.0ms"].join("\n");
const SNAP_STATUS = ["+----------+----------+------------+------------+", "|   HASH   | REVISION | TOTAL KEYS | TOTAL SIZE |", "+----------+----------+------------+------------+", "| 3e1f9c07 |   48213  |       1186 |     5.1 MB |", "+----------+----------+------------+------------+"].join("\n");
const RESTORE = "etcdutl snapshot restore /backup/etcd-2026-11-30.db --data-dir /var/lib/etcd-restaurado";
const SNAP_STATUS_CMD = "etcdutl snapshot status /backup/etcd-2026-11-30.db -w table";

export const etcdBackupERestore: SceneDef = {
  title: "etcd: quórum, backup e restore",
  summary: "Um cluster etcd de 3 membros: a escrita confirmada pela maioria, o que acontece com 1 e com 2 membros fora, o snapshot, o desastre e o restore em um diretório novo, e o que o backup não cobre.",
  shell: "kubectl",
  goals: [
    { text: "Entender que a escrita vale com a maioria (quórum)", step: 3 },
    { text: "Ver o cluster perder o quórum", step: 5 },
    { text: "Fazer o snapshot e restaurar em um diretório novo", step: 8 },
    { text: "Saber o que o backup do etcd não inclui", step: 9 },
  ],
  steps: [
    // 1
    {
      kind: "contexto",
      nav: "O banco do cluster",
      title: "Todo o estado do cluster mora no etcd",
      body: [
        "Deployments, Services, Secrets, ConfigMaps e RBAC existem **só** no etcd, gravados pelo API server sob chaves como `/registry/pods/default/web`. Só o API server fala com ele.",
        "Por isso o etcd roda em **3 membros** em produção, um em cada máquina do control plane. Os pods ainda rodam sem ele, mas ninguém consegue mudar nada.",
      ],
      metrics: m6("3 de 3", "aceitas", "ok"),
      focus: ["api", "e1", "e2", "e3"],
      terminal: { suggest: ["etcdctl member list -w table"], outputs: { "etcdctl member list -w table": MEMBERS } },
      stage: { mode: "iso", entities: entidades6({ leader: 1 }), links: [link("api", "e1", { tone: "violet" }), link("api", "e2", { style: "dashed", tone: "violet" }), link("api", "e3", { style: "dashed", tone: "violet" })] },
    },
    // 2
    {
      kind: "conceito",
      nav: "Raft",
      title: "Uma escrita vai ao líder e é replicada",
      body: [
        "O **Raft** elege um **líder**, que recebe todas as escritas, acrescenta ao log e replica para os **seguidores**. O API server grava no líder (o cliente do etcd descobre qual é).",
        "A escrita só é **confirmada** (*commit*) quando a **maioria** dos membros a gravou no disco: o custo dominante é o `fsync` do log, então disco rápido importa mais que CPU. Se o líder some, os seguidores elegem outro.",
      ],
      changes: ["+ escrita do API server no líder", "+ replicação nos seguidores"],
      metrics: m6("3 de 3", "aceitas", "ok"),
      focus: ["api", "e1", "e2", "e3"],
      terminal: { suggest: ["etcdctl endpoint health --cluster"], outputs: { "etcdctl endpoint health --cluster": ENDPOINT_HEALTH } },
      stage: {
        mode: "iso",
        entities: entidades6({ leader: 1, apiBadge: badge("PUT /registry/pods/...", "info") }),
        links: [link("e1", "e2", { tone: "violet" }), link("e1", "e3", { tone: "violet" })],
        flows: [flow("api", "e1", 2, { kind: "data" }), flow("e1", "e2", 1, { kind: "data" }), flow("e1", "e3", 1, { kind: "data" })],
      },
    },
    // 3
    {
      kind: "conceito",
      nav: "Quórum",
      title: "Quórum: a maioria decide",
      body: [
        "O quórum é `n / 2 + 1`: **2 de 3**, **3 de 5**. Um cluster de 3 membros tolera **1** falha; de 5, tolera **2**. Número **par** não ajuda: 4 membros toleram o mesmo que 3, com uma máquina a mais para falhar.",
        "Mais membros também **não deixam o cluster mais rápido**: cada escrita espera a maioria. O padrão é 3, e 5 para quem exige tolerar duas falhas. É o mesmo raciocínio dos managers do Swarm.",
      ],
      callout: { kind: "chave", text: "3 membros: quórum 2, tolera 1. 5 membros: quórum 3, tolera 2. 4 membros: quórum 3, tolera 1." },
      changes: ["quórum = 2 de 3"],
      metrics: m6("3 de 3", "aceitas", "ok"),
      focus: ["e1", "e2", "e3"],
      terminal: { suggest: ["etcdctl endpoint status --cluster -w table"], outputs: { "etcdctl endpoint status --cluster -w table": ["+------------------------+------------------+---------+---------+-----------+------------+", "|        ENDPOINT        |        ID        | VERSION | DB SIZE | IS LEADER | RAFT TERM  |", "+------------------------+------------------+---------+---------+-----------+------------+", "| https://10.0.0.11:2379 | 8e9e05c52164694d |  3.6.4  |  5.1 MB |      true |          4 |", "| https://10.0.0.12:2379 | 91bc3c398fb3c146 |  3.6.4  |  5.1 MB |     false |          4 |", "| https://10.0.0.13:2379 | fd422379fda50e48 |  3.6.4  |  5.1 MB |     false |          4 |", "+------------------------+------------------+---------+---------+-----------+------------+"].join("\n") } },
      stage: { mode: "iso", entities: entidades6({ leader: 1, apiBadge: badge("quórum 2", "info") }), links: [link("e1", "e2", { tone: "violet" }), link("e1", "e3", { tone: "violet" }), link("e2", "e3", { tone: "violet" })] },
    },
    // 4
    {
      kind: "problema",
      nav: "Um membro cai",
      title: "Com 1 membro fora, o cluster segue",
      body: [
        "O `control plane 3` perde a energia. Restam 2 de 3 membros, o quórum se mantém e as escritas continuam sendo confirmadas. Se o líder fosse o membro perdido, os outros elegeriam um novo em segundos.",
        "O cluster está **degradado**: qualquer nova falha deixa de ser tolerada. É hora de repor o membro antes que outro caia.",
      ],
      changes: ["etcd-3 fora", "2 de 3: quórum mantido"],
      metrics: m6("2 de 3", "aceitas", "warn"),
      focus: ["e3", "e1", "api"],
      terminal: { suggest: ["etcdctl endpoint health --cluster"], outputs: { "etcdctl endpoint health --cluster": ENDPOINT_HEALTH.split("\n").slice(0, 2).join("\n") + "\nhttps://10.0.0.13:2379 is unhealthy: failed to commit proposal: context deadline exceeded" } },
      stage: { mode: "iso", entities: entidades6({ m3: "dead", leader: 1, apiBadge: badge("2/3 confirmam", "warn") }), links: [link("e1", "e2", { tone: "violet" })], flows: [flow("api", "e1", 2, { kind: "data" }), flow("e1", "e2", 1, { kind: "data" })] },
    },
    // 5
    {
      kind: "problema",
      nav: "Sem quórum",
      title: "Com 2 fora, o cluster fica só-leitura",
      body: [
        "Um segundo membro cai. Sobra 1 de 3, menos que o quórum (2): nenhuma escrita pode ser confirmada. O API server ainda responde leituras de cache, mas qualquer `kubectl apply` falha.",
        "Os pods já em execução **continuam rodando**, mas nada se corrige: um pod que morre não é recriado. Na prática, o cluster fica congelado até o quórum voltar.",
      ],
      callout: { kind: "atencao", text: "Dois membros fora em 3 é o cenário clássico de uma zona de disponibilidade inteira caindo. Espalhe os membros em 3 zonas." },
      changes: ["etcd-2 fora", "1 de 3: sem quórum"],
      metrics: m6("1 de 3", "recusadas", "bad"),
      focus: ["e1", "e2", "e3", "api"],
      terminal: { suggest: ["kubectl apply -f web.yaml"], outputs: { "kubectl apply -f web.yaml": 'Error from server: etcdserver: request timed out' } },
      stage: { mode: "iso", entities: entidades6({ m2: "dead", m3: "dead", apiStatus: "warn", apiBadge: badge("sem quórum", "bad") }), flows: [flow("api", "e1", 2, { kind: "bad" })] },
    },
    // 6
    {
      kind: "solucao",
      nav: "Snapshot",
      title: "O backup é um snapshot de um membro",
      body: [
        "O backup oficial é `etcdctl snapshot save`: uma cópia consistente do banco em um instante. O etcd exige TLS, então o comando leva o endpoint e os certificados do cliente (`/etc/kubernetes/pki/etcd/*` em um cluster `kubeadm`). `etcdutl snapshot status` confirma o arquivo.",
        "O snapshot contém **todos os Secrets**: guarde-o criptografado e **fora** da máquina. Um backup que nunca foi restaurado é uma esperança, não um backup.",
      ],
      changes: ["+ arquivo etcd.db", "snapshot do etcd-1"],
      metrics: m6("3 de 3", "aceitas", "ok"),
      cmd: SNAP_SAVE_CMD,
      focus: ["snap", "e1"],
      terminal: {
        suggest: [SNAP_SAVE_CMD, SNAP_STATUS_CMD],
        outputs: { [SNAP_SAVE_CMD]: '{"level":"info","msg":"saved","path":"/backup/etcd-2026-11-30.db"}\nSnapshot saved at /backup/etcd-2026-11-30.db', [SNAP_STATUS_CMD]: SNAP_STATUS },
      },
      stage: { mode: "iso", entities: entidades6({ leader: 1, snapshot: "new" }), links: [link("e1", "snap", { tone: "ember" })], flows: [flow("e1", "snap", 2, { kind: "data" })] },
    },
    // 7
    {
      kind: "problema",
      nav: "O desastre",
      title: "Alguém apaga o namespace de produção",
      body: [
        "Um `kubectl delete ns producao` por engano, ou um upgrade que corrompe o control plane, ou o disco do único membro que morreu. Os objetos existiam só no etcd, então o estado desejado se perde, e os controllers passam a remover o que já rodava.",
        "Sem um backup testado, a saída é reconstruir tudo a partir do Git (se houver GitOps) e de memória. Com ele, a decisão é qual instante recuperar.",
      ],
      changes: ["namespace producao apagado", "etcd com o estado sem a produção"],
      metrics: m6("3 de 3", "aceitas", "warn"),
      focus: ["nsprod", "api"],
      terminal: { suggest: ["kubectl get ns"], outputs: { "kubectl get ns": ["NAME              STATUS   AGE", "default           Active   42d", "kube-node-lease   Active   42d", "kube-public       Active   42d", "kube-system       Active   42d"].join("\n") } },
      stage: { mode: "iso", entities: [...entidades6({ leader: 1, snapshot: undefined }), box("nsprod", ...at(10.4, -13), "layers", "namespace producao", { size: "md", tone: "arcane", status: "dead" })], flows: [] },
    },
    // 8
    {
      kind: "solucao",
      nav: "Restore",
      title: "O restore cria um diretório de dados novo",
      body: [
        "`etcdutl snapshot restore` não sobrescreve nada: gera um **novo diretório de dados** com uma identidade de cluster nova. Em um cluster `kubeadm`, edite `/etc/kubernetes/manifests/etcd.yaml` para o `hostPath` do volume `etcd-data` apontar para o diretório novo; o kubelet recria o pod.",
        "Com 3 membros, o procedimento se repete em cada um (com `--name`, `--initial-cluster` e um token novo) e os API servers são reiniciados. Você recupera o estado **do instante do snapshot**: o que foi criado depois some.",
      ],
      cmd: RESTORE,
      changes: ["+ novo data-dir restaurado", "namespace producao de volta"],
      metrics: m6("3 de 3", "aceitas", "ok"),
      focus: ["snap", "nsprod", "e1"],
      terminal: { suggest: [RESTORE, "kubectl get ns"], outputs: { [RESTORE]: '{"level":"info","msg":"restoring snapshot","path":"/backup/etcd-2026-11-30.db","data-dir":"/var/lib/etcd-restaurado"}\n{"level":"info","msg":"restored snapshot","path":"/backup/etcd-2026-11-30.db","data-dir":"/var/lib/etcd-restaurado"}', "kubectl get ns": ["NAME              STATUS   AGE", "default           Active   42d", "kube-node-lease   Active   42d", "kube-public       Active   42d", "kube-system       Active   42d", "producao          Active   42d"].join("\n") } },
      stage: {
        mode: "iso",
        entities: [...entidades6({ m1: "new", leader: 1, snapshot: undefined }), box("snap", ...at(-5, -9), "file", "etcd.db (snapshot)", { size: "md", tone: "ember" }), box("nsprod", ...at(10.4, -13), "layers", "namespace producao", { size: "md", tone: "arcane", status: "new" })],
        links: [link("snap", "e1", { tone: "ember" })],
        flows: [flow("snap", "e1", 2, { kind: "data" })],
      },
    },
    // 9
    {
      kind: "tradeoff",
      nav: "O que fica de fora",
      title: "O backup do etcd não cobre os dados dos volumes",
      body: [
        "O snapshot guarda os **objetos**, inclusive PersistentVolumes e PersistentVolumeClaims, mas **não o conteúdo dos discos**. Os dados do banco continuam no armazenamento (EBS, NFS, Ceph), e precisam de snapshots de volume ou de uma ferramenta como o Velero.",
        "Também fora do backup: os certificados de `/etc/kubernetes/pki`, que precisam de cópia própria. Em clusters gerenciados você nem acessa o etcd; a proteção vem do provedor mais os manifestos no Git e os volumes.",
      ],
      callout: { kind: "atencao", text: "Restaurar o etcd devolve o PVC apontando para um disco no estado atual, não no estado do snapshot." },
      changes: ["+ volume do banco fora do backup"],
      metrics: m6("3 de 3", "aceitas", "ok"),
      focus: ["vol", "snap"],
      terminal: { suggest: ["kubectl get pv,pvc -A"], outputs: { "kubectl get pv,pvc -A": ["NAME                          CAPACITY   ACCESS MODES   RECLAIM POLICY   STATUS   CLAIM", "persistentvolume/pv-banco     20Gi       RWO            Retain           Bound    producao/dados-banco"].join("\n") } },
      stage: { mode: "iso", entities: entidades6({ leader: 1, snapshot: "ok", volume: true }), links: [link("e1", "snap", { style: "dashed", tone: "ember" })] },
    },
    // 10
    {
      kind: "resumo",
      nav: "Resumo",
      title: "O que você viu",
      body: [
        "O etcd guarda o estado do cluster e replica por **Raft**: a escrita vale com a **maioria**. 3 membros toleram 1 falha, 5 toleram 2, e um número par não ajuda. Sem quórum, o cluster fica só-leitura.",
        "O backup é o `snapshot save` (com endpoint e certificados) e o restore, com `etcdutl`, cria um **diretório novo**. Ele não cobre volumes nem certificados. Ensaie a restauração antes de precisar dela.",
      ],
      metrics: m6("3 de 3", "aceitas", "ok"),
      focus: ["e1", "snap"],
      terminal: { suggest: ["etcdctl member list -w table"], outputs: { "etcdctl member list -w table": MEMBERS } },
      stage: { mode: "iso", entities: entidades6({ leader: 1, snapshot: "ok" }), links: [link("e1", "snap", { style: "dashed", tone: "ember" })] },
    },
  ],
};
