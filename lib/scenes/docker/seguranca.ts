/**
 * Cenas do módulo "Segurança de containers" da trilha Docker.
 * capabilitiesSeccompERootless: isométrico, shell docker (capabilities-seccomp-e-rootless).
 * assinaturaSbomSecretsEContexto: sequência, shell docker (assinatura-sbom-secrets-e-contexto).
 */
import type { IsoEntity, Metric, SceneDef, SceneStep, SeqLane, SeqMessage, SeqNote, Status } from "../types";
import { box, flow, link, zone } from "../kit/common";
import { container } from "../kit/docker";

/** (u, v) em colunas e linhas da TELA -> (x, y) da grade isométrica. u = x - y; v = x + y. */
const at = (u: number, v: number): [number, number] => [(v + u) / 2, (v - u) / 2];

type Tone4 = "ok" | "warn" | "bad" | "info";

// =====================================================================================
// Cena 25: capabilities, seccomp e rootless (iso)
// =====================================================================================

type Q25 = {
  /** Camadas entre o processo e o kernel. */
  filtros?: boolean;
  capsLabel?: string;
  capsStatus?: Status;
  seccompStatus?: Status;
  /** Bind mounts perigosos. */
  disco?: boolean;
  sock?: boolean;
  apiStatus?: Status;
  apiBadge?: string;
  apiLabel?: string;
  kernelBadge?: string;
  ro?: boolean;
};

function entidades25(q: Q25): IsoEntity[] {
  const out: IsoEntity[] = [zone("host", ...at(0, 0), 9, 9, { label: "host", tone: "zinc" })];
  out.push(container("api", ...at(-7, 9), q.apiLabel ?? "api", { image: "loja/api:1.0", status: "Up 3 minutes", age: "3 minutes" }, { status: q.apiStatus, badges: q.apiBadge ? [{ text: q.apiBadge, tone: q.apiStatus === "bad" ? "bad" : "info" }] : undefined }));
  out.push(box("kernel", ...at(7, 9), "cpu", "kernel", { size: "sm", tone: "sky", badges: q.kernelBadge ? [{ text: q.kernelBadge, tone: "info" }] : undefined }));
  if (q.filtros) {
    out.push(box("caps", ...at(-3.5, 9), "key", q.capsLabel ?? "capabilities", { size: "sm", tone: "ember", status: q.capsStatus }));
    out.push(box("sec", ...at(0, 9), "shield", "seccomp", { size: "sm", tone: "violet", status: q.seccompStatus }));
    out.push(box("lsm", ...at(3.5, 9), "lock", "AppArmor", { size: "sm", tone: "arcane" }));
  }
  if (q.disco) out.push(box("disco", ...at(3.2, 14.5), "hard-drive", "/etc/shadow", { size: "sm", tone: "rose", status: "bad" }));
  if (q.sock) out.push(box("sock", ...at(-3.2, 14.5), "file", "docker.sock", { size: "sm", tone: "rose", status: "bad" }));
  return out;
}

const m25 = (a: string, b: string, c: string, tone?: Metric["tone"]): Metric[] => [
  { id: "a", label: "UID no container", value: a },
  { id: "b", label: "Capabilities", value: b, tone },
  { id: "c", label: "Alcance no host", value: c },
];

