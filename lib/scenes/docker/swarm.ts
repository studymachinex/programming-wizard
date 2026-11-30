/**
 * Cenas do módulo "Orquestração com Swarm" da trilha Docker (isométricas, shell docker).
 * swarmServicesERoutingMesh: swarm-services-e-routing-mesh.
 * overlayVipEDnsrr: overlay-vip-e-dnsrr.
 */
import type { IsoEntity, Metric, SceneDef, Status } from "../types";
import { box, flow, link, users, zone } from "../kit/common";
import { container } from "../kit/docker";

/** (u, v) em colunas e linhas da TELA -> (x, y) da grade isométrica. u = x - y; v = x + y. */
const at = (u: number, v: number): [number, number] => [(v + u) / 2, (v - u) / 2];

const NODE_S = 3.6;
/** Posição dos três nós em triângulo: no1 em cima, no2 à esquerda, no3 à direita. */
const NODE_POS: Record<string, [number, number]> = { n1: at(0, 0), n2: at(-6, 5), n3: at(6, 5) };

function node(id: "n1" | "n2" | "n3", label: string, status?: Status) {
  return zone(id, ...NODE_POS[id], NODE_S, NODE_S, { label, tone: "zinc", status });
}

// =====================================================================================
// Cena 23: Swarm, services, réplicas e routing mesh
// =====================================================================================

type Q23 = {
  /** Nós já fazem parte do cluster (managers). */
  cluster?: boolean;
  n2Dead?: boolean;
  /** Tasks: web.1 em no1, web.2 em no2, web.3 em no3 (depois da falha). */
  t1?: boolean;
  t2?: boolean;
  t3?: boolean;
  /** Rolling update: containers v2. */
  v2?: boolean;
  navegador?: boolean;
  /** Listener da porta 8080 no no3 (routing mesh). */
  ing?: boolean;
  /** Modo da porta: ingress mostra o selo em todos os nós; host só nos nós com task. */
  portas?: "ingress" | "host";
  t1Status?: Status;
};

function entidades23(q: Q23): IsoEntity[] {
  const out: IsoEntity[] = [
    node("n1", q.cluster ? "no1 (Leader)" : "no1"),
    node("n2", q.n2Dead ? "no2 (fora)" : q.cluster ? "no2 (manager)" : "no2", q.n2Dead ? "dead" : undefined),
    node("n3", q.cluster ? "no3 (manager)" : "no3"),
  ];
  const web = (id: string, parent: string, x: number, label: string, ip: string, image: string, status: Status | undefined, age: string, extra: Status | undefined = undefined) =>
    container(id, ...at(x, 3.4), label, { image, ip, ports: "80/tcp", status: `Up ${age}`, age }, { parent, status: status ?? extra });
  if (q.t1) out.push(web("t1", "n1", q.v2 ? -1.2 : 0, "web.1", "10.0.0.5", q.v2 ? "nginx:alpine" : "nginx:alpine", q.t1Status, "2 minutes"));
  if (q.v2) out.push(web("t1b", "n1", 1.2, "web.1 v2", "10.0.0.8", "nginx:1.27-alpine", "new", "5 seconds"));
  if (q.t2) out.push(web("t2", "n2", 0, "web.2", "10.0.0.6", "nginx:alpine", q.n2Dead ? "dead" : undefined, "2 minutes"));
  if (q.t3) out.push(web("t3", "n3", 0, "web.3", "10.0.0.9", "nginx:alpine", "new", "4 seconds"));
  if (q.ing) out.push(box("i3", ...at(0, 3.4), "router", ":8080", { parent: "n3", size: "sm", tone: "ember" }));
  if (q.navegador) out.push(users("cli", ...at(0, -5), 3, "clientes"));
  return out;
}

const m23 = (a: string, b: string, c: string, tone?: Metric["tone"]): Metric[] => [
  { id: "a", label: "Nós", value: a },
  { id: "b", label: "Réplicas", value: b, tone },
  { id: "c", label: "Porta 8080", value: c },
];

