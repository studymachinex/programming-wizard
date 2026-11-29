/**
 * Cenas do módulo "Dockerfile de produção" da trilha Docker (sequência e isométrico).
 * entrypointCmdSinais: sequência, shell docker (entrypoint-cmd-e-sinais).
 * healthcheckDockerignore: isométrico, shell docker (healthcheck-e-dockerignore).
 * tagsDigestsRegistry: isométrico, shell docker (tags-digests-e-registry).
 * As cenas de camadas (13, 14 e 17) estão em dockerfile.ts.
 */
import type { IsoEntity, Metric, SceneDef, SceneStep, SeqLane, SeqMessage, SeqNote, Status } from "../types";
import { box, flow, link, users, zone } from "../kit/common";
import { container } from "../kit/docker";

/** (u, v) em colunas e linhas da TELA -> (x, y) da grade isométrica. u = x - y; v = x + y. */
const at = (u: number, v: number): [number, number] => [(v + u) / 2, (v - u) / 2];

type Tone4 = "ok" | "warn" | "bad" | "info";

// =====================================================================================
// Cena 15: ENTRYPOINT, CMD, PID 1 e sinais (sequência)
// =====================================================================================

const LANES15: SeqLane[] = [
  { id: "cli", label: "docker stop", icon: "terminal", tone: "mana" },
  { id: "pid1", label: "PID 1", icon: "container", tone: "arcane" },
  { id: "filho", label: "processo filho", icon: "cog", tone: "ember" },
];

const msg = (id: string, from: string, to: string, at: number, label: string, o: Partial<SeqMessage> = {}): SeqMessage => ({ id, from, to, at, label, ...o });
const nota = (lane: string, at: number, text: string, tone: Tone4 = "info"): SeqNote => ({ lane, at, text, tone });
const seq = (messages: SeqMessage[], o: Partial<Extract<SceneStep["stage"], { mode: "sequence" }>> = {}): SceneStep["stage"] => ({ mode: "sequence", lanes: LANES15, messages, ...o });
const st = (text: string, tone?: Tone4) => ({ text, tone });

// forma shell: o PID 1 é o sh
const A1 = msg("a1", "cli", "pid1", 0, "SIGTERM", { span: 1, detail: "docker stop api", tone: "ctrl" });
const A2 = msg("a2", "pid1", "pid1", 3, "sh não repassa o sinal", { tone: "bad" });
const A4 = msg("a4", "cli", "pid1", 12, "SIGKILL", { span: 1, detail: "depois de 10 s", tone: "bad" });
const A5 = msg("a5", "pid1", "filho", 15, "container destruído", { tone: "bad", lost: true });
const A6 = msg("a6", "pid1", "cli", 17, "exit 137", { tone: "bad" });

// forma exec: a JVM é o PID 1
const B1 = msg("b1", "cli", "pid1", 0, "SIGTERM", { span: 1, detail: "docker stop api", tone: "ctrl" });
const B2 = msg("b2", "pid1", "pid1", 3, "shutdown hook roda", { detail: "drena conexões, 500 ms", tone: "data" });
const B3 = msg("b3", "pid1", "cli", 6, "exit 143 (128 + 15)", { tone: "ok" });

// entrypoint script com exec
const C1 = msg("c1", "pid1", "pid1", 0, "entrypoint.sh prepara", { detail: "permissões e variáveis", tone: "ctrl" });
const C2 = msg("c2", "pid1", "pid1", 3, "exec \"$@\": vira o java", { detail: "mesmo PID 1", tone: "data" });
const C3 = msg("c3", "cli", "pid1", 6, "SIGTERM", { tone: "ctrl" });
const C4 = msg("c4", "pid1", "cli", 8, "exit 143", { tone: "ok" });

const m15 = (a: string, b: string, tone?: Metric["tone"]): Metric[] => [
  { id: "a", label: "PID 1", value: a },
  { id: "b", label: "Resultado do stop", value: b, tone },
];

const CMDLINE = "docker exec api sh -c 'cat /proc/1/cmdline | tr \"\\0\" \" \"'";
const STOP = "time docker stop api";
const STOP_SLOW = ["api", "", "real\t0m10.912s"].join("\n");
const STOP_FAST = ["api", "", "real\t0m1.043s"].join("\n");
const EXIT = "docker inspect api -f '{{.State.ExitCode}}'";
const LOGS = "docker logs api";
const LOGS_SHELL = "servico pronto, PID 7";
const LOGS_EXEC = ["servico pronto, PID 1", "SIGTERM recebido: terminando as requisicoes em andamento...", "encerrado com elegancia"].join("\n");