const ID25 = "docker run --rm alpine id";
const ID25_OUT = "uid=0(root) gid=0(root) groups=0(root),1(bin),2(daemon),3(sys),4(adm),6(disk),10(wheel),11(floppy),20(dialout),26(tape),27(video)";
const PS25 = "ps -o user,pid,comm -C java";
const PS25_OUT = ["USER       PID COMMAND", "root      4231 java"].join("\n");
const CAPS25 = "docker run --rm loja/caps java /app/Caps.java";
const CAPS25_OUT = [
  "CapEff=00000000a80425fb -> 14 capabilities",
  "[CHOWN, DAC_OVERRIDE, FOWNER, FSETID, KILL, SETGID, SETUID, SETPCAP, NET_BIND_SERVICE, NET_RAW, SYS_CHROOT, MKNOD, AUDIT_WRITE, SETFCAP]",
  "NoNewPrivs: 0 Seccomp: 2",
].join("\n");
const CAPS25_DROP = "docker run --rm --cap-drop ALL --cap-add NET_BIND_SERVICE loja/caps java /app/Caps.java";
const CAPS25_DROP_OUT = ["CapEff=0000000000000400 -> 1 capabilities", "[NET_BIND_SERVICE]", "NoNewPrivs: 0 Seccomp: 2"].join("\n");
const CHOWN25 = "docker run --rm --cap-drop ALL alpine chown 1000 /etc/hostname";
const CHOWN25_OUT = "chown: /etc/hostname: Operation not permitted";
const UNSHARE25 = "docker run --rm alpine unshare --user --map-root-user id";
const UNSHARE25_OUT = "unshare: unshare(0x10000000): Operation not permitted";
const UNCONF25 = "docker run --rm --security-opt seccomp=unconfined alpine unshare --user --map-root-user id";
const UNCONF25_OUT = "uid=0(root) gid=0(root) groups=0(root),65534(nobody)";
const PRIV25 = "docker run --rm --privileged loja/caps java /app/Caps.java";
const PRIV25_OUT = ["CapEff=000001ffffffffff -> 41 capabilities", "[CHOWN, DAC_OVERRIDE, DAC_READ_SEARCH, FOWNER, ... CHECKPOINT_RESTORE]", "NoNewPrivs: 0 Seccomp: 0"].join("\n");
const SHADOW25 = "docker run --rm -v /etc:/h:ro alpine ls -ln /h/shadow";
const SHADOW25_OUT = "-rw-r-----    1 0        42             300 Jul 28 11:35 /h/shadow";
const NNP25 = "docker run --rm --security-opt no-new-privileges alpine grep NoNewPrivs /proc/1/status";
const NNP25_OUT = "NoNewPrivs:\t1";
const RO25 = "docker run --rm --read-only --tmpfs /tmp alpine sh -c 'touch /x; touch /tmp/ok && echo tmp-ok'";
const RO25_OUT = ["touch: /x: Read-only file system", "tmp-ok"].join("\n");
const USER25 = "docker run --rm --user 10001:10001 alpine id";
const USER25_OUT = "uid=10001 gid=10001 groups=10001";

