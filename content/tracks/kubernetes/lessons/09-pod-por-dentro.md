> **Em uma frase:** o **pod** é um grupo de containers que dividem rede (um IP e o `localhost`), IPC e hostname porque o runtime os põe nos mesmos namespaces de um container de infraestrutura, o **pause**, mas **não** dividem o sistema de arquivos nem a árvore de processos: o que eles trocam por arquivos precisa de um **volume** compartilhado.

## O problema

Na trilha Docker, o container era a unidade: um `docker run` para a aplicação, outro para o proxy, e uma rede para ligá-los. No Kubernetes a unidade de agendamento é o **pod**, e ele costuma ter um container só. Quando tem dois, a razão é forte: um processo auxiliar que precisa estar **sempre junto** da aplicação, no mesmo nó e falando por `localhost`: um proxy de mTLS, um agente de logs, um carregador de configuração.

As dúvidas aparecem rápido. "Por que o `localhost` do sidecar enxerga a porta da minha aplicação, mas o `ls` dele não vê os meus arquivos?" "O pod está `Running`, mas o container está em `CrashLoopBackOff`: qual dos dois é o estado de verdade?" "Meu container terminou com sucesso e o Kubernetes o reiniciou. Por quê?" Todas têm a mesma raiz: o pod é uma **composição** de namespaces compartilhados e isolados, com duas camadas de estado (a do pod e a de cada container), e é preciso saber qual é qual.

## Como funciona

### O container pause

Quando o kubelet cria um pod, o primeiro container que o runtime sobe não é o seu. É o **sandbox** do pod, também chamado de container **pause** (a imagem `registry.k8s.io/pause`): um processo que não faz nada além de dormir. O papel dele é **segurar os namespaces**: o runtime cria os namespaces de rede, IPC e UTS (hostname) uma vez, para o sandbox, e os containers de verdade **entram** neles. Se o seu container cair e for recriado, o namespace de rede continua vivo, e por isso o IP do pod **não muda** entre restarts de container. Só um pod novo recebe um IP novo.

Em um cluster k3s de teste, um pod de dois containers mostrou isso. O `crictl pods` lista o sandbox, e o `crictl ps` só os dois containers (o pause fica do lado do pod):

```text
POD ID         CREATED          STATE   NAME   NAMESPACE   ATTEMPT   RUNTIME
a21cfff3b8664  15 seconds ago   Ready   web    default     0         (default)

CONTAINER      IMAGE          STATE     NAME      POD ID         POD   NAMESPACE
21dab02344bde  b116e15507444  Running   sidecar   a21cfff3b8664  web   default
ba044b69300ff  b116e15507444  Running   app       a21cfff3b8664  web   default
```

### O que é compartilhado e o que não é

| Recurso | Entre os containers do pod | Por quê |
|---|---|---|
| Rede (IP, portas, `localhost`) | **compartilhado** | todos entram no netns do sandbox |
| IPC e UTS (hostname) | **compartilhado** | idem |
| Sistema de arquivos (`mnt`) | **separado** | cada container tem sua imagem e camada gravável |
| Processos (`pid`) | **separado**, por padrão | `shareProcessNamespace: true` muda isso |
| Volumes declarados | **compartilhado**, se montado nos dois | é o canal explícito de arquivos |

Essa tabela foi conferida com o programa Java abaixo, que lê os links simbólicos de `/proc/self/ns/`: o alvo de cada link identifica o namespace, e dois processos com o mesmo número estão **no mesmo** namespace.

```java
import java.io.IOException;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Collections;
import java.util.List;

public class Namespaces {
    public static void main(String[] args) throws Exception {
        String nome = args.length > 0 ? args[0] : "container";
        for (String ns : List.of("net", "ipc", "pid", "mnt", "uts")) {
            System.out.printf("%-8s %s: %s%n", nome, ns, lerNamespace(ns));
        }
        for (NetworkInterface nic : Collections.list(NetworkInterface.getNetworkInterfaces())) {
            for (InetAddress ip : Collections.list(nic.getInetAddresses())) {
                if (ip.getAddress().length == 4) System.out.printf("%-8s ip %s = %s%n", nome, nic.getName(), ip.getHostAddress());
            }
        }
    }

    // /proc/self/ns/<tipo> é um link simbólico cujo alvo identifica o namespace (ex.: net:[4026533313])
    static String lerNamespace(String tipo) {
        try {
            return Files.readSymbolicLink(Path.of("/proc/self/ns/" + tipo)).toString();
        } catch (IOException | UnsupportedOperationException e) {
            return "indisponivel";
        }
    }
}
```

