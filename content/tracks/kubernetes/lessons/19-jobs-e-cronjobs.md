> **Em uma frase:** um **Job** roda pods **até terminar com sucesso** (`completions`, `parallelism`), repete as falhas com atraso crescente até o `backoffLimit` e pode ser limitado por prazo; um **CronJob** cria um Job por horário (`schedule`, `timeZone`, `concurrencyPolicy`); e, como o Kubernetes pode rodar o mesmo trabalho **duas vezes**, todo job precisa ser **idempotente**.

## O problema

Nem todo processo roda para sempre. Fechar o faturamento do mês, gerar um relatório, migrar uma tabela, reprocessar uma fila de mensagens atrasadas: são tarefas com **começo e fim**. Se você as colocar em um Deployment, o ReplicaSet vai reiniciar o pod toda vez que ele terminar com sucesso, porque a promessa do Deployment é "sempre N pods rodando". O resultado é um relatório gerado em loop, sem parar.

O **Job** muda a pergunta: em vez de "mantenha isso de pé", é "faça isso até dar certo, N vezes". Ele acompanha quantos pods terminaram com êxito, recria os que falharam (com limite), e se dá por satisfeito. O **CronJob** acrescenta o relógio, o "toda noite às 2h". Os dois escondem armadilhas conhecidas de produção: tarefas repetidas, execuções que se atropelam, e jobs que "somem" por falta de limpeza.

## Como funciona

### Completions e parallelism

O Job tem dois números: `completions` (quantos pods precisam **terminar com sucesso**) e `parallelism` (quantos rodam ao mesmo tempo). Um Job de 6 conclusões e paralelismo 3, no modo `Indexed`, executou em duas levas de três pods:

```yaml
apiVersion: batch/v1
kind: Job
metadata:
  name: lote
spec:
  completions: 6
  parallelism: 3
  completionMode: Indexed
  template:
    spec:
      restartPolicy: Never
      containers:
        - name: w
          image: busybox:1.37
          command: ["sh", "-c", "echo indice=$JOB_COMPLETION_INDEX; sleep 6"]
```

```text
kubectl get job lote
NAME   STATUS    COMPLETIONS   DURATION   AGE
lote   Running   3/6           12s        12s
lote   Complete  6/6           19s        24s
```

Os pods se chamam `lote-0-txd8v`, `lote-1-mkfvq`, e cada um recebeu a variável `JOB_COMPLETION_INDEX` com o seu índice, de 0 a 5. Esse é o modo `Indexed`: cada índice é uma **fatia de trabalho** com identidade, e o Job só termina quando **todos os índices** tiverem um sucesso (`completedIndexes: 0-5`). No modo padrão, `NonIndexed`, os pods são intercambiáveis e só se conta quantos terminaram; serve para consumir uma fila externa, em que cada pod pega o que aparecer.

O `restartPolicy` de um Job só pode ser `Never` ou `OnFailure` (nunca `Always`). Com `Never`, um pod que falha é **substituído por outro pod novo** (os pods falhos ficam para você ler o log); com `OnFailure`, o kubelet reinicia o container **no mesmo pod**.

### Falha, backoffLimit e prazos

O `backoffLimit` conta as falhas antes de o Job desistir (padrão **6**). As novas tentativas têm atraso exponencial: 10 s, 20 s, 40 s, e assim por diante, com teto de **6 minutos**. Em um Job com `backoffLimit: 3` e um comando que sempre falha, os pods foram criados com **11, 20 e 40 segundos** de diferença, e os eventos terminaram com:

```text
Warning  BackoffLimitExceeded  job-controller  Job has reached the specified backoff limit
```

Foram **4 pods** (1 execução inicial mais 3 novas tentativas). Duas outras travas completam a segurança:

| Campo | O que limita |
|---|---|
| `activeDeadlineSeconds` | O tempo **total** do Job. Estourou, o controller apaga os pods e marca `DeadlineExceeded`, mesmo que o `backoffLimit` não tenha acabado |
| `ttlSecondsAfterFinished` | Quanto tempo o Job (e seus pods) fica depois de terminar; depois é apagado. Sem isso, os Jobs se acumulam para sempre |

No teste, um Job com `activeDeadlineSeconds: 10` e `ttlSecondsAfterFinished: 60` terminou com `DeadlineExceeded: Job was active longer than specified deadline` e sumiu da lista pouco depois.

Nem toda falha merece repetição. Um erro de configuração (variável faltando, argumento inválido) falhará de novo e de novo, gastando as 6 tentativas e o atraso. O `podFailurePolicy` (estável desde a 1.31) decide por código de saída ou condição do pod:

```yaml
spec:
  backoffLimit: 6
  podFailurePolicy:
    rules:
      - action: FailJob            # falha na hora: repetir não adianta
        onExitCodes: {containerName: w, operator: In, values: [42]}
      - action: Ignore            # preempção e drain não contam como falha do trabalho
        onPodConditions:
          - type: DisruptionTarget
```

Um pod que saiu com o código 42 derrubou o Job imediatamente (`PodFailurePolicy: Container w for pod default/politica-cl5bq failed with exit code 42 matching FailJob rule at index 0`), sem passar pelo atraso. O `podFailurePolicy` exige `restartPolicy: Never`.

