> **Em uma frase:** o **securityContext** endurece cada pod e cada container (usuário que não é root, sistema de arquivos somente leitura, sem escalada de privilégio, `capabilities` zeradas e perfil seccomp), e o **Pod Security Admission** faz o cluster **exigir** esse endurecimento por namespace, com três níveis dos **Pod Security Standards** (`privileged`, `baseline` e `restricted`) aplicados por labels em três modos (`enforce`, `audit` e `warn`).

## O problema

Uma imagem comum roda como root, com um conjunto generoso de *capabilities* do Linux, escrevendo onde quer e sem filtro de chamadas de sistema. Dentro de um container isso já é um risco; no Kubernetes, a coisa fica pior porque o pod pode pedir muito mais: `privileged: true` (o container vira quase o próprio host), `hostNetwork`, `hostPath` para o disco do node. Um único manifesto malicioso, ou copiado de um tutorial, entrega o node inteiro, e **qualquer pessoa com permissão de criar pods** pode escrevê-lo (aula 35).

Duas camadas respondem a isso. A primeira é **o que o pod pede**: o `securityContext`, com o que a trilha Docker mostrou na aula 25 (`--cap-drop ALL`, `--read-only`, `no-new-privileges`, perfil seccomp, rootless), agora em YAML. A segunda é **o que o cluster aceita**: o admission **Pod Security**, que recusa o pod que pede mais do que o namespace permite. A segunda existe porque, sem ela, a primeira depende da boa vontade de cada manifesto.

## Como funciona

### O securityContext

O contexto de segurança existe em dois níveis. No **pod** (`spec.securityContext`) ficam as configurações que valem para todos os containers e para os volumes (`runAsUser`, `runAsGroup`, `runAsNonRoot`, `fsGroup`, `seccompProfile`, `sysctls`); no **container** (`containers[].securityContext`) ficam as que são por container (`privileged`, `allowPrivilegeEscalation`, `readOnlyRootFilesystem`, `capabilities`), e o valor do container vence o do pod. O conjunto de um pod endurecido ("restricted") é este:

```yaml
spec:
  securityContext:
    runAsNonRoot: true
    runAsUser: 10001
    runAsGroup: 10001
    fsGroup: 10001
    seccompProfile:
      type: RuntimeDefault
  containers:
    - name: api
      image: loja/api:1.0
      securityContext:
        allowPrivilegeEscalation: false
        readOnlyRootFilesystem: true
        capabilities:
          drop: ["ALL"]
      volumeMounts:
        - {name: tmp, mountPath: /tmp}
  volumes:
    - {name: tmp, emptyDir: {}}
```

Cada campo fecha uma porta:

- **`runAsNonRoot: true`** faz o kubelet **recusar** a execução se a imagem rodar como UID 0. Com uma imagem que roda como root, o pod fica em `CreateContainerConfigError` com `container has runAsNonRoot and image will run as root`, como mostrou o laboratório. O kubelet só consegue verificar um **UID numérico**: se a imagem declara `USER appuser` (um nome), é preciso `runAsUser` numérico.
- **`runAsUser` e `runAsGroup`** escolhem o UID e o GID, e o **`fsGroup`** muda o grupo dos volumes montados para o processo poder escrever neles.
- **`allowPrivilegeEscalation: false`** liga o `no_new_privs`: nem `setuid` nem *file capabilities* concedem mais poder do que o processo já tem. No laboratório, `NoNewPrivs: 1` apareceu em `/proc/1/status`.
- **`capabilities.drop: ["ALL"]`** zera as *capabilities*. O padrão do runtime concede cerca de 14 (`CHOWN`, `NET_RAW`, `SETUID`, `NET_BIND_SERVICE` e outras), a maioria dispensável para um serviço Java; `CapEff: 0000000000000000` no laboratório. Se precisar de uma (a única permitida pelo nível `restricted` é `NET_BIND_SERVICE`, para portas abaixo de 1024), acrescente-a em `add`; melhor ainda, use a porta 8080.
- **`readOnlyRootFilesystem: true`** impede escrever em qualquer lugar fora dos volumes (`touch: /x: Read-only file system` no laboratório). Um malware não consegue gravar um binário, mas **a aplicação também não**: quem escreve em `/tmp` (a JVM escreve no `hsperfdata`, e muitas bibliotecas, em `java.io.tmpdir`) precisa de um `emptyDir`.
- **`seccompProfile: RuntimeDefault`** aplica o perfil padrão do runtime, que bloqueia dezenas de chamadas de sistema (`Seccomp: 2` no laboratório, que é o modo filtro). Detalhe de operação: no Kubernetes, o **padrão é sem perfil** (`Unconfined`), mesmo que o Docker aplicasse o seu; só `--seccomp-default` no kubelet inverte isso.
- **`privileged: true`** faz o oposto de tudo: o container ganha **todas** as capabilities e acesso aos dispositivos do host. É a configuração que o `baseline` e o `restricted` proíbem.

