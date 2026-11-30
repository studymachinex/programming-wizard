> **Em uma frase:** `requests` são o que o **scheduler** reserva (e, na CPU, o peso de cada container em disputa), `limits` são o teto que o **kernel** aplica (CPU com *throttling* em `cpu.max`, memória com *OOMKilled* e código **137** em `memory.max`); a combinação dos dois define a classe de QoS do pod e a ordem em que ele é despejado, e uma JVM que ignora o limite do container é morta sem aviso.

## O problema

Uma API Java roda bem em desenvolvimento e, em produção, o pod reinicia a cada poucas horas. `kubectl describe pod` mostra `Last State: Terminated, Reason: OOMKilled, Exit Code: 137`. Nos logs da aplicação, **nenhum** `OutOfMemoryError`: a JVM não chegou a reclamar de nada, o processo simplesmente sumiu. O time aumenta o heap (`-Xmx`) "para dar folga", e o problema piora.

O outro sintoma é mais sutil: a latência é boa na média e ruim de tempos em tempos. As métricas mostram CPU **abaixo** do limite e, mesmo assim, o container é *throttled* em boa parte dos períodos. Os dois casos têm a mesma raiz: `requests` e `limits` são dois mecanismos diferentes, com consequências diferentes, e uma aplicação Java precisa saber em que cgroup está rodando. Na trilha Docker (aula 2), os cgroups eram a primitiva; aqui eles são o contrato do cluster.

## Como funciona

### Requests e limits: quem usa cada um

```yaml
resources:
  requests:
    cpu: 500m
    memory: 512Mi
  limits:
    cpu: "2"
    memory: 512Mi
```

`500m` é meio CPU (500 milicores); `Mi` é mebibyte (1024²), e `M` é megabyte (1000²): `512M` e `512Mi` **não** são o mesmo valor.

| | `requests` | `limits` |
|---|---|---|
| Quem usa | o **scheduler** (soma o que cabe em cada nó) e o kubelet (QoS, eviction) | o **kernel**, pelo cgroup do container |
| CPU | `cpu.weight`: o peso relativo quando há disputa | `cpu.max`: teto por período, com **throttling** |
| Memória | só scheduling e eviction (não limita nada no kernel) | `memory.max`: ao passar, o kernel mata o processo (**OOMKilled**) |
| Se faltar | o pod fica `Pending` (nenhum nó tem espaço) | nada: o container roda sem teto |

A CPU é um recurso **compressível**: passar do limite só deixa o processo mais lento. A memória é **incompressível**: não há como "desacelerar" uma alocação, então o único remédio do kernel é matar. Essa assimetria explica quase tudo o que vem a seguir.

Em um pod de teste com `requests.cpu: 100m` e `limits.cpu: 200m`, os arquivos do cgroup v2 dentro do container mostraram a tradução exata:

```text
/sys/fs/cgroup/cpu.max      20000 100000     # 20 ms de CPU a cada período de 100 ms = 200m
/sys/fs/cgroup/cpu.weight   4                # 100m viram peso 4 (a escala vai de 1 a 10000)
```

### Throttling de CPU

O `cpu.max` funciona por **cota**: o container pode usar 20 ms de CPU em cada janela de 100 ms (com 200m); gastou os 20 ms, **todas as threads param** até a próxima janela, mesmo que o nó tenha CPU sobrando. O `cpu.stat` conta os períodos:

```text
nr_periods 209
nr_throttled 207
throttled_usec 1857457
```

Um laço de CPU puro foi *throttled* em 207 dos 209 períodos, e quase 1,9 s das 4,2 s foi tempo parado. Para uma aplicação com picos (a JVM na partida, com JIT e GC; uma requisição que usa vários núcleos em paralelo), um limite baixo transforma milissegundos de trabalho em dezenas de milissegundos de espera, e a latência de cauda sofre. Por isso há quem **não defina** `limits.cpu` e confie nos `requests` (o peso garante a parte de cada um em disputa); em troca, perde-se o teto contra vizinhos barulhentos e a previsibilidade do `cpu.max`. Um namespace com `LimitRange` ou política de cluster que **exige** limit de CPU mudam a conta (aula 8).

