> **Em uma frase:** a **janela de estabilização** (300 s na descida e 0 s na subida, por padrão) faz o HPA só reduzir até a **maior** recomendação recente e evita o *flapping*; o `behavior` ainda limita o ritmo com policies; e o HPA muda só o número de **pods**: faltando espaço, quem cria **nodes** é o Cluster Autoscaler (ou o Karpenter), e quem ajusta o tamanho dos **requests** é o VPA.

## O problema

O tráfego de uma API oscila: um pico de dois minutos, um vale de trinta segundos, outro pico. Sem nenhuma proteção, o HPA acompanha cada leitura: sobe para 6 réplicas, desce para 2, sobe de novo, com pods sendo criados e apagados em ciclo. Cada subida paga o início do pod e, em Java, o aquecimento da JVM; cada descida joga fora uma capacidade que seria preciso no minuto seguinte. É o **flapping**.

Mesmo com o HPA bem ajustado, há dois problemas que ele **não** resolve. O primeiro: o HPA decide que a `api` precisa de 11 réplicas, mas os nodes só têm espaço para 8, e três pods ficam `Pending`. O segundo: os `requests` do Deployment estão errados (pedem 200m e a aplicação usa 350m), e a utilização, base de toda a conta do HPA (aula 30), sai distorcida. Esta aula trata do primeiro problema com a janela e as policies, e dos outros dois com o Cluster Autoscaler e o VPA.

## Como funciona

### A janela de estabilização

A cada rodada (15 s), o HPA calcula uma **recomendação** (o `ceil` da aula 30) e a guarda com o instante. Para decidir o que aplicar, ele compara a recomendação atual com o histórico:

- Na **subida**, a janela padrão é **0 s**: só conta a recomendação atual, então reagir ao pico é imediato.
- Na **descida**, a janela padrão é **300 s**: o HPA só reduz até o **maior** valor recomendado nos últimos 300 s.

A regra, em palavras: o piso da descida é o máximo das recomendações cujo instante é **posterior** a `agora − janela`. Um pico recente continua "valendo" durante cinco minutos, mesmo que a métrica já tenha voltado a zero. O algoritmo é uma janela deslizante com máximo, o mesmo problema da lista do módulo (`Longest Continuous Subarray With Absolute Diff Less Than or Equal to Limit`).

O programa abaixo simula uma demanda que alterna a cada 30 s entre um pico (600% de um pod) e um vale (200%), e compara a janela de 0 s com a de 300 s:

```java
import java.util.ArrayDeque;
import java.util.Deque;

public class JanelaDeEstabilizacao {
    record Recomendacao(long instanteS, int replicas) {}

    /** Guarda as recomendações dos últimos janelaS segundos; a maior delas é o piso da descida. */
    static class Janela {
        private final long janelaS;
        private final Deque<Recomendacao> fila = new ArrayDeque<>();

        Janela(long janelaS) {
            this.janelaS = janelaS;
        }

        int piso(long agoraS, int recomendada) {
            fila.addLast(new Recomendacao(agoraS, recomendada));
            while (fila.peekFirst().instanteS() <= agoraS - janelaS && fila.peekFirst().instanteS() != agoraS) fila.removeFirst();
            return fila.stream().mapToInt(Recomendacao::replicas).max().getAsInt();
        }
    }

    static int pedidas(int atuais, int valor, int alvo) {
        return Math.abs(valor - alvo) * 10 <= alvo ? atuais : (atuais * valor + alvo - 1) / alvo;
    }

    public static void main(String[] args) {
        // demanda total, em % de um pod: alterna a cada 30 s entre pico (600) e vale (200), e depois fica no vale
        int[] demanda = {600, 200, 600, 200, 600, 200, 600, 200, 200, 200, 200, 200, 200, 200, 200, 200, 200, 200, 200, 200, 200};
        for (long janela : new long[] {0, 300}) {
            Janela j = new Janela(janela);
            int replicas = 4;
            int mudancas = 0;
            StringBuilder sb = new StringBuilder();
            for (int i = 0; i < demanda.length; i++) {
                int utilizacao = (int) Math.round((double) demanda[i] / replicas); // % de CPU por pod
                int rec = pedidas(replicas, utilizacao, 100);
                int piso = j.piso(i * 30L, rec);
                int novo = replicas;
                if (novo < rec) novo = rec;     // subir é imediato
                if (novo > piso) novo = piso;   // descer só até o maior valor da janela
                if (novo != replicas) mudancas++;
                replicas = novo;
                sb.append(replicas).append(' ');
            }
            System.out.printf("janela %3ds: %s(%d mudanças)%n", janela, sb, mudancas);
        }
    }
}
```

A saída:

```text
janela   0s: 6 2 6 2 6 2 6 2 2 2 2 2 2 2 2 2 2 2 2 2 2 (8 mudanças)
janela 300s: 6 6 6 6 6 6 6 6 6 6 6 6 6 6 6 6 2 2 2 2 2 (2 mudanças)
```

