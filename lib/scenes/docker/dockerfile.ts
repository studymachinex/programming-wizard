/**
 * Cenas do módulo "Dockerfile de produção" da trilha Docker (modo camadas).
 * buildContextoECache: camadas, shell docker (build-contexto-e-cache).
 * argSegredoEUsuario: camadas, shell docker (env-arg-e-usuario-nao-root).
 * multiStageParaJava: camadas, shell docker (multi-stage-para-java).
 * As cenas de sinais (15), healthcheck (16) e tags (18) estão em dockerfile-runtime.ts.
 */
import type { Layer, LayerFile, LayerStack, Metric, SceneDef, SceneStep, Status } from "../types";

const L = (id: string, label: string, sub: string | undefined, tone: Layer["tone"], status?: Status, files?: LayerFile[]): Layer => ({
  id,
  label,
  sub,
  tone,
  status,
  readonly: true,
  files,
});

const stack = (id: string, label: string, layers: Layer[]): LayerStack => ({ id, label, orientation: "bands", layers });
const stage = (stacks: LayerStack[], wires?: { from: string; to: string; label?: string }[]): SceneStep["stage"] => ({ mode: "layers", stacks, wires });

// =====================================================================================
// Cena 13: contexto, camadas e cache
// =====================================================================================

const m13 = (a: string, b: string, tone?: Metric["tone"]): Metric[] => [
  { id: "a", label: "Contexto enviado", value: a, tone },
  { id: "b", label: "Passos refeitos", value: b },
];

/** Contexto do projeto: o que o cliente empacota e envia ao BuildKit. */
const contexto = (ignorando: boolean): LayerStack =>
  stack("ctx", ignorando ? "Contexto com .dockerignore" : "Contexto (a pasta do projeto)", [
    L("pom", "pom.xml + src/", "3 MB", "arcane", undefined, [{ name: "pom.xml" }, { name: "src/" }]),
    L("target", "target/", "310 MB", "zinc", ignorando ? "dead" : "warn", [{ name: "classes/" }, { name: "app.jar" }]),
    L("git", ".git/", "820 MB", "zinc", ignorando ? "dead" : "warn", [{ name: "objects/" }]),
    L("env", ".env", "1 KB", "rose", ignorando ? "dead" : "bad", [{ name: "DB_SENHA=..." }]),
  ]);


const ins = (id: string, label: string, sub: string, status: Status): Layer => L(id, label, sub, status === "bad" ? "rose" : status === "new" ? "rune" : "zinc", status);

/** Build bom: pom primeiro, dependências, depois o código. `sub` mostra a chave de cache de cada passo. */
const cadeiaBoa = (id: string, label: string, s: { from: Status; pom: Status; deps: Status; src: Status; pkg: Status }): LayerStack =>
  stack(id, label, [
    ins("pkg", "RUN mvn package", `chave 91ac…`, s.pkg),
    ins("src", "COPY src ./src", `chave b82d…`, s.src),
    ins("deps", "RUN mvn go-offline", `chave 4e6c…`, s.deps),
    ins("pom", "COPY pom.xml .", `chave 03df…`, s.pom),
    ins("from", "FROM maven:3-temurin-21", `chave a1f3…`, s.from),
  ]);

/** Build ruim: COPY . . logo no começo. */
const cadeiaRuim = (id: string, label: string, s: { from: Status; copy: Status; deps: Status; pkg: Status }): LayerStack =>
  stack(id, label, [
    ins("pkg", "RUN mvn package", "chave 7d20…", s.pkg),
    ins("deps", "RUN mvn go-offline", "chave 52b8…", s.deps),
    ins("copy", "COPY . .", "todo o projeto", s.copy),
    ins("from", "FROM maven:3-temurin-21", "chave a1f3…", s.from),
  ]);

const BUILD_CTX = "docker build -t pedidos:1 .";
const BUILD_CTX_OUT_RUIM = [
  "[+] Building 428.6s (11/11) FINISHED                         docker:default",
  " => [internal] load build definition from Dockerfile                  0.0s",
  " => [internal] load .dockerignore                                     0.1s",
  " => => transferring context: 2B                                       0.0s",
  " => [internal] load build context                                    14.2s",
  " => => transferring context: 1.18GB                                  14.2s",
].join("\n");
const BUILD_CTX_OUT_BOM = [
  "[+] Building 9.8s (11/11) FINISHED                           docker:default",
  " => [internal] load .dockerignore                                     0.0s",
  " => => transferring context: 63B                                      0.0s",
  " => [internal] load build context                                     0.1s",
  " => => transferring context: 2.94MB                                   0.1s",
].join("\n");
const IGNORE = "cat .dockerignore";
const IGNORE_OUT = [".git", "target/", ".env", "*.log"].join("\n");
const BUILD_1 = [
  " => [1/5] FROM docker.io/library/maven:3-eclipse-temurin-21            0.0s",
  " => [2/5] COPY pom.xml .                                              0.1s",
  " => [3/5] RUN mvn dependency:go-offline                             312.0s",
  " => [4/5] COPY src ./src                                              0.1s",
  " => [5/5] RUN mvn package                                            41.3s",
].join("\n");
const BUILD_2 = [
  " => CACHED [1/5] FROM docker.io/library/maven:3-eclipse-temurin-21     0.0s",
  " => CACHED [2/5] COPY pom.xml .                                       0.0s",
  " => CACHED [3/5] RUN mvn dependency:go-offline                        0.0s",
  " => CACHED [4/5] COPY src ./src                                       0.0s",
  " => CACHED [5/5] RUN mvn package                                      0.0s",
].join("\n");
const BUILD_3 = [
  " => CACHED [1/5] FROM docker.io/library/maven:3-eclipse-temurin-21     0.0s",
  " => CACHED [2/5] COPY pom.xml .                                       0.0s",
  " => CACHED [3/5] RUN mvn dependency:go-offline                        0.0s",
  " => [4/5] COPY src ./src                                              0.1s",
  " => [5/5] RUN mvn package                                            41.0s",
].join("\n");
const BUILD_RUIM = [
  " => CACHED [1/5] FROM docker.io/library/maven:3-eclipse-temurin-21     0.0s",
  " => [2/4] COPY . .                                                    0.4s",
  " => [3/4] RUN mvn dependency:go-offline                             309.7s",
  " => [4/4] RUN mvn package                                            41.2s",
].join("\n");
const NO_CACHE = "docker build --no-cache --pull -t pedidos:1 .";
const NO_CACHE_OUT = [" => [internal] load metadata for docker.io/library/maven:3-eclipse-temurin-21   0.6s", " => [2/5] COPY pom.xml .                                              0.1s", " => [3/5] RUN apt-get update && apt-get install -y curl             11.4s"].join("\n");