Para Jobs `Indexed`, o `backoffLimitPerIndex` (estável na **1.33**) conta as falhas **por índice**, e o `maxFailedIndexes` interrompe o Job quando muitos índices desistem. Em um teste com 4 índices em que o índice 2 sempre falha, os índices 0, 1 e 3 terminaram com sucesso e o Job fechou com `failedIndexes: "2"` e a condição `FailedIndexes`, em vez de repetir tudo.

### Idempotência

A documentação do Job avisa que, mesmo com `parallelism: 1`, `completions: 1` e `restartPolicy: Never`, **o mesmo programa pode ser iniciado duas vezes** (um node que perde contato com o control plane enquanto o pod ainda roda, por exemplo, e o Job cria o substituto). Tudo que um Job faz precisa tolerar isso: gravar de forma **repetível** (upsert, chave idempotente, arquivo com nome determinístico), e nunca "somar um" sem controle.

O worker abaixo processa uma **faixa** de 1.000.000 de itens conforme o índice, grava o resultado em arquivo temporário e o **renomeia** de forma atômica. Se a parte já existe, não faz nada. A configuração faltando termina com o código 42, a regra que acabamos de ver, e as outras falhas são temporárias:

```java
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;

public class WorkerIdempotente {
    static final int CONFIG_INVALIDA = 42; // casa com a regra FailJob do podFailurePolicy
    static final int FALHA_TEMPORARIA = 1;

    /** Faixa [inicio, fim) de itens que o índice processa; as faixas cobrem tudo, sem sobreposição. */
    static long[] faixa(int indice, int total, long itens) {
        long base = itens / total;
        long resto = itens % total;
        long inicio = indice * base + Math.min(indice, resto);
        long fim = inicio + base + (indice < resto ? 1 : 0);
        return new long[] {inicio, fim};
    }

    public static void main(String[] args) throws IOException {
        String idx = System.getenv("JOB_COMPLETION_INDEX");
        String tot = System.getenv("TOTAL_SHARDS");
        if (idx == null || tot == null) {
            System.err.println("faltam JOB_COMPLETION_INDEX e TOTAL_SHARDS: erro de configuração, não adianta repetir");
            System.exit(CONFIG_INVALIDA);
        }
        int indice = Integer.parseInt(idx);
        int total = Integer.parseInt(tot);
        Path destino = Path.of(System.getProperty("saida", "/saida"), "parte-" + indice + ".txt");

        if (Files.exists(destino)) { // a execução anterior já terminou esta parte (ou o pod foi repetido)
            System.out.println("parte " + indice + " já existe, nada a fazer");
            return;
        }
        long[] f = faixa(indice, total, 1_000_000);
        long soma = 0;
        for (long id = f[0]; id < f[1]; id++) soma += id % 7; // o "trabalho"

        // grava em arquivo temporário e renomeia: ninguém enxerga uma parte pela metade
        Path tmp = Files.createTempFile(destino.getParent(), "parte-" + indice, ".tmp");
        Files.writeString(tmp, "itens=[" + f[0] + "," + f[1] + ") soma=" + soma + "\n", StandardCharsets.UTF_8);
        Files.move(tmp, destino, StandardCopyOption.ATOMIC_MOVE);
        System.out.println("parte " + indice + " gravada: " + Files.readString(destino).trim());
    }
}
```

Executado três vezes, com `JOB_COMPLETION_INDEX` de 0 a 2 e `TOTAL_SHARDS=3`, o programa gravou `itens=[0,333334)`, `[333334,666667)` e `[666667,1000000)`: as faixas não se sobrepõem e cobrem tudo. Uma segunda execução do índice 1 respondeu `parte 1 já existe, nada a fazer`, e sem as variáveis o processo saiu com o código **42**. O `TOTAL_SHARDS` vai no manifesto com o mesmo valor de `completions`, porque o pod não enxerga o `completions` do Job sozinho. Em produção, o destino deve ser um **bucket ou banco**, não o disco do pod: o `/saida` do exemplo precisa ser um volume compartilhado, ou todo o trabalho some com o pod.

### CronJob

O CronJob guarda um `schedule` (cinco campos, como no cron do Unix) e um `jobTemplate`, e cria um Job por horário. Os campos que importam:

```yaml
apiVersion: batch/v1
kind: CronJob
metadata:
  name: relatorio
spec:
  schedule: "0 2 * * *"
  timeZone: "America/Sao_Paulo"
  concurrencyPolicy: Forbid
  startingDeadlineSeconds: 300
  successfulJobsHistoryLimit: 3
  failedJobsHistoryLimit: 1
  jobTemplate:
    spec:
      ttlSecondsAfterFinished: 86400
      template:
        spec:
          restartPolicy: Never
          containers:
            - name: relatorio
              image: relatorio:1.0
```

