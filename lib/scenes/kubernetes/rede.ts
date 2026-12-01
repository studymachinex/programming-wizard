/**
 * Cenas do módulo "Rede do cluster" da trilha Kubernetes, aulas 32 a 34.
 * cniERedeDePods: pod do node-1 falando com pod do node-3 sem NAT, overlay x roteamento e MTU (iso, shell kubectl).
 * corednsENdots: o resolv.conf do pod e o custo do ndots:5, consulta a consulta (sequência, shell kubectl).
 * networkPolicies: default deny, liberação por label, E x OU e o DNS bloqueado sem querer (iso, shell kubectl).
 * As saídas do terminal vêm de um k3s 1.34.1 descartável de um node só (flannel VXLAN, CoreDNS 1.12.3 com o plugin log,
 * controller de NetworkPolicy do kube-router); os nomes de nodes e as fatias dos nodes 2 e 3 são ilustrativos.
 */
import type { Badge, IsoEntity, IsoFlow, IsoLink, Metric, SceneDef, SceneStep, SeqLane, SeqMessage, SeqNote, Status, Tone } from "../types";
import { box, flow, link, zone } from "../kit/common";
import { at, node, nodeRow, pod, podRes } from "../kit/k8s";

type Tone4 = "ok" | "warn" | "bad" | "info";
const badge = (text: string, tone: Tone4): Badge => ({ text, tone });

// =====================================================================================
// Cena 32: CNI e a rede plana de pods (isométrica)
// =====================================================================================

type Q32 = {
  labels?: [string, string, string];
  ips?: boolean; // IPs distintos 10.42.x.y (senão, o mesmo 172.17.0.2 nos três hosts)
  podStatus?: Partial<Record<"web-1" | "cache-1" | "api-1", Status>>;
  podBadges?: Partial<Record<"web-1" | "cache-1" | "api-1", Badge[]>>;
  cni?: boolean; // plugin CNI no node-1
  tunnels?: boolean; // interface vxlan nos nodes 1 e 3
  tunnelBadge?: Badge[];
  net?: boolean; // rede com roteadores (BGP)
  plugins?: boolean; // Flannel, Calico e Cilium
};

const NODE_LABELS = ["node-1", "node-2", "node-3"] as const;

function entidades32(q: Q32): IsoEntity[] {
  const out: IsoEntity[] = NODE_LABELS.map((n, i) => node(`n${i + 1}`, q.labels?.[i] ?? n, ...nodeRow(i)));
  const ip = (docker: string, k8s: string) => (q.ips ? k8s : docker);
  const p = (id: "web-1" | "cache-1" | "api-1", parent: string, ipAddr: string, nodeName: string, tone: Tone) =>
    pod(id, parent, "A", id, podRes(id, ipAddr, nodeName), { tone, status: q.podStatus?.[id], badges: q.podBadges?.[id] ?? [badge(ipAddr, q.ips ? "info" : "bad")] });
  out.push(
    p("web-1", "n1", ip("172.17.0.2", "10.42.0.4"), "node-1", "mana"),
    p("cache-1", "n2", ip("172.17.0.2", "10.42.1.5"), "node-2", "arcane"),
    p("api-1", "n3", ip("172.17.0.2", "10.42.2.7"), "node-3", "arcane"),
  );
  if (q.cni) {
    out.push(box("cni", 3.2, 0.7, "cog", "plugin CNI", { parent: "n1", size: "sm", tone: "ember", status: "new", badges: [badge("ADD", "info")] }));
  }
  if (q.tunnels) {
    out.push(
      box("vx1", 3.2, 0.7, "network", "vxlan", { parent: "n1", size: "sm", tone: "sky", badges: q.tunnelBadge ?? [badge("UDP 8472", "info")] }),
      box("vx3", 3.2, 0.7, "network", "vxlan", { parent: "n3", size: "sm", tone: "sky", badges: q.tunnelBadge ?? [badge("UDP 8472", "info")] }),
    );
  }
  if (q.net) out.push(box("net", ...at(10.4, -7), "router", "rede com rotas dos pods", { size: "md", tone: "ember", badges: [badge("BGP", "info")] }));
  if (q.plugins) {
    out.push(
      box("p-flannel", ...at(0, -8), "network", "Flannel", { size: "sm", tone: "zinc", badges: [badge("simples", "info")] }),
      box("p-calico", ...at(10.4, -8), "router", "Calico", { size: "sm", tone: "ember", badges: [badge("BGP + política", "info")] }),
      box("p-cilium", ...at(20.8, -8), "cpu", "Cilium", { size: "sm", tone: "rune", badges: [badge("eBPF", "info")] }),
    );
  }
  return out;
}

const stage32 = (q: Q32, links: IsoLink[] = [], flows: IsoFlow[] = []): SceneStep["stage"] => ({ mode: "iso", entities: entidades32(q), links, flows });

const m32 = (nat: string, mtu: string, extra: Metric = { id: "nodes", label: "Nodes", value: 3 }, tone?: Metric["tone"]): Metric[] => [
  { id: "nat", label: "NAT pod a pod", value: nat, tone },
  { id: "mtu", label: "MTU do pod", value: mtu },
  extra,
];

const GET_PODS_WIDE32 =
  "NAME      READY   STATUS    RESTARTS   AGE   IP          NODE\nweb-1     1/1     Running   0          5m    10.42.0.4   node-1\ncache-1   1/1     Running   0          5m    10.42.1.5   node-2\napi-1     1/1     Running   0          5m    10.42.2.7   node-3";

