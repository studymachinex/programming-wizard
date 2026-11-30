> **Em uma frase:** o **PVC** é o pedido de armazenamento de uma aplicação, o **PV** é o volume que o atende, e a **StorageClass** é a receita para criá-lo sob demanda, pelo driver CSI; a ligação PV-PVC é **1:1**, e com `volumeBindingMode: WaitForFirstConsumer` o PVC fica **Pending até um pod usá-lo**, o que é normal e existe para o volume ser criado no lugar certo.

## O problema

Um pod de banco de dados grava em `emptyDir` e, no primeiro reinício do node, perde tudo: o `emptyDir` vive e morre com o pod (aula 9). Para guardar dados além da vida do pod, o Kubernetes separa dois papéis que na trilha Docker estavam juntos no `-v` (aulas 11 e 12 daquela trilha): **quem consome** o armazenamento (a aplicação, que não deveria saber se o disco é um EBS, um NFS ou um diretório) e **quem o fornece** (a plataforma, com todos os detalhes de driver, zona e custo).

O sintoma que assusta quem começa: o PVC criado fica `Pending` por minutos, sem erro algum. Está tudo certo, e a aula mostra por quê.

## Como funciona

### Três objetos, três responsabilidades

| Objeto | Escopo | Quem escreve | O que descreve |
|---|---|---|---|
| `PersistentVolume` (PV) | cluster | administrador, ou o provisionador | um volume real: capacidade, modos de acesso, origem, política de retenção |
| `PersistentVolumeClaim` (PVC) | namespace | a aplicação | um pedido: tamanho, modos de acesso e classe |
| `StorageClass` | cluster | administrador | como criar PVs sob demanda: provisionador, parâmetros, política |

O pod referencia o **PVC** pelo nome (`volumes.persistentVolumeClaim.claimName`) e nunca o PV. O mesmo YAML funciona em um laboratório local e em uma nuvem, porque só a StorageClass muda.

```yaml
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: dados
spec:
  accessModes: [ReadWriteOnce]
  resources:
    requests:
      storage: 1Gi
---
apiVersion: v1
kind: Pod
metadata:
  name: gravador
spec:
  containers:
    - name: c
      image: busybox:1.36
      command: ["sh", "-c", "echo oi > /dados/arquivo.txt; sleep 3600"]
      volumeMounts:
        - {name: d, mountPath: /dados}
  volumes:
    - name: d
      persistentVolumeClaim: {claimName: dados}
```

O PVC não menciona classe: ele usa a **StorageClass padrão** do cluster (a que tem a anotação `storageclass.kubernetes.io/is-default-class: "true"`). Com `storageClassName: ""` ele desliga o provisionamento dinâmico e só aceita um PV criado à mão.

### A StorageClass e o provisionamento dinâmico

No k3s do laboratório (1.34.1) já existe uma classe, entregue pelo *local-path provisioner*:

```bash
kubectl get sc
NAME                   PROVISIONER             RECLAIMPOLICY   VOLUMEBINDINGMODE      ALLOWVOLUMEEXPANSION   AGE
local-path (default)   rancher.io/local-path   Delete          WaitForFirstConsumer   false                  17m
```

Cada coluna é uma decisão da plataforma:

- **`provisioner`**: o programa (em clusters reais, um **driver CSI**: `ebs.csi.aws.com`, `pd.csi.storage.gke.io`, `disk.csi.azure.com`, Ceph e outros) que cria o volume de verdade. No k3s é o `rancher.io/local-path`, que cria uma **pasta no disco do node** (`/var/lib/rancher/k3s/storage/...`): bom para estudo e para um node só, sem replicação nem sobrevivência a um node perdido.
- **`reclaimPolicy`**: o que acontece com o PV quando o PVC é apagado; o padrão de um volume dinâmico é `Delete` (aula 29).
- **`allowVolumeExpansion`**: se um PVC pode crescer depois.
- **`volumeBindingMode`**: **quando** o volume é criado e preso.

Com `Immediate`, o PV nasce assim que o PVC é criado, antes de se saber onde o pod vai rodar. Em um disco que existe em **uma zona** (um EBS, um disco persistente), isso pode criar o volume na zona A e, depois, o scheduler tentar colocar o pod na zona B, sem conseguir. Com **`WaitForFirstConsumer`** o provisionamento espera o pod ser agendado: o volume é criado já na zona e no node escolhidos. É por isso que o PVC fica `Pending`, e o laboratório mostrou o evento que o explica:

