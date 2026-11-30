> **Em uma frase:** os **access modes** dizem quem pode montar o volume e com qual permissão (`RWO` vale por **node**, não por pod; `ROX`; `RWX`; e `RWOP`, um único pod, estável desde o 1.29), e a **reclaim policy** decide o que acontece com o PV quando o PVC é apagado: `Delete` (padrão dos volumes dinâmicos) apaga o volume, `Retain` o guarda como **Released**, e um PV Released **não** é reaproveitado automaticamente.

## O problema

Dois incidentes, ambos de PVC, ambos evitáveis. No primeiro, um Deployment com duas réplicas e um PVC `ReadWriteOnce` ficou meia hora com a segunda réplica em `ContainerCreating`: ela caiu em outro node, e o disco estava preso ao primeiro. No segundo, alguém apagou um PVC achando que "só" desfazia a ligação, e o disco de dados do banco de homologação desapareceu junto, porque a StorageClass tinha `reclaimPolicy: Delete`.

As duas coisas são decisões que o YAML esconde em uma palavra (`ReadWriteOnce`, `Delete`) e que a aula 28 só tocou de passagem. Aqui elas viram o foco, com o que o laboratório mostrou.

## Como funciona

### Os quatro access modes

Um PV declara os modos que **suporta**, e um PVC pede os que **precisa**. O PVC só liga a um PV (ou provisiona um) que ofereça o que ele pediu (aula 28).

| Modo | Sigla | Quem pode montar | Exemplos de armazenamento |
|---|---|---|---|
| `ReadWriteOnce` | RWO | leitura e escrita por **um node** | discos de bloco (EBS, Persistent Disk), local-path |
| `ReadOnlyMany` | ROX | leitura por **vários nodes** | NFS e CephFS, ou um disco só de leitura |
| `ReadWriteMany` | RWX | leitura e escrita por **vários nodes** | NFS, CephFS, EFS, Azure Files |
| `ReadWriteOncePod` | RWOP | leitura e escrita por **um único pod** do cluster | drivers CSI que suportam |

A pegadinha mais cara do `RWO` está no nome do recurso que ele limita: **um node**, não um pod. Vários pods **no mesmo node** podem montar o mesmo volume `RWO` ao mesmo tempo, e a garantia de "um escritor" desaparece. E um pod em **outro** node não monta enquanto o disco estiver preso ao primeiro: o controller de attach/detach registra um evento como

```text
Multi-Attach error for volume "pvc-..." Volume is already exclusively attached to one node and can't be attached to another
```

(a mensagem é a que os clusters reais emitem, mas **não foi reproduzida** no laboratório, que tem um node só). É o que acontece com um Deployment de várias réplicas que compartilha um PVC `RWO`, e é uma razão pela qual bancos de dados vão em StatefulSet com um PVC por réplica (aula 18). Um rollout com a estratégia padrão também pode travar: o pod novo pode cair em outro node enquanto o antigo ainda segura o disco; `strategy: Recreate` resolve esse caso específico.

O **`ReadWriteOncePod`** é o modo que faltava: o volume só pode ser usado por **um** pod no cluster inteiro, de qualquer node, e só existe com drivers CSI. Chegou como estável na versão **1.29**. O laboratório (k3s 1.34.1) mostrou o efeito. Um PVC `ReadWriteOncePod` ficou `Bound` com a sigla `RWOP`; o primeiro pod subiu; e o segundo, que referenciava o mesmo PVC, ficou `Pending` com este evento do scheduler:

```text
kubectl get pod um dois
NAME   READY   STATUS    RESTARTS   AGE
um     1/1     Running   0          8s
dois   0/1     Pending   0          8s

Warning  FailedScheduling  default-scheduler  0/1 nodes are available: 1 node(s) unavailable due to
PersistentVolumeClaim with ReadWriteOncePod access mode already in-use by another pod.
```

Use o `RWOP` quando **dois escritores corromperiam os dados** (um banco embutido, um processo de fila em disco): ele transforma uma convenção em uma garantia verificada pelo scheduler. E o `RWX` pede um sistema de arquivos de rede, que traz latência, locking e semântica diferentes de um disco: nunca use `RWX` só "para garantir" que o volume monta em qualquer lugar.

