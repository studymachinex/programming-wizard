> **Em uma frase:** diagnosticar no Kubernetes é seguir uma escada curta e sempre igual: o **STATUS** do pod diz em que fase ele travou (`Pending`, `ContainerCreating`, `ImagePullBackOff`, `CrashLoopBackOff`, `OOMKilled`), o `describe` mostra os **eventos** e o **último estado** (motivo e exit code), o `logs --previous` mostra o que o container disse antes de morrer, e, quando o problema é "a requisição não chega", o `get endpoints` diz se o Service enxerga algum pod pronto.

## O problema

São três da manhã, o alerta diz que a `loja-api` está fora do ar, e o painel mostra `0/3` réplicas. Quem está de plantão pode abrir os logs de um pod que nem tem container ainda, reiniciar o Deployment sem entender e voltar ao mesmo lugar, ou perder uma hora procurando em um componente que não tem nada a ver.

Cada sintoma do Kubernetes tem **duas ou três causas conhecidas**, e uma sequência de comandos que separa uma da outra em minutos. Esta aula é o **runbook**: do status até o comando que acha a causa, com as mensagens reais de um laboratório (k3s 1.34.1) para você reconhecê-las.

## Como funciona

### A escada de comandos

Ande **de fora para dentro**: o Service, os endpoints, o pod, o container, o node. Os comandos que fazem o trabalho:

| Pergunta | Comando |
|---|---|
| Em que estado está? | `kubectl get pods -o wide` (STATUS, RESTARTS, NODE) |
| Por que está assim? | `kubectl describe pod <p>` (Events, Last State, Conditions) |
| O que o app disse? | `kubectl logs <p>`, `--previous`, `-c <container>`, `--since=10m` |
| O que aconteceu no namespace? | `kubectl get events --sort-by=.lastTimestamp` |
| Dá para entrar? | `kubectl exec -it <p> -- sh` ou `kubectl debug` (aula 11) |
| O Service enxerga pods? | `kubectl get endpoints <svc>` e `describe svc` |

Os eventos são o diário do cluster e **duram cerca de 1 hora** por padrão. Ordene por tempo (`--sort-by=.lastTimestamp`) para ler a história na ordem; num incidente, copie-os antes que expirem.

### Pending: o pod não achou lugar (ou volume)

`Pending` significa que o pod existe, mas ainda não está rodando em um node. Olhe o evento mais recente do `describe`. As causas, por ordem de frequência:

- **O scheduler recusou** (aula 38): `0/3 nodes are available: 1 Insufficient cpu, 2 node(s) had untolerated taint {dedicated: gpu}`. Cada parte da mensagem aponta para uma restrição: requests, taints, `nodeSelector`, anti-affinity.
- **Quota ou LimitRange** (aula 8): o erro vem **na criação**, no ReplicaSet (`exceeded quota`), e o pod nem existe.
- **PVC pendente** (aula 28): `pod has unbound immediate PersistentVolumeClaims`; veja o `kubectl get pvc` e a StorageClass.
- **Nenhum evento do scheduler**: o scheduler está fora do ar ou o pod pede um `schedulerName` que não existe.

Se o pod já tem node (`NODE` preenchido) mas está em `ContainerCreating`, o problema é **do node**: um volume que não monta (`FailedMount`), a rede do pod (`FailedCreatePodSandBox`, o CNI da aula 32) ou o pull da imagem em andamento.

### ImagePullBackOff: a imagem não veio

O kubelet tenta baixar a imagem, falha (`ErrImagePull`) e passa a esperar com intervalos crescentes, até 5 minutos (`ImagePullBackOff`). A causa está no **evento `Failed`**, e cada uma tem uma frase característica. No laboratório:

```text
tag inexistente:
  Failed to pull image "busybox:9.99-nao-existe": ... docker.io/library/busybox:9.99-nao-existe: not found
registry inalcançável:
  Failed to pull image "registro.exemplo.invalid/loja/api:1.0": ... Head "https://registro.exemplo.invalid/v2/loja/api/manifests/1.0":
  dial tcp: lookup registro.exemplo.invalid: no such host
```

