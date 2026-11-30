/**
 * Cenas do módulo "Docker Compose" da trilha Docker.
 * composeMultiContainer: isométrico, shell docker (compose-multi-container).
 * ordemDeSubidaEHealthchecks: sequência, shell docker (ordem-de-subida-e-healthchecks).
 */
import type { IsoEntity, Metric, SceneDef, SceneStep, SeqLane, SeqMessage, SeqNote, Status } from "../types";
import { box, flow, link, users, zone } from "../kit/common";
import { container, volume } from "../kit/docker";

/** (u, v) em colunas e linhas da TELA -> (x, y) da grade isométrica. u = x - y; v = x + y. */
const at = (u: number, v: number): [number, number] => [(v + u) / 2, (v - u) / 2];

type Tone4 = "ok" | "warn" | "bad" | "info";

// =====================================================================================
// Cena 21: Compose, serviços, redes e volumes (iso)
// =====================================================================================

type Q21 = {
  /** "bridge": três docker run na bridge padrão. "projeto": a rede loja_default do Compose. Ausente: sem rede. */
  rede?: "bridge" | "projeto";
  api?: boolean;
  db?: boolean;
  cache?: boolean;
  vol?: boolean;
  navegador?: boolean;
  job?: boolean;
  apiStatus?: Status;
  dbStatus?: Status;
  cacheStatus?: Status;
  volStatus?: Status;
  arquivo?: boolean;
};

function entidades21(q: Q21): IsoEntity[] {
  const out: IsoEntity[] = [zone("host", ...at(0, 0), 8, 8, { label: "host", tone: "zinc" })];
  const rede = q.rede;
  if (rede === "bridge") out.push(zone("net", ...at(0, 2), 5, 5, { label: "bridge padrão", tone: "sky", dashed: true, th: 4 }));
  if (rede === "projeto") out.push(zone("net", ...at(0, 2), 5, 5, { label: "loja_default", tone: "sky", dashed: true, th: 4, status: "new" }));
  const parent = rede ? "net" : undefined;
  if (q.api) out.push(container("api", ...at(0, 2), "api", { image: "loja/api:1.0", ip: "172.18.0.4", ports: "0.0.0.0:8080->8080/tcp", status: "Up 8 seconds", age: "8 seconds" }, { parent, status: q.apiStatus }));
  if (q.db) out.push(container("db", ...at(-2.6, 4.6), "db", { image: "postgres:16-alpine", ip: "172.18.0.2", ports: "5432/tcp", status: "Up 9 seconds (healthy)", age: "9 seconds" }, { parent, status: q.dbStatus }));
  if (q.cache) out.push(container("cache", ...at(2.6, 4.6), "cache", { image: "redis:7-alpine", ip: "172.18.0.3", ports: "6379/tcp", status: "Up 9 seconds", age: "9 seconds" }, { parent, status: q.cacheStatus }));
  if (q.vol) out.push(volume("vol", ...at(5, 10.5), "loja_pgdata", { status: q.volStatus }));
  if (q.arquivo) out.push(box("arq", ...at(5, 7), "file-text", "compose.yaml", { size: "sm", tone: "ember" }));
  if (q.job) out.push(container("job", ...at(0, 7), "job", { image: "alpine:3", ip: "172.18.0.5", status: "Up 1 second", age: "1 second" }, { parent, status: "new" }));
  if (q.navegador) out.push(users("cli", ...at(6, -2), 2, "navegador"));
  return out;
}

const m21 = (a: string, b: string, c: string, tone?: Metric["tone"]): Metric[] => [
  { id: "a", label: "Rede", value: a },
  { id: "b", label: "Containers", value: b, tone },
  { id: "c", label: "Volumes", value: c },
];