export const cniERedeDePods: SceneDef = {
  title: "CNI: a rede plana de pods, do node-1 ao node-3 sem NAT",
  summary: "O Kubernetes exige que todo pod alcance todo pod pelo IP, sem NAT; o plugin CNI dá o IP (uma fatia por node) e decide como o pacote cruza os nodes, com ou sem encapsulamento.",
  shell: "kubectl",
  goals: [
    { text: "Enunciar o modelo de rede plana", step: 3 },
    { text: "Ver quem cria o IP do pod (CNI e IPAM por node)", step: 5 },
    { text: "Comparar overlay e roteamento direto", step: 7 },
    { text: "Reconhecer o problema de MTU", step: 8 },
  ],
  steps: [
    // 1
    {
      kind: "contexto",
      nav: "Três nodes",
      title: "Três nodes, três pods, uma pergunta",
      body: [
        "Uma loja roda com o `web-1` no node-1, o `cache-1` no node-2 e o `api-1` no node-3. Cada node é uma máquina com a sua própria rede.",
        "Quando o `web-1` abre uma conexão com o `api-1`, qual endereço ele usa, e qual origem o `api-1` enxerga? A resposta define o que a aplicação pode assumir.",
      ],
      changes: ["3 nodes, 1 pod em cada"],
      metrics: m32("?", "?"),
      focus: ["web-1", "api-1"],
      stage: stage32({ ips: true }),
    },
    // 2
    {
      kind: "problema",
      nav: "Modelo do Docker",
      title: "No Docker, o IP do container não vale fora do host",
      body: [
        "Cada host Docker tem a sua bridge `docker0` e entrega IPs da mesma faixa: o `172.17.0.2` existe nos três hosts ao mesmo tempo. Para o `web-1` alcançar o `api-1` é preciso publicar uma porta no host e passar por **NAT** (`-p 8080:80`).",
        "Com dezenas de nodes, cada aplicação precisaria saber em qual host o vizinho caiu e qual porta ele publicou.",
      ],
      callout: { kind: "atencao", text: "IPs repetidos entre hosts e NAT no meio do caminho: é exatamente o que o Kubernetes proíbe." },
      changes: ["O mesmo IP 172.17.0.2 nos 3 hosts", "Pacote com NAT entre hosts"],
      metrics: m32("sim", "1500", { id: "ips", label: "IPs repetidos", value: "3 hosts", tone: "bad" }, "bad"),
      focus: ["web-1", "api-1"],
      stage: stage32({ podStatus: { "web-1": "bad", "cache-1": "bad", "api-1": "bad" } }, [], [flow("web-1", "api-1", 1, { kind: "heavy" })]),
    },
    // 3
    {
      kind: "conceito",
      nav: "Rede plana",
      title: "O contrato: todo pod alcança todo pod, sem NAT",
      body: [
        "O Kubernetes define um **modelo de rede**: cada pod tem um IP próprio, único no cluster; pods falam com pods de qualquer node sem NAT; e o IP que o pod vê como o seu é o que os outros veem. O `web-1` conecta no `10.42.2.7` como em uma LAN.",
        "O modelo **não** inclui Services (virtuais, aula 20) nem isolamento: a rede é plana e aberta até que uma NetworkPolicy (aula 34) diga o contrário.",
      ],
      callout: { kind: "chave", text: "A aplicação Java pode registrar o próprio IP em um sistema de descoberta: os outros pods conseguem usá-lo." },
      cmd: "kubectl get pods -o wide",
      changes: ["IPs distintos: 10.42.0.4, 10.42.1.5, 10.42.2.7", "Conexão direta, sem NAT"],
      metrics: m32("nenhum", "1450", { id: "ips", label: "IPs repetidos", value: 0, tone: "ok" }, "ok"),
      focus: ["web-1", "api-1"],
      terminal: { suggest: ["kubectl get pods -o wide"], outputs: { "kubectl get pods -o wide": GET_PODS_WIDE32 } },
      stage: stage32({ ips: true }, [], [flow("web-1", "api-1", 2)]),
    },
    // 4
    {
      kind: "conceito",
      nav: "Plugin CNI",
      title: "Quem dá o IP: o plugin CNI, chamado pelo runtime",
      body: [
        "O kubelet pede ao container runtime o **sandbox** do pod (o container `pause`, dono do namespace de rede); o runtime executa o plugin descrito em `/etc/cni/net.d/` com o comando `ADD`. O plugin cria o par de interfaces virtuais, liga o pod à bridge do node, pede um IP ao IPAM e programa as rotas.",
        "No laboratório (k3s), a cadeia era `flannel`, `portmap` (hostPort) e `bandwidth`. Sem nenhum plugin instalado, o node fica `NotReady` e o CoreDNS, `Pending`.",
      ],
      changes: ["+ plugin CNI no node-1", "ADD: veth, IP e rotas do pod"],
      metrics: m32("nenhum", "1450"),
      focus: ["cni", "web-1"],
      terminal: {
        suggest: ["kubectl get nodes"],
        outputs: { "kubectl get nodes": "NAME     STATUS   ROLES           AGE   VERSION\nnode-1   Ready    control-plane   6d    v1.34.1+k3s1\nnode-2   Ready    <none>          6d    v1.34.1+k3s1\nnode-3   Ready    <none>          6d    v1.34.1+k3s1" },
      },
      stage: stage32({ ips: true, cni: true }, [link("cni", "web-1", { style: "dashed", tone: "ember" })], [flow("cni", "web-1", 1)]),
    },
    // 5
    {
      kind: "conceito",
      nav: "IPAM por node",
      title: "Cada node recebe uma fatia (podCIDR) do bloco do cluster",
      body: [
        "O cluster tem um bloco para pods (no laboratório, `10.42.0.0/16`), e o kube-controller-manager o reparte em fatias, uma por node, gravadas em `node.spec.podCIDR`. O plugin sorteia os IPs **dentro da fatia do node**, sem consultar ninguém.",
        "Uma `/24` tem 254 IPs, e o kubelet aceita 110 pods por padrão. O número de fatias limita os nodes: um `/16` em `/24` dá 256 nodes, e isso não se muda depois sem recriar o cluster.",
      ],
      cmd: "kubectl get nodes -o custom-columns=NAME:.metadata.name,PODCIDR:.spec.podCIDR",
      changes: ["node-1 → 10.42.0.0/24", "node-2 → 10.42.1.0/24", "node-3 → 10.42.2.0/24"],
      metrics: m32("nenhum", "1450", { id: "ipsnode", label: "IPs por node", value: 254 }),
      focus: ["n1", "n3"],
      terminal: {
        suggest: ["kubectl get nodes -o custom-columns=NAME:.metadata.name,PODCIDR:.spec.podCIDR"],
        outputs: { "kubectl get nodes -o custom-columns=NAME:.metadata.name,PODCIDR:.spec.podCIDR": "NAME     PODCIDR\nnode-1   10.42.0.0/24\nnode-2   10.42.1.0/24\nnode-3   10.42.2.0/24" },
      },
      stage: stage32({ ips: true, labels: ["node-1 · 10.42.0.0/24", "node-2 · 10.42.1.0/24", "node-3 · 10.42.2.0/24"] }),
    },
    // 6
    {
      kind: "conceito",
      nav: "Overlay (VXLAN)",
      title: "Overlay: o pacote viaja dentro de um pacote UDP",
      body: [
        "Como a rede física não conhece `10.42.2.0/24`, o Flannel (como o Calico em modo IPIP/VXLAN e o Cilium em túnel) **encapsula** o pacote do pod em UDP (VXLAN, porta 8472) entre os IPs dos nodes. O node-3 desembrulha e entrega ao `api-1`.",
        "Funciona em qualquer infraestrutura, ao custo do cabeçalho extra e de um passo a mais por pacote.",
      ],
      cmd: "kubectl exec web-1 -- ip addr show eth0",
      changes: ["+ interface vxlan nos nodes 1 e 3", "Pacote encapsulado em UDP 8472"],
      metrics: m32("nenhum", "1450"),
      focus: ["vx1", "vx3"],
      terminal: {
        suggest: ["kubectl exec web-1 -- ip addr show eth0"],
        outputs: { "kubectl exec web-1 -- ip addr show eth0": "2: eth0@if7: <BROADCAST,MULTICAST,UP,LOWER_UP,M-DOWN> mtu 1450 qdisc noqueue qlen 1000\n    link/ether 42:0e:b8:50:ec:35 brd ff:ff:ff:ff:ff:ff\n    inet 10.42.0.4/24 brd 10.42.0.255 scope global eth0\n       valid_lft forever preferred_lft forever" },
      },
      stage: stage32({ ips: true, tunnels: true }, [link("vx1", "vx3", { style: "dashed", tone: "sky" })], [flow("web-1", "api-1", 2, { via: ["vx1", "vx3"], label: "UDP 8472" })]),
    },
    // 7
    {
      kind: "tradeoff",
      nav: "Roteamento direto",
      title: "Roteamento direto: sem túnel, mas a rede precisa saber as rotas",
      body: [
        "No outro modelo (Calico com BGP, Cilium em *native routing*, o VPC CNI da AWS), os nodes anunciam as fatias dos pods e a rede **roteia** o pacote como ele é, sem encapsulamento: mais rápido e com o MTU cheio.",
        "A contrapartida é de operação: roteadores, BGP ou uma tabela de rotas da nuvem precisam conhecer cada fatia. O overlay troca desempenho por independência da infraestrutura.",
      ],
      changes: ["− interfaces vxlan", "+ rede com as rotas dos pods (BGP)", "MTU do pod volta a 1500"],
      metrics: m32("nenhum", "1500", { id: "encap", label: "Encapsulamento", value: "nenhum", tone: "ok" }),
      focus: ["net", "web-1", "api-1"],
      stage: stage32({ ips: true, net: true, podBadges: { "web-1": [badge("10.42.0.4", "info")], "api-1": [badge("10.42.2.7", "info")] } }, [link("net", "n1", { style: "dashed", tone: "ember" }), link("net", "n3", { style: "dashed", tone: "ember" })], [flow("web-1", "api-1", 2, { via: ["net"] })]),
    },
    // 8
    {
      kind: "problema",
      nav: "MTU",
      title: "O encapsulamento come 50 bytes: o MTU do pod precisa baixar",
      body: [
        "O VXLAN soma 50 bytes de cabeçalhos, então o plugin configura o pod com MTU **1450** (1500 menos 50). Se alguém força 1500 no pod, um pacote cheio vira 1550 depois de encapsulado e não cabe no enlace.",
        "O sintoma é traiçoeiro: requisições pequenas funcionam, e a conexão **trava** em respostas grandes (o handshake TLS congela na hora do certificado). É o assunto da aula 21 da trilha Redes.",
      ],
      callout: { kind: "atencao", text: "`ping -M do -s 1422 <ip-do-pod>` testa o caminho (1422 + 28 = 1450). Se falha, o MTU está errado em algum trecho." },
      changes: ["Pod com MTU 1500 (errado)", "Pacote de 1550 bytes não cabe: descartado"],
      metrics: m32("nenhum", "1500 ≠ 1450", { id: "falha", label: "Respostas grandes", value: "travam", tone: "bad" }, "warn"),
      focus: ["web-1", "api-1"],
      terminal: {
        suggest: ["kubectl exec web-1 -- ip link show eth0"],
        outputs: { "kubectl exec web-1 -- ip link show eth0": "2: eth0@if7: <BROADCAST,MULTICAST,UP,LOWER_UP,M-DOWN> mtu 1500 qdisc noqueue qlen 1000\n    link/ether 42:0e:b8:50:ec:35 brd ff:ff:ff:ff:ff:ff" },
      },
      stage: stage32(
        { ips: true, tunnels: true, tunnelBadge: [badge("MTU 1450", "warn")], podStatus: { "web-1": "warn", "api-1": "warn" }, podBadges: { "web-1": [badge("MTU 1500", "bad")], "api-1": [badge("10.42.2.7", "info")] } },
        [link("vx1", "vx3", { style: "dashed", tone: "sky" })],
        [flow("web-1", "api-1", 1, { via: ["vx1", "vx3"], kind: "bad", label: "1550 B" })],
      ),
    },
    // 9
    {
      kind: "tradeoff",
      nav: "Escolher o CNI",
      title: "Escolher o CNI pelo que o cluster exige",
      body: [
        "**Flannel**: o mais simples (rede plana em VXLAN) e **sem NetworkPolicy** própria. **Calico**: roteamento por BGP, opções de encapsulamento, NetworkPolicy e dataplane eBPF opcional. **Cilium**: eBPF para encaminhar, aplicar política em L3 a L7 e, se quiser, dispensar o kube-proxy.",
        "Em nuvem gerenciada, o CNI da própria nuvem é o caminho suportado. Trocar de CNI depois costuma ser uma migração, não um comando.",
      ],
      changes: ["+ Flannel, Calico e Cilium como opções", "NetworkPolicy exige plugin que a implemente"],
      metrics: m32("nenhum", "1450"),
      focus: ["p-flannel", "p-calico", "p-cilium"],
      stage: stage32({ ips: true, plugins: true }),
    },
    // 10
    {
      kind: "resumo",
      nav: "Resumo",
      title: "Rede plana: contrato do Kubernetes, execução do CNI",
      body: [
        "O contrato é um só: pod a pod sem NAT, IP visto igual por todos. Quem o cumpre é o plugin CNI, com uma fatia de IPs por node e um jeito de cruzar os nodes (túnel ou rotas).",
        "Planeje o bloco do cluster (sem sobrepor a VPC), escolha o plugin pelo que ele implementa e confira o MTU do pod quando algo só falhar com pacotes grandes.",
      ],
      metrics: m32("nenhum", "1450"),
      extra: [
        {
          kind: "grid",
          label: "Do contrato à execução",
          colHeaders: ["Pergunta", "Quem responde", "No laboratório"],
          rows: [
            ["Quem dá o IP do pod?", "plugin CNI + IPAM", "flannel, fatia /24 por node"],
            ["Como o pacote cruza nodes?", "overlay ou rotas", "VXLAN, UDP 8472"],
            ["Qual o MTU do pod?", "enlace menos overhead", "1500 - 50 = 1450"],
            ["Quem aplica NetworkPolicy?", "o CNI (ou um controller)", "kube-router no k3s"],
          ],
        },
      ],
      stage: stage32({ ips: true }, [], [flow("web-1", "api-1", 2)]),
    },
  ],
};

