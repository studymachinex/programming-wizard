/**
 * Cenas do módulo "Configuração e armazenamento" da trilha Kubernetes, aulas 27 a 29 (isométricas, shell kubectl).
 * configMapsESecrets: env (fixo até reiniciar) contra volume (atualiza), subPath e Secret em base64.
 * pvPvcEStorageClass: o PVC Pending até o provisionador criar o PV (WaitForFirstConsumer).
 * accessModesEReclaim: RWO preso a um node, RWX, RWOP, e Delete contra Retain.
 * As saídas dos terminais vêm de um k3s 1.34.1 de teste com um node (local-path); a mensagem de Multi-Attach da aula 29 é a da documentação.
 */
import type { Badge, IsoEntity, IsoFlow, IsoLink, Metric, SceneDef, SceneStep, Status } from "../types";
import { box, flow, link } from "../kit/common";
import { at, node, nodeRow, pod, podRes, SLOT } from "../kit/k8s";

type Tone4 = "ok" | "warn" | "bad" | "info";
const badge = (text: string, tone: Tone4): Badge => ({ text, tone });

/** Caixa pequena dentro de um node, em um dos 4 cantos. */
const inNode = (id: string, parent: string, slot: keyof typeof SLOT, icon: Parameters<typeof box>[3], label: string, o: Parameters<typeof box>[5] = {}) => {
  const [x, y] = SLOT[slot];
  return box(id, x, y, icon, label, { parent, size: "sm", ...o });
};

// =====================================================================================
// Cena 27: ConfigMaps e Secrets (isométrica)
// =====================================================================================

type Q27 = {
  cm?: { value: string; status?: Status };
  env?: { value: string; status?: Status };
  vol?: { value: string; status?: Status };
  sub?: { value: string; status?: Status };
  app?: { status?: Status; badges?: Badge[] };
  secret?: { status?: Status; badges?: Badge[] };
  protecoes?: boolean;
  kubelet?: boolean;
};

function entidades27(q: Q27): IsoEntity[] {
  const out: IsoEntity[] = [node("n1", "node-1", ...nodeRow(0))];
  const val = (v: string, tone: Tone4 = "info") => [badge(v, tone)];
  if (q.cm) out.push(box("cm", ...at(-11, 3.9), "file-text", "ConfigMap app-config", { size: "md", tone: "violet", status: q.cm.status, badges: val(`LOG_LEVEL=${q.cm.value}`, q.cm.status === "new" ? "warn" : "info") }));
  if (q.env) out.push(inNode("env", "n1", "A", "terminal", "env", { tone: "arcane", status: q.env.status, badges: val(q.env.value, q.env.status === "warn" ? "warn" : "info") }));
  if (q.vol) out.push(inNode("vol", "n1", "B", "folder", "volume", { tone: "mana", status: q.vol.status, badges: val(q.vol.value, q.vol.status === "new" ? "ok" : "info") }));
  if (q.sub) out.push(inNode("sub", "n1", "C", "file", "subPath", { tone: "arcane", status: q.sub.status, badges: val(q.sub.value, q.sub.status === "warn" ? "warn" : "info") }));
  if (q.kubelet) out.push(inNode("kubelet", "n1", "D", "cog", "kubelet", { tone: "zinc" }));
  if (q.app) out.push(inNode("app", "n1", "D", "cpu", "app Java", { tone: "sky", status: q.app.status, badges: q.app.badges }));
  if (q.secret) out.push(box("secret", ...at(11, 3.9), "lock", "Secret db", { size: "md", tone: "rose", status: q.secret.status, badges: q.secret.badges }));
  if (q.protecoes) {
    out.push(
      box("p-rbac", ...at(5, -6), "shield", "RBAC", { size: "sm", tone: "sky", status: "ok", badges: [badge("get secrets", "info")] }),
      box("p-etcd", ...at(13, -6), "database", "etcd cifrado", { size: "sm", tone: "sky", status: "ok", badges: [badge("API server", "info")] }),
      box("p-cofre", ...at(21, -6), "key", "Cofre externo", { size: "sm", tone: "sky", status: "ok" }),
    );
  }
  return out;
}

const stage27 = (q: Q27, links: IsoLink[] = [], flows: IsoFlow[] = []): SceneStep["stage"] => ({ mode: "iso", entities: entidades27(q), links, flows });

const m27 = (env: string, vol: string, sub: string, tone?: Metric["tone"]): Metric[] => [
  { id: "env", label: "Variável", value: env },
  { id: "vol", label: "Volume", value: vol, tone },
  { id: "sub", label: "subPath", value: sub },
];

const CM_LINKS: IsoLink[] = [link("cm", "env", { tone: "violet" }), link("cm", "vol", { tone: "violet" }), link("cm", "sub", { tone: "violet" })];

const CM_YAML = "apiVersion: v1\ndata:\n  LOG_LEVEL: INFO\n  limite-credito: \"1000\"\nkind: ConfigMap\nmetadata:\n  name: app-config\n  namespace: default";

