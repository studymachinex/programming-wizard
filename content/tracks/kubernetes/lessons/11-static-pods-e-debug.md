> **Em uma frase:** **static pods** são pods que o **kubelet** lê de um diretório do próprio nó, sem controller e sem scheduler, e que aparecem na API como **mirror pods** somente de leitura; para investigar um pod que não tem shell nem ferramentas, o `kubectl debug` anexa um **container efêmero** a ele (GA na 1.25) ou abre um pod no **nó**.

## O problema

Dois problemas opostos, uma mesma curiosidade sobre "quem é dono do pod".

O primeiro: quem sobe o `kube-apiserver`, se ele mesmo é o que cria pods? Alguém precisa iniciar o control plane **antes** de existir uma API. A resposta (aula 4) é que o kubeadm escreve arquivos YAML em `/etc/kubernetes/manifests` e o **kubelet** os executa direto, sem pedir nada a ninguém. São os static pods.

O segundo: a imagem da sua aplicação é *distroless* (só a JVM e o seu jar, sem `sh`, `curl`, `ps` nem `jcmd`). O pod entra em um estado estranho, e `kubectl exec -it pod -- sh` responde `executable file not found in $PATH`. Instalar ferramentas na imagem de produção é a pior saída; recriar o pod com outra imagem faz o problema sumir antes de você vê-lo. Os **containers efêmeros** resolvem isso: um container de diagnóstico, com as ferramentas que você quiser, que **entra em um pod já em execução**.

## Como funciona

### Static pods e mirror pods

O kubelet aceita pods por três caminhos: a API (o normal), um **diretório de manifestos** e uma URL. No diretório, configurado em `staticPodPath` na configuração do kubelet (`/etc/kubernetes/manifests` no kubeadm; `/var/lib/rancher/k3s/agent/pod-manifests` no k3s), cada arquivo YAML descreve um pod. O kubelet observa o diretório: arquivo novo cria o pod, arquivo alterado recria o pod, arquivo apagado apaga o pod. Sem scheduler, sem Deployment, sem etcd envolvido: o pod pertence **àquele nó**.

Para que o cluster consiga **ver** o pod, o kubelet cria na API um **mirror pod**: um objeto de espelho, com o nome do pod seguido do nome do nó (`kube-apiserver-cp1`) e anotações como `kubernetes.io/config.source: file` e `kubernetes.io/config.mirror`. O espelho é só leitura: o dono é o kubelet. Em um teste no k3s, colocar o arquivo `estatico.yaml` no diretório de manifestos fez aparecer o pod `estatico-<nó>` em segundos, com o `ownerReferences` apontando para o **Node**, e não para um ReplicaSet:

```text
NAME                    READY   STATUS    RESTARTS   AGE   IP          NODE
estatico-4fce530451a3   1/1     Running   0          17s   10.42.0.7   4fce530451a3
```

E `kubectl delete pod estatico-4fce530451a3` apagou o objeto da API, mas o kubelet o **recriou** logo em seguida (o pod voltou a `Pending` e depois `Running`). A única forma de apagar um static pod de verdade é remover o arquivo do disco do nó.

| Característica | Pod comum | Static pod |
|---|---|---|
| Quem cria | API server, via controller ou `kubectl` | kubelet, lendo arquivo do nó |
| Quem agenda | scheduler | ninguém: roda no nó do arquivo |
| Objeto na API | o pod | um mirror pod, somente leitura |
| `kubectl delete` | apaga | o kubelet recria |
| Pode referenciar ConfigMap/Secret/ServiceAccount | sim | não (a API ainda não existe quando ele sobe) |

Usos legítimos: componentes do control plane (kubeadm), agentes que precisam existir mesmo se a API cair, e experimentos de nó. Para o resto, um DaemonSet (aula 17) faz o mesmo com gerenciamento pela API.

### Containers efêmeros e `kubectl debug`

Um **container efêmero** é um container adicionado a um pod **existente**, pela subrecurso `ephemeralcontainers`, sem recriar o pod. É estável desde a **1.25**. Ele serve só para depuração: não aceita portas, probes nem resources, **não pode ser removido nem reiniciado** (continua listado em `spec.ephemeralContainers` até o pod terminar) e não existe nos manifestos que você escreve; só o `kubectl debug` (ou a API) o cria.

```bash
kubectl debug -it semshell --image=busybox:1.36 --target=semshell -- sh
```

Na prática, em um pod com a imagem `pause` (sem shell algum), o `kubectl exec ... -- sh` falhou, mas o `kubectl debug` com `--target` funcionou. O `--target=<container>` põe o container efêmero no **namespace de processos** do alvo (quando o runtime suporta), e então o `ps` mostra os processos dele:

```text
PID   USER     TIME  COMMAND
    1 65535     0:00 /pause
   13 root      0:00 sh -c ps; ...
```

Sem o `--target`, o container efêmero tem o próprio namespace de PID e só enxerga os próprios processos. Medido com o programa Java abaixo, que lista o que o container vê, a diferença é nítida:

```java
import java.util.Comparator;

public class VisaoDeProcessos {
    public static void main(String[] args) {
        // lista os processos que ESTE container enxerga: com --target, inclui os do container alvo
        ProcessHandle.allProcesses()
                .sorted(Comparator.comparingLong(ProcessHandle::pid))
                .forEach(p -> System.out.println(p.pid() + "\t" + p.info().commandLine().orElse("?")));
    }
}
```

```text
com --target=app                                       sem --target
1   /opt/java/openjdk/bin/java -Xmx128m ... Saude.java 1   /usr/bin/dash -c ...
42  /opt/java/openjdk/bin/java /tmp/V.java             8   /opt/java/openjdk/bin/java /tmp/V.java
```