export const entrypointCmdSinais: SceneDef = {
  title: "ENTRYPOINT, CMD, PID 1 e sinais",
  summary: "Acompanhe um docker stop: o SIGTERM vai ao PID 1, e se ele for um sh -c a JVM nunca o recebe; na forma exec, o shutdown hook roda e a saída é 143.",
  shell: "docker",
  goals: [
    { text: "Saber que o SIGTERM vai para o PID 1", step: 2 },
    { text: "Ver por que a forma shell termina em SIGKILL (137)", step: 5 },
    { text: "Usar a forma exec e deixar o shutdown hook rodar", step: 7 },
    { text: "Escrever entrypoint scripts com exec", step: 9 },
  ],
  steps: [
    // 1
    {
      kind: "contexto",
      nav: "Quem é o PID 1",
      title: "Com CMD em forma shell, o PID 1 é um sh",
      body: [
        "`CMD java -jar app.jar; echo \"api encerrada\"` (forma **shell**) é executado como `/bin/sh -c \"...\"`. O `sh` vira o **PID 1** do container, e a JVM é filha dele, com PID 7. (Com um único comando, alguns shells fazem `exec` implícito; o `;`, um `&&` ou um pipe garantem que o `sh` fique.)",
        "O `docker stop api` fala com o PID 1. É ele quem precisa tratar o sinal.",
      ],
      metrics: m15("sh -c", "-"),
      cmd: "docker stop api",
      terminal: { suggest: [CMDLINE], outputs: { [CMDLINE]: "/bin/sh -c java -jar app.jar; echo \"api encerrada\" " } },
      stage: seq([], { notes: [nota("pid1", 1, "sh -c 'java ...; echo'", "info")], laneState: { pid1: st("sh", "warn"), filho: st("java (PID 7)", "info") } }),
    },
    // 2
    {
      kind: "conceito",
      nav: "SIGTERM",
      title: "O docker stop envia SIGTERM ao PID 1",
      body: [
        "O `docker stop` manda **SIGTERM** ao PID 1 do container e inicia uma contagem de **10 segundos** (`-t` muda o prazo). É o pedido educado: a aplicação deveria fechar conexões e terminar o trabalho em andamento.",
        "Quem tem um *handler* para o SIGTERM, como a JVM com seus shutdown hooks, sai de forma ordenada. Mas o sinal foi entregue ao **sh**.",
      ],
      changes: ["+ SIGTERM para o PID 1"],
      metrics: m15("sh -c", "esperando"),
      stage: seq([A1], { laneState: { pid1: st("sh", "warn"), filho: st("java", "info") } }),
    },
    // 3
    {
      kind: "problema",
      nav: "O sh engole",
      title: "O sh não repassa o sinal à JVM",
      body: [
        "O `sh` não tem *handler* de SIGTERM e **não repassa** o sinal ao filho. Além disso, o PID 1 de um namespace não recebe a ação padrão dos sinais: ele simplesmente ignora o que não tratou.",
        "Resultado: a JVM nunca soube que devia terminar, e o shutdown hook que fecha o pool de conexões não vai rodar.",
      ],
      callout: { kind: "atencao", text: "Qualquer && ; ou pipe no CMD em forma shell mantém o sh como PID 1." },
      changes: ["sh ignora o SIGTERM", "a JVM não recebeu nada"],
      metrics: m15("sh -c", "sinal engolido", "warn"),
      stage: seq([A1, A2], { laneState: { pid1: st("ignorou", "bad"), filho: st("nunca soube", "warn") } }),
    },
    // 4
    {
      kind: "problema",
      nav: "10 s de espera",
      title: "O Docker espera os 10 segundos inteiros",
      body: [
        "Sem resposta, o `docker stop` espera o prazo todo. Em um deploy com 20 instâncias em sequência, são mais de **3 minutos** só aguardando processos que nunca iam reagir.",
        "No Kubernetes é o `terminationGracePeriodSeconds` (30 s por padrão) que se esgota, e o rollout fica lento do mesmo jeito.",
      ],
      changes: ["+ 10 s de espera"],
      metrics: m15("sh -c", "10 s e contando", "warn"),
      terminal: { suggest: [STOP], outputs: { [STOP]: STOP_SLOW } },
      stage: seq([A1, A2], { notes: [nota("cli", 6, "esperando o prazo...", "warn")], brackets: [{ fromAt: 1, toAt: 11, label: "10 s (padrão)" }], laneState: { pid1: st("ignorou", "bad"), filho: st("nunca soube", "warn") } }),
    },
    // 5
    {
      kind: "problema",
      nav: "SIGKILL",
      title: "Passado o prazo, vem o SIGKILL: exit 137",
      body: [
        "Esgotados os 10 s, o Docker envia **SIGKILL** ao PID 1. Esse sinal não pode ser tratado nem ignorado: o kernel encerra o processo, e com o PID 1 morto, o namespace inteiro (a JVM junto) é destruído.",
        "O container sai com **137** (128 + 9) e nenhum shutdown hook rodou. O log mostra só a linha de início: a JVM era o PID 7.",
      ],
      changes: ["+ SIGKILL", "container destruído", "exit 137"],
      metrics: m15("sh -c", "137 em 10 s", "bad"),
      terminal: { suggest: [EXIT, LOGS], outputs: { [EXIT]: "137", [LOGS]: LOGS_SHELL } },
      stage: seq([A1, A2, A4, A5, A6], { brackets: [{ fromAt: 1, toAt: 11, label: "10 s (padrão)" }], laneState: { pid1: st("morto (SIGKILL)", "bad"), filho: st("sem hook", "bad") } }),
    },
    // 6
    {
      kind: "solucao",
      nav: "Forma exec",
      title: "Na forma exec, a JVM é o PID 1",
      body: [
        "A **forma exec** é a lista JSON: `CMD [\"java\", \"-jar\", \"app.jar\"]`. O Docker executa o programa direto, **sem shell**, e a JVM vira o PID 1. O `docker stop` fala diretamente com ela.",
        "A JVM instala o handler do SIGTERM (os shutdown hooks) e, sendo o PID 1, ainda recebe o sinal normalmente.",
      ],
      changes: ["PID 1: sh → java", "SIGTERM chega à JVM"],
      cmd: 'CMD ["java", "-jar", "app.jar"]',
      metrics: m15("java", "SIGTERM entregue", "ok"),
      terminal: { suggest: [CMDLINE], outputs: { [CMDLINE]: "java /app/Servico.java " } },
      stage: seq([B1], { laneState: { pid1: st("java (PID 1)", "ok"), filho: st("não existe") } }),
    },
    // 7
    {
      kind: "conceito",
      nav: "Shutdown hook",
      title: "O shutdown hook roda e a aplicação encerra com calma",
      body: [
        "Ao receber o SIGTERM, a JVM executa os **shutdown hooks**: parar de aceitar requisições, esperar as em andamento, fechar o pool de conexões. No Spring Boot, `server.shutdown=graceful` faz isso.",
        "O prazo do hook precisa ser **menor** que o do `stop` (10 s) ou do Kubernetes (30 s); se estourar, vem o SIGKILL no meio.",
      ],
      changes: ["+ shutdown hook"],
      metrics: m15("java", "encerrando", "ok"),
      terminal: { suggest: [LOGS], outputs: { [LOGS]: LOGS_EXEC } },
      stage: seq([B1, B2], { laneState: { pid1: st("java (PID 1)", "ok"), filho: st("não existe") } }),
    },
    // 8
    {
      kind: "conceito",
      nav: "Exit 143",
      title: "Sai com 143, em cerca de um segundo",
      body: [
        "Terminados os hooks, a JVM sai com **143** (128 + 15, o sinal 15 é SIGTERM). O `docker stop` volta em cerca de 1 segundo, contra os 10 da forma shell.",
        "Ler o código de saída é um diagnóstico rápido: 143 é um desligamento educado; 137 é um SIGKILL (do timeout, do `docker kill` ou do OOM killer).",
      ],
      changes: ["+ exit 143", "stop em ≈ 1 s"],
      metrics: m15("java", "143 em ≈ 1 s", "ok"),
      terminal: { suggest: [STOP, EXIT], outputs: { [STOP]: STOP_FAST, [EXIT]: "143" } },
      stage: seq([B1, B2, B3], { brackets: [{ fromAt: 1, toAt: 7, label: "≈ 1 s" }], laneState: { pid1: st("saiu", "ok"), filho: st("não existe") } }),
    },
    // 9
    {
      kind: "tradeoff",
      nav: "Entrypoint script",
      title: "Script de entrypoint: termine com exec \"$@\"",
      body: [
        "Muitas imagens preparam algo antes de iniciar (permissões, configuração). O padrão é um script cujo **último comando** é `exec \"$@\"`: o shell é **substituído** pela JVM, no mesmo PID 1, e o sinal chega.",
        "Sem o `exec`, o script espera o filho e engole o sinal: volta o 137. E o `--init` (tini) resolve zumbis e o PID 1, mas **não** atravessa um `sh` no meio: a solução é a JVM ser o filho direto.",
      ],
      callout: { kind: "chave", text: "ENTRYPOINT em forma exec + script com exec \"$@\" = a aplicação recebe os sinais." },
      changes: ["entrypoint.sh executa exec \"$@\"", "o script vira a JVM, no mesmo PID 1"],
      metrics: m15("script → java", "143", "ok"),
      terminal: { suggest: [CMDLINE, STOP], outputs: { [CMDLINE]: "java /app/Servico.java ", [STOP]: STOP_FAST } },
      stage: seq([C1, C2, C3, C4], { laneState: { pid1: st("vira java", "ok"), filho: st("não existe") } }),
    },
    // 10
    {
      kind: "resumo",
      nav: "Resumo",
      title: "O sinal só chega se o PID 1 for a aplicação",
      body: [
        "`docker stop` = **SIGTERM** ao PID 1, espera 10 s, depois **SIGKILL**. Na forma shell, o `sh` é o PID 1 e engole o sinal: 10 s e exit 137. Na forma exec (ou com `exec \"$@\"`), o hook roda: ≈ 1 s e exit 143.",
        "Escreva `ENTRYPOINT`/`CMD` em lista, termine scripts com `exec \"$@\"`, trate o SIGTERM com um shutdown hook rápido e mantenha o prazo do framework abaixo do prazo do `stop`.",
      ],
      metrics: m15("java", "143 em ≈ 1 s", "ok"),
      terminal: { suggest: [STOP, EXIT], outputs: { [STOP]: STOP_FAST, [EXIT]: "143" } },
      stage: seq([B1, B2, B3], { brackets: [{ fromAt: 1, toAt: 7, label: "≈ 1 s" }], laneState: { pid1: st("saiu", "ok"), filho: st("não existe") } }),
    },
  ],
};