### Os Pod Security Standards

São três níveis, cada um mais restrito que o anterior:

| Nível | O que faz | Proíbe, entre outros |
|---|---|---|
| **privileged** | sem restrições | nada |
| **baseline** | impede escaladas de privilégio **conhecidas**, com o mínimo de ajuste nas imagens | `privileged`, `hostNetwork`/`hostPID`/`hostIPC`, `hostPath`, `hostPort`, capabilities fora do conjunto padrão, `procMount` e `sysctls` inseguros |
| **restricted** | segue as boas práticas de endurecimento | tudo do baseline, **mais** exigir `runAsNonRoot`, `allowPrivilegeEscalation: false`, `capabilities.drop: ["ALL"]`, `seccompProfile` `RuntimeDefault` ou `Localhost`, e restringir os tipos de volume |

A recomendação é `restricted` por padrão para as aplicações, `baseline` para o que ainda não se adaptou e `privileged` só para os namespaces de infraestrutura (CNI, drivers de storage, agentes de monitoramento) que de fato precisam.

### O Pod Security Admission

O **Pod Security Admission** é um controller de admission **embutido no API server** (estável desde a 1.25, que também **removeu a PodSecurityPolicy**: o laboratório confirmou que `podsecuritypolicies` nem existe mais em `api-resources`). Ele é configurado por **labels no namespace**:

```text
pod-security.kubernetes.io/<modo>: <nível>
pod-security.kubernetes.io/<modo>-version: <versão ou latest>
```

Os três modos podem ser combinados:

| Modo | Efeito quando o pod viola o nível |
|---|---|
| **enforce** | o pod é **recusado** (403) |
| **audit** | o pod é aceito, e a violação vira uma anotação no log de auditoria |
| **warn** | o pod é aceito, e o usuário recebe um **aviso** no `kubectl apply` |

No laboratório, o namespace `psa` ganhou `enforce=restricted` e `warn=restricted`. Um pod `privileged` e um pod comum (sem `securityContext`) foram recusados, com a lista exata do que faltava:

```text
Error from server (Forbidden): pods "comum" is forbidden: violates PodSecurity "restricted:latest":
allowPrivilegeEscalation != false (container "c" must set securityContext.allowPrivilegeEscalation=false),
unrestricted capabilities (container "c" must set securityContext.capabilities.drop=["ALL"]),
runAsNonRoot != true (pod or container "c" must set securityContext.runAsNonRoot=true),
seccompProfile (pod or container "c" must set securityContext.seccompProfile.type to "RuntimeDefault" or "Localhost")
```

O pod com o `securityContext` da seção anterior foi aceito e rodou com `uid=10001`, `CapEff` zerado, `NoNewPrivs: 1` e `Seccomp: 2`. Em um namespace `baseline`, um pod com `hostNetwork: true` foi recusado com `violates PodSecurity "baseline:latest": host namespaces (hostNetwork=true)`.

Um comportamento que confunde: o **`enforce` só barra pods**. Um Deployment que viola o nível é **aceito** pela API (o `kubectl apply` só mostra um aviso, se o `warn` estiver ligado), e o erro aparece depois, quando o ReplicaSet tenta criar os pods. No laboratório, `kubectl get deploy web` mostrou `0/1`, e o `kubectl describe rs` listou `FailedCreate ... violates PodSecurity "restricted:latest"`. O primeiro lugar a olhar quando um Deployment não sobe e não há pods é o `describe` do ReplicaSet.

### Adotar sem quebrar nada

Ligar `enforce` em um namespace cheio recusaria os pods **novos** e deixaria os existentes (o Pod Security não derruba o que já roda), mas qualquer reinício falharia. O caminho seguro:

1. **`warn` e `audit` primeiro**, no nível desejado, e ler os avisos e o log por alguns dias.
2. **Simular o `enforce`** com `kubectl label --dry-run=server --overwrite ns <nome> pod-security.kubernetes.io/enforce=restricted`. No laboratório, a resposta listou os pods existentes que violariam: `Warning: existing pods in namespace "rbac" violate the new PodSecurity enforce level "restricted:latest"`.
3. **Corrigir os manifestos** e só então ligar o `enforce`.