export const buildContextoECache: SceneDef = {
  title: "Como o build funciona: contexto, camadas e cache",
  summary: "Siga um docker build: o que ele envia, como cada instrução ganha uma chave de cache e por que uma linha mudada refaz tudo o que vem depois.",
  shell: "docker",
  goals: [
    { text: "Entender o que é o contexto e o papel do .dockerignore", step: 3 },
    { text: "Ver a chave de cache de cada instrução", step: 4 },
    { text: "Prever a invalidação em cascata", step: 6 },
    { text: "Ordenar o Dockerfile do que muda menos para o que muda mais", step: 7 },
  ],
  steps: [
    // 1
    {
      kind: "contexto",
      nav: "O contexto",
      title: "O docker build começa enviando uma pasta",
      body: [
        "O `.` de `docker build .` é o **contexto**: o cliente empacota a pasta inteira e a entrega ao BuildKit. O Dockerfile só consegue `COPY` o que estiver dentro dela.",
        "No projeto da `pedidos-api`, a pasta tem o código (3 MB) e mais três coisas que a imagem não usa: o `target/` antigo, o histórico do `.git` e um `.env` com a senha do banco.",
      ],
      metrics: m13("1,2 GB", "-"),
      terminal: { suggest: [IGNORE], outputs: { [IGNORE]: "cat: .dockerignore: No such file or directory" } },
      stage: stage([contexto(false)]),
    },
    // 2
    {
      kind: "problema",
      nav: "Sem .dockerignore",
      title: "Tudo vai junto, antes mesmo do primeiro passo",
      body: [
        "Sem `.dockerignore`, os 1,2 GB são empacotados e enviados: o build passa 14 segundos só em `transferring context`, e o `COPY . .` leva o `.git` e o `.env` para dentro da imagem.",
        "O contexto grande custa tempo em todo build e é um risco: um segredo que entra na camada fica lá para sempre (aula 14).",
      ],
      callout: { kind: "atencao", text: "`COPY . .` copia o que o contexto tem, inclusive o que você não queria." },
      metrics: m13("1,2 GB", "-", "bad"),
      cmd: BUILD_CTX,
      terminal: { suggest: [BUILD_CTX], outputs: { [BUILD_CTX]: BUILD_CTX_OUT_RUIM } },
      stage: stage([contexto(false)]),
    },
    // 3
    {
      kind: "solucao",
      nav: ".dockerignore",
      title: "O .dockerignore corta o contexto antes de enviar",
      body: [
        "O arquivo lista o que **não** entra no contexto: `.git`, `target/`, `.env`, `*.log`. O contexto cai de 1,2 GB para 3 MB, e o `.env` fica fora do alcance de qualquer `COPY`.",
        "O `.dockerignore` protege o **contexto**. Se um segredo chega à imagem por outro caminho, ele continua vazando.",
      ],
      changes: ["contexto: 1,2 GB → 3 MB", ".git, target/ e .env fora"],
      metrics: m13("3 MB", "-", "ok"),
      terminal: { suggest: [IGNORE, BUILD_CTX], outputs: { [IGNORE]: IGNORE_OUT, [BUILD_CTX]: BUILD_CTX_OUT_BOM } },
      stage: stage([contexto(true)]),
    },
    // 4
    {
      kind: "conceito",
      nav: "Chave por passo",
      title: "Cada instrução vira uma camada com uma chave de cache",
      body: [
        "O BuildKit calcula uma **chave** para cada passo: o texto da instrução, a chave do passo **anterior** e, em `COPY` e `ADD`, o conteúdo dos arquivos copiados. No primeiro build, nenhuma chave existe: todos os passos rodam.",
        "É o `RUN mvn dependency:go-offline` que pesa (cinco minutos de downloads). O resto é rápido.",
      ],
      cmd: BUILD_CTX,
      metrics: m13("3 MB", "5 de 5", "warn"),
      terminal: { suggest: [BUILD_CTX], outputs: { [BUILD_CTX]: BUILD_1 } },
      stage: stage([cadeiaBoa("b1", "Build 1 · primeiro build", { from: "new", pom: "new", deps: "new", src: "new", pkg: "new" })]),
    },
    // 5
    {
      kind: "conceito",
      nav: "Tudo em cache",
      title: "Sem mudanças, todos os passos vêm do cache",
      body: [
        "Rodar de novo, sem mexer em nada: as chaves são idênticas e o BuildKit marca cada passo como `CACHED`. O build leva menos de um segundo.",
        "Mas a chave de um `RUN` é só o **texto** do comando: o BuildKit não olha o que o comando faria hoje. Um `RUN apt-get update` com o mesmo texto reaproveita a camada de seis meses atrás.",
      ],
      changes: ["todos os passos: CACHED"],
      metrics: m13("3 MB", "0 de 5", "ok"),
      terminal: { suggest: [BUILD_CTX], outputs: { [BUILD_CTX]: BUILD_2 } },
      stage: stage([cadeiaBoa("b1", "Build 1 · primeiro build", { from: "ok", pom: "ok", deps: "ok", src: "ok", pkg: "ok" })]),
    },
    // 6
    {
      kind: "problema",
      nav: "Cascata",
      title: "Mudou uma linha do código: invalida dali para cima",
      body: [
        "Você altera `src/App.java`. A chave do `COPY src` muda, porque o conteúdo mudou. Como a chave de cada passo inclui a do **anterior**, o `RUN mvn package` também muda: dois passos refeitos, e os três de baixo seguem em cache.",
        "Nesta ordem (dependências antes do código) o custo é de 41 segundos. A cascata só acontece **para cima**: o que vem antes do passo alterado fica intacto.",
      ],
      callout: { kind: "chave", text: "Mudou o passo N, refaz o passo N e todos os seguintes." },
      changes: ["COPY src: refeito", "RUN mvn package: refeito"],
      metrics: m13("3 MB", "2 de 5", "warn"),
      terminal: { suggest: [BUILD_CTX], outputs: { [BUILD_CTX]: BUILD_3 } },
      stage: stage([cadeiaBoa("b1", "Build 1 · primeiro build", { from: "ok", pom: "ok", deps: "ok", src: "ok", pkg: "ok" }), cadeiaBoa("b2", "Build 2 · mudou src/App.java", { from: "ok", pom: "ok", deps: "ok", src: "bad", pkg: "bad" })]),
    },
    // 7
    {
      kind: "problema",
      nav: "Ordem ruim",
      title: "Com COPY . . no começo, a cascata começa lá",
      body: [
        "Se o Dockerfile copia o projeto inteiro **antes** de baixar as dependências, qualquer mudança em qualquer arquivo invalida o `COPY . .`, e a cascata leva junto o download de cinco minutos.",
        "O build bom copia primeiro só o `pom.xml`: o que muda pouco fica embaixo (em cache), e o que muda muito, por último.",
      ],
      callout: { kind: "bom-saber", text: "`RUN --mount=type=cache,target=/root/.m2` guarda o repositório Maven entre builds, fora das camadas." },
      changes: ["ordem ruim: 3 passos refeitos, 5 minutos", "ordem boa: 2 passos, 41 s"],
      metrics: m13("3 MB", "3 de 4", "bad"),
      terminal: { suggest: [BUILD_CTX], outputs: { [BUILD_CTX]: BUILD_RUIM } },
      stage: stage([cadeiaRuim("r", "Ordem ruim · mudou uma linha", { from: "ok", copy: "bad", deps: "bad", pkg: "bad" }), cadeiaBoa("b", "Ordem boa · mudou uma linha", { from: "ok", pom: "ok", deps: "ok", src: "bad", pkg: "bad" })]),
    },
    // 8
    {
      kind: "tradeoff",
      nav: "Cache velho",
      title: "O cache é uma otimização, não uma garantia",
      body: [
        "Como o `RUN` só compara o texto, índices de pacotes e `latest` ficam congelados. Para renovar de verdade, use `--no-cache` (refaz tudo) e `--pull` (baixa a base de novo), ou mude o texto do comando.",
        "Builds de release rodam assim; builds do dia a dia confiam no cache. No CI, exporte e importe o cache (`--cache-to` e `--cache-from`), porque cada máquina começa vazia.",
      ],
      callout: { kind: "atencao", text: "`apt-get update` em um RUN e `apt-get install` em outro é o clássico do índice de pacotes velho." },
      cmd: NO_CACHE,
      metrics: m13("3 MB", "5 de 5", "warn"),
      terminal: { suggest: [NO_CACHE], outputs: { [NO_CACHE]: NO_CACHE_OUT } },
      stage: stage([
        stack("c", "Cache de 6 meses", [
          L("inst", "RUN apt-get install curl", "índice de pacotes velho", "ember", "warn"),
          L("upd", "RUN apt-get update", "chave igual: CACHED", "ember", "warn"),
          L("from", "FROM ubuntu:24.04", "chave a1f3…", "zinc", "ok"),
        ]),
        stack("n", "docker build --no-cache --pull", [
          L("inst", "RUN apt-get install curl", "refeito", "rune", "new"),
          L("upd", "RUN apt-get update", "refeito", "rune", "new"),
          L("from", "FROM ubuntu:24.04", "base baixada de novo", "rune", "new"),
        ]),
      ]),
    },
    // 9
    {
      kind: "resumo",
      nav: "Resumo",
      title: "Contexto pequeno, chaves em cadeia, ordem certa",
      body: [
        "O build envia o **contexto** (corte-o com `.dockerignore`), e cada instrução ganha uma chave: texto + chave anterior + conteúdo dos arquivos do `COPY`. Mudou um passo, refaz-se ele e tudo que vem depois.",
        "Então ordene do que muda menos para o que muda mais, lembre que o `RUN` não olha a rede e use `--no-cache --pull` quando precisar de um build fresco.",
      ],
      metrics: m13("3 MB", "2 de 5", "ok"),
      terminal: { suggest: [BUILD_CTX], outputs: { [BUILD_CTX]: BUILD_3 } },
      stage: stage([contexto(true), cadeiaBoa("b", "Ordem boa · mudou uma linha", { from: "ok", pom: "ok", deps: "ok", src: "bad", pkg: "bad" })]),
    },
  ],
};

