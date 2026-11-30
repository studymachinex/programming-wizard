> **Em uma frase:** um **DaemonSet** garante **um pod em cada node elegível**, inclusive nos nodes que entram no cluster depois, e por isso é a carcaça dos agentes que precisam existir em toda máquina (coleta de logs, métricas, rede, armazenamento); o que decide quem é "elegível" são `nodeSelector`, affinity e **taints com tolerations**, e o ritmo da troca de versão é `maxUnavailable` (ou `maxSurge`) por node.

## O problema

Um Deployment de 3 réplicas diz "quero 3 pods em algum lugar", e o scheduler escolhe onde. Isso serve para uma API, mas não para o coletor de logs: ele precisa ler `/var/log/pods` **daquele node**, e um node sem coletor é um node cujos logs se perdem quando o pod some. O mesmo vale para o agente de métricas do node, o plugin de rede (CNI), o plugin de armazenamento e o próprio `kube-proxy` nos clusters montados com kubeadm.

Dá para tentar com um Deployment e `podAntiAffinity`, mas o resultado é frágil: o número de réplicas precisa acompanhar o número de nodes à mão, e um node novo (autoscaler, reposição de máquina) fica sem agente até alguém lembrar de escalar. O DaemonSet inverte a lógica: você não diz quantos, diz **onde** (todos os nodes que casarem com a regra), e o controller cuida da contagem.

## Como funciona

### Um pod por node elegível

O `daemonset-controller` compara a lista de nodes com os pods que tem. Para cada node elegível sem pod, cria um; para cada pod em node que deixou de ser elegível, apaga. Em um cluster de teste (k3s 1.34, três nodes, com o taint de control plane aplicado à mão no `node-1`), o DaemonSet da seção seguinte criou **2 pods**, não 3:

```text
kubectl get ds agente-logs
NAME          DESIRED   CURRENT   READY   UP-TO-DATE   AVAILABLE   NODE SELECTOR   AGE
agente-logs   2         2         2       2            2           <none>          21s
```

O `DESIRED` é o número de nodes elegíveis. Depois de a toleration entrar (mais abaixo), foi a 3; ao incluir um quarto node no cluster, foi a 4 em cerca de 40 segundos, sem nenhum `kubectl scale`: o node entrou, o controller viu e criou o pod. Apagar um pod à mão o recria, como num ReplicaSet. O DaemonSet que o próprio k3s usa para o balanceador de serviços, o `svclb-traefik`, mostra o mesmo padrão em `kubectl get ds -n kube-system`: um pod por node (e a aula 20 volta a ele).

### Como o pod chega ao node

Desde a 1.12 (beta) e de forma estável a partir da 1.17, quem **agenda** os pods de DaemonSet é o scheduler padrão, não o controller. O controller cria o pod já com uma regra de **node affinity** que fixa o node, e o scheduler só a executa:

```json
{"nodeAffinity":{"requiredDuringSchedulingIgnoredDuringExecution":{"nodeSelectorTerms":[{"matchFields":[{"key":"metadata.name","operator":"In","values":["node-3"]}]}]}}}
```

Isso importa por dois motivos: a prioridade e a preempção valem para os pods do DaemonSet, e os recursos pedidos (`requests`) são considerados. Se o node não tem CPU livre para o pedido do agente, o pod fica `Pending` ali, e o scheduler pode até **expulsar um pod de menor prioridade** se o agente tiver uma `priorityClassName` maior (agentes críticos usam `system-node-critical`).

### Taints, tolerations e nodes restritos

O node do control plane, nos clusters de kubeadm, traz o taint `node-role.kubernetes.io/control-plane:NoSchedule`. Um DaemonSet comum **não** roda nele, e foi exatamente o que aconteceu no teste (o k3s não aplica esse taint por padrão; foi aplicado à mão). Para o agente cobrir também o control plane, é preciso uma toleration:

```yaml
apiVersion: apps/v1
kind: DaemonSet
metadata:
  name: agente-logs
spec:
  selector:
    matchLabels: {app: agente-logs}
  updateStrategy:
    type: RollingUpdate
    rollingUpdate:
      maxUnavailable: 1
  template:
    metadata:
      labels: {app: agente-logs}
    spec:
      tolerations:
        - key: node-role.kubernetes.io/control-plane
          operator: Exists
          effect: NoSchedule
      containers:
        - name: agente
          image: nginx:1.27-alpine
          resources:
            requests: {cpu: 20m, memory: 32Mi}
```