const NODES23 = "docker node ls";
const NODES23_OUT = [
  "ID                            HOSTNAME   STATUS    AVAILABILITY   MANAGER STATUS   ENGINE VERSION",
  "ky99rqh7tfo618nk9iqbxz39i *   no1        Ready     Active         Leader           29.5.3",
  "p3m7xw2c9d4e1f8a6b0t5y2ua     no2        Ready     Active         Reachable        29.5.3",
  "v8n4q1z6k0j3h9s5d7c2x4r1e     no3        Ready     Active         Reachable        29.5.3",
].join("\n");
const SVC23 = "docker service ls";
const SVC23_OUT = ["ID             NAME      MODE         REPLICAS   IMAGE          PORTS", "vj21sy36pvur   web       replicated   2/2        nginx:alpine   *:8080->80/tcp"].join("\n");
const PS23 = "docker service ps web";
const PS23_OUT = ["NAME      NODE   CURRENT STATE", "web.1     no1    Running 16 seconds ago", "web.2     no2    Running 16 seconds ago"].join("\n");
const PS23_FAIL = ["NAME      NODE   CURRENT STATE", "web.1     no1    Running 3 minutes ago", "web.2     no2    Shutdown 4 seconds ago", "web.3     no3    Running 2 seconds ago"].join("\n");
const CREATE23 = "docker service create --name web --replicas 2 -p 8080:80 nginx:alpine";
const CREATE23_OUT = ["vj21sy36pvurdedca00x0l7km", "verify: Service vj21sy36pvurdedca00x0l7km converged"].join("\n");
const INIT23 = "docker swarm init --advertise-addr 10.0.0.1";
const INIT23_OUT = ["Swarm initialized: current node (ky99rqh7tfo618nk9iqbxz39i) is now a manager.", "", "To add a worker to this swarm, run the following command:", "    docker swarm join --token SWMTKN-1-... 10.0.0.1:2377"].join("\n");
const PORTS23 = "docker service inspect web --format '{{json .Endpoint.Ports}}'";
const PORTS23_OUT = '[{"Protocol":"tcp","TargetPort":80,"PublishedPort":8080,"PublishMode":"ingress"}]';
const HOST23 = "docker service create --name edge --mode global --publish mode=host,target=80,published=8081 nginx:alpine";
const HOST23_OUT = ["pq7z2k1m4r9t0w3x5y6a8b1c2", "verify: Service pq7z2k1m4r9t0w3x5y6a8b1c2 converged"].join("\n");
const UPDATE23 = "docker service update --image nginx:1.27-alpine --update-parallelism 1 --update-delay 3s --update-order start-first web";
const UPDATE23_OUT = ["web", "overall progress: 2 out of 2 tasks", "1/2: running   [==================================================>]", "2/2: running   [==================================================>]", "verify: Service web converged"].join("\n");
const UPCFG23 = "docker service inspect web --format '{{json .Spec.UpdateConfig}}'";
const UPCFG23_OUT = '{"Parallelism":1,"Delay":3000000000,"FailureAction":"pause","Monitor":5000000000,"MaxFailureRatio":0,"Order":"start-first"}';