// =====================================================================================
// Cena 33: CoreDNS, service discovery e ndots (sequência)
// =====================================================================================

const msg = (id: string, from: string, to: string, atRow: number, label: string, o: Partial<SeqMessage> = {}): SeqMessage => ({ id, from, to, at: atRow, label, ...o });
const nota = (lane: string, atRow: number, text: string, tone: Tone4 = "info"): SeqNote => ({ lane, at: atRow, text, tone });
const st = (text: string, tone?: Tone4) => ({ text, tone });
type SeqStage = Extract<SceneStep["stage"], { mode: "sequence" }>;

const LANES33: SeqLane[] = [
  { id: "pod", label: "Pod (resolvedor)", icon: "box", tone: "arcane" },
  { id: "dns", label: "CoreDNS", icon: "search", tone: "sky" },
  { id: "up", label: "DNS do node", icon: "globe", tone: "zinc" },
];
const LANES33_NL: SeqLane[] = [
  { id: "pod", label: "Pod (resolvedor)", icon: "box", tone: "arcane" },
  { id: "nl", label: "NodeLocal", icon: "server", tone: "mana" },
  { id: "dns", label: "CoreDNS", icon: "search", tone: "sky" },
];
const s33 = (messages: SeqMessage[], o: Partial<SeqStage> = {}, lanes: SeqLane[] = LANES33): SceneStep["stage"] => ({ mode: "sequence", lanes, messages, ...o });
const m33 = (consultas: number | string, uteis: number | string, tone?: Metric["tone"]): Metric[] => [
  { id: "q", label: "Consultas ao CoreDNS", value: consultas, tone },
  { id: "u", label: "Consultas úteis", value: uteis },
];