### OOMKilled: a memória do container

Quando a soma da memória do cgroup (heap, pilhas, páginas de arquivo mapeadas, tudo) passa de `memory.max`, o *OOM killer* do kernel mata um processo dentro do cgroup. O container termina com **código 137** (128 + 9, SIGKILL) e o kubelet registra `OOMKilled`. Com um programa que reservava memória dentro de um limite de 256 Mi (e `-Xmx600m`, bem acima do limite), o resultado foi:

```text
NAME   READY   STATUS      RESTARTS   AGE
oom    0/1     OOMKilled   0          28s

{"terminated":{"exitCode":137,"reason":"OOMKilled", ...}}
```

Repare no que **não** aparece: um `OutOfMemoryError`. Esse erro é da JVM, quando o **heap** chega ao `-Xmx`. O `OOMKilled` é do **kernel**, quando o **processo inteiro** passa do limite do container. Heap cheio gera exceção e log; limite estourado gera SIGKILL sem nenhuma chance de a JVM escrever uma linha. O `kubectl describe pod` (`Last State`) e o `kubectl get pod -o jsonpath='{.status.containerStatuses[0].lastState}'` são os lugares de olhar.

### Classes de QoS e despejo

O Kubernetes classifica cada pod a partir dos requests e limits **de todos os containers**:

| Classe | Condição | Em um nó sob pressão |
|---|---|---|
| **Guaranteed** | todo container tem `requests` = `limits` em CPU **e** memória | despejado por último |
| **Burstable** | ao menos um request ou limit, mas não é Guaranteed | despejado depois dos BestEffort, começando por quem **mais passa dos requests** |
| **BestEffort** | nenhum request nem limit | despejado primeiro |

A classe aparece em `status.qosClass` (nos testes: `BestEffort`, `Burstable` e `Guaranteed`, para pods com nada, com requests menores que limits e com requests iguais aos limits). Quando o nó fica sem memória, o **kubelet** faz *eviction*: escolhe pods por classe, prioridade e uso acima dos requests, e os apaga (o pod termina `Failed` com motivo `Evicted`). E o kernel, no OOM do **nó**, usa `oom_score_adj` derivado da classe para escolher a vítima. Dois tipos de morte diferentes: `OOMKilled` (o container estourou o **próprio** limite) e `Evicted` (o nó estava sem recursos e o pod foi escolhido).

Uma regra que se estabilizou na prática: para memória, `requests` = `limits`, porque a memória não é compressível e um request menor que o limite só adia a surpresa para o momento em que o nó estiver cheio.

### A JVM dentro do container

Desde o JDK 10 (com backport para o 8u191), a JVM é **container-aware**: lê `memory.max` e `cpu.max` do cgroup, em vez da memória e dos núcleos do nó. O programa abaixo imprime o que ela enxerga:

```java
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;

public class LimitesDoContainer {
    static String ler(String arquivo) {
        try {
            return Files.readString(Path.of("/sys/fs/cgroup/" + arquivo)).trim();
        } catch (IOException e) {
            return "indisponivel";
        }
    }

    static String mib(long bytes) {
        return bytes / (1024 * 1024) + " MiB";
    }

    public static void main(String[] args) {
        Runtime rt = Runtime.getRuntime();
        String memoryMax = ler("memory.max");
        String cpuMax = ler("cpu.max");
        System.out.println("cgroup memory.max   = " + memoryMax
                + ("max".equals(memoryMax) || memoryMax.equals("indisponivel") ? "" : " (" + mib(Long.parseLong(memoryMax)) + ")"));
        System.out.println("cgroup cpu.max      = " + cpuMax);
        System.out.println("JVM maxMemory()     = " + mib(rt.maxMemory()) + "  (teto do heap)");
        System.out.println("JVM availableProcs  = " + rt.availableProcessors());
        if (!"indisponivel".equals(memoryMax) && !"max".equals(memoryMax)) {
            double razao = 100.0 * rt.maxMemory() / Long.parseLong(memoryMax);
            System.out.printf("heap / limite       = %.0f%%%n", razao);
        }
    }
}
```