export const configMapsESecrets: SceneDef = {
  title: "ConfigMaps e Secrets: como a configuração chega ao pod",
  summary: "A variável de ambiente é lida uma vez, o volume é atualizado pelo kubelet com atraso, o subPath nunca atualiza, e o Secret é base64, não criptografia.",
  shell: "kubectl",
  goals: [
    { text: "Ver que a variável de ambiente só muda com um pod novo", step: 5 },
    { text: "Medir a atualização do volume e o limite do subPath", step: 5 },
    { text: "Reagir à troca do ..data em Java", step: 6 },
    { text: "Provar que base64 não protege um Secret", step: 7 },
  ],
  steps: [
    // 1
    {
      kind: "contexto",
      nav: "Config fora",
      title: "A configuração mora fora da imagem",
      body: [
        "O limite de crédito e o nível de log não devem exigir uma imagem nova. O **ConfigMap** `app-config` guarda `LOG_LEVEL=INFO` e chega ao pod de três formas: variável de ambiente, arquivo em um volume e arquivo montado com `subPath`.",
        "As três mostram `INFO` agora. A pergunta é o que cada uma faz quando o ConfigMap muda.",
      ],
      changes: ["ConfigMap app-config (LOG_LEVEL=INFO)", "3 consumidores: env, volume, subPath"],
      metrics: m27("INFO", "INFO", "INFO"),
      focus: ["cm", "env", "vol", "sub"],
      terminal: { suggest: ["kubectl get cm app-config -o yaml"], outputs: { "kubectl get cm app-config -o yaml": CM_YAML } },
      stage: stage27({ cm: { value: "INFO" }, env: { value: "INFO" }, vol: { value: "INFO" }, sub: { value: "INFO" } }, CM_LINKS),
    },
    // 2
    {
      kind: "conceito",
      nav: "Env: lido uma vez",
      title: "Variável de ambiente: copiada na criação do container",
      body: [
        "O kubelet lê o ConfigMap **uma vez**, quando cria o container, e coloca o valor no ambiente do processo. Depois disso, o processo não tem como saber que o ConfigMap mudou.",
        "A variável serve para configuração estável. Para mudar, é preciso um pod novo (reinício ou rollout).",
      ],
      callout: { kind: "chave", text: "Variável de ambiente e argumentos de linha de comando são fixos até o container reiniciar." },
      changes: ["env copiada na partida", "Sem canal de atualização"],
      metrics: m27("fixa", "—", "—"),
      focus: ["env", "cm"],
      stage: stage27({ cm: { value: "INFO" }, env: { value: "INFO", status: "hi" }, vol: { value: "INFO" }, sub: { value: "INFO" } }, [link("cm", "env", { tone: "violet", label: "1 vez" })], [flow("cm", "env", 1)]),
    },
    // 3
    {
      kind: "conceito",
      nav: "Volume e ..data",
      title: "Volume: arquivos que o kubelet mantém atualizados",
      body: [
        "No volume, cada chave vira um arquivo. O kubelet o atualiza **trocando atomicamente** um link simbólico (`..data`) para uma pasta com carimbo de tempo, e nunca reescrevendo o arquivo. A aplicação nunca vê uma mistura de versões.",
        "O mesmo vale para volumes projetados, que juntam ConfigMap, Secret, downwardAPI e o token da ServiceAccount em um diretório.",
      ],
      changes: ["+ kubelet sincroniza o volume", "config -> ..data/config (link simbólico)"],
      metrics: m27("fixa", "arquivo", "arquivo"),
      focus: ["vol", "kubelet", "cm"],
      terminal: {
        suggest: ["kubectl exec leitor -- ls -l /etc/config"],
        outputs: { "kubectl exec leitor -- ls -l /etc/config": "total 0\nlrwxrwxrwx    1 root     root            21 Nov 30 23:12 LOG_LEVEL -> ..data/LOG_LEVEL\nlrwxrwxrwx    1 root     root            27 Nov 30 23:12 limite-credito -> ..data/limite-credito" },
      },
      stage: stage27(
        { cm: { value: "INFO" }, env: { value: "INFO" }, vol: { value: "INFO", status: "hi" }, sub: { value: "INFO" }, kubelet: true },
        [link("cm", "kubelet", { tone: "violet" }), link("kubelet", "vol", { tone: "mana", style: "dashed" })],
        [flow("cm", "kubelet", 1, { kind: "data" }), flow("kubelet", "vol", 1, { kind: "data" })],
      ),
    },
    // 4
    {
      kind: "problema",
      nav: "O valor muda",
      title: "Alguém troca o LOG_LEVEL para DEBUG",
      body: [
        "Um `kubectl patch` muda o ConfigMap para `DEBUG` às 23:12:57. O objeto na API já está novo, mas o pod ainda não foi tocado.",
        "Nada mudou no pod. É aqui que nasce o incidente de \"mudei a configuração e nada aconteceu\".",
      ],
      cmd: "kubectl patch cm app-config --type merge -p '{\"data\":{\"LOG_LEVEL\":\"DEBUG\"}}'",
      changes: ["ConfigMap: LOG_LEVEL=DEBUG", "env, volume e subPath ainda INFO"],
      metrics: m27("INFO", "INFO", "INFO", "warn"),
      focus: ["cm", "env", "vol"],
      stage: stage27({ cm: { value: "DEBUG", status: "new" }, env: { value: "INFO" }, vol: { value: "INFO" }, sub: { value: "INFO" } }, CM_LINKS),
    },
    // 5
    {
      kind: "conceito",
      nav: "O que atualizou",
      title: "72 segundos depois, só o volume mudou",
      body: [
        "No laboratório, o pod que imprime os três valores a cada 5 s mostrou o volume em `DEBUG` às **23:14:09**, **72 s** depois do patch. A variável e o `subPath` continuaram em `INFO`.",
        "O atraso (até cerca de um minuto, sem garantia) vem da sincronização periódica do kubelet e do cache. O `subPath` é um *bind mount* de um arquivo, que não acompanha a troca do `..data`: **nunca** atualiza.",
      ],
      callout: { kind: "atencao", text: "Quem precisa de reload deve montar o diretório inteiro, e não usar `subPath`." },
      changes: ["Volume: DEBUG (72 s depois)", "Variável: INFO (fixa)", "subPath: INFO (nunca atualiza)"],
      metrics: m27("INFO", "DEBUG", "INFO", "ok"),
      focus: ["vol", "env", "sub"],
      terminal: {
        suggest: ["kubectl logs leitor --tail=3"],
        outputs: { "kubectl logs leitor --tail=3": "23:14:04 env=INFO vol=INFO subpath=INFO\n23:14:09 env=INFO vol=DEBUG subpath=INFO\n23:14:14 env=INFO vol=DEBUG subpath=INFO" },
      },
      stage: stage27(
        { cm: { value: "DEBUG" }, env: { value: "INFO", status: "warn" }, vol: { value: "DEBUG", status: "new" }, sub: { value: "INFO", status: "warn" }, kubelet: true },
        [link("cm", "kubelet", { tone: "violet" }), link("kubelet", "vol", { tone: "mana", style: "dashed" })],
        [flow("cm", "kubelet", 1, { kind: "data" }), flow("kubelet", "vol", 1, { kind: "data" })],
      ),
    },
    // 6
    {
      kind: "solucao",
      nav: "Reload em Java",
      title: "A aplicação precisa reler: observe o diretório",
      body: [
        "Atualizar o arquivo não basta: a aplicação precisa **reler**. Em Java, um `WatchService` registrado **no arquivo** não vê nada, porque o arquivo não é modificado, e sim o link `..data` que muda. É preciso observar o **diretório** e reagir à criação do `..data`.",
        "Um `AtomicReference<Config>` entrega sempre uma configuração inteira às threads. A variável de ambiente, em contrapartida, nunca recarrega: a saída é um rollout.",
      ],
      changes: ["+ app Java observa o diretório", "Evento: ..data criado → recarregar()"],
      metrics: m27("fixa", "DEBUG", "fixo", "ok"),
      focus: ["app", "vol"],
      terminal: {
        suggest: ["kubectl logs app-java --tail=2"],
        outputs: { "kubectl logs app-java --tail=2": "config recarregada: Config[logLevel=INFO, limiteCredito=1000]\nconfig recarregada: Config[logLevel=DEBUG, limiteCredito=2500]" },
      },
      stage: stage27(
        { cm: { value: "DEBUG" }, env: { value: "INFO" }, vol: { value: "DEBUG" }, sub: { value: "INFO" }, app: { status: "new" } },
        [link("vol", "app", { tone: "sky" })],
        [flow("vol", "app", 2, { kind: "data" })],
      ),
    },
    // 7
    {
      kind: "problema",
      nav: "Secret: base64",
      title: "O Secret é base64, e não criptografia",
      body: [
        "O Secret `db` guarda a senha em **base64**: `czNuaDQtZm9ydGU=`. Qualquer pessoa com permissão de `get` em `secrets` roda `base64 -d` e lê `s3nh4-forte`.",
        "O `stringData` é só uma conveniência de escrita, que o API server converte. Colocar o YAML do Secret no Git equivale a publicar a senha.",
      ],
      cmd: "kubectl get secret db -o jsonpath='{.data.senha}' | base64 -d",
      changes: ["+ Secret db (base64)", "base64 -d revela a senha"],
      metrics: m27("fixa", "tmpfs", "—", "warn"),
      focus: ["secret"],
      terminal: {
        suggest: ["kubectl get secret db -o jsonpath='{.data.senha}'", "kubectl get secret db -o jsonpath='{.data.senha}' | base64 -d"],
        outputs: { "kubectl get secret db -o jsonpath='{.data.senha}'": "czNuaDQtZm9ydGU=", "kubectl get secret db -o jsonpath='{.data.senha}' | base64 -d": "s3nh4-forte" },
      },
      stage: stage27({ cm: { value: "DEBUG" }, env: { value: "INFO" }, vol: { value: "DEBUG" }, sub: { value: "INFO" }, secret: { status: "warn", badges: [badge("czNuaDQtZm9ydGU=", "warn")] } }, [link("secret", "vol", { style: "dashed", tone: "rose", label: "tmpfs" })]),
    },
    // 8
    {
      kind: "solucao",
      nav: "O que protege",
      title: "O que protege um Secret de verdade",
      body: [
        "Três camadas: **RBAC** restrito (até `list` expõe os valores), **criptografia em repouso** no etcd (configuração do API server, não do Secret) e um **cofre externo** sincronizado por um operador ou driver CSI.",
        "Monte o Secret como **volume** (que vira `tmpfs`, em memória): uma variável de ambiente vaza em `/proc/<pid>/environ` e em dumps. É a lição da trilha Docker (aula 26) aplicada ao Kubernetes.",
      ],
      callout: { kind: "bom-saber", text: "`immutable: true` impede qualquer alteração, inclusive voltar o campo para false; limite de 1 MiB por objeto." },
      changes: ["+ RBAC restrito", "+ criptografia em repouso", "+ cofre externo"],
      metrics: m27("fixa", "tmpfs", "—", "ok"),
      focus: ["secret", "p-rbac", "p-etcd", "p-cofre"],
      stage: stage27(
        { cm: { value: "DEBUG" }, env: { value: "INFO" }, vol: { value: "DEBUG" }, sub: { value: "INFO" }, secret: { status: "ok", badges: [badge("tmpfs", "ok")] }, protecoes: true },
        [link("p-rbac", "secret", { style: "dashed", tone: "sky" }), link("p-etcd", "secret", { style: "dashed", tone: "sky" }), link("p-cofre", "secret", { style: "dashed", tone: "sky" })],
      ),
    },
    // 9
    {
      kind: "resumo",
      nav: "Resumo",
      title: "Quando cada forma de consumo muda",
      body: [
        "Variável e argumento: fixos até reiniciar. Volume: atualizado em até cerca de um minuto, trocando `..data`. `subPath`: nunca. Para configuração estável, use variável e um rollout (hash do ConfigMap no template); para reload, volume e leitura do diretório.",
        "O Secret é base64: proteja com RBAC, criptografia em repouso e cofre externo, e monte como volume.",
      ],
      metrics: m27("fixa", "~1 min", "nunca"),
      extra: [
        {
          kind: "grid",
          label: "Como a configuração chega ao processo",
          colHeaders: ["Forma", "Quando é lida", "Muda sem reiniciar?"],
          rows: [
            ["Variável (env, envFrom)", "na criação do container", "não"],
            ["Volume (diretório)", "o kubelet atualiza", "sim, em até ~1 min"],
            ["Volume com subPath", "na criação do container", "não, nunca"],
            ["API (consulta direta)", "quando a aplicação quiser", "sim, exige RBAC"],
          ],
        },
      ],
      focus: ["env", "vol", "sub"],
      stage: stage27({ cm: { value: "DEBUG" }, env: { value: "INFO", status: "warn" }, vol: { value: "DEBUG", status: "ok" }, sub: { value: "INFO", status: "warn" } }, CM_LINKS),
    },
  ],
};