// Tentativas de "example.com" com ndots:5, cada uma é uma consulta A + AAAA: linha 2k (ida) e 2k+1 (resposta)
const TENT = (k: number, sufixo: string): SeqMessage[] => [
  msg(`t${k}q`, "pod", "dns", 2 * k, `${sufixo}`, { tone: "ctrl" }),
  msg(`t${k}r`, "dns", "pod", 2 * k + 1, "NXDOMAIN", { tone: "bad" }),
];
const TENT_3 = [...TENT(0, "example.com.loja.svc.cluster.local"), ...TENT(1, "example.com.svc.cluster.local"), ...TENT(2, "example.com.cluster.local")];
const FINAL_4: SeqMessage[] = [
  msg("t3q", "pod", "dns", 6, "example.com.", { tone: "data" }),
  msg("t3f", "dns", "up", 7, "forward", { tone: "ctrl" }),
  msg("t3u", "up", "dns", 8, "NOERROR", { tone: "ok" }),
  msg("t3r", "dns", "pod", 9, "NOERROR (A e AAAA)", { tone: "ok" }),
];

const RESOLV = "search loja.svc.cluster.local svc.cluster.local cluster.local\nnameserver 10.43.0.10\noptions ndots:5";

export const corednsENdots: SceneDef = {
  title: "CoreDNS e ndots: quantas consultas custa um nome",
  summary: "O pod aponta para o kube-dns com três domínios de busca e ndots:5; nomes com menos de 5 pontos percorrem os sufixos do cluster antes de serem resolvidos, e cada tentativa é uma consulta A e outra AAAA.",
  shell: "kubectl",
  goals: [
    { text: "Ler o resolv.conf do pod", step: 1 },
    { text: "Contar as consultas de um nome externo", step: 4 },
    { text: "Reduzir o custo com FQDN ou ndots", step: 5 },
    { text: "Reconhecer a pausa de 5 s do conntrack", step: 8 },
  ],
  steps: [
    // 1
    {
      kind: "contexto",
      nav: "resolv.conf",
      title: "O pod chama um nome e o resolvedor lê o resolv.conf",
      body: [
        "A aplicação Java chama `example.com`. A biblioteca de resolução do pod lê o `/etc/resolv.conf`, que o kubelet montou: o servidor é o ClusterIP do `kube-dns` e há **três** domínios de busca (`search`).",
        "A linha `options ndots:5` é a que muda tudo: ela decide quando o nome é tentado como está e quando recebe os sufixos primeiro.",
      ],
      cmd: "kubectl exec cli -- cat /etc/resolv.conf",
      changes: ["resolv.conf: 3 domínios de busca e ndots:5"],
      metrics: m33(0, 0),
      terminal: { suggest: ["kubectl exec cli -- cat /etc/resolv.conf"], outputs: { "kubectl exec cli -- cat /etc/resolv.conf": RESOLV } },
      stage: s33([msg("app", "pod", "pod", 0, "getaddrinfo(example.com)", { tone: "ctrl" })], { notes: [nota("pod", 1, "ndots:5, 3 sufixos", "info")], laneState: { pod: st("ClusterFirst", "info"), dns: st("10.43.0.10", "info") } }),
    },
    // 2
    {
      kind: "conceito",
      nav: "A regra",
      title: "Menos de 5 pontos: os sufixos vêm primeiro",
      body: [
        "A regra do resolvedor: nome terminado em **ponto** é absoluto e vai direto; com **ndots ou mais** pontos, é tentado como está e, se falhar, com os sufixos; com **menos** pontos, passa pelos sufixos na ordem e só no fim é tentado como está.",
        "`example.com` tem um ponto, bem abaixo de 5. E cada tentativa é uma consulta **A** e outra **AAAA**, em paralelo.",
      ],
      callout: { kind: "chave", text: "Quatro tentativas × 2 tipos de registro = 8 consultas para resolver um nome." },
      changes: ["Regra: pontos < ndots → sufixos primeiro", "Cada tentativa = A + AAAA"],
      metrics: m33(0, 0),
      stage: s33([msg("app", "pod", "pod", 0, "1 ponto < ndots 5", { tone: "ctrl" }), msg("ordem", "pod", "pod", 2, "ordem: 3 sufixos, depois o nome", { tone: "ctrl" })], { laneState: { pod: st("decide a ordem", "info") } }),
    },
    // 3
    {
      kind: "problema",
      nav: "3 sufixos em vão",
      title: "Seis consultas que terminam em NXDOMAIN",
      body: [
        "O resolvedor tenta `example.com.loja.svc.cluster.local`, depois `example.com.svc.cluster.local` e `example.com.cluster.local`. O plugin `kubernetes` do CoreDNS responde cada uma na hora com **NXDOMAIN**, porque a zona `cluster.local` não tem esse nome.",
        "Nenhuma dessas consultas trazia informação útil: foram 6 (3 tentativas × A e AAAA) gastas só para descobrir que o nome não é do cluster.",
      ],
      cmd: "kubectl -n kube-system logs deploy/coredns --since=3s",
      changes: ["+ 3 tentativas com sufixo", "3 × NXDOMAIN"],
      metrics: m33(6, 0, "warn"),
      terminal: {
        suggest: ["kubectl -n kube-system logs deploy/coredns --since=3s"],
        outputs: {
          "kubectl -n kube-system logs deploy/coredns --since=3s":
            '"AAAA IN example.com.loja.svc.cluster.local. udp 52 false 512" NXDOMAIN qr,aa,rd 145 0.000136011s\n"A IN example.com.loja.svc.cluster.local. udp 52 false 512" NXDOMAIN qr,aa,rd 145 0.000103005s\n"AAAA IN example.com.svc.cluster.local. udp 47 false 512" NXDOMAIN qr,aa,rd 140 0.000071221s\n"A IN example.com.svc.cluster.local. udp 47 false 512" NXDOMAIN qr,aa,rd 140 0.000096008s\n"AAAA IN example.com.cluster.local. udp 43 false 512" NXDOMAIN qr,aa,rd 136 0.000113312s\n"A IN example.com.cluster.local. udp 43 false 512" NXDOMAIN qr,aa,rd 136 0.000160993s',
        },
      },
      stage: s33(TENT_3, { brackets: [{ fromAt: 0, toAt: 5, label: "6 consultas" }], laneState: { pod: st("tentando sufixos", "warn"), dns: st("NXDOMAIN ×3", "bad") } }),
    },
    // 4
    {
      kind: "problema",
      nav: "Só então resolve",
      title: "A quarta tentativa, o nome puro, é a que resolve",
      body: [
        "Só depois dos três sufixos o resolvedor consulta `example.com.`. O CoreDNS não conhece a zona e a **encaminha** (`forward`) ao DNS do node, e a resposta volta com os registros reais.",
        "No total, **8 consultas** ao CoreDNS para 2 úteis. Com mil chamadas por segundo, são 6.000 consultas por segundo desperdiçadas, e cada uma passa pelo conntrack do node.",
      ],
      changes: ["+ consulta a example.com.", "+ forward ao DNS do node", "8 consultas, 2 úteis"],
      metrics: m33(8, 2, "bad"),
      stage: s33([...TENT_3, ...FINAL_4], { brackets: [{ fromAt: 0, toAt: 9, label: "8 consultas" }], laneState: { pod: st("resolvido", "ok"), dns: st("cache 30 s", "info") } }),
    },
    // 5
    {
      kind: "solucao",
      nav: "FQDN com ponto",
      title: "Com o ponto final, o nome vai direto",
      body: [
        "`example.com.` (com ponto) é um **FQDN**: o resolvedor o trata como absoluto e consulta uma vez, A e AAAA. No laboratório, foram 2 consultas, contra 8 sem o ponto.",
        "Em Java o ponto final funciona na resolução, mas pode afetar o cabeçalho `Host` e a validação do certificado em alguns clientes, então convém testar o cliente em uso antes de adotar.",
      ],
      changes: ["Nome terminado em ponto: sem sufixos", "8 consultas → 2"],
      metrics: m33(2, 2, "ok"),
      terminal: {
        suggest: ["kubectl exec cli -- wget -q -T 3 -O /dev/null http://example.com."],
        outputs: { "kubectl exec cli -- wget -q -T 3 -O /dev/null http://example.com.": "(sem saída: resolvido com 2 consultas)" },
      },
      stage: s33(
        [msg("f1", "pod", "dns", 0, "example.com.", { tone: "data" }), msg("f2", "dns", "up", 1, "forward", { tone: "ctrl" }), msg("f3", "up", "dns", 2, "NOERROR", { tone: "ok" }), msg("f4", "dns", "pod", 3, "NOERROR (A e AAAA)", { tone: "ok" })],
        { brackets: [{ fromAt: 0, toAt: 3, label: "2 consultas" }], laneState: { pod: st("FQDN", "ok") } },
      ),
    },
    // 6
    {
      kind: "conceito",
      nav: "Nome de Service",
      title: "Para Services, o nome curto acerta no primeiro sufixo",
      body: [
        "`api` (zero pontos) também passa pelos sufixos, mas o **primeiro** é o namespace do pod: `api.loja.svc.cluster.local` existe e responde na hora, com o ClusterIP. Foram só 2 consultas no laboratório.",
        "Para outro namespace, `api.loja` custa 4 (a tentativa `api.loja.loja.svc.cluster.local` falha antes). Quem responde é o plugin `kubernetes`, a partir da API, sem sair do cluster.",
      ],
      cmd: "kubectl -n kube-system get svc kube-dns",
      changes: ["api → 1º sufixo acerta", "2 consultas"],
      metrics: m33(2, 2, "ok"),
      terminal: {
        suggest: ["kubectl -n kube-system get svc kube-dns"],
        outputs: { "kubectl -n kube-system get svc kube-dns": "NAME       TYPE        CLUSTER-IP   EXTERNAL-IP   PORT(S)                  AGE\nkube-dns   ClusterIP   10.43.0.10   <none>        53/UDP,53/TCP,9153/TCP   4m13s" },
      },
      stage: s33(
        [msg("s1", "pod", "dns", 0, "api.loja.svc.cluster.local", { tone: "data" }), msg("s2", "dns", "pod", 1, "NOERROR 10.43.173.143", { tone: "ok" })],
        { notes: [nota("dns", 1, "plugin kubernetes: da API", "info")], laneState: { pod: st("curto: api", "ok"), dns: st("zona cluster.local", "info") } },
      ),
    },
    // 7
    {
      kind: "solucao",
      nav: "Baixar o ndots",
      title: "dnsConfig: ndots menor só onde faz sentido",
      body: [
        "Um pod pode declarar `dnsConfig.options: [{name: ndots, value: \"1\"}]`. O `resolv.conf` fica com `options ndots:1`, e `example.com` (1 ponto) já satisfaz o limite: é consultado como está primeiro, com 2 consultas no laboratório.",
        "A contrapartida: com `ndots` baixo, nomes de Services de outros namespaces ainda funcionam, mas podem custar uma consulta extra. Aplique nos pods que chamam muito o mundo externo, e meça.",
      ],
      changes: ["dnsConfig: ndots:1", "example.com consultado como está primeiro"],
      metrics: m33(2, 2, "ok"),
      terminal: {
        suggest: ["kubectl exec cli-ndots -- cat /etc/resolv.conf"],
        outputs: { "kubectl exec cli-ndots -- cat /etc/resolv.conf": "search loja.svc.cluster.local svc.cluster.local cluster.local\nnameserver 10.43.0.10\noptions ndots:1" },
      },
      stage: s33(
        [msg("n0", "pod", "pod", 0, "ndots:1 (dnsConfig)", { tone: "ctrl" }), msg("n1", "pod", "dns", 2, "example.com.", { tone: "data" }), msg("n2", "dns", "pod", 3, "NOERROR (A e AAAA)", { tone: "ok" })],
        { notes: [nota("pod", 1, "1 ponto >= ndots 1", "ok")], laneState: { pod: st("ndots:1", "ok") } },
      ),
    },
    // 8
    {
      kind: "problema",
      nav: "Pausa de 5 s",
      title: "A corrida do conntrack: uma resposta some e o cliente espera 5 s",
      body: [
        "O resolvedor da glibc envia **A** e **AAAA** pelo mesmo socket UDP, quase juntos. Como o destino é o ClusterIP do `kube-dns` (DNAT do kube-proxy), duas consultas simultâneas podem criar duas entradas de conntrack concorrentes, e uma é descartada.",
        "A resposta se perde e o cliente só repete depois do timeout de **5 segundos**: uma pausa exata, intermitente, em nodes ocupados.",
      ],
      callout: { kind: "atencao", text: "Pausas de exatos 5 s no DNS apontam para o conntrack. Mitigações: NodeLocal DNSCache, `single-request-reopen` ou kernel mais novo." },
      changes: ["A e AAAA pelo mesmo socket", "AAAA descartada no conntrack", "Espera de 5 s e nova tentativa"],
      metrics: m33(3, 2, "bad"),
      stage: s33(
        [
          msg("c1", "pod", "dns", 0, "A example.com. (porta 41234)", { tone: "data" }),
          msg("c2", "pod", "dns", 1, "AAAA example.com. (porta 41234)", { tone: "bad", lost: true }),
          msg("c3", "dns", "pod", 2, "NOERROR (A)", { tone: "ok" }),
          msg("c4", "pod", "dns", 6, "AAAA example.com. (repetição)", { tone: "data" }),
          msg("c5", "dns", "pod", 7, "NOERROR (AAAA)", { tone: "ok" }),
        ],
        { brackets: [{ fromAt: 1, toAt: 6, label: "5 s" }], notes: [nota("pod", 4, "espera o timeout", "bad")], laneState: { pod: st("travado", "bad"), dns: st("conntrack", "warn") } },
      ),
    },
    // 9
    {
      kind: "solucao",
      nav: "NodeLocal",
      title: "NodeLocal DNSCache: um cache em cada node",
      body: [
        "O **NodeLocal DNSCache** roda em cada node (um DaemonSet) e atende os pods localmente. Respostas em cache voltam sem sair do node, e as perdas vão ao CoreDNS por **TCP**, sem o conntrack de UDP que causava a corrida.",
        "Corta a carga e a latência do DNS e elimina a pausa de 5 s. É uma instalação à parte, que muda o `nameserver` dos pods para o endereço local.",
      ],
      changes: ["+ cache DNS em cada node", "Perdas vão ao CoreDNS por TCP", "Pausa de 5 s eliminada"],
      metrics: m33("menos", 2, "ok"),
      stage: s33(
        [
          msg("l1", "pod", "nl", 0, "example.com.", { tone: "data" }),
          msg("l2", "nl", "pod", 1, "resposta do cache", { tone: "ok" }),
          msg("l3", "pod", "nl", 3, "outro.exemplo.com.", { tone: "data" }),
          msg("l4", "nl", "dns", 4, "TCP (cache miss)", { tone: "ctrl" }),
          msg("l5", "dns", "nl", 5, "NOERROR", { tone: "ok" }),
          msg("l6", "nl", "pod", 6, "NOERROR", { tone: "ok" }),
        ],
        { notes: [nota("nl", 2, "hit: nem chega ao CoreDNS", "ok")], laneState: { nl: st("cache do node", "ok"), pod: st("nameserver local", "info") } },
        LANES33_NL,
      ),
    },
    // 10
    {
      kind: "resumo",
      nav: "Resumo",
      title: "O DNS do cluster tem custo, e ele se mede",
      body: [
        "O pod aponta para o `kube-dns`, e o `ndots:5` faz nomes com menos de 5 pontos passarem pelos sufixos: `api` custa 2 consultas, `example.com` custa 8, `example.com.` custa 2.",
        "Meça com o plugin `log` e as métricas do CoreDNS; reduza com FQDN, `dnsConfig` ou NodeLocal; e lembre que uma NetworkPolicy de saída precisa liberar a porta 53.",
      ],
      metrics: m33("8 → 2", 2, "ok"),
      extra: [
        {
          kind: "grid",
          label: "Custo por nome (ndots:5)",
          colHeaders: ["Nome", "Consultas", "Por quê"],
          rows: [
            ["api", "2", "1º sufixo (namespace) acerta"],
            ["api.loja", "4", "tenta api.loja.loja.svc... antes"],
            ["example.com", "8", "3 sufixos em vão + o nome"],
            ["example.com.", "2", "FQDN: vai direto"],
          ],
        },
      ],
      stage: s33([msg("z1", "pod", "dns", 0, "nome do cluster ou externo?", { tone: "ctrl" }), msg("z2", "dns", "pod", 1, "A e AAAA por tentativa", { tone: "ok" })], { laneState: { pod: st("ndots:5", "info") } }),
    },
  ],
};

