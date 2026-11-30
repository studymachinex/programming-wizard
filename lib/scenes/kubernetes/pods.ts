/**
 * Cenas do módulo "Pods" da trilha Kubernetes, aulas 9 a 12 (shell kubectl).
 * podPorDentro: isométrica, pod-por-dentro.
 * initContainersESidecars: sequência, init-containers-e-sidecars.
 * staticPodsEDebug: isométrica, static-pods-e-debug.
 * terminacaoDePods: sequência, terminacao-de-pods.
 * As saídas dos terminais vêm de um k3s 1.34 de teste (aulas 9 a 12) ou da documentação (marcadas na revisão).
 */
import type { Badge, IsoEntity, Metric, SceneDef, SceneStep, SeqBracket, SeqLane, SeqMessage, SeqNote, Status } from "../types";
import { box, flow, link, zone } from "../kit/common";
import { at, podRes } from "../kit/k8s";

type Tone4 = "ok" | "warn" | "bad" | "info";
const badge = (text: string, tone: Tone4): Badge => ({ text, tone });

// =====================================================================================
// Cena 9: pod por dentro (isométrica)
// =====================================================================================

type Q9 = {
  ip?: string;
  podLabel?: string;
  podStatus?: Status;
  pause?: boolean;
  pauseBadge?: Badge;
  app?: { status?: Status; badges?: Badge[]; restarts?: number; podStatus?: string };
  side?: { status?: Status; badges?: Badge[] };
  vol?: { status?: Status; badge?: Badge };
};

const PZ = 6.6;
const PSLOT = { A: [0.9, 0.9], B: [4.3, 0.9], C: [0.9, 4.3], D: [4.3, 4.3] } as const;

function entidades9(q: Q9): IsoEntity[] {
  const ip = q.ip ?? "10.42.0.4";
  const out: IsoEntity[] = [zone("pod", ...at(0, 0), PZ, PZ, { label: q.podLabel ?? "pod web", tone: "arcane", dashed: true, status: q.podStatus })];
  if (q.pause !== false) out.push(box("pause", ...PSLOT.A, "box", "pause", { parent: "pod", size: "sm", tone: "zinc", badges: q.pauseBadge ? [q.pauseBadge] : undefined }));
  if (q.app)
    out.push(
      box("app", ...PSLOT.B, "globe", "app", {
        parent: "pod",
        size: "sm",
        tone: "mana",
        status: q.app.status,
        badges: q.app.badges,
        res: { kind: "pod", ...podRes("web", ip, "node-1", { ready: "2/2", status: q.app.podStatus ?? "Running", restarts: q.app.restarts ?? 0 }) },
      }),
    );
  if (q.side) out.push(box("side", ...PSLOT.C, "cog", "sidecar", { parent: "pod", size: "sm", tone: "rune", status: q.side.status, badges: q.side.badges }));
  if (q.vol) out.push(box("vol", ...PSLOT.D, "folder", "emptyDir", { parent: "pod", size: "sm", tone: "ember", status: q.vol.status, badges: q.vol.badge ? [q.vol.badge] : undefined }));
  return out;
}

const m9 = (a: string, b: string, tone?: Metric["tone"]): Metric[] => [
  { id: "a", label: "Em foco", value: a },
  { id: "b", label: "IP do pod", value: b, tone },
];

const GET_WIDE9 = ["NAME   READY   STATUS    RESTARTS   AGE   IP          NODE", "web    2/2     Running   0          5s    10.42.0.4   node-1"].join("\n");
const CRICTL_PODS9 = ["POD ID         CREATED          STATE   NAME   NAMESPACE   ATTEMPT   RUNTIME", "a21cfff3b8664  15 seconds ago   Ready   web    default     0         (default)"].join("\n");
const CRICTL_PS9 = [
  "CONTAINER      IMAGE          STATE     NAME      POD ID         POD   NAMESPACE",
  "21dab02344bde  b116e15507444  Running   sidecar   a21cfff3b8664  web   default",
  "ba044b69300ff  b116e15507444  Running   app       a21cfff3b8664  web   default",
].join("\n");
const NS9 = [
  "app      net: net:[4026533378]     sidecar  net: net:[4026533378]",
  "app      ipc: ipc:[4026533441]     sidecar  ipc: ipc:[4026533441]",
  "app      uts: uts:[4026533440]     sidecar  uts: uts:[4026533440]",
  "app      pid: pid:[4026533444]     sidecar  pid: pid:[4026533447]",
  "app      mnt: mnt:[4026533443]     sidecar  mnt: mnt:[4026533446]",
].join("\n");
const PHASES9 = ["NAME     PHASE       RESTARTS   WAITING            TERMINATED", "ok0      Succeeded   0          <none>             Completed", "err1     Failed      0          <none>             Error", "onf      Running     2          <none>             Error", "crash2   Running     5          CrashLoopBackOff   <none>"].join("\n");

