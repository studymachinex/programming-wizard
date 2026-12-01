/**
 * Cenas do módulo "Segurança" da trilha Kubernetes, aulas 35 a 37.
 * rbacRolesEBindings: quem pode o quê, em qual namespace (iso, shell kubectl).
 * serviceAccountsEUsuarios: o token projetado, a chamada Java à API e o certificado da pessoa (sequência, shell kubectl).
 * securityContextEPodSecurity: pod privileged recusado pelo namespace restricted (iso, shell kubectl).
 * As saídas do terminal vêm de um k3s 1.34.1 descartável de um node só (RBAC, token projetado, CertificateSigningRequest e Pod Security).
 */
import type { Badge, IsoEntity, IsoFlow, IsoLink, Metric, SceneDef, SceneStep, SeqLane, SeqMessage, SeqNote, Status, Tone } from "../types";
import { box, flow, link, users, zone } from "../kit/common";
import { at } from "../kit/k8s";

type Tone4 = "ok" | "warn" | "bad" | "info";
const badge = (text: string, tone: Tone4): Badge => ({ text, tone });

// Zona de 7x7 centrada em (u, v) da tela; os 4 slots ficam nos cantos do losango.
const Z = 7;
const SL = { top: [1.7, 1.7], right: [5.3, 1.7], left: [1.7, 5.3], bottom: [5.3, 5.3] } as const;
type Slot = keyof typeof SL;
const zc = (id: string, u: number, v: number, label: string, tone: Tone, o: { status?: Status } = {}) => {
  const [cx, cy] = at(u, v);
  return zone(id, cx - Z / 2, cy - Z / 2, Z, Z, { label, tone, dashed: true, status: o.status });
};
const sub = (id: string, parent: string, slot: Slot, label: string, tone: Tone, o: { icon?: Parameters<typeof box>[3]; status?: Status; badges?: Badge[] } = {}) => {
  const [x, y] = SL[slot];
  return box(id, x, y, o.icon ?? "box", label, { parent, size: "sm", tone, status: o.status, badges: o.badges });
};

// =====================================================================================
// Cena 35: RBAC, Role, ClusterRole e bindings (isométrica)
// =====================================================================================

type Q35 = {
  nodes?: boolean;
  extra?: boolean; // pods/log e pods/exec em loja
  role?: { status?: Status; badges?: Badge[]; label?: string };
  rbLoja?: { status?: Status; badges?: Badge[]; label?: string };
  rbDev?: { status?: Status; badges?: Badge[]; label?: string };
  crb?: { status?: Status; badges?: Badge[]; label?: string };
  who?: { label?: string; status?: Status };
};

const SUBJ = at(0, 22);
const RB_LOJA = at(-11, 13);
const RB_DEV = at(11, 13);
const ROLE = at(0, 13);
const NODES_AT = at(0, -16);

function entidades35(q: Q35): IsoEntity[] {
  const out: IsoEntity[] = [zc("z-loja", -11, 0, "ns loja", "mana"), zc("z-dev", 11, 0, "ns dev", "arcane"), users("maria", ...SUBJ, 1, q.who?.label ?? "maria (grupo devs)")];
  out.push(sub("loja-pods", "z-loja", "top", "pods", "mana"), sub("loja-sec", "z-loja", "right", "secrets", "mana", { icon: "lock" }));
  out.push(sub("dev-pods", "z-dev", "top", "pods", "arcane"), sub("dev-sec", "z-dev", "right", "secrets", "arcane", { icon: "lock" }));
  if (q.extra) out.push(sub("loja-log", "z-loja", "left", "pods/log", "mana", { icon: "file-text" }), sub("loja-exec", "z-loja", "bottom", "pods/exec", "mana", { icon: "terminal" }));
  if (q.nodes) out.push(box("nodes", ...NODES_AT, "server", "nodes (cluster)", { size: "md", tone: "zinc" }));
  if (q.role) out.push(box("role", ...ROLE, "file-text", q.role.label ?? "Role pod-reader", { size: "sm", tone: "violet", status: q.role.status, badges: q.role.badges }));
  if (q.rbLoja) out.push(box("rb-loja", ...RB_LOJA, "key", q.rbLoja.label ?? "RoleBinding loja", { size: "sm", tone: "ember", status: q.rbLoja.status, badges: q.rbLoja.badges }));
  if (q.rbDev) out.push(box("rb-dev", ...RB_DEV, "key", q.rbDev.label ?? "RoleBinding dev", { size: "sm", tone: "ember", status: q.rbDev.status, badges: q.rbDev.badges }));
  if (q.crb) out.push(box("crb", ...ROLE, "key", q.crb.label ?? "ClusterRoleBinding", { size: "sm", tone: "rose", status: q.crb.status, badges: q.crb.badges }));
  return out;
}

const stage35 = (q: Q35, links: IsoLink[] = [], flows: IsoFlow[] = []): SceneStep["stage"] => ({ mode: "iso", entities: entidades35(q), links, flows });
const m35 = (loja: string, dev: string, cluster: string, tone?: Metric["tone"]): Metric[] => [
  { id: "loja", label: "pods em loja", value: loja, tone },
  { id: "dev", label: "pods em dev", value: dev },
  { id: "cluster", label: "nodes", value: cluster },
];

const CANI = (cmd: string, saida: string) => ({ [cmd]: saida });