// =====================================================================================
// Cena 34: NetworkPolicy (isométrica)
// =====================================================================================

const Z = 7;
const SL = { top: [1.7, 1.7], right: [5.3, 1.7], left: [1.7, 5.3], bottom: [5.3, 5.3] } as const;
type Slot34 = keyof typeof SL;
const zc = (id: string, u: number, v: number, label: string, tone: Tone, o: { status?: Status } = {}) => {
  const [cx, cy] = at(u, v);
  return zone(id, cx - Z / 2, cy - Z / 2, Z, Z, { label, tone, dashed: true, status: o.status });
};
const POL_AT = { deny: at(-17, 13), db: at(-11, 13), api: at(-5, 13), eg: at(-17, 22), dns: at(-11, 22) } as const;

type Pol = { status?: Status; label?: string; badges?: Badge[] };
type Q34 = {
  isolados?: boolean; // pods de loja isolados na entrada
  polDeny?: Pol;
  polDb?: Pol;
  polApi?: Pol;
  polEg?: Pol;
  polDns?: Pol;
  podStatus?: Partial<Record<"web" | "api" | "db" | "batch" | "web-dev" | "dns", Status>>;
  podBadges?: Partial<Record<"web" | "api" | "db" | "batch" | "web-dev" | "dns", Badge[]>>;
};