```text
kubectl get pvc
NAME    STATUS    VOLUME   CAPACITY   ACCESS MODES   STORAGECLASS   AGE
dados   Pending                                      local-path     4s

Events:
  Normal  WaitForFirstConsumer  3s (x2 over 4s)  persistentvolume-controller  waiting for first consumer to be created before binding
```

Depois de criar o pod `gravador`, a sequência de eventos do mesmo PVC foi:

```text
Normal  WaitForFirstConsumer   waiting for first consumer to be created before binding
Normal  ExternalProvisioning   Waiting for a volume to be created either by the external provisioner 'rancher.io/local-path' ...
Normal  Provisioning           External provisioner is provisioning volume for claim "default/dados"
Normal  ProvisioningSucceeded  Successfully provisioned volume pvc-06375bf1-0abe-45e5-9bb7-9e20bb54b1c0
```

e o resultado ficou assim:

```text
kubectl get pvc,pv
persistentvolumeclaim/dados   Bound   pvc-06375bf1-...   1Gi   RWO   local-path
persistentvolume/pvc-06375bf1-...   1Gi   RWO   Delete   Bound   default/dados   local-path
```

O PV tem o nome `pvc-<uid do PVC>` (nome gerado pelo provisionador) e, no caso do local-path, um `nodeAffinity` que o prende ao node onde a pasta foi criada, o que significa que um pod que usa esse PVC só roda **naquele** node. Qualquer disco local tem essa propriedade.

### Binding 1:1

A ligação entre PVC e PV é **exclusiva**: um PV atende a **um** PVC, mesmo que o PVC peça menos do que o PV oferece (um PVC de 4 GiB preso a um PV de 5 GiB desperdiça 1 GiB, porque ninguém mais o usa). Isso vale também para o provisionamento estático, em que o administrador cria os PVs antes. O controller de PV procura, para um PVC, os PVs **livres** da mesma classe, com capacidade **maior ou igual** ao pedido e que ofereçam **todos** os modos de acesso pedidos, e fica com o **menor** deles. O programa abaixo faz essa escolha (é o raciocínio do problema "Assign Cookies" da lista do módulo):

```java
import java.util.Comparator;
import java.util.EnumSet;
import java.util.List;
import java.util.Optional;
import java.util.Set;

public class BindingDePv {
    enum Modo { RWO, ROX, RWX, RWOP }

    record Pv(String nome, long gib, Set<Modo> modos, String classe, boolean livre) {}

    record Pvc(String nome, long gib, Set<Modo> modos, String classe) {}

    /**
     * O PV precisa ser da mesma classe, estar livre, ter capacidade >= ao pedido e oferecer TODOS os modos
     * pedidos. Entre os candidatos, o controller fica com o MENOR que atende, para não desperdiçar volumes grandes.
     */
    static Optional<Pv> melhorPv(Pvc pvc, List<Pv> pvs) {
        return pvs.stream()
                .filter(Pv::livre)
                .filter(pv -> pv.classe().equals(pvc.classe()))
                .filter(pv -> pv.gib() >= pvc.gib())
                .filter(pv -> pv.modos().containsAll(pvc.modos()))
                .min(Comparator.comparingLong(Pv::gib));
    }

    public static void main(String[] args) {
        List<Pv> pvs = List.of(
                new Pv("pv-a", 10, EnumSet.of(Modo.RWO), "rapido", true),
                new Pv("pv-b", 5, EnumSet.of(Modo.RWO, Modo.ROX), "rapido", true),
                new Pv("pv-c", 3, EnumSet.of(Modo.RWO), "rapido", true),
                new Pv("pv-d", 8, EnumSet.of(Modo.RWX), "nfs", true),
                new Pv("pv-e", 5, EnumSet.of(Modo.RWO), "rapido", false));
        var pedidos = List.of(
                new Pvc("db", 4, EnumSet.of(Modo.RWO), "rapido"),
                new Pvc("midia", 6, EnumSet.of(Modo.RWX), "rapido"),
                new Pvc("shared", 6, EnumSet.of(Modo.RWX), "nfs"),
                new Pvc("enorme", 50, EnumSet.of(Modo.RWO), "rapido"));
        for (Pvc c : pedidos) {
            System.out.printf("%-7s (%2d GiB %s, %s) -> %s%n", c.nome(), c.gib(), c.modos(), c.classe(),
                    melhorPv(c, pvs).map(Pv::nome).orElse("Pending (nenhum PV serve; um provisionador dinâmico criaria um)"));
        }
    }
}
```