export const rbacRolesEBindings: SceneDef = {
  title: "RBAC: quem pode o quê, em qual namespace",
  summary: "Um Role lista permissões, um RoleBinding as concede a um sujeito dentro de um namespace, e o ClusterRole e o ClusterRoleBinding ampliam o escopo; o modelo só soma permissões, e a mensagem do 403 diz qual regra falta.",
  shell: "kubectl",
  goals: [
    { text: "Ver que um Role sozinho não concede nada", step: 3 },
    { text: "Entender o escopo de namespace do RoleBinding", step: 5 },
    { text: "Reutilizar um ClusterRole por namespace", step: 6 },
    { text: "Reconhecer os subrecursos e a escalada", step: 8 },
  ],
  steps: [
    // 1
    {
      kind: "contexto",
      nav: "Sem permissões",
      title: "Uma pessoa autenticada ainda não pode nada",
      body: [
        "A Maria é do grupo `devs`. O certificado dela é válido e o API server sabe quem ela é (autenticação), mas, sem nenhum binding, o RBAC nega qualquer pedido: o padrão é **negar**.",
        "A cena mostra dois namespaces (`loja` e `dev`), os recursos de cada um e os nodes, que são do cluster inteiro.",
      ],
      changes: ["Maria autenticada, sem permissões", "Todos os pedidos negados (403)"],
      metrics: m35("403", "403", "403", "bad"),
      focus: ["maria", "loja-pods"],
      stage: stage35({}, [], [flow("maria", "loja-pods", 1, { kind: "bad" }), flow("maria", "dev-pods", 1, { kind: "bad" })]),
    },
    // 2
    {
      kind: "problema",
      nav: "cluster-admin",
      title: "O atalho: cluster-admin para todo mundo",
      body: [
        "Para \"funcionar logo\", alguém liga a Maria ao `cluster-admin` com um ClusterRoleBinding. Agora ela lê Secrets de todos os namespaces, apaga pods e altera os nodes.",
        "Se o token dela vazar, o atacante tem o cluster inteiro. O objetivo do RBAC é o oposto: dar a cada identidade **só** o que ela usa.",
      ],
      callout: { kind: "atencao", text: "O `403` revela o verbo que falta: não é preciso o `cluster-admin` para descobrir." },
      changes: ["+ ClusterRoleBinding cluster-admin", "Acesso a tudo, inclusive Secrets e nodes"],
      metrics: m35("tudo", "tudo", "tudo", "bad"),
      focus: ["crb", "maria", "nodes"],
      stage: stage35(
        { nodes: true, crb: { status: "bad", label: "cluster-admin", badges: [badge("* em *", "bad")] } },
        [link("maria", "crb", { tone: "rose" })],
        [flow("maria", "loja-sec", 1, { kind: "heavy" }), flow("maria", "dev-sec", 1, { kind: "heavy" }), flow("maria", "nodes", 1, { kind: "heavy" })],
      ),
    },
    // 3
    {
      kind: "conceito",
      nav: "Role sozinho",
      title: "Um Role lista permissões, mas não as concede a ninguém",
      body: [
        "O **Role** `pod-reader`, do namespace `loja`, tem uma regra: `get`, `list` e `watch` em `pods` (grupo de API core). É só uma lista: sem um binding, nenhum sujeito a recebe.",
        "Cada regra combina `apiGroups`, `resources` e `verbs` (e, se quiser, `resourceNames`). Não há \"negar\": o RBAC só soma.",
      ],
      cmd: "kubectl auth can-i list pods -n loja --as=maria --as-group=devs",
      changes: ["+ Role pod-reader (get, list, watch em pods)", "Sem binding: nada concedido"],
      metrics: m35("403", "403", "403", "bad"),
      focus: ["role", "maria"],
      terminal: {
        suggest: ["kubectl auth can-i list pods -n loja --as=maria --as-group=devs"],
        outputs: CANI("kubectl auth can-i list pods -n loja --as=maria --as-group=devs", "no"),
      },
      stage: stage35({ role: { status: "new", badges: [badge("get list watch", "info")] } }, [], [flow("maria", "loja-pods", 1, { kind: "bad" })]),
    },
    // 4
    {
      kind: "conceito",
      nav: "RoleBinding",
      title: "O RoleBinding liga o sujeito ao Role, dentro do namespace",
      body: [
        "O **RoleBinding** `devs-leem-pods` aponta para o grupo `devs` e para o Role `pod-reader`. A Maria, que está em `devs`, agora lista os pods de `loja`.",
        "O que ela **não** ganha continua negado: os Secrets de `loja` e os pods de `dev`.",
      ],
      cmd: "kubectl auth can-i list pods -n loja --as=maria --as-group=devs",
      changes: ["+ RoleBinding (grupo devs → pod-reader)", "pods de loja: permitido", "Secrets e outros namespaces: negados"],
      metrics: m35("permitido", "403", "403", "ok"),
      focus: ["rb-loja", "loja-pods", "loja-sec"],
      terminal: {
        suggest: ["kubectl auth can-i list pods -n loja --as=maria --as-group=devs", "kubectl auth can-i list secrets -n loja --as=maria --as-group=devs"],
        outputs: { ...CANI("kubectl auth can-i list pods -n loja --as=maria --as-group=devs", "yes"), ...CANI("kubectl auth can-i list secrets -n loja --as=maria --as-group=devs", "no") },
      },
      stage: stage35(
        { role: { badges: [badge("get list watch", "info")] }, rbLoja: { status: "new", badges: [badge("grupo devs", "info")] } },
        [link("maria", "rb-loja", { tone: "ember" }), link("rb-loja", "role", { style: "dashed", tone: "violet" })],
        [flow("maria", "loja-pods", 2, { via: ["rb-loja"] }), flow("maria", "loja-sec", 1, { kind: "bad" })],
      ),
    },
    // 5
    {
      kind: "conceito",
      nav: "Escopo do ns",
      title: "Role e RoleBinding valem só no namespace deles",
      body: [
        "Mesmo com o binding, a Maria não lê os pods de `dev`: o Role e o RoleBinding pertencem a `loja`, e o RBAC compara o namespace do pedido com o do binding.",
        "A mensagem do 403 diz exatamente o que faltou: `User \"maria\" cannot list resource \"pods\" in API group \"\" in the namespace \"dev\"`. É o texto para escrever a regra seguinte.",
      ],
      cmd: "kubectl get pods -n dev --as=maria --as-group=devs",
      changes: ["pods de dev: 403", "A mensagem do 403 indica usuário, verbo, recurso e namespace"],
      metrics: m35("permitido", "403", "403", "warn"),
      focus: ["rb-loja", "dev-pods"],
      terminal: {
        suggest: ["kubectl get pods -n dev --as=maria --as-group=devs"],
        outputs: { "kubectl get pods -n dev --as=maria --as-group=devs": 'Error from server (Forbidden): pods is forbidden: User "maria" cannot list resource "pods" in API group "" in the namespace "dev"' },
      },
      stage: stage35(
        { role: { badges: [badge("get list watch", "info")] }, rbLoja: { badges: [badge("grupo devs", "info")] } },
        [link("maria", "rb-loja", { tone: "ember" }), link("rb-loja", "role", { style: "dashed", tone: "violet" })],
        [flow("maria", "loja-pods", 2, { via: ["rb-loja"] }), flow("maria", "dev-pods", 1, { kind: "bad" })],
      ),
    },
    // 6
    {
      kind: "solucao",
      nav: "ClusterRole reuso",
      title: "ClusterRole + RoleBinding: o mesmo papel em cada namespace",
      body: [
        "Para dar leitura nos dois namespaces sem copiar o Role, use um **ClusterRole** (`view`) e um **RoleBinding por namespace** apontando para ele. O RoleBinding **limita** o ClusterRole ao namespace dele.",
        "No laboratório, o `view` ligado em `rbac` deixou a ServiceAccount listar Deployments ali e não em `default`; e o `view` **não** inclui Secrets.",
      ],
      cmd: "kubectl create rolebinding devs-view --clusterrole=view --group=devs -n dev",
      changes: ["+ ClusterRole view", "+ RoleBinding em dev", "pods de dev: permitido; Secrets: negado"],
      metrics: m35("permitido", "permitido", "403", "ok"),
      focus: ["rb-dev", "dev-pods", "dev-sec"],
      stage: stage35(
        { role: { label: "ClusterRole view", badges: [badge("sem Secrets", "info")] }, rbLoja: { badges: [badge("→ view", "info")] }, rbDev: { status: "new", badges: [badge("→ view", "info")] } },
        [link("maria", "rb-loja", { tone: "ember" }), link("maria", "rb-dev", { tone: "ember" }), link("rb-loja", "role", { style: "dashed", tone: "violet" }), link("rb-dev", "role", { style: "dashed", tone: "violet" })],
        [flow("maria", "loja-pods", 1, { via: ["rb-loja"] }), flow("maria", "dev-pods", 1, { via: ["rb-dev"] }), flow("maria", "loja-sec", 1, { kind: "bad" }), flow("maria", "dev-sec", 1, { kind: "bad" })],
      ),
    },
    // 7
    {
      kind: "conceito",
      nav: "ClusterRoleBinding",
      title: "ClusterRoleBinding: todos os namespaces e os recursos do cluster",
      body: [
        "Um **ClusterRoleBinding** vale em **todos** os namespaces, inclusive os que ainda vão existir, e é o único jeito de conceder recursos sem namespace, como `nodes`. Um RoleBinding nunca alcança um node.",
        "Por isso o `ClusterRole + ClusterRoleBinding` merece revisão em pull request: o raio de ação é o cluster.",
      ],
      callout: { kind: "chave", text: "Role + ClusterRoleBinding não existe: um binding de cluster só aponta para ClusterRole." },
      changes: ["+ ClusterRoleBinding (nodes: get, list)", "nodes: permitido", "RoleBinding não concede nodes"],
      metrics: m35("permitido", "permitido", "permitido", "ok"),
      focus: ["crb", "nodes"],
      stage: stage35(
        { nodes: true, crb: { status: "new", label: "CRB leitor-de-nodes", badges: [badge("nodes: get list", "info")] }, rbLoja: { badges: [badge("→ view", "info")] }, rbDev: { badges: [badge("→ view", "info")] } },
        [link("maria", "crb", { tone: "rose" }), link("maria", "rb-loja", { tone: "ember" }), link("maria", "rb-dev", { tone: "ember" })],
        [flow("maria", "nodes", 2, { via: ["crb"] }), flow("maria", "loja-pods", 1, { via: ["rb-loja"] }), flow("maria", "dev-pods", 1, { via: ["rb-dev"] })],
      ),
    },
    // 8
    {
      kind: "problema",
      nav: "Subrecursos e list",
      title: "pods não inclui pods/exec, e list de Secrets lê os valores",
      body: [
        "`pods/log` e `pods/exec` são recursos **separados** de `pods`: no laboratório, um papel só com `get` em `pods` negou o `pods/log`, e um papel só com `create` em `pods/exec` permitiu o exec e negou a leitura de pods. Cada subrecurso precisa ser concedido.",
        "E o verbo `list` **devolve o conteúdo**: quem pode `list` em `secrets` lê todos os valores do namespace, mesmo sem `get`. Conceda com o mesmo cuidado.",
      ],
      cmd: "kubectl auth can-i create pods --subresource=exec -n rbac --as=carol",
      changes: ["+ pods/log e pods/exec como recursos", "pods/log: permitido", "pods/exec: negado"],
      metrics: m35("log sim, exec não", "403", "403", "warn"),
      focus: ["loja-log", "loja-exec", "loja-sec"],
      terminal: {
        suggest: ["kubectl auth can-i get pods --subresource=log -n sub --as=dave", "kubectl auth can-i create pods --subresource=exec -n rbac --as=carol"],
        outputs: {
          "kubectl auth can-i get pods --subresource=log -n sub --as=dave": "no",
          "kubectl auth can-i create pods --subresource=exec -n rbac --as=carol": "yes",
        },
      },
      stage: stage35(
        { extra: true, role: { label: "Role pods + log", badges: [badge("pods, pods/log", "info")] }, rbLoja: { badges: [badge("grupo devs", "info")] } },
        [link("maria", "rb-loja", { tone: "ember" }), link("rb-loja", "role", { style: "dashed", tone: "violet" })],
        [flow("maria", "loja-pods", 1, { via: ["rb-loja"] }), flow("maria", "loja-log", 1, { via: ["rb-loja"] }), flow("maria", "loja-exec", 1, { kind: "bad" }), flow("maria", "loja-sec", 1, { kind: "bad" })],
      ),
    },
    // 9
    {
      kind: "problema",
      nav: "Escalada barrada",
      title: "Não dá para conceder o que não se tem",
      body: [
        "Se criar Roles bastasse para virar administrador, o RBAC não valeria nada. A API exige que quem cria um Role ou um binding **já tenha** as permissões que concede, a menos que tenha o verbo `escalate` (papéis) ou `bind` (bindings).",
        "No laboratório, uma ServiceAccount que podia criar Roles tentou criar um com `get` em Secrets e recebeu `attempting to grant RBAC permissions not currently held`. Esses dois verbos equivalem a `cluster-admin`.",
      ],
      cmd: "kubectl -n esc create role pega-secrets --verb=get --resource=secrets --as=system:serviceaccount:esc:gestor",
      changes: ["Criar Role com secrets: 403", "Verbos escalate e bind contornam a regra"],
      metrics: m35("permitido", "permitido", "permitido", "warn"),
      focus: ["role", "maria"],
      terminal: {
        suggest: ["kubectl -n esc create role pega-secrets --verb=get --resource=secrets --as=system:serviceaccount:esc:gestor"],
        outputs: {
          "kubectl -n esc create role pega-secrets --verb=get --resource=secrets --as=system:serviceaccount:esc:gestor":
            'Error from server (Forbidden): roles.rbac.authorization.k8s.io "pega-secrets" is forbidden: user "system:serviceaccount:esc:gestor" (groups=["system:serviceaccounts" "system:serviceaccounts:esc" "system:authenticated"]) is attempting to grant RBAC permissions not currently held:\n{APIGroups:[""], Resources:["secrets"], Verbs:["get"]}',
        },
      },
      stage: stage35(
        { role: { status: "bad", label: "Role pega-secrets", badges: [badge("secrets: get", "bad")] }, rbLoja: { badges: [badge("pode criar Roles", "info")] } },
        [link("maria", "rb-loja", { tone: "ember" })],
        [flow("maria", "role", 1, { kind: "bad" })],
      ),
    },
    // 10
    {
      kind: "resumo",
      nav: "Resumo",
      title: "Role, binding, escopo e mínimo privilégio",
      body: [
        "O RBAC soma permissões: Role e ClusterRole listam, RoleBinding e ClusterRoleBinding concedem. O RoleBinding limita ao namespace, mesmo apontando para um ClusterRole.",
        "Diagnostique com `kubectl auth can-i` e a mensagem do 403, dê uma ServiceAccount por aplicação, prefira RoleBinding a ClusterRoleBinding e trate `list secrets`, `pods/exec`, `escalate`, `bind` e `impersonate` como privilégios altos.",
      ],
      metrics: m35("por namespace", "por namespace", "só CRB", "ok"),
      extra: [
        {
          kind: "grid",
          label: "Combinações de papel e binding",
          colHeaders: ["Papel", "Binding", "Vale em"],
          rows: [
            ["Role", "RoleBinding", "o namespace do binding"],
            ["ClusterRole", "RoleBinding", "só o namespace do binding"],
            ["ClusterRole", "ClusterRoleBinding", "todos os namespaces e o cluster"],
            ["Role", "ClusterRoleBinding", "não existe"],
          ],
        },
      ],
      focus: ["rb-loja", "rb-dev", "maria"],
      stage: stage35(
        { nodes: true, role: { label: "ClusterRole view", badges: [badge("sem Secrets", "info")] }, rbLoja: { badges: [badge("→ view", "info")] }, rbDev: { badges: [badge("→ view", "info")] } },
        [link("maria", "rb-loja", { tone: "ember" }), link("maria", "rb-dev", { tone: "ember" })],
        [flow("maria", "loja-pods", 1, { via: ["rb-loja"] }), flow("maria", "dev-pods", 1, { via: ["rb-dev"] }), flow("maria", "nodes", 1, { kind: "bad" })],
      ),
    },
  ],
};