const PS21 = "docker compose ps";
const PS21_OUT = ["SERVICE   STATUS                   PORTS", "api       Up 8 seconds             0.0.0.0:8080->8080/tcp", "cache     Up 9 seconds             6379/tcp", "db        Up 9 seconds (healthy)   5432/tcp"].join("\n");
const NET21 = "docker network ls --filter name=loja";
const NET21_OUT = ["NETWORK ID     NAME           DRIVER    SCOPE", "21e665b32b38   loja_default   bridge    local"].join("\n");
const VOL21 = "docker volume ls --filter name=loja";
const VOL21_OUT = ["DRIVER    VOLUME NAME", "local     loja_pgdata"].join("\n");
const HOSTS21 = "docker compose exec api getent hosts db";
const HOSTS21_OUT = "172.18.0.2      db";
const UP21 = "docker compose up -d";
const UP21_OUT = [
  " Network loja_default Created",
  " Volume loja_pgdata Created",
  " Container loja-db-1 Started",
  " Container loja-cache-1 Started",
  " Container loja-api-1 Started",
].join("\n");
const DOWN21 = "docker compose down";
const DOWN21_OUT = [
  " Container loja-api-1 Removed",
  " Container loja-cache-1 Removed",
  " Container loja-db-1 Removed",
  " Network loja_default Removed",
].join("\n");
const DOWNV21 = "docker compose down -v";
const DOWNV21_OUT = [
  " Container loja-api-1 Removed",
  " Container loja-cache-1 Removed",
  " Container loja-db-1 Removed",
  " Volume loja_pgdata Removed",
  " Network loja_default Removed",
].join("\n");
const CONFIG21 = "docker compose config --services";
const CONFIG21_OUT = ["cache", "db", "api"].join("\n");
const RUN21 = "docker compose --profile tools run --rm job";
const RUN21_OUT = "migrado";

