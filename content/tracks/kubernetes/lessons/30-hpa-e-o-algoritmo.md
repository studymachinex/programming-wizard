> **Em uma frase:** o HPA v2 calcula `desiredReplicas = ceil(currentReplicas × currentMetricValue / desiredMetricValue)` a cada 15 segundos, ignora diferenças de até 10% (a tolerância), mede a CPU como **utilização relativa aos requests** (sem requests, o HPA de CPU não funciona) e lê as métricas do metrics-server, que as coleta a cada cerca de 15 segundos.

## O problema

Uma campanha de marketing dobra o tráfego da API, e a CPU dos três pods sobe a 90%. O time lembra que "tem HPA", abre `kubectl get hpa` e vê `cpu: <unknown>/70%`: nada escala. Em outro episódio, o HPA funciona, mas leva dois minutos para chegar ao número de pods que o tráfego exigia, e o time conclui, errado, que ele é lento.

As duas situações têm a mesma raiz: **o que o HPA mede e como ele calcula** não são intuitivos. A métrica é uma média relativa a um denominador que **você** declara (o request), a escala acontece em passos, e pods recém-criados, que ainda não têm métrica, entram na conta de uma forma deliberadamente conservadora.

## Como funciona

### A cadeia de métricas

Quatro componentes participam, e cada um tem o seu ritmo:

1. O **kubelet** expõe o consumo dos containers (CPU e memória, via cAdvisor).
2. O **metrics-server** (um add-on, já embutido no k3s) coleta isso de todos os kubelets, em geral a cada **15 s**, guarda **só o valor mais recente** na memória e o serve pela API agregada `metrics.k8s.io`. É o que alimenta o `kubectl top`.
3. O **HPA controller** (parte do kube-controller-manager) roda um laço a cada **15 s**, lê as métricas dos pods do alvo e calcula as réplicas.
4. Ele escreve o resultado no subrecurso `scale` do Deployment, e o ReplicaSet faz o resto.

Dois atrasos se somam antes de uma reação: até 15 s do metrics-server e até 15 s do laço do HPA, mais o tempo de o pod novo ficar pronto. Por isso o HPA **não reage em segundos**, e por isso a escala precisa de folga.

Sem o metrics-server instalado, `kubectl top` e o HPA de CPU falham com `no metrics returned from resource metrics API`. Para métricas de aplicação (requisições por segundo, tamanho de fila), é preciso um adaptador (Prometheus Adapter) ou o KEDA.

### A fórmula

```text
desiredReplicas = ceil( currentReplicas × currentMetricValue / desiredMetricValue )
```

Com 3 réplicas a 90% de CPU e alvo de 70%: `ceil(3 × 90 / 70) = ceil(3,86) = 4`. Com 5 réplicas a 20% e alvo de 50%: `ceil(5 × 20 / 50) = ceil(2) = 2`. O `ceil` sempre arredonda **para cima**, então o HPA prefere ficar com um pod a mais.

Antes de aplicar, ele compara a razão `currentMetricValue / desiredMetricValue` com 1,0: se a diferença é de **até 0,1** (10%), nada muda (`--horizontal-pod-autoscaler-tolerance`, padrão `0.1`). É a tolerância que evita mexer nas réplicas por ruído: 4 réplicas a 54% com alvo de 50% (razão 1,08) ficam como estão; a 56% (razão 1,12), o resultado é `ceil(4 × 1,12) = 5`. O resultado é então limitado por `minReplicas` e `maxReplicas`.

A métrica de CPU do tipo `Utilization` é **relativa ao request**: `utilização = consumo / request`, calculada por pod e **somada entre os containers** do pod (um sidecar sem request quebra o cálculo; o tipo `ContainerResource` mira um container só). Um pod com `requests.cpu: 200m` que consome 403m está a **201%**. Sem `requests.cpu`, o HPA não tem denominador e registra `missing request for cpu`.

Os pods que **não têm métrica** ou ainda **não estão prontos** entram na conta de forma conservadora: na **subida**, são tratados como se consumissem 0% do alvo (para não superdimensionar com dados incompletos); na **descida**, como se consumissem 100% (para não reduzir por falta de dados). Isso faz a subida acontecer em **degraus**, enquanto os pods novos ainda estão iniciando.

### O que o laboratório mostrou

No k3s do laboratório (1.34.1, com o metrics-server embutido), um Deployment `php-apache` (a imagem do passo a passo da documentação, que consome CPU a cada requisição) com `requests.cpu: 200m` e `limits.cpu: 500m` recebeu um HPA:

```yaml
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: php-apache
spec:
  scaleTargetRef: {apiVersion: apps/v1, kind: Deployment, name: php-apache}
  minReplicas: 1
  maxReplicas: 6
  metrics:
    - type: Resource
      resource:
        name: cpu
        target: {type: Utilization, averageUtilization: 50}
```

Três pods de carga fizeram requisições em laço. A sequência do `kubectl get hpa` foi esta:

| Observação | TARGETS | Réplicas |
|---|---|---|
| logo depois de criar o HPA | `cpu: <unknown>/50%` | 1 |
| um pod no limite de CPU (500m) | `cpu: 201%/50%` | 1 |
| primeira reação | `cpu: 250%/50%` | 4 |
| pods novos começando | `cpu: 143%/50%` | 5 |
| teto atingido | `cpu: 118%/50%` | 6 |
| carga continua | `cpu: 105%` a `117%` | 6 |

E o `kubectl describe hpa` registrou os eventos, na ordem:

```text
Warning  FailedGetResourceMetric  failed to get cpu utilization: unable to get metrics for resource cpu: no metrics returned from resource metrics API
Warning  FailedComputeMetricsReplicas  invalid metrics (1 invalid out of 1) ...
Normal   SuccessfulRescale        New size: 4; reason: cpu resource utilization (percentage of request) above target
Normal   SuccessfulRescale        New size: 5; reason: cpu resource utilization (percentage of request) above target
Normal   SuccessfulRescale        New size: 6; reason: cpu resource utilization (percentage of request) above target
```

Observe quatro coisas. O `<unknown>` do começo é o metrics-server ainda sem dados, e some sozinho em cerca de um minuto (se não sumir, a causa é request ausente, ou metrics-server fora do ar). A subida de 1 para 6 levou três rodadas, e não uma, por causa dos pods novos sem métrica. O HPA **bateu no `maxReplicas`**, com a utilização em 105%-117% para um alvo de 50%: o serviço estava saturado, e a condição `ScalingLimited: TooManyReplicas` é o alerta que você deve monitorar. E, quando a carga parou, a utilização caiu a 0% em cerca de 80 segundos, mas as réplicas só desceram depois de aproximadamente **cinco minutos**: é a janela de estabilização da aula 31.

### A fórmula, em Java

O programa abaixo repete a conta em um laço, com uma demanda total de CPU que se divide entre as réplicas, como em um serviço real:

```java
import java.util.Locale;

public class HpaSimulacao {
    static final double TOLERANCIA = 0.1;

    /** desiredReplicas = ceil(currentReplicas * currentMetric / desiredMetric), com tolerância de 10%. */
    static int desejadas(int atuais, double metricaAtual, double alvo) {
        double razao = metricaAtual / alvo;
        if (Math.abs(1.0 - razao) <= TOLERANCIA) return atuais;
        return (int) Math.ceil(atuais * razao);
    }

    public static void main(String[] args) {
        // A demanda total (em milicores) é dividida entre as réplicas. Cada pod pede 200m e tem limit de 500m.
        double requestM = 200, limitM = 500, alvoPct = 50;
        double[] demanda = {500, 500, 500, 500, 800, 800, 800, 300, 300};
        int min = 1, max = 10, replicas = 1;
        System.out.println("rodada  demanda  réplicas  uso/pod  utilização  pedidas");
        for (int rodada = 0; rodada < demanda.length; rodada++) {
            double usoPorPod = Math.min(demanda[rodada] / replicas, limitM);
            double utilizacao = usoPorPod / requestM * 100;
            int pedidas = desejadas(replicas, utilizacao, alvoPct);
            System.out.printf(Locale.US, "%6d  %6.0fm  %8d  %6.0fm  %9.0f%%  %7d%n", rodada, demanda[rodada], replicas, usoPorPod, utilizacao, pedidas);
            replicas = Math.max(min, Math.min(max, pedidas));
        }
        System.out.println("4 réplicas a 54% (alvo 50%): " + desejadas(4, 54, 50) + "  (dentro da tolerância)");
        System.out.println("4 réplicas a 56% (alvo 50%): " + desejadas(4, 56, 50) + "  (fora: ceil(4 x 1,12) = 5)");
    }
}
```