// =====================================================================================
// Cena 14: ARG, ENV e usuário não-root
// =====================================================================================

const m14 = (a: string, b: string, tone?: Metric["tone"]): Metric[] => [
  { id: "a", label: "Segredo", value: a, tone },
  { id: "b", label: "Usuário do processo", value: b, tone: tone === "bad" ? "bad" : undefined },
];

const HIST_ARG = "docker history --no-trunc pedidos:1";
const HIST_ARG_OUT = [
  'RUN |1 TOKEN=s3gredo-123 /bin/sh -c echo "baixando com $TOKEN" > /dev/null # buildkit',
  "ENV MODO=prod",
  "ARG TOKEN=s3gredo-123",
  'CMD ["/bin/sh"]',
].join("\n");
const HIST_SECRET = "docker history --no-trunc pedidos:2";
const HIST_SECRET_OUT = ["RUN /bin/sh -c wc -c < /run/secrets/npm_token # buildkit", 'CMD ["/bin/sh"]'].join("\n");
const INSPECT_ENV = "docker image inspect pedidos:1 --format '{{json .Config.Env}}'";
const INSPECT_ENV_OUT = '["PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin","MODO=prod"]';
const ENV_CT = "docker run --rm pedidos:1 env";
const ENV_CT_OUT = ["PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin", "HOSTNAME=4c1f0a92e7b3", "MODO=prod", "HOME=/root"].join("\n");
const BUILD_SECRET = "docker build --secret id=npm_token,src=token.txt -t pedidos:2 .";
const BUILD_SECRET_OUT = [" => [2/2] RUN --mount=type=secret,id=npm_token wc -c < /run/secrets/npm_token   0.7s", " => => naming to docker.io/library/pedidos:2                          0.0s"].join("\n");
const RUN_ROOT = "docker run --rm -v \"$PWD:/app:ro\" -e MODO=prod pedidos:1 java /app/Ambiente.java";
const RUN_ROOT_OUT = ["modo=prod uid=0 usuario=root", "AVISO: o processo roda como root"].join("\n");
const RUN_USER = "docker run --rm -v \"$PWD:/app:ro\" -e MODO=prod pedidos:3 java /app/Ambiente.java";
const RUN_USER_OUT = "modo=prod uid=10001 usuario=?";
const CONF_USER = "docker image inspect pedidos:3 --format '{{.Config.User}}'";
const CONF_USER_OUT = "10001:10001";

