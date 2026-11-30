> **Em uma frase:** o **namespace** divide o cluster em espaços de nomes (de objetos, de permissões e de cotas), o **ResourceQuota** limita o total que um namespace pode consumir e o **LimitRange** define padrões e limites por container; quando um time estoura a cota, o API server recusa a criação no *admission* com `403 exceeded quota`, e **nenhum** dos dois isola a rede nem os nós.

## O problema

Três times dividem um cluster. O time de pagamentos sobe um Deployment com 50 réplicas "para testar", e os pods de busca ficam `Pending` porque não há CPU livre. Outro time esquece de declarar `requests` e seus pods ocupam um nó inteiro sem que o scheduler saiba. Sem fronteiras, o cluster compartilhado vira um condomínio sem regras: o primeiro que chega consome tudo.

O Kubernetes oferece três ferramentas para isso, em camadas. O **namespace** cria a fronteira lógica. O **ResourceQuota** põe um teto no namespace inteiro. O **LimitRange** garante que cada container tenha valores razoáveis, e preenche os que faltam. Um erro comum é achar que o namespace já resolve tudo: ele só separa nomes e escopos, e é preciso configurar o resto.

## Como funciona

### Namespaces

Um namespace é um **escopo de nomes**: dois Deployments chamados `web` podem existir em `time-a` e `time-b`. O cluster vem com quatro: `default`, `kube-system` (componentes do cluster), `kube-public` (dados legíveis por todos, quase sempre vazio) e `kube-node-lease` (as Leases dos nós). Quase tudo que você cria tem namespace; algumas coisas são **do cluster**, como `Node`, `PersistentVolume`, `Namespace`, `StorageClass` e `ClusterRole` (`kubectl api-resources --namespaced=false` lista todas).

O namespace é a unidade natural de **três** controles: o **RBAC** (conceder um papel só dentro dele; aula 35), a **quota** (esta aula) e as **políticas** (Pod Security, NetworkPolicy). E aparece no **DNS**: o Service `api` do namespace `time-a` responde por `api.time-a.svc.cluster.local`, e por `api` apenas, para quem está no mesmo namespace (aula 33).

Apagar um namespace apaga **tudo** dentro dele, e o comando é assíncrono: o namespace fica em `Terminating` até os objetos terminarem de sair (um *finalizer* travado o deixa assim para sempre).

O que o namespace **não** faz é importante:

| Quem acha que o namespace | A realidade |
|---|---|
| isola a rede | por padrão, qualquer pod fala com qualquer pod, de qualquer namespace; só uma **NetworkPolicy** restringe (aula 34) |
| separa os nós | pods de namespaces diferentes dividem os mesmos nós, kernel e disco |
| limita o consumo | só a ResourceQuota limita; sem ela, um namespace pode usar o cluster todo |
| é uma fronteira de segurança forte | é um escopo administrativo; o isolamento forte (multitenancy hostil) exige mais camadas |

### ResourceQuota

Um `ResourceQuota` define um **teto agregado** para o namespace. Os tipos de limite:

| Tipo | Chaves | Para quê |
|---|---|---|
| Computação | `requests.cpu`, `requests.memory`, `limits.cpu`, `limits.memory` | somar o que os pods reservam e o que podem usar |
| Contagem de objetos | `count/pods`, `count/services`, `count/deployments.apps`, `count/secrets` | evitar milhares de objetos (que pesam no etcd) |
| Armazenamento | `requests.storage`, `persistentvolumeclaims` | limitar discos pedidos |

```yaml
apiVersion: v1
kind: ResourceQuota
metadata:
  name: cota
  namespace: time-a
spec:
  hard:
    requests.cpu: "1"
    requests.memory: 1Gi
    limits.memory: 2Gi
    count/pods: "4"
```

A quota é aplicada **na criação**, pelo plugin de *admission* `ResourceQuota` do API server: se a soma do que já existe mais o novo objeto passa de `hard`, a requisição é recusada com `403 Forbidden`. Ela **não é retroativa**: os objetos que já existiam continuam. A quota também **não faz parte do scheduler**; ela olha o que foi **pedido** (`requests` e `limits`), e não o uso real.

Há uma regra que surpreende: se o namespace tem quota de `cpu` ou `memory`, **todo pod precisa declarar** esses valores, senão é recusado. Em um cluster de teste, sem `requests`, a criação falhou com:

```text
Error from server (Forbidden): pods "web" is forbidden: failed quota: cota: must specify limits.memory for: web; requests.cpu for: web; requests.memory for: web
```

### LimitRange