export const swarmServicesERoutingMesh: SceneDef = {
  title: "Swarm: services, réplicas e routing mesh",
  summary: "Três máquinas viram um cluster: quórum do Raft, service e tasks, reagendamento depois de uma falha, routing mesh aceitando a porta em qualquer nó e rolling update com start-first.",
  shell: "docker",
  goals: [
    { text: "Entender managers e o quórum do Raft", step: 3 },
    { text: "Distinguir service de task", step: 4 },
    { text: "Ver o routing mesh aceitar a porta em qualquer nó", step: 5 },
    { text: "Acompanhar uma falha e um rolling update", step: 8 },
  ],
  steps: [
    // 1
    {
      kind: "problema",
      nav: "Três máquinas",
      title: "Três máquinas, e ninguém decide onde cada container roda",
      body: [
        "A `loja-api` precisa de réplicas em mais de uma máquina. Com `docker run` em cada uma, quem escolhe o lugar, quem repõe um container que morreu e quem leva o tráfego até uma réplica viva é um script, ou uma pessoa.",
        "O Swarm, embutido no próprio `dockerd`, transforma as máquinas em **um cluster** em que você declara o estado desejado e o cluster o mantém.",
      ],
      metrics: m23("3 soltos", "0", "-"),
      focus: ["n1", "n2", "n3"],
      terminal: { suggest: ["docker ps"] },
      stage: { mode: "iso", entities: entidades23({}) },
    },
    // 2
    {
      kind: "solucao",
      nav: "swarm init",
      title: "docker swarm init e join: managers e workers",
      body: [
        "`docker swarm init` torna o nó um **manager**, e o `docker swarm join --token ...` traz os outros. Os managers guardam o estado do cluster e decidem o agendamento; os workers só executam tarefas. Os managers também executam tarefas, a não ser que fiquem em `drain`.",
        "Entre os nós, três portas: **2377/tcp** (gestão), **7946 tcp e udp** (descoberta entre nós) e **4789/udp** (tráfego das redes overlay).",
      ],
      changes: ["no1 é o Leader", "no2 e no3 entram como managers"],
      metrics: m23("3 managers", "0", "-"),
      cmd: INIT23,
      terminal: { suggest: [INIT23, NODES23], outputs: { [INIT23]: INIT23_OUT, [NODES23]: NODES23_OUT } },
      focus: ["n1", "n2", "n3"],
      stage: { mode: "iso", entities: entidades23({ cluster: true }), links: [link("n1", "n2", { style: "dashed", tone: "arcane" }), link("n1", "n3", { style: "dashed", tone: "arcane" }), link("n2", "n3", { style: "dashed", tone: "arcane" })] },
    },
    // 3
    {
      kind: "conceito",
      nav: "Quórum do Raft",
      title: "O estado é replicado pelo Raft: vale a maioria",
      body: [
        "Os managers guardam o estado em um log replicado pelo **Raft**: uma escrita só vale quando a **maioria** a confirma. Com 3 managers, o quórum é 2 e o cluster tolera **1** falha; com 5, o quórum é 3 e tolera **2**.",
        "Um número **par** não ajuda: 4 managers toleram o mesmo que 3. Sem quórum, o cluster para de aceitar mudanças (os containers que já rodam seguem rodando).",
      ],
      callout: { kind: "chave", text: "Use 3 ou 5 managers. Um só é ponto único de falha; dois toleram zero falhas." },
      changes: ["quórum 2 de 3"],
      metrics: m23("3 managers", "0", "-", "ok"),
      terminal: { suggest: [NODES23], outputs: { [NODES23]: NODES23_OUT } },
      focus: ["n1", "n2", "n3"],
      stage: { mode: "iso", entities: entidades23({ cluster: true }), links: [link("n1", "n2", { tone: "arcane", label: "Raft" }), link("n1", "n3", { tone: "arcane" }), link("n2", "n3", { tone: "arcane" })] },
    },
    // 4
    {
      kind: "conceito",
      nav: "Service e task",
      title: "Você declara um service; o cluster cria as tasks",
      body: [
        "`docker service create --replicas 2` declara o **estado desejado**: duas réplicas de `web`. O agendador cria duas **tasks** (`web.1`, `web.2`), cada uma com um container, e as espalha pelos nós.",
        "A task é a unidade de agendamento: se o container morre, ou o nó some, o orquestrador cria **outra task**. No modo `global`, o serviço teria uma por nó, em vez de uma contagem.",
      ],
      changes: ["+ service web (2 réplicas)", "+ web.1 no no1", "+ web.2 no no2"],
      metrics: m23("3 managers", "2/2", "8080", "ok"),
      cmd: CREATE23,
      terminal: { suggest: [CREATE23, SVC23, PS23], outputs: { [CREATE23]: CREATE23_OUT, [SVC23]: SVC23_OUT, [PS23]: PS23_OUT } },
      focus: ["t1", "t2"],
      stage: { mode: "iso", entities: entidades23({ cluster: true, t1: true, t2: true }) },
    },
    // 5
    {
      kind: "conceito",
      nav: "Routing mesh",
      title: "Routing mesh: a porta é aceita em qualquer nó",
      body: [
        "Com `-p 8080:80` (modo **ingress**), a porta 8080 abre em **todos** os nós, tenham ou não uma task. Um pedido ao `no3`, que não roda réplica, é encaminhado pela rede overlay `ingress` a uma task viva, com balanceamento por IPVS no kernel.",
        "Um balanceador externo pode apontar para qualquer nó, e o cliente não nota a troca. O custo é um salto de rede e a perda do IP de origem do cliente.",
      ],
      changes: ["+ clientes acessam o no3:8080", "no3 encaminha para web.1 e web.2"],
      metrics: m23("3 managers", "2/2", "ingress em todos", "ok"),
      terminal: { suggest: [PORTS23], outputs: { [PORTS23]: PORTS23_OUT } },
      focus: ["cli", "i3", "t1", "t2"],
      stage: {
        mode: "iso",
        entities: entidades23({ cluster: true, t1: true, t2: true, navegador: true, ing: true }),
        flows: [flow("cli", "t1", 2, { via: ["i3"] }), flow("cli", "t2", 2, { via: ["i3"] })],
      },
    },
    // 6
    {
      kind: "tradeoff",
      nav: "Modo host",
      title: "mode=host: a porta só abre onde a task roda",
      body: [
        "Em `--publish mode=host`, a porta fica **só no nó da task**, sem routing mesh e sem o NAT do ingress: a aplicação vê o IP real do cliente. Quem acessa o `no3`, sem task, é recusado.",
        "Combinado com `--mode global` (um proxy em cada nó), é o desenho de borda. O preço: o balanceador externo precisa saber quais nós atendem.",
      ],
      callout: { kind: "atencao", text: "No ingress, o serviço enxerga o IP do nó, não o do usuário. Limites por IP e auditoria pedem mode=host." },
      changes: ["no3 recusa a conexão", "no1 e no2 atendem com o IP real"],
      metrics: m23("3 managers", "2/2", "host: só no1 e no2", "warn"),
      cmd: HOST23,
      terminal: { suggest: [HOST23], outputs: { [HOST23]: HOST23_OUT } },
      focus: ["cli", "n3", "t1"],
      stage: {
        mode: "iso",
        entities: entidades23({ cluster: true, t1: true, t2: true, navegador: true }),
        flows: [flow("cli", "t1", 2, { kind: "data" }), flow("cli", "n3", 1, { kind: "bad", label: "recusado" })],
      },
    },
    // 7
    {
      kind: "problema",
      nav: "Um nó cai",
      title: "O nó cai, e o cluster reconcilia",
      body: [
        "O `no2` some. O manager nota que `web.2` não existe mais e que o estado observado (1 réplica) difere do desejado (2): cria `web.3` no `no3`. O quórum continua (2 de 3 managers).",
        "É o **laço de reconciliação**, o centro de todo orquestrador. O `HEALTHCHECK` da imagem entra aqui: uma task com container `unhealthy` também é substituída, o que o Docker Engine sozinho não faz.",
      ],
      changes: ["no2 fora do cluster", "web.2 → Shutdown", "+ web.3 no no3"],
      metrics: m23("2 de 3 ativos", "2/2", "ingress em todos", "ok"),
      terminal: { suggest: [PS23], outputs: { [PS23]: PS23_FAIL } },
      focus: ["n2", "t3"],
      stage: { mode: "iso", entities: entidades23({ cluster: true, n2Dead: true, t1: true, t2: true, t3: true }) },
    },
    // 8
    {
      kind: "solucao",
      nav: "Rolling update",
      title: "Rolling update: start-first mantém a capacidade",
      body: [
        "`docker service update --image ...` troca a versão em ondas. Com `--update-parallelism 1` e `--update-delay 3s`, uma task por vez. Em `--update-order start-first`, a task **nova** inicia **antes** de a antiga parar, e a capacidade não cai; em `stop-first` (o padrão), cai por instantes.",
        "`--update-failure-action rollback` desfaz sozinho se a nova versão falhar (o padrão é `pause`). `docker service rollback web` volta à especificação anterior.",
      ],
      callout: { kind: "bom-saber", text: "`start-first` consome recursos extras durante a troca. Com poucas réplicas e `stop-first`, metade da capacidade some a cada passo." },
      changes: ["+ web.1 v2 inicia antes", "web.1 v1 será parada"],
      metrics: m23("3 managers", "3 (troca)", "ingress em todos", "ok"),
      cmd: UPDATE23,
      terminal: { suggest: [UPDATE23, UPCFG23], outputs: { [UPDATE23]: UPDATE23_OUT, [UPCFG23]: UPCFG23_OUT } },
      focus: ["t1", "t1b"],
      stage: { mode: "iso", entities: entidades23({ cluster: true, t1: true, v2: true, t1Status: "muted" }) },
    },
    // 9
    {
      kind: "resumo",
      nav: "Resumo",
      title: "Do Swarm ao Kubernetes",
      body: [
        "**Managers** e Raft guardam o estado; **service** declara o desejado; **tasks** o realizam e são repostas; o **routing mesh** aceita a porta em todo nó; o **rolling update** troca versões em ondas.",
        "No Kubernetes, o service vira Deployment mais Service, a task vira Pod, o Raft vira o etcd e o routing mesh vira o NodePort do kube-proxy. A ideia de reconciliação é a mesma.",
      ],
      metrics: m23("3 managers", "2/2", "ingress", "ok"),
      terminal: { suggest: [NODES23, SVC23], outputs: { [NODES23]: NODES23_OUT, [SVC23]: SVC23_OUT } },
      focus: ["n1", "n2", "n3"],
      stage: { mode: "iso", entities: entidades23({ cluster: true, t1: true, t2: true, navegador: true }), links: [link("cli", "n3")] },
    },
  ],
};