O admission aceita **isenções** configuradas no API server (por usuário, namespace ou `runtimeClassName`), e para regras mais finas que os três níveis (permitir só imagens de um registry, exigir limits, proibir `latest`) o caminho é um motor de políticas: **ValidatingAdmissionPolicy** (CEL, nativo e estável desde a 1.30), Kyverno ou OPA Gatekeeper.

### O que o pod vê, em Java

Depois de configurar, convém **verificar de dentro**. O programa abaixo lê o que o kernel diz sobre o processo (`/proc/self/status`) e tenta escrever, e serve como um *smoke test* de que o `securityContext` foi aplicado:

```java
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;

public class PodPorDentro {
    static final String[] CAPS = {"CHOWN", "DAC_OVERRIDE", "DAC_READ_SEARCH", "FOWNER", "FSETID", "KILL", "SETGID", "SETUID", "SETPCAP",
        "LINUX_IMMUTABLE", "NET_BIND_SERVICE", "NET_BROADCAST", "NET_ADMIN", "NET_RAW", "IPC_LOCK", "IPC_OWNER", "SYS_MODULE", "SYS_RAWIO",
        "SYS_CHROOT", "SYS_PTRACE", "SYS_PACCT", "SYS_ADMIN", "SYS_BOOT", "SYS_NICE", "SYS_RESOURCE", "SYS_TIME", "SYS_TTY_CONFIG", "MKNOD",
        "LEASE", "AUDIT_WRITE", "AUDIT_CONTROL", "SETFCAP"};

    static String campo(List<String> linhas, String nome) {
        return linhas.stream().filter(l -> l.startsWith(nome + ":")).map(l -> l.substring(nome.length() + 1).trim()).findFirst().orElse("?");
    }

    static List<String> capacidades(long mascara) {
        List<String> nomes = new ArrayList<>();
        for (int i = 0; i < CAPS.length; i++) if ((mascara & (1L << i)) != 0) nomes.add("CAP_" + CAPS[i]);
        return nomes;
    }

    static String tentarEscrever(Path destino) {
        try {
            Files.writeString(destino, "teste");
            Files.delete(destino);
            return "pode escrever em " + destino;
        } catch (IOException e) {
            return "NÃO pode escrever em " + destino + " (" + e.getClass().getSimpleName() + ")";
        }
    }

    public static void main(String[] args) throws Exception {
        List<String> status = Files.readAllLines(Path.of("/proc/self/status"));
        String uid = campo(status, "Uid").split("\\s+")[0];
        long capEff = Long.parseUnsignedLong(campo(status, "CapEff"), 16);
        String seccomp = switch (campo(status, "Seccomp")) {
            case "0" -> "desligado (Unconfined)";
            case "1" -> "modo estrito";
            case "2" -> "modo filtro (perfil aplicado)";
            default -> "desconhecido";
        };
        System.out.println("UID efetivo:      " + uid + (uid.equals("0") ? "  (root!)" : ""));
        System.out.println("NoNewPrivs:       " + campo(status, "NoNewPrivs") + "  (1 = allowPrivilegeEscalation: false)");
        System.out.println("Seccomp:          " + seccomp);
        System.out.println("Capabilities:     " + (capEff == 0 ? "nenhuma" : capacidades(capEff).size() + " " + capacidades(capEff)));
        System.out.println(tentarEscrever(Path.of("/teste-raiz.txt")));
        System.out.println(tentarEscrever(Path.of("/tmp/teste.txt")));
    }
}
```

Executado em dois containers Docker (os flags são os da aula 25 da trilha Docker, e correspondem ao `securityContext` do pod), a saída foi esta:

```text
com --user 10001 --cap-drop ALL --read-only --tmpfs /tmp --security-opt no-new-privileges
UID efetivo:      10001
NoNewPrivs:       1  (1 = allowPrivilegeEscalation: false)
Seccomp:          modo filtro (perfil aplicado)
Capabilities:     nenhuma
NÃO pode escrever em /teste-raiz.txt (FileSystemException)
pode escrever em /tmp/teste.txt

no padrão do Docker
UID efetivo:      0  (root!)
NoNewPrivs:       0  (1 = allowPrivilegeEscalation: false)
Capabilities:     14 [CAP_CHOWN, CAP_DAC_OVERRIDE, CAP_FOWNER, CAP_FSETID, CAP_KILL, CAP_SETGID, CAP_SETUID, CAP_SETPCAP, ...]
pode escrever em /teste-raiz.txt
```