O `LimitRange` é a resposta a esse problema. Ele atua **por container** (ou pod, ou PVC) e faz duas coisas: **preenche valores padrão** quando o container não declara, e **valida** mínimos e máximos.

```yaml
apiVersion: v1
kind: LimitRange
metadata:
  name: padroes
  namespace: time-a
spec:
  limits:
    - type: Container
      defaultRequest:
        cpu: 250m
        memory: 256Mi
      default:
        cpu: 500m
        memory: 512Mi
      max:
        cpu: "1"
        memory: 1Gi
```

Os nomes confundem: `defaultRequest` é o `requests` padrão; `default` é o `limits` padrão (e não "o padrão" em geral); `min` e `max` são limites de validação; `maxLimitRequestRatio` limita a razão entre `limits` e `requests`. Com o LimitRange acima, o mesmo `kubectl run web --image=nginx:alpine`, sem nenhum valor, foi admitido, e o pod ficou com `{"limits":{"cpu":"500m","memory":"512Mi"},"requests":{"cpu":"250m","memory":"256Mi"}}`. A ordem no API server importa: o LimitRange preenche **antes** de a quota conferir.

`kubectl describe quota` mostra o consumo contra o teto, e é a primeira coisa a olhar quando algo não é criado. Depois de quatro pods no cluster de teste:

```text
Name:            cota
Namespace:       time-a
Resource         Used   Hard
--------         ----   ----
count/pods       4      4
limits.memory    2Gi    2Gi
requests.cpu     1      1
requests.memory  1Gi    1Gi
```

O quinto pod foi recusado com `exceeded quota`, e a mensagem diz o que foi pedido, o que já está em uso e o limite (`requested: count/pods=1,... used: count/pods=4,... limited: count/pods=4,...`).

## Na prática

O código a seguir, em Java, simula o raciocínio do admission com os mesmos números: aplica o LimitRange, exige que os valores existam e compara o uso somado com o limite.

```java
import java.util.ArrayList;
import java.util.List;

public class AdmissaoDeQuota {
    /** Valores em milicores (CPU) e MiB (memória); null significa "não declarado". */
    record Pedido(String nome, Integer requestCpu, Integer requestMem, Integer limitMem) {}

    record LimitRange(int requestCpu, int requestMem, int limitMem) {}

    static class Quota {
        final int cpu, mem, limMem, pods;
        int usadoCpu, usadoMem, usadoLimMem, usadoPods;

        Quota(int cpu, int mem, int limMem, int pods) {
            this.cpu = cpu;
            this.mem = mem;
            this.limMem = limMem;
            this.pods = pods;
        }

        /** Devolve null se o pod foi admitido; senão, a mensagem de recusa (como o admission faz). */
        String admitir(Pedido p, LimitRange limitRange) {
            // 1. o LimitRange preenche o que faltou (acontece antes da quota)
            Integer rc = p.requestCpu(), rm = p.requestMem(), lm = p.limitMem();
            if (limitRange != null) {
                if (rc == null) rc = limitRange.requestCpu();
                if (rm == null) rm = limitRange.requestMem();
                if (lm == null) lm = limitRange.limitMem();
            }
            // 2. com quota de CPU e memória, o pod precisa declarar os três valores
            List<String> faltam = new ArrayList<>();
            if (lm == null) faltam.add("limits.memory for: " + p.nome());
            if (rc == null) faltam.add("requests.cpu for: " + p.nome());
            if (rm == null) faltam.add("requests.memory for: " + p.nome());
            if (!faltam.isEmpty()) return "failed quota: must specify " + String.join("; ", faltam);
            // 3. o uso somado não pode passar do limite
            if (usadoPods + 1 > pods || usadoCpu + rc > cpu || usadoMem + rm > mem || usadoLimMem + lm > limMem) {
                return "exceeded quota: requested: count/pods=1,requests.cpu=" + rc + "m,requests.memory=" + rm + "Mi"
                        + ", used: count/pods=" + usadoPods + ",requests.cpu=" + usadoCpu + "m,requests.memory=" + usadoMem + "Mi"
                        + ", limited: count/pods=" + pods + ",requests.cpu=" + cpu + "m,requests.memory=" + mem + "Mi";
            }
            usadoPods++;
            usadoCpu += rc;
            usadoMem += rm;
            usadoLimMem += lm;
            return null;
        }
    }

    public static void main(String[] args) {
        Quota quota = new Quota(1000, 1024, 2048, 4);
        LimitRange padroes = new LimitRange(250, 256, 512);
        Pedido semNada = new Pedido("web", null, null, null);

        System.out.println("sem LimitRange: " + quota.admitir(semNada, null));
        for (int i = 1; i <= 5; i++) {
            String recusa = quota.admitir(semNada, padroes);
            System.out.println("pod " + i + " com LimitRange: " + (recusa == null ? "admitido" : recusa));
        }
    }
}
```