export const composeMultiContainer: SceneDef = {
  title: "Docker Compose: serviços, redes e volumes",
  summary: "Do conjunto de docker run soltos ao projeto Compose: a rede com DNS por nome de serviço, a porta publicada só na API, o volume que sobrevive ao down e o serviço opcional por profile.",
  shell: "docker",
  goals: [
    { text: "Ver o projeto virar uma rede com DNS por serviço", step: 3 },
    { text: "Entender que só a API é publicada", step: 4 },
    { text: "Distinguir down de down -v", step: 6 },
    { text: "Usar profiles para serviços opcionais", step: 8 },
  ],
  steps: [
    // 1
    {
      kind: "problema",
      nav: "Três docker run",
      title: "Três docker run, três lembranças a manter",
      body: [
        "A API, o Postgres e o Redis sobem com `docker run` em uma máquina. Cada comando carrega suas flags: rede, volume, variáveis, porta. Quem esquece o volume do banco perde os dados no próximo `docker rm`.",
        "Na **bridge padrão**, os containers só se falam por IP (aula 9), e o IP muda a cada recriação. O conjunto vira uma receita na cabeça de alguém, difícil de repetir no CI ou no notebook de um colega.",
      ],
      metrics: m21("bridge padrão", "3", "0", "warn"),
      terminal: { suggest: ["docker ps"] },
      focus: ["net", "api", "db", "cache"],
      stage: { mode: "iso", entities: entidades21({ rede: "bridge", api: true, db: true, cache: true, apiStatus: "warn", dbStatus: "warn", cacheStatus: "warn" }) },
    },
    // 2
    {
      kind: "solucao",
      nav: "compose.yaml",
      title: "O compose.yaml descreve o ambiente inteiro",
      body: [
        "Um arquivo `compose.yaml` lista os **serviços** (imagem ou `build:`), as portas, as variáveis, os volumes e as dependências. Não precisa mais de `version:`: a chave é obsoleta e ignorada pelo Compose v2.",
        "Tudo o que o `docker compose up` cria pertence a um **projeto**, e o nome do projeto (`loja`, pela chave `name:` ou pelo diretório) vira o prefixo de rede, volume e containers.",
      ],
      callout: { kind: "bom-saber", text: "Compose v2 é o plugin `docker compose`, com espaço. O `docker-compose` em Python (v1) está descontinuado." },
      changes: ["+ compose.yaml", "docker run soltos → um arquivo versionado"],
      metrics: m21("a criar", "3 serviços", "1 volume"),
      cmd: UP21,
      terminal: { suggest: [CONFIG21, UP21], outputs: { [CONFIG21]: CONFIG21_OUT, [UP21]: UP21_OUT } },
      focus: ["arq", "host"],
      stage: { mode: "iso", entities: entidades21({ arquivo: true }) },
    },
    // 3
    {
      kind: "conceito",
      nav: "Rede do projeto",
      title: "Uma rede por projeto, com DNS pelo nome do serviço",
      body: [
        "O `up` cria a rede **`loja_default`**, uma bridge definida pelo usuário, e liga cada serviço a ela. Por ser uma rede de usuário, o DNS embutido resolve o **nome do serviço**: a API usa `jdbc:postgresql://db:5432/loja` e o Docker devolve o IP atual do container `db`.",
        "O IP muda a cada recriação; o nome não. É o que torna o arquivo portátil entre máquinas.",
      ],
      callout: { kind: "chave", text: "No Compose, o endereço de um serviço é o nome dele. `localhost` dentro do container é o próprio container." },
      changes: ["+ rede loja_default", "+ api, db e cache", "api consulta db pelo nome"],
      metrics: m21("loja_default", "3", "0", "ok"),
      terminal: { suggest: [HOSTS21, NET21, PS21], outputs: { [HOSTS21]: HOSTS21_OUT, [NET21]: NET21_OUT, [PS21]: PS21_OUT } },
      focus: ["net", "api", "db"],
      stage: {
        mode: "iso",
        entities: entidades21({ rede: "projeto", api: true, db: true, cache: true, apiStatus: "new", dbStatus: "new", cacheStatus: "new", arquivo: true }),
        links: [link("api", "db"), link("api", "cache")],
        flows: [flow("api", "db", 2, { kind: "data" })],
      },
    },
    // 4
    {
      kind: "conceito",
      nav: "Só a API publica",
      title: "Só a API publica porta; o resto fica na rede interna",
      body: [
        "`ports: \"8080:8080\"` na API abre o acesso do navegador. O `db` e o `cache` não têm `ports:`: os dois só são alcançáveis **de dentro** da rede do projeto, e uma conexão de fora é recusada.",
        "Publicar `5432:5432` \"só para olhar\" abre o banco em todas as interfaces do host, para qualquer um que alcance a máquina (e, como na aula 10, passando por cima do UFW). Para inspecionar, prefira `docker compose exec db psql` ou publique em `127.0.0.1:5432:5432`.",
      ],
      callout: { kind: "atencao", text: "`expose:` só documenta a porta. Quem abre o acesso externo é o `ports:`." },
      changes: ["+ navegador → api:8080", "db e cache inacessíveis de fora"],
      metrics: m21("loja_default", "3", "0"),
      terminal: { suggest: [PS21], outputs: { [PS21]: PS21_OUT } },
      focus: ["cli", "api", "db"],
      stage: {
        mode: "iso",
        entities: entidades21({ rede: "projeto", api: true, db: true, cache: true, navegador: true }),
        links: [link("cli", "api"), link("api", "db"), link("api", "cache")],
        flows: [flow("cli", "api", 2), flow("cli", "db", 1, { kind: "bad", label: "recusado" })],
      },
    },
    // 5
    {
      kind: "conceito",
      nav: "Volume nomeado",
      title: "O volume do banco é nomeado e prefixado pelo projeto",
      body: [
        "Em `volumes:` o arquivo declara `pgdata`, e o serviço `db` o monta em `/var/lib/postgresql/data`. O volume real se chama **`loja_pgdata`**: o prefixo do projeto evita colisão entre dois projetos que usam o mesmo nome.",
        "Quem escreve no volume é o Postgres, e o dado vive fora do container (aulas 11 e 12). Recriar ou atualizar o `db` não perde o que o banco gravou.",
      ],
      changes: ["+ volume loja_pgdata montado no db"],
      metrics: m21("loja_default", "3", "1 (loja_pgdata)", "ok"),
      terminal: { suggest: [VOL21], outputs: { [VOL21]: VOL21_OUT } },
      focus: ["db", "vol"],
      stage: {
        mode: "iso",
        entities: entidades21({ rede: "projeto", api: true, db: true, cache: true, vol: true, volStatus: "new" }),
        links: [link("db", "vol"), link("api", "db"), link("api", "cache")],
      },
    },
    // 6
    {
      kind: "problema",
      nav: "compose down",
      title: "down remove containers e rede, mas guarda o volume",
      body: [
        "`docker compose down` para e remove **os containers e a rede** do projeto. O volume nomeado **permanece**: no próximo `up`, o `db` sobe de novo com os dados anteriores.",
        "`down -v` apaga também os volumes declarados, e com eles o banco inteiro. Em um ambiente que importa, o `-v` é a flag que se pensa duas vezes antes de digitar.",
      ],
      callout: { kind: "atencao", text: "Sem `-v`, os dados ficam. Com `-v`, vão embora, sem confirmação." },
      changes: ["containers e rede removidos", "loja_pgdata permanece"],
      metrics: m21("removida", "0", "1 (loja_pgdata)", "warn"),
      terminal: { suggest: [DOWN21, VOL21, DOWNV21], outputs: { [DOWN21]: DOWN21_OUT, [VOL21]: VOL21_OUT, [DOWNV21]: DOWNV21_OUT } },
      focus: ["vol"],
      stage: { mode: "iso", entities: entidades21({ vol: true, volStatus: "ok" }) },
    },
    // 7
    {
      kind: "conceito",
      nav: "up de novo",
      title: "O próximo up reaproveita o volume",
      body: [
        "Com o volume intacto, o `up` cria a rede e os containers outra vez, e o `db` encontra o cluster de dados já existente: sobe em segundos e **sem rodar** de novo os scripts de inicialização da imagem.",
        "É por isso que um ambiente \"quebrado\" às vezes só melhora com `down -v`: o estado ruim estava no volume, não no container.",
      ],
      changes: ["+ rede e containers recriados", "db usa o volume existente"],
      metrics: m21("loja_default", "3", "1 (reaproveitado)", "ok"),
      cmd: UP21,
      terminal: { suggest: [UP21, PS21], outputs: { [UP21]: UP21_OUT.replace(" Volume loja_pgdata Created\n", ""), [PS21]: PS21_OUT } },
      focus: ["db", "vol"],
      stage: {
        mode: "iso",
        entities: entidades21({ rede: "projeto", api: true, db: true, cache: true, vol: true, apiStatus: "new", dbStatus: "new", cacheStatus: "new" }),
        links: [link("db", "vol"), link("api", "db"), link("api", "cache")],
      },
    },
    // 8
    {
      kind: "conceito",
      nav: "Profiles",
      title: "Profiles: serviços que só sobem quando pedidos",
      body: [
        "Um serviço com `profiles: [tools]` **não sobe** no `up` comum. Com `docker compose --profile tools up` ou `docker compose run --rm job`, ele entra na mesma rede e no mesmo projeto, e pode resolver `db` pelo nome.",
        "Serve para migração, carga de dados e depuração: peças que o time não quer rodando sempre. Ao lado do `compose.yaml`, um `compose.override.yaml` é mesclado automaticamente, e o `docker compose config` mostra o resultado final.",
      ],
      changes: ["+ job (profile tools) na mesma rede"],
      metrics: m21("loja_default", "4", "1", "ok"),
      cmd: RUN21,
      terminal: { suggest: [RUN21, CONFIG21], outputs: { [RUN21]: RUN21_OUT, [CONFIG21]: CONFIG21_OUT } },
      focus: ["job", "db"],
      stage: {
        mode: "iso",
        entities: entidades21({ rede: "projeto", api: true, db: true, cache: true, vol: true, job: true }),
        links: [link("db", "vol"), link("api", "db"), link("api", "cache"), link("job", "db")],
        flows: [flow("job", "db", 2, { kind: "data" })],
      },
    },
    // 9
    {
      kind: "resumo",
      nav: "Resumo",
      title: "Um arquivo, um projeto, um comando",
      body: [
        "O Compose transforma a receita de containers em um **projeto**: rede própria com DNS por nome de serviço, volumes prefixados que sobrevivem ao `down`, portas publicadas só onde se pede e serviços opcionais por *profile*.",
        "Ele ordena a **criação**, não a **prontidão**: a API iniciar depois do `db` não significa que o banco já aceita conexões. É o tema da próxima aula.",
      ],
      metrics: m21("loja_default", "3", "1", "ok"),
      terminal: { suggest: [PS21, NET21, VOL21], outputs: { [PS21]: PS21_OUT, [NET21]: NET21_OUT, [VOL21]: VOL21_OUT } },
      focus: ["net", "cli", "vol"],
      stage: {
        mode: "iso",
        entities: entidades21({ rede: "projeto", api: true, db: true, cache: true, vol: true, navegador: true }),
        links: [link("cli", "api", { label: "8080" }), link("api", "db"), link("api", "cache"), link("db", "vol")],
      },
    },
  ],
};