// =====================================================================================
// Cena 36: ServiceAccounts, tokens, usuários e certificados (sequência)
// =====================================================================================

const msg = (id: string, from: string, to: string, atRow: number, label: string, o: Partial<SeqMessage> = {}): SeqMessage => ({ id, from, to, at: atRow, label, ...o });
const nota = (lane: string, atRow: number, text: string, tone: Tone4 = "info"): SeqNote => ({ lane, at: atRow, text, tone });
const st = (text: string, tone?: Tone4) => ({ text, tone });
type SeqStage = Extract<SceneStep["stage"], { mode: "sequence" }>;

const LANES36: SeqLane[] = [
  { id: "kubelet", label: "kubelet", icon: "cog", tone: "zinc" },
  { id: "app", label: "App Java (pod)", icon: "box", tone: "arcane" },
  { id: "api", label: "API server", icon: "cpu", tone: "sky" },
];
const LANES36_H: SeqLane[] = [
  { id: "maria", label: "Maria (kubectl)", icon: "user", tone: "mana" },
  { id: "api", label: "API server", icon: "cpu", tone: "sky" },
  { id: "adm", label: "Administrador", icon: "shield", tone: "rose" },
];
const s36 = (messages: SeqMessage[], o: Partial<SeqStage> = {}, lanes: SeqLane[] = LANES36): SceneStep["stage"] => ({ mode: "sequence", lanes, messages, ...o });
const m36 = (a: string, b: string, tone?: Metric["tone"]): Metric[] => [
  { id: "a", label: "Token", value: a, tone },
  { id: "b", label: "Resposta", value: b, tone },
];