Em pods de teste (`eclipse-temurin:21`, `requests.cpu: 500m`, `limits.cpu: 2`, `limits.memory: 512Mi`):

```text
sem flags:                       memory.max = 512 MiB  cpu.max = 200000 100000
                                 maxMemory() = 123 MiB  availableProcessors = 2   (heap = 24% do limite)

-XX:MaxRAMPercentage=70:         maxMemory() = 348 MiB  (68% do limite)
```

O padrão do `MaxRAMPercentage` é **25%**: com 512 Mi, o heap máximo foi de 123 MiB, e **três quartos** da memória do container ficaram sem uso. Foi o que levou muita gente a "dar folga" com `-Xmx`. Dois detalhes: em containers pequenos a JVM usa um percentual maior (`MinRAMPercentage`, 50%; em um pod de 256 Mi o heap foi de 121 MiB, 48%), e o número de CPUs vem do `cpu.max` arredondado para cima (um limite de `500m` dá 1 processador, e de `2` dá 2), o que dimensiona o pool de GC e o `ForkJoinPool.commonPool()`. `-XX:ActiveProcessorCount` força o valor.

O erro oposto ao 25% é o heap **perto de 100%** do limite, e é o que produz o `OOMKilled`: a JVM usa memória **fora do heap**:

- **Metaspace** (classes carregadas) e **code cache** do JIT;
- **pilhas de threads**: cada thread reserva ~1 MiB (o residente costuma ser menor);
- **buffers diretos** (`ByteBuffer.allocateDirect`, Netty, drivers de banco);
- estruturas do GC e arquivos mapeados.

O programa a seguir faz a conta de um orçamento, com números de ordem de grandeza:

```java
public class OrcamentoDeMemoria {

    record Orcamento(long limiteMiB, long heapMiB, long foraDoHeapMiB, long usoEstimadoForaMiB) {
        boolean cabe() {
            return usoEstimadoForaMiB <= foraDoHeapMiB;
        }
    }

    static Orcamento calcular(long limiteMiB, double maxRamPercentage, int threads, long metaspaceMiB, long codeCacheMiB, long diretosMiB) {
        long heap = Math.round(limiteMiB * maxRamPercentage / 100.0);
        long fora = limiteMiB - heap;
        long overheadDoProcesso = 40;           // libs nativas, GC, estruturas internas da JVM
        long uso = threads + metaspaceMiB + codeCacheMiB + diretosMiB + overheadDoProcesso;
        return new Orcamento(limiteMiB, heap, fora, uso);
    }

    public static void main(String[] args) {
        for (double pct : new double[] {25, 50, 70, 85}) {
            Orcamento o = calcular(512, pct, 50, 60, 32, 32);
            System.out.printf("MaxRAMPercentage=%2.0f%%  heap=%3d MiB  sobra=%3d MiB  estimativa=%3d MiB  %s%n",
                    pct, o.heapMiB(), o.foraDoHeapMiB(), o.usoEstimadoForaMiB(), o.cabe() ? "cabe" : "OOMKilled provável");
        }
    }
}
```

Para 512 Mi, 50 threads, 60 Mi de metaspace, 32 Mi de code cache e 32 Mi de buffers diretos, a estimativa de uso fora do heap é de **214 MiB**: 25% (sobram 384) e 50% (256) cabem, e 70% (154) e 85% (77) **não**: o heap pode crescer até o limite e o processo passa de 512 Mi. A faixa segura costuma ser **50 a 75%**, conforme o que a aplicação faz fora do heap; meça com `-XX:NativeMemoryTracking=summary` e `jcmd <pid> VM.native_memory`. Duas flags ajudam: `-XX:+ExitOnOutOfMemoryError` (se o heap acabar, a JVM sai e o pod reinicia, em vez de ficar meio morta) e `-XX:+HeapDumpOnOutOfMemoryError` com o dump em um volume.