export const capabilitiesSeccompERootless: SceneDef = {
  title: "Capabilities, seccomp e rootless",
  summary: "Root dentro do container é o UID 0 do host, contido por capabilities, seccomp e AppArmor; veja como reduzi-las, quando o risco vira real (docker.sock, privileged) e o que userns-remap e rootless mudam.",
  shell: "docker",
  goals: [
    { text: "Entender que o root do container é o do host", step: 2 },
    { text: "Ver as camadas que o contêm (caps, seccomp, LSM)", step: 3 },
    { text: "Aplicar --cap-drop ALL e no-new-privileges", step: 5 },
    { text: "Distinguir userns-remap de rootless", step: 9 },
  ],
  steps: [
    // 1
    {
      kind: "problema",
      nav: "Sou root?",
      title: "Dentro do container, o processo é root",
      body: [
        "`docker run alpine id` mostra `uid=0(root)`. A `loja-api` roda assim, e a pergunta é: o que esse \"root\" consegue fazer? A resposta depende de camadas que a maioria das pessoas nunca olhou.",
        "A aula 1 mostrou que o container é um processo do host. Aqui entra o cinto de segurança: o que o kernel permite a esse processo.",
      ],
      metrics: m25("0 (root)", "?", "?", "warn"),
      terminal: { suggest: [ID25], outputs: { [ID25]: ID25_OUT } },
      focus: ["api", "kernel"],
      stage: { mode: "iso", entities: entidades25({ apiBadge: "UID 0" }), flows: [flow("api", "kernel", 1)] },
    },
    // 2
    {
      kind: "conceito",
      nav: "Mesmo UID 0",
      title: "Sem user namespace, o UID 0 do container é o UID 0 do host",
      body: [
        "O kernel não traduz o UID: no host, o `java` do container aparece como processo do **root** (`ps` mostra `root 4231 java`). A fronteira não é o UID, e sim **tudo o que restringe esse processo**.",
        "Se essas restrições forem removidas (um `--privileged`, uma montagem do `/`, o `docker.sock`), o root do container age como root do host.",
      ],
      callout: { kind: "chave", text: "Container não é uma fronteira de segurança por si só: a defesa é a soma das camadas configuradas." },
      changes: ["UID 0 do container = UID 0 do host"],
      metrics: m25("0 (root)", "14 (padrão)", "limitado pelas camadas", "warn"),
      terminal: { suggest: [PS25], outputs: { [PS25]: PS25_OUT } },
      focus: ["api", "kernel"],
      stage: { mode: "iso", entities: entidades25({ apiBadge: "UID 0", kernelBadge: "root = UID 0" }), flows: [flow("api", "kernel", 2)] },
    },
    // 3
    {
      kind: "conceito",
      nav: "As camadas",
      title: "Entre o processo e o kernel, três filtros",
      body: [
        "**Capabilities** dividem o poder do root em ~40 pedaços e o Docker entrega só 14. O **seccomp** filtra as chamadas de sistema (o perfil padrão bloqueia cerca de 44 de mais de 300, segundo a documentação). **AppArmor** ou **SELinux** limitam o acesso a arquivos e recursos.",
        "Cada syscall do processo atravessa os três antes de chegar ao kernel. Os namespaces e cgroups das aulas 1 e 2 completam o quadro.",
      ],
      changes: ["+ capabilities", "+ seccomp", "+ AppArmor / SELinux"],
      metrics: m25("0 (root)", "14", "filtrado", "ok"),
      terminal: { suggest: [CAPS25], outputs: { [CAPS25]: CAPS25_OUT } },
      focus: ["api", "caps", "sec", "lsm", "kernel"],
      stage: { mode: "iso", entities: entidades25({ filtros: true, apiBadge: "UID 0" }), flows: [flow("api", "kernel", 2, { via: ["caps", "sec", "lsm"] })] },
    },
    // 4
    {
      kind: "conceito",
      nav: "As 14 do padrão",
      title: "A lista padrão: 14 capabilities",
      body: [
        "`CHOWN, DAC_OVERRIDE, FOWNER, FSETID, KILL, SETGID, SETUID, SETPCAP, NET_BIND_SERVICE, NET_RAW, SYS_CHROOT, MKNOD, AUDIT_WRITE, SETFCAP`. O `CapEff` do processo vale `a80425fb`. Ficam de fora `SYS_ADMIN`, `NET_ADMIN`, `SYS_MODULE` e `SYS_PTRACE`.",
        "Uma API Java que escuta em uma porta alta e fala com um banco não precisa de **nenhuma** delas.",
      ],
      changes: ["capabilities: 14 (padrão)"],
      metrics: m25("0 (root)", "14", "filtrado", "warn"),
      terminal: { suggest: [CAPS25], outputs: { [CAPS25]: CAPS25_OUT } },
      focus: ["caps"],
      stage: { mode: "iso", entities: entidades25({ filtros: true, capsLabel: "14 caps", capsStatus: "warn", apiBadge: "UID 0" }), flows: [flow("api", "kernel", 2, { via: ["caps", "sec", "lsm"] })] },
    },
    // 5
    {
      kind: "solucao",
      nav: "cap-drop ALL",
      title: "--cap-drop ALL e devolver só o necessário",
      body: [
        "`--cap-drop ALL --cap-add NET_BIND_SERVICE` deixa 1 capability (`CapEff=0x400`). Um `chown` dentro do container falha com `Operation not permitted`, em vez de funcionar. `--security-opt no-new-privileges` impede ganhar privilégios por `setuid`.",
        "É a política do menor privilégio: comece sem nada e acrescente só o que um erro concreto exigir.",
      ],
      callout: { kind: "bom-saber", text: "`--privileged` é o oposto: todas as 41 capabilities, sem seccomp. Evite-o." },
      changes: ["capabilities: 14 → 1", "chown recusado"],
      metrics: m25("0 (root)", "1", "mínimo", "ok"),
      cmd: CAPS25_DROP,
      terminal: { suggest: [CAPS25_DROP, CHOWN25, NNP25], outputs: { [CAPS25_DROP]: CAPS25_DROP_OUT, [CHOWN25]: CHOWN25_OUT, [NNP25]: NNP25_OUT } },
      focus: ["caps", "api"],
      stage: {
        mode: "iso",
        entities: entidades25({ filtros: true, capsLabel: "1 cap", capsStatus: "ok", apiBadge: "UID 0" }),
        flows: [flow("api", "kernel", 1, { via: ["caps", "sec", "lsm"] }), flow("api", "caps", 1, { kind: "bad" })],
      },
    },
    // 6
    {
      kind: "conceito",
      nav: "Seccomp",
      title: "O seccomp bloqueia syscalls sem aviso",
      body: [
        "O perfil padrão é uma lista de permissões. `unshare --user`, que cria um user namespace, falha com `Operation not permitted`; com `--security-opt seccomp=unconfined`, funciona. O `Seccomp: 2` no `/proc/self/status` indica que o filtro está ativo.",
        "Não desligue o filtro para \"resolver\" um erro: descubra qual syscall é negada e use um perfil próprio (`--security-opt seccomp=perfil.json`) que libera só ela.",
      ],
      changes: ["unshare bloqueado pelo seccomp", "unconfined remove o filtro"],
      metrics: m25("0 (root)", "1", "mínimo", "ok"),
      terminal: { suggest: [UNSHARE25, UNCONF25], outputs: { [UNSHARE25]: UNSHARE25_OUT, [UNCONF25]: UNCONF25_OUT } },
      focus: ["sec", "api"],
      stage: {
        mode: "iso",
        entities: entidades25({ filtros: true, capsLabel: "1 cap", seccompStatus: "bad", apiBadge: "UID 0" }),
        flows: [flow("api", "sec", 2, { via: ["caps"], kind: "bad" })],
      },
    },
    // 7
    {
      kind: "problema",
      nav: "Quando é perigoso",
      title: "O risco real: montagens, docker.sock e --privileged",
      body: [
        "Com `-v /etc:/h`, o root do container lê o `/etc/shadow` do host, de dono `root`. Com o `docker.sock` montado, o container cria outro container privilegiado com o `/` do host: é root no host. Com `--privileged`, todas as capabilities, sem seccomp.",
        "Nesses três casos, as camadas da cena 3 deixam de proteger o que importa.",
      ],
      callout: { kind: "atencao", text: "Montar o docker.sock equivale a dar root no host. Use um proxy de socket com permissões limitadas." },
      changes: ["+ /etc/shadow do host acessível", "+ docker.sock montado"],
      metrics: m25("0 (root)", "14 ou 41", "o host inteiro", "bad"),
      terminal: { suggest: [SHADOW25, PRIV25], outputs: { [SHADOW25]: SHADOW25_OUT, [PRIV25]: PRIV25_OUT } },
      focus: ["api", "disco", "sock"],
      stage: {
        mode: "iso",
        entities: entidades25({ filtros: true, disco: true, sock: true, apiStatus: "bad", apiBadge: "UID 0" }),
        flows: [flow("api", "disco", 2, { kind: "bad" }), flow("api", "sock", 2, { kind: "bad" })],
      },
    },
    // 8
    {
      kind: "solucao",
      nav: "Linha de base",
      title: "A linha de base: usuário, rootfs somente leitura e sem novos privilégios",
      body: [
        "`user: 10001:10001` (UID sem privilégio), `read_only: true` com `tmpfs` só onde a aplicação grava, `cap_drop: [ALL]` e `no-new-privileges`. Uma escrita fora do `tmpfs` falha com `Read-only file system`, e um atacante não planta binários.",
        "Nenhuma dessas opções exige alterar o código, só a configuração do serviço.",
      ],
      changes: ["user não-root", "rootfs somente leitura", "sem docker.sock nem privileged"],
      metrics: m25("10001", "0", "só o /tmp", "ok"),
      terminal: { suggest: [USER25, RO25], outputs: { [USER25]: USER25_OUT, [RO25]: RO25_OUT } },
      focus: ["api", "caps"],
      stage: {
        mode: "iso",
        entities: entidades25({ filtros: true, capsLabel: "0 cap", capsStatus: "ok", apiLabel: "api (ro)", apiBadge: "UID 10001" }),
        flows: [flow("api", "kernel", 1, { via: ["caps", "sec", "lsm"] })],
      },
    },
    // 9
    {
      kind: "tradeoff",
      nav: "userns e rootless",
      title: "userns-remap e rootless: o root do container deixa de ser root",
      body: [
        "Com **userns-remap**, o daemon (ainda root) mapeia o UID 0 do container para um UID sem privilégios do host, de uma faixa do `/etc/subuid`. Uma fuga do container deixa o atacante como um usuário comum.",
        "No **rootless**, o próprio `dockerd` roda sem root, em um user namespace. Custos: portas abaixo de 1024, rede por RootlessKit com `slirp4netns`, dependências de storage e cgroup v2 com delegação.",
      ],
      callout: { kind: "bom-saber", text: "Rootless protege também contra uma falha no próprio dockerd. A documentação lista os requisitos e as restrições." },
      changes: ["UID 0 do container → UID 100000 no host"],
      metrics: m25("0 → 100000", "limitadas", "um usuário comum", "ok"),
      focus: ["api", "kernel"],
      stage: { mode: "iso", entities: entidades25({ filtros: true, apiBadge: "0 → 100000", kernelBadge: "UID 100000" }), flows: [flow("api", "kernel", 2, { via: ["caps", "sec", "lsm"] })] },
    },
    // 10
    {
      kind: "resumo",
      nav: "Resumo",
      title: "Menos privilégio em cada camada",
      body: [
        "Sem userns, o root do container é o root do host, contido por **capabilities** (14 por padrão; `--cap-drop ALL`), **seccomp**, **AppArmor ou SELinux**, `no-new-privileges` e rootfs somente leitura. O que o derruba: `--privileged`, `/` montado e `docker.sock`.",
        "Para ir além: usuário não-root, **userns-remap** ou **rootless**. A próxima aula trata do que protege a imagem e os segredos.",
      ],
      metrics: m25("10001", "0", "mínimo", "ok"),
      terminal: { suggest: [CAPS25_DROP], outputs: { [CAPS25_DROP]: CAPS25_DROP_OUT } },
      focus: ["api", "caps", "kernel"],
      stage: { mode: "iso", entities: entidades25({ filtros: true, capsLabel: "0 cap", capsStatus: "ok", apiBadge: "UID 10001" }), flows: [flow("api", "kernel", 1, { via: ["caps", "sec", "lsm"] })] },
    },
  ],
};