const MOUNT: SeqMessage[] = [
  msg("tr1", "kubelet", "api", 0, "TokenRequest (SA app, pod cliente)", { tone: "ctrl" }),
  msg("tr2", "api", "kubelet", 1, "JWT: aud, exp, pod", { tone: "ok" }),
  msg("mt", "kubelet", "app", 3, "monta token, ca.crt, namespace", { tone: "ctrl" }),
];
const CHAMADA: SeqMessage[] = [
  msg("rd", "app", "app", 5, "lê token e ca.crt", { tone: "ctrl" }),
  msg("get", "app", "api", 6, "GET /api/v1/namespaces/rbac/pods", { tone: "data", detail: "Authorization: Bearer ..." }),
  msg("aut", "api", "api", 9, "autentica e autoriza", { tone: "ctrl" }),
  msg("ok", "api", "app", 10, "200 PodList", { tone: "ok" }),
];

export const serviceAccountsEUsuarios: SceneDef = {
  title: "ServiceAccounts, tokens e usuários: como um pod e uma pessoa provam quem são",
  summary: "O kubelet pede um token temporário à API e o monta no pod; o app Java o lê a cada chamada e recebe 200 ou 403 do RBAC; a pessoa se autentica por um certificado emitido por uma CertificateSigningRequest (CN é o usuário, O são os grupos).",
  shell: "kubectl",
  goals: [
    { text: "Ver o token projetado ser pedido e montado", step: 2 },
    { text: "Fazer a chamada Java à API e ler o 200 e o 403", step: 4 },
    { text: "Entender a renovação do token", step: 7 },
    { text: "Emitir o certificado de uma pessoa", step: 8 },
  ],
  steps: [
    // 1
    {
      kind: "contexto",
      nav: "Pod e a API",
      title: "Um pod Java que precisa falar com o API server",
      body: [
        "A aplicação lista os pods do próprio namespace para descobrir réplicas vizinhas. Ela precisa provar **quem é** (autenticação) antes de o RBAC decidir o que pode fazer.",
        "A identidade é a **ServiceAccount** `app`, do namespace `rbac`: o nome completo, para o RBAC, é `system:serviceaccount:rbac:app`.",
      ],
      cmd: "kubectl auth whoami --as=system:serviceaccount:rbac:app",
      changes: ["Pod com a ServiceAccount app", "Identidade: system:serviceaccount:rbac:app"],
      metrics: m36("—", "—"),
      terminal: {
        suggest: ["kubectl auth whoami --as=system:serviceaccount:rbac:app"],
        outputs: { "kubectl auth whoami --as=system:serviceaccount:rbac:app": "ATTRIBUTE   VALUE\nUsername    system:serviceaccount:rbac:app\nGroups      [system:serviceaccounts system:serviceaccounts:rbac system:authenticated]" },
      },
      stage: s36([msg("ini", "app", "app", 0, "precisa listar pods", { tone: "ctrl" })], { laneState: { app: st("sem credencial", "warn"), api: st("exige identidade", "info") } }),
    },
    // 2
    {
      kind: "conceito",
      nav: "Token projetado",
      title: "O kubelet pede um token temporário e o monta no pod",
      body: [
        "Ao iniciar o pod, o kubelet chama a **TokenRequest API**: um JWT assinado, com **audiência**, **prazo** (`expirationSeconds: 3607` no laboratório) e **vínculo com o pod**. Apagou o pod, o token deixa de valer.",
        "O token vai para um volume `projected`, junto com o `ca.crt` e o `namespace`. Desde a 1.24, nenhum Secret de token é criado: o antigo, eterno, só existe se alguém o pedir.",
      ],
      cmd: "kubectl -n rbac exec cliente -- ls /var/run/secrets/kubernetes.io/serviceaccount/",
      changes: ["+ TokenRequest ao API server", "+ JWT com aud, exp e pod", "+ volume projected montado no pod"],
      metrics: m36("temporário", "—", "ok"),
      terminal: {
        suggest: ["kubectl -n rbac exec cliente -- ls /var/run/secrets/kubernetes.io/serviceaccount/"],
        outputs: { "kubectl -n rbac exec cliente -- ls /var/run/secrets/kubernetes.io/serviceaccount/": "ca.crt  namespace  token" },
      },
      stage: s36(MOUNT, { laneState: { kubelet: st("projected volume", "info"), app: st("token montado", "ok") } }),
    },
    // 3
    {
      kind: "conceito",
      nav: "Claims do JWT",
      title: "O que há dentro do token",
      body: [
        "O payload do JWT (base64) leva `sub` (`system:serviceaccount:rbac:app`), `aud` (para quem o token vale), `exp` e o objeto `kubernetes.io` com o namespace, a ServiceAccount, **o pod** e o node.",
        "No laboratório, o `exp` ficou a cerca de um ano do `iat`, mas o claim `warnafter` marcava 1 hora: o API server estende a validade por padrão, e o kubelet renova o arquivo antes de a hora vencer.",
      ],
      callout: { kind: "bom-saber", text: "Um serviço externo deve exigir a **sua** audiência (`aud`) e validar o token com a API TokenReview." },
      changes: ["JWT: sub, aud, exp e vínculo com o pod", "warnafter indica o prazo real (1 h)"],
      metrics: m36("JWT", "—"),
      stage: s36([...MOUNT, msg("jwt", "app", "app", 5, "JWT: sub, aud, exp, pod", { tone: "ctrl" })], { notes: [nota("api", 1, "assina o token", "info")], laneState: { app: st("token montado", "ok") } }),
    },
    // 4
    {
      kind: "solucao",
      nav: "Chamada Java",
      title: "O app Java lê o token e chama a API",
      body: [
        "O cliente confia só na CA do cluster (`ca.crt`), lê o `token` **a cada chamada** e envia `Authorization: Bearer ...`. O API server **autentica** (assinatura, prazo, audiência, pod ainda existente) e depois **autoriza** com o RBAC.",
        "Com um Role de leitura em `pods` de `rbac`, a chamada devolveu `200` com a lista de pods.",
      ],
      changes: ["+ GET /api/v1/namespaces/rbac/pods", "API autentica e autoriza", "200 PodList"],
      metrics: m36("válido", "200", "ok"),
      stage: s36([...MOUNT, ...CHAMADA], { notes: [nota("app", 7, "ca.crt como âncora de confiança", "info")], laneState: { api: st("RBAC permite", "ok"), app: st("200", "ok") } }),
    },
    // 5
    {
      kind: "problema",
      nav: "403 no default",
      title: "Autenticado, mas sem permissão: 403",
      body: [
        "A mesma chamada para `namespaces/default/pods` devolveu **403**: a identidade é válida, e o RBAC não encontrou permissão naquele namespace. A mensagem repete o usuário, o verbo, o recurso e o namespace.",
        "Sem o cabeçalho de autorização, o mesmo endpoint respondeu **401**. A diferença entre 401 (autenticação) e 403 (autorização) é a primeira pista de diagnóstico.",
      ],
      cmd: "kubectl get pods -n default --as=system:serviceaccount:rbac:app",
      changes: ["GET em default: 403", "Sem token: 401"],
      metrics: m36("válido", "403", "bad"),
      terminal: {
        suggest: ["kubectl get pods -n default --as=system:serviceaccount:rbac:app"],
        outputs: { "kubectl get pods -n default --as=system:serviceaccount:rbac:app": 'Error from server (Forbidden): pods is forbidden: User "system:serviceaccount:rbac:app" cannot list resource "pods" in API group "" in the namespace "default"' },
      },
      stage: s36(
        [msg("g1", "app", "api", 0, "GET .../namespaces/default/pods", { tone: "data" }), msg("g2", "api", "api", 1, "autentica: ok; RBAC: nega", { tone: "ctrl" }), msg("g3", "api", "app", 2, "403 Forbidden", { tone: "bad" }), msg("g4", "app", "api", 4, "GET sem Authorization", { tone: "data" }), msg("g5", "api", "app", 5, "401 Unauthorized", { tone: "bad" })],
        { laneState: { api: st("403 / 401", "bad") } },
      ),
    },
    // 6
    {
      kind: "problema",
      nav: "Token guardado",
      title: "Quem lê o token uma vez só leva 401 depois",
      body: [
        "O kubelet **renova** o arquivo do token antes de vencer. O app que leu o token na inicialização e o guardou em uma variável continua enviando o valor antigo, e, depois do prazo, a API responde `401`.",
        "A correção é simples: reler o arquivo a cada chamada (ou periodicamente), como faz o cliente oficial.",
      ],
      callout: { kind: "atencao", text: "Token em variável estática ou em arquivo de configuração é o erro clássico: ele envelhece, ou vaza." },
      changes: ["App usa o token antigo", "Token vencido: 401"],
      metrics: m36("vencido", "401", "bad"),
      stage: s36(
        [msg("v1", "app", "api", 0, "GET (token da inicialização)", { tone: "data" }), msg("v2", "api", "api", 1, "exp vencido", { tone: "bad" }), msg("v3", "api", "app", 2, "401 Unauthorized", { tone: "bad" })],
        { notes: [nota("app", 3, "guardou o token em uma variável", "warn")], laneState: { app: st("token antigo", "bad"), api: st("rejeita", "bad") } },
      ),
    },
    // 7
    {
      kind: "solucao",
      nav: "Renovação",
      title: "O kubelet renova, e o app relê o arquivo",
      body: [
        "Perto do fim da validade (por volta de 80% do prazo), o kubelet pede um novo token e **troca o arquivo** montado. O app que lê o arquivo a cada chamada passa a usar o novo valor sem reiniciar.",
        "Para os pods que **não** falam com a API, desligue o token: `automountServiceAccountToken: false` na ServiceAccount ou no pod. Menos uma credencial para um atacante achar.",
      ],
      changes: ["+ novo TokenRequest", "Arquivo do token atualizado", "App relê e continua com 200"],
      metrics: m36("renovado", "200", "ok"),
      stage: s36(
        [msg("n1", "kubelet", "api", 0, "novo TokenRequest (≈80% do prazo)", { tone: "ctrl" }), msg("n2", "api", "kubelet", 1, "novo JWT", { tone: "ok" }), msg("n3", "kubelet", "app", 3, "troca o arquivo token", { tone: "ctrl" }), msg("n4", "app", "api", 5, "GET (relê o token)", { tone: "data" }), msg("n5", "api", "app", 6, "200", { tone: "ok" })],
        { laneState: { app: st("relê a cada chamada", "ok") } },
      ),
    },
    // 8
    {
      kind: "conceito",
      nav: "Cert. da pessoa",
      title: "Pessoas não são objetos: o certificado traz o nome e os grupos",
      body: [
        "`kubectl get users` não existe. A Maria gera uma chave e uma CSR com `/CN=maria/O=devs` e a envia como **CertificateSigningRequest**; o administrador **aprova**, e o certificado assinado pela CA do cluster volta no `status`. `CN` é o usuário e cada `O` é um grupo.",
        "No laboratório, `kubectl auth whoami` mostrou `Username maria` e `Groups [devs system:authenticated]`. Sem RoleBinding para `devs`, ela é autenticada e **negada** (403).",
      ],
      cmd: "kubectl get csr maria",
      changes: ["+ CSR com CN=maria e O=devs", "Administrador aprova", "Certificado emitido: identidade maria, grupo devs"],
      metrics: m36("certificado", "403 até o binding", "warn"),
      terminal: {
        suggest: ["kubectl get csr maria"],
        outputs: { "kubectl get csr maria": "NAME    AGE   SIGNERNAME                            REQUESTOR      REQUESTEDDURATION   CONDITION\nmaria   1s    kubernetes.io/kube-apiserver-client   system:admin   24h                 Approved,Issued" },
      },
      stage: s36(
        [
          msg("c1", "maria", "api", 0, "CSR: CN=maria, O=devs", { tone: "ctrl" }),
          msg("c2", "adm", "api", 2, "certificate approve", { tone: "ok" }),
          msg("c3", "api", "maria", 3, "certificado assinado (24 h)", { tone: "ok" }),
          msg("c4", "maria", "api", 5, "kubectl com o certificado", { tone: "data" }),
          msg("c5", "api", "maria", 6, "maria, grupo devs", { tone: "ok" }),
        ],
        { laneState: { maria: st("sem permissões", "warn"), api: st("CA do cluster", "info") } },
        LANES36_H,
      ),
    },
    // 9
    {
      kind: "tradeoff",
      nav: "Revogação e OIDC",
      title: "O certificado não se revoga: prazo curto ou OIDC",
      body: [
        "O API server **não consulta lista de revogação**: um certificado vazado vale até expirar. Por isso o prazo deve ser curto (a CSR aceita `expirationSeconds`, mínimo de 10 minutos).",
        "Para pessoas, a prática é o **OIDC**: o provedor de identidade (Keycloak, Entra, Google) entrega o token com nome e grupos, e o acesso acaba quando a conta é desativada. Conceda permissões a **grupos**, nunca a pessoas.",
      ],
      changes: ["Certificado vazado vale até expirar", "OIDC: acesso acaba com a conta"],
      metrics: m36("curto ou OIDC", "—", "warn"),
      stage: s36(
        [msg("o1", "maria", "adm", 0, "login no provedor (OIDC)", { tone: "ctrl" }), msg("o2", "adm", "maria", 1, "id token: nome + grupos", { tone: "ok" }), msg("o3", "maria", "api", 3, "kubectl com o token", { tone: "data" }), msg("o4", "api", "maria", 4, "RBAC pelo grupo devs", { tone: "ok" })],
        { notes: [nota("adm", 5, "o provedor decide quem entra", "info")], laneState: { adm: st("provedor de identidade", "info") } },
        LANES36_H,
      ),
    },
    // 10
    {
      kind: "resumo",
      nav: "Resumo",
      title: "Pod: token projetado. Pessoa: certificado ou OIDC",
      body: [
        "O pod usa uma ServiceAccount e um token temporário, com audiência e vínculo com o pod, que o app deve reler. Sem necessidade da API, desligue o token.",
        "A pessoa chega com um certificado (CN e O) ou um token OIDC, e o RBAC se liga ao grupo. O status HTTP indica a fase: 401 é autenticação, 403 é autorização.",
      ],
      metrics: m36("projetado", "401 ou 403"),
      extra: [
        {
          kind: "grid",
          label: "Quem usa o quê",
          colHeaders: ["Identidade", "Credencial", "Observação"],
          rows: [
            ["Pod", "token projetado (JWT)", "temporário; reler o arquivo"],
            ["Pipeline", "kubectl create token", "--duration curto, aud própria"],
            ["Pessoa", "certificado ou OIDC", "sem revogação no certificado"],
            ["Legado", "Secret de token", "eterno: evitar"],
          ],
        },
      ],
      stage: s36([msg("r1", "app", "api", 0, "Bearer token", { tone: "data" }), msg("r2", "api", "app", 1, "200 / 401 / 403", { tone: "ctrl" })], { laneState: { api: st("autentica e autoriza", "info") } }),
    },
  ],
};

