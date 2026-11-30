/**
 * Cenas do módulo "Services e kube-proxy" da trilha Kubernetes, aulas 21 a 23 (isométricas, shell kubectl).
 * A aula 20 usa a cena serviceEIngress (services.ts), registrada também como kubernetes/services-clusterip-nodeport-lb.
 * comoARequisicaoChega: DNAT com probabilidades 1/3, 1/2 e 1, conntrack e conexões longas (como-a-requisicao-chega-ao-pod).
 * As saídas dos terminais vêm de um k3s 1.34 de teste com 4 nodes (aulas 20 a 23); onde há valores ilustrativos, são do mesmo formato.
 */
import type { Badge, IsoEntity, IsoFlow, IsoLink, Metric, SceneDef, SceneStep, Status } from "../types";
import { box, flow, link, users } from "../kit/common";
import { at, controlPlane, kubeProxy, node, nodeRow, pod, podRes, service } from "../kit/k8s";

type Tone4 = "ok" | "warn" | "bad" | "info";
const badge = (text: string, tone: Tone4): Badge => ({ text, tone });

// =====================================================================================
// Cena 21: como a requisição chega ao pod (isométrica)
// =====================================================================================

const NODES21 = [0, 1, 2].map((i) => node(`n${i + 2}`, `node-${i + 2}`, ...nodeRow(i)));
const SVC21_AT = [0.73, -9.66] as const;
const CP21_AT = [-3.75, -5.18] as const;

type P21 = { meter?: [number, number, number]; badges?: [Badge[]?, Badge[]?, Badge[]?]; status?: [Status?, Status?, Status?] };
type Q21 = {
  proxies?: boolean | Status;
  proxyLabels?: [string?, string?, string?];
  cp?: boolean;
  svcBadges?: Badge[];
  client?: Status;
  pods?: P21;
  users?: boolean;
};

const API_IPS = ["10.42.1.23", "10.42.2.32", "10.42.3.24"];
const API_NAMES = ["api-84b957d8b8-bqscj", "api-84b957d8b8-8v6pw", "api-84b957d8b8-mmf7m"];
const API_IDS = ["a", "b", "c"];
const API_SLOT: ("A" | "A" | "B")[] = ["A", "A", "B"];

function entidades21(q: Q21): IsoEntity[] {
  const out: IsoEntity[] = [...NODES21];
  API_IDS.forEach((id, i) =>
    out.push(
      pod(`api-${id}`, `n${i + 2}`, API_SLOT[i], `api-${id}`, podRes(API_NAMES[i], API_IPS[i], `node-${i + 2}`, { age: "8m" }), {
        meter: q.pods?.meter?.[i],
        badges: q.pods?.badges?.[i],
        status: q.pods?.status?.[i],
      }),
    ),
  );
  out.push(pod("cli", "n4", "C", "cli", podRes("cli", "10.42.3.25", "node-4", { age: "3m" }), { tone: "mana", icon: "globe", status: q.client }));
  if (q.proxies) {
    const st = typeof q.proxies === "string" ? q.proxies : undefined;
    [0, 1, 2].forEach((i) => out.push({ ...kubeProxy(`kp${i + 2}`, `n${i + 2}`, "D", { status: st }), label: q.proxyLabels?.[i] ?? "kube-proxy" }));
  }
  if (q.cp) out.push(controlPlane("cp", ...CP21_AT));
  out.push(service("svc", ...SVC21_AT, "api", { type: "ClusterIP", ip: "10.43.12.235", ports: "80/TCP", age: "8m" }, { badges: q.svcBadges ?? [badge("ClusterIP 10.43.12.235", "info")] }));
  if (q.users) out.push(users("grpc", 7, -15, 1, "cliente gRPC"));
  return out;
}

const stage21 = (q: Q21, links: IsoLink[] = [], flows: IsoFlow[] = []): SceneStep["stage"] => ({ mode: "iso", entities: entidades21(q), links, flows });
const SVC_LINKS: IsoLink[] = API_IDS.map((id) => link("svc", `api-${id}`, { style: "dashed", tone: "violet" }));
const toApis = (from: string, ids: string[], o: Partial<IsoFlow> = {}): IsoFlow[] => ids.map((id) => flow(from, `api-${id}`, 1, o));

const m21 = (conn: string | number, req: string | number, pods: string | number, tone?: Metric["tone"]): Metric[] => [
  { id: "conn", label: "Conexões", value: conn },
  { id: "req", label: "Requisições", value: req },
  { id: "pods", label: "Pods atendendo", value: pods, tone },
];

const CHAIN_SERVICES = '-A KUBE-SERVICES -d 10.43.12.235/32 -p tcp -m comment --comment "default/api cluster IP" -m tcp --dport 80 -j KUBE-SVC-BL4VTDSJDQ5TV32O';
const CHAIN_SVC = [
  '-A KUBE-SVC-BL4VTDSJDQ5TV32O -m comment --comment "default/api -> 10.42.1.23:8080" -m statistic --mode random --probability 0.33333333349 -j KUBE-SEP-LLJ3FJ53S7JVO4KD',
  '-A KUBE-SVC-BL4VTDSJDQ5TV32O -m comment --comment "default/api -> 10.42.2.32:8080" -m statistic --mode random --probability 0.50000000000 -j KUBE-SEP-QTHM4V26VW7XHFJF',
  '-A KUBE-SVC-BL4VTDSJDQ5TV32O -m comment --comment "default/api -> 10.42.3.24:8080" -j KUBE-SEP-XZ26M6P6TSVJ6QYB',
].join("\n");
const CHAIN_SEP = '-A KUBE-SEP-QTHM4V26VW7XHFJF -p tcp -m comment --comment "default/api" -m tcp -j DNAT --to-destination 10.42.2.32:8080';
const GREP_SVC = "iptables-save -t nat | grep KUBE-SVC-BL4VTDSJDQ5TV32O";
const GET_SVC = "NAME   TYPE        CLUSTER-IP     EXTERNAL-IP   PORT(S)   AGE\napi    ClusterIP   10.43.12.235   <none>        80/TCP    8m";