Com o alvo, o PID 1 é a JVM **da aplicação**. Com um container efêmero de JDK, `jcmd -l` listou a JVM do alvo e `jcmd 1 VM.flags` mostrou as flags dela, o que dá `Thread.print`, `GC.heap_info` e `jfr` em uma aplicação cuja imagem não tem nenhuma ferramenta. Isso exigiu `--profile=sysadmin`, porque o `jcmd` conversa com a JVM alvo pelo sistema de arquivos do processo (`/proc/1/root`).

**Perfis** (`--profile`) definem as permissões do container de debug: `general`, `baseline`, `restricted`, `netadmin`, `sysadmin` e o `legacy` (o padrão na época do teste, com aviso de descontinuação). Com `legacy`, `ls /proc/1/root/` deu `Permission denied`; com `sysadmin`, listou o filesystem do alvo. Use o perfil **mínimo** que resolve: o `sysadmin` é privilegiado.

Outros modos do mesmo comando:

```bash
kubectl debug meu-pod -it --image=busybox --copy-to=meu-pod-debug --share-processes   # cópia do pod
kubectl debug meu-pod -it --copy-to=meu-pod-debug --container=app --image=app:debug   # troca a imagem na cópia
kubectl debug node/no-1 -it --image=busybox:1.36                                      # pod de debug no nó
```

O `--copy-to` cria um **pod novo**, cópia do original, onde você pode mudar o comando ou a imagem sem tocar no que está em produção: útil quando o container não sobe e você precisa de um shell no mesmo ambiente. O `debug node/...` cria um pod no nó, com o sistema de arquivos do nó montado em `/host` (um `ls /host` no teste listou o disco do nó), para ler logs do kubelet, ver `iptables` ou checar o disco. Esse pod **fica** depois do comando (em `Completed` ou `Running`) e precisa ser apagado à mão.

## Na prática

Um roteiro de diagnóstico, do menos para o mais invasivo:

1. `kubectl describe pod` e `kubectl logs --previous`: a maioria dos problemas termina aqui (aula 40).
2. `kubectl exec`, se a imagem tiver shell.
3. `kubectl debug -it <pod> --image=<ferramentas> --target=<container>`: processos, rede (`ss`, `curl localhost`) e, com `sysadmin`, o filesystem do alvo.
4. `kubectl debug <pod> --copy-to=<copia>`: uma cópia onde se pode trocar imagem e comando.
5. `kubectl debug node/<no>`: o próprio nó.

Dois cuidados com o RBAC e a segurança: criar containers efêmeros exige permissão em `pods/ephemeralcontainers`, que deve ser concedida a quem faz plantão e não a todo mundo, e, com `--target` e um perfil como o `sysadmin`, o container de debug alcança o filesystem do alvo por `/proc/1/root`, o que inclui os **Secrets** montados nele. O container de debug também **não vai embora**: o pod com `ephemeralContainers` adicionados é recriado limpo na próxima troca de pod, e o `kubectl get pod -o yaml` mantém o registro do que foi anexado, o que serve de auditoria.

Sobre os static pods, duas dicas: em um cluster kubeadm, olhar `/etc/kubernetes/manifests` no nó do control plane é a forma de ver exatamente como o `kube-apiserver` foi configurado (flags, certificados, volumes), e **editar o arquivo reinicia o componente**: um erro de YAML derruba o API server, então mantenha uma cópia fora do diretório. E, com o kind (aula 4), o "nó" é um container Docker: o diretório de manifestos está dentro dele, e `docker exec` chega lá.

## Armadilhas comuns

- **Tentar apagar um static pod com `kubectl delete`.** O kubelet o recria. Remova o arquivo de manifesto do nó.
- **Esperar que o static pod use ConfigMaps, Secrets ou ServiceAccounts.** Ele sobe sem depender da API, e o kubelet não permite essas referências.
- **Editar um manifesto do control plane sem backup.** O kubelet aplica na hora; um YAML inválido derruba o componente e o `kubectl` para de responder.
- **Esquecer o `--target`.** Sem ele, o container de debug não vê os processos do alvo, e o `ps` parece vazio.
- **Usar `--profile=sysadmin` por hábito.** É um container privilegiado dentro de um pod que pode ser de produção. Prefira o perfil mínimo.
- **Esperar remover o container efêmero.** Ele não pode ser removido nem reiniciado; se algo deu errado, crie outro com outro `--container`.
- **Deixar o pod de `debug node/` para trás.** Ele continua existindo no namespace; apague-o depois.

## Checklist de domínio

- [ ] Você explica o que é `staticPodPath` e como o kubelet trata criação, mudança e remoção de arquivos
- [ ] Você reconhece um mirror pod (nome com sufixo do nó, anotações, dono Node) e sabe por que o `delete` não adianta
- [ ] Você diferencia um pod comum de um static pod em quem cria, quem agenda e o que a API enxerga
- [ ] Você anexa um container efêmero com `kubectl debug --target` e explica o efeito do `--target`
- [ ] Você escolhe entre `--copy-to`, container efêmero e `debug node/` conforme o caso
- [ ] Você depura uma JVM sem ferramentas na imagem com `jcmd` a partir de um container efêmero

## Para ir além

- [Kubernetes: criar static pods](https://kubernetes.io/docs/tasks/configure-pod-container/static-pod/)
- [Kubernetes: containers efêmeros](https://kubernetes.io/docs/concepts/workloads/pods/ephemeral-containers/)
- [Kubernetes: depurar pods em execução](https://kubernetes.io/docs/tasks/debug/debug-application/debug-running-pod/)
- [Kubernetes: depurar nós com kubectl debug](https://kubernetes.io/docs/tasks/debug/debug-cluster/kubectl-node-debug/)