// =====================================================================================
// Cena 37: SecurityContext e Pod Security Standards (isométrica)
// =====================================================================================

type Q37 = {
  admission?: { status?: Status; badges?: Badge[] };
  labels?: [string, string, string];
  pods?: Partial<Record<"priv" | "comum" | "seguro", { status?: Status; badges?: Badge[] }>>;
  deploy?: boolean;
  dev?: boolean;
};

const ADM_AT = at(0, 14);
const DEV_AT = at(0, 25);

function entidades37(q: Q37): IsoEntity[] {
  const lab = q.labels ?? ["ns infra", "ns prod", "ns stage"];
  const out: IsoEntity[] = [zc("z-infra", 0, -16, lab[0], "sky"), zc("z-prod", -11, 0, lab[1], "mana"), zc("z-stage", 11, 0, lab[2], "arcane")];
  if (q.dev !== false) out.push(users("dev", ...DEV_AT, 1, "quem aplica o YAML"));
  if (q.admission) out.push(box("adm", ...ADM_AT, "shield", "Pod Security (admission)", { size: "md", tone: "ember", status: q.admission.status, badges: q.admission.badges }));
  const p = q.pods ?? {};
  if (p.comum) out.push(sub("comum", "z-prod", "top", "pod comum", "mana", { status: p.comum.status, badges: p.comum.badges }));
  if (p.priv) out.push(sub("priv", "z-prod", "left", "pod privileged", "rose", { status: p.priv.status, badges: p.priv.badges, icon: "alert" }));
  if (p.seguro) out.push(sub("seguro", "z-prod", "right", "pod seguro", "mana", { status: p.seguro.status, badges: p.seguro.badges, icon: "lock" }));
  if (q.deploy) {
    out.push(
      sub("deploy", "z-stage", "top", "Deployment web", "arcane", { icon: "layers", badges: [badge("0/1", "bad")], status: "warn" }),
      sub("rs", "z-stage", "left", "ReplicaSet", "arcane", { icon: "refresh", status: "bad", badges: [badge("FailedCreate", "bad")] }),
    );
  }
  return out;
}