As outras duas que você vai encontrar: **credenciais** (`pull access denied` ou `unauthorized`, resolvido com um `imagePullSecret` no pod ou na ServiceAccount) e **limite de pulls** do Docker Hub (`429 Too Many Requests`; use um espelho ou um registry próprio). Imagens construídas em uma Mac com chip ARM e publicadas sem multi-arquitetura falham em nodes amd64 com `no matching manifest for linux/amd64`. O nome com `:latest` só é puxado de novo conforme o `imagePullPolicy`, outro motivo para fixar tags (e, melhor, digests; aula 26 da trilha Docker).

### CrashLoopBackOff: o container morre e é reiniciado

`CrashLoopBackOff` **não é a causa**: é o estado de espera entre as tentativas de reinício do kubelet (10 s, 20 s, 40 s, até 5 minutos; aula 9 e o exercício `k8s-ciclo-de-vida-do-pod`). A causa está em **por que o processo saiu**. Dois comandos resolvem quase tudo:

```text
$ kubectl -n inc describe pod crash
    Last State:     Terminated
      Reason:       Error
      Exit Code:    3
    ...
  Warning  BackOff  2s (x4 over 40s)  kubelet  Back-off restarting failed container app in pod crash_inc(...)

$ kubectl -n inc logs crash --previous
iniciando
ERRO: variavel DB_URL ausente
```

Sem o `--previous`, o `logs` mostra o container **atual**, que pode ser o recém-criado e ainda vazio; o `--previous` mostra o que o **anterior** escreveu antes de morrer. O **exit code** classifica a morte:

| Exit code | Significado típico |
|---|---|
| `0` | o processo terminou normalmente: um container de serviço não pode sair, ou o comando é de um job |
| `1`, `2`, `3`... | erro da aplicação (configuração ausente, exceção na inicialização): leia o log |
| `126` e `127` | comando não executável ou não encontrado (`ENTRYPOINT` errado, imagem sem o binário) |
| `137` | `SIGKILL` (128 + 9): **OOMKilled**, ou morto pela liveness, ou pelo despejo |
| `139` | `SIGSEGV` (128 + 11): falha de segmentação, comum com código nativo |
| `143` | `SIGTERM` (128 + 15): terminação normal; só é problema se o app ignora ou demora |

Variantes do mesmo estado: `CreateContainerConfigError` (um Secret ou ConfigMap referenciado não existe, ou o `runAsNonRoot` da aula 37 não pôde ser cumprido) e `RunContainerError`. E lembre que a **liveness probe** mal configurada (aula 16) também gera um ciclo de reinícios com exit code 137, sem nenhum erro no log da aplicação: confira os eventos `Unhealthy`.

### OOMKilled: a memória estourou o limite

Quando um container ultrapassa o `limits.memory`, o kernel o mata e o kubelet registra `OOMKilled` com exit code 137. No laboratório, um container limitado a 50 Mi que alocava 200 Mi:

```text
$ kubectl -n inc get pod oom -o jsonpath='{.status.containerStatuses[0].lastState}'
{"terminated":{"exitCode":137,"reason":"OOMKilled","startedAt":"...","finishedAt":"..."}}
```

e o pod passou de `OOMKilled` a `CrashLoopBackOff`. A depuração é a da aula 15: compare o limite com o consumo real (`kubectl top pod`, o gráfico de memória). Para Java, o suspeito é a configuração da JVM: sem `-XX:MaxRAMPercentage`, o heap não respeita o limite do container, e a soma de heap, metaspace, threads e memória nativa passa do limite. Um OOM do **node** (e não do container) é outra história: o kubelet **despeja** pods (`Evicted`) por pressão de memória, na ordem de QoS.

### O Service sem endpoints: a requisição não chega