// =====================================================================================
// Cena 22: ordem de subida, healthchecks e ECONNREFUSED (sequência)
// =====================================================================================

const msg = (id: string, from: string, to: string, at0: number, label: string, o: Partial<SeqMessage> = {}): SeqMessage => ({ id, from, to, at: at0, label, ...o });
const nota = (lane: string, at0: number, text: string, tone: Tone4 = "info"): SeqNote => ({ lane, at: at0, text, tone });
const st = (text: string, tone?: Tone4) => ({ text, tone });

type SeqStage = Extract<SceneStep["stage"], { mode: "sequence" }>;
const LANES22: SeqLane[] = [
  { id: "voce", label: "você", icon: "terminal", tone: "mana" },
  { id: "cmp", label: "compose", icon: "layers", tone: "arcane" },
  { id: "db", label: "db", icon: "database", tone: "sky" },
  { id: "api", label: "api", icon: "server", tone: "violet" },
  { id: "mig", label: "migra", icon: "cog", tone: "ember" },
];
const s22 = (messages: SeqMessage[], o: Partial<SeqStage> = {}): SceneStep["stage"] => ({ mode: "sequence", lanes: LANES22, messages, ...o });

// parte A: depends_on curto
const A0 = msg("a0", "voce", "cmp", 0, "up (depends_on: [db])", { tone: "ctrl" });
const A1 = msg("a1", "cmp", "db", 2, "start db", { tone: "ok" });
const A2 = msg("a2", "cmp", "api", 4, "start api (db já iniciou)", { tone: "ok" });
const A3 = msg("a3", "api", "db", 7, "connect :5432", { detail: "o banco ainda prepara o cluster", tone: "bad", lost: true });
const A4 = msg("a4", "api", "api", 11, "Connection refused: exit 1", { tone: "bad" });
const A5 = msg("a5", "db", "db", 13, "ready to accept connections", { detail: "tarde demais", tone: "ok" });