// =====================================================================================
// Cena 24: overlay, VIP e dnsrr
// =====================================================================================

type Q24 = {
  overlay?: boolean;
  vip?: boolean;
  hap?: boolean;
  /** Número de tasks api: a1 e a2 em no2, a3 em no3. */
  stuck?: boolean;
};

function entidades24(q: Q24): IsoEntity[] {
  const out: IsoEntity[] = [node("n1", "no1"), node("n2", "no2"), node("n3", "no3")];
  out.push(container("web", ...at(q.hap ? -1.2 : 0, 3.4), "web", { image: "loja/web:1.0", ip: "10.0.1.6", status: "Up 3 minutes", age: "3 minutes" }, { parent: "n1" }));
  if (q.hap) out.push(box("hap", ...at(1.2, 3.4), "scale", "haproxy", { parent: "n1", size: "sm", tone: "ember" }));
  out.push(container("a1", ...at(-1.2, 3.4), "api.1", { image: "loja/api:1.0", ip: "10.0.1.3", status: "Up 3 minutes", age: "3 minutes" }, { parent: "n2" }));
  out.push(container("a2", ...at(1.2, 3.4), "api.2", { image: "loja/api:1.0", ip: "10.0.1.4", status: "Up 3 minutes", age: "3 minutes" }, { parent: "n2" }));
  out.push(container("a3", ...at(0, 3.4), "api.3", { image: "loja/api:1.0", ip: "10.0.1.5", status: "Up 3 minutes", age: "3 minutes" }, { parent: "n3" }));
  if (q.vip) out.push(box("vip", ...at(0, 9), "network", "VIP 10.0.1.2", { size: "sm", tone: "violet" }));
  if (q.overlay) out.push(box("ov", ...at(0, 16), "cloud", "overlay loja", { size: "sm", tone: "sky", badges: [{ text: "VXLAN 4789/udp", tone: "info" }] }));
  return out;
}