## Na prática

Um ponto de partida para um serviço Java típico:

```yaml
resources:
  requests: { cpu: 500m, memory: 768Mi }
  limits:   { memory: 768Mi }              # sem limit de CPU, ou um limit generoso
env:
  - name: JAVA_TOOL_OPTIONS
    value: "-XX:MaxRAMPercentage=65 -XX:+ExitOnOutOfMemoryError"
```

Como escolher os números: observe o consumo real sob carga (`kubectl top pod`, métricas do Prometheus), use o **p95 ou p99** do uso como `requests`, e some uma margem para o `limits` de memória. Requests muito altos desperdiçam o cluster (o scheduler reserva o que ninguém usa); muito baixos geram nós superlotados e eviction. A ferramenta de ajuste automático é o VPA (aula 31), e o limite agregado por namespace é a quota (aula 8).

Para diagnosticar:

```bash
kubectl describe pod api | grep -A6 "Last State"           # OOMKilled, Exit Code 137
kubectl get pod api -o jsonpath='{.status.qosClass}'        # Guaranteed, Burstable ou BestEffort
kubectl exec api -- cat /sys/fs/cgroup/memory.max /sys/fs/cgroup/cpu.max
kubectl exec api -- cat /sys/fs/cgroup/cpu.stat             # nr_throttled e throttled_usec
kubectl top pod api --containers                            # exige o metrics-server
```

## Armadilhas comuns

- **`-Xmx` maior que o limite do container.** O heap pode crescer além do `memory.max`, e o kernel mata a JVM com 137 e sem `OutOfMemoryError`. Prefira `MaxRAMPercentage`.
- **Deixar o padrão de 25%.** Três quartos da memória reservada ficam ociosos. Ajuste para 50 a 75%, medindo o que há fora do heap.
- **Heap em 90% ou mais do limite.** Metaspace, pilhas e buffers diretos não cabem, e o `OOMKilled` chega sob carga, não na partida.
- **Limite de CPU baixo para uma JVM.** O JIT e o GC na partida são *throttled* e a latência de cauda sobe. Meça `nr_throttled` antes de apertar.
- **Nenhum `requests`.** O pod é BestEffort: o scheduler não reserva nada e ele é o primeiro a ser despejado. Em um namespace com quota, é recusado.
- **Confundir `OOMKilled` com `Evicted`.** O primeiro é o container passando do próprio limite; o segundo é o nó sem recursos. A causa e o remédio são diferentes.
- **Unidades trocadas.** `512M` é 512 000 000 bytes, `512Mi` é 536 870 912; e `500` de CPU é 500 núcleos, não `500m`.

## Checklist de domínio

- [ ] Você diferencia `requests` (scheduler, `cpu.weight`) de `limits` (`cpu.max`, `memory.max`)
- [ ] Você explica o throttling de CPU e o lê em `cpu.stat`
- [ ] Você explica o OOMKilled com código 137 e a diferença para o `OutOfMemoryError` e para o `Evicted`
- [ ] Você classifica um pod em Guaranteed, Burstable ou BestEffort e diz a ordem de despejo
- [ ] Você dimensiona `MaxRAMPercentage` considerando metaspace, pilhas e buffers diretos
- [ ] Você lê `memory.max` e `cpu.max` de dentro do container e prevê o que a JVM vai enxergar

## Para ir além

- [Kubernetes: gerenciamento de recursos para pods e containers](https://kubernetes.io/docs/concepts/configuration/manage-resources-containers/)
- [Kubernetes: classes de QoS de pods](https://kubernetes.io/docs/concepts/workloads/pods/pod-qos/)
- [Kubernetes: eviction por pressão no nó](https://kubernetes.io/docs/concepts/scheduling-eviction/node-pressure-eviction/)
- [Oracle: JVM em containers e MaxRAMPercentage](https://docs.oracle.com/en/java/javase/21/docs/specs/man/java.html)