Rodando a mesma classe nos dois containers de um pod (imagem `eclipse-temurin:21-jdk`, o código vindo de um ConfigMap), os logs foram:

```text
app      net: net:[4026533378]        sidecar  net: net:[4026533378]
app      ipc: ipc:[4026533441]        sidecar  ipc: ipc:[4026533441]
app      uts: uts:[4026533440]        sidecar  uts: uts:[4026533440]
app      pid: pid:[4026533444]        sidecar  pid: pid:[4026533447]
app      mnt: mnt:[4026533443]        sidecar  mnt: mnt:[4026533446]
app      ip eth0 = 10.42.0.55         sidecar  ip eth0 = 10.42.0.55
```

Rede, IPC e UTS iguais; PID e mount diferentes; o mesmo IP `10.42.0.55`. Na prática: um container escutando em `127.0.0.1:8080` é alcançado pelo outro como `localhost:8080`, sem Service, sem DNS, sem rede de container no meio (`wget -qO- http://localhost:8080` no sidecar devolveu a resposta da aplicação). A contrapartida é que **dois containers do mesmo pod não podem usar a mesma porta**: é um IP só.

O que **não** é compartilhado também apareceu: o sidecar tentou `ls /dados`, onde a aplicação escreve, e falhou. Para trocar arquivos, declare um volume e monte-o nos dois, em caminhos que cada um escolhe:

```yaml
spec:
  volumes:
    - name: dados
      emptyDir: {}
  containers:
    - name: app
      volumeMounts: [{ name: dados, mountPath: /dados }]
    - name: sidecar
      volumeMounts: [{ name: dados, mountPath: /compartilhado }]
```

O `emptyDir` nasce vazio com o pod, vive no disco do nó (ou na memória, com `medium: Memory`) e **some quando o pod some**: sobrevive a restarts de container, não a recriações do pod.

### Fase do pod versus estado do container

São duas camadas, e `kubectl get pods` mistura as duas na coluna `STATUS`.

- **Fase do pod** (`status.phase`): um resumo grosseiro com cinco valores: `Pending` (aceito, mas ainda sem todos os containers criados: agendamento, pull de imagem, init containers), `Running` (ao menos um container rodando, ou iniciando, ou reiniciando), `Succeeded` (todos terminaram com 0 e não serão reiniciados), `Failed` (todos terminaram, ao menos um com erro, e não serão reiniciados) e `Unknown` (o nó não responde).
- **Estado do container** (`status.containerStatuses[].state`): `Waiting` (com um `reason`, como `ContainerCreating`, `ImagePullBackOff` ou `CrashLoopBackOff`), `Running` ou `Terminated` (com `exitCode` e `reason`, como `Completed`, `Error` ou `OOMKilled`).

O ponto que mais confunde: **`CrashLoopBackOff` não é uma fase**. É o `reason` de um container em `Waiting`, e a fase do pod continua `Running`. O mesmo vale para `Error` e `Completed`: a coluna `STATUS` do `kubectl` mostra o motivo do container quando existe um. Com quatro pods de teste:

```text
NAME     PHASE       RESTARTS   WAITING            TERMINATED
ok0      Succeeded   0          <none>             Completed
err1     Failed      0          <none>             Error
onf      Running     2          <none>             Error
crash2   Running     5          CrashLoopBackOff   <none>
```

### restartPolicy e o backoff

A `restartPolicy` do **pod** decide o que o kubelet faz quando um container termina: `Always` (o padrão: reinicia sempre, mesmo se saiu com 0), `OnFailure` (só se saiu com código diferente de 0) e `Never`. Ela é do pod inteiro, e um Deployment só aceita `Always`; `Never` e `OnFailure` são o território dos Jobs (aula 19).

Os restarts não são imediatos. O kubelet aplica um **backoff exponencial**: a documentação descreve 10 s, 20 s, 40 s, e assim por diante, com teto de **5 minutos**, e o contador **zera depois que o container roda 10 minutos sem problemas**. É nesse intervalo de espera que o container aparece como `Waiting` com `reason: CrashLoopBackOff`. É o mesmo mecanismo do `--restart` do Docker (aula 19 da trilha Docker), só que com os parâmetros fixos no kubelet.

