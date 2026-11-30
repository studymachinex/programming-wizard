> **Em uma frase:** no `RollingUpdate`, o Deployment troca os pods em **ondas** limitadas por dois números, `maxSurge` (quantos pods **a mais** do que `replicas` podem existir) e `maxUnavailable` (quantos podem ficar **indisponíveis**); o padrão é 25% e 25%, com surge arredondado para cima e unavailable para baixo, e é a **readiness** dos pods novos que libera cada onda.

## O problema

A API tem 10 réplicas e uma versão nova a publicar. Trocar os 10 pods de uma vez (a estratégia `Recreate`) causa uma janela sem nenhuma réplica: do SIGTERM nos antigos até a readiness dos novos, o serviço está fora. Trocar um de cada vez, esperando cada um ficar pronto, é seguro, mas lento: com 50 réplicas e 60 s de aquecimento da JVM, o rollout leva 50 minutos.

O `RollingUpdate` é o meio-termo ajustável. Dois parâmetros dizem **quanta folga** o rollout tem: quanto pode **sobrar** de pods (capacidade extra, custo) e quanto pode **faltar** (menos capacidade durante a troca). Entender como esses números viram ondas, e o que cada um custa, é o que separa um deploy que passa despercebido de um que derruba o serviço ou que fica horas em andamento.

## Como funciona

### Os dois números

```yaml
spec:
  replicas: 10
  strategy:
    type: RollingUpdate
    rollingUpdate:
      maxSurge: 25%
      maxUnavailable: 25%
```

| Campo | Significa | Efeito |
|---|---|---|
| `maxSurge` | máximo de pods **acima** de `replicas` durante a troca | mais surge: rollout mais rápido, mais capacidade temporária (CPU, memória, IPs) |
| `maxUnavailable` | máximo de pods **abaixo** de `replicas` disponíveis durante a troca | mais unavailable: rollout mais rápido, menos capacidade enquanto troca |

Cada um aceita um **número absoluto** (`2`) ou um **percentual** (`25%`) de `replicas`. O padrão é **25% e 25%**. Os percentuais são arredondados em direções diferentes: o `maxSurge` **para cima** e o `maxUnavailable` **para baixo**, o que favorece segurança (mais capacidade, menos indisponibilidade). Os dois **não podem ser 0 ao mesmo tempo**: se `maxSurge` é 0, o Deployment não pode criar um pod novo antes de apagar um antigo, e se `maxUnavailable` também é 0, ele não pode apagar nenhum: o rollout nunca andaria. A API recusa os dois em 0 (por exemplo `0` e `0%`), e, se os dois **resolverem** para 0 depois do arredondamento, o controller dá a si mesmo 1 indisponível.

O programa Java abaixo resolve esses números como o controller faz:

```java
public class Fenceposts {

    record Limites(int surge, int indisponivel) {}

    /** Aceita "2" ou "25%". Percentual: surge arredonda para cima, unavailable para baixo. */
    static int resolver(String valor, int replicas, boolean paraCima) {
        if (valor.endsWith("%")) {
            int pct = Integer.parseInt(valor.substring(0, valor.length() - 1));
            double bruto = replicas * pct / 100.0;
            return (int) (paraCima ? Math.ceil(bruto) : Math.floor(bruto));
        }
        return Integer.parseInt(valor);
    }

    static Limites resolver(int replicas, String maxSurge, String maxUnavailable) {
        // a API recusa os dois em zero (literal), como em maxSurge: 0 e maxUnavailable: 0%
        if (numero(maxSurge) == 0 && numero(maxUnavailable) == 0)
            throw new IllegalArgumentException("maxSurge e maxUnavailable não podem ser ambos 0");
        int surge = resolver(maxSurge, replicas, true);
        int indisp = resolver(maxUnavailable, replicas, false);
        // o controller impede o impasse: se os dois resolvem para 0, permite 1 indisponível
        if (surge == 0 && indisp == 0) indisp = 1;
        return new Limites(surge, indisp);
    }

    private static int numero(String valor) {
        return Integer.parseInt(valor.endsWith("%") ? valor.substring(0, valor.length() - 1) : valor);
    }
}
```

