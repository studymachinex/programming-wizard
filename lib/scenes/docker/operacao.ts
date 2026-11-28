/**
 * Cenas do módulo "Operação de containers" da trilha Docker (sequência).
 * restartPoliciesEEventos: sequência, shell docker (restart-policies-e-eventos).
 * dockerApiComJava: sequência, shell docker (docker-api-com-java).
 */
import type { Metric, SceneDef, SceneStep, SeqLane, SeqMessage, SeqNote } from "../types";

type Tone4 = "ok" | "warn" | "bad" | "info";

const msg = (id: string, from: string, to: string, at: number, label: string, o: Partial<SeqMessage> = {}): SeqMessage => ({ id, from, to, at, label, ...o });
const nota = (lane: string, at: number, text: string, tone: Tone4 = "info"): SeqNote => ({ lane, at, text, tone });
const st = (text: string, tone?: Tone4) => ({ text, tone });

type SeqStage = Extract<SceneStep["stage"], { mode: "sequence" }>;
const seq = (lanes: SeqLane[], messages: SeqMessage[], o: Partial<SeqStage> = {}): SceneStep["stage"] => ({ mode: "sequence", lanes, messages, ...o });

// =====================================================================================
// Cena 19: restart policies e eventos
// =====================================================================================

const LANES19: SeqLane[] = [
  { id: "host", label: "host / você", icon: "terminal", tone: "mana" },
  { id: "dkd", label: "dockerd", icon: "ship", tone: "arcane" },
  { id: "ct", label: "container", icon: "container", tone: "violet" },
  { id: "ct2", label: "outro container", icon: "container", tone: "sky" },
];
const s19 = (messages: SeqMessage[], o: Partial<SeqStage> = {}) => seq(LANES19, messages, o);

// parte A: on-failure:3 com um comando que sai com 1 na hora
const M0 = msg("m0", "host", "dkd", 0, "docker run --restart on-failure:3", { detail: "sh -c 'exit 1'", tone: "ctrl" });
const M1 = msg("m1", "dkd", "ct", 3, "start", { tone: "ok" });
const M2 = msg("m2", "ct", "dkd", 5, "die · exitCode=1", { tone: "bad" });
const M3 = msg("m3", "dkd", "dkd", 7, "espera 100 ms", { tone: "ctrl" });
const M4 = msg("m4", "dkd", "ct", 9, "start (reinício 1)", { tone: "ok" });
const M5 = msg("m5", "ct", "dkd", 11, "die · exitCode=1", { tone: "bad" });
const M6 = msg("m6", "dkd", "dkd", 13, "espera 200 ms", { tone: "ctrl" });
const M7 = msg("m7", "dkd", "ct", 15, "start (reinício 2)", { tone: "ok" });
const M8 = msg("m8", "ct", "dkd", 17, "die · exitCode=1", { tone: "bad" });
const M9 = msg("m9", "dkd", "dkd", 19, "espera 400 ms", { tone: "ctrl" });
const M10 = msg("m10", "dkd", "ct", 21, "start (reinício 3)", { tone: "ok" });
const M11 = msg("m11", "ct", "dkd", 23, "die · exitCode=1", { tone: "bad" });
const M12 = msg("m12", "dkd", "host", 25, "limite atingido: Exited (1)", { detail: "RestartCount=3", tone: "bad" });

// parte B: o container fica estável
const B0 = msg("b0", "dkd", "ct", 0, "start", { tone: "ok" });
const B1 = msg("b1", "ct", "ct", 3, "roda 10 s ou mais", { detail: "execDuration=11", tone: "data" });
const B2 = msg("b2", "ct", "dkd", 6, "die · exitCode=1", { tone: "bad" });
const B3 = msg("b3", "dkd", "dkd", 8, "espera 100 ms (zerou)", { tone: "ok" });
const B4 = msg("b4", "dkd", "ct", 10, "start (próximo reinício)", { tone: "ok" });