A saída mostra a convergência: com 500m de demanda, 1 réplica a 250% pede 5; com 5 réplicas, cada uma consome 100m (50%), e o HPA **para**. Quando a demanda sobe para 800m, as 5 réplicas passam a 80% e o pedido é `ceil(5 × 80/50) = 8`; com 8 réplicas a utilização volta a 50%. Quando a demanda cai para 300m, a utilização vai a 19% e o pedido é 3. Um detalhe: a conta usa `double`, como o código real, e uma diferença **exatamente** na borda dos 10% pode cair para qualquer lado por causa do ponto flutuante; o exercício do módulo, `k8s-algoritmo-do-hpa`, usa inteiros para tornar a borda exata, e acrescenta o limite de réplicas e a janela de estabilização.

## Na prática

Declare **requests honestos** em todos os containers do pod, inclusive sidecars: eles são o denominador do HPA e também o que o scheduler reserva (aula 15). Um request alto demais faz a utilização parecer baixa, e o HPA nunca escala; um request baixo demais a faz parecer alta, e o HPA escala sem necessidade. Escolha um alvo de utilização com folga (50% a 70%): ele precisa absorver o tempo que um pod novo leva para ficar pronto, que em Java inclui o aquecimento da JVM. Combine com a startup probe e a readiness da aula 16, para que o pod novo só receba tráfego quando estiver de fato pronto.

Há uma armadilha clássica de GitOps: se o manifesto do Deployment tem `replicas: 3` e o HPA o muda para 8, o próximo `kubectl apply` **devolve** o Deployment a 3. Deixe o campo `replicas` de fora do manifesto, ou use a ferramenta de sincronização configurada para ignorá-lo, quando existir um HPA.

A CPU é a métrica certa quando a carga é de computação. Para serviços limitados por E/S, memória ou fila, a CPU engana: uma API que espera o banco usa pouca CPU mesmo saturada. Aí a métrica é a **taxa de requisições por pod**, a **latência** ou o **tamanho da fila** (Kafka, SQS), por um adaptador ou pelo KEDA. A **memória** raramente é uma boa métrica para a JVM: o heap cresce até o limite configurado e não volta, então a utilização nunca cai e a escala não desfaz.

Por fim, observe o HPA. `kubectl describe hpa` mostra as condições (`AbleToScale`, `ScalingActive`, `ScalingLimited`) e os eventos; alerte sobre `ScalingLimited` com `TooManyReplicas` (o teto foi atingido) e sobre métricas inválidas.

## Armadilhas comuns

- **HPA sem requests.** O alvo `Utilization` exige `requests.cpu`; sem ele, aparece `missing request for cpu` e `<unknown>`.
- **Sidecar sem request.** A utilização é calculada sobre a **soma** dos containers: um sidecar sem request invalida a métrica do pod.
- **Alvo de 90%.** Não sobra folga para o tempo de inicialização; o serviço satura antes de os pods novos ficarem prontos.
- **Esperar reação em segundos.** O metrics-server (15 s), o laço do HPA (15 s) e a inicialização do pod somam atrasos; planeje capacidade mínima (`minReplicas`) para o pico previsível.
- **`replicas` fixo no manifesto com HPA.** O `apply` seguinte desfaz a escala.
- **`maxReplicas` baixo.** O HPA bate no teto e o serviço satura; alerte sobre `TooManyReplicas`.
- **HPA de memória para JVM.** O heap não devolve memória de forma suave; a escala oscila ou nunca desfaz.
- **Confundir CPU com carga.** Para serviços de E/S, a CPU não representa a saturação; use uma métrica da aplicação.
- **Metrics-server ausente ou com TLS quebrado.** `kubectl top` falha, e o HPA fica em `<unknown>`.

## Checklist de domínio

- [ ] Você aplica a fórmula `ceil(atuais × atual / alvo)` e a tolerância de 10%
- [ ] Você explica por que a utilização é relativa aos requests e o que acontece sem eles
- [ ] Você descreve a cadeia kubelet, metrics-server (~15 s), HPA (15 s) e o subrecurso scale
- [ ] Você explica o tratamento conservador de pods sem métrica ou ainda não prontos
- [ ] Você diagnostica `<unknown>`, `ScalingLimited` e `missing request`
- [ ] Você escolhe a métrica certa para um serviço limitado por CPU, por E/S ou por fila

## Para ir além

- [Kubernetes: Horizontal Pod Autoscaling](https://kubernetes.io/docs/concepts/workloads/autoscaling/horizontal-pod-autoscale/)
- [Kubernetes: passo a passo do HPA](https://kubernetes.io/docs/tasks/run-application/horizontal-pod-autoscale-walkthrough/)
- [Kubernetes: metrics-server](https://github.com/kubernetes-sigs/metrics-server)
- [KEDA: autoscaling por eventos](https://keda.sh/docs/latest/concepts/)
