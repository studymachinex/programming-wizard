> **Em uma frase:** só com Services dá para fazer **canário** (nove pods `v1` e um `v2` sob o mesmo selector recebem cerca de 10% das **conexões novas**, não das requisições) e **blue-green** (trocar o `selector` do Service de `versao: v1` para `versao: v2`, de uma vez); as duas técnicas funcionam, mas têm limites claros (sem peso fino, sem roteamento por cabeçalho, sem análise automática) que levam ao Ingress, ao Gateway API, a um service mesh e ao Argo Rollouts.

## O problema

O rolling update (aula 14) troca a versão aos poucos, mas ele não responde à pergunta que importa: **a versão nova está boa?** Quando ela quebra só para 3% dos usuários, o rollout já terminou, e o problema está em todo mundo. Duas técnicas de entrega reduzem o risco: o **canário** expõe a versão nova a uma fatia pequena do tráfego e observa; o **blue-green** sobe a versão nova inteira ao lado da antiga, testa, e **troca** o tráfego de uma vez, com volta imediata.

Dá para fazer as duas **sem instalar nada além do que o Kubernetes já traz**, usando a mecânica de selector do Service (aulas 20 e 21). Isso ensina o que as ferramentas mais sofisticadas fazem por baixo e onde elas passam a ser necessárias.

## Como funciona

### Canário por número de réplicas

O Service escolhe pods por **labels**. Se dois Deployments diferentes criam pods com a mesma label que o Service seleciona, **todos** entram nos endpoints:

```yaml
apiVersion: apps/v1
kind: Deployment
metadata: {name: web-v1}
spec:
  replicas: 9
  selector: {matchLabels: {app: web, versao: v1}}
  template:
    metadata:
      labels: {app: web, versao: v1}
    spec:
      containers:
        - {name: w, image: loja-web:1.0}
---
apiVersion: apps/v1
kind: Deployment
metadata: {name: web-v2}
spec:
  replicas: 1
  selector: {matchLabels: {app: web, versao: v2}}
  template:
    metadata:
      labels: {app: web, versao: v2}
    spec:
      containers:
        - {name: w, image: loja-web:1.1}
---
apiVersion: v1
kind: Service
metadata: {name: web}
spec:
  selector:
    app: web            # sem versao: casa com v1 e com v2
  ports:
    - {port: 80, targetPort: 8080}
```

O Service `web` seleciona `app=web`, então os dez pods viram dez endpoints, e o sorteio por conexão do kube-proxy (aula 21) dá a cada um **1/10**: o `v2` recebe cerca de **10% das conexões novas**. A proporção vem do **número de réplicas**: `novos / (antigos + novos)`. No laboratório, com 9 réplicas da `v1` e 1 da `v2`, 300 conexões novas deram:

```text
278 Name: v1
 22 Name: v2
```

Ou seja, 7,3% para a `v2`: dentro do esperado para um sorteio (o desvio padrão de 300 sorteios a 10% é de cerca de 5 conexões, e foram 8 a menos). A partir daí, o Deployment `web-v2` sobe e desce conforme a decisão: se a métrica estiver boa, escala a `v2` e reduz a `v1`; se não, `kubectl scale deploy web-v2 --replicas=0` e o canário some.

O programa abaixo calcula a fração, o número mínimo de pods para chegar a um percentual-alvo e mostra a diferença entre sortear conexões e sortear requisições dentro de uma conexão só:

```java
import java.util.Locale;
import java.util.Random;

public class CanarioPorReplicas {
    /** Fração esperada de conexões novas que vão para a versão nova quando todos os pods ficam sob o mesmo selector. */
    static double fracao(int antigos, int novos) {
        return (double) novos / (antigos + novos);
    }

    /** Menor total de pods que aproxima o percentual alvo (em %), com pelo menos 1 pod novo; devolve {antigos, novos}. */
    static int[] replicasPara(double percentual, int maxPods) {
        int[] melhor = null;
        double erro = Double.MAX_VALUE;
        for (int total = 2; total <= maxPods; total++) {
            int novos = Math.max(1, (int) Math.round(total * percentual / 100));
            double e = Math.abs(fracao(total - novos, novos) * 100 - percentual);
            if (e < erro - 1e-9) {
                erro = e;
                melhor = new int[] {total - novos, novos};
            }
        }
        return melhor;
    }

    public static void main(String[] args) {
        System.out.printf(Locale.US, "9 v1 + 1 v2: %.1f%% das conexões vão para a v2%n", fracao(9, 1) * 100);
        System.out.printf(Locale.US, "3 v1 + 1 v2: %.1f%% (o mínimo de réplicas limita o ajuste)%n", fracao(3, 1) * 100);
        for (double alvo : new double[] {50, 20, 10, 5, 1}) {
            int[] r = replicasPara(alvo, 100);
            System.out.printf(Locale.US, "alvo %.0f%%: %d v1 + %d v2 = %d pods (real %.2f%%)%n", alvo, r[0], r[1], r[0] + r[1], fracao(r[0], r[1]) * 100);
        }

        // por conexão: 200 conexões novas
        Random rnd = new Random(1);
        int novas = 0;
        for (int c = 0; c < 200; c++) if (rnd.nextInt(10) == 0) novas++;
        System.out.println("200 conexões novas -> " + novas + " na v2");

        // por requisição: uma única conexão keep-alive manda TODAS as 200 requisições ao mesmo pod
        boolean caiuNaV2 = rnd.nextInt(10) == 0;
        System.out.println("1 conexão keep-alive, 200 requisições -> " + (caiuNaV2 ? 200 : 0) + " na v2");
    }
}
```

A saída: `9 v1 + 1 v2` dá `10.0%`; `3 v1 + 1 v2` dá `25.0%`; para 5%, são `19 v1 + 1 v2 = 20 pods`; para 1%, `99 v1 + 1 v2`. A última linha mostra o ponto principal: uma conexão com 200 requisições (keep-alive, HTTP/2) cai **inteira** na `v1` ou **inteira** na `v2`.

### As limitações do canário por réplicas

- **A granularidade é 1/N.** Para 5%, são **20 pods** (19 mais 1); para 1%, 100 pods. O custo de capacidade de um percentual baixo é alto, e o mínimo de um pod novo limita o ajuste.
- **É por conexão, não por requisição.** Clientes com conexões longas ficam presos a uma versão, e a fatia real pode ser **muito** diferente de 10%.
- **O autoscaler quebra a conta.** Se o HPA escala só a `v1` para 20 réplicas, a `v2` cai para 1/21 (4,8%) sem ninguém decidir isso.
- **Não há critério de quem entra no canário.** Não dá para mandar "só funcionários", "só um cabeçalho `x-canario: 1`" ou "só o estado de SP".
- **Não há análise automática.** Quem decide promover ou reverter é uma pessoa olhando um painel.

### Blue-green: trocar o selector

No blue-green, duas versões completas coexistem, e um **Service** decide qual recebe o tráfego, trocando o `selector`:

```yaml
apiVersion: v1
kind: Service
metadata: {name: web-bg}
spec:
  selector:
    app: web
    versao: v1          # troque para v2 para virar a chave
  ports:
    - {port: 80, targetPort: 8080}
```

No laboratório, 10 requisições de conexões novas ao Service `web-bg` foram todas para a `v1`. Depois de `kubectl patch svc web-bg -p '{"spec":{"selector":{"app":"web","versao":"v2"}}}'`, as 10 seguintes foram todas para a `v2`: o EndpointSlice passou de 9 endpoints `v1` para o endpoint da `v2` de uma vez só. O rollback é o mesmo patch ao contrário. Antes de virar, a versão verde pode ser testada por um Service separado (`web-verde`, com o selector da `v2`), sem receber o tráfego de produção.

Cuidados que o blue-green traz:

- **Custo em dobro** durante a janela: as duas versões rodando completas.
- **Conexões existentes não migram.** O conntrack mantém as conexões abertas no pod antigo (aula 21): o tráfego novo muda na hora, mas clientes com keep-alive continuam na versão antiga até a conexão fechar, e a versão antiga precisa continuar viva até lá.
- **Banco de dados compatível.** As duas versões usam o mesmo banco: o esquema precisa funcionar com as duas, ou o rollback não é possível (padrão expandir e contrair).
- **A troca é tudo ou nada**: nenhum período de 1% a 5% para observar.

### Quando passar para ferramentas melhores