export const podPorDentro: SceneDef = {
  title: "Pod por dentro: dois containers falando por localhost",
  summary: "Um pod de dois containers: o pause que segura os namespaces, o IP e o localhost compartilhados, o sistema de arquivos que não é, o emptyDir que resolve, e a diferença entre a fase do pod e o estado do container.",
  shell: "kubectl",
  goals: [
    { text: "Entender o papel do container pause", step: 2 },
    { text: "Ver o que os containers do pod compartilham: IP e localhost", step: 4 },
    { text: "Compartilhar arquivos com um volume emptyDir", step: 6 },
    { text: "Distinguir a fase do pod do estado do container", step: 9 },
  ],
  steps: [
    // 1
    {
      kind: "contexto",
      nav: "Dois containers",
      title: "Um pod, dois containers: a aplicação e um sidecar",
      body: [
        "O **pod** é a menor unidade que o Kubernetes agenda, e pode ter mais de um container. Aqui a `app` serve HTTP na porta 8080 e o `sidecar` é um processo auxiliar que precisa falar com ela, sem passar pela rede do cluster.",
        "A pergunta da aula: o que exatamente eles dividem, e o que continua separado?",
      ],
      changes: ["Pod web com dois containers", "Os dois no mesmo node"],
      metrics: m9("2 containers", "10.42.0.4"),
      focus: ["pod", "app", "side"],
      terminal: { suggest: ["kubectl get pod web -o wide"], outputs: { "kubectl get pod web -o wide": GET_WIDE9 } },
      stage: { mode: "iso", entities: entidades9({ pause: false, app: { status: "new" }, side: { status: "new" } }) },
    },
    // 2
    {
      kind: "conceito",
      nav: "O pause",
      title: "O container pause segura os namespaces do pod",
      body: [
        "Antes dos seus containers, o runtime cria o **sandbox** do pod: um container `pause` que só dorme. Ele existe para **segurar os namespaces** de rede, IPC e hostname; os containers de verdade entram neles.",
        "O `crictl pods` lista o sandbox, e o `crictl ps` só os dois containers: o pause fica do lado do pod, não da aplicação.",
      ],
      callout: { kind: "chave", text: "Se o container da aplicação cai e volta, o namespace de rede continua vivo no pause: por isso o IP do pod não muda." },
      changes: ["+ container pause", "Pause segura rede, IPC e hostname"],
      metrics: m9("pause", "10.42.0.4", "ok"),
      focus: ["pause", "app", "side"],
      terminal: { suggest: ["crictl pods --name web", "crictl ps"], outputs: { "crictl pods --name web": CRICTL_PODS9, "crictl ps": CRICTL_PS9 } },
      stage: {
        mode: "iso",
        entities: entidades9({ app: {}, side: {}, pauseBadge: badge("rede, IPC, UTS", "info") }),
        links: [link("pause", "app", { style: "dashed" }), link("pause", "side", { style: "dashed" })],
      },
    },
    // 3
    {
      kind: "conceito",
      nav: "Um IP só",
      title: "Os dois containers têm o mesmo IP",
      body: [
        "Como entraram no mesmo namespace de rede, `app` e `sidecar` têm a **mesma interface** `eth0` e o mesmo IP, `10.42.0.4`. O IP é do **pod**, e as portas também: dois containers não podem escutar na mesma porta.",
        "Rodar o mesmo programa Java nos dois e comparar os links de `/proc/self/ns/` mostra isso em números: `net`, `ipc` e `uts` iguais; `pid` e `mnt` diferentes.",
      ],
      changes: ["IP único do pod", "net, ipc e uts compartilhados"],
      metrics: m9("rede, IPC, UTS", "10.42.0.4", "ok"),
      focus: ["app", "side", "pod"],
      terminal: {
        suggest: ["kubectl exec web -c app -- hostname -i", "kubectl exec web -c sidecar -- hostname -i", "java Namespaces.java"],
        outputs: { "kubectl exec web -c app -- hostname -i": "10.42.0.4", "kubectl exec web -c sidecar -- hostname -i": "10.42.0.4", "java Namespaces.java": NS9 },
      },
      stage: {
        mode: "iso",
        entities: entidades9({ app: { badges: [badge("10.42.0.4", "info")] }, side: { badges: [badge("10.42.0.4", "info")] }, pauseBadge: badge("net", "info") }),
        links: [link("pause", "app", { style: "dashed" }), link("pause", "side", { style: "dashed" })],
      },
    },
    // 4
    {
      kind: "solucao",
      nav: "Localhost",
      title: "O sidecar chama a aplicação em localhost",
      body: [
        "Com o IP compartilhado, o `localhost` do sidecar é o `localhost` da aplicação. Uma chamada a `http://localhost:8080` chega direto, sem Service, sem DNS e sem sair do pod.",
        "É por isso que proxies, agentes de logs e adaptadores moram em sidecars: ficam a um loopback da aplicação.",
      ],
      changes: ["+ chamada sidecar -> app por localhost"],
      metrics: m9("localhost", "10.42.0.4", "ok"),
      focus: ["side", "app"],
      terminal: { suggest: ["kubectl exec web -c sidecar -- wget -qO- http://localhost:8080"], outputs: { "kubectl exec web -c sidecar -- wget -qO- http://localhost:8080": "ola" } },
      stage: {
        mode: "iso",
        entities: entidades9({ app: {}, side: { status: "hi" } }),
        flows: [flow("side", "app", 2, { kind: "req" })],
      },
    },
    // 5
    {
      kind: "problema",
      nav: "Arquivos não",
      title: "Mas o sistema de arquivos não é compartilhado",
      body: [
        "Cada container tem a **sua** imagem e a sua camada gravável (namespace `mnt` próprio). A `app` grava `/dados/arquivo`, e o `ls /dados` no sidecar falha: o diretório nem existe lá.",
        "O mesmo vale para a árvore de processos: por padrão cada container só enxerga os próprios processos (`shareProcessNamespace: true` muda isso).",
      ],
      changes: ["ls /dados no sidecar falha", "mnt e pid são separados"],
      metrics: m9("mnt separado", "10.42.0.4", "warn"),
      focus: ["side", "app"],
      terminal: { suggest: ["kubectl exec web -c sidecar -- ls /dados"], outputs: { "kubectl exec web -c sidecar -- ls /dados": "ls: /dados: No such file or directory\ncommand terminated with exit code 1" } },
      stage: {
        mode: "iso",
        entities: entidades9({ app: { badges: [badge("/dados", "info")] }, side: { status: "bad", badges: [badge("sem /dados", "bad")] } }),
        flows: [flow("side", "app", 1, { kind: "bad" })],
      },
    },
    // 6
    {
      kind: "solucao",
      nav: "emptyDir",
      title: "Um volume emptyDir montado nos dois",
      body: [
        "Para trocar arquivos, declare um **volume** no pod e monte-o nos dois containers, cada um no caminho que preferir: a `app` em `/dados`, o sidecar em `/compartilhado`. Os dois enxergam o mesmo conteúdo.",
        "O `emptyDir` nasce vazio com o pod e vive no disco do node: sobrevive a restarts de container, mas **some quando o pod some**.",
      ],
      changes: ["+ volume emptyDir", "Montado em /dados e em /compartilhado"],
      metrics: m9("emptyDir", "10.42.0.4", "ok"),
      focus: ["vol", "app", "side"],
      terminal: { suggest: ["kubectl exec web -c sidecar -- cat /compartilhado/arquivo"], outputs: { "kubectl exec web -c sidecar -- cat /compartilhado/arquivo": "oi" } },
      stage: {
        mode: "iso",
        entities: entidades9({ app: {}, side: {}, vol: { status: "new", badge: badge("oi", "ok") } }),
        links: [link("app", "vol", { tone: "ember" }), link("side", "vol", { tone: "ember" })],
        flows: [flow("app", "vol", 1, { kind: "data" })],
      },
    },
    // 7
    {
      kind: "conceito",
      nav: "Container cai",
      title: "O container reinicia e o IP continua o mesmo",
      body: [
        "Se a `app` cai e o kubelet a recria, o namespace de rede continua no pause: o **IP e o volume permanecem**, e só o contador de restarts sobe. O que foi gravado na camada do container se perde; o que está no `emptyDir`, não.",
        "Essa é a resposta para \"por que o IP do pod é estável entre restarts, mas não entre recriações\".",
      ],
      changes: ["app reinicia (restarts 1)", "IP e emptyDir intactos"],
      metrics: m9("restart de container", "10.42.0.4", "ok"),
      focus: ["app", "pause", "vol"],
      terminal: {
        suggest: ["kubectl get pod web"],
        outputs: { "kubectl get pod web": "NAME   READY   STATUS    RESTARTS      AGE\nweb    2/2     Running   1 (4s ago)    3m" },
      },
      stage: {
        mode: "iso",
        entities: entidades9({ app: { status: "new", restarts: 1, badges: [badge("restarts 1", "warn")] }, side: {}, vol: { badge: badge("oi", "ok") } }),
        links: [link("pause", "app", { style: "dashed" }), link("app", "vol", { tone: "ember" })],
      },
    },
    // 8
    {
      kind: "problema",
      nav: "Pod recriado",
      title: "Se o pod é recriado, o IP e o emptyDir mudam",
      body: [
        "Uma troca de pod (rollout, despejo, nó drenado) cria um **pod novo**, com outro sandbox: outro IP, `10.42.0.9`, e um `emptyDir` vazio. O pod antigo e tudo o que era dele foram embora.",
        "Por isso ninguém usa o IP de um pod: o Service (aula 20) dá um endereço estável. E dado que precisa durar vai em um PersistentVolume (aula 28).",
      ],
      changes: ["Pod novo: IP 10.42.0.9", "emptyDir vazio"],
      metrics: m9("pod novo", "10.42.0.9", "warn"),
      focus: ["pod", "vol"],
      terminal: { suggest: ["kubectl get pod web -o wide"], outputs: { "kubectl get pod web -o wide": "NAME   READY   STATUS    RESTARTS   AGE   IP          NODE\nweb    2/2     Running   0          4s    10.42.0.9   node-1" } },
      stage: {
        mode: "iso",
        entities: entidades9({ ip: "10.42.0.9", podStatus: "new", pauseBadge: badge("novo", "info"), app: { status: "new" }, side: { status: "new" }, vol: { status: "new", badge: badge("vazio", "warn") } }),
      },
    },
    // 9
    {
      kind: "conceito",
      nav: "Fase e estado",
      title: "A fase do pod não é o estado do container",
      body: [
        "A **fase** do pod (`Pending`, `Running`, `Succeeded`, `Failed`, `Unknown`) é um resumo grosseiro. O **estado** de cada container é outro: `Waiting` (com um motivo), `Running` ou `Terminated` (com código de saída).",
        "`CrashLoopBackOff` é o **motivo** de um container em `Waiting`, durante o backoff entre restarts; a fase do pod continua `Running`.",
      ],
      callout: { kind: "atencao", text: "CrashLoopBackOff não é uma fase: o pod segue Running e o container espera o próximo restart." },
      changes: ["Pod: fase Running", "app: Waiting (CrashLoopBackOff)"],
      metrics: m9("fase x estado", "10.42.0.9", "bad"),
      focus: ["app", "pod"],
      terminal: {
        suggest: ["kubectl get pods -o custom-columns=NAME:.metadata.name,PHASE:.status.phase"],
        outputs: { "kubectl get pods -o custom-columns=NAME:.metadata.name,PHASE:.status.phase": PHASES9 },
      },
      stage: {
        mode: "iso",
        entities: entidades9({ ip: "10.42.0.9", app: { status: "bad", restarts: 5, podStatus: "CrashLoopBackOff", badges: [badge("CrashLoopBackOff", "bad")] }, side: {}, vol: {}, podLabel: "pod web: Running" }),
      },
    },
    // 10
    {
      kind: "resumo",
      nav: "Resumo",
      title: "O que você viu",
      body: [
        "O **pause** segura os namespaces de rede, IPC e hostname: os containers do pod dividem **IP e localhost**, não o sistema de arquivos nem os processos. Para arquivos, um **volume** montado nos dois.",
        "O IP sobrevive ao restart de um container, não à recriação do pod. E a **fase** do pod é separada do **estado** do container: `CrashLoopBackOff` é um motivo de espera, com o backoff de 10 s dobrando até 5 min.",
      ],
      metrics: m9("pod", "10.42.0.9", "ok"),
      focus: ["pod", "pause", "vol"],
      terminal: { suggest: ["kubectl get pod web -o wide"], outputs: { "kubectl get pod web -o wide": GET_WIDE9 } },
      stage: { mode: "iso", entities: entidades9({ ip: "10.42.0.9", pauseBadge: badge("net", "info"), app: {}, side: {}, vol: { badge: badge("oi", "ok") } }) },
    },
  ],
};