// parte C: docker stop e reboot, com always (ct) e unless-stopped (ct2)
const C0 = msg("c0", "host", "dkd", 0, "docker stop web job", { tone: "ctrl" });
const C1 = msg("c1", "dkd", "ct", 2, "SIGTERM → exit 143", { tone: "ctrl" });
const C2 = msg("c2", "dkd", "ct2", 4, "SIGTERM → exit 143", { tone: "ctrl" });
const C3 = msg("c3", "dkd", "dkd", 6, "políticas ignoradas: parados à mão", { tone: "bad" });
const C4 = msg("c4", "host", "dkd", 9, "reboot: o daemon reinicia", { tone: "ctrl" });
const C5 = msg("c5", "dkd", "ct", 11, "always: start", { tone: "ok" });
const C6 = msg("c6", "dkd", "ct2", 13, "unless-stopped: não inicia", { tone: "bad", lost: true });

const m19 = (a: string, b: string, tone?: Metric["tone"]): Metric[] => [
  { id: "a", label: "Container", value: a, tone },
  { id: "b", label: "Próxima espera", value: b },
];

const COUNT = "docker inspect web -f 'status={{.State.Status}} exit={{.State.ExitCode}} restarts={{.RestartCount}}'";
const EVENTS19 = "docker events --filter container=web --filter event=die --filter event=start";
const EVENTS19_OUT = [
  "2026-11-28T20:48:13 container start <id> (image=alpine:3, name=web)",
  "2026-11-28T20:48:14 container die   <id> (execDuration=0, exitCode=1, image=alpine:3, name=web)",
  "2026-11-28T20:48:14 container start <id> (image=alpine:3, name=web)",
  "2026-11-28T20:48:14 container die   <id> (execDuration=0, exitCode=1, image=alpine:3, name=web)",
].join("\n");
const PS19 = "docker ps -a --format '{{.Names}} {{.Status}}'";