O controller também **adiciona sozinho** tolerations para os taints que o próprio Kubernetes cria: `not-ready` e `unreachable` (`NoExecute`, sem prazo), `disk-pressure`, `memory-pressure`, `pid-pressure` e `unschedulable`. É por isso que o agente continua no node em dificuldade, e continua num node isolado com `kubectl cordon`: faz sentido, o agente é justamente quem coleta o que está acontecendo.

Para restringir a um subconjunto, use `nodeSelector` ou affinity. No teste, um DaemonSet com `nodeSelector: {disco: ssd}` ficou com `DESIRED 0`; ao rodar `kubectl label node node-2 disco=ssd`, o pod apareceu em poucos segundos, e `kubectl label node node-2 disco-` o apagou.

### Rolling update

O `updateStrategy` padrão é `RollingUpdate`, e o `maxUnavailable` padrão é **1**: o controller apaga o pod de um node, espera o novo ficar pronto e passa ao próximo. Existem duas variações:

| Estratégia | Comportamento |
|---|---|
| `maxUnavailable: N` | Até N nodes sem o agente ao mesmo tempo; mais rápido, mais risco |
| `maxSurge: 1` (com `maxUnavailable: 0`) | O pod novo sobe **antes** do antigo sair, sem janela sem agente; estável desde a **1.25** |
| `type: OnDelete` | O controller não troca nada; o pod novo só nasce quando você apaga o antigo |

O `maxSurge` exige `maxUnavailable: 0`; o API server recusou a combinação `maxSurge: 1` com `maxUnavailable: 1` (`may not be set when maxUnavailable is non-zero`). E não use `maxSurge` com **`hostPort`** ou `hostNetwork` em porta fixa: os dois pods, antigo e novo, disputariam a mesma porta no node. Acompanhe com `kubectl rollout status ds/agente-logs` e volte com `kubectl rollout undo ds/agente-logs`.

A conta mostra o custo do `maxUnavailable: 1`. Em 500 nodes, com 20 s para puxar a imagem, 5 s para iniciar e `minReadySeconds: 10`, são 500 ondas:

```java
public class DuracaoDoRollout {
    /** Tempo total, em segundos, para trocar o agente em todos os nodes, em ondas de maxUnavailable nodes. */
    static long segundos(int nodes, int maxUnavailable, int puxarImagem, int iniciar, int minReadySeconds) {
        long ondas = (nodes + maxUnavailable - 1L) / maxUnavailable;
        return ondas * (puxarImagem + iniciar + minReadySeconds);
    }

    public static void main(String[] args) {
        for (int mu : new int[] {1, 5, 10}) {
            long s = segundos(500, mu, 20, 5, 10);
            System.out.printf("500 nodes, maxUnavailable=%d: %d ondas, %d min%n", mu, (500 + mu - 1) / mu, s / 60);
        }
    }
}
```

A saída é `500 ondas, 291 min` para `maxUnavailable: 1`, `58 min` para 5 e `29 min` para 10 (modelo simples, que ignora o paralelismo da API). Um agente com 5 horas de rollout é um problema operacional; `maxUnavailable` em percentual (`10%`) escala com o cluster.

### O agente em Java: quem sou eu e onde estou

Um agente precisa saber **em qual node** roda. A resposta é a Downward API (`fieldRef: spec.nodeName`) e, para ler os arquivos do node, um volume `hostPath`:

```java
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.stream.Stream;

public class ColetorDoNode {
    public static void main(String[] args) throws IOException, InterruptedException {
        // o nome do node vem da Downward API (fieldRef: spec.nodeName)
        String node = System.getenv().getOrDefault("NODE_NAME", "desconhecido");
        Path raiz = Path.of(args.length > 0 ? args[0] : "/host/var/log/pods");

        while (true) {
            long arquivos;
            long bytes;
            try (Stream<Path> s = Files.walk(raiz)) {
                var logs = s.filter(p -> p.toString().endsWith(".log")).toList();
                arquivos = logs.size();
                bytes = logs.stream().mapToLong(p -> p.toFile().length()).sum();
            }
            System.out.printf("node=%s logs=%d bytes=%d%n", node, arquivos, bytes);
            Thread.sleep(Long.getLong("intervalo.ms", 30_000));
            if (Boolean.getBoolean("uma.vez")) return;
        }
    }
}
```