// =====================================================================================
// Cena 16: HEALTHCHECK (iso)
// =====================================================================================

type Q16 = {
  ctRes: string;
  ctStatus?: Status;
  ctBadge?: { text: string; tone: Tone4 };
  dkd?: boolean;
  orq?: boolean;
  usersStatus?: Status;
};

function e16(q: Q16): IsoEntity[] {
  const out: IsoEntity[] = [
    users("cli", ...at(0, -4), 3, "clientes", { status: q.usersStatus }),
    zone("host", ...at(0, 0), 7, 7, { label: "Host Linux", tone: "zinc" }),
    container("ct", ...at(q.dkd ? 2.5 : 0, 7), "api", { image: "loja/api:1.0", status: q.ctRes, age: "3 days" }, { parent: "host", status: q.ctStatus, badges: q.ctBadge ? [q.ctBadge] : undefined }),
  ];
  if (q.dkd) out.push(box("dkd", ...at(-3.5, 7), "ship", "dockerd", { parent: "host", size: "sm", tone: "arcane" }));
  if (q.orq) out.push(box("orq", ...at(10.5, 7), "cog", "Swarm / autoheal", { size: "md", tone: "rune", status: "new" }));
  return out;
}

const m16 = (a: string, b: string, tone?: Metric["tone"]): Metric[] => [
  { id: "a", label: "docker ps diz", value: a },
  { id: "b", label: "Clientes recebem", value: b, tone },
];