const m24 = (a: string, b: string, c: string, tone?: Metric["tone"]): Metric[] => [
  { id: "a", label: "Descoberta", value: a },
  { id: "b", label: "Retorno do DNS", value: b },
  { id: "c", label: "Balanceamento", value: c, tone },
];

const NSL_VIP = "docker run --rm --network loja alpine nslookup api";
const NSL_VIP_OUT = ["Name:\tapi", "Address: 10.0.1.2"].join("\n");
const NSL_TASKS = "docker run --rm --network loja alpine nslookup tasks.api";
const NSL_TASKS_OUT = ["Name:\ttasks.api", "Address: 10.0.1.4", "Name:\ttasks.api", "Address: 10.0.1.3", "Name:\ttasks.api", "Address: 10.0.1.5"].join("\n");
const NSL_RR = "docker run --rm --network loja alpine nslookup apirr";
const NSL_RR_OUT = ["Name:\tapirr", "Address: 10.0.1.9", "Name:\tapirr", "Address: 10.0.1.8", "Name:\tapirr", "Address: 10.0.1.7"].join("\n");
const NET24 = "docker network create -d overlay --attachable loja";
const NET24_OUT = "scyfqnfucidbrig2vwc3z590o";
const VIPS24 = "docker service inspect api --format '{{json .Endpoint.VirtualIPs}}'";
const VIPS24_OUT = '[{"NetworkID":"scyfqnfucidbrig2vvc3z590o","Addr":"10.0.1.2/24"}]';
const RR24 = "docker service create --name apirr --network loja --replicas 3 --endpoint-mode dnsrr nginx:alpine";
const RR24_OUT = ["w9k3m1x5c7v0b2n4z6a8s1d3f", "verify: Service w9k3m1x5c7v0b2n4z6a8s1d3f converged"].join("\n");
const ERR24 = "docker service create --name x --endpoint-mode dnsrr -p 9090:80 nginx:alpine";
const ERR24_OUT = "Error response from daemon: rpc error: code = InvalidArgument desc = EndpointSpec: port published with ingress mode can't be used with dnsrr mode";
const MTU24 = "docker run --rm --network loja alpine ip -o link show eth0";
const MTU24_OUT = "240: eth0@if241: <BROADCAST,MULTICAST,UP,LOWER_UP,M-DOWN> mtu 1450 qdisc noqueue state UP";
const VIPS24_RR = "docker service inspect apirr --format '{{json .Endpoint.VirtualIPs}}'";

