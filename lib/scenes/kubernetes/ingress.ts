/**
 * Cenas do módulo "Ingress e Gateway API" da trilha Kubernetes, aulas 24 a 26.
 * ingressControllerERegras: um controller, vários hosts e caminhos (iso, shell kubectl).
 * ingressTlsRewriteE503: SNI, 404, 503 e 502 passo a passo (sequência, shell kubectl).
 * gatewayApi: GatewayClass, Gateway e HTTPRoute por time (iso, shell kubectl; sem terminal real, os YAMLs vêm da documentação v1).
 * As saídas dos terminais das aulas 24 e 25 vêm de um k3s 1.34.1 de teste com Traefik 3.3.6; as da aula 26 seguem o formato da documentação.
 */
import type { Badge, IsoEntity, IsoFlow, IsoLink, Metric, SceneDef, SceneStep, SeqLane, SeqMessage, SeqNote, Status, Tone } from "../types";
import { box, flow, link, users, zone } from "../kit/common";
import { at, ingress, node, nodeRow, pod, podRes, service } from "../kit/k8s";

type Tone4 = "ok" | "warn" | "bad" | "info";
const badge = (text: string, tone: Tone4): Badge => ({ text, tone });

// =====================================================================================
// Cena 24: Ingress controller e regras de host e path (isométrica)
// =====================================================================================

const NODES24 = [0, 1].map((i) => node(`n${i + 1}`, `node-${i + 1}`, ...nodeRow(i)));
const SVC24 = { web: at(-4, -9), api: at(5.2, -9), admin: at(14.4, -9) } as const;
const CTL24_AT = at(5.2, -18);
const OBJ24_AT = at(-8, -18);
const USERS24_AT = at(5.2, -27);

type Q24 = {
  lbs?: boolean;
  obj?: { status?: Status; badges?: Badge[] };
  ctl?: { status?: Status; badges?: Badge[]; label?: string };
  svcBadges?: Partial<Record<"web" | "api" | "admin", Badge[]>>;
  podStatus?: Partial<Record<"web-1" | "web-2" | "api-1" | "api-2" | "admin-1", Status>>;
  options?: boolean;
  usersLabel?: string;
};

function entidades24(q: Q24): IsoEntity[] {
  const out: IsoEntity[] = [...NODES24];
  const p = (id: keyof NonNullable<Q24["podStatus"]>, parent: string, slot: "A" | "B" | "C" | "D", tone: "arcane" | "mana", ip: string, nodeName: string) =>
    pod(id, parent, slot, id, podRes(`${id}-6d5f7c9b8-x2k9p`, ip, nodeName), { tone, status: q.podStatus?.[id] });
  out.push(
    p("web-1", "n1", "A", "mana", "10.42.0.7", "node-1"),
    p("api-1", "n1", "B", "arcane", "10.42.0.10", "node-1"),
    p("admin-1", "n1", "C", "arcane", "10.42.0.14", "node-1"),
    p("web-2", "n2", "A", "mana", "10.42.0.8", "node-2"),
    p("api-2", "n2", "B", "arcane", "10.42.0.9", "node-2"),
  );
  (["web", "api", "admin"] as const).forEach((n) => {
    const lb = q.lbs ? [badge(`LB 203.0.113.${n === "web" ? 10 : n === "api" ? 11 : 12}`, "warn")] : [badge("ClusterIP", "info")];
    out.push(service(`svc-${n}`, ...SVC24[n], n, { type: q.lbs ? "LoadBalancer" : "ClusterIP", ip: "10.43.0.1", ports: "80/TCP", age: "20m" }, { badges: q.svcBadges?.[n] ?? lb }));
  });
  if (q.obj) out.push(box("obj", ...OBJ24_AT, "file-text", "Ingress loja", { size: "md", tone: "violet", status: q.obj.status, badges: q.obj.badges }));
  if (q.ctl) out.push({ ...ingress("ctl", ...CTL24_AT, { status: q.ctl.status, badges: q.ctl.badges }), label: q.ctl.label ?? "Ingress controller" });
  if (q.options) {
    out.push(
      box("c-nginx", ...at(12, -18), "router", "ingress-nginx", { size: "sm", tone: "zinc", status: "dead", badges: [badge("aposentado", "bad")] }),
      box("c-haproxy", ...at(17.5, -18), "router", "HAProxy", { size: "sm", tone: "ember", status: "ok" }),
      box("c-envoy", ...at(23, -18), "router", "Envoy Gateway", { size: "sm", tone: "ember", status: "ok" }),
    );
  }
  out.push(users("users", ...USERS24_AT, 3, q.usersLabel ?? "usuários"));
  return out;
}

const stage24 = (q: Q24, links: IsoLink[] = [], flows: IsoFlow[] = []): SceneStep["stage"] => ({ mode: "iso", entities: entidades24(q), links, flows });
const SVC_LINKS24: IsoLink[] = [
  link("svc-web", "web-1", { style: "dashed", tone: "violet" }),
  link("svc-web", "web-2", { style: "dashed", tone: "violet" }),
  link("svc-api", "api-1", { style: "dashed", tone: "violet" }),
  link("svc-api", "api-2", { style: "dashed", tone: "violet" }),
  link("svc-admin", "admin-1", { style: "dashed", tone: "violet" }),
];
const toPods = (from: string, ids: string[], o: Partial<IsoFlow> = {}): IsoFlow[] => ids.map((id) => flow(from, id, 1, o));

const m24 = (ips: number | string, hosts: number | string, ok: string | number, tone?: Metric["tone"]): Metric[] => [
  { id: "ips", label: "IPs públicos", value: ips, tone },
  { id: "hosts", label: "Hosts atendidos", value: hosts },
  { id: "ok", label: "Respostas", value: ok },
];

const GET_INGRESSCLASS = "NAME      CONTROLLER                      PARAMETERS   AGE\ntraefik   traefik.io/ingress-controller   <none>       13m";
const DESCRIBE_ING = [
  "Name:             loja",
  "Namespace:        default",
  "Address:          172.27.0.2",
  "Ingress Class:    traefik",
  "Default backend:  <default>",
  "Rules:",
  "  Host               Path  Backends",
  "  ----               ----  --------",
  "  loja.exemplo.com",
  "                     /      web:80 (10.42.0.7:8080,10.42.0.8:8080)",
  "                     /api   api:80 (10.42.0.10:8080,10.42.0.9:8080)",
].join("\n");