export const restartPoliciesEEventos: SceneDef = {
  title: "Restart policies e eventos",
  summary: "Acompanhe um container que falha: o backoff dobrando de 100 ms em diante, o limite do on-failure, o reset depois de 10 s e o que always e unless-stopped fazem depois de um stop e de um reboot.",
  shell: "docker",
  goals: [
    { text: "Ver a espera dobrando (100, 200, 400 ms)", step: 4 },
    { text: "Entender o limite do on-failure:N", step: 5 },
    { text: "Saber quando o backoff zera (10 s rodando)", step: 6 },
    { text: "Distinguir always de unless-stopped depois do reboot", step: 8 },
  ],
  steps: [
    // 1
    {
      kind: "contexto",
      nav: "A política",
      title: "A política diz ao daemon o que fazer quando o processo termina",
      body: [
        "Com `--restart`, o dockerd passa a supervisionar o container: quando o processo termina, ele decide, pela política, se o **reinicia**. As quatro: `no` (padrão), `on-failure[:N]`, `always` e `unless-stopped`.",
        "O container desta cena sai com código 1 imediatamente, para mostrarmos o que o daemon faz. Política: `on-failure:3`.",
      ],
      metrics: m19("web (on-failure:3)", "-"),
      cmd: "docker run -d --name web --restart on-failure:3 alpine sh -c 'exit 1'",
      stage: s19([M0], { laneState: { ct: st("web", "info") } }),
    },
    // 2
    {
      kind: "conceito",
      nav: "Primeira falha",
      title: "O processo sai com 1: o daemon registra um die",
      body: [
        "O container inicia (evento `start`) e termina logo (evento `die`, com `exitCode=1` e `execDuration=0`, as duas informações que o evento traz). Como o código é diferente de 0 e o limite não foi atingido, a política pede um reinício.",
        "Com `on-failure`, um código 0 não reiniciaria: terminar bem não é falha.",
      ],
      changes: ["+ start", "+ die exitCode=1"],
      metrics: m19("Exited (1)", "100 ms"),
      terminal: { suggest: [EVENTS19], outputs: { [EVENTS19]: EVENTS19_OUT.split("\n").slice(0, 2).join("\n") } },
      stage: s19([M0, M1, M2], { laneState: { ct: st("saiu (1)", "bad") } }),
    },
    // 3
    {
      kind: "conceito",
      nav: "100 ms",
      title: "O daemon espera 100 ms e reinicia",
      body: [
        "O daemon **não** reinicia na hora: ele espera antes, e a primeira espera é de **100 ms**. Passado o prazo, vem o `start` do reinício 1, e o `RestartCount` do container vai a 1.",
        "A espera existe para que um processo que cai instantaneamente não consuma a CPU do nó em um laço apertado.",
      ],
      changes: ["+ espera 100 ms", "+ start (reinício 1)"],
      metrics: m19("restarting", "200 ms"),
      terminal: { suggest: [COUNT], outputs: { [COUNT]: "status=restarting exit=1 restarts=1" } },
      stage: s19([M0, M1, M2, M3, M4, M5], { laneState: { ct: st("reinício 1", "warn") } }),
    },
    // 4
    {
      kind: "conceito",
      nav: "A espera dobra",
      title: "A cada falha seguida, a espera dobra",
      body: [
        "Falhou de novo logo depois de iniciar: a espera passa a **200 ms**, depois **400 ms**, e assim por diante até um **teto de 1 minuto**. Nos meus testes, os intervalos medidos entre o `die` e o `start` seguinte foram de 0,15 s, 0,2 s, 0,4 s, 0,8 s e 1,6 s.",
        "Depois de uns dez reinícios, o container é tentado só uma vez por minuto. É assim que um *crash loop* não derruba o nó.",
      ],
      callout: { kind: "chave", text: "100 ms, 200, 400, 800, ... até 60 s. A espera só dobra se a execução durou menos de 10 s." },
      changes: ["+ espera 200 ms", "+ start (reinício 2)"],
      metrics: m19("restarting", "400 ms"),
      terminal: { suggest: [COUNT], outputs: { [COUNT]: "status=restarting exit=1 restarts=2" } },
      stage: s19([M0, M1, M2, M3, M4, M5, M6, M7, M8], { laneState: { ct: st("reinício 2", "warn") } }),
    },
    // 5
    {
      kind: "problema",
      nav: "O limite",
      title: "No terceiro reinício, o on-failure:3 desiste",
      body: [
        "`on-failure:3` permite **três reinícios**: quatro execuções no total. Na quarta falha o daemon desiste, e o container fica `Exited (1)` com `RestartCount=3`. A contagem é **acumulada**: não importa se as execuções foram longas.",
        "Um erro permanente não vira laço infinito, e quem monitora o `RestartCount` ou o evento `die` percebe o problema.",
      ],
      callout: { kind: "atencao", text: "`always` e `unless-stopped` não têm limite: sem alguém olhando, o laço dura para sempre." },
      changes: ["+ start (reinício 3)", "limite atingido: container fica parado"],
      metrics: m19("Exited (1)", "-", "bad"),
      terminal: { suggest: [COUNT, PS19, EVENTS19], outputs: { [COUNT]: "status=exited exit=1 restarts=3", [PS19]: "web Exited (1) 12 seconds ago", [EVENTS19]: EVENTS19_OUT } },
      stage: s19([M0, M1, M2, M3, M4, M5, M6, M7, M8, M9, M10, M11, M12], { laneState: { ct: st("parado", "bad") } }),
    },
    // 6
    {
      kind: "conceito",
      nav: "10 s estáveis",
      title: "Rodou 10 segundos? O backoff volta a 100 ms",
      body: [
        "Se o container fica rodando por **10 segundos ou mais** antes de cair, o daemon entende que ele estava estável: a espera do próximo reinício volta a **100 ms**. Também por isso a política só \"vale\" depois que o container passa desses 10 s.",
        "O reset zera **a espera**, não a contagem do `on-failure:N`: o limite de reinícios continua acumulando.",
      ],
      changes: ["roda 11 s", "espera volta a 100 ms"],
      metrics: m19("restarting", "100 ms", "ok"),
      terminal: { suggest: [COUNT], outputs: { [COUNT]: "status=restarting exit=1 restarts=1" } },
      stage: s19([B0, B1, B2, B3, B4], { brackets: [{ fromAt: 1, toAt: 6, label: "≥ 10 s" }], laneState: { ct: st("estável", "ok") } }),
    },
    // 7
    {
      kind: "problema",
      nav: "docker stop",
      title: "Parado à mão, o container não volta (por enquanto)",
      body: [
        "Agora dois containers de longa duração: `web` com `always` e `job` com `unless-stopped`. Um `docker stop` os encerra, e **as políticas são ignoradas**: parar à mão cancela o reinício. Os dois ficam `Exited`.",
        "Foi o que você pediu, e o que o daemon respeita... até ele mesmo reiniciar.",
      ],
      changes: ["web e job parados à mão", "reinício cancelado"],
      metrics: m19("web e job parados", "-", "warn"),
      terminal: { suggest: [PS19], outputs: { [PS19]: ["web Exited (137) 4 seconds ago", "job Exited (137) 4 seconds ago"].join("\n") } },
      stage: s19([C0, C1, C2, C3], { laneState: { ct: st("always: parado", "warn"), ct2: st("unless-stopped: parado", "warn") } }),
    },
    // 8
    {
      kind: "conceito",
      nav: "Reboot do host",
      title: "Depois do reboot, always volta e unless-stopped não",
      body: [
        "Quando o host reinicia e o daemon sobe, ele reaplica as políticas: o `always` **volta a rodar mesmo parado à mão**, porque ele só abre mão de reiniciar enquanto o daemon está de pé. O `unless-stopped` **continua parado**, porque você o parou.",
        "Esta é a diferença: para o que você parou de propósito e quer manter parado, `unless-stopped`. `on-failure` e `no` não voltam depois de um reboot.",
      ],
      callout: { kind: "bom-saber", text: "É o que torna `unless-stopped` seguro em janelas de manutenção." },
      changes: ["always: volta a rodar", "unless-stopped: continua parado"],
      metrics: m19("web roda, job parado", "-", "ok"),
      terminal: { suggest: [PS19], outputs: { [PS19]: ["web Up 8 seconds", "job Exited (137) 2 minutes ago"].join("\n") } },
      stage: s19([C0, C1, C2, C3, C4, C5, C6], { laneState: { ct: st("always: rodando", "ok"), ct2: st("unless-stopped: parado", "warn") } }),
    },
    // 9
    {
      kind: "tradeoff",
      nav: "Qual escolher",
      title: "Escolha a política pelo papel do container",
      body: [
        "**Serviço que deve estar no ar:** `unless-stopped`. **Tarefa que pode falhar e ser repetida:** `on-failure:5`, que não vira laço e respeita o código 0. **Comando de uma vez só:** `no`. Nada de `always` para tudo: um erro permanente vira uma tentativa por minuto, para sempre.",
        "A política não reage a `unhealthy` (só ao processo que termina) nem avisa ninguém: monitore o `RestartCount` e os eventos `die`, tema da próxima aula.",
      ],
      changes: ["política conforme o papel"],
      metrics: m19("depende do papel", "-", "ok"),
      stage: s19([C4, C5, C6], { laneState: { ct: st("always", "info"), ct2: st("unless-stopped", "info") } }),
    },
    // 10
    {
      kind: "resumo",
      nav: "Resumo",
      title: "Espera que dobra, limite que acumula, 10 s que zeram",
      body: [
        "O daemon espera **100 ms**, dobra a cada falha até **1 minuto** e volta a 100 ms depois de **10 s** de execução estável. O `on-failure:N` conta reinícios acumulados; `always` e `unless-stopped` não têm limite.",
        "`docker stop` cancela o reinício; o reboot do daemon traz de volta o `always` e o `unless-stopped` que não foi parado à mão. O `docker events` registra cada `die` (com `exitCode` e `execDuration`) e cada `start`.",
      ],
      metrics: m19("-", "100 ms → 60 s"),
      terminal: { suggest: [EVENTS19], outputs: { [EVENTS19]: EVENTS19_OUT } },
      stage: s19([M0, M1, M2, M3, M4, M5, M6, M7, M8, M9, M10, M11, M12], { laneState: { ct: st("parado", "bad") } }),
    },
  ],
};