// =====================================================================================
// Cena 26: assinatura, SBOM, secrets e contexto (sequência)
// =====================================================================================

const msg = (id: string, from: string, to: string, at0: number, label: string, o: Partial<SeqMessage> = {}): SeqMessage => ({ id, from, to, at: at0, label, ...o });
const nota = (lane: string, at0: number, text: string, tone: Tone4 = "info"): SeqNote => ({ lane, at: at0, text, tone });
const st = (text: string, tone?: Tone4) => ({ text, tone });

type SeqStage = Extract<SceneStep["stage"], { mode: "sequence" }>;
const LANES26: SeqLane[] = [
  { id: "ci", label: "CI / você", icon: "terminal", tone: "mana" },
  { id: "reg", label: "registry", icon: "cloud", tone: "sky" },
  { id: "sig", label: "Sigstore", icon: "key", tone: "arcane" },
  { id: "dep", label: "deploy", icon: "ship", tone: "ember" },
  { id: "app", label: "container", icon: "container", tone: "violet" },
];
const s26 = (messages: SeqMessage[], o: Partial<SeqStage> = {}): SceneStep["stage"] => ({ mode: "sequence", lanes: LANES26, messages, ...o });

// 1: a tag mutável
const T0 = msg("t0", "ci", "reg", 0, "push loja-api:1.4.2", { tone: "ok" });
const T1 = msg("t1", "reg", "reg", 2, "outra imagem enviada sob :1.4.2", { tone: "bad" });
const T2 = msg("t2", "dep", "reg", 4, "pull loja-api:1.4.2", { tone: "ctrl" });
const T3 = msg("t3", "reg", "dep", 6, "imagem trocada, sem prova de autoria", { tone: "bad" });
// 2: sbom + provenance
const B0 = msg("b0", "ci", "ci", 0, "buildx build --sbom --provenance", { tone: "ctrl" });
const B1 = msg("b1", "ci", "reg", 2, "push: imagem + SBOM (SPDX) + provenance (SLSA)", { tone: "ok" });
// 3: scan
const V0 = msg("v0", "ci", "ci", 4, "trivy: 0 críticas com correção", { tone: "ok" });
// 4: assinatura keyless
const S0 = msg("s0", "ci", "sig", 6, "token OIDC do workflow", { tone: "ctrl" });
const S1 = msg("s1", "sig", "ci", 8, "certificado de vida curta (Fulcio)", { tone: "ok" });
const S2 = msg("s2", "ci", "reg", 10, "cosign sign: assinatura do digest", { tone: "ok" });
const S3 = msg("s3", "ci", "sig", 12, "entrada no log Rekor", { tone: "data" });
// 6: verificação
const D0 = msg("d0", "dep", "reg", 14, "pull @sha256:a1b2... + assinatura", { tone: "ctrl" });
const D1 = msg("d1", "dep", "sig", 16, "cosign verify: identidade + Rekor", { tone: "ok" });
const D2 = msg("d2", "dep", "app", 18, "start (assinatura válida)", { tone: "ok" });
// 7: falha na verificação
const F0 = msg("f0", "dep", "reg", 14, "pull @sha256:ff00...", { tone: "ctrl" });
const F1 = msg("f1", "dep", "sig", 16, "cosign verify", { tone: "ctrl" });
const F2 = msg("f2", "sig", "dep", 18, "no matching signatures", { tone: "bad" });
const F3 = msg("f3", "dep", "app", 20, "deploy recusado", { tone: "bad", lost: true });
// 8: segredos
const E0 = msg("e0", "dep", "app", 0, "run -e DB_PASSWORD=s3nh4", { tone: "bad" });
const E1 = msg("e1", "app", "app", 2, "visível em docker inspect e /proc/1/environ", { tone: "bad" });
const E2 = msg("e2", "dep", "app", 5, "secrets: /run/secrets/db_password", { tone: "ok" });
const E3 = msg("e3", "app", "app", 7, "lê DB_PASSWORD_FILE; só o caminho no env", { tone: "ok" });
// 9: context
const C0 = msg("c0", "ci", "dep", 0, "docker --context prod compose up -d", { detail: "ssh://deploy@203.0.113.20", tone: "ctrl" });
const C1 = msg("c1", "dep", "reg", 4, "pull da imagem verificada", { tone: "ctrl" });
const C2 = msg("c2", "dep", "app", 6, "start no servidor de produção", { tone: "ok" });