function entidades34(q: Q34): IsoEntity[] {
  const out: IsoEntity[] = [zc("z-loja", -11, 0, "ns loja", "mana"), zc("z-dev", 11, 0, "ns dev", "arcane"), zc("z-sys", 0, -16, "ns kube-system", "sky")];
  const p = (id: "web" | "api" | "db" | "batch" | "web-dev" | "dns", parent: string, slot: Slot34, label: string, tone: Tone) => {
    const [x, y] = SL[slot];
    const iso = q.isolados && parent === "z-loja" ? [badge("isolado", "warn")] : undefined;
    return box(id, x, y, "box", label, {
      parent,
      size: "sm",
      tone,
      status: q.podStatus?.[id],
      badges: q.podBadges?.[id] ?? iso,
      res: { kind: "pod", name: `${label}-6d5f7c9b8-x2k9p`, ready: "1/1", status: "Running", restarts: 0, age: "5m" },
    });
  };
  out.push(
    p("web", "z-loja", "left", "web", "mana"),
    p("api", "z-loja", "top", "api", "mana"),
    p("db", "z-loja", "right", "db", "mana"),
    p("batch", "z-dev", "top", "batch", "arcane"),
    p("web-dev", "z-dev", "left", "web-dev", "arcane"),
    p("dns", "z-sys", "left", "coredns", "sky"),
  );
  const pol = (id: string, key: keyof typeof POL_AT, label: string, v?: Pol) => {
    if (v) out.push(box(id, ...POL_AT[key], "file-text", v.label ?? label, { size: "sm", tone: "violet", status: v.status, badges: v.badges }));
  };
  pol("pol-deny", "deny", "default-deny", q.polDeny);
  pol("pol-db", "db", "db aceita api", q.polDb);
  pol("pol-api", "api", "api aceita web", q.polApi);
  pol("pol-eg", "eg", "api: egress", q.polEg);
  pol("pol-dns", "dns", "libera DNS", q.polDns);
  return out;
}

const stage34 = (q: Q34, links: IsoLink[] = [], flows: IsoFlow[] = []): SceneStep["stage"] => ({ mode: "iso", entities: entidades34(q), links, flows });
const m34 = (politicas: number, legitimas: string, indevidas: number | string, tone?: Metric["tone"]): Metric[] => [
  { id: "pol", label: "Políticas", value: politicas },
  { id: "leg", label: "Conexões legítimas", value: legitimas, tone },
  { id: "ind", label: "Acessos indevidos", value: indevidas, tone: indevidas === 0 || indevidas === "0" ? "ok" : "bad" },
];