// =====================================================================================
// Cena 20: Docker Engine API com Java
// =====================================================================================

const LANES20: SeqLane[] = [
  { id: "java", label: "Monitor.java", icon: "cpu", tone: "mana" },
  { id: "sock", label: "docker.sock", icon: "hard-drive", tone: "ember" },
  { id: "dkd", label: "dockerd", icon: "ship", tone: "arcane" },
  { id: "ct", label: "container", icon: "container", tone: "violet" },
];
const s20 = (messages: SeqMessage[], o: Partial<SeqStage> = {}) => seq(LANES20, messages, o);

// parte A: conexão, versão e listagem
const A1 = msg("a1", "java", "sock", 0, "connect(UnixDomainSocketAddress)", { detail: "/var/run/docker.sock", tone: "ctrl" });
const A2 = msg("a2", "java", "dkd", 3, "GET /version", { tone: "ctrl" });
const A3 = msg("a3", "dkd", "java", 5, "200 · ApiVersion 1.54", { detail: "MinAPIVersion 1.41", tone: "ok" });
const A4 = msg("a4", "java", "dkd", 8, "GET /v1.54/containers/json", { tone: "ctrl" });
const A5 = msg("a5", "dkd", "java", 10, "200 · [{Names, State, ...}]", { tone: "ok" });
const A6 = msg("a6", "java", "dkd", 13, "GET /v1.99/containers/json", { tone: "ctrl" });
const A7 = msg("a7", "dkd", "java", 15, "400 · client version 1.99 is too new", { tone: "bad" });