export const ingressControllerERegras: SceneDef = {
  title: "Ingress controller: um ponto de entrada, vários hosts e caminhos",
  summary: "O Ingress é só a API de regras; um controller (Traefik, HAProxy, Envoy) as executa, escolhe o Service por host e caminho, e fala direto com os pods.",
  shell: "kubectl",
  goals: [
    { text: "Ver que o Ingress sozinho não faz nada", step: 3 },
    { text: "Entender o papel do controller e da IngressClass", step: 4 },
    { text: "Rotear por host e por caminho", step: 6 },
    { text: "Saber o que acontece quando nada casa", step: 8 },
  ],
  steps: [
    // 1
    {
      kind: "contexto",
      nav: "3 serviços HTTP",
      title: "Três serviços HTTP, todos dentro do cluster",
      body: [
        "A loja tem três aplicações: `web`, `api` e `admin`. Cada uma tem seu Service `ClusterIP` e seus pods, e nenhuma está acessível de fora.",
        "Para o público chegar até elas, é preciso um ponto de entrada. A pergunta da aula: quantos pontos de entrada precisamos, e quem decide para qual Service cada requisição vai?",
      ],
      changes: ["3 Services ClusterIP", "Usuários sem caminho até o cluster"],
      metrics: m24(0, 0, "—"),
      focus: ["users", "svc-web", "svc-api"],
      terminal: { suggest: ["kubectl get svc"], outputs: { "kubectl get svc": "NAME    TYPE        CLUSTER-IP      EXTERNAL-IP   PORT(S)   AGE\nadmin   ClusterIP   10.43.18.77     <none>        80/TCP    20m\napi     ClusterIP   10.43.227.202   <none>        80/TCP    20m\nweb     ClusterIP   10.43.223.65    <none>        80/TCP    20m" } },
      stage: stage24({}, SVC_LINKS24),
    },
    // 2
    {
      kind: "problema",
      nav: "Um LB por serviço",
      title: "Um balanceador para cada serviço não escala",
      body: [
        "Expor cada Service como `LoadBalancer` funciona, mas cria **três IPs públicos** e três balanceadores cobrados. O TLS precisa ser configurado três vezes, e o Service só enxerga IP e porta: não sabe que `loja.exemplo.com/api` e `loja.exemplo.com/` são destinos diferentes.",
        "Com vinte serviços, são vinte balanceadores. O que se quer é **um** ponto de entrada que leia o cabeçalho `Host` e o caminho e escolha o destino.",
      ],
      changes: ["Service virou LoadBalancer ×3", "3 IPs públicos cobrados"],
      metrics: m24(3, 3, "ok", "warn"),
      focus: ["users", "svc-web", "svc-api", "svc-admin"],
      stage: stage24({ lbs: true }, SVC_LINKS24, [flow("users", "svc-web", 1), flow("users", "svc-api", 1), flow("users", "svc-admin", 1)]),
    },
    // 3
    {
      kind: "conceito",
      nav: "Ingress é a API",
      title: "O objeto Ingress, sozinho, não faz nada",
      body: [
        "O **Ingress** é um objeto que descreve regras (host e caminho levam a um Service). O Kubernetes só o guarda: quem lê as regras e as executa é outro programa.",
        "Sem esse programa, o objeto fica com o `ADDRESS` vazio e o `curl` não conecta: é um YAML decorativo.",
      ],
      callout: { kind: "atencao", text: "Criar o Ingress e ver `ADDRESS` vazio é o sinal clássico de que não há controller instalado." },
      changes: ["+ Ingress loja (só regras)", "ADDRESS vazio, sem ninguém executando"],
      metrics: m24(0, 0, "0", "warn"),
      focus: ["obj", "users"],
      terminal: { suggest: ["kubectl get ingress"], outputs: { "kubectl get ingress": "NAME   CLASS     HOSTS              ADDRESS   PORTS   AGE\nloja   traefik   loja.exemplo.com             80      5s" } },
      stage: stage24({ obj: { status: "warn", badges: [badge("ADDRESS vazio", "warn")] } }, SVC_LINKS24, [flow("users", "obj", 1, { kind: "bad" })]),
    },
    // 4
    {
      kind: "solucao",
      nav: "O controller",
      title: "O Ingress controller executa as regras",
      body: [
        "O **controller** é um Deployment dentro do cluster. Ele observa Ingresses, Services e EndpointSlices e configura um proxy HTTP. No k3s, o Traefik já vem instalado e a **IngressClass** `traefik` o identifica.",
        "O campo `ingressClassName: traefik` do Ingress diz qual controller o adota. O `ADDRESS` agora é o IP do controller, e os usuários passam a ter **um** ponto de entrada.",
      ],
      cmd: "kubectl get ingressclass",
      changes: ["+ Ingress controller (Traefik)", "ADDRESS preenchido: 172.27.0.2", "Usuários alcançam o controller"],
      metrics: m24(1, 1, "ok"),
      focus: ["ctl", "obj", "users"],
      terminal: {
        suggest: ["kubectl get ingressclass", "kubectl get ingress"],
        outputs: {
          "kubectl get ingressclass": GET_INGRESSCLASS,
          "kubectl get ingress": "NAME   CLASS     HOSTS              ADDRESS      PORTS   AGE\nloja   traefik   loja.exemplo.com   172.27.0.2   80      12s",
        },
      },
      stage: stage24(
        { obj: { badges: [badge("class traefik", "info")] }, ctl: { status: "new", badges: [badge("172.27.0.2", "info")], label: "Controller Traefik" } },
        [...SVC_LINKS24, link("obj", "ctl", { style: "dashed", tone: "ember", label: "watch" }), link("users", "ctl", { tone: "ember" })],
        [flow("users", "ctl", 2)],
      ),
    },
    // 5
    {
      kind: "conceito",
      nav: "O host decide",
      title: "O cabeçalho Host escolhe a regra",
      body: [
        "O navegador envia `Host: loja.exemplo.com` em toda requisição. O controller procura a regra desse host e, dentro dela, o caminho.",
        "Repare que o controller **não passa pelo ClusterIP**: ele lê as EndpointSlices e envia direto ao IP de um pod (aula 21). O Service entra só como o nome da lista de endpoints prontos.",
      ],
      changes: ["Host: loja.exemplo.com → regra loja", "Controller fala direto com web-1 e web-2"],
      metrics: m24(1, 1, "web"),
      focus: ["ctl", "web-1", "web-2"],
      terminal: { suggest: ['curl -H "Host: loja.exemplo.com" http://172.27.0.2/'], outputs: { 'curl -H "Host: loja.exemplo.com" http://172.27.0.2/': "web" } },
      stage: stage24(
        { ctl: { badges: [badge("172.27.0.2", "info")], label: "Controller Traefik" }, obj: { badges: [badge("class traefik", "info")] }, usersLabel: "Host: loja.exemplo.com" },
        [...SVC_LINKS24, link("users", "ctl", { tone: "ember" })],
        [flow("users", "ctl", 1), ...toPods("ctl", ["web-1", "web-2"])],
      ),
    },
    // 6
    {
      kind: "conceito",
      nav: "O caminho decide",
      title: "O caminho escolhe o Service dentro do host",
      body: [
        "Com `Prefix`, o **caminho mais longo** vence: `/api/pedidos` casa com `/` e com `/api`, e ganha o `/api`. O `Exact` só casa com o caminho inteiro e, no contrato, vence um `Prefix` do mesmo caminho.",
        "Um host `*.exemplo.com` cobre **um nível** de subdomínio. As regras sem host valem para qualquer host.",
      ],
      callout: { kind: "chave", text: "Prefix casa por segmento: `/api` casa com `/api` e `/api/x`, não com `/apix`." },
      changes: ["/api/pedidos → Service api", "Prefixo /api vence o prefixo /"],
      metrics: m24(1, 1, "api"),
      focus: ["ctl", "api-1", "api-2"],
      terminal: {
        suggest: ["kubectl describe ingress loja", 'curl -H "Host: loja.exemplo.com" http://172.27.0.2/api/pedidos'],
        outputs: { "kubectl describe ingress loja": DESCRIBE_ING, 'curl -H "Host: loja.exemplo.com" http://172.27.0.2/api/pedidos': "api" },
      },
      stage: stage24(
        { ctl: { badges: [badge("172.27.0.2", "info")], label: "Controller Traefik" }, obj: { badges: [badge("class traefik", "info")] }, usersLabel: "GET /api/pedidos" },
        [...SVC_LINKS24, link("users", "ctl", { tone: "ember" })],
        [flow("users", "ctl", 1), ...toPods("ctl", ["api-1", "api-2"])],
      ),
    },
    // 7
    {
      kind: "tradeoff",
      nav: "Contrato e real",
      title: "O contrato é um, os controllers são vários",
      body: [
        "No laboratório (Traefik 3.3.6), `/apix` foi para o `api`, embora o contrato diga que o `Prefix` casa por segmento. O Traefik compara caractere a caractere, a menos que `strictPrefixMatching` esteja ligado. E um `Exact` curto (`/saude`) perdeu para o `Prefix /`, porque a prioridade dele vem do tamanho da regra.",
        "A lição é testar a precedência no **seu** controller. As diferenças entre a especificação e o programa real não aparecem no YAML.",
      ],
      callout: { kind: "atencao", text: "Não confie só na tabela da documentação: faça um `curl` para os caminhos críticos." },
      changes: ["/apix → api (Traefik padrão)", "Contrato: /apix → web"],
      metrics: m24(1, 1, "api (!)", "warn"),
      focus: ["ctl", "api-1", "web-1"],
      terminal: { suggest: ['curl -H "Host: loja.exemplo.com" http://172.27.0.2/apix'], outputs: { 'curl -H "Host: loja.exemplo.com" http://172.27.0.2/apix': "api" } },
      stage: stage24(
        { ctl: { status: "warn", badges: [badge("Prefix por caractere", "warn")], label: "Controller Traefik" }, podStatus: { "api-1": "warn", "api-2": "warn" }, usersLabel: "GET /apix" },
        [...SVC_LINKS24, link("users", "ctl", { tone: "ember" })],
        [flow("users", "ctl", 1, { kind: "heavy" }), ...toPods("ctl", ["api-1", "api-2"], { kind: "heavy" })],
      ),
    },
    // 8
    {
      kind: "problema",
      nav: "Nada casou",
      title: "Host desconhecido: o 404 do controller",
      body: [
        "Uma requisição com `Host: outro.com` não tem regra. Sem `defaultBackend`, o controller devolve o **404** dele, e nenhum pod é incomodado.",
        "É um comportamento seguro: hosts mal digitados ou varreduras da internet não chegam às aplicações.",
      ],
      changes: ["Host outro.com → 404 do controller", "Nenhum pod recebe a requisição"],
      metrics: m24(1, 1, "404", "bad"),
      focus: ["ctl", "users"],
      terminal: { suggest: ['curl -i -H "Host: outro.com" http://172.27.0.2/'], outputs: { 'curl -i -H "Host: outro.com" http://172.27.0.2/': "HTTP/1.1 404 Not Found\nContent-Type: text/plain; charset=utf-8\nContent-Length: 18\n\n404 page not found" } },
      stage: stage24(
        { ctl: { status: "warn", badges: [badge("404", "bad")], label: "Controller Traefik" }, usersLabel: "Host: outro.com" },
        [...SVC_LINKS24, link("users", "ctl", { tone: "ember" })],
        [flow("users", "ctl", 1, { kind: "bad" })],
      ),
    },
    // 9
    {
      kind: "tradeoff",
      nav: "Qual controller",
      title: "Qual controller escolher hoje",
      body: [
        "O **ingress-nginx** (o projeto da comunidade) foi aposentado: o anúncio de 11 de novembro de 2025 deu manutenção de melhor esforço até março de 2026, e depois disso sem novas versões nem correções. As instalações existentes continuam rodando, sem atualização.",
        "Há alternativas mantidas (Traefik, HAProxy, Envoy Gateway, balanceadores das nuvens) e o caminho para a **Gateway API**, assunto da aula 26. A API Ingress em si não foi removida.",
      ],
      changes: ["ingress-nginx: aposentado", "+ alternativas mantidas"],
      metrics: m24(1, 1, "ok"),
      focus: ["ctl", "c-nginx", "c-haproxy", "c-envoy"],
      stage: stage24({ ctl: { badges: [badge("172.27.0.2", "info")], label: "Controller Traefik" }, options: true }, [...SVC_LINKS24, link("users", "ctl", { tone: "ember" })]),
    },
    // 10
    {
      kind: "resumo",
      nav: "Resumo",
      title: "Do objeto à resposta",
      body: [
        "O Ingress é a **API**; o controller é o **proxy**; a IngressClass liga os dois. Host e caminho escolhem o Service, e o controller envia direto ao pod.",
        "O contrato: `Exact` inteiro, `Prefix` por segmento, o mais longo vence, curinga de um nível, `defaultBackend` para o resto. O controller real pode divergir, então teste.",
      ],
      metrics: m24(1, 1, "ok"),
      extra: [
        {
          kind: "grid",
          label: "pathType",
          colHeaders: ["Tipo", "Como casa", "/foo casa com"],
          rows: [
            ["Exact", "o caminho inteiro", "/foo"],
            ["Prefix", "por segmento", "/foo, /foo/, /foo/bar"],
            ["ImplementationSpecific", "decidido pelo controller", "depende do controller"],
          ],
        },
      ],
      focus: ["ctl", "users"],
      stage: stage24({ ctl: { badges: [badge("172.27.0.2", "info")], label: "Controller Traefik" }, obj: { badges: [badge("class traefik", "info")] } }, [...SVC_LINKS24, link("users", "ctl", { tone: "ember" }), link("obj", "ctl", { style: "dashed", tone: "ember" })]),
    },
  ],
};