No pod endurecido do laboratório, o `/proc/1/status` mostrou os mesmos valores: `CapEff: 0000000000000000`, `NoNewPrivs: 1` e `Seccomp: 2`. As **14 capabilities** do padrão são o que o `drop: ["ALL"]` remove. (O Docker aplica o perfil seccomp padrão sozinho; o Kubernetes, não: lá a linha `Seccomp` só aparece como filtro quando o pod pede `RuntimeDefault`.)

## Na prática

- **Comece pelas imagens.** Construa imagens com `USER` numérico, sem precisar de root (a aula 25 da trilha Docker), que escutem em porta alta e que só escrevam em diretórios declarados como volume. Sem isso, o `restricted` não passa.
- **Defina um template.** Um `securityContext` padrão (o do exemplo) em um Helm chart ou Kustomize evita que cada time o reinvente (aula 41). Em Java, aponte o `java.io.tmpdir` para o `emptyDir` ou monte `/tmp`.
- **Níveis por namespace, com `warn` e `audit` sempre ligados.** Mesmo em um namespace `baseline`, ligue `warn=restricted` e `audit=restricted`: o time vê o que falta para subir de nível.
- **`privileged` só onde é necessário**, e sob revisão: o namespace do CNI e dos drivers de CSI, não o de uma aplicação de negócio.
- **Combine com as outras camadas.** O Pod Security não substitui o RBAC (quem pode criar pods), a NetworkPolicy (por onde o pod fala) nem a verificação de imagens (a assinatura com cosign, aula 26 da trilha Docker, exigida por um motor de políticas como o Kyverno).
- **Os namespaces de sistema** (`kube-system`) costumam precisar de `privileged`: não aplique `restricted` neles sem testar.

## Armadilhas comuns

- **`runAsNonRoot: true` com `USER` por nome.** O kubelet não consegue provar que não é root e recusa; use `runAsUser` numérico.
- **`readOnlyRootFilesystem: true` sem volume para `/tmp`.** A aplicação falha ao escrever arquivos temporários; monte um `emptyDir`.
- **Achar que `enforce` barra Deployments.** Ele barra **pods**; o Deployment fica `0/1` e o erro está no ReplicaSet.
- **Ligar `enforce` direto em produção.** Os pods atuais continuam, os reinícios e os deploys quebram; use `warn` e `--dry-run=server` primeiro.
- **Dar `privileged` a um pod "só para testar".** Ele continua assim em produção; documente a exceção e o prazo.
- **Esperar que o seccomp seja padrão.** No Kubernetes o padrão é sem perfil; declare `RuntimeDefault`.
- **Capabilities `add` sem `drop: ["ALL"]` antes.** Você soma ao conjunto padrão em vez de substituí-lo.
- **Misturar PSP no raciocínio.** A PodSecurityPolicy foi removida na 1.25; migre para o Pod Security (e, se precisar de mais, para a ValidatingAdmissionPolicy ou um motor externo).

## Checklist de domínio

- [ ] Você escreve um `securityContext` restricted completo e explica o que cada campo fecha
- [ ] Você sabe que `runAsNonRoot` exige UID numérico e que `readOnlyRootFilesystem` pede volumes de escrita
- [ ] Você descreve os níveis `privileged`, `baseline` e `restricted` e os modos `enforce`, `audit` e `warn`
- [ ] Você configura o Pod Security por labels de namespace e adota com `warn`, `audit` e `--dry-run=server`
- [ ] Você diagnostica um Deployment em `0/1` por violação (describe do ReplicaSet)
- [ ] Você sabe o que substituiu a PodSecurityPolicy e o papel das outras camadas (RBAC, NetworkPolicy, imagens assinadas)

## Para ir além

- [Kubernetes: Pod Security Standards](https://kubernetes.io/docs/concepts/security/pod-security-standards/)
- [Kubernetes: Pod Security Admission](https://kubernetes.io/docs/concepts/security/pod-security-admission/)
- [Kubernetes: Configure a Security Context](https://kubernetes.io/docs/tasks/configure-pod-container/security-context/)
- [Kubernetes: Validating Admission Policy](https://kubernetes.io/docs/reference/access-authn-authz/validating-admission-policy/)