// parte B: fluxo de eventos
const E1 = msg("e1", "java", "dkd", 0, "GET /v1.54/events?filters=...", { detail: "type=container, event=die", tone: "ctrl" });
const E2 = msg("e2", "dkd", "java", 3, "200 · Transfer-Encoding: chunked", { detail: "a conexão fica aberta", tone: "data" });
const E3 = msg("e3", "ct", "dkd", 6, "die · exitCode=3", { tone: "bad" });
const E4 = msg("e4", "dkd", "java", 8, "chunk com o evento die", { detail: "name=falha, exitCode=3", tone: "data" });
const E5 = msg("e5", "java", "java", 11, "read(byte[]) espera encher o buffer", { tone: "bad" });
const E6 = msg("e6", "java", "java", 11, "readLine: devolve o que chegou", { tone: "ok" });
const E7 = msg("e7", "java", "java", 13, "ALERTA: falhou: falha (exit 3)", { tone: "ok" });

// parte C: o risco do socket
const S1 = msg("s1", "ct", "sock", 0, "POST /containers/create", { detail: "Privileged, bind do / do host", tone: "bad" });
const S2 = msg("s2", "sock", "dkd", 3, "o pedido chega ao dockerd", { tone: "bad" });
const S3 = msg("s3", "dkd", "ct", 5, "novo container com o disco do host", { tone: "bad" });

const m20 = (a: string, b: string, tone?: Metric["tone"]): Metric[] => [
  { id: "a", label: "Fase", value: a, tone },
  { id: "b", label: "Conexão", value: b },
];