A saída: `db` leva o `pv-b` (o menor livre com 4 GiB ou mais, ainda que o `pv-a` tenha 10), `shared` leva o `pv-d`, e `midia` e `enorme` ficam `Pending`: nenhum PV da classe `rapido` oferece RWX, e nenhum tem 50 GiB. Em um cluster com StorageClass, esse `Pending` desaparece, porque o provisionador **cria** um PV sob medida.

### Expansão e proteção

Um PVC pode **crescer** (nunca encolher) se a StorageClass tiver `allowVolumeExpansion: true` e o driver suportar: basta editar `spec.resources.requests.storage`, e o driver aumenta o volume e o sistema de arquivos, na maioria dos casos com o pod rodando. O local-path não suporta, e o laboratório devolveu o erro:

```text
only dynamically provisioned pvc can be resized and the storageclass that provisions the pvc must support resize
```

Outra proteção está visível no `describe`: o PVC tem o finalizador `kubernetes.io/pvc-protection`, que **impede que um PVC em uso por um pod seja removido**: o `kubectl delete pvc` fica pendente até o pod sair. O mesmo vale para o PV (`kubernetes.io/pv-protection`).

## Na prática

Escolha a classe pela necessidade: disco de nuvem replicado para bancos de dados (e confira o modo de acesso, aula 29), NFS ou CephFS quando vários pods precisam do mesmo diretório, discos locais para workloads que replicam por conta própria (Kafka, Cassandra) e querem latência. Em um Deployment, **um PVC `ReadWriteOnce` compartilhado por várias réplicas é um erro conhecido**: as réplicas em nodes diferentes não conseguem montá-lo; use um StatefulSet com `volumeClaimTemplates` (aula 18), que dá um PVC por réplica.

A trilha Docker mostrou o problema das **permissões** em volumes (aula 12), e ele continua aqui. Um PostgreSQL que roda como o usuário 999 não escreve em um volume que pertence ao `root`. A solução do Kubernetes é o `securityContext.fsGroup` do pod (o kubelet ajusta o grupo do volume, se o driver suportar), e não um `chmod 777` em um initContainer.

Planeje também **backup**: um PVC não é um backup. Um `kubectl delete pvc` com a política `Delete` apaga o volume. Para dados importantes, use snapshots de volume (`VolumeSnapshot`, também via CSI), a ferramenta de backup do banco, ou ambos.

## Armadilhas comuns

- **Achar que `Pending` é erro.** Com `WaitForFirstConsumer`, o PVC espera o primeiro pod. Só investigue se o pod existe e o PVC continua `Pending`: aí o `describe pvc` mostra o motivo (classe inexistente, provisionador fora do ar, cota).
- **StorageClass inexistente.** Um PVC com `storageClassName` que não existe fica `Pending` para sempre.
- **PVC `ReadWriteOnce` em um Deployment com vários nodes.** As réplicas disputam o volume; use StatefulSet ou um modo de acesso compatível.
- **Local-path em produção.** O dado vive em um node e se perde com ele; é solução de laboratório.
- **Redimensionar sem checar suporte.** `allowVolumeExpansion` e o driver precisam permitir; reduzir não existe.
- **Esquecer a `reclaimPolicy` padrão.** Em volumes dinâmicos ela é `Delete`: apagar o PVC apaga o disco (aula 29).
- **Confundir o PV com o dado.** Apagar o PV (com `Retain`) não apaga o disco por trás; apagar o PVC com `Delete` apaga.

## Checklist de domínio

- [ ] Você diferencia PV, PVC e StorageClass e quem escreve cada um
- [ ] Você explica por que um PVC fica Pending com `WaitForFirstConsumer` e como confirmar nos eventos
- [ ] Você descreve o provisionamento dinâmico pelo CSI driver e o papel do `volumeBindingMode`
- [ ] Você sabe que o binding é 1:1 e como o controller escolhe o menor PV que atende
- [ ] Você expande um PVC e sabe quando isso não é possível
- [ ] Você escolhe StatefulSet em vez de Deployment para volumes `ReadWriteOnce`

## Para ir além

- [Kubernetes: volumes persistentes](https://kubernetes.io/docs/concepts/storage/persistent-volumes/)
- [Kubernetes: StorageClasses](https://kubernetes.io/docs/concepts/storage/storage-classes/)
- [Kubernetes: topologia e binding de volumes](https://kubernetes.io/docs/concepts/storage/storage-classes/#volume-binding-mode)
- [Kubernetes: expansão de volumes](https://kubernetes.io/docs/concepts/storage/persistent-volumes/#expanding-persistent-volumes-claims)