export const comoARequisicaoChega: SceneDef = {
  title: "Como a requisição chega ao pod: kube-proxy, iptables e DNAT",
  summary: "O pacote para o ClusterIP passa por KUBE-SERVICES, KUBE-SVC e KUBE-SEP em cada node, com probabilidades 1/3, 1/2 e 1; o DNAT e o conntrack prendem a conexão a um pod, e o balanceamento é por conexão, não por requisição.",
  shell: "kubectl",
  goals: [
    { text: "Ver que o kube-proxy programa regras em cada node", step: 2 },
    { text: "Ler a cadeia KUBE-SERVICES, KUBE-SVC e KUBE-SEP", step: 4 },
    { text: "Entender por que o balanceamento é por conexão", step: 7 },
    { text: "Comparar iptables, IPVS e nftables", step: 9 },
  ],
  steps: [
    // 1
    {
      kind: "contexto",
      nav: "Para o ClusterIP",
      title: "O cliente chama um IP que nenhum node tem",
      body: [
        "O pod `cli` abre uma conexão com `10.43.12.235:80`, o ClusterIP do Service `api`. Esse IP não está em nenhuma interface de rede, e nenhum processo escuta nele.",
        "Mesmo assim, a resposta vem de um dos três pods. A pergunta da aula: quem reescreve o destino, e como ele escolhe o pod?",
      ],
      changes: ["cli → 10.43.12.235:80", "Nenhum processo escuta nesse IP"],
      metrics: m21(1, 1, "?"),
      focus: ["cli", "svc", "n4"],
      terminal: { suggest: ["kubectl get svc api", "kubectl get pods -o wide"], outputs: { "kubectl get svc api": GET_SVC } },
      stage: stage21({}, [link("cli", "svc", { tone: "violet" })], [flow("cli", "svc", 2, { kind: "req" })]),
    },
    // 2
    {
      kind: "conceito",
      nav: "kube-proxy",
      title: "Um kube-proxy em cada node observa a API",
      body: [
        "O `kube-proxy` mantém um *watch* na API sobre Services e EndpointSlices e, a cada mudança, reescreve as regras do **seu** node. Ele não fica no caminho dos pacotes: depois de programar o kernel, quem trabalha é o netfilter.",
        "No k3s ele roda dentro do processo do k3s. Um `wget` em `127.0.0.1:10249/proxyMode` respondeu `iptables`, o modo padrão.",
      ],
      callout: { kind: "chave", text: "O Service não é um processo: é um conjunto de regras que cada node recebe do kube-proxy." },
      changes: ["+ kube-proxy nos 3 nodes", "+ control plane como fonte (watch)"],
      metrics: m21(0, 0, 0),
      focus: ["kp4", "cp", "n4"],
      terminal: { suggest: ["wget -qO- http://127.0.0.1:10249/proxyMode"], outputs: { "wget -qO- http://127.0.0.1:10249/proxyMode": "iptables" } },
      stage: stage21({ proxies: "new", cp: true }, [...[2, 3, 4].map((n) => link("cp", `kp${n}`, { style: "dashed", tone: "sky" })), ...SVC_LINKS], [2, 3, 4].map((n) => flow("cp", `kp${n}`, 1, { kind: "data" }))),
    },
    // 3
    {
      kind: "conceito",
      nav: "KUBE-SERVICES",
      title: "Todo pacote passa por KUBE-SERVICES",
      body: [
        "As correntes `PREROUTING` (pacotes que chegam) e `OUTPUT` (pacotes gerados no node) saltam para `KUBE-SERVICES`. Lá há uma regra por Service: se o destino é o ClusterIP e a porta é a `80`, o pacote segue para a cadeia do Service, `KUBE-SVC-...`.",
        "É por isso que `curl 10.43.12.235:81` não responde: a porta não casa com nenhuma regra, e só as portas do Service existem.",
      ],
      changes: ["Regra para 10.43.12.235:80 em KUBE-SERVICES", "Salta para KUBE-SVC-BL4V..."],
      metrics: m21(1, 1, "?"),
      focus: ["kp4", "svc"],
      terminal: {
        suggest: ["iptables-save -t nat | grep 'default/api cluster IP'"],
        outputs: { "iptables-save -t nat | grep 'default/api cluster IP'": CHAIN_SERVICES },
      },
      stage: stage21({ proxies: true, svcBadges: [badge("ClusterIP 10.43.12.235", "info"), badge("KUBE-SERVICES → KUBE-SVC", "info")], client: "hi" }, [link("cli", "svc", { tone: "violet" })], [flow("cli", "kp4", 2, { kind: "req" })]),
    },
    // 4
    {
      kind: "conceito",
      nav: "1/3, 1/2, 1",
      title: "Uma regra por endpoint, com probabilidades em cascata",
      body: [
        "A cadeia `KUBE-SVC` tem uma regra por pod, avaliada **em ordem**: a primeira pega 1/3 das conexões (`--probability 0.33333`); das que sobram, a segunda pega 1/2 (1/3 do total); a terceira não tem condição e fica com o resto (1/3).",
        "Com dois pods, vira 1/2 e 1. É um sorteio **independente por conexão**, sem memória e sem olhar a carga do pod.",
      ],
      callout: { kind: "chave", text: "As probabilidades 1/n, 1/(n-1), ..., 1/2, 1 dão a cada pod a mesma fatia, por conexão." },
      changes: ["Regras KUBE-SEP com probabilidade 1/3, 1/2 e 1", "Cada pod com 1/3 das conexões novas"],
      metrics: m21(300, "—", 3, "ok"),
      focus: ["api-a", "api-b", "api-c", "kp4"],
      terminal: { suggest: [GREP_SVC], outputs: { [GREP_SVC]: CHAIN_SVC } },
      stage: stage21(
        { proxies: true, proxyLabels: [undefined, undefined, "kube-proxy · sorteio"], pods: { badges: [[badge("1/3", "info")], [badge("1/2 do resto", "info")], [badge("o resto", "info")]] } },
        SVC_LINKS,
        toApis("kp4", API_IDS),
      ),
    },
    // 5
    {
      kind: "conceito",
      nav: "DNAT",
      title: "O destino é reescrito para o IP do pod",
      body: [
        "A cadeia `KUBE-SEP` do pod sorteado faz o **DNAT**: `--to-destination 10.42.2.32:8080`. O pacote sai do node de origem já endereçado ao pod, atravessa a rede do cluster e chega ao `api-b` no node-3.",
        "O pod nunca vê o ClusterIP: ele responde ao IP do cliente, e o node de origem desfaz a reescrita na volta.",
      ],
      changes: ["DNAT 10.43.12.235:80 → 10.42.2.32:8080", "Pacote segue para o api-b"],
      metrics: m21(1, 1, 1, "ok"),
      focus: ["cli", "api-b", "kp4"],
      terminal: { suggest: ["iptables-save -t nat | grep KUBE-SEP-QTHM4V26VW7XHFJF"], outputs: { "iptables-save -t nat | grep KUBE-SEP-QTHM4V26VW7XHFJF": CHAIN_SEP } },
      stage: stage21(
        { proxies: true, pods: { status: [undefined, "hi", undefined] }, client: "hi" },
        [link("cli", "api-b", { tone: "arcane", label: "10.42.2.32:8080" })],
        [flow("cli", "api-b", 2, { via: ["kp4"], kind: "req" })],
      ),
    },
    // 6
    {
      kind: "conceito",
      nav: "conntrack",
      title: "O primeiro pacote decide, o conntrack lembra",
      body: [
        "Só o primeiro pacote da conexão (o `SYN`) percorre as cadeias. O netfilter grava a decisão no **conntrack**, e todos os pacotes seguintes, nos dois sentidos, seguem o registro: a conexão fica presa ao `api-b`.",
        "Uma conexão já aberta continua mesmo que o pod saia dos endpoints. É também por isso que um cliente com keep-alive manda todas as requisições para o mesmo pod.",
      ],
      callout: { kind: "atencao", text: "O balanceamento é por conexão, não por requisição: reaproveitar a conexão é reaproveitar o pod." },
      changes: ["Conexão registrada no conntrack", "6 requisições na mesma conexão, no mesmo pod"],
      metrics: m21(1, 6, 1, "warn"),
      focus: ["api-b", "cli"],
      terminal: {
        suggest: ["curl -s http://api/ http://api/ http://api/ http://api/ http://api/ http://api/ | grep Hostname | sort | uniq -c"],
        outputs: { "curl -s http://api/ http://api/ http://api/ http://api/ http://api/ http://api/ | grep Hostname | sort | uniq -c": "      6 Hostname: api-84b957d8b8-mmf7m" },
      },
      stage: stage21({ proxies: true, pods: { status: [undefined, "hi", undefined] }, client: "hi" }, [link("cli", "api-b", { tone: "arcane", label: "mesma conexão" })], [flow("cli", "api-b", 4, { via: ["kp4"], kind: "heavy" })]),
    },
    // 7
    {
      kind: "problema",
      nav: "Conexão longa",
      title: "gRPC: uma conexão, um pod sobrecarregado",
      body: [
        "HTTP/2 e gRPC multiplexam todas as chamadas em **uma conexão longa**. O sorteio acontece uma vez, na abertura, e o resto do tráfego fica com o mesmo pod: 90% de CPU em um, os outros quase parados.",
        "Soluções: cliente com balanceamento próprio sobre um Service headless, limite de vida da conexão no servidor (`maxConnectionAge`) ou um proxy L7 que enxerga requisições.",
      ],
      changes: ["1 conexão gRPC com milhares de chamadas", "api-b a 90% de CPU, os outros parados"],
      metrics: m21(1, "3.000", 1, "bad"),
      focus: ["api-b", "grpc"],
      terminal: { suggest: ["kubectl top pods"], outputs: { "kubectl top pods": "NAME                   CPU(cores)   MEMORY(bytes)\napi-84b957d8b8-8v6pw   902m         96Mi\napi-84b957d8b8-bqscj   11m          74Mi\napi-84b957d8b8-mmf7m   9m           73Mi" } },
      stage: stage21(
        { proxies: true, users: true, pods: { meter: [8, 90, 7], status: ["muted", "warn", "muted"] } },
        [link("grpc", "svc", { tone: "violet" }), link("svc", "api-b", { tone: "rose" })],
        [flow("grpc", "api-b", 4, { via: ["svc"], kind: "heavy" })],
      ),
    },
    // 8
    {
      kind: "solucao",
      nav: "Conexões novas",
      title: "Com conexões novas, a distribuição aparece",
      body: [
        "Com 30 conexões novas ao Service `api`, no laboratório, a distribuição foi de **13, 4 e 13**: estatística, não divisão exata. Com 300, fica perto de um terço para cada pod; com 30.000, a diferença some.",
        "O sorteio só se aproxima do uniforme com muitas conexões. Por isso, para medir o balanceamento, conte requisições por pod, e não confie em uma amostra pequena.",
      ],
      changes: ["30 conexões novas: 13, 4 e 13", "Três pods atendendo"],
      metrics: m21(30, 30, 3, "ok"),
      focus: ["api-a", "api-b", "api-c"],
      terminal: {
        suggest: ["for i in $(seq 1 30); do curl -s http://api/ | grep Hostname; done | sort | uniq -c"],
        outputs: { "for i in $(seq 1 30); do curl -s http://api/ | grep Hostname; done | sort | uniq -c": "     13 Hostname: api-84b957d8b8-8v6pw\n      4 Hostname: api-84b957d8b8-bqscj\n     13 Hostname: api-84b957d8b8-mmf7m" },
      },
      stage: stage21(
        { proxies: true, pods: { meter: [13, 43, 43], badges: [[badge("4", "info")], [badge("13", "info")], [badge("13", "info")]] } },
        SVC_LINKS,
        toApis("kp4", API_IDS, { kind: "data" }),
      ),
    },
    // 9
    {
      kind: "tradeoff",
      nav: "iptables x IPVS",
      title: "iptables, IPVS e nftables",
      body: [
        "No **iptables**, as regras são uma lista avaliada em sequência: simples e suficiente para centenas de Services, mas linear e com reescrita completa a cada mudança. O **IPVS** usa tabelas de hash e algoritmos como `rr`, `lc` e `sh`, mas está **descontinuado desde a 1.35**.",
        "O **nftables** (estável na 1.33, kernel 5.13 ou mais) atualiza mais rápido e processa pacotes com mais eficiência: é o caminho recomendado. CNIs com eBPF, como o Cilium, dispensam o kube-proxy.",
      ],
      changes: ["iptables: lista linear", "IPVS: hash, descontinuado", "nftables: o substituto"],
      metrics: m21("—", "—", "—"),
      focus: ["kp2", "kp3", "kp4"],
      terminal: { suggest: ["kubectl -n kube-system get pods"], outputs: { "kubectl -n kube-system get pods": "NAME                                      READY   STATUS      RESTARTS   AGE\ncoredns-7896679cc-r8f9l                   1/1     Running     0          38m\nlocal-path-provisioner-578895bd58-vbc7j   1/1     Running     0          38m\ntraefik-6f986b958c-gjzlz                  1/1     Running     0          37m" } },
      stage: stage21({ proxies: true, proxyLabels: ["iptables: lista linear", "IPVS: hash (descont.)", "nftables (1.33)"] }, SVC_LINKS),
    },
    // 10
    {
      kind: "resumo",
      nav: "Resumo",
      title: "O que ficou",
      body: [
        "O **kube-proxy** programa, em cada node, a cadeia `KUBE-SERVICES`, `KUBE-SVC` e `KUBE-SEP`, com probabilidades 1/n em cascata e um DNAT para o pod escolhido. O conntrack prende o resto dos pacotes da conexão a esse pod.",
        "O balanceamento é **estatístico e por conexão**: clientes com conexões longas (gRPC, HTTP/2, keep-alive) concentram o tráfego. IPVS está descontinuado, e o nftables é o caminho.",
      ],
      changes: ["Cadeia completa em cada node", "Nada em destaque"],
      metrics: m21(30, 30, 3, "ok"),
      focus: ["kp4", "svc"],
      terminal: { suggest: ["kubectl get svc api", GREP_SVC], outputs: { "kubectl get svc api": GET_SVC, [GREP_SVC]: CHAIN_SVC } },
      stage: stage21({ proxies: true }, SVC_LINKS, toApis("kp4", API_IDS)),
    },
  ],
};