// =====================================================================================
// Cena 10: init containers e sidecars (sequência)
// =====================================================================================

const msg = (id: string, from: string, to: string, at: number, label: string, o: Partial<SeqMessage> = {}): SeqMessage => ({ id, from, to, at, label, ...o });
const nota = (lane: string, at: number, text: string, tone: Tone4 = "info"): SeqNote => ({ lane, at, text, tone });
const st = (text: string, tone?: Tone4) => ({ text, tone });
type SeqStage = Extract<SceneStep["stage"], { mode: "sequence" }>;

const LANES10: SeqLane[] = [
  { id: "kub", label: "kubelet", icon: "cog", tone: "rune" },
  { id: "esp", label: "espera-banco", icon: "clock", tone: "ember" },
  { id: "mig", label: "migra", icon: "database", tone: "violet" },
  { id: "prx", label: "proxy (sidecar)", icon: "shield", tone: "sky" },
  { id: "app", label: "app", icon: "globe", tone: "mana" },
];
const s10 = (messages: SeqMessage[], o: Partial<SeqStage> = {}): SceneStep["stage"] => ({ mode: "sequence", lanes: LANES10, messages, ...o });
const m10 = (a: string, b: string, tone?: Metric["tone"]): Metric[] => [
  { id: "a", label: "STATUS do pod", value: a },
  { id: "b", label: "READY", value: b, tone },
];
const GET10 = (status: string, ready: string, age: string, restarts = "0") => `NAME   READY   STATUS    RESTARTS   AGE\napi    ${ready}   ${status.padEnd(8)}  ${restarts}          ${age}`;