const m26 = (a: string, b: string, tone?: Metric["tone"]): Metric[] => [
  { id: "a", label: "Imagem", value: a, tone },
  { id: "b", label: "Prova", value: b },
];

const BUILD26 = "docker buildx build --sbom=true --provenance=mode=max --push -t ghcr.io/acme/loja-api:1.4.2 .";
const BUILD26_OUT = ["#12 exporting attestation manifest sha256:5c1e...", "#12 pushing manifest for ghcr.io/acme/loja-api:1.4.2", "#12 DONE 2.1s"].join("\n");
const SIGN26 = "cosign sign --yes ghcr.io/acme/loja-api@sha256:a1b2c3";
const SIGN26_OUT = ["Generating ephemeral keys...", "Retrieving signed certificate...", "tlog entry created with index: 1234567", "Pushing signature to: ghcr.io/acme/loja-api"].join("\n");
const VERIFY26 = "cosign verify ghcr.io/acme/loja-api@sha256:a1b2c3 --certificate-identity-regexp '^https://github.com/acme/loja-api/' --certificate-oidc-issuer https://token.actions.githubusercontent.com";
const VERIFY26_OUT = ["Verification for ghcr.io/acme/loja-api@sha256:a1b2c3 --", "The following checks were performed on each of these signatures:", "  - The cosign claims were validated", "  - Existence of the claims in the transparency log was verified offline", "  - The code-signing certificate was verified using trusted certificate authority certificates"].join("\n");
const VERIFY26_BAD_OUT = "Error: no matching signatures: none of the expected identities matched what was in the certificate";
const ENV26 = "docker inspect seg-leaky-1 --format '{{json .Config.Env}}'";
const ENV26_OUT = '["DB_PASSWORD=s3nh4-do-banco","PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"]';
const ENVF26 = "docker inspect seg-api-1 --format '{{json .Config.Env}}'";
const ENVF26_OUT = '["DB_PASSWORD_FILE=/run/secrets/db_password","PATH=/opt/java/openjdk/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin","JAVA_HOME=/opt/java/openjdk"]';
const LOG26 = "docker compose logs api";
const LOG26_OUT = "api-1  | segredo lido: 14 caracteres (o valor não vai para o log)";
const CTX26 = "docker context ls";
const CTX26_OUT = ["NAME        DESCRIPTION                               DOCKER ENDPOINT", "default *   Current DOCKER_HOST based configuration   unix:///var/run/docker.sock", "prod                                                  ssh://deploy@203.0.113.20"].join("\n");
const CTXNEW26 = 'docker context create prod --docker "host=ssh://deploy@203.0.113.20"';
const CTXNEW26_OUT = ["prod", 'Successfully created context "prod"'].join("\n");