const CURL_VERSION = "curl --unix-socket /var/run/docker.sock http://localhost/version";
const CURL_VERSION_OUT = '{"Platform":{"Name":""},"Version":"29.5.3","ApiVersion":"1.54","MinAPIVersion":"1.41","Os":"linux","Arch":"amd64", ...}';
const CURL_LIST = 'curl --unix-socket /var/run/docker.sock "http://localhost/v1.54/containers/json"';
const CURL_LIST_OUT = '[{"Id":"8f2a1c4d9b3e...","Names":["/web"],"Image":"loja/api:1.0","State":"running","Status":"Up 3 minutes"}]';
const CURL_NEW = "curl --unix-socket /var/run/docker.sock http://localhost/v1.99/containers/json";
const CURL_NEW_OUT = '{"message":"client version 1.99 is too new. Maximum supported API version is 1.54"}';
const CURL_OLD = "curl --unix-socket /var/run/docker.sock http://localhost/v1.10/containers/json";
const CURL_OLD_OUT = '{"message":"client version 1.10 is too old. Minimum supported API version is 1.41, please upgrade your client to a newer version"}';
const CURL_EVENTS = 'curl --no-buffer --unix-socket /var/run/docker.sock "http://localhost/v1.54/events?filters=%7B%22event%22%3A%5B%22die%22%5D%7D"';
const CURL_EVENTS_OUT = '{"status":"die","id":"c660c8c43ab1...","Type":"container","Action":"die","Actor":{"ID":"c660c8c43ab1...","Attributes":{"exitCode":"3","image":"alpine:3","name":"falha"}},"scope":"local","time":1795909254}';
const LOGS20 = "docker logs monitor";
const LOGS20_OUT = ["API do daemon: v1.54", "  monitor -> running", "aguardando containers que terminam (Ctrl+C para sair)...", "ALERTA: falhou: falha (exit 3)"].join("\n");