export const initContainersESidecars: SceneDef = {
  title: "Init containers e sidecars: a ordem de um pod",
  summary: "Um pod com um init que espera o banco, um init de migração, um sidecar nativo e a aplicação: a ordem de início de cada um, o Init:N/M, o sidecar que fica rodando e a ordem inversa no encerramento.",
  shell: "kubectl",
  goals: [
    { text: "Ver os init containers rodando em sequência, cada um até terminar", step: 3 },
    { text: "Entender o sidecar nativo (init com restartPolicy Always)", step: 5 },
    { text: "Saber que o sidecar reinicia sozinho, sem reiniciar a aplicação", step: 7 },
    { text: "Ver a ordem de encerramento: app primeiro, sidecar depois", step: 8 },
  ],
  steps: [
    // 1
    {
      kind: "contexto",
      nav: "O pod api",
      title: "Um pod com três init containers e uma aplicação",
      body: [
        "O pod `api` declara, em `initContainers`, o `espera-banco`, o `migra` e o `proxy` (este com `restartPolicy: Always`, ou seja, um **sidecar nativo**). Em `containers`, só a `app`.",
        "O kubelet começa pelo primeiro init. Enquanto algum init não terminou, a aplicação **nem existe**, e o pod fica em `Init:N/3`.",
      ],
      cmd: "kubectl apply -f api.yaml",
      changes: ["Pod api criado", "Init:0/3"],
      metrics: m10("Init:0/3", "0/2", "warn"),
      terminal: { suggest: ["kubectl apply -f api.yaml", "kubectl get pod api"], outputs: { "kubectl apply -f api.yaml": "pod/api created", "kubectl get pod api": GET10("Init:0/3", "0/2", "1s") } },
      stage: s10([msg("a1", "kub", "esp", 0, "inicia o init 1")], { laneState: { kub: st("Init:0/3", "warn"), esp: st("Running", "info") } }),
    },
    // 2
    {
      kind: "problema",
      nav: "Banco ausente",
      title: "O init espera o banco, e nada mais começa",
      body: [
        "O `espera-banco` consulta o DNS do Service `banco` em laço. Enquanto o nome não resolve, ele **não termina**, e por isso o `migra`, o `proxy` e a `app` ficam parados, como `Waiting: PodInitializing`.",
        "Isso é intencional: a aplicação não sobe antes da dependência. O custo é que um init que nunca termina trava o pod em `Init` para sempre.",
      ],
      changes: ["espera-banco: aguardando banco", "Os demais ainda não começaram"],
      metrics: m10("Init:0/3", "0/2", "warn"),
      terminal: { suggest: ["kubectl logs api -c espera-banco", "kubectl get pod api"], outputs: { "kubectl logs api -c espera-banco": "aguardando banco\naguardando banco\naguardando banco", "kubectl get pod api": GET10("Init:0/3", "0/2", "18s") } },
      stage: s10(
        [msg("b1", "kub", "esp", 0, "inicia o init 1"), msg("b2", "esp", "esp", 2, "nslookup banco: NXDOMAIN", { tone: "bad" }), msg("b3", "esp", "esp", 4, "nslookup banco: NXDOMAIN", { tone: "bad" })],
        { notes: [nota("mig", 1, "Waiting", "warn"), nota("prx", 1, "Waiting", "warn"), nota("app", 3, "não existe", "warn")], laneState: { kub: st("Init:0/3", "warn"), esp: st("em laço", "warn") } },
      ),
    },
    // 3
    {
      kind: "solucao",
      nav: "Init 1 termina",
      title: "O banco aparece, o init sai com 0 e o próximo começa",
      body: [
        "Quando o Service `banco` passa a existir, o DNS resolve e o laço termina. O `espera-banco` sai com **código 0** (`Completed`), e só então o kubelet inicia o `migra`: um init por vez, na ordem da lista.",
        "O `STATUS` passa para `Init:1/3`: um init concluído de três.",
      ],
      changes: ["espera-banco: Completed (exit 0)", "migra inicia", "Init:1/3"],
      metrics: m10("Init:1/3", "0/2"),
      terminal: { suggest: ["kubectl get pod api"], outputs: { "kubectl get pod api": GET10("Init:1/3", "0/2", "22s") } },
      stage: s10(
        [
          msg("c1", "kub", "esp", 0, "inicia o init 1"),
          msg("c2", "esp", "esp", 2, "banco resolve: ok", { tone: "ok" }),
          msg("c3", "esp", "kub", 4, "exit 0 (Completed)", { tone: "ok" }),
          msg("c4", "kub", "mig", 6, "inicia o init 2"),
        ],
        { notes: [nota("esp", 7, "terminou", "ok")], laneState: { kub: st("Init:1/3", "info"), esp: st("Completed", "ok"), mig: st("Running", "info") } },
      ),
    },
    // 4
    {
      kind: "conceito",
      nav: "Init 2 termina",
      title: "O migra roda, termina, e passa a vez",
      body: [
        "O `migra` aplica a migração do schema e sai com 0. Um init container tem **imagem e permissões próprias** (ele pode ter `psql`, que a aplicação não carrega) e precisa ser **idempotente**: ele roda de novo a cada recriação do pod.",
        "Falhou? O kubelet o reinicia segundo a `restartPolicy` do pod, e nada depois dele começa.",
      ],
      changes: ["migra: Completed (exit 0)", "Init:2/3"],
      metrics: m10("Init:2/3", "0/2"),
      terminal: { suggest: ["kubectl logs api -c migra"], outputs: { "kubectl logs api -c migra": "migrando\nmigrado" } },
      stage: s10(
        [
          msg("d1", "kub", "mig", 0, "inicia o init 2"),
          msg("d2", "mig", "mig", 2, "aplica a migração"),
          msg("d3", "mig", "kub", 4, "exit 0 (Completed)", { tone: "ok" }),
        ],
        { notes: [nota("mig", 5, "idempotente", "info")], laneState: { kub: st("Init:2/3", "info"), esp: st("Completed", "ok"), mig: st("Completed", "ok") } },
      ),
    },
    // 5
    {
      kind: "solucao",
      nav: "Sidecar nativo",
      title: "O sidecar sobe e fica: o kubelet segue sem esperar o fim",
      body: [
        "O terceiro item tem `restartPolicy: Always`: é um **sidecar nativo**. O kubelet o inicia e, quando ele está *started* (processo rodando e, se houver, a `startupProbe` passou), segue para o próximo item **sem esperar que termine**.",
        "A aplicação só inicia depois disso: o proxy já está de pé quando as primeiras requisições chegam.",
      ],
      callout: { kind: "bom-saber", text: "Sidecar nativo: alfa na 1.28, beta (ligado por padrão) na 1.29 e estável na 1.33." },
      changes: ["proxy: Running (não termina)", "app inicia depois do proxy"],
      metrics: m10("Running", "2/2", "ok"),
      terminal: { suggest: ["kubectl get pod api", "kubectl logs api -c proxy"], outputs: { "kubectl get pod api": GET10("Running", "2/2", "26s"), "kubectl logs api -c proxy": "proxy iniciado" } },
      stage: s10(
        [
          msg("e1", "kub", "prx", 0, "inicia o proxy (Always)"),
          msg("e2", "prx", "kub", 2, "started: segue", { tone: "ok" }),
          msg("e3", "kub", "app", 4, "inicia a app"),
        ],
        { notes: [nota("prx", 5, "fica rodando", "ok"), nota("app", 6, "só agora", "ok")], laneState: { kub: st("Running", "ok"), prx: st("Running", "ok"), app: st("Running", "ok") } },
      ),
    },
    // 6
    {
      kind: "conceito",
      nav: "Pod no ar",
      title: "Agora o pod está pronto, com 2 containers em execução",
      body: [
        "O `READY` mostra `2/2`: a `app` e o sidecar `proxy`. Os dois init containers comuns ficaram `Completed` e não contam. O `Initialized` do pod virou `True`; `Ready` depende das probes dos containers (e da readiness do sidecar, se tiver).",
        "O `kubectl logs -c <init>` continua funcionando para os init que já terminaram.",
      ],
      changes: ["Initialized = True", "READY 2/2"],
      metrics: m10("Running", "2/2", "ok"),
      terminal: { suggest: ["kubectl logs api -c app", "kubectl get pod api -o jsonpath='{range .status.conditions[*]}{.type}={.status} {end}'"], outputs: { "kubectl logs api -c app": "app iniciado", "kubectl get pod api -o jsonpath='{range .status.conditions[*]}{.type}={.status} {end}'": "PodReadyToStartContainers=True Initialized=True Ready=True ContainersReady=True PodScheduled=True" } },
      stage: s10(
        [msg("f1", "kub", "app", 0, "containers principais criados"), msg("f2", "app", "prx", 2, "chamadas pelo proxy", { tone: "data" })],
        { laneState: { kub: st("Running", "ok"), esp: st("Completed", "ok"), mig: st("Completed", "ok"), prx: st("Running", "ok"), app: st("Running", "ok") } },
      ),
    },
    // 7
    {
      kind: "problema",
      nav: "Sidecar cai",
      title: "Se o sidecar cai, só ele reinicia",
      body: [
        "Um sidecar nativo tem o **próprio ciclo de restart**: se o `proxy` cai, o kubelet o recria sem tocar na `app`. Isso vale mesmo quando a `restartPolicy` do pod é `Never`, algo impossível com um container comum.",
        "O contador `RESTARTS` do pod sobe, e o backoff é o mesmo de qualquer container: 10 s dobrando até 5 min.",
      ],
      changes: ["proxy cai e reinicia", "app segue sem restart"],
      metrics: m10("Running", "2/2", "warn"),
      terminal: { suggest: ["kubectl get pod api"], outputs: { "kubectl get pod api": GET10("Running", "2/2", "9m", "1 (14s ago)") } },
      stage: s10(
        [msg("g1", "prx", "kub", 0, "container saiu (exit 1)", { tone: "bad" }), msg("g2", "kub", "prx", 2, "recria só o proxy", { tone: "ctrl" })],
        { notes: [nota("app", 5, "sem restart", "ok"), nota("prx", 3, "restarts 1", "warn")], laneState: { prx: st("reiniciando", "warn"), app: st("Running", "ok") } },
      ),
    },
    // 8
    {
      kind: "conceito",
      nav: "Encerramento",
      title: "No encerramento, a app sai primeiro e o sidecar depois",
      body: [
        "Ao apagar o pod, o kubelet manda o SIGTERM à `app` e **adia** o do sidecar até a aplicação sair; os sidecars desligam na **ordem inversa** da declaração. Em um teste com timestamps, a `app` recebeu o SIGTERM, saiu 3 s depois, e só então o `proxy` foi avisado.",
        "O proxy continua entregando respostas enquanto a aplicação drena, e o agente de logs ainda coleta o shutdown.",
      ],
      changes: ["SIGTERM só na app", "proxy espera a app sair"],
      metrics: m10("Terminating", "2/2", "warn"),
      terminal: { suggest: ["cat /tmp/ordem"], outputs: { "cat /tmp/ordem": "1796065666 proxy iniciou\n1796065666 app iniciou\n1796065668 app recebeu SIGTERM\n1796065671 app saiu\n1796065671 proxy recebeu SIGTERM" } },
      stage: s10(
        [
          msg("h1", "kub", "app", 0, "SIGTERM", { tone: "bad" }),
          msg("h2", "app", "kub", 2, "drena e sai (3 s)", { tone: "ok" }),
          msg("h3", "kub", "prx", 4, "SIGTERM (só agora)", { tone: "bad" }),
          msg("h4", "prx", "kub", 6, "sai", { tone: "ok" }),
        ],
        { notes: [nota("prx", 1, "espera", "info")], laneState: { kub: st("Terminating", "warn"), app: st("encerrando", "warn"), prx: st("aguardando", "info") } },
      ),
    },
    // 9
    {
      kind: "resumo",
      nav: "Resumo",
      title: "O que você viu",
      body: [
        "**Init containers** rodam em sequência, cada um até terminar com 0, antes de a aplicação existir: bons para esperar dependências, migrar e preparar volumes, desde que idempotentes.",
        "O **sidecar nativo** (init com `restartPolicy: Always`) sobe antes da aplicação, fica rodando, reinicia sozinho e só recebe o SIGTERM depois que a app sai.",
      ],
      metrics: m10("Running", "2/2", "ok"),
      terminal: { suggest: ["kubectl get pod api"], outputs: { "kubectl get pod api": GET10("Running", "2/2", "26s") } },
      stage: s10(
        [msg("i1", "kub", "prx", 0, "sidecar antes da app"), msg("i2", "kub", "app", 2, "app depois"), msg("i3", "kub", "prx", 4, "SIGTERM do sidecar por último")],
        { laneState: { kub: st("Running", "ok"), esp: st("Completed", "ok"), mig: st("Completed", "ok"), prx: st("Running", "ok"), app: st("Running", "ok") } },
      ),
    },
  ],
};