// =====================================================================================
// Cena 28: PV, PVC e StorageClass (isométrica)
// =====================================================================================

type Q28 = {
  pod?: { status?: Status; badges?: Badge[]; label?: string };
  pvc?: { status?: Status; badges?: Badge[] };
  sc?: boolean;
  prov?: { status?: Status; badges?: Badge[] };
  pv?: { status?: Status; badges?: Badge[] };
  disco?: { status?: Status; badges?: Badge[] };
  node2?: boolean;
  podOutro?: { status?: Status };
};

const PVC_AT = at(-11, -9);
const SC_AT = at(0, -9);
const PROV_AT = at(11, -9);
const PV_AT = at(-11, 3.9);

function entidades28(q: Q28): IsoEntity[] {
  const out: IsoEntity[] = [node("n1", "node-1", ...nodeRow(0))];
  if (q.node2) out.push(node("n2", "node-2", ...nodeRow(1)));
  if (q.pod) out.push(pod("pod", "n1", "A", q.pod.label ?? "gravador", podRes("gravador", "10.42.0.20", "node-1", { age: "20s" }), { tone: "mana", status: q.pod.status, badges: q.pod.badges }));
  if (q.disco) out.push(inNode("disco", "n1", "B", "hard-drive", "pasta no node", { tone: "zinc", status: q.disco.status, badges: q.disco.badges }));
  if (q.podOutro) out.push(pod("pod2", "n2", "A", "gravador-2", podRes("gravador-2", "10.42.0.21", "node-2", { status: "Pending", ready: "0/1" }), { tone: "mana", status: q.podOutro.status }));
  if (q.pvc) out.push(box("pvc", ...PVC_AT, "file-text", "PVC dados", { size: "md", tone: "violet", status: q.pvc.status, badges: q.pvc.badges }));
  if (q.sc) out.push(box("sc", ...SC_AT, "layers", "StorageClass local-path", { size: "md", tone: "sky", badges: [badge("WaitForFirstConsumer", "info")] }));
  if (q.prov) out.push(box("prov", ...PROV_AT, "cog", "provisionador", { size: "md", tone: "ember", status: q.prov.status, badges: q.prov.badges }));
  if (q.pv) out.push(box("pv", ...PV_AT, "hard-drive", "PV pvc-06375bf1", { size: "md", tone: "rune", status: q.pv.status, badges: q.pv.badges }));
  return out;
}

