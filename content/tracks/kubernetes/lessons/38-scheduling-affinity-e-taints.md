> **Em uma frase:** para cada pod sem node, o **kube-scheduler** **filtra** os nodes que atendem às restrições (recursos pedidos, `nodeSelector`, affinity, taints e tolerations, topology spread) e **pontua** os que sobraram (por padrão, o menos alocado e o mais espalhado), escolhe o de maior pontuação e grava o `nodeName`; quando nenhum node passa no filtro, o pod fica `Pending` e o evento diz, node a node, por que: `0/3 nodes are available: ...`.

## O problema

Um Deployment de 3 réplicas fica com duas delas em `Pending` por quarenta minutos, e o evento diz `0/3 nodes are available: 1 Insufficient cpu, 2 node(s) had untolerated taint {dedicated: gpu}.`. Em outro cluster, as três réplicas do `pagamentos` caíram no mesmo node, e a manutenção desse node derrubou o serviço inteiro. Em um terceiro, os nodes caros com GPU estão cheios de pods comuns, porque nada os proibia.

O scheduler é um **motor de restrições com um desempate por pontuação**. Quase todo problema de "por que o pod foi parar aí" (ou "por que não foi a lugar nenhum") se resolve lendo o filtro e a pontuação na ordem em que o scheduler os aplica.

## Como funciona

### O ciclo de agendamento

O scheduler observa os pods com `spec.nodeName` vazio e os ordena em uma fila por **prioridade**. Para cada pod, executa:

1. **Filtragem (Filter):** descarta os nodes em que o pod não pode rodar. O resultado é a lista de nodes **viáveis**.
2. **Pontuação (Score):** cada plugin dá uma nota de 0 a 100 a cada node viável; as notas são ponderadas e somadas.
3. **Seleção e vínculo (Bind):** escolhe o node de maior nota (em empate, sorteia entre eles) e escreve o `nodeName` do pod.

Se a filtragem não deixa nenhum node, entra a **preempção** (mais adiante), e se ela também não ajuda o pod volta para a fila com o evento `FailedScheduling`.

O scheduler é um conjunto de **plugins** em pontos de extensão (a *scheduling framework*). Os plugins padrão que decidem a vida do dia a dia:

| Plugin | Filtra | Pontua |
|---|---|---|
| `NodeUnschedulable` | node com cordon (`SchedulingDisabled`) | |
| `TaintToleration` | taints `NoSchedule` e `NoExecute` não toleradas | menos taints `PreferNoSchedule` não toleradas |
| `NodeAffinity` | `nodeSelector` e `required` | `preferred` (pesos) |
| `NodeResourcesFit` | CPU, memória e outros **requests** que não cabem | menos alocado (padrão) |
| `PodTopologySpread` | `DoNotSchedule` com skew acima do máximo | `ScheduleAnyway`: menor skew |
| `InterPodAffinity` | affinity e anti-affinity `required` | `preferred` |
| `NodeResourcesBalancedAllocation` | | CPU e memória em proporção parecida |
| `ImageLocality` | | imagem já presente no node |

O que decide o filtro de recursos são os **requests** (aula 15), nunca o uso real: o node cabe quando `allocatable − soma dos requests dos pods já ali ≥ requests do novo pod`. Um pod sem requests "cabe" em qualquer lugar e é o que mais surpreende depois.

### nodeSelector e node affinity

O `nodeSelector` é a forma mais simples: um mapa de labels que o node **precisa** ter.

```yaml
spec:
  nodeSelector:
    disktype: ssd
```

A **node affinity** é a versão expressiva, com dois sabores. `requiredDuringSchedulingIgnoredDuringExecution` é filtro (se nenhum node casa, o pod fica `Pending`); `preferredDuringSchedulingIgnoredDuringExecution` é pontuação (um bônus de 1 a 100 por termo que casa). O `IgnoredDuringExecution` do nome significa que, se o label do node mudar depois, o pod **não é despejado**.

```yaml
spec:
  affinity:
    nodeAffinity:
      requiredDuringSchedulingIgnoredDuringExecution:
        nodeSelectorTerms:                 # os termos são OU
          - matchExpressions:              # as expressões de um termo são E
              - {key: topology.kubernetes.io/zone, operator: In, values: [sa-east-1a, sa-east-1b]}
      preferredDuringSchedulingIgnoredDuringExecution:
        - weight: 80
          preference:
            matchExpressions:
              - {key: disktype, operator: In, values: [ssd]}
```

