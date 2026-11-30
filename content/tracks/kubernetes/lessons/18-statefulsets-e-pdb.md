> **Em uma frase:** um **StatefulSet** dá a cada pod uma **identidade que sobrevive à recriação** (nome ordinal `db-0`, nome DNS próprio via Service headless e um volume próprio por ordinal), troca a pressa do Deployment por **ordem** (sobe de 0 em diante, atualiza de trás para a frente), e o **PodDisruptionBudget** completa o quadro limitando quantos pods podem sair **por vontade do operador** (drain), mas sem proteger contra a falha de um node.

## O problema

Um Deployment trata pods como gado: todos iguais, intercambiáveis, com nome aleatório (`web-79ffc79c64-6fq9b`), e qualquer um pode morrer sem cerimônia. Um banco de dados, uma fila com réplicas ou um cluster de coordenação (Postgres com réplica, Kafka, etcd, ZooKeeper) não funciona assim. Cada membro tem um **papel** (o `db-0` é o primário, os outros são réplicas), um **endereço** que os outros membros guardam na configuração e **dados no disco** que não podem aparecer em outro pod por acaso.

Com um Deployment, o pod recriado teria outro nome, outro IP e, no melhor caso, um volume compartilhado e disputado por todos. O StatefulSet resolve isso com três garantias: **nome estável**, **armazenamento estável** e **ordem de criação e de remoção**. Tudo isso tem custo: ele é mais lento para escalar e atualizar, e **não faz mágica com os dados**: replicar, eleger primário e fazer backup continua sendo problema do banco.

## Como funciona

### Identidade: nome, DNS e volume

Estes dois objetos criam um conjunto de três pods. Repare que o Service é **headless** (`clusterIP: None`) e que o StatefulSet o cita em `serviceName`:

```yaml
apiVersion: v1
kind: Service
metadata:
  name: db
spec:
  clusterIP: None
  selector: {app: db}
  ports:
    - {port: 5432, name: tcp}
---
apiVersion: apps/v1
kind: StatefulSet
metadata:
  name: db
spec:
  serviceName: db
  replicas: 3
  selector:
    matchLabels: {app: db}
  template:
    metadata:
      labels: {app: db}
    spec:
      containers:
        - name: db
          image: postgres:16-alpine
          volumeMounts:
            - {name: dados, mountPath: /var/lib/postgresql/data}
  volumeClaimTemplates:
    - metadata: {name: dados}
      spec:
        accessModes: [ReadWriteOnce]
        resources: {requests: {storage: 1Gi}}
```

Em um k3s 1.34 de teste (com um contêiner `busybox` no lugar do Postgres, para não depender de imagem pesada), o resultado foi:

```text
kubectl get pods -l app=db -o wide
NAME   READY   STATUS    RESTARTS   AGE   IP          NODE
db-0   1/1     Running   0          41s   10.42.3.6   node-4
db-1   1/1     Running   0          31s   10.42.2.7   node-3
db-2   1/1     Running   0          19s   10.42.1.8   node-2

kubectl get pvc
NAME         STATUS   VOLUME                                     CAPACITY   ACCESS MODES   STORAGECLASS
dados-db-0   Bound    pvc-c504cfc2-5a86-4fe5-b689-72c3f2a2fd5f   1Gi        RWO            local-path
dados-db-1   Bound    pvc-f4996939-e0d4-4c37-806f-70c4c3a3ddeb   1Gi        RWO            local-path
dados-db-2   Bound    pvc-a3da3241-6aca-464a-b4a7-9befdb5ac9bf   1Gi        RWO            local-path
```

Os nomes são `<statefulset>-<ordinal>`. A idade mostra a ordem: o `db-0` nasceu primeiro, 10 a 12 segundos antes do `db-1`, e assim por diante. Cada pod ganhou o **seu** PVC, `dados-db-0`, `dados-db-1`, `dados-db-2`, criado a partir do `volumeClaimTemplates`. A ligação é por nome: o pod `db-1` sempre monta o `dados-db-1`.

O Service headless não tem IP virtual. O DNS devolve os **IPs dos pods** (aula 22) e, melhor, cria **um nome por pod**. De dentro de outro pod, `nslookup` devolveu os três IPs para `db.default.svc.cluster.local` e um só para `db-0.db.default.svc.cluster.local` (`10.42.3.6`). O formato é `<pod>.<service>.<namespace>.svc.cluster.local`. É esse nome estável que se coloca na configuração das réplicas ("replique de `db-0.db`").

### O que sobrevive à morte do pod

Foi apagado o `db-1` com `kubectl delete pod db-1`. O StatefulSet o recriou com o **mesmo nome**, no mesmo ordinal, e ele remontou o **mesmo PVC**. O arquivo que a aplicação grava no volume tinha duas linhas depois do reinício, uma de cada vida do pod:

```text
db-1 iniciou em 20:18:07
db-1 iniciou em 20:19:17
```