// =====================================================================================
// Cena 22: headless, ExternalName e traffic policies (isométrica)
// =====================================================================================

const NODES22 = [0, 1, 2].map((i) => node(`n${i + 1}`, `node-${i + 1}`, ...nodeRow(i)));
const SVC22_AT = [0.73, -9.66] as const;
const SVC22_SIDE = [-3.75, -5.18] as const;
const EXT22_AT = [6.6, -15.54] as const;
const USERS22_AT = [-6.25, -14.46] as const;

type Ap = { id: string; n: 1 | 2 | 3; slot: "A" | "B" | "C" | "D"; ip: string; name: string; status?: Status; meter?: number; badges?: Badge[] };
const AP = (id: string, n: 1 | 2 | 3, slot: "A" | "B" | "C" | "D", ip: string, name: string, o: Partial<Ap> = {}): Ap => ({ id, n, slot, ip, name, ...o });
const PODS22 = (): Ap[] => [AP("pa", 2, "A", "10.42.1.24", "api-84b957d8b8-6f4wh"), AP("pb", 3, "A", "10.42.2.32", "api-84b957d8b8-8v6pw")];

type Q22 = {
  pods?: Ap[];
  cli?: { n: 1 | 2 | 3; slot: "A" | "B" | "C"; status?: Status };
  svc?: { label?: string; badges?: Badge[]; status?: Status };
  svcH?: { badges?: Badge[]; status?: Status };
  ext?: { status?: Status; extStatus?: Status };
  users?: boolean;
  proxies?: Status | boolean;
  nodeStatus?: Partial<Record<1 | 2 | 3, Status>>;
};

function entidades22(q: Q22): IsoEntity[] {
  const out: IsoEntity[] = NODES22.map((z) => ({ ...z, status: q.nodeStatus?.[Number(z.id.slice(1)) as 1 | 2 | 3] }));
  for (const a of q.pods ?? PODS22()) out.push(pod(a.id, `n${a.n}`, a.slot, a.id === "pa" ? "api-a" : a.id === "pb" ? "api-b" : a.id === "pc" ? "api-c" : a.id, podRes(a.name, a.ip, `node-${a.n}`, { age: "8m" }), { meter: a.meter, status: a.status, badges: a.badges }));
  if (q.cli) out.push(pod("cli", `n${q.cli.n}`, q.cli.slot, "cli", podRes("cli", "10.42.0.9", `node-${q.cli.n}`, { age: "3m" }), { tone: "mana", icon: "globe", status: q.cli.status }));
  if (q.proxies) {
    const st = typeof q.proxies === "string" ? q.proxies : undefined;
    [1, 2, 3].forEach((n) => out.push(kubeProxy(`kp${n}`, `n${n}`, "D", { status: st })));
  }
  if (q.svc) out.push(service("svc", ...SVC22_AT, "api", { type: "ClusterIP", ip: "10.43.12.235", ports: "80/TCP", age: "8m" }, { label: q.svc.label, badges: q.svc.badges ?? [badge("ClusterIP 10.43.12.235", "info")], status: q.svc.status }));
  if (q.svcH) {
    const hp = q.svc ? SVC22_SIDE : SVC22_AT;
    out.push(service("svc-h", hp[0], hp[1], "api-h", { type: "ClusterIP", ip: "None", ports: "80/TCP", age: "2m" }, { label: "Service api-h", badges: q.svcH.badges ?? [badge("clusterIP: None", "info")], status: q.svcH.status }));
  }
  if (q.ext) {
    out.push(service("svc-ext", ...SVC22_SIDE, "ext", { type: "ExternalName", ip: "—", ports: "—", age: "2m" }, { label: "Service ext", badges: [badge("CNAME example.com", "info")], status: q.ext.status }));
    out.push(box("ext", ...EXT22_AT, "cloud", "example.com", { size: "md", tone: "zinc", status: q.ext.extStatus }));
  }
  if (q.users) out.push(users("users", ...USERS22_AT, 4, "cliente 172.27.0.6"));
  return out;
}