A saída: o primeiro pod, sem LimitRange, é recusado com `failed quota: must specify ...`; os quatro seguintes são admitidos com os valores padrão; o quinto cai em `exceeded quota`. Repare que a recusa **não é falha de capacidade do cluster**: pode haver nós vazios e o pod ser recusado, porque a quota é uma regra administrativa.

Há uma consequência prática que pega muita gente: se você cria um **Deployment** em um namespace sem cota disponível, o `kubectl apply` **funciona** (o Deployment é aceito), mas o ReplicaSet não consegue criar os pods. O sintoma é `READY 0/2` sem nenhum pod listado, e o erro aparece nos **eventos do ReplicaSet**, não do Deployment:

```text
NAME   READY   UP-TO-DATE   AVAILABLE   AGE
api    0/2     0            0           7s

Warning  FailedCreate  replicaset-controller  Error creating: pods "api-7cf765fbc9-ths5j" is forbidden: exceeded quota: cota, requested: count/pods=1,...
```

O caminho de diagnóstico é `kubectl get deploy`, depois `kubectl describe rs`, e então `kubectl describe quota`.

Para escolher valores, comece de uma política por tipo de ambiente. Um namespace de desenvolvimento pode ter quotas pequenas e um LimitRange com defaults modestos (`250m` de CPU e `256Mi`); em produção, as quotas refletem o orçamento do time, e o LimitRange impede que uma aplicação Java suba sem `limits` de memória (o JVM lê o limite do cgroup para dimensionar o heap, aula 15). Um padrão saudável é combinar **quota de contagem** (`count/pods`, `count/services`, `count/secrets`) com a de computação, porque um erro de automação que cria milhares de objetos é um problema de etcd antes de ser de CPU.

## Armadilhas comuns

- **Achar que o namespace isola a rede.** Sem NetworkPolicy, o pod do `time-a` fala com o banco do `time-b`. Combine namespace com política de rede.
- **Quota de CPU e memória sem LimitRange.** Todo pod sem `requests` é recusado com `must specify`. O LimitRange com defaults é o par natural da quota.
- **Procurar o erro de quota no lugar errado.** O `apply` do Deployment funciona e o erro vai para os eventos do ReplicaSet. Use `describe rs` e `describe quota`.
- **Esperar que a quota derrube o excesso.** Ela só impede novas criações; não remove pods existentes nem muda o que já foi aceito.
- **Esquecer que o LimitRange não é retroativo.** Pods antigos mantêm os valores que tinham; só os criados depois recebem os defaults.
- **Definir `limits.cpu` baixo para JVMs.** O limite de CPU estrangula (throttling) o JIT e o GC na partida. Prefira `requests` realistas e um `limits.memory` coerente com o heap; veja a aula 15.
- **Apagar um namespace sem olhar o conteúdo.** Tudo dentro dele vai embora, incluindo os PVCs (e, conforme a política de reclaim, os discos).

## Checklist de domínio

- [ ] Você descreve o que o namespace isola (nomes, RBAC, quotas) e o que não isola (rede, nós)
- [ ] Você escreve um ResourceQuota de computação e de contagem e lê o `describe quota`
- [ ] Você explica por que um pod sem `requests` é recusado em um namespace com quota de CPU e memória
- [ ] Você distingue `default`, `defaultRequest`, `min` e `max` em um LimitRange
- [ ] Você diagnostica um Deployment em `0/N` por quota nos eventos do ReplicaSet
- [ ] Você sabe que a quota se aplica na criação e olha o que foi pedido, não o uso real

## Para ir além

- [Kubernetes: namespaces](https://kubernetes.io/docs/concepts/overview/working-with-objects/namespaces/)
- [Kubernetes: resource quotas](https://kubernetes.io/docs/concepts/policy/resource-quotas/)
- [Kubernetes: limit ranges](https://kubernetes.io/docs/concepts/policy/limit-range/)
- [Kubernetes: configurar quotas de memória e CPU para um namespace](https://kubernetes.io/docs/tasks/administer-cluster/manage-resources/quota-memory-cpu-namespace/)
- [Kubernetes: multi-tenancy](https://kubernetes.io/docs/concepts/security/multi-tenancy/)