// =====================================================================================
// Cena 25: TLS, 404, 503 e 502 (sequência)
// =====================================================================================

const msg = (id: string, from: string, to: string, atRow: number, label: string, o: Partial<SeqMessage> = {}): SeqMessage => ({ id, from, to, at: atRow, label, ...o });
const nota = (lane: string, atRow: number, text: string, tone: Tone4 = "info"): SeqNote => ({ lane, at: atRow, text, tone });
const st = (text: string, tone?: Tone4) => ({ text, tone });
type SeqStage = Extract<SceneStep["stage"], { mode: "sequence" }>;

const LANES25: SeqLane[] = [
  { id: "cli", label: "Cliente", icon: "globe", tone: "sky" },
  { id: "ctl", label: "Controller", icon: "router", tone: "ember" },
  { id: "eps", label: "EndpointSlice", icon: "list", tone: "violet" },
  { id: "pod", label: "Pod", icon: "box", tone: "arcane" },
];
const s25 = (messages: SeqMessage[], o: Partial<SeqStage> = {}): SceneStep["stage"] => ({ mode: "sequence", lanes: LANES25, messages, ...o });
const m25 = (status: string, causa: string, tone?: Metric["tone"]): Metric[] => [
  { id: "status", label: "Resposta", value: status, tone },
  { id: "causa", label: "Causa", value: causa },
];