const stage22 = (q: Q22, links: IsoLink[] = [], flows: IsoFlow[] = []): SceneStep["stage"] => ({ mode: "iso", entities: entidades22(q), links, flows });
const m22 = (a: string | number, b: string | number, c: string | number, tone?: Metric["tone"]): Metric[] => [
  { id: "a", label: "Respostas DNS", value: a },
  { id: "b", label: "Quem escolhe", value: b },
  { id: "c", label: "IP visto pelo pod", value: c, tone },
];

const NSLOOKUP_H = "Name:\tapi-h.default.svc.cluster.local\nAddress: 10.42.3.24\nName:\tapi-h.default.svc.cluster.local\nAddress: 10.42.2.32\nName:\tapi-h.default.svc.cluster.local\nAddress: 10.42.1.24";
const WHOAMI = (pod: string, remote: string): string => `Hostname: ${pod}\nRemoteAddr: ${remote}`;

export const headlessExternalNameETrafficPolicy: SceneDef = {
  title: "Headless, ExternalName e traffic policies",
  summary: "O Service headless devolve os IPs dos pods ao DNS, o ExternalName é só um CNAME (com o problema do Host), e o externalTrafficPolicy Local preserva o IP de origem e evita o segundo salto, ao custo de nodes sem pod e de distribuição desigual.",
  shell: "kubectl",
  goals: [
    { text: "Comparar ClusterIP e headless no DNS", step: 2 },
    { text: "Entender por que o ExternalName é só um CNAME", step: 4 },
    { text: "Ver o IP de origem se perder com externalTrafficPolicy Cluster", step: 6 },
    { text: "Usar Local e entender o custo", step: 8 },
  ],
  steps: [
    // 1
    {
      kind: "contexto",
      nav: "ClusterIP",
      title: "O ClusterIP esconde os pods atrás de um IP",
      body: [
        "Com um Service comum, o DNS devolve **um** endereço, o ClusterIP, e o kube-proxy escolhe o pod. Para clientes simples é ótimo, mas o cliente não sabe quantos pods existem nem quais são.",
        "Há casos em que isso atrapalha: um cliente gRPC que balanceia sozinho, um banco em que cada membro tem papel próprio, ou uma API que ainda está fora do cluster.",
      ],
      changes: ["DNS devolve 1 IP (o ClusterIP)", "kube-proxy escolhe o pod"],
      metrics: m22(1, "kube-proxy", "IP do pod de origem"),
      focus: ["cli", "svc", "n2"],
      terminal: { suggest: ["kubectl exec cli -- nslookup api.default.svc.cluster.local", "kubectl get pods -o wide"], outputs: { "kubectl exec cli -- nslookup api.default.svc.cluster.local": "Name:\tapi.default.svc.cluster.local\nAddress: 10.43.12.235" } },
      stage: stage22({ cli: { n: 1, slot: "B" }, svc: {}, proxies: true }, [link("cli", "svc", { tone: "violet" }), link("svc", "pa", { style: "dashed", tone: "violet" }), link("svc", "pb", { style: "dashed", tone: "violet" })], [flow("cli", "svc", 1, { via: ["kp1"] })]),
    },
    // 2
    {
      kind: "solucao",
      nav: "Headless",
      title: "clusterIP: None devolve os IPs dos pods",
      body: [
        "Em um Service **headless**, o DNS devolve um registro A por pod pronto: no teste, `api-h` respondeu `10.42.3.24`, `10.42.2.32` e `10.42.1.24`. Não há IP virtual, nem regra do kube-proxy, nem DNAT.",
        "O cliente conecta **direto** no pod e escolhe qual. É o `dnsrr` do Swarm (aula 24 de Docker): a lista de IPs para quem balanceia sozinho, e a base dos nomes `db-0.db` de um StatefulSet.",
      ],
      cmd: "kubectl exec cli -- nslookup api-h.default.svc.cluster.local",
      changes: ["+ Service api-h (clusterIP: None)", "DNS devolve 3 IPs", "Cliente conecta direto, sem kube-proxy"],
      metrics: m22(3, "o cliente", "IP do pod de origem", "ok"),
      focus: ["svc-h", "cli", "pa", "pb"],
      terminal: { suggest: ["kubectl exec cli -- nslookup api-h.default.svc.cluster.local"], outputs: { "kubectl exec cli -- nslookup api-h.default.svc.cluster.local": NSLOOKUP_H } },
      stage: stage22(
        { cli: { n: 1, slot: "B" }, svcH: { status: "new" }, proxies: true },
        [link("svc-h", "pa", { style: "dashed", tone: "violet" }), link("svc-h", "pb", { style: "dashed", tone: "violet" })],
        [flow("cli", "pa", 1), flow("cli", "pb", 1)],
      ),
    },
    // 3
    {
      kind: "problema",
      nav: "Lista velha",
      title: "O cliente precisa renovar a lista",
      body: [
        "O pod `api-b` foi recriado e ganhou outro IP. O cliente que guardou os IPs antigos continua conectando em `10.42.2.32`, que não existe mais: conexão recusada ou pendurada até o timeout.",
        "O JDK guarda respostas de DNS em cache (30 s por padrão); o cliente deve re-resolver o nome com um TTL curto, e o pool de conexões precisa descartar as quebradas.",
      ],
      callout: { kind: "atencao", text: "Com headless, a lista de IPs é responsabilidade do cliente: sem re-resolver, o cliente fala com pods que já saíram." },
      changes: ["api-b recriado com IP novo", "Cliente tenta o IP antigo", "Conexão falha"],
      metrics: m22(3, "o cliente", "IP do pod de origem", "warn"),
      focus: ["pb", "cli"],
      terminal: { suggest: ["kubectl get pods -o wide"] },
      stage: stage22(
        { cli: { n: 1, slot: "B" }, svcH: {}, proxies: true, pods: [AP("pa", 2, "A", "10.42.1.24", "api-84b957d8b8-6f4wh"), AP("pb", 3, "A", "10.42.2.40", "api-84b957d8b8-x9k2m", { status: "new", badges: [badge("IP novo", "info")] })] },
        [link("svc-h", "pa", { style: "dashed", tone: "violet" }), link("svc-h", "pb", { style: "dashed", tone: "violet" })],
        [flow("cli", "pa", 1), flow("cli", "pb", 1, { kind: "bad" })],
      ),
    },
    // 4
    {
      kind: "conceito",
      nav: "ExternalName",
      title: "ExternalName: um nome interno para algo de fora",
      body: [
        "Um Service `ExternalName` não tem selector, IP, porta nem endpoint: o DNS do cluster devolve um **CNAME**. No teste, `ext` respondeu `canonical name = example.com`, e o cliente chega a `example.com` pelo caminho normal de saída do cluster.",
        "Serve para dar um nome estável a uma dependência externa e migrá-la para dentro do cluster depois, trocando só o Service. Não há proxy: nada de balanceamento, health check ou `port`.",
      ],
      changes: ["+ Service ext (ExternalName)", "+ example.com fora do cluster", "DNS devolve um CNAME"],
      metrics: m22("CNAME", "o DNS", "sem proxy"),
      focus: ["svc-ext", "ext", "cli"],
      terminal: { suggest: ["kubectl exec cli -- nslookup ext.default.svc.cluster.local"], outputs: { "kubectl exec cli -- nslookup ext.default.svc.cluster.local": "ext.default.svc.cluster.local\tcanonical name = example.com\nName:\texample.com\nAddress: 104.20.23.154" } },
      stage: stage22({ cli: { n: 1, slot: "B" }, ext: { status: "new" }, proxies: true }, [link("svc-ext", "ext", { style: "dashed", tone: "violet", label: "CNAME" })], [flow("cli", "ext", 1, { kind: "data" })]),
    },
    // 5
    {
      kind: "problema",
      nav: "Host e TLS",
      title: "O Host continua sendo o nome do Service",
      body: [
        "Como não há proxy, a requisição sai com `Host: ext`. O destino (`example.com`) respondeu **403**; com `-H \"Host: example.com\"`, respondeu **200**. Com HTTPS, o certificado é de `example.com`, e a validação por `ext` falha.",
        "A saída é usar o nome real na URL e no SNI. Em Java, o `HttpClient` nem deixa trocar o cabeçalho `Host` (é restrito), então ele exige o nome real na URL.",
      ],
      callout: { kind: "atencao", text: "ExternalName é só DNS: o Host, o SNI e o TLS seguem o nome interno, e muitos destinos recusam." },
      changes: ["Requisição com Host: ext", "Destino responde 403", "Com o Host certo: 200"],
      metrics: m22("CNAME", "o DNS", "403 / 200", "warn"),
      focus: ["ext", "svc-ext"],
      terminal: {
        suggest: ["kubectl exec cli -- curl -s -o /dev/null -w '%{http_code}\\n' http://ext/", "kubectl exec cli -- curl -s -o /dev/null -w '%{http_code}\\n' -H 'Host: example.com' http://ext/"],
        outputs: { "kubectl exec cli -- curl -s -o /dev/null -w '%{http_code}\\n' http://ext/": "403", "kubectl exec cli -- curl -s -o /dev/null -w '%{http_code}\\n' -H 'Host: example.com' http://ext/": "200" },
      },
      stage: stage22({ cli: { n: 1, slot: "B" }, ext: { extStatus: "warn" }, proxies: true }, [link("svc-ext", "ext", { style: "dashed", tone: "rose", label: "Host: ext" })], [flow("cli", "ext", 1, { kind: "bad", label: "403" })]),
    },
    // 6
    {
      kind: "problema",
      nav: "IP perdido",
      title: "Cluster: o pod vê o IP do node, não o do cliente",
      body: [
        "Um cliente externo (`172.27.0.6`) acessa o **NodePort** do `node-1`, que não tem pod. Com `externalTrafficPolicy: Cluster` (o padrão), o kube-proxy encaminha para um pod de outro node e faz **SNAT** para esconder a rota de volta.",
        "O pod `api-b` registrou `RemoteAddr: 10.42.0.0`, o IP do node de entrada: o cliente real sumiu dos logs, e houve um **segundo salto** entre nodes.",
      ],
      changes: ["Cliente → NodePort do node-1 (sem pod)", "SNAT para o IP do node", "Segundo salto até o node-3"],
      metrics: m22(1, "kube-proxy", "10.42.0.0 (do node)", "bad"),
      focus: ["users", "kp1", "pb"],
      terminal: {
        suggest: ["curl -s http://node-1:30080/ | grep -E 'Hostname|RemoteAddr'"],
        outputs: { "curl -s http://node-1:30080/ | grep -E 'Hostname|RemoteAddr'": WHOAMI("api-84b957d8b8-8v6pw", "10.42.0.0:25117") },
      },
      stage: stage22(
        { users: true, proxies: true, svc: { badges: [badge("NodePort 30080", "info"), badge("policy: Cluster", "warn")] }, pods: [AP("pa", 2, "A", "10.42.1.24", "api-84b957d8b8-6f4wh"), AP("pb", 3, "A", "10.42.2.32", "api-84b957d8b8-8v6pw", { status: "warn", badges: [badge("origem 10.42.0.0", "bad")] })] },
        [link("users", "kp1", { tone: "violet" })],
        [flow("users", "pb", 2, { via: ["kp1"], kind: "heavy" })],
      ),
    },
    // 7
    {
      kind: "solucao",
      nav: "Local",
      title: "Local: sem segundo salto e com o IP do cliente",
      body: [
        "Com `externalTrafficPolicy: Local`, o node só encaminha para pods **dele mesmo**, sem SNAT: o `api-a` do node-2 registrou `RemoteAddr: 172.27.0.6`, o cliente de verdade, e não há segundo salto.",
        "O custo: o `node-1`, sem pod local, **não respondeu**. Em um LoadBalancer, o `healthCheckNodePort` (no teste, `32300`) avisa ao balanceador quais nodes têm pod pronto, e só eles recebem tráfego.",
      ],
      callout: { kind: "chave", text: "Local preserva o IP de origem e evita o salto, mas só nodes com pod respondem: o health check do balanceador resolve isso." },
      cmd: "kubectl patch svc api-np -p '{\"spec\":{\"externalTrafficPolicy\":\"Local\"}}'",
      changes: ["policy: Local", "node-2 atende com o IP real do cliente", "node-1 sem pod: sem resposta"],
      metrics: m22(1, "pod local", "172.27.0.6 (cliente)", "ok"),
      focus: ["users", "pa", "kp1"],
      terminal: {
        suggest: ["curl -s http://node-2:30080/ | grep -E 'Hostname|RemoteAddr'", "curl -s -m4 http://node-1:30080/"],
        outputs: { "curl -s http://node-2:30080/ | grep -E 'Hostname|RemoteAddr'": WHOAMI("api-84b957d8b8-6f4wh", "172.27.0.6:53914"), "curl -s -m4 http://node-1:30080/": "curl: (28) Operation timed out" },
      },
      stage: stage22(
        { users: true, proxies: true, svc: { badges: [badge("NodePort 30080", "info"), badge("policy: Local", "ok")] }, nodeStatus: { 1: "muted" }, pods: [AP("pa", 2, "A", "10.42.1.24", "api-84b957d8b8-6f4wh", { status: "hi", badges: [badge("origem 172.27.0.6", "ok")] }), AP("pb", 3, "A", "10.42.2.32", "api-84b957d8b8-8v6pw")] },
        [link("users", "kp2", { tone: "violet" }), link("users", "kp1", { style: "dashed", tone: "rose" })],
        [flow("users", "pa", 2, { via: ["kp2"], kind: "heavy" }), flow("users", "kp1", 1, { kind: "bad" })],
      ),
    },
    // 8
    {
      kind: "tradeoff",
      nav: "Desigual",
      title: "O balanceador divide por node, não por pod",
      body: [
        "Com `Local`, o balanceador externo reparte o tráfego **entre os nodes** que têm pod. Com dois pods no node-2 e um no node-3, cada node recebe 50%: os pods do node-2 ficam com 25% cada, e o do node-3 com 50%.",
        "Para evitar a distorção, espalhe os pods de forma uniforme (`topologySpreadConstraints`) ou aceite a diferença. É o preço de preservar o IP e evitar o salto.",
      ],
      changes: ["2 pods no node-2, 1 no node-3", "Cargas: 25%, 25% e 50%"],
      metrics: m22(1, "pod local", "172.27.0.6", "warn"),
      focus: ["pa", "pc", "pb"],
      terminal: { suggest: ["kubectl get pods -o wide"] },
      stage: stage22(
        { users: true, proxies: true, nodeStatus: { 1: "muted" }, svc: { badges: [badge("policy: Local", "ok")] }, pods: [AP("pa", 2, "A", "10.42.1.24", "api-84b957d8b8-6f4wh", { meter: 25 }), AP("pc", 2, "B", "10.42.1.30", "api-84b957d8b8-q2j5k", { meter: 25 }), AP("pb", 3, "A", "10.42.2.32", "api-84b957d8b8-8v6pw", { meter: 50, status: "warn" })] },
        [link("users", "kp2", { tone: "violet" }), link("users", "kp3", { tone: "violet" })],
        [flow("users", "pa", 1, { via: ["kp2"] }), flow("users", "pc", 1, { via: ["kp2"] }), flow("users", "pb", 2, { via: ["kp3"], kind: "heavy" })],
      ),
    },
    // 9
    {
      kind: "conceito",
      nav: "Tráfego interno",
      title: "internalTrafficPolicy e trafficDistribution",
      body: [
        "O mesmo vale por dentro: com `internalTrafficPolicy: Local` (estável desde a 1.26), um pod do node-3 chamando o Service falou **só com o pod do node-3** (6 de 6 conexões no teste); sem pod local, a conexão é descartada. É o jeito de falar com o agente do node.",
        "O `trafficDistribution` (`PreferSameZone`, `PreferSameNode`) é só uma **preferência**: usa o endpoint próximo e, na falta, qualquer outro. Reduz latência e custo entre zonas sem o risco de descartar.",
      ],
      cmd: "kubectl patch svc api -p '{\"spec\":{\"internalTrafficPolicy\":\"Local\"}}'",
      changes: ["internalTrafficPolicy: Local", "cli (node-3) fala só com o pod do node-3"],
      metrics: m22(1, "pod local", "IP do pod do cli", "ok"),
      focus: ["cli", "pb"],
      terminal: {
        suggest: ["kubectl exec cli -- sh -c 'for i in $(seq 1 6); do curl -s http://api/ | grep Hostname; done | sort | uniq -c'"],
        outputs: { "kubectl exec cli -- sh -c 'for i in $(seq 1 6); do curl -s http://api/ | grep Hostname; done | sort | uniq -c'": "      6 Hostname: api-84b957d8b8-8v6pw" },
      },
      stage: stage22(
        { cli: { n: 3, slot: "B", status: "hi" }, proxies: true, svc: { badges: [badge("internal: Local", "ok")] } },
        [link("svc", "pa", { style: "dashed", tone: "zinc" }), link("svc", "pb", { tone: "violet" })],
        [flow("cli", "pb", 2, { via: ["kp3"] })],
      ),
    },
    // 10
    {
      kind: "resumo",
      nav: "Resumo",
      title: "O que ficou",
      body: [
        "**Headless** devolve os IPs dos pods ao DNS e deixa o cliente escolher; **ExternalName** é um CNAME sem proxy, com o problema do Host e do TLS; `Local` preserva o IP de origem e evita o segundo salto, mas só nodes com pod respondem e a carga pode ficar desigual.",
        "O `trafficDistribution` é a versão flexível, só uma preferência de proximidade. Em cada caso, a escolha é entre simplicidade do ClusterIP e controle do cliente ou da rede.",
      ],
      changes: ["Quatro formas de descoberta e tráfego", "Nada em destaque"],
      metrics: m22(3, "depende", "depende", "ok"),
      focus: ["svc-h", "cli", "pa"],
      terminal: { suggest: ["kubectl get svc"], outputs: { "kubectl get svc": "NAME     TYPE           CLUSTER-IP     EXTERNAL-IP   PORT(S)   AGE\napi      ClusterIP      10.43.12.235   <none>        80/TCP    8m\napi-h    ClusterIP      None           <none>        80/TCP    2m\next      ExternalName   <none>         example.com   <none>    2m" } },
      stage: stage22({ cli: { n: 1, slot: "B" }, svc: {}, svcH: {}, proxies: true }, [link("svc", "pa", { style: "dashed", tone: "violet" }), link("svc", "pb", { style: "dashed", tone: "violet" }), link("svc-h", "pb", { style: "dashed", tone: "violet" })], [flow("cli", "pa", 1, { via: ["svc"] })]),
    },
  ],
};