// parte B: service_healthy
const B0 = msg("b0", "voce", "cmp", 0, "up (service_healthy)", { tone: "ctrl" });
const B1 = msg("b1", "cmp", "db", 2, "start db", { tone: "ok" });
const B2 = msg("b2", "cmp", "cmp", 4, "api: Waiting (db)", { tone: "ctrl" });
const B3 = msg("b3", "db", "db", 6, "pg_isready: falha", { detail: "health: starting", tone: "bad" });
const B4 = msg("b4", "db", "db", 9, "pg_isready: accepting", { detail: "127.0.0.1:5432", tone: "ok" });
const B5 = msg("b5", "db", "cmp", 12, "Healthy", { tone: "ok" });
const B6 = msg("b6", "cmp", "api", 14, "start api", { tone: "ok" });
const B7 = msg("b7", "api", "db", 16, "connect :5432", { detail: "primeira tentativa", tone: "ok" });

// parte C: job de migração
const C0 = msg("c0", "cmp", "db", 0, "start db", { tone: "ok" });
const C1 = msg("c1", "db", "cmp", 2, "Healthy", { tone: "ok" });
const C2 = msg("c2", "cmp", "mig", 4, "start migra", { tone: "ok" });
const C3 = msg("c3", "mig", "db", 6, "migrate (schema)", { detail: "Flyway ou Liquibase", tone: "data" });
const C4 = msg("c4", "mig", "cmp", 9, "exit 0", { tone: "ok" });
const C5 = msg("c5", "cmp", "api", 11, "start api", { detail: "service_completed_successfully", tone: "ok" });