export const argSegredoEUsuario: SceneDef = {
  title: "ENV, ARG e usuário não-root",
  summary: "Veja onde ARG e ENV ficam gravados, por que um segredo em ARG vaza no history e como o USER numérico tira o processo do root.",
  shell: "docker",
  goals: [
    { text: "Distinguir o escopo de ARG e de ENV", step: 3 },
    { text: "Ver o segredo em ARG vazar no docker history", step: 4 },
    { text: "Passar um segredo de build com --mount=type=secret", step: 6 },
    { text: "Rodar o processo com USER numérico", step: 8 },
  ],
  steps: [
    // 1
    {
      kind: "contexto",
      nav: "ARG e ENV",
      title: "Duas instruções para variáveis, dois tempos de vida",
      body: [
        "`ARG` define uma variável **do build** (`--build-arg`); `ENV` define uma variável da **imagem**, presente em todo container. Neste Dockerfile: `ARG TOKEN` para baixar uma dependência privada e `ENV MODO=prod` para a aplicação.",
        "Parecem inofensivas, mas as duas deixam rastros na imagem. O que muda é onde.",
      ],
      metrics: m14("-", "root"),
      terminal: { suggest: [INSPECT_ENV], outputs: { [INSPECT_ENV]: INSPECT_ENV_OUT } },
      stage: stage([
        stack("img", "Imagem pedidos:1", [
          L("run", "RUN ... $TOKEN", "baixa a dependência", "zinc"),
          L("env", "ENV MODO=prod", "vale no container", "mana", undefined, [{ name: "MODO=prod" }]),
          L("arg", "ARG TOKEN", "só no build", "arcane", undefined, [{ name: "TOKEN" }]),
          L("from", "FROM debian:12-slim", undefined, "zinc"),
        ]),
      ]),
    },
    // 2
    {
      kind: "conceito",
      nav: "ENV persiste",
      title: "O ENV fica gravado na imagem e em todo container",
      body: [
        "`ENV MODO=prod` entra na configuração da imagem (`Config.Env`) e é herdado por **todo container** criado dela. O `docker run -e MODO=dev` sobrescreve só aquele container.",
        "Isso é ótimo para configuração padrão e péssimo para segredo: qualquer um que rode `docker inspect` ou `env` o vê.",
      ],
      changes: ["+ container com MODO=prod"],
      metrics: m14("-", "root"),
      terminal: { suggest: [INSPECT_ENV, ENV_CT], outputs: { [INSPECT_ENV]: INSPECT_ENV_OUT, [ENV_CT]: ENV_CT_OUT } },
      stage: stage([
        stack("img", "Imagem pedidos:1", [
          L("env", "ENV MODO=prod", "Config.Env", "mana", "hi", [{ name: "MODO=prod" }]),
          L("arg", "ARG TOKEN", "só no build", "arcane", undefined, [{ name: "TOKEN" }]),
          L("from", "FROM debian:12-slim", undefined, "zinc"),
        ]),
        stack("ct", "Container", [L("p", "processo", "variáveis do ambiente", "rune", undefined, [{ name: "MODO=prod", tone: "info" }, { name: "PATH" }])]),
      ]),
    },
    // 3
    {
      kind: "conceito",
      nav: "ARG só no build",
      title: "O ARG não chega ao container",
      body: [
        "O valor do `ARG` existe durante o build e **não** aparece no ambiente do container: `docker run ... env` não mostra o `TOKEN`. Para levar um valor do build ao runtime, é preciso copiá-lo para um `ENV` (`ENV VERSAO=$VERSAO`).",
        "Um `ARG` antes do `FROM` vale só para a própria linha `FROM`. Cada estágio tem seu escopo.",
      ],
      metrics: m14("não está no container", "root"),
      terminal: { suggest: [ENV_CT], outputs: { [ENV_CT]: ENV_CT_OUT } },
      stage: stage([
        stack("img", "Imagem pedidos:1", [
          L("env", "ENV MODO=prod", "Config.Env", "mana", undefined, [{ name: "MODO=prod" }]),
          L("arg", "ARG TOKEN", "só no build", "arcane", "muted", [{ name: "TOKEN" }]),
          L("from", "FROM debian:12-slim", undefined, "zinc"),
        ]),
        stack("ct", "Container", [L("p", "processo", "sem TOKEN", "rune", "ok", [{ name: "MODO=prod", tone: "info" }])]),
      ]),
    },
    // 4
    {
      kind: "problema",
      nav: "Vaza no history",
      title: "Mas o valor do ARG fica escrito no histórico",
      body: [
        "O BuildKit grava o valor de cada `ARG` usado por um `RUN` na própria instrução do histórico. Com `--build-arg TOKEN=s3gredo-123`, o `docker history` mostra o token em texto puro, para qualquer pessoa que consiga baixar a imagem.",
        "Não é uma falha: é como `ARG` funciona. A conclusão é que **nada sensível vai em ARG nem em ENV**.",
      ],
      callout: { kind: "atencao", text: "O histórico é o primeiro lugar que uma ferramenta de varredura olha." },
      changes: ["TOKEN=s3gredo-123 visível no history"],
      cmd: HIST_ARG,
      metrics: m14("vazou", "root", "bad"),
      terminal: { suggest: [HIST_ARG], outputs: { [HIST_ARG]: HIST_ARG_OUT } },
      stage: stage([
        stack("img", "Imagem pedidos:1", [
          L("run", "RUN ... $TOKEN", "TOKEN=s3gredo-123", "rose", "bad", [{ name: "TOKEN=s3gredo-123", tone: "bad" }]),
          L("env", "ENV MODO=prod", "Config.Env", "mana", undefined, [{ name: "MODO=prod" }]),
          L("arg", "ARG TOKEN", "valor no history", "arcane", "warn", [{ name: "TOKEN=s3gredo-123", tone: "bad" }]),
          L("from", "FROM debian:12-slim", undefined, "zinc"),
        ]),
      ]),
    },
    // 5
    {
      kind: "problema",
      nav: "Apagar não resolve",
      title: "Apagar o segredo em outra camada não o remove",
      body: [
        "Um `RUN rm .npmrc` depois de criar o arquivo só adiciona um *whiteout* na camada nova (aula 5). A camada anterior, com o arquivo, continua na imagem, e quem baixa a imagem a extrai.",
        "O segredo precisa **nunca** ter sido escrito em uma camada. É para isso que existe o secret mount.",
      ],
      changes: ["+ whiteout de .npmrc", ".npmrc continua na camada anterior"],
      metrics: m14("continua na camada", "root", "bad"),
      stage: stage([
        stack("img", "Imagem pedidos:1", [
          L("rm", "RUN rm .npmrc", "whiteout", "zinc", "warn", [{ name: ".npmrc", whiteout: true }]),
          L("npmrc", "RUN echo $TOKEN > .npmrc", "o arquivo nasce aqui", "rose", "bad", [{ name: ".npmrc", tone: "bad" }]),
          L("from", "FROM node:22", undefined, "zinc"),
        ]),
      ]),
    },
    // 6
    {
      kind: "solucao",
      nav: "Secret mount",
      title: "RUN --mount=type=secret: o segredo só existe durante o passo",
      body: [
        "Com `RUN --mount=type=secret,id=npm_token`, o arquivo aparece em `/run/secrets/npm_token` **só durante aquele `RUN`**. Você entrega o valor no build: `docker build --secret id=npm_token,src=token.txt`.",
        "O histórico mostra só o texto do comando, sem o conteúdo, e nenhuma camada recebe o arquivo. Para o runtime, use arquivo montado ou o gerenciador de segredos da plataforma (aula 26).",
      ],
      changes: ["history sem o valor", "segredo fora das camadas"],
      cmd: BUILD_SECRET,
      metrics: m14("fora da imagem", "root", "ok"),
      terminal: { suggest: [BUILD_SECRET, HIST_SECRET], outputs: { [BUILD_SECRET]: BUILD_SECRET_OUT, [HIST_SECRET]: HIST_SECRET_OUT } },
      stage: stage([
        stack("img", "Imagem pedidos:2", [
          L("run", "RUN --mount secret", "lê /run/secrets/npm_token", "rune", "new", [{ name: "nenhum segredo", tone: "ok" }]),
          L("from", "FROM node:22", undefined, "zinc"),
        ]),
        stack("sec", "Durante o RUN", [L("tok", "/run/secrets/npm_token", "montado, não gravado", "sky", "hi", [{ name: "somente leitura" }])]),
      ]),
    },
    // 7
    {
      kind: "problema",
      nav: "Rodando como root",
      title: "Por padrão, o processo roda como UID 0",
      body: [
        "Sem `USER`, o processo do container é o **root** do container. Ele escreve em qualquer arquivo da imagem e nos volumes montados, e, se uma falha der controle da aplicação, o atacante herda isso.",
        "O programa de teste da aula imprime `uid=0` e avisa. O root do container não é o root do host, mas continua forte (capabilities, montagens, socket do Docker).",
      ],
      callout: { kind: "atencao", text: "Funcionar como root não é um motivo para rodar como root." },
      cmd: RUN_ROOT,
      metrics: m14("fora da imagem", "root (uid 0)", "bad"),
      terminal: { suggest: [RUN_ROOT, CONF_USER], outputs: { [RUN_ROOT]: RUN_ROOT_OUT, [CONF_USER]: "" } },
      stage: stage([
        stack("img", "Imagem pedidos:1", [L("cmd", "ENTRYPOINT java -jar", undefined, "zinc"), L("app", "COPY app.jar", "dono root", "arcane"), L("from", "FROM eclipse-temurin:21-jre", undefined, "zinc")]),
        stack("ct", "Container", [L("p", "java -jar app.jar", "uid=0 (root)", "rose", "bad", [{ name: "escreve em tudo", tone: "bad" }])]),
      ]),
    },
    // 8
    {
      kind: "solucao",
      nav: "USER 10001",
      title: "USER com UID numérico, e dono certo nos arquivos",
      body: [
        "Crie o usuário e declare `USER 10001:10001`. Use o **número**: o Kubernetes não consegue verificar o nome em `runAsNonRoot`. `COPY --chown=10001:10001` dá ao usuário só o que ele precisa escrever, e o resto continua do root, somente leitura para o processo.",
        "Dentro do container a JVM nem sabe o nome (`usuario=?`): o que vale é o UID. Confira com `docker image inspect --format '{{.Config.User}}'`.",
      ],
      changes: ["USER 10001:10001", "processo: uid 0 → uid 10001"],
      cmd: RUN_USER,
      metrics: m14("fora da imagem", "uid 10001", "ok"),
      terminal: { suggest: [RUN_USER, CONF_USER], outputs: { [RUN_USER]: RUN_USER_OUT, [CONF_USER]: CONF_USER_OUT } },
      stage: stage([
        stack("img", "Imagem pedidos:3", [
          L("user", "USER 10001:10001", "UID numérico", "rune", "new"),
          L("app", "COPY --chown=10001 app.jar", "só o necessário", "arcane"),
          L("from", "FROM eclipse-temurin:21-jre", undefined, "zinc"),
        ]),
        stack("ct", "Container", [L("p", "java -jar app.jar", "uid=10001", "rune", "ok", [{ name: "sem root", tone: "ok" }])]),
      ]),
    },
    // 9
    {
      kind: "resumo",
      nav: "Resumo",
      title: "Nada sensível em ARG ou ENV, e o processo fora do root",
      body: [
        "`ARG` é do build e fica no `docker history`; `ENV` é da imagem e fica em todo container. Para o build, **secret mount**; para o runtime, arquivo montado ou gerenciador de segredos.",
        "`USER` com UID numérico, `COPY --chown` só no que precisa de escrita, e a imagem confere com `Config.User`.",
      ],
      metrics: m14("fora da imagem", "uid 10001", "ok"),
      terminal: { suggest: [HIST_SECRET, CONF_USER], outputs: { [HIST_SECRET]: HIST_SECRET_OUT, [CONF_USER]: CONF_USER_OUT } },
      stage: stage([
        stack("img", "Imagem pedidos:3", [
          L("user", "USER 10001:10001", "UID numérico", "rune", "ok"),
          L("run", "RUN --mount=type=secret", "sem valor no history", "rune", "ok"),
          L("from", "FROM eclipse-temurin:21-jre", undefined, "zinc"),
        ]),
      ]),
    },
  ],
};