No manifesto, `env` com `valueFrom.fieldRef.fieldPath: spec.nodeName` entrega o `NODE_NAME`, e `volumes` com `hostPath: {path: /var/log/pods}` montado como somente leitura em `/host/var/log/pods` dá acesso aos arquivos. É o mesmo mecanismo dos coletores de verdade (Fluent Bit, Vector, Promtail), só que menor.

## Na prática

Quando usar DaemonSet: coletores de logs, agentes de métricas e de segurança, plugins de rede e de armazenamento, e qualquer coisa que dependa de **um recurso do node** (disco local, dispositivo, interface). Quando **não** usar: uma aplicação comum que "por acaso" quer uma réplica por node; ali um Deployment com `topologySpreadConstraints` é mais flexível. Um agente precisa de `requests` e `limits` realistas (aula 15): ele roda em **todo** node, então o custo se multiplica pelo número de máquinas, e um agente sem `requests` é `BestEffort` e o primeiro a ser expulso sob pressão de memória.

Para falar com o agente do mesmo node, as opções são `hostPort`, `hostNetwork` ou um Service com `internalTrafficPolicy: Local` (aula 22); `status.hostIP` na Downward API entrega o IP do node ao pod.

No dia a dia de operação, `kubectl drain` **não** apaga pods de DaemonSet: sem `--ignore-daemonsets` ele recusa (`cannot delete DaemonSet-managed Pods`), e com a opção os pods ficam no node, que é o comportamento certo, porque o controller os recriaria na hora. Os pods do agente só somem quando o node sai do cluster.

## Armadilhas comuns

- **Esperar o agente no control plane sem toleration.** O pod "falta" nesses nodes, e o `DESIRED` mostra um número menor do que o de nodes. Confira os taints com `kubectl describe node`.
- **Sem `requests`.** O agente vira `BestEffort`, é expulso na primeira pressão de memória, e justo quando o node mais precisa de observabilidade.
- **`maxUnavailable: 1` em cluster grande.** O rollout leva horas. Use percentual, e valide com um subconjunto de nodes antes (`nodeSelector` ou `OnDelete` num canário).
- **`maxSurge` com `hostPort`.** Antigo e novo pod disputam a porta e o novo fica `Pending`.
- **Imagem com `latest` e `imagePullPolicy` padrão.** A troca não dispara, porque o template não muda (mesma regra do Deployment da aula 13).
- **Tratar `kubectl delete pod` como remoção do agente.** O DaemonSet recria; para desligar, apague o DaemonSet ou mude o seletor de nodes.
- **Esquecer que o DaemonSet consome a cota do namespace** (aula 8): um pod por node multiplica `requests` e pode estourar o ResourceQuota.

## Checklist de domínio

- [ ] Você explica por que o `DESIRED` do DaemonSet acompanha o número de nodes e não um `replicas`
- [ ] Você diz quem agenda os pods (scheduler padrão, com node affinity por `metadata.name`)
- [ ] Você escreve a toleration que cobre o node do control plane e sabe quais o controller adiciona sozinho
- [ ] Você restringe um DaemonSet a um grupo de nodes com `nodeSelector` e mostra o efeito de rotular um node
- [ ] Você compara `maxUnavailable`, `maxSurge` e `OnDelete`, e sabe quando o `maxSurge` não serve
- [ ] Você explica por que `kubectl drain` exige `--ignore-daemonsets`

## Para ir além

- [Kubernetes: DaemonSet](https://kubernetes.io/docs/concepts/workloads/controllers/daemonset/)
- [Kubernetes: executar um rolling update em um DaemonSet](https://kubernetes.io/docs/tasks/manage-daemon/update-daemon-set/)
- [Kubernetes: taints e tolerations](https://kubernetes.io/docs/concepts/scheduling-eviction/taint-and-toleration/)
- [Kubernetes: Downward API](https://kubernetes.io/docs/concepts/workloads/pods/downward-api/)