// parte D: o banco cai depois da subida
const D0 = msg("d0", "voce", "db", 0, "docker compose restart db", { tone: "ctrl" });
const D1 = msg("d1", "api", "db", 3, "SELECT ...", { detail: "a API já estava rodando", tone: "bad", lost: true });
const D2 = msg("d2", "api", "api", 7, "pool: conexão perdida", { tone: "bad" });
const D3 = msg("d3", "api", "api", 9, "espera 200 ms", { tone: "ctrl" });
const D4 = msg("d4", "api", "db", 11, "connect (2)", { detail: "ainda reiniciando", tone: "bad", lost: true });
const D5 = msg("d5", "api", "api", 15, "espera 400 ms + jitter", { tone: "ctrl" });
const D6 = msg("d6", "api", "db", 17, "connect (3)", { detail: "voltou", tone: "ok" });

const m22 = (a: string, b: string, tone?: Metric["tone"]): Metric[] => [
  { id: "a", label: "Serviço api", value: a, tone },
  { id: "b", label: "Banco", value: b },
];

const PS22A = "docker compose ps -a";
const LOGS22 = "docker compose logs api";
const LOGS22_OUT = [
  "api-1  | tentativa 1: ConnectException: Connection refused (connect failed) (nova tentativa em 200 ms)",
  "api-1  | tentativa 2: ConnectException: Connection refused (connect failed) (nova tentativa em 400 ms)",
  "api-1  | tentativa 3: conectado a db:5432",
].join("\n");
const LOGS22_OK = "api-1  | tentativa 1: conectado a db:5432";
const HEALTH22 = "docker inspect loja-db-1 --format '{{json .State.Health}}'";
const HEALTH22_OUT = '{"Status":"healthy","FailingStreak":0,"Log":[{"Start":"2026-11-28T21:15:49.53-03:00","ExitCode":0,"Output":"127.0.0.1:5432 - accepting connections\\n"}]}';
const WAIT22 = "docker compose up -d --wait";
const WAIT22_OUT = [" Container loja-db-1 Waiting", " Container loja-db-1 Healthy", " Container loja-api-1 Started"].join("\n");
const PSA22_OUT = ["SERVICE   STATUS", "api       Exited (1) 3 seconds ago", "db        Up 5 seconds"].join("\n");
const PSB22_OUT = ["SERVICE   STATUS", "api       Up 2 seconds", "db        Up 8 seconds (healthy)"].join("\n");
const PSC22_OUT = ["SERVICE   STATUS", "api       Up 1 second", "db        Up 6 seconds (healthy)", "migra     Exited (0) 1 second ago"].join("\n");