Os operadores são `In`, `NotIn`, `Exists`, `DoesNotExist`, `Gt` e `Lt`. Os labels que quase sempre existem: `kubernetes.io/hostname`, `topology.kubernetes.io/zone` e `node.kubernetes.io/instance-type`.

### Affinity e anti-affinity entre pods

A **pod affinity** atrai um pod para perto de outros (o `web` na mesma zona do `cache`, para reduzir latência), e a **anti-affinity** o afasta (as réplicas do `pagamentos` em nodes diferentes). Elas olham os labels de **outros pods** dentro de um domínio de topologia (`topologyKey`):

```yaml
spec:
  affinity:
    podAntiAffinity:
      requiredDuringSchedulingIgnoredDuringExecution:
        - labelSelector: {matchLabels: {app: web}}
          topologyKey: kubernetes.io/hostname
```

No laboratório (um node só), um Deployment de 3 réplicas com essa regra teve **1 pod rodando e 2 em `Pending`**, com `1 node(s) didn't match pod anti-affinity rules`: a regra obriga "no máximo uma por node", e só havia um node. Em um cluster de produção, o mesmo erro aparece quando há mais réplicas do que nodes. É o custo da forma `required`: use `preferred` quando espalhar é desejável, e não obrigatório. Além disso, a affinity entre pods é **cara** para o scheduler em clusters grandes (ele compara com todos os pods do domínio), o que leva à alternativa a seguir.

### Taints e tolerations

A afinidade **atrai** pods a nodes; o **taint** faz o contrário: o node **repele** os pods que não o toleram. Um taint tem `chave=valor:efeito`:

| Efeito | O que faz |
|---|---|
| `NoSchedule` | pods sem toleration **não são agendados** ali (os que já estão, ficam) |
| `PreferNoSchedule` | o scheduler **evita**, mas pode usar se precisar (afeta só a pontuação) |
| `NoExecute` | não agenda **e despeja** os pods que já rodam e não toleram |

O pod declara a **toleration** correspondente (operador `Equal` com chave e valor, ou `Exists` só com a chave; sem `effect`, vale para todos os efeitos). Para `NoExecute`, o `tolerationSeconds` diz por quanto tempo o pod ainda aguenta ficar:

```yaml
spec:
  tolerations:
    - {key: dedicated, operator: Equal, value: gpu, effect: NoSchedule}
    - {key: manutencao, operator: Exists, effect: NoExecute, tolerationSeconds: 10}
```

Três fatos que o laboratório confirmou. **Tolerar não atrai**: o pod com toleration pode rodar no node com o taint, mas também em qualquer outro; para **dedicar** nodes use taint (repele os outros) **e** nodeSelector ou affinity (atrai os seus). Segundo, o **cordon** (`kubectl cordon`) é implementado como um taint `node.kubernetes.io/unschedulable:NoSchedule`, o que explica a mensagem `node(s) were unschedulable`. Terceiro, todo pod ganha automaticamente, pelo admission, as tolerations `node.kubernetes.io/not-ready` e `node.kubernetes.io/unreachable` com `tolerationSeconds: 300`: se um node cai, os pods dele só são despejados **depois de 5 minutos**. Com um taint `NoExecute` `manutencao=true`, o pod com `tolerationSeconds: 10` foi despejado (`TaintManagerEviction`) 10 segundos depois, e o sem toleration, na hora.

O próprio Kubernetes aplica taints de condição (`not-ready`, `unreachable`, `memory-pressure`, `disk-pressure`, `pid-pressure`) conforme o estado do node.

### Topology spread constraints

Para **espalhar** réplicas de forma uniforme, a ferramenta moderna é a `topologySpreadConstraints`: ela limita a diferença entre domínios (zonas, nodes) em vez de proibir a coabitação.

```yaml
spec:
  topologySpreadConstraints:
    - maxSkew: 1
      topologyKey: topology.kubernetes.io/zone
      whenUnsatisfiable: DoNotSchedule      # ou ScheduleAnyway
      labelSelector: {matchLabels: {app: web}}
```