// =====================================================================================
// Cena 23: canário e blue-green só com Services (isométrica, grupos de pods como caixas)
// =====================================================================================

type Q23 = {
  v1?: { pods: number; status?: Status; badges?: Badge[]; meter?: number; label?: string };
  v2?: { pods: number; status?: Status; badges?: Badge[]; meter?: number; label?: string };
  svc?: { label?: string; badges?: Badge[]; status?: Status; name?: string };
  preview?: boolean;
  users?: { label?: string; status?: Status };
  gateway?: { badges?: Badge[]; status?: Status };
};

const U23 = at(0, 0);
const S23 = at(0, 9);
const V1_23 = at(-6, 19);
const V2_23 = at(6, 19);
const PREV23 = at(13, 9);

function entidades23(q: Q23): IsoEntity[] {
  const out: IsoEntity[] = [];
  if (q.users) out.push(users("users", U23[0], U23[1], 5, q.users.label ?? "usuários"));
  if (q.gateway) out.push(box("gw", ...at(0, 9), "router", "Gateway / Ingress", { size: "md", tone: "ember", status: q.gateway.status, badges: q.gateway.badges }));
  if (q.svc) out.push(service("svc", ...S23, q.svc.name ?? "web", { type: "ClusterIP", ip: "10.43.201.5", ports: "80/TCP", age: "9m" }, { label: q.svc.label ?? "Service web", badges: q.svc.badges, status: q.svc.status }));
  if (q.v1) out.push(box("v1", ...V1_23, "layers", q.v1.label ?? `web-v1 (${q.v1.pods})`, { size: "md", tone: "arcane", status: q.v1.status, badges: q.v1.badges, meter: q.v1.meter }));
  if (q.v2) out.push(box("v2", ...V2_23, "layers", q.v2.label ?? `web-v2 (${q.v2.pods})`, { size: "md", tone: "mana", status: q.v2.status, badges: q.v2.badges, meter: q.v2.meter }));
  if (q.preview) out.push(service("svc-verde", ...PREV23, "web-verde", { type: "ClusterIP", ip: "10.43.201.9", ports: "80/TCP", age: "2m" }, { label: "Service web-verde", badges: [badge("versao=v2", "info")] }));
  return out;
}