export const ordemDeSubidaEHealthchecks: SceneDef = {
  title: "Ordem de subida, healthchecks e o ECONNREFUSED clássico",
  summary: "Acompanhe a API subir antes de o Postgres aceitar conexões, a correção com service_healthy e service_completed_successfully, e o retry com backoff que a aplicação ainda precisa.",
  shell: "docker",
  goals: [
    { text: "Ver por que depends_on curto não espera o banco", step: 3 },
    { text: "Esperar a prontidão com service_healthy", step: 5 },
    { text: "Rodar a migração antes da API", step: 6 },
    { text: "Entender por que o retry continua necessário", step: 8 },
  ],
  steps: [
    // 1
    {
      kind: "contexto",
      nav: "depends_on curto",
      title: "depends_on: [db] ordena o início, e só isso",
      body: [
        "Com `depends_on: [db]`, o Compose inicia o `db` e, em seguida, a `api`. A condição é `service_started`: o processo do container foi iniciado, o mesmo `Up` do `docker ps`.",
        "Na primeira subida, o Postgres ainda cria o cluster de dados e roda os scripts de inicialização antes de abrir a porta 5432. O Compose não sabe disso.",
      ],
      metrics: m22("iniciando", "iniciando"),
      cmd: "docker compose up",
      terminal: { suggest: [PS22A], outputs: { [PS22A]: PSA22_OUT } },
      stage: s22([A0, A1, A2], { laneState: { db: st("preparando", "warn"), api: st("iniciou", "info") } }),
    },
    // 2
    {
      kind: "problema",
      nav: "Connection refused",
      title: "A API tenta conectar e a porta ainda está fechada",
      body: [
        "A JVM sobe rápido, abre o pool de conexões e recebe `java.net.ConnectException: Connection refused`. Durante a inicialização, o Postgres da imagem oficial sobe um servidor **temporário** que só escuta no socket Unix, para rodar os scripts; a porta TCP só abre no servidor definitivo.",
        "O container `db` está `Up`, e mesmo assim ninguém atende na 5432.",
      ],
      changes: ["+ connect :5432 recusado"],
      metrics: m22("tentando conectar", "preparando o cluster", "warn"),
      stage: s22([A0, A1, A2, A3], { notes: [nota("db", 5, "initdb: servidor temporário, só socket Unix", "warn")], laneState: { db: st("preparando", "warn"), api: st("conectando", "warn") } }),
    },
    // 3
    {
      kind: "problema",
      nav: "A API cai",
      title: "Sem retry, a recusa derruba a aplicação",
      body: [
        "Se a aplicação trata a falha da primeira conexão como fatal, a JVM encerra com código 1. O banco fica pronto segundos depois, tarde demais para quem já morreu.",
        "O sintoma é traiçoeiro: na segunda subida, com o volume já inicializado, o Postgres abre a porta em 1 s e tudo funciona. No CI, onde cada execução começa limpa, falha de forma intermitente.",
      ],
      callout: { kind: "atencao", text: "Um `sleep 10` no entrypoint é a pior correção: lento onde sobra tempo, insuficiente onde falta." },
      changes: ["+ api: exit 1", "+ db pronto, tarde demais"],
      metrics: m22("Exited (1)", "pronto", "bad"),
      terminal: { suggest: [PS22A], outputs: { [PS22A]: PSA22_OUT } },
      stage: s22([A0, A1, A2, A3, A4, A5], { notes: [nota("db", 5, "initdb: servidor temporário, só socket Unix", "warn")], laneState: { db: st("pronto", "ok"), api: st("saiu (1)", "bad") } }),
    },
    // 4
    {
      kind: "solucao",
      nav: "Healthcheck",
      title: "O healthcheck diz quando o serviço está pronto de verdade",
      body: [
        "No `db`, um `healthcheck` com `pg_isready -h 127.0.0.1 -U postgres` roda de tempos em tempos (aula 16). O `-h 127.0.0.1` força a checagem pela porta **TCP**, a mesma que a aplicação usa; sem ele, o teste olha o socket Unix, que o servidor temporário também atende.",
        "O container passa por `health: starting` e vira `healthy` na primeira vez que o teste dá certo. Uma `start_period` dá carência para os primeiros testes não contarem como falha.",
      ],
      changes: ["+ healthcheck do db", "db: starting → healthy"],
      metrics: m22("aguardando", "starting → healthy"),
      cmd: HEALTH22,
      terminal: { suggest: [HEALTH22], outputs: { [HEALTH22]: HEALTH22_OUT } },
      stage: s22([B0, B1, B2, B3, B4, B5], { laneState: { db: st("healthy", "ok"), api: st("aguardando", "info") } }),
    },
    // 5
    {
      kind: "solucao",
      nav: "service_healthy",
      title: "service_healthy faz a API esperar o Healthy",
      body: [
        "Com `depends_on: db: condition: service_healthy`, o Compose mostra `Container db Waiting` e só inicia a `api` depois de `Healthy`. A primeira tentativa de conexão já encontra a porta aberta.",
        "`docker compose up -d --wait` volta ao terminal apenas quando tudo está `running` ou `healthy`: no CI, `up --wait && ./testes.sh` dispensa o `sleep`.",
      ],
      callout: { kind: "chave", text: "Sem healthcheck no serviço, `service_healthy` falha na hora: `container db has no healthcheck configured`." },
      changes: ["+ api inicia depois do Healthy", "+ connect na primeira tentativa"],
      metrics: m22("Up", "healthy", "ok"),
      cmd: WAIT22,
      terminal: { suggest: [WAIT22, LOGS22, PS22A], outputs: { [WAIT22]: WAIT22_OUT, [LOGS22]: LOGS22_OK, [PS22A]: PSB22_OUT } },
      stage: s22([B0, B1, B2, B3, B4, B5, B6, B7], { laneState: { db: st("healthy", "ok"), api: st("conectou", "ok") } }),
    },
    // 6
    {
      kind: "conceito",
      nav: "Migração antes",
      title: "service_completed_successfully: o job termina antes da API",
      body: [
        "Uma migração de schema (Flyway, Liquibase) é um serviço que **termina**: roda e sai com código 0. A API declara `condition: service_completed_successfully` nele, e o Compose só a inicia depois do `exit 0`. Com outro código, a subida falha.",
        "Rodar a migração como um serviço à parte também evita que duas réplicas da API migrem ao mesmo tempo. O `migra`, por sua vez, depende de `db: service_healthy`.",
      ],
      changes: ["+ migra: roda e sai com 0", "api inicia depois do exit 0"],
      metrics: m22("Up", "healthy", "ok"),
      terminal: { suggest: [PS22A], outputs: { [PS22A]: PSC22_OUT } },
      stage: s22([C0, C1, C2, C3, C4, C5], { laneState: { db: st("healthy", "ok"), mig: st("exit 0", "ok"), api: st("Up", "ok") } }),
    },
    // 7
    {
      kind: "problema",
      nav: "O banco cai depois",
      title: "A ordem de subida não protege contra quedas posteriores",
      body: [
        "Com a API já rodando, o `db` reinicia (atualização, falta de memória, uma `restart` policy em ação). As conexões do pool morrem, e o próximo `SELECT` recebe a mesma recusa. O Compose só cuida da **subida**.",
        "Em produção, a ordem nem existe: o orquestrador inicia tudo ao mesmo tempo, em máquinas diferentes. A dependência precisa ser tratada **na aplicação**.",
      ],
      changes: ["+ restart db", "+ SELECT recusado", "pool: conexão perdida"],
      metrics: m22("Up, sem conexão", "reiniciando", "bad"),
      stage: s22([D0, D1, D2], { laneState: { db: st("reiniciando", "warn"), api: st("sem pool", "bad") } }),
    },
    // 8
    {
      kind: "solucao",
      nav: "Retry com backoff",
      title: "Retry com espera crescente e jitter",
      body: [
        "A aplicação tenta de novo, esperando **200 ms, 400 ms, 800 ms**, até um teto, com um **jitter** (variação aleatória) para que várias réplicas não reconectem no mesmo instante. Passado o reinício, a conexão volta sem intervenção.",
        "HikariCP e Resilience4j fazem isso por você; o que importa é configurar, e não aceitar o padrão que encerra a JVM na primeira recusa.",
      ],
      callout: { kind: "bom-saber", text: "`healthcheck` + `service_healthy` resolvem a subida. Retry com backoff resolve o resto da vida do serviço." },
      changes: ["+ espera 200 ms, 400 ms", "+ conexão restabelecida"],
      metrics: m22("Up, reconectando", "voltou", "ok"),
      cmd: LOGS22,
      terminal: { suggest: [LOGS22], outputs: { [LOGS22]: LOGS22_OUT } },
      stage: s22([D0, D1, D2, D3, D4, D5, D6], { laneState: { db: st("pronto", "ok"), api: st("reconectou", "ok") } }),
    },
    // 9
    {
      kind: "resumo",
      nav: "Resumo",
      title: "Compose espera a subida; a aplicação tolera o resto",
      body: [
        "`depends_on` curto só ordena o início. Para esperar prontidão: `healthcheck` honesto + `condition: service_healthy`; para jobs de uma vez: `service_completed_successfully`; no CI, `up --wait`.",
        "Nada disso dispensa o **retry com backoff e jitter** na aplicação: o banco também cai depois da subida.",
      ],
      metrics: m22("Up", "healthy", "ok"),
      terminal: { suggest: [WAIT22], outputs: { [WAIT22]: WAIT22_OUT } },
      stage: s22([B0, B1, B2, B3, B4, B5, B6, B7], { laneState: { db: st("healthy", "ok"), api: st("conectou", "ok") } }),
    },
  ],
};