const stage37 = (q: Q37, links: IsoLink[] = [], flows: IsoFlow[] = []): SceneStep["stage"] => ({ mode: "iso", entities: entidades37(q), links, flows });
const m37 = (aceitos: number | string, recusados: number | string, tone?: Metric["tone"]): Metric[] => [
  { id: "ok", label: "Pods aceitos", value: aceitos },
  { id: "bad", label: "Pods recusados", value: recusados, tone },
  { id: "nivel", label: "Nível em prod", value: "restricted" },
];

const RESTRICTED_ERR =
  'Error from server (Forbidden): pods "comum" is forbidden: violates PodSecurity "restricted:latest": allowPrivilegeEscalation != false (container "c" must set securityContext.allowPrivilegeEscalation=false), unrestricted capabilities (container "c" must set securityContext.capabilities.drop=["ALL"]), runAsNonRoot != true (pod or container "c" must set securityContext.runAsNonRoot=true), seccompProfile (pod or container "c" must set securityContext.seccompProfile.type to "RuntimeDefault" or "Localhost")';

export const securityContextEPodSecurity: SceneDef = {
  title: "SecurityContext e Pod Security: o namespace restricted recusa o pod privileged",
  summary: "O securityContext endurece cada pod (usuário, capabilities, sistema de arquivos, seccomp), e o Pod Security Admission recusa, por label de namespace, o pod que pede mais do que o nível permite (privileged, baseline ou restricted).",
  shell: "kubectl",
  goals: [
    { text: "Ver o que um pod endurecido pede", step: 3 },
    { text: "Distinguir os níveis e os modos do Pod Security", step: 5 },
    { text: "Ler a recusa do admission e corrigir o pod", step: 7 },
    { text: "Adotar sem quebrar (warn, audit, dry-run)", step: 9 },
  ],
  steps: [
    // 1
    {
      kind: "contexto",
      nav: "Três namespaces",
      title: "Três namespaces, três níveis de confiança",
      body: [
        "O cluster tem um namespace de infraestrutura (CNI, drivers), um de produção e um de homologação. Cada um deveria aceitar pods de acordo com a confiança que merece.",
        "Alguém aplica YAMLs nos três: a pergunta é quem **impede** que um manifesto peça poder demais.",
      ],
      changes: ["3 namespaces: infra, prod e stage", "Nenhuma restrição ainda"],
      metrics: m37(0, 0),
      focus: ["dev", "z-prod"],
      stage: stage37({}),
    },
    // 2
    {
      kind: "problema",
      nav: "Pod comum",
      title: "Por padrão, o pod roda como root, com capabilities e escrita livre",
      body: [
        "Um pod sem `securityContext` roda com o usuário que a imagem escolheu (muitas vezes root), com as **14 capabilities** padrão do runtime, sistema de arquivos gravável, `no_new_privs` desligado e **sem** filtro seccomp (o padrão do Kubernetes é `Unconfined`).",
        "E nada impede um manifesto de pedir `privileged: true`, `hostNetwork` ou `hostPath`. Quem pode criar pods em um namespace pode escrever isso.",
      ],
      callout: { kind: "atencao", text: "`privileged: true` dá ao container quase os poderes do node." },
      changes: ["+ pod comum: root, 14 capabilities, rootfs gravável", "+ pod privileged: poderes do node"],
      metrics: m37(2, 0, "bad"),
      focus: ["comum", "priv"],
      stage: stage37({
        pods: { comum: { status: "warn", badges: [badge("root", "bad"), badge("14 caps", "warn")] }, priv: { status: "bad", badges: [badge("privileged", "bad")] } },
      }),
    },
    // 3
    {
      kind: "conceito",
      nav: "securityContext",
      title: "O securityContext fecha as portas, uma a uma",
      body: [
        "`runAsNonRoot` e `runAsUser: 10001` tiram o root; `allowPrivilegeEscalation: false` liga o `no_new_privs`; `capabilities.drop: [\"ALL\"]` zera as capabilities; `readOnlyRootFilesystem: true` impede escrever fora dos volumes; `seccompProfile: RuntimeDefault` filtra chamadas de sistema.",
        "No laboratório, o pod endurecido tinha `uid=10001`, `CapEff` zerado, `NoNewPrivs: 1` e `Seccomp: 2`, e `touch /x` falhou com `Read-only file system`.",
      ],
      cmd: "kubectl -n psa exec seguro -- sh -c 'id; touch /x; grep -E \"CapEff|NoNewPrivs|Seccomp:\" /proc/1/status'",
      changes: ["+ pod seguro: uid 10001, drop ALL, rootfs somente leitura", "CapEff zerado, NoNewPrivs 1, seccomp ativo"],
      metrics: m37(3, 0, "ok"),
      focus: ["seguro"],
      terminal: {
        suggest: ["kubectl -n psa exec seguro -- id", "kubectl -n psa exec seguro -- touch /x"],
        outputs: { "kubectl -n psa exec seguro -- id": "uid=10001 gid=0(root) groups=0(root)", "kubectl -n psa exec seguro -- touch /x": "touch: /x: Read-only file system\ncommand terminated with exit code 1" },
      },
      stage: stage37({ pods: { comum: { status: "warn", badges: [badge("root", "bad")] }, priv: { status: "bad", badges: [badge("privileged", "bad")] }, seguro: { status: "new", badges: [badge("uid 10001", "ok"), badge("drop ALL", "ok")] } } }),
    },
    // 4
    {
      kind: "conceito",
      nav: "Os 3 níveis",
      title: "Pod Security Standards: privileged, baseline e restricted",
      body: [
        "**privileged** não restringe nada (infraestrutura). **baseline** impede as escaladas conhecidas: `privileged`, `hostNetwork`, `hostPath`, `hostPort` e capabilities fora do padrão. **restricted** segue as boas práticas: exige `runAsNonRoot`, `allowPrivilegeEscalation: false`, `drop: [\"ALL\"]`, seccomp e volumes restritos.",
        "A recomendação: `restricted` para aplicações, `baseline` para o que ainda não se adaptou, `privileged` só onde há motivo.",
      ],
      changes: ["infra: privileged", "stage: baseline", "prod: restricted"],
      metrics: m37(3, 0),
      focus: ["z-infra", "z-prod", "z-stage"],
      stage: stage37({ labels: ["infra · privileged", "prod · restricted", "stage · baseline"] }),
    },
    // 5
    {
      kind: "conceito",
      nav: "Labels e modos",
      title: "O nível se aplica por label do namespace, em três modos",
      body: [
        "O **Pod Security Admission** é um controller embutido no API server (a PodSecurityPolicy foi removida na 1.25). Ele lê labels como `pod-security.kubernetes.io/enforce: restricted` no namespace.",
        "Os modos: **enforce** recusa o pod, **audit** o aceita e registra no log de auditoria, **warn** o aceita e avisa o usuário. Podem ser combinados, cada um com seu nível.",
      ],
      cmd: "kubectl label ns psa pod-security.kubernetes.io/enforce=restricted pod-security.kubernetes.io/warn=restricted",
      changes: ["+ admission Pod Security no caminho do pedido", "Namespace prod com enforce=restricted"],
      metrics: m37(3, 0),
      focus: ["adm", "z-prod"],
      terminal: {
        suggest: ["kubectl get ns psa --show-labels"],
        outputs: { "kubectl get ns psa --show-labels": "NAME   STATUS   AGE   LABELS\npsa    Active   0s    kubernetes.io/metadata.name=psa,pod-security.kubernetes.io/enforce-version=latest,pod-security.kubernetes.io/enforce=restricted,pod-security.kubernetes.io/warn=restricted" },
      },
      stage: stage37({ labels: ["infra · privileged", "prod · enforce=restricted", "stage · baseline"], admission: { status: "new", badges: [badge("enforce warn audit", "info")] } }, [link("dev", "adm", { tone: "ember" })], [flow("dev", "adm", 1)]),
    },
    // 6
    {
      kind: "problema",
      nav: "Recusado",
      title: "O pod privileged e o pod comum são recusados em prod",
      body: [
        "O `kubectl apply` do pod privileged recebe `403` do admission: `violates PodSecurity \"restricted:latest\"`, com a **lista exata** do que faltou (`privileged`, `allowPrivilegeEscalation`, `capabilities`, `runAsNonRoot`, `seccompProfile`). O pod comum, sem nada, também.",
        "O pod nem chega a existir: a recusa acontece na admissão, antes de o scheduler ver o pedido.",
      ],
      cmd: "kubectl apply -n psa -f comum.yaml",
      changes: ["pod privileged: 403", "pod comum: 403", "A mensagem lista cada campo que falta"],
      metrics: m37(0, 2, "bad"),
      focus: ["adm", "priv", "comum"],
      terminal: { suggest: ["kubectl apply -n psa -f comum.yaml"], outputs: { "kubectl apply -n psa -f comum.yaml": RESTRICTED_ERR } },
      stage: stage37(
        { labels: ["infra · privileged", "prod · enforce=restricted", "stage · baseline"], admission: { status: "bad", badges: [badge("403", "bad")] }, pods: { comum: { status: "dead", badges: [badge("recusado", "bad")] }, priv: { status: "dead", badges: [badge("recusado", "bad")] } } },
        [link("dev", "adm", { tone: "ember" })],
        [flow("dev", "adm", 1), flow("adm", "comum", 1, { kind: "bad" }), flow("adm", "priv", 1, { kind: "bad" })],
      ),
    },
    // 7
    {
      kind: "solucao",
      nav: "Pod seguro aceito",
      title: "Com o securityContext certo, o pod passa",
      body: [
        "O manifesto com `runAsNonRoot`, `runAsUser`, `allowPrivilegeEscalation: false`, `drop: [\"ALL\"]` e seccomp `RuntimeDefault` é aceito pelo nível `restricted`. A imagem precisa cooperar: `USER` numérico, porta alta e escrita só em volumes.",
        "Em um namespace `baseline`, um pod com `hostNetwork: true` foi recusado com `violates PodSecurity \"baseline:latest\": host namespaces (hostNetwork=true)`.",
      ],
      changes: ["pod seguro: aceito", "pods comum e privileged continuam recusados"],
      metrics: m37(1, 2, "warn"),
      focus: ["adm", "seguro"],
      stage: stage37(
        { labels: ["infra · privileged", "prod · enforce=restricted", "stage · baseline"], admission: { status: "ok", badges: [badge("restricted ok", "ok")] }, pods: { seguro: { status: "new", badges: [badge("aceito", "ok")] }, comum: { status: "dead", badges: [badge("recusado", "bad")] }, priv: { status: "dead", badges: [badge("recusado", "bad")] } } },
        [link("dev", "adm", { tone: "ember" })],
        [flow("dev", "adm", 1), flow("adm", "seguro", 1)],
      ),
    },
    // 8
    {
      kind: "problema",
      nav: "Deployment 0/1",
      title: "O enforce barra pods, não Deployments",
      body: [
        "Um Deployment que viola o nível é **aceito** pela API (o `kubectl apply` só mostra um aviso, se o `warn` estiver ligado). O erro aparece depois: o ReplicaSet tenta criar o pod, e o admission o recusa.",
        "No laboratório, `kubectl get deploy web` mostrou `0/1`, e o `describe` do ReplicaSet listou `FailedCreate ... violates PodSecurity`. O primeiro lugar a olhar quando um Deployment não sobe é o ReplicaSet.",
      ],
      cmd: "kubectl -n psa describe rs -l app=web",
      changes: ["Deployment aceito, 0/1", "ReplicaSet: FailedCreate por PodSecurity"],
      metrics: m37(0, "em loop", "bad"),
      focus: ["deploy", "rs"],
      terminal: {
        suggest: ["kubectl -n psa get deploy web"],
        outputs: { "kubectl -n psa get deploy web": "NAME   READY   UP-TO-DATE   AVAILABLE   AGE\nweb    0/1     0            0           5s" },
      },
      stage: stage37({ labels: ["infra · privileged", "prod · restricted", "stage · enforce=restricted"], deploy: true }, [link("deploy", "rs", { style: "dashed", tone: "arcane" })], [flow("rs", "deploy", 1, { kind: "bad" })]),
    },
    // 9
    {
      kind: "solucao",
      nav: "Adoção gradual",
      title: "Adotar sem quebrar: warn, audit e dry-run",
      body: [
        "Ligar `enforce` em um namespace cheio não derruba os pods que já rodam, mas qualquer reinício falha. O caminho seguro: `warn` e `audit` no nível desejado, depois `kubectl label --dry-run=server` para **simular** o enforce, corrigir os manifestos e só então ligar.",
        "No laboratório, o dry-run avisou: `existing pods in namespace \"rbac\" violate the new PodSecurity enforce level \"restricted:latest\"`, listando o pod e o que faltava.",
      ],
      cmd: "kubectl label --dry-run=server --overwrite ns rbac pod-security.kubernetes.io/enforce=restricted",
      changes: ["warn e audit primeiro", "dry-run lista os pods que violariam", "enforce só depois de corrigir"],
      metrics: m37("existentes", "0", "ok"),
      focus: ["adm", "z-stage"],
      terminal: {
        suggest: ["kubectl label --dry-run=server --overwrite ns rbac pod-security.kubernetes.io/enforce=restricted"],
        outputs: { "kubectl label --dry-run=server --overwrite ns rbac pod-security.kubernetes.io/enforce=restricted": 'Warning: existing pods in namespace "rbac" violate the new PodSecurity enforce level "restricted:latest"\nWarning: cliente: allowPrivilegeEscalation != false, unrestricted capabilities, runAsNonRoot != true, seccompProfile\nnamespace/rbac labeled (server dry run)' },
      },
      stage: stage37({ labels: ["infra · privileged", "prod · restricted", "stage · warn+audit=restricted"], admission: { badges: [badge("dry-run", "info")] } }, [link("dev", "adm", { tone: "ember" })], [flow("dev", "adm", 1, { kind: "hc" })]),
    },
    // 10
    {
      kind: "resumo",
      nav: "Resumo",
      title: "Pedir pouco no pod, exigir pouco no namespace",
      body: [
        "O securityContext reduz o que o pod pede (sem root, sem escalada, sem capabilities, rootfs somente leitura, seccomp); o Pod Security Admission obriga isso por namespace, em privileged, baseline ou restricted, nos modos enforce, audit e warn.",
        "Adote com warn e dry-run, lembre que o enforce barra pods (olhe o ReplicaSet), e some as outras camadas: RBAC, NetworkPolicy e imagens assinadas.",
      ],
      metrics: m37("restricted", "recusa", "ok"),
      extra: [
        {
          kind: "grid",
          label: "Campo por campo",
          colHeaders: ["Campo", "Efeito", "Cuidado"],
          rows: [
            ["runAsNonRoot", "recusa UID 0", "USER numérico"],
            ["allowPrivilegeEscalation: false", "liga no_new_privs", "—"],
            ["capabilities.drop: [ALL]", "zera as 14 padrão", "NET_BIND_SERVICE se precisar"],
            ["readOnlyRootFilesystem", "rootfs somente leitura", "emptyDir em /tmp"],
            ["seccompProfile: RuntimeDefault", "filtra syscalls", "padrão é Unconfined"],
          ],
        },
      ],
      stage: stage37({ labels: ["infra · privileged", "prod · restricted", "stage · baseline"], admission: { status: "ok", badges: [badge("restricted", "info")] }, pods: { seguro: { badges: [badge("aceito", "ok")] }, comum: { status: "dead", badges: [badge("recusado", "bad")] } } }, [link("dev", "adm", { tone: "ember" })], [flow("dev", "adm", 1), flow("adm", "seguro", 1)]),
    },
  ],
};