Os modos são o **contrato** pedido e oferecido; quem de fato impede ou permite a montagem é o driver de armazenamento. A tabela de compatibilidade de cada plugin está na documentação oficial: um disco de bloco da nuvem, por exemplo, não suporta `RWX`.

### Reclaim policy: Delete e Retain

A política se chama `persistentVolumeReclaimPolicy` e vive no PV (herdada da `reclaimPolicy` da StorageClass quando o PV é criado). Ela responde: quando o PVC é apagado, o que acontece com o volume?

| Política | Efeito no PV | Efeito no dado | Padrão de |
|---|---|---|---|
| `Delete` | o PV é removido | o disco por trás é **apagado** pelo provisionador | volumes dinâmicos |
| `Retain` | o PV vira `Released` e permanece | o dado fica intacto | volumes estáticos |

(A política antiga `Recycle`, que apagava o conteúdo e devolvia o PV, está depreciada em favor do provisionamento dinâmico.)

O laboratório mostrou as duas. Com `Delete`, apagar o PVC fez o PV sumir e a pasta no disco do node ficou vazia (o `ls` do diretório de armazenamento devolveu nada). Com `Retain`, a sequência foi esta:

```bash
kubectl patch pv pvc-c35e0d0d-... -p '{"spec":{"persistentVolumeReclaimPolicy":"Retain"}}'
kubectl delete pod gravador
kubectl delete pvc dados
kubectl get pv
NAME               CAPACITY   ACCESS MODES   RECLAIM POLICY   STATUS     CLAIM           STORAGECLASS
pvc-c35e0d0d-...   1Gi        RWO            Retain           Released   default/dados   local-path
```

O PV ficou **`Released`**, ainda com o `claimRef` apontando para o PVC antigo (`default/dados`), e o arquivo `arquivo.txt` com o conteúdo `oi` continuava no disco. Criar um **novo** PVC não o reaproveita: ele ainda "pertence" ao claim anterior, e o dado dele é de outro dono (pense em segurança e privacidade). Para reutilizá-lo, é um ato **manual e consciente**:

```bash
kubectl patch pv pvc-c35e0d0d-... -p '{"spec":{"claimRef":null}}'
kubectl get pv
NAME               CAPACITY   ACCESS MODES   RECLAIM POLICY   STATUS      CLAIM   STORAGECLASS
pvc-c35e0d0d-...   1Gi        RWO            Retain           Available           local-path
```

Com o `claimRef` limpo, o PV volta a `Available`. Um PVC que o nomeia com `volumeName` o liga, e o pod enxerga os dados antigos. No laboratório, o pod `leitor-pv` leu `oi`. As fases do PV formam um ciclo curto, que o programa abaixo resume:

```java
public class CicloDoPv {
    enum Fase { AVAILABLE, BOUND, RELEASED, DELETADO, FAILED }

    enum Reclaim { DELETE, RETAIN }

    /** O que acontece com o PV quando o PVC que o prendia é apagado. */
    static Fase aoApagarPvc(Fase atual, Reclaim politica, boolean reciclagemOk) {
        if (atual != Fase.BOUND) throw new IllegalStateException("só um PV Bound é liberado: " + atual);
        return switch (politica) {
            case RETAIN -> Fase.RELEASED;                  // dados e PV ficam; alguém decide o que fazer
            case DELETE -> reciclagemOk ? Fase.DELETADO : Fase.FAILED;
        };
    }

    /** Um PV Released só volta a ser candidato quando o claimRef antigo é removido à mão. */
    static Fase limparClaimRef(Fase atual) {
        if (atual != Fase.RELEASED) throw new IllegalStateException("claimRef só se limpa em Released: " + atual);
        return Fase.AVAILABLE;
    }

    public static void main(String[] args) {
        Fase f = aoApagarPvc(Fase.BOUND, Reclaim.RETAIN, true);
        System.out.println("Retain, PVC apagado   -> " + f);
        System.out.println("claimRef removido     -> " + limparClaimRef(f));
        System.out.println("Delete, PVC apagado   -> " + aoApagarPvc(Fase.BOUND, Reclaim.DELETE, true));
        System.out.println("Delete, driver falhou -> " + aoApagarPvc(Fase.BOUND, Reclaim.DELETE, false));
    }
}
```

A saída lista `RELEASED`, `AVAILABLE`, `DELETADO` e `FAILED`, as quatro posições que importam. O `Failed` é o PV cuja remoção automática falhou (o driver devolveu erro, ou o disco em nuvem estava protegido contra exclusão): ele exige limpeza manual.