// =====================================================================================
// Cena 11: static pods e kubectl debug (isométrica)
// =====================================================================================

type Q11 = {
  /** Mostra o node com o diretório de manifestos e o static pod. */
  statics?: boolean;
  staticStatus?: Status;
  mirror?: boolean;
  mirrorStatus?: Status;
  mirrorBadge?: Badge;
  debug?: { target?: boolean; status?: Status; badge?: Badge; label?: string };
  nodeDebug?: boolean;
  copy?: boolean;
  appBadge?: Badge;
  appStatus?: Status;
};

function entidades11(q: Q11): IsoEntity[] {
  const out: IsoEntity[] = [zone("pod", ...at(-7.5, 0), 4.4, 4.4, { label: "pod app", tone: "arcane", dashed: true })];
  out.push(box("app", 0.9, 0.9, "globe", "app", { parent: "pod", size: "sm", tone: "mana", status: q.appStatus, badges: q.appBadge ? [q.appBadge] : undefined, res: { kind: "pod", ...podRes("app", "10.42.0.7", "node-1", {}) } }));
  if (q.debug) out.push(box("dbg", 3.5, 3.5, "terminal", q.debug.label ?? "debugger", { parent: "pod", size: "sm", tone: "ember", status: q.debug.status ?? "new", badges: q.debug.badge ? [q.debug.badge] : undefined }));
  if (q.copy) {
    out.push(zone("pod2", ...at(-7.5, 12), 4.4, 4.4, { label: "app-debug", tone: "ember", dashed: true }));
    out.push(box("app2", 0.9, 0.9, "globe", "app", { parent: "pod2", size: "sm", tone: "mana", status: "new" }));
    out.push(box("dbg2", 3.5, 3.5, "terminal", "debugger", { parent: "pod2", size: "sm", tone: "ember", status: "new" }));
  }
  if (q.statics) {
    out.push(zone("cp", ...at(8, 0), 6.6, 6.6, { label: "node cp-1", tone: "sky" }));
    out.push(box("kubelet", 0.9, 0.9, "cog", "kubelet", { parent: "cp", size: "sm", tone: "rune" }));
    out.push(box("manif", 0.9, 4.3, "folder", "manifests", { parent: "cp", size: "sm", tone: "ember" }));
    out.push(box("static", 4.3, 0.9, "server", "apiserver", { parent: "cp", size: "sm", tone: "sky", status: q.staticStatus }));
    if (q.mirror) out.push(box("mirror", ...at(8, 17.5), "eye", "mirror pod", { size: "sm", tone: "violet", status: q.mirrorStatus, badges: q.mirrorBadge ? [q.mirrorBadge] : undefined }));
  }
  if (q.nodeDebug) {
    out.push(zone("n1", ...at(8, 0), 6.6, 6.6, { label: "node node-1", tone: "zinc" }));
    out.push(box("host", 0.9, 0.9, "hard-drive", "/host", { parent: "n1", size: "sm", tone: "zinc" }));
    out.push(box("ndbg", 4.3, 4.3, "terminal", "node-debugger", { parent: "n1", size: "sm", tone: "ember", status: "new" }));
  }
  return out;
}

const m11 = (a: string, b: string, tone?: Metric["tone"]): Metric[] => [
  { id: "a", label: "Em foco", value: a },
  { id: "b", label: "Acesso", value: b, tone },
];
const EXEC_FAIL = 'error: Internal error occurred: error executing command in container: failed to exec in container: OCI runtime exec failed: exec: "sh": executable file not found in $PATH';
const DEBUG_PS = [
  "Targeting container \"app\". If you don't see processes from this container it may be because the container runtime doesn't support this feature.",
  "Defaulting debug container name to debugger-dfd8s.",
  "PID   USER     TIME  COMMAND",
  "    1 65535     0:00 /pause",
  "   13 root      0:00 sh -c ps",
  "   19 root      0:00 ps",
].join("\n");
const DEBUG_NOTARGET = ["Defaulting debug container name to debugger-3kq9x.", "PID   USER     TIME  COMMAND", "    1 root      0:00 sh -c ps", "    8 root      0:00 ps"].join("\n");