const stage28 = (q: Q28, links: IsoLink[] = [], flows: IsoFlow[] = []): SceneStep["stage"] => ({ mode: "iso", entities: entidades28(q), links, flows });

const m28 = (pvc: string, pv: string, pod: string, tone?: Metric["tone"]): Metric[] => [
  { id: "pvc", label: "PVC", value: pvc, tone },
  { id: "pv", label: "PV", value: pv },
  { id: "pod", label: "Pod", value: pod },
];

const SC_OUT = "NAME                   PROVISIONER             RECLAIMPOLICY   VOLUMEBINDINGMODE      ALLOWVOLUMEEXPANSION   AGE\nlocal-path (default)   rancher.io/local-path   Delete          WaitForFirstConsumer   false                  17m";

export const pvPvcEStorageClass: SceneDef = {
  title: "PV, PVC e StorageClass: o PVC que espera o primeiro pod",
  summary: "O PVC é o pedido, o PV é o volume e a StorageClass é a receita; com WaitForFirstConsumer o PVC fica Pending até um pod usá-lo, e só então o provisionador cria o PV, 1:1.",
  shell: "kubectl",
  goals: [
    { text: "Ver por que o emptyDir não guarda dados", step: 2 },
    { text: "Entender o PVC Pending com WaitForFirstConsumer", step: 4 },
    { text: "Acompanhar o provisionamento dinâmico", step: 6 },
    { text: "Saber os limites do local-path", step: 8 },
  ],
  steps: [
    // 1
    {
      kind: "contexto",
      nav: "Um pod sem disco",
      title: "O pod grava, mas onde?",
      body: [
        "O pod `gravador` escreve `arquivo.txt` em `/dados`. Por padrão, o diretório mora na camada do container ou em um `emptyDir`: **vive e morre com o pod**.",
        "Para o dado sobreviver, o Kubernetes separa quem **consome** o armazenamento (a aplicação) de quem o **fornece** (a plataforma).",
      ],
      changes: ["pod gravador escreve em /dados (emptyDir)"],
      metrics: m28("—", "—", "Running"),
      focus: ["pod", "n1"],
      terminal: { suggest: ["kubectl get pods"], outputs: { "kubectl get pods": "NAME       READY   STATUS    RESTARTS   AGE\ngravador   1/1     Running   0          20s" } },
      stage: stage28({ pod: { badges: [badge("emptyDir", "warn")] } }),
    },
    // 2
    {
      kind: "problema",
      nav: "O dado some",
      title: "Pod recriado, dado perdido",
      body: [
        "Um reinício do node, uma evicção ou um rollout recria o pod. O `emptyDir` antigo é apagado, e o `arquivo.txt` some com ele.",
        "Um banco de dados nesse estado perde tudo a cada recriação. É preciso um armazenamento com **ciclo de vida independente** do pod.",
      ],
      changes: ["pod antigo apagado, emptyDir perdido", "pod novo com diretório vazio"],
      metrics: m28("—", "—", "recriado", "bad"),
      focus: ["pod"],
      stage: stage28({ pod: { status: "bad", badges: [badge("dados perdidos", "bad")] } }),
    },
    // 3
    {
      kind: "conceito",
      nav: "O PVC",
      title: "PVC: o pedido de armazenamento da aplicação",
      body: [
        "O **PersistentVolumeClaim** descreve o que a aplicação precisa (1 GiB, `ReadWriteOnce`) sem dizer como: o pod referencia só o PVC pelo nome. A **StorageClass** `local-path` é a receita padrão do cluster.",
        "O mesmo YAML roda em um laboratório e na nuvem: só a StorageClass muda.",
      ],
      cmd: "kubectl get sc",
      changes: ["+ PVC dados (1Gi, RWO)", "+ StorageClass local-path (padrão)"],
      metrics: m28("criado", "—", "ainda não"),
      focus: ["pvc", "sc"],
      terminal: { suggest: ["kubectl get sc"], outputs: { "kubectl get sc": SC_OUT } },
      stage: stage28({ pvc: { status: "new", badges: [badge("1Gi RWO", "info")] }, sc: true }, [link("pvc", "sc", { style: "dashed", tone: "sky" })]),
    },
    // 4
    {
      kind: "problema",
      nav: "Pending",
      title: "O PVC está Pending, e isso é normal",
      body: [
        "`kubectl get pvc` mostra `Pending`, sem PV e sem erro. O evento explica: **waiting for first consumer to be created before binding**.",
        "Com `WaitForFirstConsumer`, o volume só é criado depois que um pod que o usa é agendado, para nascer **no node e na zona certos**. Em um disco zonal, criar antes poderia prender o pod em uma zona sem capacidade.",
      ],
      callout: { kind: "bom-saber", text: "Só investigue um PVC Pending se existir um pod usando-o. Sem consumidor, esperar é o comportamento certo." },
      cmd: "kubectl describe pvc dados",
      changes: ["PVC Pending", "Evento: waiting for first consumer"],
      metrics: m28("Pending", "nenhum", "sem pod", "warn"),
      focus: ["pvc", "sc"],
      terminal: {
        suggest: ["kubectl get pvc", "kubectl describe pvc dados"],
        outputs: {
          "kubectl get pvc": "NAME    STATUS    VOLUME   CAPACITY   ACCESS MODES   STORAGECLASS   AGE\ndados   Pending                                      local-path     4s",
          "kubectl describe pvc dados": "Name:          dados\nStatus:        Pending\nStorageClass:  local-path\nUsed By:       <none>\nEvents:\n  Type    Reason                Age   From                         Message\n  ----    ------                ----  ----                         -------\n  Normal  WaitForFirstConsumer  3s    persistentvolume-controller  waiting for first consumer to be created before binding",
        },
      },
      stage: stage28({ pvc: { status: "warn", badges: [badge("Pending", "warn")] }, sc: true }, [link("pvc", "sc", { style: "dashed", tone: "sky" })]),
    },
    // 5
    {
      kind: "conceito",
      nav: "Chega o pod",
      title: "Um pod usa o PVC, e o scheduler escolhe o node",
      body: [
        "O pod `gravador` passa a referenciar o PVC `dados`. O scheduler o agenda no `node-1`, e **só então** o controller de PV avisa o provisionador: o volume deve nascer ali.",
        "Os eventos seguem a ordem `ExternalProvisioning`, `Provisioning` e `ProvisioningSucceeded`.",
      ],
      changes: ["+ pod gravador agendado em node-1", "+ provisionador acionado"],
      metrics: m28("Pending", "criando", "ContainerCreating", "warn"),
      focus: ["pod", "prov", "pvc"],
      stage: stage28(
        { pod: { status: "new", badges: [badge("usa PVC dados", "info")] }, pvc: { status: "warn", badges: [badge("Pending", "warn")] }, sc: true, prov: { status: "new" } },
        [link("pvc", "sc", { style: "dashed", tone: "sky" }), link("pod", "pvc", { style: "dashed", tone: "violet" }), link("sc", "prov", { style: "dashed", tone: "ember" })],
        [flow("sc", "prov", 1, { kind: "data" })],
      ),
    },
    // 6
    {
      kind: "solucao",
      nav: "PV criado, 1:1",
      title: "O provisionador cria o PV, e o PVC fica Bound",
      body: [
        "O `rancher.io/local-path` cria uma pasta em `/var/lib/rancher/k3s/storage/` e um **PV** `pvc-06375bf1-...` com `nodeAffinity` para o `node-1`. O PVC passa a `Bound`: a ligação é **1:1**, exclusiva.",
        "Em um cluster real, o provisionador é um **driver CSI** (EBS, Persistent Disk, Ceph) e o PV é um disco de verdade.",
      ],
      changes: ["+ PV pvc-06375bf1 (1Gi, Delete)", "PVC dados: Bound", "+ pasta no node-1"],
      metrics: m28("Bound", "Bound", "Running", "ok"),
      focus: ["pv", "pvc", "disco"],
      terminal: {
        suggest: ["kubectl get pvc,pv"],
        outputs: { "kubectl get pvc,pv": "NAME                          STATUS   VOLUME                                     CAPACITY   ACCESS MODES   STORAGECLASS   AGE\npersistentvolumeclaim/dados   Bound    pvc-06375bf1-0abe-45e5-9bb7-9e20bb54b1c0   1Gi        RWO            local-path     17s\n\nNAME                                                        CAPACITY   ACCESS MODES   RECLAIM POLICY   STATUS   CLAIM           STORAGECLASS   AGE\npersistentvolume/pvc-06375bf1-0abe-45e5-9bb7-9e20bb54b1c0   1Gi        RWO            Delete           Bound    default/dados   local-path     3s" },
      },
      stage: stage28(
        { pod: { badges: [badge("usa PVC dados", "info")] }, pvc: { status: "ok", badges: [badge("Bound", "ok")] }, sc: true, prov: {}, pv: { status: "new", badges: [badge("Delete", "info")] }, disco: { status: "new", badges: [badge("nodeAffinity", "info")] } },
        [link("pvc", "pv", { tone: "violet", label: "1:1" }), link("pod", "pvc", { style: "dashed", tone: "violet" }), link("pv", "disco", { style: "dashed", tone: "rune" })],
        [flow("prov", "pv", 1, { kind: "data" })],
      ),
    },
    // 7
    {
      kind: "conceito",
      nav: "O pod grava",
      title: "O pod grava, e o dado sobrevive ao pod",
      body: [
        "O `arquivo.txt` fica na pasta do node, referenciada pelo PV. Se o pod for apagado e recriado no **mesmo node**, o novo pod monta o mesmo PVC e encontra o arquivo.",
        "O PVC tem o finalizador `kubernetes.io/pvc-protection`: apagá-lo enquanto um pod o usa fica pendente até o pod sair.",
      ],
      changes: ["arquivo.txt na pasta do PV", "PVC protegido por finalizador"],
      metrics: m28("Bound", "Bound", "Running", "ok"),
      focus: ["pod", "disco"],
      stage: stage28(
        { pod: { badges: [badge("grava /dados", "ok")] }, pvc: { badges: [badge("Bound", "ok")] }, sc: true, prov: {}, pv: {}, disco: { badges: [badge("arquivo.txt", "ok")] } },
        [link("pvc", "pv", { tone: "violet" }), link("pod", "pvc", { style: "dashed", tone: "violet" }), link("pv", "disco", { style: "dashed", tone: "rune" })],
        [flow("pod", "disco", 2, { kind: "data" })],
      ),
    },
    // 8
    {
      kind: "tradeoff",
      nav: "Limites",
      title: "Local-path: simples, preso a um node, sem expansão",
      body: [
        "O `allowVolumeExpansion` é `false`: pedir 200Mi a mais devolve *only dynamically provisioned pvc can be resized and the storageclass ... must support resize*. E o PV tem `nodeAffinity`: um pod no `node-2` **não** o monta, e se o node-1 morre, o dado vai junto.",
        "É uma solução de laboratório. Em produção, escolha a classe pela necessidade: disco de nuvem replicado, NFS/CephFS para vários pods, ou disco local só para quem replica por conta própria.",
      ],
      changes: ["+ node-2 e um pod que não consegue montar", "Expansão recusada pela classe"],
      metrics: m28("Bound", "Bound", "1 Pending", "warn"),
      focus: ["pod2", "pv", "disco"],
      terminal: {
        suggest: ["kubectl patch pvc dados -p '{\"spec\":{\"resources\":{\"requests\":{\"storage\":\"2Gi\"}}}}'"],
        outputs: { "kubectl patch pvc dados -p '{\"spec\":{\"resources\":{\"requests\":{\"storage\":\"2Gi\"}}}}'": "Error from server (Forbidden): persistentvolumeclaims \"dados\" is forbidden: only dynamically provisioned pvc can be resized and the storageclass that provisions the pvc must support resize" },
      },
      stage: stage28(
        { pod: { badges: [badge("usa PVC dados", "info")] }, pvc: { badges: [badge("Bound", "ok")] }, sc: true, prov: {}, pv: {}, disco: { badges: [badge("só no node-1", "warn")] }, node2: true, podOutro: { status: "warn" } },
        [link("pvc", "pv", { tone: "violet" }), link("pv", "disco", { style: "dashed", tone: "rune" }), link("pod2", "pvc", { style: "dashed", tone: "rose" })],
        [flow("pod2", "pv", 1, { kind: "bad" })],
      ),
    },
    // 9
    {
      kind: "resumo",
      nav: "Resumo",
      title: "Três objetos, três papéis",
      body: [
        "O PVC é do time, o PV é do provisionador, a StorageClass é da plataforma. O binding é **1:1**, escolhe o menor PV que atende e, com `WaitForFirstConsumer`, só acontece depois de um pod usar o PVC.",
        "Um PVC Pending sem pod é normal; com pod, olhe o `describe pvc`. Um PVC não é backup: confira a reclaim policy (aula 29).",
      ],
      metrics: m28("Bound", "Bound", "Running", "ok"),
      extra: [
        {
          kind: "grid",
          label: "Quem faz o quê",
          colHeaders: ["Objeto", "Escopo", "O que descreve"],
          rows: [
            ["PersistentVolume", "cluster", "um volume real: capacidade, modos, origem, política"],
            ["PersistentVolumeClaim", "namespace", "o pedido: tamanho, modos de acesso e classe"],
            ["StorageClass", "cluster", "como criar PVs sob demanda e quando prendê-los"],
          ],
        },
      ],
      focus: ["pvc", "pv", "sc"],
      stage: stage28(
        { pod: { badges: [badge("usa PVC dados", "info")] }, pvc: { badges: [badge("Bound", "ok")] }, sc: true, prov: {}, pv: {}, disco: {} },
        [link("pvc", "pv", { tone: "violet" }), link("pod", "pvc", { style: "dashed", tone: "violet" }), link("pv", "disco", { style: "dashed", tone: "rune" })],
      ),
    },
  ],
};