export const overlayVipEDnsrr: SceneDef = {
  title: "Rede overlay, VIP e DNS round robin",
  summary: "Uma rede virtual por vários nós em VXLAN, o VIP balanceado por IPVS, o problema das conexões longas e o dnsrr que entrega a lista de IPs a um HAProxy ou a um cliente Java.",
  shell: "docker",
  goals: [
    { text: "Entender o VXLAN, o MTU 1450 e as portas da overlay", step: 2 },
    { text: "Ver o nome do serviço virar um VIP", step: 3 },
    { text: "Reconhecer o problema das conexões longas no VIP", step: 5 },
    { text: "Escolher dnsrr quando o balanceamento é externo", step: 6 },
  ],
  steps: [
    // 1
    {
      kind: "problema",
      nav: "Entre hosts",
      title: "A bridge de um host não alcança os outros",
      body: [
        "O `web` está no `no1` e as três tasks da `api` estão em `no2` e `no3`. Uma bridge é local a cada host (aula 9): o DNS por nome de serviço não cruza máquinas, e os IPs das tasks mudam a cada substituição.",
        "É preciso uma rede que **atravesse** os nós e um jeito estável de endereçar um serviço cujas instâncias vêm e vão.",
      ],
      metrics: m24("-", "-", "-"),
      focus: ["web", "a1", "a3"],
      terminal: { suggest: ["docker ps"] },
      stage: { mode: "iso", entities: entidades24({}) },
    },
    // 2
    {
      kind: "solucao",
      nav: "Overlay e VXLAN",
      title: "A overlay encapsula os pacotes em VXLAN",
      body: [
        "`docker network create -d overlay` cria uma rede de escopo **swarm**. Cada container tem um IP nela (`10.0.1.x`), e o pacote de um nó a outro vai **encapsulado em VXLAN**, dentro de um datagrama UDP na porta **4789**. O **gossip** (7946) distribui quem está onde.",
        "O encapsulamento custa 50 bytes: a interface do container tem **MTU 1450**. Um caminho de MTU menor entre os nós trava pacotes grandes.",
      ],
      changes: ["+ rede overlay loja", "pacotes em VXLAN 4789/udp"],
      metrics: m24("-", "-", "-"),
      cmd: NET24,
      terminal: { suggest: [NET24, MTU24], outputs: { [NET24]: NET24_OUT, [MTU24]: MTU24_OUT } },
      focus: ["ov", "web", "a1"],
      stage: {
        mode: "iso",
        entities: entidades24({ overlay: true }),
        links: [link("web", "ov", { tone: "sky" }), link("a1", "ov", { tone: "sky" }), link("a2", "ov", { tone: "sky" }), link("a3", "ov", { tone: "sky" })],
      },
    },
    // 3
    {
      kind: "conceito",
      nav: "O VIP",
      title: "Por padrão, o nome do serviço resolve para um VIP",
      body: [
        "Com `endpoint_mode: vip` (o padrão), o Swarm reserva **um IP virtual por serviço, por rede**. O DNS embutido (`127.0.0.11`) responde `api` com `10.0.1.2`, e o cliente guarda **um endereço estável**, mesmo que as tasks mudem.",
        "O VIP não pertence a nenhum container: é um endereço que o kernel de cada nó trata.",
      ],
      changes: ["+ VIP 10.0.1.2", "web resolve api para o VIP"],
      metrics: m24("api", "1 IP (VIP)", "IPVS", "ok"),
      terminal: { suggest: [NSL_VIP, VIPS24], outputs: { [NSL_VIP]: NSL_VIP_OUT, [VIPS24]: VIPS24_OUT } },
      focus: ["web", "vip"],
      stage: {
        mode: "iso",
        entities: entidades24({ overlay: true, vip: true }),
        links: [link("web", "vip"), link("vip", "a1", { style: "dashed" }), link("vip", "a2", { style: "dashed" }), link("vip", "a3", { style: "dashed" })],
        flows: [flow("web", "vip", 2)],
      },
    },
    // 4
    {
      kind: "conceito",
      nav: "IPVS",
      title: "O IPVS reparte as conexões entre as tasks",
      body: [
        "O tráfego para o VIP é balanceado pelo **IPVS**, no kernel do nó de origem, entre as tasks vivas. É camada 4: a escolha acontece **por conexão**, sem ler cabeçalho HTTP e sem processo no caminho.",
        "Quando uma task é trocada, o IPVS a tira da lista; o cliente nem precisa saber.",
      ],
      changes: ["+ conexões divididas entre api.1, api.2 e api.3"],
      metrics: m24("api", "1 IP (VIP)", "por conexão", "ok"),
      focus: ["vip", "a1", "a2", "a3"],
      stage: {
        mode: "iso",
        entities: entidades24({ overlay: true, vip: true }),
        links: [link("web", "vip"), link("vip", "a1", { style: "dashed" }), link("vip", "a2", { style: "dashed" }), link("vip", "a3", { style: "dashed" })],
        flows: [flow("web", "a1", 1, { via: ["vip"] }), flow("web", "a2", 1, { via: ["vip"] }), flow("web", "a3", 1, { via: ["vip"] })],
      },
    },
    // 5
    {
      kind: "problema",
      nav: "Conexão longa",
      title: "Conexões longas ficam presas a uma task",
      body: [
        "Um cliente gRPC ou HTTP/2 abre **uma** conexão e a reutiliza por horas. Como o VIP decide por conexão, todas as chamadas vão para a mesma task, e as outras ficam ociosas, inclusive as réplicas novas criadas ao escalar.",
        "Conexões TCP ociosas por muito tempo (da ordem de 15 minutos no IPVS) também são descartadas sem aviso. Mantenha o keepalive abaixo disso.",
      ],
      callout: { kind: "atencao", text: "VIP balanceia conexões, não requisições." },
      changes: ["tráfego concentrado em api.1", "api.2 e api.3 ociosas"],
      metrics: m24("api", "1 IP (VIP)", "desbalanceado", "bad"),
      focus: ["a1", "a2", "a3"],
      stage: {
        mode: "iso",
        entities: entidades24({ overlay: true, vip: true }),
        links: [link("web", "vip"), link("vip", "a1", { style: "dashed" }), link("vip", "a2", { style: "dashed" }), link("vip", "a3", { style: "dashed" })],
        flows: [flow("web", "a1", 4, { via: ["vip"], kind: "heavy" })],
      },
    },
    // 6
    {
      kind: "solucao",
      nav: "dnsrr e HAProxy",
      title: "dnsrr: o DNS devolve a lista de IPs das tasks",
      body: [
        "Com `--endpoint-mode dnsrr`, **não há VIP**: o DNS responde com **todos os IPs das tasks**, em ordem rotacionada. Um HAProxy, que resolve `tasks.api` e cria um servidor por task, ou um cliente inteligente, passa a decidir por requisição ou por pool.",
        "`tasks.<serviço>` existe também em modo VIP: é como um cliente conhece as instâncias sem abrir mão do VIP para o resto.",
      ],
      changes: ["− VIP", "+ HAProxy com a lista de IPs", "DNS devolve 3 IPs"],
      metrics: m24("apirr", "3 IPs", "no cliente ou proxy", "ok"),
      cmd: RR24,
      terminal: { suggest: [RR24, NSL_RR, NSL_TASKS], outputs: { [RR24]: RR24_OUT, [NSL_RR]: NSL_RR_OUT, [NSL_TASKS]: NSL_TASKS_OUT, [VIPS24_RR]: "null" } },
      focus: ["hap", "a1", "a2", "a3"],
      stage: {
        mode: "iso",
        entities: entidades24({ overlay: true, hap: true }),
        links: [link("web", "hap"), link("hap", "a1", { style: "dashed" }), link("hap", "a2", { style: "dashed" }), link("hap", "a3", { style: "dashed" })],
        flows: [flow("hap", "a1", 1), flow("hap", "a2", 1), flow("hap", "a3", 1)],
      },
    },
    // 7
    {
      kind: "tradeoff",
      nav: "Custos do dnsrr",
      title: "O dnsrr troca estabilidade por flexibilidade",
      body: [
        "O `dnsrr` **não aceita** publicação em modo ingress: `port published with ingress mode can't be used with dnsrr mode`; só `mode=host`. E o cliente precisa **renovar** a lista, porque as tasks mudam.",
        "Em Java, o `InetAddress` guarda a resposta em cache por padrão por 30 s (`networkaddress.cache.ttl`): depois de uma troca de tasks, o cliente segue para IPs mortos. Reduza o valor.",
      ],
      callout: { kind: "bom-saber", text: "VIP para o tráfego comum entre serviços; dnsrr quando o balanceamento precisa ser externo ou por requisição." },
      changes: ["publicação ingress recusada", "cache de DNS vira risco"],
      metrics: m24("apirr", "3 IPs", "cliente renova", "warn"),
      terminal: { suggest: [ERR24], outputs: { [ERR24]: ERR24_OUT } },
      focus: ["hap", "a1", "a3"],
      stage: {
        mode: "iso",
        entities: entidades24({ overlay: true, hap: true }),
        links: [link("web", "hap"), link("hap", "a1", { style: "dashed" }), link("hap", "a2", { style: "dashed" }), link("hap", "a3", { style: "dashed" })],
        flows: [flow("hap", "a1", 1), flow("hap", "a2", 1), flow("hap", "a3", 1)],
      },
    },
    // 8
    {
      kind: "conceito",
      nav: "Cliente em Java",
      title: "Um cliente Java que resolve tasks.api",
      body: [
        "Sem proxy, o próprio `web` resolve `tasks.api`, guarda a lista e faz **round robin** entre os IPs, renovando-a a cada poucos segundos. Os mesmos IPs que o DNS entrega alimentam um laço `i % tasks.size()`.",
        "É a base de um balanceador no cliente: o relógio e o resolvedor ficam injetáveis, e o teste dispensa a rede.",
      ],
      changes: ["web balanceia diretamente entre as tasks"],
      metrics: m24("tasks.api", "3 IPs", "round robin no cliente", "ok"),
      terminal: { suggest: [NSL_TASKS], outputs: { [NSL_TASKS]: NSL_TASKS_OUT } },
      focus: ["web", "a1", "a3"],
      stage: {
        mode: "iso",
        entities: entidades24({ overlay: true }),
        links: [link("web", "a1", { style: "dashed" }), link("web", "a2", { style: "dashed" }), link("web", "a3", { style: "dashed" })],
        flows: [flow("web", "a1", 1), flow("web", "a2", 1), flow("web", "a3", 1)],
      },
    },
    // 9
    {
      kind: "resumo",
      nav: "Resumo",
      title: "VIP ou dnsrr: onde o balanceamento acontece",
      body: [
        "A **overlay** liga os nós por VXLAN (4789/udp, gossip em 7946, MTU 1450). O **VIP** dá um endereço estável e balanceia por conexão no kernel; o **dnsrr** entrega os IPs e deixa a escolha com o proxy ou o cliente.",
        "No Kubernetes: o VIP é o ClusterIP de um Service, e o dnsrr lembra o headless service. Mesmo problema, mesmas escolhas.",
      ],
      metrics: m24("vip ou dnsrr", "1 ou N IPs", "kernel ou cliente", "ok"),
      terminal: { suggest: [NSL_VIP, NSL_TASKS], outputs: { [NSL_VIP]: NSL_VIP_OUT, [NSL_TASKS]: NSL_TASKS_OUT } },
      focus: ["web", "vip", "a1"],
      stage: {
        mode: "iso",
        entities: entidades24({ overlay: true, vip: true }),
        links: [link("web", "vip"), link("vip", "a1", { style: "dashed" }), link("vip", "a2", { style: "dashed" }), link("vip", "a3", { style: "dashed" })],
      },
    },
  ],
};