O IP do pod mudou (de `10.42.2.7` para `10.42.2.8`), mas o **nome DNS** continuou o mesmo e passou a apontar para o IP novo. O PVC **não** é apagado com o pod nem ao escalar para baixo, por padrão. Isso é proteção de dados, e deixa PVCs órfãos. O campo `persistentVolumeClaimRetentionPolicy` (estável desde a **1.32**) escolhe o que fazer em `whenScaled` e `whenDeleted`, com `Retain` (padrão) ou `Delete`. No teste, `whenScaled: Delete` apagou o `dados-db-2` ao escalar de 3 para 2, e ao voltar para 3 o pod `db-2` nasceu com um volume **novo e vazio**.

### Ordem: OrderedReady, Parallel e atualização

O `podManagementPolicy` padrão, `OrderedReady`, só cria o pod N depois que o pod N-1 está **Running e Ready**, e na remoção faz o contrário (do maior para o menor). É a ordem que bancos esperam (o primário precisa existir antes das réplicas), mas se o `db-0` nunca fica pronto, **nada mais sobe**. Com `Parallel`, todos nascem e morrem juntos, bom para quem não depende da ordem (um cache sharded, por exemplo).

Na atualização (`RollingUpdate`), o StatefulSet vai do **maior ordinal ao menor**, um de cada vez, esperando cada pod ficar pronto. O campo `partition` retém os pods com ordinal **menor que** o valor, e transforma isso em canário:

```text
partition=3   (nada atualiza)    db-0, db-1, db-2   busybox:1.37
partition=2   (só o db-2)        db-0, db-1: 1.37   db-2: 1.36
partition=0   (libera o resto)   db-1 e depois db-0 passam a 1.36
```

Foi o que o teste mostrou: com `partition: 2`, só `db-2` mudou de imagem; ao baixar para 0, vieram `db-1` e depois `db-0`. Para um banco, a ordem inversa é útil: as **réplicas** (ordinais altos) são atualizadas primeiro, e o primário por último. Em `OnDelete`, o controller não troca nada: você apaga cada pod quando quiser.

### Falha de node: o StatefulSet não corre risco

Se um node some, o ReplicaSet do Deployment recria os pods em outro lugar depois do prazo de tolerância. O StatefulSet **não** faz isso de forma ingênua: ele garante **no máximo um** pod com aquela identidade. Como o controller não consegue saber se o `db-0` do node inalcançável morreu ou apenas está isolado (e gravando no disco), ele espera. O pod fica `Terminating` ou `Unknown` até o node voltar ou até alguém confirmar a morte (remover o node do cluster, ou `kubectl delete pod --force`, que é perigoso se o node estiver só isolado). É a escolha **consistência acima de disponibilidade**, e é um dos motivos de bancos serem operados por operators ou serviços gerenciados.

### PodDisruptionBudget: a proteção contra o drain

Um **PodDisruptionBudget (PDB)** declara quantos pods de um conjunto podem estar fora ao mesmo tempo, ou quantos precisam ficar de pé:

```yaml
apiVersion: policy/v1
kind: PodDisruptionBudget
metadata:
  name: db
spec:
  minAvailable: 2          # ou maxUnavailable: 1
  selector:
    matchLabels: {app: db}
```

Ele vale para as **disrupções voluntárias** feitas pela **Eviction API**: `kubectl drain`, o cluster autoscaler ao reduzir nodes, upgrades de node gerenciados. Não vale para falhas (node que cai, OOM kill, hardware), nem para `kubectl delete pod` direto, que não passa pela Eviction API. No teste, com `minAvailable: 3` e três réplicas (`ALLOWED DISRUPTIONS 0`), o drain do node do `db-0` ficou repetindo:

```text
error when evicting pods/"db-0" -n "default" (will retry after 5s): Cannot evict pod as it would violate the pod's disruption budget.
```

Com `minAvailable: 2` (`ALLOWED DISRUPTIONS 1`), o mesmo drain passou: `pod/db-0 evicted`, `node/node-3 drained`. Depois do drain, o `db-0` ficou `Pending` com a mensagem `2 node(s) didn't match PersistentVolume's node affinity`, porque o PV do `local-path` mora **fisicamente naquele node**: o pod só voltou quando o node foi liberado de novo com `kubectl uncordon`. Com armazenamento de rede (EBS, Persistent Disk, Ceph), o pod migra para outro node na mesma zona; com volume local, não.

Dois detalhes que todo operador aprende na marra: um PDB com `maxUnavailable: 0` ou `minAvailable: 100%` **trava todo drain** (e todo upgrade de cluster), e `unhealthyPodEvictionPolicy: AlwaysAllow` (estável na 1.31) deixa o drain remover pods que já estão doentes em vez de ficar preso a eles.

### Um cliente Java que conhece a topologia

A aplicação que fala com o banco precisa distinguir o **primário** (`db-0`, escrita) dos membros (leitura). A resolução do Service headless lista os membros; o nome ordinal dá o primário. Como o pod pode estar reiniciando (mesmo nome, IP novo), a conexão resolve o DNS **a cada tentativa**:

```java
import java.io.IOException;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.UnknownHostException;
import java.util.Arrays;

public class ClienteDoBanco {
    /** Todos os IPs que o DNS devolve para o Service headless: um por pod pronto. */
    static InetAddress[] membros(String servico) throws UnknownHostException {
        return InetAddress.getAllByName(servico);
    }

    /** Nome estável do primário: <statefulset>-0.<service>.<namespace>.svc.cluster.local. */
    static String primario(String statefulset, String servico, String namespace) {
        return statefulset + "-0." + servico + "." + namespace + ".svc.cluster.local";
    }

    /** O pod pode estar reiniciando: o nome é o mesmo, o IP pode ser outro. Resolve de novo a cada tentativa. */
    static Socket conectar(String host, int porta, int tentativas) throws IOException, InterruptedException {
        IOException ultimo = null;
        for (int i = 1; i <= tentativas; i++) {
            try {
                Socket s = new Socket();
                s.connect(new InetSocketAddress(host, porta), 1000); // new InetSocketAddress resolve o DNS agora
                return s;
            } catch (IOException e) {
                ultimo = e;
                Thread.sleep(Math.min(200L << i, 3000)); // 400 ms, 800 ms, 1,6 s, 3 s...
            }
        }
        throw ultimo;
    }

    public static void main(String[] args) throws Exception {
        String servico = args.length > 0 ? args[0] : "db.default.svc.cluster.local";
        System.out.println("membros: " + Arrays.toString(membros(servico)));
        String host = args.length > 1 ? args[1] : primario("db", "db", "default");
        try (Socket s = conectar(host, Integer.getInteger("porta", 5432), 5)) {
            System.out.println("conectado ao primário em " + s.getRemoteSocketAddress());
        }
    }
}
```

Dois cuidados de JVM: o `InetAddress` guarda respostas de DNS em cache (30 s por padrão quando não há `SecurityManager`; ajuste com `networkaddress.cache.ttl`), e uma `Socket` já conectada **não** acompanha a troca de IP: se o pod reiniciar, a conexão cai e é preciso reconectar. Um pool de conexões precisa validar e descartar as conexões quebradas.

## Na prática

Use StatefulSet quando cada réplica precisa de **identidade** ou de **volume próprio**. Para bancos em produção, prefira o serviço gerenciado da nuvem ou um **operator** (CloudNativePG, Strimzi para Kafka): o StatefulSet dá a identidade e o volume, mas não replica dados, não promove réplicas nem faz backup. Defina sempre um PDB para qualquer conjunto com quórum (`minAvailable` igual ao quórum, por exemplo 2 de 3 no etcd), e **teste o drain** em um ambiente de homologação antes do upgrade.

Quando **não** usar: aplicação sem estado (Deployment), e armazenamento compartilhado de arquivos (um único PVC `ReadWriteMany` com Deployment resolve mais simples). Ao apagar o StatefulSet, os pods saem, mas os **PVCs ficam** (política `Retain`): é de propósito, e é por isso que `kubectl delete pvc` entra no roteiro de limpeza.

## Armadilhas comuns

- **Esquecer o Service headless.** O `serviceName` aponta para um Service que não existe, e os nomes `db-0.db` não resolvem. O StatefulSet sobe mesmo assim, o que esconde o erro.
- **Achar que o StatefulSet faz backup.** Apagar o PVC apaga o dado. Mantenha backups fora do cluster.
- **`OrderedReady` com readiness que nunca passa.** O `db-0` nunca fica pronto e os outros pods nem são criados.
- **PDB que trava o drain.** `minAvailable` igual ao número de réplicas, ou `maxUnavailable: 0`, deixa o upgrade de cluster parado para sempre.
- **Contar com o PDB contra falha de node.** Ele só atua sobre a Eviction API, e a falha de hardware não pede licença.
- **Volume local com expectativa de migração.** O pod fica `Pending` até o node original voltar.
- **`kubectl delete pod --force` em node isolado.** Pode criar duas instâncias com a mesma identidade escrevendo no mesmo dado.

## Checklist de domínio

- [ ] Você descreve as três garantias do StatefulSet (nome, volume e ordem) e o papel do Service headless
- [ ] Você escreve o nome DNS de um pod (`db-0.db.ns.svc.cluster.local`) e explica por que o IP pode mudar e o nome não
- [ ] Você explica o que acontece com o PVC ao apagar o pod, ao escalar para baixo e ao apagar o StatefulSet, e o papel do `persistentVolumeClaimRetentionPolicy`
- [ ] Você usa `partition` para um canário e sabe que a atualização vai do maior ordinal ao menor
- [ ] Você diz o que um PDB protege (drain, Eviction API) e o que ele não protege (falha de node, `delete pod`)
- [ ] Você diagnostica um `kubectl drain` preso por PDB ou por PV local

## Para ir além

- [Kubernetes: StatefulSets](https://kubernetes.io/docs/concepts/workloads/controllers/statefulset/)
- [Kubernetes: especificar um PodDisruptionBudget](https://kubernetes.io/docs/tasks/run-application/configure-pdb/)
- [Kubernetes: disrupções](https://kubernetes.io/docs/concepts/workloads/pods/disruptions/)
- [Kubernetes: Service headless](https://kubernetes.io/docs/concepts/services-networking/service/#headless-services)