O **skew** de um domínio é o número de pods casando o seletor ali, menos o menor número entre os domínios. Com 3 zonas e 2, 1 e 1 pods, colocar o próximo na primeira zona daria skew 2 (3 − 1), acima do `maxSkew: 1`; colocar na segunda dá skew 1 e passa. `DoNotSchedule` é filtro (pod `Pending` se não houver domínio dentro do limite), e `ScheduleAnyway` é só pontuação. É mais flexível e mais barata que a anti-affinity, e é a recomendação para espalhar entre zonas e nodes.

### Prioridade e preempção

Um **PriorityClass** dá um número ao pod (`priorityClassName`). Pods de maior prioridade vão primeiro na fila, e, se nenhum node cabe, o scheduler tenta a **preempção**: encontra um node onde, **despejando pods de menor prioridade**, o novo caberia, e despeja. No laboratório, um pod `batch` de prioridade 1000 pedia 20 dos 22 CPUs do node; ao chegar uma `api-critica` de prioridade 100000 pedindo 10, o `batch` foi terminado e a `api-critica` ficou `Running`, depois de passar por `nominatedNodeName` (o node "reservado" durante o despejo). O despejo respeita o `terminationGracePeriodSeconds` e tenta honrar PDBs, mas **não os garante**. As classes de sistema (`system-cluster-critical`, `system-node-critical`) usam valores de ordem de dois bilhões.

### O que o laboratório mostrou

O `kubectl describe pod` (ou os eventos) de um pod `Pending` mostra a razão em **uma linha**, com a contagem de nodes por motivo. No laboratório (1.34.1, um node só), cada restrição produziu uma mensagem diferente:

```text
nodeSelector disktype=ssd (nenhum node tem):
  0/1 nodes are available: 1 node(s) didn't match Pod's node affinity/selector. ...
requests de 100 CPUs e 900Gi:
  0/1 nodes are available: 1 Insufficient cpu, 1 Insufficient memory. ...
taint dedicated=gpu:NoSchedule:
  0/1 nodes are available: 1 node(s) had untolerated taint {dedicated: gpu}. ...
node em cordon:
  0/1 nodes are available: 1 node(s) were unschedulable. ...
anti-affinity required com 3 réplicas:
  0/1 nodes are available: 1 node(s) didn't match pod anti-affinity rules. ...
```

Três detalhes de leitura. O filtro **para no primeiro plugin que reprova** o node, então um node que falha em duas coisas aparece uma vez (na primeira); só os recursos listam **mais de um motivo**, como `Insufficient cpu, Insufficient memory`, cada um contando o node. As razões vêm **ordenadas** pelo texto. E o final (`preemption: 0/1 nodes are available: 1 Preemption is not helpful for scheduling`) é o resultado da tentativa de preempção; no caso de `Insufficient cpu`, ela também não ajuda porque nenhum pod de menor prioridade liberaria CPU suficiente.

### A pontuação em Java

O programa abaixo repete, em miniatura, o filtro e a pontuação `LeastAllocated` do scheduler (a nota de cada recurso é `(allocatable − requested) × 100 ÷ allocatable`, e a nota final é a média), com a mensagem de `Pending`:

```java
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;

public class Escalonador {
    /** taints: só os NoSchedule, no formato "chave: valor" da mensagem do scheduler. */
    record Node(String nome, long cpu, long mem, long cpuUsada, long memUsada, Map<String, String> labels, List<String> taints) {}
    record Pod(long cpu, long mem, Map<String, String> selector, List<String> tolerations) {}

    /** Primeiro motivo de rejeição, na ordem dos plugins: taint, seletor, recursos. Nulo se o node serve. */
    static List<String> motivos(Pod p, Node n) {
        for (String t : n.taints()) {
            if (!p.tolerations().contains(t)) return List.of("node(s) had untolerated taint {" + t + "}");
        }
        for (var e : p.selector().entrySet()) {
            if (!e.getValue().equals(n.labels().get(e.getKey()))) return List.of("node(s) didn't match Pod's node affinity/selector");
        }
        List<String> falta = new ArrayList<>();
        if (p.cpu() > n.cpu() - n.cpuUsada()) falta.add("Insufficient cpu");
        if (p.mem() > n.mem() - n.memUsada()) falta.add("Insufficient memory");
        return falta;
    }

    /** NodeResourcesFit, estratégia LeastAllocated: média das notas de CPU e de memória. */
    static int leastAllocated(Pod p, Node n) {
        long notaCpu = (n.cpu() - n.cpuUsada() - p.cpu()) * 100 / n.cpu();
        long notaMem = (n.mem() - n.memUsada() - p.mem()) * 100 / n.mem();
        return (int) ((notaCpu + notaMem) / 2);
    }

    public static void main(String[] args) {
        List<Node> nodes = List.of(
            new Node("node-1", 4000, 8192, 2000, 4096, Map.of("disktype", "ssd"), List.of()),
            new Node("node-2", 4000, 8192, 1000, 2048, Map.of("disktype", "ssd"), List.of()),
            new Node("node-3", 4000, 8192, 500, 1024, Map.of(), List.of("dedicated: gpu")));
        Pod pod = new Pod(1500, 2048, Map.of("disktype", "ssd"), List.of());

        Map<String, Integer> motivosContados = new TreeMap<>();
        String melhor = null;
        int melhorNota = -1;
        for (Node n : nodes) {
            List<String> m = motivos(pod, n);
            if (m.isEmpty()) {
                int nota = leastAllocated(pod, n);
                System.out.printf("%s: viável, nota %d%n", n.nome(), nota);
                if (nota > melhorNota) { melhorNota = nota; melhor = n.nome(); }
            } else {
                System.out.printf("%s: rejeitado (%s)%n", n.nome(), String.join(", ", m));
                for (String razao : m) motivosContados.merge(razao, 1, Integer::sum);
            }
        }
        System.out.println("escolhido: " + melhor);

        // Sem nenhum node viável, a mensagem do evento: razões ordenadas, com a contagem de nodes
        Pod enorme = new Pod(100_000, 900_000, Map.of(), List.of());
        Map<String, Integer> contagem = new TreeMap<>();
        for (Node n : nodes) for (String razao : motivos(enorme, n)) contagem.merge(razao, 1, Integer::sum);
        List<String> partes = new ArrayList<>();
        contagem.forEach((razao, qtd) -> partes.add(qtd + " " + razao));
        java.util.Collections.sort(partes); // o scheduler ordena as frases já com a contagem
        System.out.println("0/" + nodes.size() + " nodes are available: " + String.join(", ", partes) + ".");
    }
}
```

A saída mostra o `node-1` (nota 18) e o `node-2` (nota 43) viáveis, o `node-3` rejeitado pelo taint, e a escolha do `node-2`, o menos alocado; a segunda parte monta a mensagem do evento para um pod impossível de caber: `0/3 nodes are available: 1 node(s) had untolerated taint {dedicated: gpu}, 2 Insufficient cpu, 2 Insufficient memory.` (as frases saem ordenadas **depois** de acrescentar a contagem).

O segundo programa calcula o **skew** da topology spread e diz em quais zonas o próximo pod pode cair:

```java
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;

public class TopologySpread {
    /** Zonas em que o próximo pod pode ser colocado sem passar do maxSkew (DoNotSchedule). */
    static List<String> permitidas(Map<String, Integer> podsPorZona, int maxSkew) {
        int minimo = podsPorZona.values().stream().mapToInt(Integer::intValue).min().orElse(0);
        List<String> ok = new ArrayList<>();
        for (var e : podsPorZona.entrySet()) {
            int depois = e.getValue() + 1;
            // o mínimo global só sobe se o pod entra na zona que hoje é a mínima e ela é a única
            int novoMinimo = (e.getValue() == minimo && contar(podsPorZona, minimo) == 1) ? minimo + 1 : minimo;
            int skew = depois - novoMinimo;
            System.out.printf("  %s: %d pods -> skew %d%s%n", e.getKey(), e.getValue(), skew, skew <= maxSkew ? "" : "  (acima de " + maxSkew + ")");
            if (skew <= maxSkew) ok.add(e.getKey());
        }
        return ok;
    }

    static int contar(Map<String, Integer> m, int valor) {
        return (int) m.values().stream().filter(v -> v == valor).count();
    }

    public static void main(String[] args) {
        Map<String, Integer> zonas = new TreeMap<>(Map.of("sa-east-1a", 2, "sa-east-1b", 1, "sa-east-1c", 1));
        System.out.println("zonas 2/1/1, maxSkew 1:");
        System.out.println("  permitidas: " + permitidas(zonas, 1));
        Map<String, Integer> desigual = new TreeMap<>(Map.of("sa-east-1a", 3, "sa-east-1b", 1, "sa-east-1c", 1));
        System.out.println("zonas 3/1/1, maxSkew 1:");
        System.out.println("  permitidas: " + permitidas(desigual, 1));
    }
}
```