const PS_HEALTH = "docker ps --format '{{.Names}} {{.Status}}'";
const INSPECT_HEALTH = "docker inspect api --format '{{json .State.Health}}'";
const HEALTH_FAIL_OUT = '{"Status":"unhealthy","FailingStreak":3,"Log":[{"ExitCode":1,"Output":""},{"ExitCode":1,"Output":""},{"ExitCode":1,"Output":""}]}';
const HEALTH_OK_OUT = '{"Status":"healthy","FailingStreak":0,"Log":[{"ExitCode":0,"Output":""}]}';
const EVENTS = "docker events --filter event=health_status";
const EVENTS_OUT = ["2026-11-28T20:16:20.113 container health_status: healthy  (name=api)", "2026-11-28T20:16:38.027 container health_status: unhealthy  (name=api)"].join("\n");
const RESTART = "docker restart api";

export const healthcheckDockerignore: SceneDef = {
  title: "HEALTHCHECK: o container está Up, mas atende?",
  summary: "Veja a diferença entre processo vivo e aplicação saudável, os estados starting, healthy e unhealthy, e por que o Docker sozinho não reinicia um container doente.",
  shell: "docker",
  goals: [
    { text: "Ver que Up não significa saudável", step: 2 },
    { text: "Entender os estados do HEALTHCHECK", step: 5 },
    { text: "Saber que o Docker não reinicia um container unhealthy", step: 7 },
    { text: "Ligar o estado a quem age sobre ele", step: 8 },
  ],
  steps: [
    // 1
    {
      kind: "contexto",
      nav: "Tudo normal",
      title: "A API responde e o docker ps mostra Up",
      body: [
        "A `api` roda há três dias e atende os clientes. O `docker ps` mostra `Up 3 days`, que quer dizer uma única coisa: o processo principal existe.",
        "É o que o Docker sabe sem ajuda. Se a aplicação está **atendendo** bem ou mal, ele não tem como saber.",
      ],
      metrics: m16("Up 3 days", "200 OK", "ok"),
      terminal: { suggest: [PS_HEALTH], outputs: { [PS_HEALTH]: "api Up 3 days" } },
      focus: ["cli", "ct"],
      stage: { mode: "iso", entities: e16({ ctRes: "Up 3 days", ctStatus: "ok" }), flows: [flow("cli", "ct", 2)] },
    },
    // 2
    {
      kind: "problema",
      nav: "Up, mas travada",
      title: "O pool de conexões trava e continua Up",
      body: [
        "Uma queda de rede deixa o pool de conexões com o banco travado. A JVM está viva, não há exceção que derrube o processo, e os clientes recebem **503**.",
        "Para o Docker, o container continua perfeito: `Up 3 days`. É o buraco entre *processo vivo* e *aplicação saudável*.",
      ],
      callout: { kind: "atencao", text: "Up só diz que o PID 1 existe." },
      changes: ["pool travado", "clientes recebem 503"],
      metrics: m16("Up 3 days", "503", "bad"),
      terminal: { suggest: [PS_HEALTH], outputs: { [PS_HEALTH]: "api Up 3 days" } },
      focus: ["cli", "ct"],
      stage: { mode: "iso", entities: e16({ ctRes: "Up 3 days", ctStatus: "bad", ctBadge: { text: "pool travado", tone: "bad" }, usersStatus: "bad" }), flows: [flow("cli", "ct", 2, { kind: "bad" })] },
    },
    // 3
    {
      kind: "conceito",
      nav: "HEALTHCHECK",
      title: "O HEALTHCHECK executa um comando dentro do container",
      body: [
        "Com `HEALTHCHECK CMD`, o dockerd roda um comando **dentro do container** em intervalos regulares. O **código de saída** decide: `0` é saudável, `1` não saudável. Em uma imagem Java sem `curl`, o comando pode ser uma pequena sonda em Java.",
        "As opções: `--interval` (padrão 30 s), `--timeout` (30 s), `--start-period` (0 s) e `--retries` (3).",
      ],
      changes: ["+ dockerd executa a sonda"],
      cmd: 'HEALTHCHECK --interval=3s --retries=2 CMD ["java","-cp","/app","Sonda","http://localhost:8080/saude"]',
      metrics: m16("Up 3 days", "503", "bad"),
      terminal: { suggest: [INSPECT_HEALTH], outputs: { [INSPECT_HEALTH]: HEALTH_FAIL_OUT } },
      focus: ["dkd", "ct"],
      stage: { mode: "iso", entities: e16({ ctRes: "Up 3 days", ctStatus: "warn", dkd: true, usersStatus: "bad" }), flows: [flow("dkd", "ct", 2, { kind: "hc", label: "sonda" })] },
    },
    // 4
    {
      kind: "conceito",
      nav: "starting",
      title: "starting: a carência da JVM",
      body: [
        "Um container novo nasce `starting`. Falhas durante o `--start-period` **não contam**: uma JVM com Spring leva de 10 a 40 s para subir, e sem carência o container viraria `unhealthy` antes de ficar pronto.",
        "O estado muda para `healthy` no primeiro sucesso.",
      ],
      changes: ["container novo: health: starting"],
      metrics: m16("Up 6 seconds (health: starting)", "ainda subindo", "warn"),
      terminal: { suggest: [PS_HEALTH], outputs: { [PS_HEALTH]: "api Up 6 seconds (health: starting)" } },
      focus: ["dkd", "ct"],
      stage: { mode: "iso", entities: e16({ ctRes: "Up 6 seconds (health: starting)", ctStatus: "warn", ctBadge: { text: "starting", tone: "warn" }, dkd: true }), flows: [flow("dkd", "ct", 1, { kind: "hc", label: "sonda" })] },
    },
    // 5
    {
      kind: "conceito",
      nav: "healthy",
      title: "healthy: a sonda passou",
      body: [
        "Quando o `/saude` devolve 200 (a sonda sai com 0), o estado vira **healthy**. O `docker ps` mostra `Up 15 seconds (healthy)` e o dockerd emite o evento `health_status`.",
        "Teste a **capacidade de atender**, por exemplo uma consulta curta ao pool com timeout, e não só se a porta está aberta.",
      ],
      changes: ["health: starting → healthy"],
      metrics: m16("Up 15 seconds (healthy)", "200 OK", "ok"),
      terminal: { suggest: [PS_HEALTH, INSPECT_HEALTH], outputs: { [PS_HEALTH]: "api Up 15 seconds (healthy)", [INSPECT_HEALTH]: HEALTH_OK_OUT } },
      focus: ["dkd", "ct"],
      stage: { mode: "iso", entities: e16({ ctRes: "Up 15 seconds (healthy)", ctStatus: "ok", ctBadge: { text: "healthy", tone: "ok" }, dkd: true }), flows: [flow("dkd", "ct", 1, { kind: "hc", label: "sonda" }), flow("cli", "ct", 2)] },
    },
    // 6
    {
      kind: "problema",
      nav: "unhealthy",
      title: "unhealthy: três falhas seguidas",
      body: [
        "Com o pool travado, a sonda falha. Depois de `--retries` falhas consecutivas, o estado vira **unhealthy**: `Up 24 seconds (unhealthy)`. O `docker inspect` mostra o `FailingStreak` e o log dos últimos testes.",
        "Um `retries` de 3 evita que uma pausa de GC marque o container como doente à toa.",
      ],
      changes: ["health: healthy → unhealthy"],
      metrics: m16("Up 24 seconds (unhealthy)", "503", "bad"),
      terminal: { suggest: [PS_HEALTH, INSPECT_HEALTH, EVENTS], outputs: { [PS_HEALTH]: "api Up 24 seconds (unhealthy)", [INSPECT_HEALTH]: HEALTH_FAIL_OUT, [EVENTS]: EVENTS_OUT } },
      focus: ["dkd", "ct"],
      stage: { mode: "iso", entities: e16({ ctRes: "Up 24 seconds (unhealthy)", ctStatus: "bad", ctBadge: { text: "unhealthy", tone: "bad" }, dkd: true, usersStatus: "bad" }), flows: [flow("dkd", "ct", 1, { kind: "bad", label: "falhou" }), flow("cli", "ct", 2, { kind: "bad" })] },
    },
    // 7
    {
      kind: "problema",
      nav: "Ninguém age",
      title: "O Docker não reinicia o container unhealthy",
      body: [
        "O estado é **informação**: o container continua `running`, recebe tráfego e os clientes continuam com 503. Nem `restart: always` reage ao `unhealthy`, porque política de restart só olha para o processo que **termina**.",
        "O Kubernetes ignora o `HEALTHCHECK` da imagem e usa as próprias probes (liveness e readiness).",
      ],
      callout: { kind: "atencao", text: "Sem alguém que leia o estado, o HEALTHCHECK só enfeita o docker ps." },
      changes: ["container segue running, com 503"],
      metrics: m16("Up 5 minutes (unhealthy)", "503", "bad"),
      terminal: { suggest: [PS_HEALTH, "docker inspect api --format '{{.State.Status}} {{.State.Health.Status}}'"], outputs: { [PS_HEALTH]: "api Up 5 minutes (unhealthy)", "docker inspect api --format '{{.State.Status}} {{.State.Health.Status}}'": "running unhealthy" } },
      focus: ["ct", "cli"],
      stage: { mode: "iso", entities: e16({ ctRes: "Up 5 minutes (unhealthy)", ctStatus: "bad", ctBadge: { text: "unhealthy", tone: "bad" }, dkd: true, usersStatus: "bad" }), flows: [flow("cli", "ct", 3, { kind: "bad" })] },
    },
    // 8
    {
      kind: "solucao",
      nav: "Quem consome",
      title: "Alguém precisa ler o estado e agir",
      body: [
        "Quem usa o `health_status`: o **Swarm** (substitui a tarefa), o **Compose** com `depends_on: condition: service_healthy` (aula 22), proxies que tiram o backend da rotação e ferramentas de *autoheal* que executam `docker restart`.",
        "Em Docker puro, o reinício automático é um acessório que você monta: observar o evento e agir. A aplicação volta `starting` e depois `healthy`.",
      ],
      changes: ["+ Swarm / autoheal lê o health_status", "api reiniciada: starting"],
      cmd: RESTART,
      metrics: m16("Up 2 seconds (health: starting)", "200 OK", "ok"),
      terminal: { suggest: [EVENTS, RESTART], outputs: { [EVENTS]: EVENTS_OUT, [RESTART]: "api" } },
      focus: ["orq", "ct"],
      stage: {
        mode: "iso",
        entities: e16({ ctRes: "Up 2 seconds (health: starting)", ctStatus: "new", ctBadge: { text: "starting", tone: "warn" }, dkd: true, orq: true }),
        links: [link("orq", "dkd", { style: "dashed" })],
        flows: [flow("orq", "ct", 2, { kind: "hc", label: "restart" })],
      },
    },
    // 9
    {
      kind: "resumo",
      nav: "Resumo",
      title: "Up é processo; healthy é aplicação",
      body: [
        "O `HEALTHCHECK` roda um comando em intervalos e dá os estados `starting`, `healthy` e `unhealthy`. Defina o `--start-period` pelo tempo real de subida e teste o que a aplicação **precisa** para atender.",
        "O Docker, sozinho, não age sobre `unhealthy`: o estado alimenta o Swarm, o Compose e as ferramentas que reiniciam. E o `.dockerignore`, o par desta aula, mantém o contexto pequeno e os segredos fora do build.",
      ],
      metrics: m16("Up 20 seconds (healthy)", "200 OK", "ok"),
      terminal: { suggest: [PS_HEALTH], outputs: { [PS_HEALTH]: "api Up 20 seconds (healthy)" } },
      focus: ["ct", "orq"],
      stage: { mode: "iso", entities: e16({ ctRes: "Up 20 seconds (healthy)", ctStatus: "ok", ctBadge: { text: "healthy", tone: "ok" }, dkd: true, orq: true }), flows: [flow("cli", "ct", 2)] },
    },
  ],
};