export const dockerApiComJava: SceneDef = {
  title: "Docker Engine API com Java: monitorando containers",
  summary: "Um cliente Java no socket Unix: descobre a versão da API, lista containers, assina o fluxo de eventos e dispara um alerta quando um container cai.",
  shell: "docker",
  goals: [
    { text: "Ver o socket e a versão da API no caminho", step: 3 },
    { text: "Consumir o fluxo chunked de /events", step: 6 },
    { text: "Evitar o read bloqueante", step: 8 },
    { text: "Entender o risco do docker.sock", step: 9 },
  ],
  steps: [
    // 1
    {
      kind: "contexto",
      nav: "O CLI é HTTP",
      title: "O docker CLI é só um cliente HTTP",
      body: [
        "Tudo o que o CLI faz é uma chamada à **Docker Engine API**, REST sobre o socket Unix `/var/run/docker.sock` (aula 3). O `curl --unix-socket` repete qualquer uma delas, e é o que vamos fazer em Java.",
        "O alvo: um monitor que avise quando um container cair. O `java.net.http.HttpClient` do JDK não fala com sockets Unix, então abrimos o socket e escrevemos o HTTP à mão.",
      ],
      metrics: m20("o plano", "-"),
      cmd: CURL_VERSION,
      terminal: { suggest: [CURL_VERSION], outputs: { [CURL_VERSION]: CURL_VERSION_OUT } },
      stage: s20([], { notes: [nota("java", 1, "Java 16+", "info")], laneState: { java: st("cliente", "info"), dkd: st("servidor", "info") } }),
    },
    // 2
    {
      kind: "conceito",
      nav: "Abrir o socket",
      title: "SocketChannel com UnixDomainSocketAddress",
      body: [
        "A partir do Java 16, `SocketChannel.open(StandardProtocolFamily.UNIX)` e `UnixDomainSocketAddress.of(\"/var/run/docker.sock\")` conectam a um socket Unix. O que se escreve depois é HTTP/1.1 em texto: linha de pedido, cabeçalhos e uma linha em branco.",
        "O daemon responde pelo mesmo canal com a linha de status, os cabeçalhos e o corpo.",
      ],
      changes: ["+ conexão ao docker.sock"],
      metrics: m20("conectar", "aberta", "ok"),
      stage: s20([A1], { laneState: { sock: st("arquivo do socket", "info") } }),
    },
    // 3
    {
      kind: "conceito",
      nav: "Versão da API",
      title: "GET /version e a versão no caminho",
      body: [
        "O `GET /version` (sem prefixo) devolve a `ApiVersion` do daemon (aqui, 1.54) e a mínima suportada (`MinAPIVersion`, 1.41). O cliente usa essa versão nos demais caminhos: `/v1.54/containers/json`.",
        "A lista traz `Names`, `State`, `Status` e mais campos de cada container. No código, regex no exemplo; em produção, um parser de JSON.",
      ],
      changes: ["+ GET /version", "+ GET /v1.54/containers/json"],
      cmd: CURL_LIST,
      metrics: m20("listar containers", "aberta", "ok"),
      terminal: { suggest: [CURL_VERSION, CURL_LIST], outputs: { [CURL_VERSION]: CURL_VERSION_OUT, [CURL_LIST]: CURL_LIST_OUT } },
      stage: s20([A1, A2, A3, A4, A5], { laneState: { dkd: st("API 1.54 (mín. 1.41)", "ok") } }),
    },
    // 4
    {
      kind: "problema",
      nav: "Versão errada",
      title: "Uma versão fora da faixa é recusada",
      body: [
        "Pedir `/v1.99/` a um daemon que só chega à 1.54 devolve **400** com `client version 1.99 is too new`; uma versão antiga demais (por exemplo, `/v1.10/`) também é recusada, com a mínima suportada na mensagem.",
        "Por isso o cliente lê a versão em `/version` em vez de fixá-la: assim funciona em qualquer Docker recente e verifica o status 200 antes de ler o corpo.",
      ],
      changes: ["+ GET /v1.99/... → 400"],
      metrics: m20("versão errada", "aberta", "bad"),
      terminal: { suggest: [CURL_NEW, CURL_OLD], outputs: { [CURL_NEW]: CURL_NEW_OUT, [CURL_OLD]: CURL_OLD_OUT } },
      stage: s20([A1, A2, A3, A4, A5, A6, A7], { laneState: { dkd: st("API 1.54 (mín. 1.41)", "ok") } }),
    },
    // 5
    {
      kind: "conceito",
      nav: "Assinar eventos",
      title: "GET /events: a resposta que nunca termina",
      body: [
        "Para ser avisado, o cliente abre `GET /v1.54/events` com um filtro em JSON (`type=container`, `event=die`). O daemon responde **200** com `Transfer-Encoding: chunked` e **mantém a conexão aberta**, enviando um chunk por evento.",
        "É a versão em API do `docker events`. O filtro no servidor poupa o cliente de ler centenas de eventos irrelevantes.",
      ],
      changes: ["+ GET /events com filtro", "+ resposta chunked, conexão aberta"],
      cmd: CURL_EVENTS,
      metrics: m20("assinar eventos", "aberta (stream)", "ok"),
      terminal: { suggest: [CURL_EVENTS], outputs: { [CURL_EVENTS]: CURL_EVENTS_OUT } },
      stage: s20([E1, E2], { laneState: { dkd: st("emitindo eventos", "ok") } }),
    },
    // 6
    {
      kind: "conceito",
      nav: "Container cai",
      title: "Um container termina e o evento die chega",
      body: [
        "Um container (`falha`) termina com `exitCode=3`. O dockerd publica o evento `die`, e ele sai como **um chunk** pelo canal aberto. O JSON traz `Actor.Attributes.name` e `exitCode`, os dois campos de que o alerta precisa.",
        "O decodificador *chunked* lê o tamanho do chunk em hexadecimal e depois os bytes do evento.",
      ],
      changes: ["+ die exitCode=3", "+ chunk com o evento"],
      metrics: m20("evento recebido", "aberta (stream)", "warn"),
      stage: s20([E1, E2, E3, E4], { laneState: { ct: st("saiu (3)", "bad") } }),
    },
    // 7
    {
      kind: "problema",
      nav: "O read bloqueia",
      title: "O evento chegou, mas o alerta não dispara",
      body: [
        "Se o decodificador implementa só `read()` de um byte, o `read(byte[])` herdado de `InputStream` **bloqueia até encher o buffer**, e o evento fica preso até o próximo chegar. A listagem funcionava e o alerta nunca disparava: foi assim na primeira versão deste código.",
        "É um erro que só aparece com o fluxo real, em tempo real. Testar apenas a listagem não o pega.",
      ],
      callout: { kind: "atencao", text: "Em fluxos em tempo real, devolva o que já chegou em vez de esperar encher o buffer." },
      changes: ["+ read(byte[]) bloqueado"],
      metrics: m20("evento preso", "aberta (stream)", "bad"),
      stage: s20([E1, E2, E3, E4, E5], { laneState: { java: st("bloqueado", "bad"), ct: st("saiu (3)", "bad") } }),
    },
    // 8
    {
      kind: "solucao",
      nav: "Devolver o chunk",
      title: "Sobrescreva read(byte[]) e devolva o que chegou",
      body: [
        "Basta o decodificador sobrescrever `read(byte[], int, int)` e devolver **só os bytes do chunk atual** que já chegaram. O `BufferedReader.readLine()` recebe o evento na hora e o monitor imprime `ALERTA: falhou: falha (exit 3)`.",
        "Daqui para um alerta de verdade: um webhook, uma fila ou `POST /containers/{id}/restart` no lugar do `println`.",
      ],
      changes: ["readLine devolve o evento", "+ ALERTA: falhou: falha (exit 3)"],
      metrics: m20("alerta disparado", "aberta (stream)", "ok"),
      terminal: { suggest: [LOGS20], outputs: { [LOGS20]: LOGS20_OUT } },
      stage: s20([E1, E2, E3, E4, E6, E7], { laneState: { java: st("alerta enviado", "ok"), ct: st("saiu (3)", "bad") } }),
    },
    // 9
    {
      kind: "tradeoff",
      nav: "O risco do socket",
      title: "Quem fala com o socket manda no host",
      body: [
        "A API não tem níveis de acesso: quem alcança o `docker.sock` pode criar um container privilegiado montando o `/` do host. **Montar o socket em um container é dar root no host.** O `:ro` na montagem protege o arquivo, não os pedidos.",
        "Se o serviço só precisa ler, passe por um proxy que filtre os endpoints, ou use um daemon rootless. E avalie se o monitor precisa estar em um container.",
      ],
      callout: { kind: "atencao", text: "-v /var/run/docker.sock:/var/run/docker.sock equivale a root no host." },
      changes: ["container com o socket cria outro, com o disco do host"],
      metrics: m20("risco", "-", "bad"),
      stage: s20([S1, S2, S3], { laneState: { ct: st("com o socket montado", "bad") } }),
    },
    // 10
    {
      kind: "resumo",
      nav: "Resumo",
      title: "Um cliente HTTP, um socket e um fluxo",
      body: [
        "A Engine API é REST no `docker.sock`: leia a versão em `/version`, use-a no caminho, liste com `/containers/json` e assine `/events?filters=...`, um fluxo chunked que não termina.",
        "Em Java 16+, `UnixDomainSocketAddress` basta; cuide do `read` em tempo real, valide o status e trate o socket como o que ele é: acesso de root ao host.",
      ],
      metrics: m20("monitor rodando", "aberta (stream)", "ok"),
      terminal: { suggest: [LOGS20], outputs: { [LOGS20]: LOGS20_OUT } },
      stage: s20([E1, E2, E3, E4, E7], { laneState: { java: st("alerta enviado", "ok"), ct: st("saiu (3)", "bad") } }),
    },
  ],
};