### Outros volumes, e o que não é persistente

Nem todo volume é um PVC. O **`emptyDir`** nasce vazio com o pod e some com ele (com `medium: Memory`, usa a RAM, que **conta no limite de memória** do container, aula 15); serve de cache e de espaço de troca entre containers do mesmo pod. O **`hostPath`** monta um caminho do node e quebra o isolamento: use só em agentes de sistema, como os DaemonSets da aula 17. Os **volumes projetados** (aula 27) combinam ConfigMap, Secret, downwardAPI e o token da ServiceAccount em um diretório. Nenhum deles sobrevive ao pod ou ao node, e só o PVC guarda dado além da vida do pod.

## Na prática

Para dados que não se podem perder, **defina a política antes de ter o incidente**: crie a StorageClass dos bancos com `reclaimPolicy: Retain`, ou mude o `persistentVolumeReclaimPolicy` do PV logo depois da criação (como no laboratório). Complemente com **snapshots** (`VolumeSnapshot`) ou uma ferramenta de backup do cluster, e, na nuvem, com a proteção contra exclusão do disco. Um `Retain` evita o apagamento acidental, mas não é backup: um disco corrompido continua corrompido.

Em um StatefulSet, os PVCs **não** são apagados quando você apaga o StatefulSet ou reduz as réplicas (aula 18); o campo `persistentVolumeClaimRetentionPolicy` permite mudar isso, e o que acontece com o disco depois depende da `reclaimPolicy` do PV. Antes de reaproveitar um PV `Released`, **apague o conteúdo** (ou aceite explicitamente que o novo dono o veja): ele guarda os dados do usuário anterior.

Ao escolher `RWX`, meça. Um NFS bem dimensionado serve vários leitores de mídia, mas uma aplicação que faz `fsync` pesado ou `flock` em uma pasta compartilhada tem outro comportamento do que no disco local, e a trilha Docker já mostrou como as permissões e a propriedade dos arquivos (aula 12) mudam entre os pontos de montagem.

## Armadilhas comuns

- **Ler `ReadWriteOnce` como "um pod".** É um node: pods no mesmo node compartilham o volume, e pods em outro node ficam sem ele.
- **Deployment com várias réplicas e um PVC `RWO`.** As réplicas em outros nodes não montam. Use StatefulSet, `RWX` quando o armazenamento suporta, ou `Recreate`.
- **Apagar o PVC sem olhar a `reclaimPolicy`.** Com `Delete`, o disco vai junto; confira com `kubectl get pv` antes.
- **Esperar que o PV `Released` reapareça sozinho.** Ele precisa de `claimRef: null` (e, em geral, de limpeza do dado).
- **Esquecer que `Retain` deixa o custo.** O disco continua cobrado até alguém removê-lo.
- **Usar `RWX` por conveniência.** Traz a latência e a semântica de um sistema de arquivos de rede.
- **Confiar no `RWOP` em driver sem suporte.** Ele exige CSI e um driver compatível; sem isso, o PVC não liga.
- **Tratar o `hostPath` como persistência.** O dado está em um node; trocar de node é perder o volume.

## Checklist de domínio

- [ ] Você descreve os quatro access modes e por que `RWO` limita por node
- [ ] Você escolhe `RWOP` quando dois escritores seriam um risco
- [ ] Você diferencia `Delete` de `Retain` e sabe qual é o padrão de cada tipo de volume
- [ ] Você explica por que um PV `Released` não é reaproveitado e como liberar o `claimRef`
- [ ] Você muda a reclaim policy de um PV existente antes de apagar o PVC
- [ ] Você sabe que `emptyDir` e `hostPath` não são armazenamento persistente

## Para ir além

- [Kubernetes: access modes](https://kubernetes.io/docs/concepts/storage/persistent-volumes/#access-modes)
- [Kubernetes: reclaiming (política de recuperação)](https://kubernetes.io/docs/concepts/storage/persistent-volumes/#reclaiming)
- [Kubernetes: alterar a política de recuperação de um PV](https://kubernetes.io/docs/tasks/administer-cluster/change-pv-reclaim-policy/)
- [Kubernetes: snapshots de volume](https://kubernetes.io/docs/concepts/storage/volume-snapshots/)