const SNI_MSGS: SeqMessage[] = [
  msg("hello", "cli", "ctl", 0, "ClientHello", { detail: "SNI: loja.exemplo.com", tone: "ctrl" }),
  msg("cert", "ctl", "cli", 3, "Certificate", { detail: "CN=loja.exemplo.com (Secret loja-tls)", tone: "ok" }),
];
const REQ_VAZIO: SeqMessage[] = [
  msg("req", "cli", "ctl", 6, "GET / Host: vazio.exemplo.com", { tone: "data" }),
  msg("lookup", "ctl", "eps", 7, "backends do Service vazio?", { tone: "ctrl" }),
];

export const ingressTlsRewriteE503: SceneDef = {
  title: "TLS, 404, 503 e 502: de qual lado do controller o erro nasce",
  summary: "O SNI escolhe o certificado, e o status do erro diz onde a cadeia quebrou: 404 (nenhuma regra), 503 (Service sem endpoints prontos) e 502 (o pod recusou a conexão).",
  shell: "kubectl",
  goals: [
    { text: "Ver o SNI escolher o certificado", step: 2 },
    { text: "Diagnosticar um 503 passo a passo", step: 5 },
    { text: "Diferenciar 503 de 502", step: 7 },
    { text: "Saber o que o 404 diz", step: 8 },
  ],
  steps: [
    // 1
    {
      kind: "contexto",
      nav: "A requisição",
      title: "Uma requisição HTTPS passa pelo controller",
      body: [
        "O cliente abre uma conexão TLS com o controller, que **termina** o TLS e fala HTTP com o pod. Quatro participantes estão em jogo: o cliente, o controller, a lista de endpoints do Service (EndpointSlice) e o pod.",
        "O erro que o cliente vê depende de **em qual elo** a cadeia quebra. A cena percorre cada um.",
      ],
      changes: ["4 participantes: cliente, controller, EndpointSlice, pod"],
      metrics: m25("—", "—"),
      stage: s25([], { laneState: { cli: st("conectando", "info"), ctl: st("Traefik", "info") } }),
    },
    // 2
    {
      kind: "conceito",
      nav: "SNI",
      title: "O SNI escolhe o certificado",
      body: [
        "O `ClientHello` carrega o nome do host em claro, o **SNI**. O controller procura um Ingress com `tls.hosts` para esse nome e apresenta o certificado do Secret `kubernetes.io/tls` referenciado.",
        "No laboratório, o SNI `loja.exemplo.com` recebeu `CN=loja.exemplo.com`; um nome sem Secret recebeu o certificado de fábrica do Traefik.",
      ],
      callout: { kind: "atencao", text: "Secret em outro namespace, ou certificado que não cobre o host, vira o certificado de fábrica, sem erro no Ingress." },
      changes: ["+ ClientHello com SNI", "+ certificado do Secret loja-tls"],
      metrics: m25("TLS ok", "—", "ok"),
      terminal: {
        suggest: ["kubectl get secret loja-tls"],
        outputs: { "kubectl get secret loja-tls": "NAME       TYPE                DATA   AGE\nloja-tls   kubernetes.io/tls   2      0s" },
      },
      stage: s25(SNI_MSGS, { laneState: { ctl: st("serve loja-tls", "ok") } }),
    },
    // 3
    {
      kind: "conceito",
      nav: "Request e lookup",
      title: "Com a conexão aberta, vem a requisição",
      body: [
        "O controller lê o `Host` e o caminho, acha a regra e o Service, e consulta a lista de **endpoints prontos** (EndpointSlices, aula 20) em vez do ClusterIP.",
        "Se há endpoints, ele escolhe um e envia a requisição ao IP do pod. O que importa agora é o que acontece quando **não há**.",
      ],
      changes: ["+ GET com Host: vazio.exemplo.com", "+ consulta aos endpoints do Service vazio"],
      metrics: m25("…", "—"),
      stage: s25([...SNI_MSGS, ...REQ_VAZIO], { laneState: { eps: st("Service vazio", "info") } }),
    },
    // 4
    {
      kind: "problema",
      nav: "Lista vazia",
      title: "503: o Service não tem endpoints prontos",
      body: [
        "A EndpointSlice do Service `vazio` está **vazia**. O controller não tem a quem enviar a requisição e responde `503 no available server`, sem nem falar com um pod.",
        "É o erro típico de um deploy que ainda não ficou pronto, de uma readiness que falha em todas as réplicas e, como aqui, de um `selector` que não casa com nenhuma label.",
      ],
      changes: ["EndpointSlice vazia", "Controller responde 503", "Nenhum pod recebeu nada"],
      metrics: m25("503", "sem endpoints", "bad"),
      terminal: {
        suggest: ["kubectl get endpointslices -l kubernetes.io/service-name=vazio"],
        outputs: { "kubectl get endpointslices -l kubernetes.io/service-name=vazio": "NAME          ADDRESSTYPE   PORTS     ENDPOINTS   AGE\nvazio-664k4   IPv4          <unset>   <unset>     24m" },
      },
      stage: s25(
        [...SNI_MSGS, ...REQ_VAZIO, msg("vazia", "eps", "ctl", 8, "endpoints: nenhum", { tone: "bad" }), msg("e503", "ctl", "cli", 9, "503 no available server", { tone: "bad" })],
        { laneState: { eps: st("vazia", "bad"), ctl: st("503", "bad") }, notes: [nota("eps", 8, "selector app=nada", "bad")] },
      ),
    },
    // 5
    {
      kind: "conceito",
      nav: "Achar a causa",
      title: "Do sintoma à causa em quatro comandos",
      body: [
        "Primeiro `kubectl describe ingress`: o Service aparece como `vazio:80 ()`, com parênteses vazios. Depois a EndpointSlice vazia, e então `kubectl get pods -l app=nada`, que não devolve pod algum.",
        "O selector do Service é `app=nada`, e os pods se chamam `app=api`. Se o selector estivesse certo, o próximo suspeito seria a readiness (`describe pod`), e o seguinte o `targetPort`.",
      ],
      changes: ["describe ingress mostra ()", "Nenhum pod tem a label app=nada"],
      metrics: m25("503", "selector errado", "bad"),
      terminal: {
        suggest: ["kubectl get pods -l app=nada", "kubectl describe svc vazio"],
        outputs: {
          "kubectl get pods -l app=nada": "No resources found in default namespace.",
          "kubectl describe svc vazio": "Name:         vazio\nNamespace:    default\nSelector:     app=nada\nType:         ClusterIP\nPort:         <unset>  80/TCP\nTargetPort:   8080/TCP\nEndpoints:    ",
        },
      },
      stage: s25(
        [msg("d1", "cli", "ctl", 0, "503 recebido", { tone: "bad" }), msg("d2", "ctl", "eps", 2, "describe: vazio:80 ()", { tone: "ctrl" }), msg("d3", "eps", "pod", 4, "get pods -l app=nada", { tone: "ctrl" })],
        { notes: [nota("pod", 5, "nenhum pod", "bad"), nota("eps", 6, "Service procura app=nada", "warn")], laneState: { eps: st("vazia", "bad"), pod: st("app=api", "info") } },
      ),
    },
    // 6
    {
      kind: "solucao",
      nav: "Selector certo",
      title: "Corrigido o selector, a lista se enche",
      body: [
        "Com `selector: app=api`, o controller de EndpointSlice passa a listar os pods prontos, o controller **observa a mudança** (watch) e a próxima requisição segue ao IP do pod.",
        "Não houve reinício do controller nem do Ingress: a configuração é dinâmica, e os endpoints prontos entram na distribuição assim que a readiness passa.",
      ],
      changes: ["EndpointSlice com 2 endereços", "Resposta 200 do pod"],
      metrics: m25("200", "—", "ok"),
      terminal: {
        suggest: ["kubectl get endpoints api"],
        outputs: { "kubectl get endpoints api": "NAME   ENDPOINTS                         AGE\napi    10.42.0.14:8080,10.42.0.15:8080   24m" },
      },
      stage: s25(
        [
          msg("g1", "cli", "ctl", 0, "GET / Host: api.exemplo.com", { tone: "data" }),
          msg("g2", "eps", "ctl", 1, "2 endpoints prontos", { tone: "ok" }),
          msg("g3", "ctl", "pod", 2, "GET / (10.42.0.14:8080)", { tone: "data" }),
          msg("g4", "pod", "cli", 3, "200 api", { tone: "ok" }),
        ],
        { laneState: { eps: st("2 prontos", "ok"), pod: st("Ready", "ok") } },
      ),
    },
    // 7
    {
      kind: "problema",
      nav: "502",
      title: "502: há endpoints, mas ninguém aceita",
      body: [
        "O Service `portaerrada` tem endpoints (`10.42.0.14:9999`), mas o container escuta na `8080`. O controller abre a conexão, recebe **recusa** e responde `502 Bad Gateway`.",
        "A diferença para o 503 é a mensagem do próprio status: no 503 a lista está **vazia**; no 502 ela tem endereços, e **nenhum** aceita a conexão. Aqui o suspeito é o `targetPort`.",
      ],
      callout: { kind: "chave", text: "503: lista vazia. 502: endereços que recusam ou fecham a conexão. Olhe a EndpointSlice antes de mexer em qualquer outra coisa." },
      changes: ["Endpoints com porta 9999", "Conexão recusada pelo pod", "Controller responde 502"],
      metrics: m25("502", "targetPort errado", "bad"),
      terminal: {
        suggest: ["kubectl describe svc portaerrada"],
        outputs: { "kubectl describe svc portaerrada": "Name:         portaerrada\nNamespace:    default\nSelector:     app=api\nType:         ClusterIP\nPort:         <unset>  80/TCP\nTargetPort:   9999/TCP\nEndpoints:    10.42.0.14:9999,10.42.0.15:9999" },
      },
      stage: s25(
        [
          msg("h1", "cli", "ctl", 0, "GET / Host: erro.exemplo.com", { tone: "data" }),
          msg("h2", "eps", "ctl", 1, "endpoints: :9999", { tone: "ctrl" }),
          msg("h3", "ctl", "pod", 2, "connect 10.42.0.14:9999", { tone: "bad", lost: true }),
          msg("h4", "ctl", "cli", 4, "502 Bad Gateway", { tone: "bad" }),
        ],
        { notes: [nota("pod", 2, "escuta na 8080", "warn")], laneState: { eps: st("2 endereços", "info"), pod: st("recusou", "bad"), ctl: st("502", "bad") } },
      ),
    },
    // 8
    {
      kind: "conceito",
      nav: "404 e rewrite",
      title: "404: nenhuma regra casou; e o rewrite",
      body: [
        "Um host ou caminho sem regra, e sem `defaultBackend`, termina no **404** do controller: não há nem lookup de endpoints. Se o pod devolvesse 404, a causa seria a aplicação, e a mensagem seria a dela.",
        "Quando o Ingress publica `/api` e o Service espera `/`, alguém precisa tirar o prefixo. A API não tem reescrita: no Traefik é um *Middleware* `stripPrefix`; no ingress-nginx, uma anotação `rewrite-target`. O pod viu `GET /pedidos?x=1` quando o cliente pediu `/api/pedidos?x=1`.",
      ],
      changes: ["404 sem lookup de endpoints", "Rewrite: /api/pedidos → /pedidos"],
      metrics: m25("404", "nenhuma regra", "warn"),
      terminal: {
        suggest: ['curl -s -H "Host: reescrita.exemplo.com" http://172.27.0.2/api/pedidos?x=1'],
        outputs: { 'curl -s -H "Host: reescrita.exemplo.com" http://172.27.0.2/api/pedidos?x=1': "GET /pedidos?x=1 HTTP/1.1\nHost: reescrita.exemplo.com" },
      },
      stage: s25(
        [
          msg("i1", "cli", "ctl", 0, "GET / Host: nenhum.net", { tone: "data" }),
          msg("i2", "ctl", "cli", 1, "404 page not found", { tone: "bad" }),
          msg("i3", "cli", "ctl", 4, "GET /api/pedidos?x=1", { tone: "data" }),
          msg("i4", "ctl", "pod", 5, "GET /pedidos?x=1", { tone: "data", detail: "stripPrefix /api" }),
        ],
        { notes: [nota("eps", 1, "não consultada", "info")], laneState: { ctl: st("sem regra", "warn") } },
      ),
    },
    // 9
    {
      kind: "resumo",
      nav: "Resumo",
      title: "O status diz onde a cadeia quebrou",
      body: [
        "404: nenhuma regra. 503: regra casou, sem endpoint pronto. 502: endereços que recusam. 504: o pod não respondeu a tempo.",
        "No cliente Java: o 503 e o 502 podem ser repetidos com espera crescente, desde que a operação seja idempotente; o 404 nunca se repete, e o 504 em uma escrita também não, porque o pod pode ter executado o pedido.",
      ],
      metrics: m25("4 códigos", "4 causas"),
      extra: [
        {
          kind: "grid",
          label: "Erros do controller",
          colHeaders: ["Código", "Onde quebrou", "Primeiro comando"],
          rows: [
            ["404", "nenhuma regra casou", "kubectl describe ingress"],
            ["503", "Service sem endpoint pronto", "kubectl get endpointslices"],
            ["502", "o pod recusou a conexão", "kubectl describe svc (targetPort)"],
            ["504", "o pod não respondeu a tempo", "logs do pod e timeouts do controller"],
          ],
        },
      ],
      stage: s25([msg("z1", "cli", "ctl", 0, "pedido", { tone: "data" }), msg("z2", "ctl", "cli", 1, "404 / 503 / 502 / 504", { tone: "ctrl" })]),
    },
  ],
};