É o sintoma de "o serviço está no ar, mas ninguém o alcança" (o 503 da aula 25). A pergunta única é: **o Service enxerga algum pod pronto?**

```text
$ kubectl -n inc get pods -l app=api
NAME         READY   STATUS    RESTARTS   AGE
api-doente   0/1     Running   0          21s
api-ok       1/1     Running   0          21s

$ kubectl -n inc get endpoints api api-selector
NAME           ENDPOINTS         AGE
api            10.42.0.29:8080   22s
api-selector   <none>            22s
```

Cada resposta aponta para uma causa. O `api-selector` tem `<none>`: o `selector` do Service (`app=apii`) não casa com **nenhum** label (`kubectl get pods --show-labels`). O `api` tem **um** endpoint, e o outro pod, `api-doente`, está `Running` mas `0/1`: a **readiness** falha (`Readiness probe failed: HTTP probe failed with statuscode: 404` no `describe pod`), e o pod fica fora da distribuição: na EndpointSlice, `10.42.0.30 ready=false`. A terceira causa, o **`targetPort` errado**, é a mais confusa porque os endpoints **existem**: o Service lista `10.42.0.29:9999`, mas o container escuta na 8080, e a conexão é recusada (o 502 da aula 25). Teste direto com `kubectl port-forward pod/<p> 8080:8080` e `curl`: se o pod responde, o problema está entre o Service e ele.

### Em Java: da pista ao próximo comando

O programa abaixo é um pequeno "triador": dado o STATUS, o motivo e o exit code, sugere o próximo comando. É útil como base para um *runbook* automatizado ou um comando de CLI do time:

```java
import java.util.Map;

public class Triagem {
    static final Map<Integer, String> EXIT_CODES = Map.of(
        0, "saiu normalmente: um serviço não deveria sair (restartPolicy Always reinicia)",
        1, "erro da aplicação: leia o log do container anterior",
        126, "comando não executável (permissão ou formato)",
        127, "comando não encontrado (ENTRYPOINT ou imagem sem o binário)",
        137, "SIGKILL: OOMKilled, liveness probe ou despejo",
        139, "SIGSEGV: falha de segmentação (código nativo)",
        143, "SIGTERM: terminação normal (graceful shutdown)");

    static String proximoPasso(String status, String motivo, int exitCode) {
        return switch (status) {
            case "Pending" -> "kubectl describe pod: leia FailedScheduling (requests, taints, seletor) ou o PVC";
            case "ContainerCreating" -> "describe pod: FailedMount ou FailedCreatePodSandBox (volume ou CNI)";
            case "ErrImagePull", "ImagePullBackOff" -> "evento Failed: not found (tag), no such host (registry), unauthorized (imagePullSecret)";
            case "CreateContainerConfigError" -> "Secret ou ConfigMap ausente, ou runAsNonRoot sem UID numérico";
            case "CrashLoopBackOff", "Error", "OOMKilled" -> {
                String base = "kubectl logs --previous + describe (Last State). ";
                if ("OOMKilled".equals(motivo)) yield base + "OOMKilled: compare limits.memory com o uso (kubectl top) e a configuração da JVM";
                yield base + "exit " + exitCode + ": " + EXIT_CODES.getOrDefault(exitCode, "código específico da aplicação (grep no código)");
            }
            case "Running" -> "se READY é 0/1: readiness falhando (describe pod, evento Unhealthy) ou targetPort errado";
            default -> "kubectl get events --sort-by=.lastTimestamp";
        };
    }

    public static void main(String[] args) {
        Object[][] casos = {
            {"Pending", "", 0}, {"ImagePullBackOff", "", 0}, {"CrashLoopBackOff", "Error", 3},
            {"CrashLoopBackOff", "OOMKilled", 137}, {"CrashLoopBackOff", "Error", 127}, {"Running", "", 0},
        };
        for (Object[] c : casos) {
            System.out.printf("%-18s %-10s exit %-3s -> %s%n", c[0], c[1], c[2], proximoPasso((String) c[0], (String) c[1], (int) c[2]));
        }
    }
}
```