// =====================================================================================
// Cena 29: access modes e reclaim policy (isométrica)
// =====================================================================================

type Q29 = {
  pv?: { label?: string; status?: Status; badges?: Badge[]; icon?: "hard-drive" | "server" };
  pods?: Partial<Record<"a" | "b" | "c", { status?: Status; badges?: Badge[] }>>;
  pvcBadge?: Badge;
  pvc?: boolean;
  dado?: { status?: Status; badges?: Badge[] };
  nodes?: 1 | 2;
};

const PV29_AT = at(5.2, -9);
const PVC29_AT = at(-6, -9);
const DADO29_AT = at(16.4, -9);

function entidades29(q: Q29): IsoEntity[] {
  const out: IsoEntity[] = [node("n1", "node-1", ...nodeRow(0))];
  if ((q.nodes ?? 2) === 2) out.push(node("n2", "node-2", ...nodeRow(1)));
  const p = (id: "a" | "b" | "c", parent: string, slot: keyof typeof SLOT) => {
    const s = q.pods?.[id];
    if (s) out.push(pod(`pod-${id}`, parent, slot, `pod-${id}`, podRes(`pod-${id}`, `10.42.0.2${"abc".indexOf(id)}`, parent === "n1" ? "node-1" : "node-2"), { tone: "mana", status: s.status, badges: s.badges }));
  };
  p("a", "n1", "A");
  p("b", "n1", "B");
  p("c", "n2", "A");
  if (q.pv) out.push(box("pv", ...PV29_AT, q.pv.icon ?? "hard-drive", q.pv.label ?? "PV dados", { size: "md", tone: "rune", status: q.pv.status, badges: q.pv.badges }));
  if (q.pvc) out.push(box("pvc", ...PVC29_AT, "file-text", "PVC dados", { size: "md", tone: "violet", badges: q.pvcBadge ? [q.pvcBadge] : undefined }));
  if (q.dado) out.push(box("dado", ...DADO29_AT, "folder", "arquivo.txt", { size: "sm", tone: "zinc", status: q.dado.status, badges: q.dado.badges }));
  return out;
}