| Necessidade | Ferramenta |
|---|---|
| Peso fino (1%, 5%) sem multiplicar pods | Ingress com canário por peso (anotações do controller) ou **Gateway API** (`backendRefs` com `weight` no HTTPRoute, aula 26) |
| Rotear por cabeçalho, cookie ou usuário | Ingress com regras de canário, Gateway API (`matches` por cabeçalho) ou um **service mesh** (Istio, Linkerd) |
| Balanceamento por **requisição** em HTTP/2 e gRPC | Proxy L7 (Envoy), mesh ou Gateway |
| Promoção e rollback automáticos por métrica | **Argo Rollouts** (ou Flagger): define passos (5%, 25%, 100%), consulta o Prometheus e reverte sozinho |
| Espelhar tráfego para a versão nova sem responder ao usuário | Mesh ou Gateway (`RequestMirror`) |

O Argo Rollouts, por exemplo, substitui o Deployment por um objeto `Rollout` com a estratégia `canary` e `blue-green`: sem um roteador de tráfego, ele usa a mesma estratégia por **número de réplicas** que você acabou de ver; com Ingress, Gateway ou mesh, aplica **pesos** reais. Entender o canário por réplicas explica o que ele faz por padrão e o que muda quando você conecta um roteador.

## Na prática

Use o canário por réplicas quando: o serviço tem muitas réplicas (para a fatia ser pequena), as conexões são curtas (HTTP/1.1 sem keep-alive longo, ou clientes que reconectam) e a verificação é simples. Prefira o blue-green quando a troca precisa ser instantânea, e a volta também, e há capacidade para dobrar. Em ambos: **readiness probes sérias** (aula 16) para o pod novo não receber tráfego antes da hora, uma **métrica por versão** (a label `versao` nos logs e métricas permite comparar taxa de erro da `v2` com a da `v1`) e um critério de promoção escrito de antemão.

O exercício do módulo, `k8s-selecao-de-endpoints`, é a base disso: dado um seletor (igualdade e `In`/`NotIn`/`Exists`/`DoesNotExist`) e uma lista de pods, calcula os endpoints. Aqui, mudar `app: web` para `app: web, versao: v2` muda a lista de dez endpoints para um.

## Armadilhas comuns

- **Selector do Service com `versao`.** Se o Service `web` já inclui `versao: v1`, o canário não recebe nada. Para um canário por réplicas, o selector tem de ser **mais amplo** que as labels que diferem entre os Deployments.
- **Selector dos Deployments sobrepostos.** Dois Deployments cujos `selector` se sobrepõem podem adotar pods um do outro, com comportamento imprevisível. Dê a cada um uma label própria (`versao`) no `selector` e no `template`, como no exemplo.
- **Achar que 10% de réplicas são 10% de requisições.** É por conexão, e conexões longas distorcem a conta.
- **HPA em só uma das versões.** A proporção muda sem ninguém decidir; fixe as réplicas do canário ou calcule por fora.
- **Derrubar a versão antiga logo depois do blue-green.** Conexões abertas ainda estão nela: espere o tráfego baixar, ou o `preStop` (aula 12) cuida do encerramento.
- **Mudar o schema do banco junto com a versão.** Sem compatibilidade entre as duas versões, o rollback não é possível.
- **Canário sem métrica por versão.** Sem comparar `v1` com `v2`, ninguém enxerga o problema.

## Checklist de domínio

- [ ] Você explica como nove pods `v1` e um `v2` sob o mesmo selector dão cerca de 10% de **conexões** para a `v2`
- [ ] Você lista as limitações do canário por réplicas (granularidade, conexão, autoscaler, critério e análise)
- [ ] Você faz um blue-green trocando o selector e explica por que conexões existentes não migram
- [ ] Você calcula quantos pods são necessários para um percentual-alvo
- [ ] Você escolhe entre Ingress, Gateway API, mesh e Argo Rollouts conforme a necessidade
- [ ] Você relaciona a troca de selector com a seleção de endpoints do exercício do módulo

## Para ir além

- [Kubernetes: Service e seletores](https://kubernetes.io/docs/concepts/services-networking/service/)
- [Kubernetes: estratégias de implantação com Deployments](https://kubernetes.io/docs/concepts/workloads/controllers/deployment/)
- [Kubernetes: Gateway API, divisão de tráfego](https://gateway-api.sigs.k8s.io/guides/traffic-splitting/)
- [Argo Rollouts: estratégias de canário e blue-green](https://argo-rollouts.readthedocs.io/en/stable/concepts/)