export const assinaturaSbomSecretsEContexto: SceneDef = {
  title: "Assinatura de imagens, SBOM, secrets e docker context",
  summary: "O caminho de uma imagem confiável: build com SBOM e provenance, scan, assinatura com o cosign, verificação no deploy; o segredo em arquivo, e o docker context para operar um servidor remoto.",
  shell: "docker",
  goals: [
    { text: "Ver por que uma tag não prova autoria", step: 1 },
    { text: "Acompanhar build, SBOM, scan e assinatura keyless", step: 4 },
    { text: "Verificar a assinatura no deploy", step: 6 },
    { text: "Entregar o segredo como arquivo, não como env", step: 8 },
  ],
  steps: [
    // 1
    {
      kind: "problema",
      nav: "Tag mutável",
      title: "A tag é um ponteiro: ninguém prova quem a publicou",
      body: [
        "O pipeline publica `loja-api:1.4.2`. Alguém com acesso ao registry reenvia **outra imagem** sob a mesma tag, e o `docker pull` do servidor a baixa sem reclamar. A tag é mutável (aula 18) e o `pull` não verifica autoria.",
        "Um digest prova **integridade** (aquele conteúdo exato), mas não diz **quem** o produziu.",
      ],
      metrics: m26("tag :1.4.2", "nenhuma", "bad"),
      stage: s26([T0, T1, T2, T3], { laneState: { reg: st("tag trocada", "bad"), dep: st("sem prova", "warn") } }),
    },
    // 2
    {
      kind: "solucao",
      nav: "SBOM e provenance",
      title: "O build anexa o SBOM e o provenance à imagem",
      body: [
        "`docker buildx build --sbom=true --provenance=mode=max` gera duas *attestations*: o **SBOM** (a lista de tudo o que há na imagem, em SPDX) e o **provenance** (de qual commit, por qual builder; formato SLSA). Elas viajam com a imagem, em um manifesto extra do índice OCI.",
        "Com o SBOM, a pergunta \"quem usa esta versão do Jackson?\" vira uma consulta.",
      ],
      changes: ["+ SBOM (SPDX)", "+ provenance (SLSA)"],
      metrics: m26("com attestations", "SBOM + SLSA", "ok"),
      cmd: BUILD26,
      terminal: { suggest: [BUILD26], outputs: { [BUILD26]: BUILD26_OUT } },
      stage: s26([B0, B1], { laneState: { reg: st("imagem + attestations", "ok") } }),
    },
    // 3
    {
      kind: "conceito",
      nav: "Scan",
      title: "O scan cruza o SBOM com as bases de CVEs",
      body: [
        "Trivy, Docker Scout e Grype comparam o conteúdo da imagem com as bases de vulnerabilidades. O que importa é o critério que **bloqueia**: por exemplo, `CRITICAL` e `HIGH` com correção disponível (`--ignore-unfixed`).",
        "Toda imagem tem CVEs; um pipeline que falha em qualquer uma ninguém consegue entregar. Reescaneie as imagens em produção: a base de CVEs muda todo dia.",
      ],
      changes: ["+ trivy: aprovado"],
      metrics: m26("com attestations", "scan aprovado", "ok"),
      stage: s26([B0, B1, V0], { laneState: { ci: st("scan ok", "ok") } }),
    },
    // 4
    {
      kind: "solucao",
      nav: "cosign keyless",
      title: "cosign: assinatura sem chave, com a identidade do CI",
      body: [
        "O CI se autentica por **OIDC** (a identidade do workflow). A **Fulcio** emite um certificado de vida curta ligado a ela; o cosign assina o **digest** e guarda a assinatura no registry; a **Rekor**, um log de transparência imutável, registra o evento.",
        "Sem chave privada para guardar. Quem verifica pergunta pela **identidade** esperada e pelo emissor, não por uma chave.",
      ],
      callout: { kind: "atencao", text: "Assine o digest, nunca a tag: a tag pode mudar depois." },
      changes: ["+ certificado de vida curta", "+ assinatura no registry", "+ entrada no Rekor"],
      metrics: m26("assinada", "identidade + Rekor", "ok"),
      cmd: SIGN26,
      terminal: { suggest: [SIGN26], outputs: { [SIGN26]: SIGN26_OUT } },
      stage: s26([B0, B1, V0, S0, S1, S2, S3], { laneState: { reg: st("imagem assinada", "ok"), sig: st("Fulcio + Rekor", "info") } }),
    },
    // 5
    {
      kind: "tradeoff",
      nav: "Content Trust",
      title: "Docker Content Trust: o mecanismo histórico",
      body: [
        "O **Docker Content Trust** (`DOCKER_CONTENT_TRUST=1`, baseado no Notary v1) foi a resposta original do Docker para assinar imagens. Hoje é tratado como **legado**; o ecossistema migrou para o Sigstore (cosign) e para o Notation (Notary v2).",
        "Vale reconhecer o nome em documentação antiga. Para um projeto novo, o caminho é o cosign.",
      ],
      changes: ["Notary v1: histórico", "cosign é o caminho"],
      metrics: m26("assinada", "cosign", "ok"),
      stage: s26([S0, S1, S2, S3], { notes: [nota("reg", 1, "Content Trust (Notary v1): legado", "warn")], laneState: { reg: st("imagem assinada", "ok") } }),
    },
    // 6
    {
      kind: "solucao",
      nav: "Verificação",
      title: "A verificação acontece no deploy",
      body: [
        "Assinar sem verificar é enfeite. O deploy baixa o digest e roda `cosign verify` com a identidade esperada (`--certificate-identity-regexp`) e o emissor OIDC. Só com assinatura válida o container inicia.",
        "No Kubernetes, o mesmo papel é de um controlador de admissão (o policy controller do Sigstore, o Kyverno com `verifyImages`): ele recusa imagens sem assinatura válida.",
      ],
      changes: ["+ cosign verify no deploy", "+ start somente com assinatura válida"],
      metrics: m26("verificada", "assinatura válida", "ok"),
      cmd: VERIFY26,
      terminal: { suggest: [VERIFY26], outputs: { [VERIFY26]: VERIFY26_OUT } },
      stage: s26([D0, D1, D2], { laneState: { dep: st("verifica", "ok"), app: st("rodando", "ok") } }),
    },
    // 7
    {
      kind: "problema",
      nav: "Imagem recusada",
      title: "A imagem trocada não passa na verificação",
      body: [
        "O digest da imagem trocada não tem assinatura com a identidade do pipeline: `no matching signatures`. O deploy é **recusado**, e a tentativa do atacante termina no passo em que antes terminava em produção.",
        "A verificação só protege se for obrigatória: um passo do pipeline ou uma política de admissão que ninguém contorna.",
      ],
      changes: ["cosign verify falha", "deploy recusado"],
      metrics: m26("sem assinatura", "nenhuma", "bad"),
      terminal: { suggest: [VERIFY26], outputs: { [VERIFY26]: VERIFY26_BAD_OUT } },
      stage: s26([F0, F1, F2, F3], { laneState: { dep: st("recusa", "bad"), app: st("não iniciou", "warn") } }),
    },
    // 8
    {
      kind: "conceito",
      nav: "Segredo em arquivo",
      title: "O segredo entra como arquivo, não como variável",
      body: [
        "Em `-e DB_PASSWORD=...`, o valor aparece em `docker inspect`, em `/proc/1/environ`, nos processos filhos e nos dumps. Montado como arquivo em `/run/secrets/db_password`, o ambiente só carrega o **caminho** (`DB_PASSWORD_FILE`), e o código Java lê o arquivo.",
        "No Compose, o arquivo vem de um bind mount do host (proteja a origem); no Swarm, vai para um tmpfs; no Kubernetes, para um volume de Secret.",
      ],
      callout: { kind: "chave", text: "Variável de ambiente é para configuração; segredo é arquivo." },
      changes: ["env vaza em inspect e /proc", "arquivo: só o caminho no env"],
      metrics: m26("rodando", "segredo em /run/secrets", "ok"),
      terminal: { suggest: [ENV26, ENVF26, LOG26], outputs: { [ENV26]: ENV26_OUT, [ENVF26]: ENVF26_OUT, [LOG26]: LOG26_OUT } },
      stage: s26([E0, E1, E2, E3], { laneState: { app: st("lê o arquivo", "ok") } }),
    },
    // 9
    {
      kind: "conceito",
      nav: "docker context",
      title: "docker context: operar o servidor certo",
      body: [
        "`docker context create prod --docker \"host=ssh://deploy@203.0.113.20\"` registra um daemon remoto por SSH. Com `docker --context prod compose up -d` (ou `docker context use prod`), o mesmo CLI opera o servidor, sem expor o daemon em TCP.",
        "Expor `tcp://0.0.0.0:2375` sem TLS é root remoto sem senha. E um `down -v` no context errado apaga o banco de produção: mostre o context no prompt.",
      ],
      changes: ["+ context prod (ssh://)", "compose sobe no servidor remoto"],
      metrics: m26("verificada", "context prod", "ok"),
      cmd: CTXNEW26,
      terminal: { suggest: [CTXNEW26, CTX26], outputs: { [CTXNEW26]: CTXNEW26_OUT, [CTX26]: CTX26_OUT } },
      stage: s26([C0, C1, C2], { laneState: { dep: st("prod (ssh)", "info"), app: st("rodando", "ok") } }),
    },
    // 10
    {
      kind: "resumo",
      nav: "Resumo",
      title: "Confie no digest, na assinatura e no arquivo",
      body: [
        "Build com **SBOM** e **provenance**, **scan** com critério, **assinatura** com o cosign (keyless: OIDC, Fulcio, Rekor) e **verificação** obrigatória no deploy. Content Trust é histórico.",
        "Segredo como **arquivo**, nunca em env; e `docker context` por SSH para operar servidores remotos com segurança.",
      ],
      metrics: m26("verificada", "assinatura + SBOM", "ok"),
      terminal: { suggest: [CTX26], outputs: { [CTX26]: CTX26_OUT } },
      stage: s26([D0, D1, D2], { laneState: { dep: st("verifica", "ok"), app: st("rodando", "ok") } }),
    },
  ],
};