No k3s 1.34 de teste, um container que saía com erro imediatamente teve o primeiro restart cerca de 2 s depois e os seguintes a ~11, ~29, ~48 e ~91 s de intervalo: a ordem de grandeza da documentação (10, 20, 40, 80 s), com alguns segundos a mais do laço do kubelet. Há duas mudanças em andamento que valem um aviso: o gate `ReduceDefaultCrashLoopBackOffDecay` (alfa desde a 1.33, desligado por padrão) reduz o início para 1 s e o teto para 60 s, e o `KubeletCrashLoopBackOffMax` (beta desde a 1.35) permite configurar o teto por nó. Confira a versão do seu cluster antes de assumir os números padrão.

## Na prática

Os comandos que respondem às três perguntas do começo:

```bash
kubectl get pod web -o jsonpath='{.status.phase}{"\n"}'
kubectl get pod web -o jsonpath='{range .status.containerStatuses[*]}{.name}{" "}{.state}{"\n"}{end}'
kubectl exec web -c sidecar -- wget -qO- http://localhost:8080
kubectl describe pod web          # eventos, restarts, lastState e a razão da última saída
kubectl logs web -c app --previous   # o log da execução ANTERIOR, depois de um crash
```

O `--previous` é o que salva em um crash loop: o container atual acabou de ser recriado e quase não tem log, mas o anterior ainda está disponível. E o `lastState.terminated` mostra `exitCode` e `reason` (`137` com `OOMKilled`, aula 15).

Quando usar mais de um container no pod? Só quando eles têm o **mesmo ciclo de vida e escala** e precisam de **localhost ou disco local** entre si. Um banco e a aplicação **não** formam um pod: escalam de forma diferente e têm vidas diferentes. A regra prática é perguntar "se eu dobrar as réplicas da aplicação, este processo também dobra?". Se sim (proxy, agente de logs), é sidecar; se não, é outro Deployment com um Service na frente.

Um detalhe para quem escreve servidores em Java: um container que escuta em `127.0.0.1` é alcançado pelos outros containers do pod, mas **não** pelo Service nem por outros pods (o tráfego chega pela interface `eth0`). Um sidecar que só faz bind em loopback é exatamente o que você quer para uma porta administrativa; uma aplicação com `server.address=127.0.0.1` não recebe nenhuma requisição externa e passa a falhar a readiness.

## Armadilhas comuns

- **Achar que o `CrashLoopBackOff` é a fase do pod.** É o motivo de um container em espera; a fase segue `Running`. Use `describe` e `lastState` para ver a causa.
- **Dividir arquivos sem volume.** Os containers do pod têm sistemas de arquivos separados; sem `volumeMounts` nos dois, o outro não vê nada.
- **Duas aplicações na mesma porta.** O IP e as portas são do pod: o segundo container que tentar `bind` na 8080 recebe `Address already in use`.
- **Colocar um banco no mesmo pod da aplicação.** Eles passam a escalar juntos e a morrer juntos, e o estado do banco some com o pod.
- **Esperar o IP fixo.** O IP sobrevive ao restart de um container, mas **não** à recriação do pod. Use Services (aula 20), nunca o IP do pod.
- **Esquecer o `--previous` e olhar só o log atual.** Em um crash loop, o log útil é o da execução anterior.
- **Usar `restartPolicy: Never` em um Deployment.** O API server recusa: o Deployment exige `Always`.

## Checklist de domínio

- [ ] Você explica o que o container pause faz e por que o IP do pod sobrevive ao restart de um container
- [ ] Você lista o que os containers do pod compartilham (rede, IPC, UTS) e o que não (mount, pid)
- [ ] Você compartilha arquivos entre dois containers com um `emptyDir` montado nos dois
- [ ] Você distingue a fase do pod do estado do container e localiza `CrashLoopBackOff`
- [ ] Você descreve o backoff (10 s dobrando até 5 min, zera após 10 min) e as três `restartPolicy`
- [ ] Você diagnostica um crash loop com `describe`, `lastState` e `logs --previous`

## Para ir além

- [Kubernetes: Pods](https://kubernetes.io/docs/concepts/workloads/pods/)
- [Kubernetes: ciclo de vida do pod](https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/)
- [Kubernetes: volumes e emptyDir](https://kubernetes.io/docs/concepts/storage/volumes/#emptydir)
- [Kubernetes: compartilhar o namespace de processos entre containers](https://kubernetes.io/docs/tasks/configure-pod-container/share-process-namespace/)