// =====================================================================================
// Cena 18: tags, digests e registry (iso)
// =====================================================================================

type Q18 = {
  i2?: boolean;
  i1Muted?: boolean;
  tag10?: "i1" | "i2";
  latest?: boolean;
  prod?: boolean;
  nodes: { id: string; digest: "a1b2" | "c3d4"; status?: Status; label?: string }[];
  bot?: boolean;
};

function e18(q: Q18): IsoEntity[] {
  const out: IsoEntity[] = [
    zone("reg", ...at(0, 0), 7, 9, { label: "registry", tone: "sky" }),
    box("i1", ...at(-2.5, 11), "layers", "imagem A", { parent: "reg", size: "sm", tone: "rune", status: q.i1Muted ? "muted" : undefined, badges: [{ text: "sha256:a1b2…", tone: "info" }] }),
  ];
  if (q.i2) out.push(box("i2", ...at(2.5, 11), "layers", "imagem B", { parent: "reg", size: "sm", tone: "ember", status: "new", badges: [{ text: "sha256:c3d4…", tone: "info" }] }));
  out.push(box("t10", ...at(-2, 3), "list", "tag 1.0", { parent: "reg", size: "sm", tone: "sky" }));
  if (q.latest) out.push(box("tl", ...at(2, 3), "list", "tag latest", { parent: "reg", size: "sm", tone: "sky" }));
  if (q.prod) out.push(box("tp", ...at(2, 3), "list", "tag prod", { parent: "reg", size: "sm", tone: "violet", status: "new" }));
  for (const [i, n] of q.nodes.entries()) {
    out.push(
      box(n.id, ...at(-9 + i * 6, 23), "server", n.label ?? n.id, {
        size: "sm",
        tone: n.digest === "a1b2" ? "rune" : "ember",
        status: n.status,
        badges: [{ text: n.digest === "a1b2" ? "roda A" : "roda B", tone: n.status === "bad" ? "bad" : "info" }],
      }),
    );
  }
  if (q.bot) out.push(box("bot", ...at(10, 8), "git-branch", "Renovate", { size: "sm", tone: "violet", status: "new" }));
  return out;
}