// =====================================================================================
// Cena 17: multi-stage para Java
// =====================================================================================

const m17 = (a: string, b: string, tone?: Metric["tone"]): Metric[] => [
  { id: "a", label: "Tamanho da imagem", value: a, tone },
  { id: "b", label: "Vai para o registry", value: b },
];

const IMAGES_17 = "docker images pedidos";
const IMAGES_1 = ["REPOSITORY   TAG   IMAGE ID       CREATED          SIZE", "pedidos      1     3e5b040eff53   10 seconds ago   652MB"].join("\n");
const IMAGES_2 = ["REPOSITORY   TAG   IMAGE ID       CREATED          SIZE", "pedidos      2     521712553322   10 seconds ago   191MB"].join("\n");
const IMAGES_3 = ["REPOSITORY   TAG   IMAGE ID       CREATED          SIZE", "pedidos      3     9a0b3c7d1e5f   10 seconds ago   89MB"].join("\n");
const BUILD_TARGET = "docker build --target build -t pedidos:build .";
const BUILD_TARGET_OUT = [" => [build 5/5] RUN mvn -B -o package -DskipTests                       38.2s", " => exporting to image                                                0.9s", " => => naming to docker.io/library/pedidos:build                      0.0s"].join("\n");
const JDEPS = "jdeps --print-module-deps --ignore-missing-deps --multi-release 21 app.jar";
const JDEPS_OUT = "java.base,java.logging,java.sql";
const EXTRACT = "java -Djarmode=tools -jar application.jar extract --layers --destination extracted";
const LS_EXTRACT = "ls extracted";
const LS_EXTRACT_OUT = ["application", "dependencies", "snapshot-dependencies", "spring-boot-loader"].join("\n");
const HIST_17 = "docker history pedidos:4";
const HIST_17_OUT = [
  "IMAGE          CREATED          CREATED BY                                      SIZE",
  "c41f9a07d3be   10 seconds ago   ENTRYPOINT [\"java\" \"-jar\" \"application.jar\"]      0B",
  "<missing>      10 seconds ago   COPY /builder/extracted/application/ ./         214kB",
  "<missing>      10 seconds ago   COPY /builder/extracted/snapshot-dependencies   0B",
  "<missing>      10 seconds ago   COPY /builder/extracted/spring-boot-loader/ ./  458kB",
  "<missing>      10 seconds ago   COPY /builder/extracted/dependencies/ ./        55.3MB",
].join("\n");