const stage29 = (q: Q29, links: IsoLink[] = [], flows: IsoFlow[] = []): SceneStep["stage"] => ({ mode: "iso", entities: entidades29(q), links, flows });

const m29 = (modo: string, nodes: string, pv: string, tone?: Metric["tone"]): Metric[] => [
  { id: "modo", label: "Modo", value: modo },
  { id: "nodes", label: "Nodes que montam", value: nodes, tone },
  { id: "pv", label: "PV", value: pv },
];

const PV_RETAIN_OUT = "NAME               CAPACITY   ACCESS MODES   RECLAIM POLICY   STATUS     CLAIM           STORAGECLASS\npvc-c35e0d0d-...   1Gi        RWO            Retain           Released   default/dados   local-path";

export const accessModesEReclaim: SceneDef = {
  title: "Access modes e reclaim policy: quem monta o volume e o que sobra do PV",
  summary: "RWO vale por node, RWX por vários, RWOP por um pod; ao apagar o PVC, Delete apaga o volume e Retain deixa o PV Released, que só volta com o claimRef limpo.",
  shell: "kubectl",
  goals: [
    { text: "Ver que RWO limita por node, e não por pod", step: 3 },
    { text: "Comparar RWX e RWOP", step: 5 },
    { text: "Diferenciar Delete e Retain", step: 7 },
    { text: "Reaproveitar um PV Released", step: 8 },
  ],
  steps: [
    // 1
    {
      kind: "contexto",
      nav: "Um volume RWO",
      title: "Um PV ReadWriteOnce, preso ao node-1",
      body: [
        "O PV `dados` é `ReadWriteOnce` e foi anexado ao `node-1`, onde roda o `pod-a`. Os **modos de acesso** dizem quem pode montar o volume e com qual permissão; o sistema de armazenamento aplica.",
        "Há quatro: `RWO`, `ROX`, `RWX` e `RWOP`. A cena percorre cada um, e depois o que acontece quando o PVC é apagado.",
      ],
      changes: ["PV dados (RWO) anexado ao node-1", "pod-a escreve no volume"],
      metrics: m29("RWO", "1 (node-1)", "Bound"),
      focus: ["pv", "pod-a", "n1"],
      stage: stage29({ pv: { badges: [badge("RWO", "info")] }, pvc: true, pods: { a: {} }, pvcBadge: badge("Bound", "ok") }, [link("pvc", "pv", { tone: "violet" }), link("pod-a", "pvc", { style: "dashed", tone: "violet" })], [flow("pod-a", "pv", 1, { kind: "data" })]),
    },
    // 2
    {
      kind: "conceito",
      nav: "RWO é por node",
      title: "RWO: um node, e não um pod",
      body: [
        "Um segundo pod, `pod-b`, no **mesmo** node-1 monta o mesmo volume `RWO` sem problema: a restrição é de **node**.",
        "A garantia de \"um escritor\" não existe aqui: dois pods do mesmo node podem escrever no mesmo arquivo ao mesmo tempo.",
      ],
      callout: { kind: "atencao", text: "`ReadWriteOnce` não significa um pod. Para um único pod no cluster inteiro, use `ReadWriteOncePod`." },
      changes: ["+ pod-b no node-1 monta o volume", "Dois pods, um node"],
      metrics: m29("RWO", "1 (node-1)", "Bound"),
      focus: ["pod-a", "pod-b", "pv"],
      stage: stage29({ pv: { badges: [badge("RWO", "info")] }, pvc: true, pods: { a: {}, b: { status: "new" } }, pvcBadge: badge("Bound", "ok") }, [link("pvc", "pv", { tone: "violet" }), link("pod-a", "pvc", { style: "dashed", tone: "violet" }), link("pod-b", "pvc", { style: "dashed", tone: "violet" })], [flow("pod-a", "pv", 1, { kind: "data" }), flow("pod-b", "pv", 1, { kind: "data" })]),
    },
    // 3
    {
      kind: "problema",
      nav: "Outro node",
      title: "Um pod no node-2 não consegue montar",
      body: [
        "O `pod-c` cai no `node-2`. Um volume `RWO` já está anexado ao node-1, e o controller de attach/detach registra o evento típico: **Multi-Attach error ... Volume is already exclusively attached to one node and can't be attached to another**.",
        "É o que acontece com um Deployment de várias réplicas que compartilha um PVC `RWO`. A mensagem é a que clusters reais emitem; o laboratório de um node só não a reproduz.",
      ],
      changes: ["+ pod-c no node-2 (ContainerCreating)", "Multi-Attach error"],
      metrics: m29("RWO", "1 (node-1)", "Bound", "bad"),
      focus: ["pod-c", "pv", "n2"],
      terminal: {
        suggest: ["kubectl get pods -o wide"],
        outputs: { "kubectl get pods -o wide": "NAME    READY   STATUS              RESTARTS   AGE   IP            NODE\npod-a   1/1     Running             0          9m    10.42.0.20    node-1\npod-b   1/1     Running             0          6m    10.42.0.21    node-1\npod-c   0/1     ContainerCreating   0          40s   <none>        node-2" },
      },
      stage: stage29(
        { pv: { badges: [badge("RWO", "info")] }, pvc: true, pods: { a: {}, b: {}, c: { status: "bad", badges: [badge("Multi-Attach", "bad")] } }, pvcBadge: badge("Bound", "ok") },
        [link("pvc", "pv", { tone: "violet" }), link("pod-a", "pvc", { style: "dashed", tone: "violet" }), link("pod-b", "pvc", { style: "dashed", tone: "violet" }), link("pod-c", "pvc", { style: "dashed", tone: "rose" })],
        [flow("pod-c", "pv", 1, { kind: "bad" })],
      ),
    },
    // 4
    {
      kind: "solucao",
      nav: "RWX e ROX",
      title: "RWX: vários nodes, com um sistema de arquivos de rede",
      body: [
        "Um volume `ReadWriteMany` (NFS, CephFS, EFS) pode ser montado com leitura e escrita por pods em **vários nodes**; `ReadOnlyMany` permite só leitura. O `pod-c` monta sem erro.",
        "A conta chega na latência e na semântica de locking de um sistema de arquivos de rede: não use `RWX` só para garantir que o volume monta em qualquer lugar.",
      ],
      changes: ["PV NFS (RWX)", "pod-a, pod-b e pod-c montam"],
      metrics: m29("RWX", "2 nodes", "Bound", "ok"),
      focus: ["pv", "pod-c", "pod-a"],
      stage: stage29(
        { pv: { label: "PV nfs-dados", icon: "server", badges: [badge("RWX", "ok")] }, pvc: true, pods: { a: {}, b: {}, c: { status: "ok" } }, pvcBadge: badge("Bound", "ok") },
        [link("pvc", "pv", { tone: "violet" }), link("pod-a", "pvc", { style: "dashed", tone: "violet" }), link("pod-b", "pvc", { style: "dashed", tone: "violet" }), link("pod-c", "pvc", { style: "dashed", tone: "violet" })],
        [flow("pod-a", "pv", 1, { kind: "data" }), flow("pod-c", "pv", 1, { kind: "data" })],
      ),
    },
    // 5
    {
      kind: "conceito",
      nav: "RWOP",
      title: "RWOP: um único pod do cluster inteiro",
      body: [
        "O `ReadWriteOncePod` (estável no 1.29, só com CSI) permite **um pod**, em qualquer node. No laboratório, o segundo pod ficou `Pending` com o evento do scheduler: *PersistentVolumeClaim with ReadWriteOncePod access mode already in-use by another pod*.",
        "Use quando dois escritores corromperiam os dados: a convenção vira uma garantia verificada.",
      ],
      cmd: "kubectl describe pod dois",
      changes: ["PVC RWOP: pod um Running", "pod dois: Pending (FailedScheduling)"],
      metrics: m29("RWOP", "1 pod", "Bound", "warn"),
      focus: ["pod-a", "pod-c", "pv"],
      terminal: {
        suggest: ["kubectl get pod um dois"],
        outputs: { "kubectl get pod um dois": "NAME   READY   STATUS    RESTARTS   AGE\num     1/1     Running   0          8s\ndois   0/1     Pending   0          8s" },
      },
      stage: stage29(
        { pv: { badges: [badge("RWOP", "info")] }, pvc: true, pods: { a: {}, c: { status: "warn", badges: [badge("Pending", "warn")] } }, pvcBadge: badge("Bound", "ok") },
        [link("pvc", "pv", { tone: "violet" }), link("pod-a", "pvc", { style: "dashed", tone: "violet" }), link("pod-c", "pvc", { style: "dashed", tone: "rose" })],
        [flow("pod-a", "pv", 1, { kind: "data" }), flow("pod-c", "pv", 1, { kind: "bad" })],
      ),
    },
    // 6
    {
      kind: "conceito",
      nav: "Delete",
      title: "Reclaim policy Delete: apagar o PVC apaga o disco",
      body: [
        "Em volumes dinâmicos o padrão é `Delete`. Ao apagar o PVC, o PV some e o provisionador **apaga o disco**: no laboratório, o diretório de armazenamento ficou vazio.",
        "É o mecanismo certo para ambientes descartáveis, e o acidente típico em produção quando alguém apaga o PVC \"só para desfazer a ligação\".",
      ],
      callout: { kind: "atencao", text: "Antes de apagar qualquer PVC, confira `kubectl get pv`: a coluna RECLAIM POLICY diz o que acontece com o dado." },
      cmd: "kubectl delete pvc dados",
      changes: ["PVC apagado", "PV removido", "Disco apagado: arquivo.txt perdido"],
      metrics: m29("RWO", "0", "removido", "bad"),
      focus: ["pv", "dado"],
      terminal: { suggest: ["kubectl get pv"], outputs: { "kubectl get pv": "No resources found" } },
      stage: stage29({ pv: { status: "dead", badges: [badge("Delete", "bad")] }, dado: { status: "dead", badges: [badge("apagado", "bad")] }, pods: {} }, [], []),
    },
    // 7
    {
      kind: "conceito",
      nav: "Retain",
      title: "Retain: o PV vira Released e guarda os dados",
      body: [
        "Com `Retain` (por exemplo, depois de `kubectl patch pv ... persistentVolumeReclaimPolicy=Retain`), apagar o PVC deixa o PV em **`Released`**, com os dados e com o `claimRef` ainda apontando para `default/dados`.",
        "Um PVC novo **não** o reaproveita: o conteúdo é do dono anterior. É uma decisão humana: limpar, copiar, ou religar.",
      ],
      cmd: "kubectl get pv",
      changes: ["PV: Released (Retain)", "claimRef ainda aponta para default/dados", "arquivo.txt preservado"],
      metrics: m29("RWO", "0", "Released", "warn"),
      focus: ["pv", "dado"],
      terminal: { suggest: ["kubectl get pv"], outputs: { "kubectl get pv": PV_RETAIN_OUT } },
      stage: stage29({ pv: { status: "warn", badges: [badge("Released", "warn"), badge("claimRef: dados", "warn")] }, dado: { badges: [badge("preservado", "ok")] }, pods: {} }, [link("pv", "dado", { style: "dashed", tone: "rune" })]),
    },
    // 8
    {
      kind: "solucao",
      nav: "Reaproveitar",
      title: "Reaproveitar: limpar o claimRef e religar",
      body: [
        "Para reusar o volume, limpe o `claimRef`: o PV volta a **Available**. Um PVC que o nomeia com `volumeName` o liga, e o pod enxerga os dados antigos. No laboratório, o pod `leitor-pv` leu `oi`.",
        "Antes de entregá-lo a um novo dono, apague o conteúdo ou confirme que ele pode vê-lo.",
      ],
      cmd: "kubectl patch pv pvc-c35e0d0d-... -p '{\"spec\":{\"claimRef\":null}}'",
      changes: ["claimRef removido: Available", "+ PVC recuperado (volumeName)", "pod lê arquivo.txt: oi"],
      metrics: m29("RWO", "1 (node-1)", "Bound", "ok"),
      focus: ["pv", "pvc", "pod-a"],
      terminal: {
        suggest: ["kubectl logs leitor-pv"],
        outputs: { "kubectl logs leitor-pv": "oi" },
      },
      stage: stage29(
        { pv: { badges: [badge("Retain", "info")] }, pvc: true, pvcBadge: badge("recuperado", "ok"), pods: { a: { status: "new" } }, dado: { badges: [badge("oi", "ok")] } },
        [link("pvc", "pv", { tone: "violet", style: "dashed" }), link("pod-a", "pvc", { style: "dashed", tone: "violet" }), link("pv", "dado", { style: "dashed", tone: "rune" })],
        [flow("pod-a", "pv", 1, { kind: "data" })],
      ),
    },
    // 9
    {
      kind: "resumo",
      nav: "Resumo",
      title: "Modos e políticas, em uma tabela",
      body: [
        "`RWO` por node, `ROX` e `RWX` por vários nodes, `RWOP` por um pod. `Delete` apaga o disco junto do PVC; `Retain` deixa o PV `Released`, que só volta com o `claimRef` limpo.",
        "Defina a política **antes** do incidente: marque os PVs dos bancos como `Retain` e tenha snapshots. `Retain` não é backup.",
      ],
      metrics: m29("4 modos", "—", "2 políticas"),
      extra: [
        {
          kind: "grid",
          label: "Access modes",
          colHeaders: ["Modo", "Quem monta", "Exemplo"],
          rows: [
            ["RWO", "um node (vários pods)", "disco de bloco, local-path"],
            ["ROX", "vários nodes, só leitura", "NFS, CephFS"],
            ["RWX", "vários nodes, leitura e escrita", "NFS, CephFS, EFS"],
            ["RWOP", "um único pod do cluster", "CSI (estável no 1.29)"],
          ],
        },
      ],
      focus: ["pv"],
      stage: stage29({ pv: { badges: [badge("RWO", "info")] }, pvc: true, pods: { a: {} }, pvcBadge: badge("Bound", "ok") }, [link("pvc", "pv", { tone: "violet" }), link("pod-a", "pvc", { style: "dashed", tone: "violet" })]),
    },
  ],
};