// =====================================================================================
// Cena 26: Gateway API (isométrica)
// =====================================================================================

/** Zona de 7x7 centrada em (u, v) da tela; os 4 slots ficam nos cantos do losango. */
const Z = 7;
const zc = (id: string, u: number, v: number, label: string, tone: Tone, o: { status?: Status } = {}) => {
  const [cx, cy] = at(u, v);
  return zone(id, cx - Z / 2, cy - Z / 2, Z, Z, { label, tone, dashed: true, status: o.status });
};
const SL = { top: [1.7, 1.7], right: [5.3, 1.7], left: [1.7, 5.3], bottom: [5.3, 5.3] } as const;
type Slot26 = keyof typeof SL;

type Q26 = {
  ing?: boolean;
  cls?: { status?: Status; badges?: Badge[] };
  gw?: { status?: Status; badges?: Badge[] };
  rLoja?: { status?: Status; badges?: Badge[] };
  rCat?: boolean;
  v2?: { status?: Status; badges?: Badge[] };
  precos?: { status?: Status };
  grant?: boolean;
};

function entidades26(q: Q26): IsoEntity[] {
  const out: IsoEntity[] = [
    zc("z-infra", 0, -16, "ns infra", "sky"),
    zc("z-loja", -11, 0, "ns loja", "mana"),
    zc("z-cat", 11, 0, "ns catalogo", "arcane"),
    users("users", ...at(0, -30), 3, "usuários"),
  ];
  if (q.ing) out.push(box("ing", ...SL.left, "file-text", "Ingress único", { parent: "z-infra", size: "sm", tone: "violet", status: "warn", badges: [badge("host + TLS + regras", "warn")] }));
  if (q.cls) out.push(box("cls", ...SL.left, "layers", "GatewayClass", { parent: "z-infra", size: "sm", tone: "zinc", status: q.cls.status, badges: q.cls.badges }));
  if (q.gw) out.push(box("gw", ...SL.right, "router", "Gateway", { parent: "z-infra", size: "sm", tone: "ember", status: q.gw.status, badges: q.gw.badges }));
  if (q.rLoja) out.push(box("r-loja", ...SL.top, "git-branch", "HTTPRoute loja", { parent: "z-loja", size: "sm", tone: "mana", status: q.rLoja.status, badges: q.rLoja.badges }));
  out.push(pod26("v1", "z-loja", "left", "api-v1", "mana"));
  if (q.v2) out.push({ ...pod26("v2", "z-loja", "right", "api-v2", "mana"), status: q.v2.status, badges: q.v2.badges });
  if (q.rCat) out.push(box("r-cat", ...SL.top, "git-branch", "HTTPRoute catalogo", { parent: "z-cat", size: "sm", tone: "arcane" }));
  out.push(pod26("cat", "z-cat", "left", "catalogo-1", "arcane"));
  if (q.precos) out.push(box("precos", ...SL.right, "network", "Service precos", { parent: "z-cat", size: "sm", tone: "violet", status: q.precos.status }));
  if (q.grant) out.push(box("grant", ...SL.bottom, "key", "ReferenceGrant", { parent: "z-cat", size: "sm", tone: "rune", status: "new" }));
  return out;
}