const m18 = (a: string, b: string, tone?: Metric["tone"]): Metric[] => [
  { id: "a", label: "Versões em produção", value: a, tone },
  { id: "b", label: "Referência usada", value: b },
];

const IMAGES_DIG = "docker images --digests loja/api";
const IMAGES_DIG_1 = ["REPOSITORY   TAG   DIGEST                                                                    IMAGE ID       SIZE", "loja/api     1.0   sha256:a1b2f3c4d5e6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2   3e5b040eff53   191MB"].join("\n");
const PUSH_B = "docker push registry.exemplo.com/loja/api:1.0";
const PUSH_B_OUT = ["1.0: digest: sha256:c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2c3d4 size: 1570"].join("\n");
const PULL_TAG = "docker pull registry.exemplo.com/loja/api:1.0";
const PULL_TAG_OUT = ["1.0: Pulling from loja/api", "Digest: sha256:c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2c3d4", "Status: Downloaded newer image for registry.exemplo.com/loja/api:1.0"].join("\n");
const PULL_DIG = "docker pull registry.exemplo.com/loja/api@sha256:a1b2f3c4d5e6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2";
const PULL_DIG_OUT = ["registry.exemplo.com/loja/api@sha256:a1b2f3c4d5e6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2: Pulling from loja/api", "Status: Downloaded newer image for registry.exemplo.com/loja/api@sha256:a1b2f3c4d5e6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2"].join("\n");
const RETAG = "docker buildx imagetools create -t registry.exemplo.com/loja/api:prod registry.exemplo.com/loja/api:3f9c1a2";
const IMAGETOOLS = "docker buildx imagetools inspect registry.exemplo.com/loja/api:prod";
const IMAGETOOLS_OUT = ["Name:      registry.exemplo.com/loja/api:prod", "MediaType: application/vnd.oci.image.index.v1+json", "Digest:    sha256:a1b2f3c4d5e6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2"].join("\n");