- **`timeZone`** (estável desde a **1.27**) usa um nome da base IANA. Sem ele, o horário é o do `kube-controller-manager`, normalmente **UTC**, e "2h" vira 23h de Brasília no dia anterior.
- **`concurrencyPolicy`**: `Allow` (padrão) deixa execuções se sobreporem; `Forbid` **pula** o horário se a execução anterior ainda roda; `Replace` apaga a execução antiga e inicia a nova.
- **`startingDeadlineSeconds`**: quanto tempo depois do horário ainda vale começar. Passado esse prazo, a execução é descartada e contada como perdida.
- **`successfulJobsHistoryLimit`** (padrão 3) e **`failedJobsHistoryLimit`** (padrão 1): quantos Jobs terminados ficam guardados para você consultar.

Em um teste com `* * * * *` e um job de 75 s com `Forbid`, o minuto seguinte gerou o evento `JobAlreadyActive: Not starting job because prior execution is running and concurrency policy is Forbid`; o horário perdido foi iniciado assim que a execução anterior terminou, porque ainda estava dentro do `startingDeadlineSeconds` de 30 s. Com `successfulJobsHistoryLimit: 2`, os Jobs mais antigos foram apagados. Os Jobs se chamam `relatorio-29934510`, o **número de minutos desde 1970** do horário agendado.

A regra dos **100 agendamentos perdidos**: se o controller encontra mais de 100 horários que deveria ter executado (o controller ficou fora do ar, ou o CronJob foi suspenso por muito tempo com `startingDeadlineSeconds` indefinido), ele registra o aviso `TooManyMissedTimes` e inicia **só o mais recente**. Os anteriores nunca rodam. O CronJob também **não garante exatamente uma execução**: a documentação admite que, em certas circunstâncias, dois Jobs podem ser criados, ou nenhum. É a idempotência de novo.

## Na prática

Para testar sem esperar o relógio: `kubectl create job --from=cronjob/relatorio teste-manual`. Para pausar durante uma manutenção, `kubectl patch cronjob relatorio -p '{"spec":{"suspend":true}}'`. Em todo Job de produção, defina `backoffLimit` explícito (o padrão 6, com atrasos de 10, 20, 40, 80, 160 e 320 segundos, só desiste depois de mais de 10 minutos), `activeDeadlineSeconds` (um job travado não pode rodar para sempre) e `ttlSecondsAfterFinished` (para não lotar o etcd). Prefira `Forbid` para tarefas que não toleram sobreposição, e `Replace` quando a execução nova faz a antiga perder o sentido (um cache a recarregar, por exemplo).

Quando **não** usar: processamento contínuo de fila (um Deployment com consumidores, ou um KEDA `ScaledJob`), e tarefas que dependem de **exatamente uma** execução (use bloqueio ou chave de idempotência dentro da aplicação, não o CronJob).

## Armadilhas comuns

- **Job sem `ttlSecondsAfterFinished`.** Cada execução deixa Job e pods para trás, e milhares deles pesam no API server e no etcd.
- **Fuso horário implícito.** O `schedule` em UTC roda em outro horário que o esperado; use `timeZone` explícito.
- **`concurrencyPolicy: Allow` com tarefa longa.** Uma execução lenta se sobrepõe à próxima e as duas disputam o mesmo recurso.
- **Tarefa não idempotente.** Um pod repetido gera cobrança duplicada, e-mail duplicado ou contagem dobrada.
- **`restartPolicy: Always`.** O API server recusa; só `Never` e `OnFailure` valem.
- **Esperar que `backoffLimit` conte reinício de container.** Com `Never`, ele conta pods falhos; com `OnFailure`, conta reinícios no pod.
- **CronJob suspenso por dias, sem `startingDeadlineSeconds`.** Ao reativar, só o horário mais recente roda, e o resto se perde (e com mais de 100 horários o controller ainda avisa).
- **Erro de configuração tratado como falha temporária.** Gasta todas as tentativas e o atraso; use `podFailurePolicy` com um código de saída próprio.

## Checklist de domínio

- [ ] Você explica `completions` e `parallelism`, e a diferença entre o modo `Indexed` e o `NonIndexed`
- [ ] Você descreve o atraso do `backoffLimit` (10 s dobrando, teto de 6 minutos) e o papel do `activeDeadlineSeconds` e do `ttlSecondsAfterFinished`
- [ ] Você usa `podFailurePolicy` e `backoffLimitPerIndex` para falhar rápido ou isolar um índice
- [ ] Você escreve um worker idempotente que usa `JOB_COMPLETION_INDEX`
- [ ] Você escolhe `concurrencyPolicy`, `timeZone` e `startingDeadlineSeconds` para um CronJob
- [ ] Você explica a regra dos 100 agendamentos perdidos e por que o CronJob não garante exatamente uma execução

## Para ir além

- [Kubernetes: Jobs](https://kubernetes.io/docs/concepts/workloads/controllers/job/)
- [Kubernetes: CronJob](https://kubernetes.io/docs/concepts/workloads/controllers/cron-jobs/)
- [Kubernetes: processamento paralelo com Job indexado](https://kubernetes.io/docs/tasks/job/indexed-parallel-processing-static/)
- [Kubernetes: política de falha de pods](https://kubernetes.io/docs/tasks/job/pod-failure-policy/)