## Na prática

- **Tenha um runbook por sintoma**, com o comando que acha a causa, como a tabela acima. No incidente, ninguém inventa a ordem dos comandos.
- **Alerte antes do usuário.** O `kube-state-metrics` expõe `kube_pod_container_status_waiting_reason` (CrashLoopBackOff, ImagePullBackOff), `kube_pod_container_status_restarts_total` e `kube_pod_container_status_last_terminated_reason` (OOMKilled); alerte sobre reinícios em alta e sobre `Pending` por mais de alguns minutos (os alertas de SRE ficam na trilha CI/CD, Cloud & SRE).
- **Guarde os eventos.** Eles expiram em cerca de 1 hora; um exportador de eventos (para o log central) preserva o diário do incidente.
- **Reproduza em um pod de depuração.** `kubectl debug` (aula 11) acrescenta um container de ferramentas ao pod com problema, ou cria uma cópia (`--copy-to`) com um comando diferente (`sleep infinity`) para investigar um pod que morre cedo demais.
- **Do geral para o específico.** Se muitos pods de vários Deployments falham ao mesmo tempo, olhe o node (`describe node`: Conditions, taints, `Allocated resources`), o DNS (aula 33), a NetworkPolicy (aula 34) e o RBAC (aula 35, o `Forbidden`) **antes** de cada aplicação.
- **Não reinicie por reflexo.** `rollout restart` esconde a evidência (o `--previous` some) e raramente resolve a causa; colete logs e eventos primeiro.

## Armadilhas comuns

- **Ler os logs do container atual em um CrashLoopBackOff.** Use `--previous`.
- **Tratar `CrashLoopBackOff` como erro.** É o estado de espera; a causa está no exit code e no log.
- **Confundir `Pending` com `ContainerCreating`.** Um não tem node; o outro tem, e o problema é volume, rede ou imagem.
- **Culpar o Kubernetes por um `OOMKilled` em Java.** A JVM precisa saber do limite do container (`MaxRAMPercentage`).
- **Esperar que o Service funcione com pod `0/1`.** Pod não pronto fica fora dos endpoints, por design.
- **Corrigir o `targetPort` olhando só o Service.** Confirme a porta em que o container realmente escuta.
- **Perder os eventos.** Duram cerca de 1 hora; registre-os durante o incidente.
- **Apagar o pod para "limpar".** O pod novo nasce sem o histórico (restarts, last state) que mostraria a causa.

## Checklist de domínio

- [ ] Você segue a escada get, describe, events, logs e exec/debug de fora para dentro
- [ ] Você separa `Pending` (scheduler, quota, PVC) de `ContainerCreating` (volume, CNI, imagem)
- [ ] Você lê o evento de `ImagePullBackOff` e distingue tag, registry e credencial
- [ ] Você usa `logs --previous` e o exit code para diagnosticar um `CrashLoopBackOff`
- [ ] Você reconhece `OOMKilled` (exit 137) e liga o limite ao heap da JVM
- [ ] Você acha por que um Service não tem endpoints (selector, readiness, targetPort)

## Para ir além

- [Kubernetes: Debug Applications](https://kubernetes.io/docs/tasks/debug/debug-application/)
- [Kubernetes: Debug Pods](https://kubernetes.io/docs/tasks/debug/debug-application/debug-pods/)
- [Kubernetes: Debug Services](https://kubernetes.io/docs/tasks/debug/debug-application/debug-service/)
- [Kubernetes: Determine the Reason for Pod Failure](https://kubernetes.io/docs/tasks/debug/debug-application/determine-reason-pod-failure/)
- [Kubernetes: Debug Running Pods (kubectl debug)](https://kubernetes.io/docs/tasks/debug/debug-application/debug-running-pod/)