export const tagsDigestsRegistry: SceneDef = {
  title: "Tags, digests e distribuição",
  summary: "Veja uma tag ser reapontada debaixo de você, o digest que não muda, e como promover uma imagem sem reconstruí-la.",
  shell: "docker",
  goals: [
    { text: "Entender a tag como um ponteiro mutável", step: 2 },
    { text: "Ver dois nós rodando versões diferentes da mesma tag", step: 4 },
    { text: "Fixar por digest", step: 6 },
    { text: "Promover sem reconstruir", step: 8 },
  ],
  steps: [
    // 1
    {
      kind: "contexto",
      nav: "Três nós",
      title: "Três nós rodam loja/api:1.0",
      body: [
        "Os três nós do cluster rodam `loja/api:1.0`. Todos baixaram essa tag do registry na quinta-feira e, olhando o `docker ps`, estão iguais.",
        "O que cada nó guardou, na verdade, não é a tag: é o conteúdo para o qual ela apontava naquele momento.",
      ],
      metrics: m18("1", "tag 1.0"),
      terminal: { suggest: [IMAGES_DIG], outputs: { [IMAGES_DIG]: IMAGES_DIG_1 } },
      stage: { mode: "iso", entities: e18({ tag10: "i1", nodes: [{ id: "n1", digest: "a1b2" }, { id: "n2", digest: "a1b2" }, { id: "n3", digest: "a1b2" }] }), links: [link("t10", "i1")] },
    },
    // 2
    {
      kind: "conceito",
      nav: "Tag é ponteiro",
      title: "A tag é um ponteiro; o digest é o conteúdo",
      body: [
        "No registry, a imagem é um **manifesto** (JSON com as camadas), identificado pelo **digest**: o SHA-256 dele. Mudar qualquer byte gera outro digest.",
        "A **tag** é só uma entrada na tabela do repositório que aponta para um digest. Quem tem permissão de `push` pode apontá-la para outro, a qualquer hora.",
      ],
      callout: { kind: "chave", text: "Digest = identidade do conteúdo (imutável). Tag = apelido (mutável)." },
      metrics: m18("1", "tag 1.0 → a1b2"),
      stage: { mode: "iso", entities: e18({ tag10: "i1", nodes: [{ id: "n1", digest: "a1b2" }, { id: "n2", digest: "a1b2" }, { id: "n3", digest: "a1b2" }] }), links: [link("t10", "i1"), link("n1", "reg", { style: "dashed" })] },
    },
    // 3
    {
      kind: "problema",
      nav: "Reenvio da tag",
      title: "Alguém reenvia a tag 1.0 com uma correção",
      body: [
        "Na sexta, uma correção é publicada com a **mesma tag**: o `docker push` troca o ponteiro de `1.0` para a imagem B. A imagem A fica sem nome (`<none>`), mas continua existindo.",
        "Os três nós em execução não sabem de nada: seguem com a A. Nada no `docker ps` indica a troca.",
      ],
      changes: ["+ imagem B (c3d4)", "tag 1.0 passa a apontar para B"],
      cmd: PUSH_B,
      metrics: m18("1 (por enquanto)", "tag 1.0 → c3d4", "warn"),
      terminal: { suggest: [PUSH_B], outputs: { [PUSH_B]: PUSH_B_OUT } },
      stage: { mode: "iso", entities: e18({ i2: true, i1Muted: true, tag10: "i2", nodes: [{ id: "n1", digest: "a1b2" }, { id: "n2", digest: "a1b2" }, { id: "n3", digest: "a1b2" }] }), links: [link("t10", "i2")] },
    },
    // 4
    {
      kind: "problema",
      nav: "Nó novo",
      title: "O autoscaler cria um nó e ele baixa a imagem B",
      body: [
        "O quarto nó faz `docker pull loja/api:1.0` e recebe a **B**. Agora o cluster tem duas versões do \"mesmo\" 1.0 em produção, o bug aparece em um quarto dos pedidos, e a tag é idêntica nos quatro.",
        "A reprodutibilidade se foi, e para descobrir a causa é preciso comparar digests.",
      ],
      callout: { kind: "atencao", text: "Uma tag de versão reenviada é o jeito mais comum de ter duas versões em produção." },
      changes: ["+ nó n4 roda B", "dois digests para a mesma tag"],
      cmd: PULL_TAG,
      metrics: m18("2", "tag 1.0 → a1b2 e c3d4", "bad"),
      terminal: { suggest: [PULL_TAG], outputs: { [PULL_TAG]: PULL_TAG_OUT } },
      stage: {
        mode: "iso",
        entities: e18({ i2: true, i1Muted: true, tag10: "i2", nodes: [{ id: "n1", digest: "a1b2" }, { id: "n2", digest: "a1b2" }, { id: "n3", digest: "a1b2" }, { id: "n4", digest: "c3d4", status: "bad" }] }),
        links: [link("t10", "i2")],
        flows: [flow("i2", "n4", 2, { kind: "bad", label: "pull 1.0" })],
      },
    },
    // 5
    {
      kind: "conceito",
      nav: "latest",
      title: "latest é só um nome padrão",
      body: [
        "Sem tag, o Docker usa `latest`. Não é a imagem \"mais recente\": é o que alguém marcou por último com esse nome, ou nada. Um nó que já tem a `latest` em cache não a baixa de novo, e um nó novo baixa a atual.",
        "Por isso `latest` não entra em deploy. A mesma ideia vale para as bases: `FROM eclipse-temurin:21-jre` hoje e daqui a dois meses são imagens diferentes.",
      ],
      changes: ["+ tag latest → B"],
      metrics: m18("2", "tag latest → c3d4", "warn"),
      stage: { mode: "iso", entities: e18({ i2: true, i1Muted: true, tag10: "i2", latest: true, nodes: [{ id: "n1", digest: "a1b2" }, { id: "n2", digest: "a1b2" }, { id: "n3", digest: "a1b2" }, { id: "n4", digest: "c3d4", status: "warn" }] }), links: [link("t10", "i2"), link("tl", "i2")] },
    },
    // 6
    {
      kind: "solucao",
      nav: "Fixar o digest",
      title: "Referencie a imagem por digest",
      body: [
        "Com `loja/api@sha256:a1b2…`, o pull pede **aquele conteúdo**, e o registry não pode entregar outro. O nó novo roda a A, igual aos demais, não importa para onde a tag aponte.",
        "Quando há tag **e** digest (`loja/api:1.0@sha256:...`), o Docker usa o digest e ignora a tag. O digest se obtém no `docker push`, em `docker images --digests` ou em `docker buildx imagetools inspect`.",
      ],
      changes: ["n4 baixa por digest: A", "cluster volta a uma versão"],
      cmd: PULL_DIG,
      metrics: m18("1", "@sha256:a1b2…", "ok"),
      terminal: { suggest: [PULL_DIG, IMAGES_DIG], outputs: { [PULL_DIG]: PULL_DIG_OUT, [IMAGES_DIG]: IMAGES_DIG_1 } },
      stage: {
        mode: "iso",
        entities: e18({ i2: true, tag10: "i2", latest: true, nodes: [{ id: "n1", digest: "a1b2" }, { id: "n2", digest: "a1b2" }, { id: "n3", digest: "a1b2" }, { id: "n4", digest: "a1b2", status: "new" }] }),
        links: [link("t10", "i2"), link("tl", "i2")],
        flows: [flow("i1", "n4", 2, { kind: "data", label: "@a1b2" })],
      },
    },
    // 7
    {
      kind: "tradeoff",
      nav: "Fixar e esquecer",
      title: "Fixar o digest tem um custo: ele não se atualiza sozinho",
      body: [
        "Um digest nunca atualizado é um passivo: a base fixada não recebe os patches de segurança. A prática é fixar e deixar o **Renovate** ou o Dependabot abrir um pull request quando o digest da base mudar, com revisão e teste no meio.",
        "Em multiplataforma, fixe o digest do **índice** (que tem amd64 e arm64), e não o de uma arquitetura só, senão o build do Mac e o do CI divergem.",
      ],
      changes: ["+ Renovate propõe novo digest por PR"],
      metrics: m18("1", "digest + revisão", "ok"),
      stage: {
        mode: "iso",
        entities: e18({ i2: true, tag10: "i2", nodes: [{ id: "n1", digest: "a1b2" }, { id: "n2", digest: "a1b2" }, { id: "n3", digest: "a1b2" }, { id: "n4", digest: "a1b2" }], bot: true }),
        links: [link("t10", "i2"), link("bot", "i2", { style: "dashed", label: "novo digest" })],
      },
    },
    // 8
    {
      kind: "solucao",
      nav: "Promover",
      title: "Promova sem reconstruir: a mesma imagem ganha outra tag",
      body: [
        "A imagem testada em staging é a que vai para produção. Em vez de reconstruir, dê a ela mais uma tag: `docker buildx imagetools create -t loja/api:prod loja/api:3f9c1a2`. As duas tags apontam para o **mesmo digest**.",
        "Reconstruir \"a mesma versão\" produz outra imagem. Onde o registry permite (o ECR, por exemplo), torne as tags de versão **imutáveis**, e um reenvio da `1.0` passa a ser um erro.",
      ],
      callout: { kind: "bom-saber", text: "Tag por commit (3f9c1a2) rastreia a imagem até o código." },
      changes: ["+ tag prod → imagem A", "mesmo digest, sem rebuild"],
      cmd: RETAG,
      metrics: m18("1", "prod → a1b2", "ok"),
      terminal: { suggest: [RETAG, IMAGETOOLS], outputs: { [RETAG]: "", [IMAGETOOLS]: IMAGETOOLS_OUT } },
      stage: {
        mode: "iso",
        entities: e18({ tag10: "i1", prod: true, nodes: [{ id: "n1", digest: "a1b2" }, { id: "n2", digest: "a1b2" }, { id: "n3", digest: "a1b2" }] }),
        links: [link("t10", "i1"), link("tp", "i1")],
      },
    },
    // 9
    {
      kind: "resumo",
      nav: "Resumo",
      title: "Tag para humanos, digest para máquinas",
      body: [
        "**Tag** é um ponteiro mutável (e `latest` é só um nome padrão); **digest** é a identidade do conteúdo. Deploy reprodutível usa digest, ou tags de versão imutáveis.",
        "Promova movendo tags sobre o mesmo digest, fixe as bases e deixe uma ferramenta propor atualizações. Fixar não é congelar para sempre.",
      ],
      metrics: m18("1", "digest", "ok"),
      terminal: { suggest: [IMAGES_DIG], outputs: { [IMAGES_DIG]: IMAGES_DIG_1 } },
      stage: {
        mode: "iso",
        entities: e18({ tag10: "i1", prod: true, nodes: [{ id: "n1", digest: "a1b2" }, { id: "n2", digest: "a1b2" }, { id: "n3", digest: "a1b2" }, { id: "n4", digest: "a1b2" }] }),
        links: [link("t10", "i1"), link("tp", "i1")],
      },
    },
  ],
};