const F_WEB_API = (o: Partial<IsoFlow> = {}) => flow("web", "api", 1, o);
const F_API_DB = (o: Partial<IsoFlow> = {}) => flow("api", "db", 1, o);
const F_BATCH_DB = (o: Partial<IsoFlow> = {}) => flow("batch", "db", 1, o);
const LINK_DENY: IsoLink = link("pol-deny", "z-loja", { style: "dashed", tone: "violet" });
const LINK_DB: IsoLink = link("pol-db", "db", { style: "dashed", tone: "violet" });
const LINK_API: IsoLink = link("pol-api", "api", { style: "dashed", tone: "violet" });

export const networkPolicies: SceneDef = {
  title: "NetworkPolicy: negar por padrão e liberar por label",
  summary: "Sem política, tudo é permitido; um pod selecionado por uma política passa a negar o que não for liberado, as políticas só se somam, E e OU dependem de um traço de YAML, e o default-deny de saída leva o DNS junto.",
  shell: "kubectl",
  goals: [
    { text: "Ver o default deny isolar os pods", step: 3 },
    { text: "Liberar o tráfego legítimo por label e porta", step: 5 },
    { text: "Diferenciar E de OU nos peers", step: 7 },
    { text: "Diagnosticar o DNS bloqueado sem querer", step: 8 },
  ],
  steps: [
    // 1
    {
      kind: "contexto",
      nav: "Tudo aberto",
      title: "Sem política, todo pod fala com todo pod",
      body: [
        "A loja tem `web`, `api` e `db` no namespace `loja`; o namespace `dev` roda jobs (`batch`) e um `web-dev`. A rede plana (aula 32) deixa **qualquer** pod alcançar qualquer outro, inclusive entre namespaces.",
        "Os fluxos legítimos são `web → api` e `api → db`. Mas nada impede os outros.",
      ],
      changes: ["Nenhuma NetworkPolicy", "Todos os pares de pods se alcançam"],
      metrics: m34(0, "2/2", 0, "ok"),
      focus: ["web", "api", "db", "batch"],
      stage: stage34({}, [], [F_WEB_API(), F_API_DB(), F_BATCH_DB({ kind: "heavy", label: "também passa" })]),
    },
    // 2
    {
      kind: "problema",
      nav: "Pod comprometido",
      title: "Um pod comprometido em dev lê o banco de produção",
      body: [
        "O `batch` do namespace `dev` roda uma dependência vulnerável e é comprometido. Do ponto de vista da rede, ele é um pod como outro qualquer: abre conexão com o `db` na 5432 e lê os dados.",
        "Namespaces **organizam**, mas não isolam a rede. É para isso que existe a NetworkPolicy.",
      ],
      callout: { kind: "atencao", text: "Quanto mais pods sem política, maior o raio de dano de um único comprometimento." },
      changes: ["batch comprometido", "batch → db: dados lidos"],
      metrics: m34(0, "2/2", 1, "bad"),
      focus: ["batch", "db"],
      stage: stage34({ podStatus: { batch: "bad" } }, [], [F_WEB_API(), F_API_DB(), F_BATCH_DB({ kind: "heavy", label: "lê o banco" })]),
    },
    // 3
    {
      kind: "conceito",
      nav: "Default deny",
      title: "Default deny: selecionar os pods e não liberar nada",
      body: [
        "A política `podSelector: {}` com `policyTypes: [Ingress]` seleciona **todos** os pods do namespace e não tem regras de entrada. A partir daí, os pods de `loja` estão **isolados na entrada**: só passa o que alguma política liberar.",
        "No laboratório, a conexão negada apareceu como `Connection refused` (neste controller, o pacote é rejeitado; outros plugins descartam e o cliente vê um timeout). O invasor foi barrado, e o app também.",
      ],
      cmd: "kubectl -n loja get netpol",
      changes: ["+ default-deny (podSelector {}, Ingress)", "web, api e db isolados na entrada", "Todas as conexões negadas, inclusive as legítimas"],
      metrics: m34(1, "0/2", 0, "warn"),
      focus: ["pol-deny", "api", "db"],
      terminal: { suggest: ["kubectl -n loja get netpol"], outputs: { "kubectl -n loja get netpol": "NAME                   POD-SELECTOR   AGE\ndefault-deny-ingress   <none>         17s" } },
      stage: stage34({ isolados: true, polDeny: { status: "new", badges: [badge("podSelector {}", "info")] } }, [LINK_DENY], [F_WEB_API({ kind: "bad" }), F_API_DB({ kind: "bad" }), F_BATCH_DB({ kind: "bad", label: "negado" })]),
    },
    // 4
    {
      kind: "conceito",
      nav: "db aceita o api",
      title: "Liberar por label e porta: só o api entra no db",
      body: [
        "Uma segunda política seleciona os pods `app=db` e libera a entrada de `podSelector: app=api`, TCP 5432. As políticas são **aditivas**: a permissão é a união das regras, e nenhuma delas \"desfaz\" a outra.",
        "O `api → db` volta; o `batch → db` continua negado. Mas o `web → api` ainda não tem liberação, e a aplicação segue quebrada.",
      ],
      changes: ["+ db aceita api (TCP 5432)", "api → db liberado", "batch → db continua negado"],
      metrics: m34(2, "1/2", 0, "warn"),
      focus: ["pol-db", "api", "db"],
      stage: stage34({ isolados: true, polDeny: {}, polDb: { status: "new", badges: [badge("app=api, 5432", "info")] } }, [LINK_DENY, LINK_DB], [F_WEB_API({ kind: "bad" }), F_API_DB(), F_BATCH_DB({ kind: "bad", label: "negado" })]),
    },
    // 5
    {
      kind: "solucao",
      nav: "api aceita o web",
      title: "Uma liberação por relação legítima",
      body: [
        "A terceira política libera `web → api` na 8080. Agora cada relação legítima tem a sua regra, e o resto continua negado: o padrão é **negar por namespace e liberar por serviço**.",
        "No laboratório, a mesma sequência foi: política de default-deny, `Connection refused`; política de liberação por `run=cli`; `api-ok`; e o pod de outro namespace seguiu bloqueado.",
      ],
      changes: ["+ api aceita web (TCP 8080)", "web → api liberado", "2/2 legítimas, 0 indevidas"],
      metrics: m34(3, "2/2", 0, "ok"),
      focus: ["pol-api", "web", "api"],
      stage: stage34({ isolados: true, polDeny: {}, polDb: {}, polApi: { status: "new", badges: [badge("app=web, 8080", "info")] } }, [LINK_DENY, LINK_DB, LINK_API], [F_WEB_API(), F_API_DB(), F_BATCH_DB({ kind: "bad", label: "negado" })]),
    },
    // 6
    {
      kind: "problema",
      nav: "Traço a mais: OU",
      title: "Dois itens em from: o OU que abre demais",
      body: [
        "Para liberar o `web-dev` (namespace `dev`, `app=web`), alguém escreve o `namespaceSelector` e o `podSelector` em **itens separados** da lista `from`. Itens separados são **OU**: entra **todo pod** de `env=dev`, mais os `app=web` do namespace da política.",
        "O `batch`, comprometido, volta a ler o banco. O `kubectl apply` aceitou sem aviso: a diferença é uma indentação e um traço.",
      ],
      callout: { kind: "atencao", text: "`- namespaceSelector: ...` seguido de `- podSelector: ...` é OU. Os dois sob o mesmo traço são E." },
      changes: ["db aceita: ns env=dev OU app=web", "batch → db volta a passar"],
      metrics: m34(3, "2/2", 1, "bad"),
      focus: ["pol-db", "batch", "db"],
      stage: stage34(
        { isolados: true, podStatus: { batch: "bad" }, polDeny: {}, polApi: {}, polDb: { status: "bad", label: "db: dev OU web", badges: [badge("2 itens: OU", "bad")] } },
        [LINK_DENY, LINK_DB, LINK_API],
        [F_WEB_API(), F_API_DB(), flow("web-dev", "db", 1), F_BATCH_DB({ kind: "heavy", label: "abriu demais" })],
      ),
    },
    // 7
    {
      kind: "solucao",
      nav: "Mesmo item: E",
      title: "Os dois seletores sob o mesmo traço: E",
      body: [
        "Com `namespaceSelector` e `podSelector` no **mesmo item**, o peer exige as duas condições: \"pods `app=web` **dos** namespaces `env=dev`\". O `web-dev` passa, o `batch` não.",
        "O exercício do módulo implementa essa lógica (E, OU, namespace automático e portas) para testar combinações sem precisar de um cluster.",
      ],
      changes: ["db aceita: ns env=dev E app=web", "batch → db negado de novo", "web-dev → db liberado"],
      metrics: m34(3, "2/2", 0, "ok"),
      focus: ["pol-db", "batch", "web-dev"],
      stage: stage34(
        { isolados: true, polDeny: {}, polApi: {}, polDb: { status: "new", label: "db: dev E web", badges: [badge("1 item: E", "ok")] } },
        [LINK_DENY, LINK_DB, LINK_API],
        [F_WEB_API(), F_API_DB(), flow("web-dev", "db", 1), F_BATCH_DB({ kind: "bad", label: "negado" })],
      ),
    },
    // 8
    {
      kind: "problema",
      nav: "DNS bloqueado",
      title: "Egress restrito sem DNS: o nome nem resolve",
      body: [
        "O time restringe também a **saída** do `api`: só pode falar com o `db` na 5432. A política é aplicada e a conexão por IP continua funcionando, mas a aplicação cai: o `api` não resolve nomes, porque o tráfego para o CoreDNS (UDP e TCP 53) não foi liberado.",
        "No laboratório, `wget http://api` deu `bad address` e `nslookup` terminou em *connection timed out*; pelo IP do pod, a conexão ainda passava.",
      ],
      cmd: "kubectl -n loja exec cli -- nslookup api.loja.svc.cluster.local",
      changes: ["+ api: egress só para o db (5432)", "api → coredns:53 negado", "Nomes não resolvem"],
      metrics: m34(4, "1/2", 0, "bad"),
      focus: ["pol-eg", "api", "dns"],
      terminal: {
        suggest: ["kubectl -n loja exec cli -- nslookup api.loja.svc.cluster.local", "kubectl -n loja exec cli -- wget -q -T 3 -O- http://api"],
        outputs: {
          "kubectl -n loja exec cli -- nslookup api.loja.svc.cluster.local": ";; connection timed out; no servers could be reached\n\ncommand terminated with exit code 1",
          "kubectl -n loja exec cli -- wget -q -T 3 -O- http://api": "wget: bad address 'api'\ncommand terminated with exit code 1",
        },
      },
      stage: stage34(
        { isolados: true, polDeny: {}, polDb: {}, polApi: {}, polEg: { status: "bad", badges: [badge("só db:5432", "warn")] }, podStatus: { api: "warn" } },
        [LINK_DENY, LINK_DB, LINK_API, link("pol-eg", "api", { style: "dashed", tone: "violet" })],
        [F_WEB_API(), F_API_DB(), flow("api", "dns", 1, { kind: "bad", label: "UDP 53 negado" })],
      ),
    },
    // 9
    {
      kind: "solucao",
      nav: "Liberar a 53",
      title: "Liberar UDP e TCP 53 para o kube-dns",
      body: [
        "A correção é uma política de saída que libera o **namespace `kube-system` E os pods `k8s-app=kube-dns`** (os dois no mesmo item), nas portas **UDP 53 e TCP 53**: respostas grandes e truncadas voltam por TCP.",
        "No laboratório, com o DNS liberado o `nslookup` devolveu `10.43.173.143`, mas o `wget` ainda recebeu `Connection refused`: faltava liberar a conexão com o pod da API, na porta **8080 do pod** (e não a 80 do Service). Cada camada tem a sua regra.",
      ],
      changes: ["+ libera DNS (UDP/TCP 53) para kube-dns", "api resolve nomes de novo"],
      metrics: m34(5, "2/2", 0, "ok"),
      focus: ["pol-dns", "api", "dns"],
      terminal: {
        suggest: ["kubectl -n loja exec cli -- nslookup api.loja.svc.cluster.local"],
        outputs: { "kubectl -n loja exec cli -- nslookup api.loja.svc.cluster.local": "Name:\tapi.loja.svc.cluster.local\nAddress: 10.43.173.143" },
      },
      stage: stage34(
        { isolados: true, polDeny: {}, polDb: {}, polApi: {}, polEg: {}, polDns: { status: "new", badges: [badge("UDP+TCP 53", "info")] } },
        [LINK_DENY, LINK_DB, LINK_API, link("pol-eg", "api", { style: "dashed", tone: "violet" }), link("pol-dns", "api", { style: "dashed", tone: "violet" })],
        [F_WEB_API(), F_API_DB(), flow("api", "dns", 1, { kind: "hc", label: "UDP/TCP 53" })],
      ),
    },
    // 10
    {
      kind: "resumo",
      nav: "Resumo",
      title: "Negar por padrão, liberar por relação, testar de verdade",
      body: [
        "Sem política, tudo é permitido. Um pod selecionado em uma direção nega o que não for liberado, as políticas só se somam, e o isolamento é por direção.",
        "Cuidado com o traço (E contra OU), com o DNS e com o controller de Ingress ao negar por padrão. A NetworkPolicy é L3/L4 e só tem efeito com um CNI que a implemente: teste com um pod permitido e um negado.",
      ],
      metrics: m34(5, "2/2", 0, "ok"),
      extra: [
        {
          kind: "grid",
          label: "Armadilhas e correções",
          colHeaders: ["Sintoma", "Causa provável", "Conferir"],
          rows: [
            ["Política sem efeito", "CNI não implementa", "teste de negação"],
            ["Abre demais", "OU em vez de E", "traço do from"],
            ["Nada resolve", "egress sem a porta 53", "UDP e TCP 53"],
            ["Site fora do ar", "controller sem liberação", "namespace do ingress"],
          ],
        },
      ],
      focus: ["web", "api", "db"],
      stage: stage34({ isolados: true, polDeny: {}, polDb: {}, polApi: {}, polEg: {}, polDns: {} }, [LINK_DENY, LINK_DB, LINK_API], [F_WEB_API(), F_API_DB(), F_BATCH_DB({ kind: "bad", label: "negado" })]),
    },
  ],
};