export const staticPodsEDebug: SceneDef = {
  title: "Static pods e debug com containers efêmeros",
  summary: "O kubelet lendo manifestos de um diretório e o mirror pod na API, e o kubectl debug anexando um container de ferramentas a um pod sem shell: --target, perfis, cópia do pod e debug no node.",
  shell: "kubectl",
  goals: [
    { text: "Entender os static pods e o mirror pod", step: 3 },
    { text: "Anexar um container efêmero com kubectl debug", step: 5 },
    { text: "Saber o que o --target muda", step: 6 },
    { text: "Escolher entre container efêmero, cópia do pod e debug no node", step: 8 },
  ],
  steps: [
    // 1
    {
      kind: "problema",
      nav: "Pod sem shell",
      title: "A imagem é distroless e o exec não funciona",
      body: [
        "O pod `app` roda só a JVM e o jar: não há `sh`, `ps`, `curl` nem `jcmd` na imagem, e é assim que deve ser em produção. `kubectl exec -it app -- sh` responde que o executável não existe.",
        "Reconstruir a imagem com ferramentas, ou recriar o pod, faria o problema sumir antes de ser visto.",
      ],
      changes: ["Pod app sem shell", "exec falha"],
      metrics: m11("exec", "sem shell", "bad"),
      focus: ["pod", "app"],
      terminal: { suggest: ["kubectl exec -it app -- sh"], outputs: { "kubectl exec -it app -- sh": EXEC_FAIL } },
      stage: { mode: "iso", entities: entidades11({ appBadge: badge("sem sh", "bad"), appStatus: "warn" }) },
    },
    // 2
    {
      kind: "contexto",
      nav: "Quem sobe o API?",
      title: "Antes, uma pergunta: quem cria os pods do control plane?",
      body: [
        "O `kube-apiserver` roda como pod, mas ninguém pode criá-lo pela API, que ainda nem existe. A saída é o **kubelet**: ele observa um diretório do próprio node (`staticPodPath`, `/etc/kubernetes/manifests` no kubeadm) e executa os YAMLs que encontra ali.",
        "São os **static pods**: sem scheduler, sem controller, presos ao node do arquivo.",
      ],
      changes: ["+ node cp-1", "+ diretório de manifestos", "+ static pod apiserver"],
      metrics: m11("static pod", "arquivo no node", "ok"),
      focus: ["cp", "manif", "static"],
      terminal: { suggest: ["kubectl -n kube-system get pods -o wide"], outputs: { "kubectl -n kube-system get pods -o wide": ["NAME                 READY   STATUS    RESTARTS   AGE   IP             NODE", "etcd-cp-1            1/1     Running   0          12d   192.168.1.11   cp-1", "kube-apiserver-cp-1  1/1     Running   0          12d   192.168.1.11   cp-1"].join("\n") } },
      stage: { mode: "iso", entities: entidades11({ statics: true, staticStatus: "new" }), links: [link("kubelet", "manif", { style: "dashed" }), link("kubelet", "static", { tone: "rune" })] },
    },
    // 3
    {
      kind: "conceito",
      nav: "Mirror pod",
      title: "A API enxerga um espelho, só de leitura",
      body: [
        "Para o cluster poder ver o pod, o kubelet cria na API um **mirror pod**: o nome do pod com o do node (`kube-apiserver-cp-1`), a anotação `config.source: file` e o dono apontando para o **Node**. O espelho é só leitura; o dono real é o kubelet.",
        "Static pods não podem referenciar ConfigMaps, Secrets nem ServiceAccounts: quando sobem, a API pode nem existir.",
      ],
      changes: ["+ mirror pod na API", "Dono: o Node"],
      metrics: m11("mirror pod", "só leitura"),
      focus: ["mirror", "static", "kubelet"],
      terminal: {
        suggest: ["kubectl -n kube-system get pod kube-apiserver-cp-1 -o jsonpath='{.metadata.annotations.kubernetes\\.io/config\\.source}'"],
        outputs: { "kubectl -n kube-system get pod kube-apiserver-cp-1 -o jsonpath='{.metadata.annotations.kubernetes\\.io/config\\.source}'": "file" },
      },
      stage: { mode: "iso", entities: entidades11({ statics: true, mirror: true, mirrorStatus: "new", mirrorBadge: badge("somente leitura", "info") }), links: [link("kubelet", "manif", { style: "dashed" }), link("static", "mirror", { tone: "violet", style: "dashed" })], flows: [flow("static", "mirror", 1, { kind: "data" })] },
    },
    // 4
    {
      kind: "problema",
      nav: "Delete volta",
      title: "Apagar o espelho não apaga o pod",
      body: [
        "`kubectl delete pod` no mirror remove o objeto da API, e o kubelet o **recria** em seguida: o pod de verdade continua rodando, porque o arquivo continua no disco. Em um k3s de teste, o pod voltou a `Pending` e depois `Running`.",
        "A única forma de parar um static pod é **remover o arquivo** do node. Editar o arquivo recria o pod; um YAML inválido no control plane derruba o componente.",
      ],
      callout: { kind: "atencao", text: "Editar manifests do control plane é aplicar em produção, sem rollback: guarde uma cópia fora do diretório." },
      changes: ["delete no espelho", "kubelet recria o espelho"],
      metrics: m11("delete", "não resolve", "warn"),
      focus: ["mirror", "manif"],
      terminal: { suggest: ["kubectl delete pod estatico-cp-1"], outputs: { "kubectl delete pod estatico-cp-1": 'pod "estatico-cp-1" deleted from default namespace' } },
      stage: { mode: "iso", entities: entidades11({ statics: true, mirror: true, mirrorStatus: "warn", mirrorBadge: badge("recriado", "warn") }), links: [link("kubelet", "manif", { style: "dashed" })], flows: [flow("static", "mirror", 2, { kind: "data" })] },
    },
    // 5
    {
      kind: "solucao",
      nav: "kubectl debug",
      title: "Um container efêmero entra no pod em execução",
      body: [
        "`kubectl debug -it app --image=busybox:1.36 --target=app` adiciona ao pod, **sem recriá-lo**, um **container efêmero** com as ferramentas que você escolher. É estável desde a 1.25.",
        "Ele só serve para depurar: não aceita portas, probes nem resources, e **não pode ser removido nem reiniciado**; fica registrado em `spec.ephemeralContainers`.",
      ],
      changes: ["+ container efêmero no pod app", "O pod não foi recriado"],
      metrics: m11("efêmero", "dentro do pod", "ok"),
      focus: ["pod", "dbg", "app"],
      cmd: "kubectl debug -it app --image=busybox:1.36 --target=app",
      terminal: { suggest: ["kubectl debug app --image=busybox:1.36 --target=app -- ps"], outputs: { "kubectl debug app --image=busybox:1.36 --target=app -- ps": DEBUG_PS } },
      stage: { mode: "iso", entities: entidades11({ debug: {} }), flows: [flow("dbg", "app", 2, { kind: "hc" })] },
    },
    // 6
    {
      kind: "conceito",
      nav: "O --target",
      title: "O --target põe o debugger no namespace de processos do alvo",
      body: [
        "Com `--target=app`, o `ps` do debugger lista os processos do container **alvo**: no teste, o PID 1 era o `/pause` do pod de exemplo, e em uma JVM seria a própria aplicação. Dá para rodar `jcmd` e `jstack` contra ela com um container de JDK.",
        "Sem o `--target`, o debugger tem o próprio namespace de PID e só enxerga a si mesmo.",
      ],
      changes: ["Com --target: vê os processos do alvo", "Sem --target: só os próprios"],
      metrics: m11("--target", "PID do alvo", "ok"),
      focus: ["dbg", "app"],
      terminal: { suggest: ["kubectl debug app --image=busybox:1.36 -- ps", "kubectl debug app --image=busybox:1.36 --target=app -- ps"], outputs: { "kubectl debug app --image=busybox:1.36 -- ps": DEBUG_NOTARGET, "kubectl debug app --image=busybox:1.36 --target=app -- ps": DEBUG_PS } },
      stage: { mode: "iso", entities: entidades11({ debug: { status: "hi" }, appBadge: badge("PID 1 = app", "ok") }), links: [link("dbg", "app", { tone: "ember" })] },
    },
    // 7
    {
      kind: "tradeoff",
      nav: "Perfis",
      title: "Perfis: o mínimo de privilégio que resolve",
      body: [
        "O `--profile` define o que o debugger pode: `general`, `baseline`, `restricted`, `netadmin`, `sysadmin` e o `legacy`. No teste, o `legacy` não conseguiu listar `/proc/1/root/` (`Permission denied`), e o `sysadmin` conseguiu: é assim que o `jcmd` alcança a JVM alvo.",
        "O `sysadmin` é **privilegiado**, dentro de um pod que pode ser de produção. Prefira o perfil mínimo e restrinja `pods/ephemeralcontainers` por RBAC.",
      ],
      callout: { kind: "atencao", text: "Quem cria containers efêmeros enxerga o filesystem do alvo, inclusive Secrets montados." },
      changes: ["legacy: permissão negada", "sysadmin: lê /proc/1/root"],
      metrics: m11("perfil", "sysadmin", "warn"),
      focus: ["dbg", "app"],
      terminal: {
        suggest: ["kubectl debug app --image=busybox:1.36 --target=app --profile=sysadmin -- ls /proc/1/root"],
        outputs: { "kubectl debug app --image=busybox:1.36 --target=app --profile=sysadmin -- ls /proc/1/root": "dev\netc\npause\nproc" },
      },
      stage: { mode: "iso", entities: entidades11({ debug: { status: "warn", label: "sysadmin" }, appBadge: badge("/proc/1/root", "warn") }), flows: [flow("dbg", "app", 1, { kind: "heavy" })] },
    },
    // 8
    {
      kind: "conceito",
      nav: "Cópia e node",
      title: "Outras duas portas: copiar o pod e depurar o node",
      body: [
        "`--copy-to=app-debug` cria um **pod novo**, cópia do original, onde dá para trocar a imagem ou o comando sem tocar no que está em produção: útil quando o container nem sobe.",
        "`kubectl debug node/node-1` cria um pod no node com o disco montado em `/host`, para ler logs do kubelet e ver regras de rede. Esse pod **fica** depois do comando e deve ser apagado à mão.",
      ],
      changes: ["+ pod app-debug (cópia)", "+ node-debugger no node"],
      metrics: m11("cópia e node", "/host"),
      focus: ["pod2", "dbg2", "ndbg"],
      terminal: {
        suggest: ["kubectl debug app --copy-to=app-debug --image=busybox:1.36 --share-processes", "kubectl debug node/node-1 --image=busybox:1.36 -- ls /host"],
        outputs: {
          "kubectl debug app --copy-to=app-debug --image=busybox:1.36 --share-processes": "pod/app-debug created",
          "kubectl debug node/node-1 --image=busybox:1.36 -- ls /host": "Creating debugging pod node-debugger-node-1-7fc98 with container debugger on node node-1.\nbin\ndev\netc\nlib\nvar",
        },
      },
      stage: { mode: "iso", entities: entidades11({ copy: true, nodeDebug: true }) },
    },
    // 9
    {
      kind: "resumo",
      nav: "Resumo",
      title: "O que você viu",
      body: [
        "Os **static pods** são YAMLs lidos pelo kubelet de `staticPodPath`, sem scheduler nem controller; a API só mostra um **mirror pod** somente leitura, e apagar o espelho não adianta: remova o arquivo.",
        "O **container efêmero** (GA na 1.25) entra em um pod em execução: `--target` para ver os processos do alvo, o perfil mínimo que resolve, `--copy-to` para mexer em uma cópia e `debug node/...` para o próprio node.",
      ],
      metrics: m11("debug", "mínimo privilégio", "ok"),
      focus: ["pod", "dbg", "app"],
      terminal: { suggest: ["kubectl debug app --image=busybox:1.36 --target=app -- ps"], outputs: { "kubectl debug app --image=busybox:1.36 --target=app -- ps": DEBUG_PS } },
      stage: { mode: "iso", entities: entidades11({ debug: { status: "ok" } }) },
    },
  ],
};