## Na prática

- **Declare requests honestos** (aula 15) em todos os pods: o scheduler só enxerga isso. Um pod sem requests é um "convidado invisível" que enche o node.
- **Espalhe com `topologySpreadConstraints`** (zona e node), e use anti-affinity `required` só quando a coabitação for realmente proibida; combine com PodDisruptionBudget (aula 18) para que o espalhamento sobreviva às manutenções.
- **Nodes dedicados = taint + affinity.** O taint impede o uso por outros workloads; a affinity (ou o nodeSelector) leva os seus até lá. Pools de GPU, de spot e de sistema são os casos clássicos.
- **Tolere com cuidado.** `operator: Exists` sem chave tolera **todos** os taints, inclusive os de saúde do node; reserve para DaemonSets de infraestrutura (aula 17).
- **Defina PriorityClasses** em poucos níveis (crítico, padrão, batch) e atribua conscientemente: uma classe alta em tudo anula a preempção. Pods de batch com `preemptionPolicy: Never` não despejam ninguém.
- **Diagnostique um `Pending` em três passos:** `kubectl describe pod` (a linha `FailedScheduling`), `kubectl describe node` (taints, `Allocatable` e `Allocated resources`) e `kubectl get events --field-selector reason=FailedScheduling`. Se o motivo é `Insufficient`, a resposta pode ser o Cluster Autoscaler ou o Karpenter (aula 31).
- **Em clusters que mudam**, o scheduler **não rebalanceia**: ele decide uma vez, na criação do pod. O projeto *descheduler* reavalia e despeja os que ficaram mal colocados.

## Armadilhas comuns

- **Confundir toleration com afinidade.** Tolerar um taint só **permite** ir ao node; não leva o pod até lá.
- **Anti-affinity `required` com mais réplicas do que nodes.** O excedente fica `Pending`; use `preferred` ou topology spread.
- **Pod sem requests.** Cabe em qualquer lugar e satura o node sem que o scheduler perceba.
- **`nodeSelector` com label inexistente ou com erro de digitação.** O pod fica `Pending` com `didn't match Pod's node affinity/selector`; confira `kubectl get nodes --show-labels`.
- **Esperar que mudar o label do node mova o pod.** O `IgnoredDuringExecution` não despeja; só o `NoExecute` despeja.
- **Esquecer o despejo de 5 minutos.** Quando um node cai, os pods só saem depois de `tolerationSeconds: 300`; ajuste para serviços que precisam de recuperação rápida.
- **Prioridade alta para tudo.** Sem hierarquia, a preempção vira loteria, e um job de batch pode derrubar uma API.
- **`DoNotSchedule` com `maxSkew: 1` em zonas desequilibradas.** Se uma zona não tem capacidade, os pods ficam `Pending` mesmo havendo espaço em outras.

## Checklist de domínio

- [ ] Você descreve o ciclo filtrar, pontuar e vincular, e o papel dos requests
- [ ] Você escreve nodeSelector e node affinity (`required` e `preferred`) e explica o `IgnoredDuringExecution`
- [ ] Você diferencia taint de affinity, conhece os três efeitos e usa `tolerationSeconds`
- [ ] Você calcula o skew de uma topology spread constraint e escolhe `DoNotSchedule` ou `ScheduleAnyway`
- [ ] Você explica prioridade e preempção e o papel dos PDBs
- [ ] Você lê a mensagem `0/N nodes are available` e diagnostica o motivo de um `Pending`

## Para ir além

- [Kubernetes: Scheduling, Preemption and Eviction](https://kubernetes.io/docs/concepts/scheduling-eviction/)
- [Kubernetes: Assigning Pods to Nodes](https://kubernetes.io/docs/concepts/scheduling-eviction/assign-pod-node/)
- [Kubernetes: Taints and Tolerations](https://kubernetes.io/docs/concepts/scheduling-eviction/taint-and-toleration/)
- [Kubernetes: Pod Topology Spread Constraints](https://kubernetes.io/docs/concepts/scheduling-eviction/topology-spread-constraints/)
- [Kubernetes: Pod Priority and Preemption](https://kubernetes.io/docs/concepts/scheduling-eviction/pod-priority-preemption/)