const stage23 = (q: Q23, links: IsoLink[] = [], flows: IsoFlow[] = []): SceneStep["stage"] => ({ mode: "iso", entities: entidades23(q), links, flows });
const m23 = (v1: number | string, v2: number | string, fatia: string, tone?: Metric["tone"]): Metric[] => [
  { id: "v1", label: "Pods v1", value: v1 },
  { id: "v2", label: "Pods v2", value: v2 },
  { id: "fatia", label: "Conexões na v2", value: fatia, tone },
];
const SEL_WEB = badge("selector app=web", "info");

export const canaryEBlueGreen: SceneDef = {
  title: "Canário e blue-green só com Services",
  summary: "Nove pods v1 e um v2 sob o mesmo selector dão cerca de 10% das conexões novas à v2 (por conexão, não por requisição); trocar o selector vira a chave do blue-green; e as limitações levam a Gateway API, mesh e Argo Rollouts.",
  shell: "kubectl",
  goals: [
    { text: "Fazer um canário só com o número de réplicas", step: 2 },
    { text: "Entender por que a fatia é por conexão", step: 4 },
    { text: "Virar a chave do blue-green trocando o selector", step: 7 },
    { text: "Saber quando passar a ferramentas melhores", step: 9 },
  ],
  steps: [
    // 1
    {
      kind: "contexto",
      nav: "v1 em produção",
      title: "A versão 1 atende todo o tráfego",
      body: [
        "O Service `web` seleciona `app=web`, e os nove pods da `v1` (Deployment `web-v1`) são os endpoints. Tudo funciona, mas a `v2` está pronta e o rolling update só diria se ela é boa **depois** de trocar todos os pods.",
        "O objetivo: mostrar a `v2` a uma fatia pequena do tráfego primeiro, com poucas ferramentas além do Service.",
      ],
      changes: ["9 pods v1 atendendo", "Service web com selector app=web"],
      metrics: m23(9, 0, "0%", "ok"),
      focus: ["svc", "v1"],
      terminal: { suggest: ["kubectl get deploy"], outputs: { "kubectl get deploy": "NAME     READY   UP-TO-DATE   AVAILABLE   AGE\nweb-v1   9/9     9            9           9m" } },
      stage: stage23({ users: {}, svc: { badges: [SEL_WEB] }, v1: { pods: 9, meter: 90 } }, [link("users", "svc", { tone: "violet" }), link("svc", "v1", { style: "dashed", tone: "violet" })], [flow("users", "v1", 3, { via: ["svc"] })]),
    },
    // 2
    {
      kind: "solucao",
      nav: "Canário: 1 pod",
      title: "Um pod v2 sob o mesmo selector",
      body: [
        "Um segundo Deployment, `web-v2`, com **1 réplica** e a label `app=web`, entra nos endpoints do mesmo Service: dez endpoints, nove da `v1` e um da `v2`.",
        "Cada conexão nova sorteia um dos dez, então a `v2` recebe cerca de **10%** das conexões. A fatia vem do **número de réplicas**: `novos / (antigos + novos)`.",
      ],
      cmd: "kubectl apply -f web-v2.yaml",
      changes: ["+ Deployment web-v2 (1 pod)", "10 endpoints no Service", "v2 recebe ~10%"],
      metrics: m23(9, 1, "10%", "warn"),
      focus: ["v2", "svc"],
      terminal: { suggest: ["kubectl get deploy", "kubectl get endpoints web"], outputs: { "kubectl get deploy": "NAME     READY   UP-TO-DATE   AVAILABLE   AGE\nweb-v1   9/9     9            9           9m\nweb-v2   1/1     1            1           30s", "kubectl get endpoints web": "NAME   ENDPOINTS                                                     AGE\nweb    10.42.1.27:8080,10.42.1.28:8080,10.42.2.40:8080 + 7 more...   9m" } },
      stage: stage23({ users: {}, svc: { badges: [SEL_WEB] }, v1: { pods: 9, meter: 90 }, v2: { pods: 1, status: "new", meter: 10 } }, [link("users", "svc", { tone: "violet" }), link("svc", "v1", { style: "dashed", tone: "violet" }), link("svc", "v2", { style: "dashed", tone: "violet" })], [flow("users", "v1", 3, { via: ["svc"] }), flow("users", "v2", 1, { via: ["svc"] })]),
    },
    // 3
    {
      kind: "conceito",
      nav: "Medindo",
      title: "300 conexões novas: 278 na v1 e 22 na v2",
      body: [
        "No laboratório, 300 conexões novas ao Service deram **278** respostas da `v1` e **22** da `v2`: 7,3%, dentro do esperado para um sorteio (o desvio padrão de 300 sorteios a 10% é de cerca de 5).",
        "O resultado é estatístico, como na aula 21: perto de 10% com muitas conexões, mas nunca exato.",
      ],
      changes: ["Distribuição medida: 278 / 22"],
      metrics: m23(9, 1, "7,3%", "ok"),
      focus: ["v1", "v2"],
      terminal: {
        suggest: ["kubectl exec cli -- sh -c 'for i in $(seq 1 300); do curl -s http://web/ | grep -m1 Name; done | sort | uniq -c'"],
        outputs: { "kubectl exec cli -- sh -c 'for i in $(seq 1 300); do curl -s http://web/ | grep -m1 Name; done | sort | uniq -c'": "    278 Name: v1\n     22 Name: v2" },
      },
      stage: stage23({ users: {}, svc: { badges: [SEL_WEB] }, v1: { pods: 9, badges: [badge("278", "info")] }, v2: { pods: 1, badges: [badge("22", "info")] } }, [link("svc", "v1", { style: "dashed", tone: "violet" }), link("svc", "v2", { style: "dashed", tone: "violet" })], [flow("users", "v1", 3, { via: ["svc"] }), flow("users", "v2", 1, { via: ["svc"] })]),
    },
    // 4
    {
      kind: "problema",
      nav: "Por conexão",
      title: "Uma conexão keep-alive cai inteira em um pod",
      body: [
        "O sorteio acontece **por conexão**. Um cliente com keep-alive (ou HTTP/2) que abre uma conexão e manda 200 requisições manda as 200 ao mesmo pod: a fatia real daquele cliente é 0% ou 100% para a `v2`, e não 10%.",
        "No teste, um único `curl` com seis URLs mandou as seis para o mesmo pod. Quem tem poucos clientes de conexão longa vê um canário que não se parece com o planejado.",
      ],
      callout: { kind: "atencao", text: "Réplicas controlam a fatia de conexões novas, não de requisições." },
      changes: ["Cliente keep-alive: 200 requisições, 1 conexão", "Todas na v2 (ou todas na v1)"],
      metrics: m23(9, 1, "0% ou 100%", "bad"),
      focus: ["users", "v2"],
      terminal: {
        suggest: ["kubectl exec cli -- sh -c 'curl -s http://web/ http://web/ http://web/ http://web/ http://web/ http://web/ | grep Name | sort | uniq -c'"],
        outputs: { "kubectl exec cli -- sh -c 'curl -s http://web/ http://web/ http://web/ http://web/ http://web/ http://web/ | grep Name | sort | uniq -c'": "      6 Name: v1" },
      },
      stage: stage23({ users: { label: "cliente keep-alive" }, svc: { badges: [SEL_WEB] }, v1: { pods: 9, status: "muted" }, v2: { pods: 1, status: "warn", meter: 100 } }, [link("users", "svc", { tone: "violet" }), link("svc", "v2", { tone: "rose" })], [flow("users", "v2", 4, { via: ["svc"], kind: "heavy" })]),
    },
    // 5
    {
      kind: "tradeoff",
      nav: "Granularidade",
      title: "A fatia é 1/N: 5% custam 20 pods",
      body: [
        "Para 5%, são **19 pods `v1` e 1 `v2`** (20 no total); para 1%, 99 mais 1. Uma fatia pequena exige muitas réplicas, e o mínimo de um pod novo limita o ajuste.",
        "O **autoscaler** também quebra a conta: se o HPA escala só a `v1` para 20 réplicas, a `v2` cai de 10% para 4,8%, sem ninguém decidir. E não há como escolher **quem** entra no canário.",
      ],
      changes: ["5% pedem 19 + 1 pods", "HPA na v1 muda a fatia da v2"],
      metrics: m23(19, 1, "5%", "warn"),
      focus: ["v1", "v2"],
      terminal: { suggest: ["kubectl scale deploy web-v1 --replicas=19"], outputs: { "kubectl scale deploy web-v1 --replicas=19": "deployment.apps/web-v1 scaled" } },
      stage: stage23({ users: {}, svc: { badges: [SEL_WEB] }, v1: { pods: 19, meter: 95, badges: [badge("19 pods", "warn")] }, v2: { pods: 1, meter: 5, badges: [badge("1 pod = 5%", "info")] } }, [link("svc", "v1", { style: "dashed", tone: "violet" }), link("svc", "v2", { style: "dashed", tone: "violet" })], [flow("users", "v1", 4, { via: ["svc"] }), flow("users", "v2", 1, { via: ["svc"] })]),
    },
    // 6
    {
      kind: "conceito",
      nav: "Blue-green",
      title: "Blue-green: duas versões completas e um seletor",
      body: [
        "No **blue-green**, as duas versões rodam completas (9 pods cada), e o Service escolhe uma pelo selector: `app=web, versao=v1`. A `v2` (verde) recebe zero tráfego de produção, mas pode ser testada por um Service separado, o `web-verde`.",
        "O custo é o dobro de capacidade durante a janela, e o banco de dados precisa servir às duas versões.",
      ],
      changes: ["+ web-v2 com 9 pods (verde)", "Service web: selector versao=v1", "+ Service web-verde (preview)"],
      metrics: m23(9, 9, "0%", "ok"),
      focus: ["svc", "v2", "svc-verde"],
      terminal: { suggest: ["kubectl get svc web-bg -o wide"], outputs: { "kubectl get svc web-bg -o wide": "NAME     TYPE        CLUSTER-IP     EXTERNAL-IP   PORT(S)   AGE   SELECTOR\nweb-bg   ClusterIP   10.43.201.5    <none>        80/TCP    9s    app=web,versao=v1" } },
      stage: stage23({ users: {}, svc: { name: "web-bg", label: "Service web", badges: [badge("versao=v1", "info")] }, v1: { pods: 9, label: "azul · web-v1 (9)", meter: 90 }, v2: { pods: 9, label: "verde · web-v2 (9)", status: "new" }, preview: true }, [link("users", "svc", { tone: "violet" }), link("svc", "v1", { tone: "violet" }), link("svc-verde", "v2", { style: "dashed", tone: "violet" })], [flow("users", "v1", 3, { via: ["svc"] })]),
    },
    // 7
    {
      kind: "solucao",
      nav: "Virar a chave",
      title: "Trocar o selector manda tudo para a v2",
      body: [
        "`kubectl patch svc web-bg -p '{\"spec\":{\"selector\":{\"app\":\"web\",\"versao\":\"v2\"}}}'` troca o selector: o EndpointSlice passa dos endpoints da `v1` aos da `v2` de uma vez. No teste, 10 de 10 requisições novas foram para a `v1` antes e 10 de 10 para a `v2` depois.",
        "O rollback é o mesmo patch ao contrário, e a `v1` continua de pé, pronta para voltar.",
      ],
      cmd: "kubectl patch svc web-bg -p '{\"spec\":{\"selector\":{\"app\":\"web\",\"versao\":\"v2\"}}}'",
      changes: ["selector versao=v1 → versao=v2", "Todo o tráfego novo na v2", "v1 guardada para o rollback"],
      metrics: m23(9, 9, "100%", "ok"),
      focus: ["svc", "v2", "v1"],
      terminal: {
        suggest: ["kubectl exec cli -- sh -c 'for i in $(seq 1 10); do curl -s http://web-bg/ | grep -m1 Name; done | sort | uniq -c'"],
        outputs: { "kubectl exec cli -- sh -c 'for i in $(seq 1 10); do curl -s http://web-bg/ | grep -m1 Name; done | sort | uniq -c'": "     10 Name: v2" },
      },
      stage: stage23({ users: {}, svc: { name: "web-bg", label: "Service web", badges: [badge("versao=v2", "ok")], status: "hi" }, v1: { pods: 9, label: "azul · web-v1 (9)", status: "muted" }, v2: { pods: 9, label: "verde · web-v2 (9)", meter: 90 }, preview: true }, [link("users", "svc", { tone: "violet" }), link("svc", "v2", { tone: "violet" })], [flow("users", "v2", 3, { via: ["svc"] })]),
    },
    // 8
    {
      kind: "problema",
      nav: "Conexões abertas",
      title: "A chave vira, mas as conexões abertas não",
      body: [
        "O conntrack mantém as conexões já abertas no pod antigo: o tráfego **novo** vai à `v2`, mas clientes com keep-alive continuam na `v1` até a conexão fechar. A troca não é instantânea para eles.",
        "A `v1` precisa continuar viva até o tráfego baixar. Apagá-la na hora derruba essas conexões, e o `preStop` da aula 12 passa a importar.",
      ],
      callout: { kind: "atencao", text: "Não apague a versão antiga logo depois da troca: conexões abertas ainda estão nela." },
      changes: ["Cliente antigo ainda na v1", "Novos clientes na v2"],
      metrics: m23(9, 9, "100% das novas", "warn"),
      focus: ["v1", "v2"],
      terminal: { suggest: ["kubectl get deploy"], outputs: { "kubectl get deploy": "NAME     READY   UP-TO-DATE   AVAILABLE   AGE\nweb-v1   9/9     9            9           12m\nweb-v2   9/9     9            9           3m" } },
      stage: stage23({ users: {}, svc: { name: "web-bg", label: "Service web", badges: [badge("versao=v2", "ok")] }, v1: { pods: 9, label: "azul · web-v1 (9)", status: "warn", badges: [badge("conexões abertas", "warn")] }, v2: { pods: 9, label: "verde · web-v2 (9)", meter: 90 } }, [link("users", "svc", { tone: "violet" }), link("svc", "v2", { tone: "violet" })], [flow("users", "v2", 3, { via: ["svc"] }), flow("users", "v1", 1, { kind: "heavy" })]),
    },
    // 9
    {
      kind: "tradeoff",
      nav: "Próximos passos",
      title: "Quando o Service não basta",
      body: [
        "Sem peso fino, sem roteamento por cabeçalho e sem análise automática, o Service chega ao limite. **Ingress** com canário por peso e **Gateway API** (`backendRefs` com `weight`) dão 95/5 sem multiplicar pods; um **service mesh** roteia por cabeçalho e por requisição.",
        "O **Argo Rollouts** automatiza os passos (5%, 25%, 100%), consulta as métricas e reverte sozinho; sem roteador de tráfego, ele usa a mesma estratégia por réplicas que esta aula mostrou.",
      ],
      changes: ["+ Gateway com pesos 95/5", "Roteamento por cabeçalho e por requisição"],
      metrics: m23(9, 1, "5% (peso)", "ok"),
      focus: ["gw", "v1", "v2"],
      terminal: { suggest: ["kubectl get deploy"] , outputs: { "kubectl get deploy": "NAME     READY   UP-TO-DATE   AVAILABLE   AGE\nweb-v1   9/9     9            9           9m\nweb-v2   1/1     1            1           30s" } },
      stage: stage23({ users: {}, gateway: { status: "new", badges: [badge("v1 95% · v2 5%", "info")] }, v1: { pods: 9 }, v2: { pods: 1 } }, [link("users", "gw", { tone: "ember" }), link("gw", "v1", { tone: "arcane" }), link("gw", "v2", { tone: "mana" })], [flow("users", "v1", 3, { via: ["gw"] }), flow("users", "v2", 1, { via: ["gw"] })]),
    },
    // 10
    {
      kind: "resumo",
      nav: "Resumo",
      title: "O que ficou",
      body: [
        "**Canário só com Services**: pods de duas versões sob o mesmo selector dão `novos / (antigos + novos)` das **conexões novas**; **blue-green**: trocar o selector vira o tráfego de uma vez, com a versão antiga à mão para voltar.",
        "Os limites (fatia 1/N, conexão e não requisição, sem critério de quem entra, sem análise) levam a Gateway API, mesh e Argo Rollouts.",
      ],
      changes: ["Canário por réplicas e blue-green por selector", "Nada em destaque"],
      metrics: m23(9, 1, "~10%", "ok"),
      focus: ["svc", "v1", "v2"],
      terminal: { suggest: ["kubectl get deploy"], outputs: { "kubectl get deploy": "NAME     READY   UP-TO-DATE   AVAILABLE   AGE\nweb-v1   9/9     9            9           9m\nweb-v2   1/1     1            1           30s" } },
      stage: stage23({ users: {}, svc: { badges: [SEL_WEB] }, v1: { pods: 9 }, v2: { pods: 1 } }, [link("svc", "v1", { style: "dashed", tone: "violet" }), link("svc", "v2", { style: "dashed", tone: "violet" })], [flow("users", "v1", 3, { via: ["svc"] }), flow("users", "v2", 1, { via: ["svc"] })]),
    },
  ],
};