// =====================================================================================
// Cena 12: como um pod termina (sequência)
// =====================================================================================

const LANES12: SeqLane[] = [
  { id: "cli", label: "cliente", icon: "users", tone: "mana" },
  { id: "prx", label: "kube-proxy", icon: "router", tone: "violet" },
  { id: "api", label: "API server", icon: "cpu", tone: "sky" },
  { id: "ctl", label: "controllers", icon: "refresh", tone: "arcane" },
  { id: "kub", label: "kubelet", icon: "cog", tone: "rune" },
  { id: "jvm", label: "JVM (app)", icon: "globe", tone: "ember" },
];
const s12 = (messages: SeqMessage[], o: Partial<SeqStage> = {}): SceneStep["stage"] => ({ mode: "sequence", lanes: LANES12, messages, ...o });
const m12 = (a: string, b: string, tone?: Metric["tone"]): Metric[] => [
  { id: "a", label: "Pod", value: a },
  { id: "b", label: "Erros para o cliente", value: b, tone },
];
const DELETE12 = "kubectl delete pod graceful";

export const terminacaoDePods: SceneDef = {
  title: "Como um pod termina: SIGTERM, preStop e grace period",
  summary: "A corrida entre a remoção do endpoint e o SIGTERM, o preStop com sleep que a resolve, o shutdown gracioso da JVM, o SIGTERM que não chega por causa do shell no PID 1 e a conta do terminationGracePeriodSeconds.",
  shell: "kubectl",
  goals: [
    { text: "Ver que o endpoint sai da lista em paralelo ao SIGTERM", step: 3 },
    { text: "Resolver a corrida com preStop e sleep", step: 4 },
    { text: "Acompanhar o shutdown gracioso da JVM", step: 6 },
    { text: "Dimensionar o terminationGracePeriodSeconds", step: 8 },
  ],
  steps: [
    // 1
    {
      kind: "contexto",
      nav: "O delete",
      title: "kubectl delete: o pod vira Terminating, não some",
      body: [
        "O API server não apaga o objeto: grava um `deletionTimestamp` e o prazo (`terminationGracePeriodSeconds`, **30 s** por padrão). O pod passa a `Terminating` e continua listado.",
        "A partir daqui, dois componentes agem **ao mesmo tempo e sem se coordenar**: o kubelet e o controller que mantém os endpoints.",
      ],
      cmd: DELETE12,
      changes: ["deletionTimestamp gravado", "Pod em Terminating"],
      metrics: m12("Terminating", "0", "ok"),
      terminal: { suggest: [DELETE12, "kubectl get pod graceful"], outputs: { [DELETE12]: 'pod "graceful" deleted from default namespace', "kubectl get pod graceful": "NAME       READY   STATUS        RESTARTS   AGE\ngraceful   1/1     Terminating   0          52s" } },
      stage: s12([msg("a1", "cli", "api", 0, "DELETE pod graceful"), msg("a2", "api", "cli", 2, "deletionTimestamp + 30 s", { tone: "ok" })], { laneState: { api: st("Terminating", "warn") } }),
    },
    // 2
    {
      kind: "conceito",
      nav: "Dois relógios",
      title: "Duas cadeias em paralelo: kubelet e endpoints",
      body: [
        "O **kubelet** vê o pod marcado e começa o shutdown local: `preStop`, depois SIGTERM. O **controller de EndpointSlice** vê o mesmo pod e marca o endpoint como `ready: false`.",
        "Depois disso, cada **kube-proxy**, Ingress controller ou mesh atualiza as suas regras **no próprio ritmo**. Não existe barreira entre as duas cadeias.",
      ],
      changes: ["+ kubelet observa o pod", "+ controller de endpoints observa o pod"],
      metrics: m12("Terminating", "0", "ok"),
      terminal: { suggest: ["kubectl get endpointslices -l kubernetes.io/service-name=graceful"] , outputs: { "kubectl get endpointslices -l kubernetes.io/service-name=graceful": "NAME             ADDRESSTYPE   PORTS   ENDPOINTS    AGE\ngraceful-x7k2p   IPv4          8080    10.42.0.9    3m" } },
      stage: s12(
        [msg("b1", "kub", "api", 0, "WATCH: pod marcado", { tone: "ctrl" }), msg("b2", "ctl", "api", 2, "WATCH: pod marcado", { tone: "ctrl" }), msg("b3", "ctl", "api", 4, "endpoint ready=false", { tone: "data" })],
        { notes: [nota("kub", 1, "começa o shutdown"), nota("ctl", 5, "tira do balanceamento")], laneState: { kub: st("ativo", "info"), ctl: st("ativo", "info") } },
      ),
    },
    // 3
    {
      kind: "problema",
      nav: "A corrida",
      title: "Sem preStop: o SIGTERM chega antes de o proxy saber",
      body: [
        "Sem `preStop`, o kubelet manda o **SIGTERM logo**. A JVM começa a fechar o servidor, mas o `kube-proxy` ainda tem o endpoint na tabela por mais um ou dois segundos e continua roteando requisições novas para ela.",
        "Essas requisições encontram a porta fechada: `connection refused` ou `502` no cliente. É o erro \"fantasma\" de cada deploy.",
      ],
      callout: { kind: "atencao", text: "O kubelet não espera o endpoint sumir antes de mandar o SIGTERM." },
      changes: ["SIGTERM imediato", "Requisição chega ao pod que fechou"],
      metrics: m12("Terminating", "1", "bad"),
      terminal: { suggest: ["kubectl get events --field-selector involvedObject.name=graceful"], outputs: { "kubectl get events --field-selector involvedObject.name=graceful": "LAST SEEN   TYPE     REASON      OBJECT         MESSAGE\n2s          Normal   Killing     pod/graceful   Stopping container app" } },
      stage: s12(
        [
          msg("c1", "kub", "jvm", 0, "SIGTERM", { tone: "bad" }),
          msg("c2", "ctl", "api", 0, "endpoint ready=false", { tone: "data" }),
          msg("c3", "cli", "prx", 2, "GET /pedidos", { tone: "data" }),
          msg("c4", "prx", "jvm", 4, "ainda roteia para o pod", { tone: "ctrl", lost: true }),
        ],
        { notes: [nota("prx", 5, "regras antigas", "warn"), nota("jvm", 1, "fechando", "warn"), nota("cli", 6, "502 / refused", "bad")], laneState: { jvm: st("fechando", "warn"), prx: st("desatualizado", "warn") } },
      ),
    },
    // 4
    {
      kind: "solucao",
      nav: "preStop sleep",
      title: "Um preStop com sleep dá tempo para a notícia se espalhar",
      body: [
        "O hook `preStop` roda **antes** do SIGTERM. Com `sleep: { seconds: 5 }`, o kubelet espera 5 s com a aplicação ainda **servindo normalmente**; nesse intervalo, o proxy tira o endpoint e as requisições deixam de chegar.",
        "A ação `sleep` é nativa (alfa na 1.29, beta na 1.30, estável na 1.34): não precisa de `/bin/sleep` na imagem, o que serve a imagens distroless.",
      ],
      changes: ["preStop: sleep 5", "proxy atualiza durante a espera", "Sem erros"],
      metrics: m12("Terminating", "0", "ok"),
      terminal: { suggest: ["kubectl explain pod.spec.containers.lifecycle.preStop.sleep"], outputs: { "kubectl explain pod.spec.containers.lifecycle.preStop.sleep": "KIND:       Pod\nVERSION:    v1\n\nFIELD: sleep <SleepAction>\n\nDESCRIPTION:\n    Sleep represents a duration that the container should sleep." } },
      stage: s12(
        [
          msg("d1", "kub", "jvm", 0, "preStop: sleep 5 s", { tone: "ctrl" }),
          msg("d2", "ctl", "api", 0, "endpoint ready=false", { tone: "data" }),
          msg("d3", "api", "prx", 2, "atualiza as regras", { tone: "data" }),
          msg("d4", "cli", "prx", 4, "GET /pedidos", { tone: "data" }),
          msg("d5", "prx", "jvm", 6, "vai para outro pod", { tone: "ok" }),
        ],
        { notes: [nota("jvm", 1, "ainda serve", "ok"), nota("prx", 3, "sem o endpoint", "ok")], laneState: { jvm: st("servindo", "ok"), prx: st("atualizado", "ok") } },
      ),
    },
    // 5
    {
      kind: "conceito",
      nav: "O SIGTERM",
      title: "Passado o preStop, o SIGTERM vai ao PID 1 do container",
      body: [
        "O runtime envia o **SIGTERM** ao PID 1 de cada container. Se a imagem usa `ENTRYPOINT [\"java\", ...]` na forma exec, esse processo é a JVM, que executa os **shutdown hooks**.",
        "É a mesma regra da aula 15 da trilha Docker: com `CMD java -jar app.jar` em forma de shell, o PID 1 é o `sh`, que não repassa o sinal.",
      ],
      changes: ["SIGTERM no PID 1", "JVM executa o shutdown hook"],
      metrics: m12("Terminating", "0", "ok"),
      terminal: { suggest: ["kubectl exec graceful -- cat /proc/1/cmdline"], outputs: { "kubectl exec graceful -- cat /proc/1/cmdline": "java -Xshare:auto /app/ShutdownGracioso.java" } },
      stage: s12(
        [msg("e1", "kub", "jvm", 0, "preStop terminou", { tone: "ok" }), msg("e2", "kub", "jvm", 2, "SIGTERM no PID 1", { tone: "bad" })],
        { notes: [nota("jvm", 3, "shutdown hook roda", "info"), nota("jvm", 4, "readiness vira 503", "warn")], laneState: { jvm: st("hook rodando", "warn") } },
      ),
    },
    // 6
    {
      kind: "solucao",
      nav: "Shutdown gracioso",
      title: "A JVM drena as requisições e sai com 0",
      body: [
        "O hook passa a readiness para `503`, espera uma folga, e chama `servidor.stop(10)`, que **aguarda as requisições em andamento**. Um `/lento` de 3 s que estava em curso terminou com `200 concluida`.",
        "Sem nada pendente, o processo sai com 0, o kubelet remove o container e o objeto do pod some da API. No teste, o `delete` inteiro levou **9 s**: 5 de `preStop`, 2 de folga e a drenagem.",
      ],
      changes: ["readiness 503", "Requisição lenta termina com 200", "Pod removido"],
      metrics: m12("Terminating", "0", "ok"),
      terminal: { suggest: ["kubectl logs graceful"], outputs: { "kubectl logs graceful": "servidor no ar na porta 8080\nSIGTERM recebido: readiness passa a 503\nparando o servidor, em andamento: 0\nencerrado, pendentes: 0" } },
      stage: s12(
        [msg("f2", "cli", "jvm", 2, "GET /lento (em curso)", { tone: "data" }), msg("f3", "jvm", "cli", 4, "200 concluida", { tone: "ok" }), msg("f4", "jvm", "kub", 6, "exit 0", { tone: "ok" })],
        { notes: [nota("jvm", 0, "readiness: 503", "warn"), nota("kub", 7, "container removido", "ok")], laneState: { jvm: st("encerrado", "ok") } },
      ),
    },
    // 7
    {
      kind: "problema",
      nav: "Shell no PID 1",
      title: "Com o shell no PID 1, o SIGTERM nunca chega à JVM",
      body: [
        "Com `command: [\"sh\", \"-c\", \"java ...\"]`, o PID 1 é o `sh`, que ignora o SIGTERM. A JVM não executa o hook e nada é drenado. O prazo de **30 s** corre até o fim.",
        "Então vem o **SIGKILL**, que não pode ser tratado: as requisições em andamento são cortadas e o container sai com **137** (128 + 9). No teste, o `delete` levou 32 s.",
      ],
      callout: { kind: "atencao", text: "Código 137 após o delete é o sinal clássico de SIGKILL por grace period estourado." },
      changes: ["SIGTERM vai ao sh", "30 s depois, SIGKILL", "exit 137"],
      metrics: m12("Terminating (30 s)", "3", "bad"),
      terminal: { suggest: ["kubectl delete pod shell-wrapper"], outputs: { "kubectl delete pod shell-wrapper": 'pod "shell-wrapper" deleted from default namespace\n# o comando levou 32 s' } },
      stage: s12(
        [msg("g1", "kub", "jvm", 0, "SIGTERM (para o sh)", { tone: "bad" }), msg("g2", "kub", "jvm", 3, "30 s depois: SIGKILL", { tone: "bad" }), msg("g3", "jvm", "kub", 5, "exit 137", { tone: "bad" })],
        { notes: [nota("jvm", 1, "o sh ignora", "warn"), nota("prx", 6, "conexões cortadas", "bad")], laneState: { jvm: st("sem hook", "bad") }, brackets: [{ fromAt: 0, toAt: 3, label: "30 s" }] },
      ),
    },
    // 8
    {
      kind: "tradeoff",
      nav: "O prazo",
      title: "O prazo cobre o preStop mais a aplicação, mais folga",
      body: [
        "O `terminationGracePeriodSeconds` é **um só** e inclui o `preStop`. Aqui: 10 s de `preStop`, até 20 s de drenagem e 15 s de folga somam **45 s**. Se o prazo for menor, o SIGKILL chega no meio da drenagem.",
        "O timeout de shutdown do framework (`server.shutdown=graceful`, `quarkus.shutdown.timeout`) precisa ser menor que o prazo menos o `preStop`.",
      ],
      changes: ["preStop 10 s", "drenagem 20 s", "folga 15 s = 45 s"],
      metrics: m12("45 s", "0", "ok"),
      terminal: { suggest: ["kubectl get pod graceful -o jsonpath='{.spec.terminationGracePeriodSeconds}'"], outputs: { "kubectl get pod graceful -o jsonpath='{.spec.terminationGracePeriodSeconds}'": "45" } },
      stage: s12(
        [msg("h1", "kub", "jvm", 0, "preStop sleep 10"), msg("h2", "kub", "jvm", 3, "SIGTERM"), msg("h3", "jvm", "kub", 6, "sai (drenou)", { tone: "ok" }), msg("h4", "kub", "jvm", 9, "SIGKILL se passar de 45 s", { tone: "bad", lost: true })],
        { brackets: [{ fromAt: 0, toAt: 3, label: "10 s" }, { fromAt: 3, toAt: 6, label: "até 20 s" }, { fromAt: 6, toAt: 9, label: "folga 15 s" }] as SeqBracket[], laneState: { kub: st("45 s no total", "info") } },
      ),
    },
    // 9
    {
      kind: "resumo",
      nav: "Resumo",
      title: "O que você viu",
      body: [
        "Ao apagar um pod, o **endpoint sai da lista em paralelo** ao `preStop` e ao SIGTERM, sem barreira entre os dois: o `preStop` com `sleep` fecha a corrida, e a ação `sleep` é estável desde a 1.34.",
        "O SIGTERM precisa chegar à JVM (forma exec), o hook drena as requisições, e o `terminationGracePeriodSeconds` cobre `preStop` mais drenagem; depois vem o SIGKILL (137).",
      ],
      metrics: m12("removido", "0", "ok"),
      terminal: { suggest: [DELETE12], outputs: { [DELETE12]: 'pod "graceful" deleted from default namespace' } },
      stage: s12([msg("i1", "kub", "jvm", 0, "preStop sleep"), msg("i2", "kub", "jvm", 2, "SIGTERM"), msg("i3", "jvm", "kub", 4, "drena e sai", { tone: "ok" })], { laneState: { jvm: st("encerrado", "ok") } }),
    },
  ],
};