Sem janela, as réplicas oscilam entre 6 e 2 oito vezes. Com 300 s, sobem uma vez, ficam em 6 enquanto o último pico estiver na janela (até t = 480 s, mais de 300 s depois do pico das 180 s) e descem uma vez. O `Janela` do exemplo é a versão simples (varre a janela inteira); o exercício `k8s-algoritmo-do-hpa` pede a mesma lógica com o relógio injetado e os limites de `min` e `max`.

### O que o laboratório mediu

No k3s do laboratório, o HPA padrão (janela de descida de 300 s) com 6 réplicas a mais de 100% de utilização teve a carga removida. A utilização foi a **0% em cerca de 80 s**, mas as réplicas só caíram **aos ~370 s**, quando a última recomendação alta saiu da janela; em seguida, dois eventos com 15 s de diferença:

```text
Normal  SuccessfulRescale  New size: 2; reason: All metrics below target
Normal  SuccessfulRescale  New size: 1; reason: All metrics below target
```

O custo foi cinco minutos de capacidade ociosa (seis pods quando um bastava), e o benefício, não perder as réplicas para um pico que voltasse nesse intervalo. A janela pode ser mudada por HPA com `behavior.scaleDown.stabilizationWindowSeconds`.

### `behavior`: janela, policies e selectPolicy

O campo `behavior` do HPA v2 configura a **subida** e a **descida** separadamente, cada uma com a janela e uma lista de **policies**: um limite de mudança por período, em `Pods` ou em `Percent`. Quando há mais de uma, o `selectPolicy` escolhe: `Max` (padrão, a que permite mais mudança), `Min` ou `Disabled` (desliga aquela direção).

```yaml
spec:
  behavior:
    scaleUp:
      stabilizationWindowSeconds: 0
      policies:
        - {type: Percent, value: 100, periodSeconds: 15}
    scaleDown:
      stabilizationWindowSeconds: 60
      policies:
        - {type: Pods, value: 1, periodSeconds: 30}
```

Os padrões, que valem quando o `behavior` é omitido: na subida, janela 0 e duas policies (**+100%** ou **+4 pods** por 15 s, com `Max`); na descida, janela 300 e uma policy de **−100%** por 15 s. O `kubectl describe hpa` imprime o que vale:

```text
Behavior:
  Scale Up:
    Stabilization Window: 0 seconds
    Select Policy: Max
    Policies:
      - Type: Percent  Value: 100  Period: 15 seconds
  Scale Down:
    Stabilization Window: 60 seconds
    Select Policy: Max
    Policies:
      - Type: Pods  Value: 1  Period: 30 seconds
```

No laboratório, com essa configuração, a subida de 1 a 6 réplicas foi `1 → 2 → 4 → 6` (dobrando a cada rodada, pela policy `Percent 100`), contra `1 → 4 → 5 → 6` do padrão (que permite +4 pods). A descida, depois da janela de 60 s, saiu de 6 réplicas **um pod por vez**: `6 → 5 → 4 → 3 → 2 → 1`, com intervalo de cerca de 20 a 30 s entre uma redução e a seguinte. É o que você quer para um serviço com cache frio: a descida **gradual**, em vez de um salto.

### O HPA não cria nodes: Cluster Autoscaler e Karpenter

Se o HPA pede mais pods do que os nodes comportam, os que não cabem ficam `Pending`, com o evento do scheduler:

```text
0/2 nodes are available: 2 Insufficient cpu.
```

O **Cluster Autoscaler** observa exatamente isso: pods `Pending` **por falta de recursos** que um novo node resolveria. Quando os encontra, aumenta o tamanho do grupo de nodes pela API da nuvem (Auto Scaling Group, managed instance group); o node entra, o scheduler agenda os pods nele. Ele também **remove** nodes: se um node fica abaixo de um limite de utilização dos **requests** (50% por padrão) por cerca de 10 minutos e os pods dele podem ser reagendados, o Cluster Autoscaler o esvazia (`drain`, aula 18) e o apaga. O `PodDisruptionBudget` e a anotação `cluster-autoscaler.kubernetes.io/safe-to-evict: "false"` impedem essa remoção, e pods com armazenamento local também podem impedir. A decisão é por **requests e pods Pending**, e não por CPU real do node.

O **Karpenter** é a alternativa que parte da mesma observação (pods `Pending`), mas, em vez de aumentar um grupo de nodes com um tipo fixo de instância, **escolhe e cria** a instância que melhor serve aos pods pendentes (tamanho, família, *spot*) e **consolida** nodes subutilizados. Ambos dependem de integração com o provedor; o k3s do laboratório não instala nenhum dos dois, e o conteúdo desta parte vem da documentação.

### VPA: o tamanho do request

O **Vertical Pod Autoscaler** é um add-on com CRD, instalado à parte. Seus três componentes: o *recommender*, que acompanha o uso real e calcula os `requests` ideais; o *updater*, que aplica as recomendações a pods em execução; e o *admission controller*, que injeta os valores recomendados em pods novos. O campo `updatePolicy.updateMode` decide o que acontece:

| Modo | Efeito |
|---|---|
| `Off` | só recomenda: você lê o resultado em `kubectl describe vpa` |
| `Initial` | aplica a recomendação só quando o pod é criado |
| `Recreate` / `Auto` | evicta os pods para recriá-los com os valores novos |
| `InPlaceOrRecreate` | tenta redimensionar o pod em execução e, se não der, recria |

O redimensionamento em loco depende do recurso do Kubernetes de **in-place pod resize**, que passou a **estável na versão 1.35**; no VPA, o modo `InPlaceOrRecreate` entrou em beta na versão 1.5 do add-on (confira a versão que você usa, porque o estado muda de uma versão para outra). Mesmo assim, o resize **não é garantido** (depende da capacidade do node) e o modo `Recreate` implica reinício, o que para uma JVM significa novo aquecimento.

A regra de ouro: **não use VPA e HPA na mesma métrica de CPU ou memória**. O HPA mede a utilização relativa ao request; se o VPA muda o request, o denominador se move, e os dois brigam. O uso mais comum e seguro é o VPA em modo `Off`, só para descobrir os requests certos (e ajustá-los no manifesto), e o HPA cuidando das réplicas. O VPA também aparece sozinho em serviços que não escalam horizontalmente, como um banco de dados.

## Na prática

Monte o autoscaling em camadas, na ordem do fluxo: **requests honestos** (com o VPA em `Off` ou medição), o **HPA** com alvo de 50% a 70% e `maxReplicas` generoso, **PodDisruptionBudgets** e a **janela** adequada ao seu tráfego (deixe 300 s na descida a menos que o custo da capacidade ociosa seja relevante), e, na infraestrutura, o **Cluster Autoscaler** ou o Karpenter com limites de custo (`maxNodes`, quotas de CPU na conta da nuvem). Teste o caminho completo com uma carga: o HPA sobe, os pods ficam `Pending`, o node chega, os pods rodam. Esse tempo total (da métrica ao pod pronto em um node novo) costuma levar de 2 a 5 minutos, e é por isso que `minReplicas` e um pouco de capacidade reserva importam para picos previsíveis.

O comportamento da JVM completa o quadro: o aquecimento (JIT) significa que um pod novo rende menos nos primeiros minutos; combine a startup probe e a readiness (aula 16), e mantenha o alvo do HPA com folga. Para cargas por eventos (consumidores de fila, jobs), considere o **KEDA**, que escala pela fila e permite chegar a zero réplicas, algo que o HPA padrão não faz.

## Armadilhas comuns

- **Janela de descida em 0 s sem política de ritmo.** O flapping volta. Mantenha a janela ou limite a descida com uma policy.
- **Esperar capacidade do HPA sem Cluster Autoscaler.** Os pods ficam `Pending`: o HPA só muda o número de pods, e não o de nodes.
- **Confundir a janela com atraso da subida.** A subida é imediata; só a descida espera.
- **VPA e HPA em CPU ou memória ao mesmo tempo.** O denominador do HPA muda sob os seus pés; use o VPA em `Off` ou o HPA em outra métrica.
- **VPA em `Recreate` em serviço crítico.** Cada recomendação nova pode reiniciar pods; respeite PDBs e janelas.
- **Pods que impedem a remoção de nodes.** `safe-to-evict: "false"`, armazenamento local ou PDB restritivo deixam nodes ociosos para sempre.
- **Requests desproporcionais.** O Cluster Autoscaler e o scheduler decidem por requests: um request exagerado cria nodes que não são necessários.
- **Sem limite de custo.** Um bug de carga com `maxReplicas` alto e sem teto de nodes vira uma conta alta; defina `maxNodes` e orçamentos.

## Checklist de domínio

- [ ] Você explica a janela de estabilização (300 s na descida, 0 s na subida) como o maior valor recomendado na janela
- [ ] Você escreve um `behavior` com janela, policies de `Pods` e `Percent` e `selectPolicy`
- [ ] Você diagnostica pods `Pending` depois de uma subida do HPA e diz qual peça resolve
- [ ] Você diferencia Cluster Autoscaler e Karpenter e descreve a remoção de nodes e o que a bloqueia
- [ ] Você usa o VPA em `Off` para ajustar requests e explica por que não o combina com o HPA na mesma métrica
- [ ] Você relaciona a janela deslizante do HPA com o exercício do módulo

## Para ir além

- [Kubernetes: comportamento de escala do HPA (behavior)](https://kubernetes.io/docs/concepts/workloads/autoscaling/horizontal-pod-autoscale/#configurable-scaling-behavior)
- [Kubernetes: redimensionamento de pods em loco](https://kubernetes.io/docs/tasks/configure-pod-container/resize-container-resources/)
- [Vertical Pod Autoscaler (kubernetes/autoscaler)](https://github.com/kubernetes/autoscaler/tree/master/vertical-pod-autoscaler)
- [Kubernetes: autoscaling de nodes](https://kubernetes.io/docs/concepts/cluster-administration/node-autoscaling/)
- [Karpenter: conceitos](https://karpenter.sh/docs/concepts/)