Com 10 réplicas e 25%/25%, o `maxSurge` é `ceil(2,5) = 3` e o `maxUnavailable` é `floor(2,5) = 2`; com **3** réplicas, o surge é `ceil(0,75) = 1` e o unavailable é `floor(0,75) = 0`, ou seja, o rollout **nunca reduz a capacidade**: sobe um pod novo, espera ficar pronto e só então apaga um antigo. Com 1 réplica, o padrão dá surge 1 e unavailable 0: o pod novo sobe ao lado do antigo.

### As ondas

O Deployment trabalha em ciclos. A cada ciclo, primeiro **escala o ReplicaSet novo** para cima, até o limite `replicas + maxSurge` de pods no total; depois **escala o antigo** para baixo, até o piso de `replicas - maxUnavailable` pods **disponíveis** (prontos). Os pods novos só contam como disponíveis quando a **readiness** passa, então cada onda espera a anterior ficar pronta.

Em um cluster de teste, um rollout de 10 réplicas (nginx 1.27 para 1.28) com os valores padrão registrou, amostrando os dois ReplicaSets, `(novo, antigo)` = `(3, 8)`, depois `(5, 5)`, `(8, 3)` e `(10, 0)`: as ondas seguem a conta (teto de 13 pods no total, piso de 8 prontos), e a troca dos 10 pods levou 4 ondas, em vez de 10 trocas individuais.

Com **3** réplicas (surge 1, unavailable 0), os eventos do Deployment foram, em ordem:

```text
Scaled up replica set web-755db55b9 from 0 to 1
Scaled down replica set web-79ffc79c64 from 3 to 2
Scaled up replica set web-755db55b9 from 1 to 2
Scaled down replica set web-79ffc79c64 from 2 to 1
Scaled up replica set web-755db55b9 from 2 to 3
Scaled down replica set web-79ffc79c64 from 1 to 0
```

Um pod novo, um antigo a menos, e assim por diante: nunca menos de 3 pods prontos. Isso é o que o exercício desta aula simula, a partir dos três números.

### A readiness segura o rollout

O que impede o desastre é que o Deployment só **avança** quando os pods novos ficam **prontos**. Em um teste, o Deployment de 3 réplicas foi atualizado para uma imagem inexistente (`nginx:9.99-nao-existe`): o ReplicaSet novo criou **1** pod, que ficou em `ErrImagePull`, e o antigo permaneceu com os 3 pods disponíveis. O serviço continuou 100% no ar, o `kubectl rollout status` ficou esperando e, passado o prazo, terminou com erro:

```text
Waiting for deployment "web" rollout to finish: 1 out of 3 new replicas have been updated...
error: deployment "web" exceeded its progress deadline

Available=True   MinimumReplicasAvailable
Progressing=False ProgressDeadlineExceeded
```

O prazo é `progressDeadlineSeconds`, padrão **600 s** (10 minutos): se o rollout não progride nesse tempo, a condição `Progressing` vira `False` com a razão `ProgressDeadlineExceeded`. **O Kubernetes não desfaz sozinho**: ele só marca. Quem reverte é você (`kubectl rollout undo deploy/web`) ou a automação que lê o status. O `rollout undo` do teste devolveu o Deployment ao estado bom em segundos, porque o ReplicaSet antigo ainda estava lá (aula 13).

Isso também explica por que **sem uma readiness probe** (aula 16) o rollout perde a proteção: o pod vira "pronto" assim que o container inicia, o Deployment avança, e uma versão que não chega a atender requisições vai substituindo as boas.

### minReadySeconds

O `minReadySeconds` (padrão 0) é quanto tempo um pod precisa ficar **pronto sem cair** para ser contado como **disponível**. Ele impede que um pod que fica pronto e cai 2 segundos depois libere a próxima onda. Para uma aplicação que só falha depois de algum tempo (um vazamento, uma conexão de banco que expira), um `minReadySeconds` de 10 a 30 s dá uma segunda chance de pegar o problema antes de a versão nova tomar todas as réplicas.

## Na prática

Combinações comuns para 10 réplicas:

| Perfil | `maxSurge` | `maxUnavailable` | Efeito |
|---|---|---|---|
| Padrão | 25% (3) | 25% (2) | 4 ondas; capacidade cai a 80% |
| Sem perda de capacidade | 25% ou 1 | 0 | sobe antes de descer; precisa de folga no cluster |
| Rápido e barato (sem folga de nós) | 0 | 2 ou 25% | apaga antes de criar; capacidade cai |
| Um por vez | 1 | 0 | mais lento, mais seguro |

A combinação `maxUnavailable: 0` é a preferida para serviços com tráfego constante, com uma condição: o **cluster precisa ter espaço** para os pods extras. Sem CPU e memória livres para o surge, os pods novos ficam `Pending`, e o rollout para sem que nada esteja errado com a versão (aula 38). Quotas de namespace (aula 8) contam o surge também: um namespace com `count/pods: 10` não consegue criar o 11º pod do surge.

Outra ligação importante é com a **terminação** (aula 12): cada onda apaga pods antigos, e cada um deles passa pela sequência de SIGTERM e `preStop`. Um rollout de 50 réplicas com 25% de unavailable apaga até 12 pods por vez: se o encerramento tem corrida de endpoint, o erro se multiplica por cada onda. E, para quem usa um `PodDisruptionBudget` (aula 18), lembre que ele **não** limita o rolling update (que é uma troca controlada pelo Deployment), só as remoções voluntárias, como o `drain`.

Para acompanhar e investigar:

```bash
kubectl rollout status deploy/api --timeout=300s
kubectl get rs -l app=api -w
kubectl describe deploy api            # eventos de ScalingReplicaSet e as condições
kubectl rollout undo deploy/api
```

## Armadilhas comuns

- **`maxUnavailable: 0` em um cluster sem folga.** Os pods do surge ficam `Pending` e o rollout trava. Reserve capacidade ou aceite 1 indisponível.
- **Sem readiness probe.** O Deployment avança assim que o container inicia, e uma versão quebrada substitui todas as boas. A readiness é o que torna o rollout seguro.
- **Achar que o Kubernetes faz rollback sozinho.** Ele só marca `ProgressDeadlineExceeded`. A reversão é uma ação sua ou da sua pipeline.
- **Esquecer o arredondamento.** Com 3 réplicas, 25% de unavailable é 0 (para baixo) e o surge é 1 (para cima). Não conte com 25% de queda.
- **Esperar `Recreate` sem downtime.** `Recreate` apaga todos os pods antes de criar os novos: tem indisponibilidade por definição. Serve a aplicações que não podem ter duas versões ao mesmo tempo.
- **Misturar duas versões incompatíveis.** Durante o rollout, as duas versões atendem ao mesmo tempo: mudanças de schema, de contrato de API ou de formato de mensagem precisam ser compatíveis nas duas direções.
- **`progressDeadlineSeconds` menor que o tempo de aquecimento.** O rollout é marcado como falho antes de a aplicação ficar pronta. Ajuste o prazo, junto com a `startupProbe` (aula 16).

## Checklist de domínio

- [ ] Você explica `maxSurge` e `maxUnavailable` e o padrão de 25% e 25%
- [ ] Você calcula o arredondamento (surge para cima, unavailable para baixo) e sabe por que os dois não podem ser 0
- [ ] Você descreve as ondas de um rollout (teto de `replicas + maxSurge`, piso de `replicas - maxUnavailable`)
- [ ] Você explica o papel da readiness, do `minReadySeconds` e do `progressDeadlineSeconds` (600 s)
- [ ] Você escolhe `maxSurge` e `maxUnavailable` para um serviço que não pode perder capacidade
- [ ] Você sabe que o rollback não é automático e usa `rollout undo`

## Para ir além

- [Kubernetes: Deployments, estratégia de rolling update](https://kubernetes.io/docs/concepts/workloads/controllers/deployment/#rolling-update-deployment)
- [Kubernetes: falha de um Deployment e progressDeadlineSeconds](https://kubernetes.io/docs/concepts/workloads/controllers/deployment/#failed-deployment)
- [Kubernetes: atualizar uma aplicação com rolling update](https://kubernetes.io/docs/tutorials/kubernetes-basics/update/update-intro/)
- [Kubernetes: PodDisruptionBudget](https://kubernetes.io/docs/concepts/workloads/pods/disruptions/)