const single = (s: Status | undefined): LayerStack =>
  stack("um", "pedidos:1 · um estágio", [
    L("src", "fontes + target/", "35 MB", "zinc", s),
    L("m2", "~/.m2 (dependências)", "310 MB", "zinc", s),
    L("mvn", "Maven 3.9", "10 MB", "zinc", s),
    L("jdk", "JDK 21 completo", "290 MB", "ember", s),
    L("base", "base Ubuntu", "~ 7 MB", "zinc"),
  ]);

const buildStage = (status?: Status): LayerStack =>
  stack("build", "Estágio build (descartado)", [
    L("pkg", "RUN mvn package", "gera app.jar", "zinc", status),
    L("srcs", "COPY src ./src", undefined, "zinc", status),
    L("m2", "go-offline → ~/.m2", "310 MB", "zinc", status),
    L("jdk", "FROM maven + JDK 21", "~ 600 MB", "zinc", status),
  ]);

const runtimeStage = (id: string, label: string, layers: Layer[]): LayerStack => stack(id, label, layers);

export const multiStageParaJava: SceneDef = {
  title: "Multi-stage para Java: JDK no build, JRE no runtime",
  summary: "Do Dockerfile de um estágio e 650 MB para um runtime enxuto: JRE, jlink e o JAR em camadas, com o efeito de cada degrau no tamanho e no registry.",
  shell: "docker",
  goals: [
    { text: "Ver o que um estágio único carrega sem necessidade", step: 2 },
    { text: "Separar build e runtime com multi-stage", step: 3 },
    { text: "Reduzir ainda mais com jlink", step: 5 },
    { text: "Usar o JAR em camadas para o cache do registry", step: 7 },
  ],
  steps: [
    // 1
    {
      kind: "contexto",
      nav: "Um estágio",
      title: "Um Dockerfile de um estágio carrega o build inteiro",
      body: [
        "O primeiro Dockerfile da `pedidos-api` parte da imagem do Maven, copia o projeto, roda `mvn package` e executa o JAR. Funciona, e a imagem final tem cerca de **650 MB**.",
        "Os números desta cena são ordens de grandeza: variam com a base, a versão e as dependências da sua aplicação.",
      ],
      metrics: m17("~ 650 MB", "650 MB"),
      terminal: { suggest: [IMAGES_17], outputs: { [IMAGES_17]: IMAGES_1 } },
      stage: stage([single(undefined)]),
    },
    // 2
    {
      kind: "problema",
      nav: "O que sobra",
      title: "Quase nada daquilo é necessário para rodar",
      body: [
        "Para executar o JAR bastam uma JVM e o próprio JAR. O restante (fontes, repositório `~/.m2`, Maven e o compilador do JDK) é peso morto: baixado em todo nó, e uma ferramenta a mais para quem invadir o container.",
        "O ideal seria usar essas camadas no build e **não** entregá-las.",
      ],
      callout: { kind: "atencao", text: "Tudo o que está na imagem final é baixado em cada nó e pode ser usado contra você." },
      metrics: m17("~ 650 MB", "650 MB", "bad"),
      stage: stage([single("bad")]),
    },
    // 3
    {
      kind: "solucao",
      nav: "Dois estágios",
      title: "Multi-stage: compile em um estágio, copie o JAR para outro",
      body: [
        "Cada `FROM` abre um estágio. O estágio `build` tem Maven e JDK; o estágio final parte de `eclipse-temurin:21-jre` e recebe só o resultado com `COPY --from=build`.",
        "O estágio `build` não vai para o registry: só o último compõe a imagem. As camadas dele ficam no cache de build, e o `--target build` permite construí-lo sozinho para depurar.",
      ],
      changes: ["+ estágio de runtime: JRE + app.jar", "o estágio build deixa de ir para a imagem"],
      cmd: "docker build -t pedidos:2 .",
      metrics: m17("~ 190 MB", "190 MB", "ok"),
      terminal: { suggest: [BUILD_TARGET, IMAGES_17], outputs: { [BUILD_TARGET]: BUILD_TARGET_OUT, [IMAGES_17]: IMAGES_2 } },
      stage: stage(
        [
          buildStage("muted"),
          runtimeStage("rt", "pedidos:2 · runtime", [
            L("user", "USER 10001", undefined, "rune", "new"),
            L("jar", "app.jar", "40 MB", "arcane", "new"),
            L("jre", "JRE 21", "~ 150 MB", "ember"),
          ]),
        ],
        [{ from: "build", to: "rt", label: "COPY --from=build" }],
      ),
    },
    // 4
    {
      kind: "conceito",
      nav: "Só o último",
      title: "O que chega ao registry é só o estágio final",
      body: [
        "O estágio `build` pesa mais de 600 MB, mas é descartado. A imagem enviada tem a JRE (sem compilador, sem Maven) e o JAR: cerca de **190 MB**, um terço da anterior.",
        "Uma consequência: a imagem de JRE não roda `java Arquivo.java` (falta o `jdk.compiler`) e não traz `jcmd` nem `jstack`. Para depurar, anexe um container de diagnóstico com um JDK.",
      ],
      metrics: m17("~ 190 MB", "190 MB", "ok"),
      terminal: { suggest: [IMAGES_17], outputs: { [IMAGES_17]: IMAGES_2 } },
      stage: stage([
        runtimeStage("rt", "pedidos:2 · runtime", [
          L("user", "USER 10001", undefined, "rune"),
          L("jar", "app.jar", "40 MB", "arcane"),
          L("jre", "JRE 21", "~ 150 MB", "ember"),
        ]),
      ]),
    },
    // 5
    {
      kind: "conceito",
      nav: "jlink",
      title: "jdeps e jlink montam uma JRE sob medida",
      body: [
        "O `jdeps` lista os módulos da plataforma que o JAR usa (`java.base,java.logging,java.sql`) e o `jlink` gera uma JRE com **só esses módulos**, sem símbolos de depuração nem manuais. Sobre uma base mínima, a imagem cai para cerca de **90 MB**.",
        "O `jdeps` não vê reflexão nem `ServiceLoader`: revise a lista (um `jdk.crypto.ec` esquecido quebra o TLS) e teste a imagem.",
      ],
      callout: { kind: "bom-saber", text: "Com jlink, a atualização de segurança da JVM vira um rebuild da sua imagem." },
      changes: ["JRE completa → JRE do jlink", "~ 190 MB → ~ 90 MB"],
      cmd: JDEPS,
      metrics: m17("~ 90 MB", "90 MB", "ok"),
      terminal: { suggest: [JDEPS, IMAGES_17], outputs: { [JDEPS]: JDEPS_OUT, [IMAGES_17]: IMAGES_3 } },
      stage: stage([
        runtimeStage("rt", "pedidos:3 · jlink", [
          L("user", "USER 10001", undefined, "rune"),
          L("jar", "app.jar", "40 MB", "arcane"),
          L("jre", "JRE do jlink", "~ 40 MB", "ember", "new", [{ name: "java.base" }, { name: "java.sql" }]),
          L("base", "debian:12-slim", "~ 10 MB", "zinc"),
        ]),
      ]),
    },
    // 6
    {
      kind: "problema",
      nav: "Fat jar",
      title: "O fat jar muda inteiro a cada commit",
      body: [
        "Um Spring Boot *fat jar* tem as dependências **dentro** do arquivo: 60 MB que mudam como um bloco único quando você altera 200 KB de código. Cada release cria uma camada de 60 MB nova no registry e em cada nó.",
        "O cache de build ajuda localmente, mas no `docker pull` os nós baixam os 60 MB de novo.",
      ],
      metrics: m17("-", "60 MB por release", "bad"),
      stage: stage([
        stack("v1", "Release 1", [L("jar", "app.jar (fat)", "60 MB", "arcane"), L("jre", "JRE 21", undefined, "ember")]),
        stack("v2", "Release 2 · 200 KB de código", [L("jar", "app.jar (fat)", "60 MB", "rose", "bad"), L("jre", "JRE 21", undefined, "ember", "ok")]),
      ]),
    },
    // 7
    {
      kind: "solucao",
      nav: "JAR em camadas",
      title: "Extraia o JAR em camadas, da que muda menos à que muda mais",
      body: [
        "`java -Djarmode=tools -jar application.jar extract --layers` separa `dependencies/`, `spring-boot-loader/`, `snapshot-dependencies/` e `application/`. Cada uma vira um `COPY` próprio.",
        "Agora a release 2 reescreve só a camada `application/` (200 KB). As dependências (55 MB) têm o mesmo digest: o cache de build as reaproveita e o nó que já as tem **não as baixa de novo**.",
      ],
      changes: ["JAR em 4 camadas", "release 2 reenvia só application/ (200 KB)"],
      cmd: EXTRACT,
      metrics: m17("-", "200 KB por release", "ok"),
      terminal: { suggest: [LS_EXTRACT, HIST_17], outputs: { [EXTRACT]: "", [LS_EXTRACT]: LS_EXTRACT_OUT, [HIST_17]: HIST_17_OUT } },
      stage: stage([
        stack("v1", "Release 1", [
          L("app", "application/", "214 KB", "arcane"),
          L("snap", "snapshot-dependencies/", "0 B", "sky"),
          L("loader", "spring-boot-loader/", "458 KB", "sky"),
          L("dep", "dependencies/", "55 MB", "sky"),
        ]),
        stack("v2", "Release 2", [
          L("app", "application/", "214 KB (novo)", "rune", "new"),
          L("snap", "snapshot-dependencies/", "mesmo digest", "sky", "muted"),
          L("loader", "spring-boot-loader/", "mesmo digest", "sky", "muted"),
          L("dep", "dependencies/", "mesmo digest", "sky", "muted"),
        ]),
      ]),
    },
    // 8
    {
      kind: "tradeoff",
      nav: "O que se perde",
      title: "Cada degrau troca tamanho por alguma coisa",
      body: [
        "**Um estágio:** simples, e pesado. **Multi-stage com JRE:** a escolha segura. **jlink:** o menor, mas você mantém a sua distribuição de JRE e revisa os módulos.",
        "Distroless ou Alpine reduzem mais a superfície, ao custo de shell e de diferenças de libc. Escolha pelo que o seu time consegue depurar às 3 da manhã, e meça: o que importa é o que se transfere.",
      ],
      metrics: m17("650 → 190 → 90 MB", "depende do degrau"),
      terminal: { suggest: [IMAGES_17], outputs: { [IMAGES_17]: IMAGES_3 } },
      stage: stage([
        stack("s1", "Um estágio · 650 MB", [L("a", "JDK + Maven", "tudo", "zinc", "bad")]),
        stack("s2", "JRE · 190 MB", [L("a", "JRE + JAR", "sem compilador", "ember", "ok")]),
        stack("s3", "jlink · 90 MB", [L("a", "JRE sob medida", "você a mantém", "ember", "hi")]),
      ]),
    },
    // 9
    {
      kind: "resumo",
      nav: "Resumo",
      title: "Compile em um estágio, entregue o mínimo",
      body: [
        "**Multi-stage** deixa Maven, JDK e fontes no estágio de build; o runtime recebe o JAR em uma JRE (`eclipse-temurin:21-jre`) ou em uma JRE do **jlink**. De 650 para 190 e depois ~90 MB, em ordem de grandeza.",
        "O **JAR em camadas** faz o cache funcionar também no `docker pull`: a cada release, só a camada `application/` é nova. E configure `-XX:MaxRAMPercentage` para a JVM respeitar o limite do container.",
      ],
      metrics: m17("~ 90 MB", "200 KB por release", "ok"),
      terminal: { suggest: [HIST_17], outputs: { [HIST_17]: HIST_17_OUT } },
      stage: stage([
        stack("fim", "pedidos:4 · imagem final", [
          L("app", "application/", "214 KB", "arcane", "new"),
          L("dep", "dependencies/", "55 MB", "sky"),
          L("jre", "JRE do jlink", "~ 40 MB", "ember"),
          L("user", "USER 10001", undefined, "rune"),
        ]),
      ]),
    },
  ],
};