const pod26 = (id: string, parent: string, slot: Slot26, label: string, tone: "mana" | "arcane") => {
  const [x, y] = SL[slot];
  return box(id, x, y, "box", label, { parent, size: "sm", tone, res: { kind: "pod", name: `${label}-6d5f7c9b8-x2k9p`, ready: "1/1", status: "Running", restarts: 0, age: "5m" } });
};

const stage26 = (q: Q26, links: IsoLink[] = [], flows: IsoFlow[] = []): SceneStep["stage"] => ({ mode: "iso", entities: entidades26(q), links, flows });

const m26 = (gateways: number, routes: number, papeis: string, tone?: Metric["tone"]): Metric[] => [
  { id: "gws", label: "Gateways", value: gateways },
  { id: "routes", label: "HTTPRoutes", value: routes },
  { id: "papeis", label: "Papéis", value: papeis, tone },
];

const GW_BADGES: Badge[] = [badge("443 HTTPS", "info"), badge("*.exemplo.com", "info")];
const PARENT = (from: string): IsoLink => link(from, "gw", { style: "dashed", tone: "ember" });

export const gatewayApi: SceneDef = {
  title: "Gateway API: GatewayClass, Gateway e HTTPRoute, um papel cada",
  summary: "O Ingress junta tudo em um objeto; a Gateway API separa o provedor (GatewayClass), a plataforma (Gateway) e os times (HTTPRoute), com peso, cabeçalho, mirror e ReferenceGrant no contrato.",
  shell: "kubectl",
  goals: [
    { text: "Separar GatewayClass, Gateway e HTTPRoute", step: 4 },
    { text: "Anexar rotas de dois times ao mesmo Gateway", step: 5 },
    { text: "Dividir tráfego por peso e por cabeçalho", step: 7 },
    { text: "Autorizar uma referência entre namespaces", step: 9 },
  ],
  steps: [
    // 1
    {
      kind: "problema",
      nav: "Um objeto só",
      title: "No Ingress, todos os papéis cabem em um objeto",
      body: [
        "Com o Ingress, quem escreve o objeto decide o host, o certificado e as regras de caminho: papéis que, em uma empresa, são de pessoas diferentes. A plataforma não consegue dizer que `loja.exemplo.com` é de um time e `catalogo.exemplo.com` de outro.",
        "O que sai do básico (peso, cabeçalho, reescrita, mirror) vira anotação de um controller e se perde ao trocar de produto.",
      ],
      changes: ["Um Ingress com host + TLS + regras", "Dois times editam o mesmo objeto"],
      metrics: m26(0, 0, "1 objeto", "warn"),
      focus: ["ing", "z-loja", "z-cat"],
      stage: stage26({ ing: true }, [link("ing", "v1", { style: "dashed", tone: "violet" }), link("ing", "cat", { style: "dashed", tone: "violet" })], [flow("users", "ing", 1)]),
    },
    // 2
    {
      kind: "conceito",
      nav: "GatewayClass",
      title: "GatewayClass: quem fornece a infraestrutura",
      body: [
        "A **GatewayClass** (escopo de cluster) diz qual implementação roda os Gateways: Envoy Gateway, Istio, Cilium, Traefik ou o balanceador de uma nuvem. Ela é equivalente à IngressClass, mas é só o primeiro dos três papéis.",
        "Os CRDs da Gateway API **não vêm** com o Kubernetes: são instalados à parte, junto com a implementação.",
      ],
      cmd: "kubectl get gatewayclass",
      changes: ["− Ingress único", "+ GatewayClass envoy"],
      metrics: m26(0, 0, "provedor"),
      focus: ["cls", "z-infra"],
      terminal: { suggest: ["kubectl get gatewayclass"], outputs: { "kubectl get gatewayclass": "NAME    CONTROLLER                                      ACCEPTED   AGE\nenvoy   gateway.envoyproxy.io/gatewayclass-controller   True       2d" } },
      stage: stage26({ cls: { status: "new", badges: [badge("envoy", "info")] } }),
    },
    // 3
    {
      kind: "conceito",
      nav: "Gateway",
      title: "Gateway: o operador define portas, hosts e TLS",
      body: [
        "O **Gateway** (de um namespace da plataforma) é o ponto de entrada: tem listeners (porta 443, protocolo HTTPS, host `*.exemplo.com`), o Secret do certificado e o `allowedRoutes`, que decide **quais namespaces** podem anexar rotas.",
        "O certificado fica com quem opera a plataforma, e os times de aplicação nunca tocam na chave privada.",
      ],
      callout: { kind: "chave", text: "`allowedRoutes.namespaces.from`: `Same`, `All` ou `Selector` (por label de namespace)." },
      cmd: "kubectl get gateway -n infra",
      changes: ["+ Gateway publico (listener 443)", "allowedRoutes: Selector"],
      metrics: m26(1, 0, "plataforma"),
      focus: ["gw", "cls", "users"],
      terminal: { suggest: ["kubectl get gateway -n infra"], outputs: { "kubectl get gateway -n infra": "NAME      CLASS   ADDRESS        PROGRAMMED   AGE\npublico   envoy   203.0.113.50   True         2d" } },
      stage: stage26({ cls: { badges: [badge("envoy", "info")] }, gw: { status: "new", badges: GW_BADGES } }, [link("cls", "gw", { style: "dashed", tone: "sky" }), link("users", "gw", { tone: "ember" })], [flow("users", "gw", 2)]),
    },
    // 4
    {
      kind: "conceito",
      nav: "HTTPRoute",
      title: "HTTPRoute: o time escreve as regras da aplicação",
      body: [
        "O time `loja` cria um **HTTPRoute** no namespace dele, com `hostnames`, `matches` e `backendRefs`, e o anexa ao Gateway por **`parentRefs`**. O Gateway só aceita a rota se o namespace passar no `allowedRoutes`.",
        "O time muda as regras quantas vezes quiser, sem pedir nada à plataforma, e a plataforma não vê o conteúdo do deploy deles.",
      ],
      cmd: "kubectl get httproute -n loja",
      changes: ["+ HTTPRoute loja", "parentRefs liga a rota ao Gateway", "Tráfego chega ao api-v1"],
      metrics: m26(1, 1, "time"),
      focus: ["r-loja", "gw", "v1"],
      terminal: { suggest: ["kubectl get httproute -n loja"], outputs: { "kubectl get httproute -n loja": "NAME   HOSTNAMES              AGE\nloja   [\"loja.exemplo.com\"]   12s" } },
      stage: stage26(
        { cls: { badges: [badge("envoy", "info")] }, gw: { badges: GW_BADGES }, rLoja: { status: "new", badges: [badge("loja.exemplo.com", "info")] } },
        [link("cls", "gw", { style: "dashed", tone: "sky" }), link("users", "gw", { tone: "ember" }), PARENT("r-loja"), link("r-loja", "v1", { style: "dashed", tone: "mana" })],
        [flow("users", "v1", 1, { via: ["gw", "r-loja"] })],
      ),
    },
    // 5
    {
      kind: "conceito",
      nav: "Dois times",
      title: "Outro time anexa a rota dele ao mesmo Gateway",
      body: [
        "O time `catalogo` cria o próprio HTTPRoute, para o host `catalogo.exemplo.com`, no namespace dele. As duas rotas compartilham **um** Gateway, um IP e um certificado, sem conhecer uma à outra.",
        "A precedência entre rotas está na especificação: `Exact` primeiro, depois o `PathPrefix` mais longo, o método, a quantidade de cabeçalhos e de parâmetros de query; empates ficam com a rota mais antiga.",
      ],
      changes: ["+ HTTPRoute catalogo", "Dois times, um Gateway"],
      metrics: m26(1, 2, "2 times"),
      focus: ["r-cat", "gw", "r-loja"],
      stage: stage26(
        { cls: { badges: [badge("envoy", "info")] }, gw: { badges: GW_BADGES }, rLoja: { badges: [badge("loja.exemplo.com", "info")] }, rCat: true },
        [link("cls", "gw", { style: "dashed", tone: "sky" }), link("users", "gw", { tone: "ember" }), PARENT("r-loja"), PARENT("r-cat"), link("r-loja", "v1", { style: "dashed", tone: "mana" }), link("r-cat", "cat", { style: "dashed", tone: "arcane" })],
        [flow("users", "v1", 1, { via: ["gw", "r-loja"] }), flow("users", "cat", 1, { via: ["gw", "r-cat"] })],
      ),
    },
    // 6
    {
      kind: "conceito",
      nav: "Peso",
      title: "backendRefs com weight: canário por peso",
      body: [
        "Entra a `api-v2`, e o HTTPRoute passa a ter dois `backendRefs`: `api-v1` com `weight: 95` e `api-v2` com `weight: 5`. A proporção é o peso sobre a soma: 95% e 5%, **por requisição**, sem multiplicar pods.",
        "Compare com o canário só com Services (aula 23): lá o percentual dependia do número de réplicas e valia por conexão.",
      ],
      callout: { kind: "bom-saber", text: "`weight: 0` desliga o backend sem removê-lo; o padrão de `weight` é 1." },
      changes: ["+ api-v2", "weight 95 / 5"],
      metrics: m26(1, 2, "peso 95/5"),
      focus: ["r-loja", "v1", "v2"],
      stage: stage26(
        { cls: { badges: [badge("envoy", "info")] }, gw: { badges: GW_BADGES }, rLoja: { badges: [badge("weight 95/5", "info")] }, rCat: true, v2: { status: "new", badges: [badge("5%", "info")] } },
        [link("cls", "gw", { style: "dashed", tone: "sky" }), link("users", "gw", { tone: "ember" }), PARENT("r-loja"), PARENT("r-cat"), link("r-loja", "v1", { style: "dashed", tone: "mana", label: "95" }), link("r-loja", "v2", { style: "dashed", tone: "mana", label: "5" }), link("r-cat", "cat", { style: "dashed", tone: "arcane" })],
        [flow("users", "v1", 3, { via: ["gw", "r-loja"] }), flow("users", "v2", 1, { via: ["gw", "r-loja"] })],
      ),
    },
    // 7
    {
      kind: "conceito",
      nav: "Cabeçalho",
      title: "Match por cabeçalho: o canário de quem pede",
      body: [
        "Uma regra com `headers: x-canario: \"1\"` manda quem envia o cabeçalho **direto** para a `api-v2`, antes da regra com pesos. É o canário de testadores e de funcionários, impossível só com Services.",
        "Os `matches` olham caminho, cabeçalhos, método e query. Os `filters` (`URLRewrite`, `RequestRedirect`, `RequestMirror`) são campos padronizados, e não anotações.",
      ],
      changes: ["x-canario: 1 → api-v2", "Demais requisições seguem os pesos"],
      metrics: m26(1, 2, "match por header"),
      focus: ["r-loja", "v2"],
      stage: stage26(
        { cls: { badges: [badge("envoy", "info")] }, gw: { badges: GW_BADGES }, rLoja: { badges: [badge("x-canario: 1", "info")] }, rCat: true, v2: { badges: [badge("100% do header", "info")] } },
        [link("cls", "gw", { style: "dashed", tone: "sky" }), link("users", "gw", { tone: "ember" }), PARENT("r-loja"), PARENT("r-cat"), link("r-loja", "v1", { style: "dashed", tone: "mana" }), link("r-loja", "v2", { style: "dashed", tone: "mana" }), link("r-cat", "cat", { style: "dashed", tone: "arcane" })],
        [flow("users", "v2", 2, { via: ["gw", "r-loja"] })],
      ),
    },
    // 8
    {
      kind: "problema",
      nav: "Sem permissão",
      title: "Referência entre namespaces, sem autorização",
      body: [
        "A loja quer consultar o Service `precos`, que é do namespace `catalogo`. Por segurança, isso **não é permitido** por padrão: quem recebe a referência precisa concedê-la.",
        "A rota continua funcionando para o resto, mas a referência é ignorada e a condição `ResolvedRefs` fica `False`. Não há erro silencioso: `kubectl describe httproute` mostra o motivo.",
      ],
      changes: ["+ backendRef para Service precos (catalogo)", "ResolvedRefs: False (RefNotPermitted)"],
      metrics: m26(1, 2, "sem grant", "warn"),
      focus: ["r-loja", "precos"],
      terminal: {
        suggest: ["kubectl describe httproute loja -n loja"],
        outputs: { "kubectl describe httproute loja -n loja": "Name:         loja\nNamespace:    loja\nStatus:\n  Parents:\n    Conditions:\n      Type:    Accepted\n      Status:  True\n      Type:    ResolvedRefs\n      Status:  False\n      Reason:  RefNotPermitted" },
      },
      stage: stage26(
        { cls: { badges: [badge("envoy", "info")] }, gw: { badges: GW_BADGES }, rLoja: { status: "warn", badges: [badge("ResolvedRefs False", "warn")] }, rCat: true, v2: {}, precos: { status: "muted" } },
        [link("cls", "gw", { style: "dashed", tone: "sky" }), PARENT("r-loja"), PARENT("r-cat"), link("r-loja", "precos", { style: "dashed", tone: "rose", label: "proibido" }), link("r-cat", "cat", { style: "dashed", tone: "arcane" })],
        [flow("r-loja", "precos", 1, { kind: "bad" })],
      ),
    },
    // 9
    {
      kind: "solucao",
      nav: "ReferenceGrant",
      title: "ReferenceGrant: o namespace de destino concede",
      body: [
        "O time `catalogo` cria um **ReferenceGrant** no próprio namespace: `from` um HTTPRoute do namespace `loja`, `to` um Service. A referência passa a ser resolvida, e `ResolvedRefs` vira `True`.",
        "O mesmo mecanismo permite que um Gateway use um Secret de outro namespace. O desenho é o de uma política de confiança: **quem recebe** a referência autoriza.",
      ],
      changes: ["+ ReferenceGrant no ns catalogo", "ResolvedRefs: True", "Tráfego chega a precos"],
      metrics: m26(1, 2, "grant ok", "ok"),
      focus: ["grant", "r-loja", "precos"],
      stage: stage26(
        { cls: { badges: [badge("envoy", "info")] }, gw: { badges: GW_BADGES }, rLoja: { badges: [badge("ResolvedRefs True", "ok")] }, rCat: true, v2: {}, precos: { status: "ok" }, grant: true },
        [link("cls", "gw", { style: "dashed", tone: "sky" }), PARENT("r-loja"), PARENT("r-cat"), link("r-loja", "precos", { style: "dashed", tone: "violet" }), link("grant", "precos", { style: "dashed", tone: "rune" }), link("r-cat", "cat", { style: "dashed", tone: "arcane" })],
        [flow("r-loja", "precos", 1)],
      ),
    },
    // 10
    {
      kind: "resumo",
      nav: "Resumo",
      title: "Três papéis, três objetos, um contrato",
      body: [
        "GatewayClass é do provedor, Gateway é da plataforma, HTTPRoute é do time. Peso, cabeçalho, método, reescrita, redirecionamento, mirror e referências entre namespaces estão no contrato da API, e não em anotações.",
        "A API Ingress segue funcionando, mas parou de evoluir. Para vários times e regras além de host e caminho, a Gateway API é o caminho.",
      ],
      metrics: m26(1, 2, "3 papéis"),
      extra: [
        {
          kind: "grid",
          label: "Quem opera cada objeto",
          colHeaders: ["Objeto", "Escopo", "Dono"],
          rows: [
            ["GatewayClass", "cluster", "provedor da infraestrutura"],
            ["Gateway", "namespace da plataforma", "operador do cluster"],
            ["HTTPRoute", "namespace da aplicação", "time da aplicação"],
            ["ReferenceGrant", "namespace de destino", "quem recebe a referência"],
          ],
        },
      ],
      focus: ["gw", "r-loja", "r-cat"],
      stage: stage26(
        { cls: { badges: [badge("envoy", "info")] }, gw: { badges: GW_BADGES }, rLoja: { badges: [badge("loja.exemplo.com", "info")] }, rCat: true, v2: {}, precos: {}, grant: true },
        [link("cls", "gw", { style: "dashed", tone: "sky" }), link("users", "gw", { tone: "ember" }), PARENT("r-loja"), PARENT("r-cat")],
      ),
    },
  ],
};
