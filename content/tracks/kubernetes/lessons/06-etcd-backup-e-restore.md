> **Em uma frase:** o **etcd** é o banco de dados do cluster, um armazenamento chave-valor replicado pelo algoritmo **Raft**, que só confirma uma escrita quando a **maioria** dos membros a grava (3 membros toleram 1 falha, 5 toleram 2); como todo o estado desejado mora ali, o backup do etcd (`snapshot save`) e o restore (que cria um **novo** diretório de dados) são a última linha de defesa, e ele **não** inclui o conteúdo dos volumes persistentes.

## O problema

Alguém apaga o namespace `producao` por engano; um upgrade corrompe o control plane; o disco do único nó de control plane morre. Todos os objetos do cluster (Deployments, Services, Secrets, ConfigMaps, RBAC) existiam **só** no etcd. Os containers dos pods podem até continuar rodando nos nós, mas sem o estado desejado o cluster não sabe o que fazer com eles, e ninguém consegue alterar nada.

Quem opera o próprio control plane precisa responder a duas perguntas antes do incidente: quantos membros do etcd o cluster aguenta perder, e **qual é o procedimento testado** para restaurar o estado a partir de um backup. Uma gravação periódica que nunca foi restaurada é uma esperança, não um backup.

## Como funciona

### O que o etcd guarda

O etcd armazena pares chave-valor em ordem lexicográfica. O API server grava cada objeto sob um prefixo previsível, `/registry/<recurso>/<namespace>/<nome>`: um pod `web` no namespace `default` fica em `/registry/pods/default/web`, com o objeto serializado (em Protobuf, por padrão). Cada escrita incrementa uma **revisão** global; a `resourceVersion` que você vê nos objetos (aula 7) vem dessa revisão, e o **watch** do API server é construído sobre o watch do etcd. Por padrão, o conteúdo dos Secrets fica ali **sem criptografia** (só codificado em base64), a não ser que o *encryption at rest* esteja configurado.

### Raft e quórum

Um cluster etcd tem um **líder**, que recebe todas as escritas, e **seguidores**. O líder acrescenta a escrita ao seu log, replica para os seguidores e só a considera **confirmada** (*committed*) quando a **maioria** dos membros a gravou no disco. Se o líder some, os seguidores esperam o *election timeout* e elegem outro por maioria de votos. A **maioria** é o quórum: `n / 2 + 1`, arredondando para baixo na divisão.

| Membros | Quórum | Falhas toleradas |
|---|---|---|
| 1 | 1 | 0 |
| 3 | 2 | 1 |
| 4 | 3 | 1 |
| 5 | 3 | 2 |
| 7 | 4 | 3 |

Dois fatos saem da tabela. Primeiro, **número par não ajuda**: 4 membros toleram o mesmo que 3, e ainda têm mais uma máquina que pode falhar. Segundo, mais membros **não deixam o cluster mais rápido**: cada escrita espera a maioria, então 5 ou 7 membros pagam mais latência de replicação. Por isso o padrão é **3 membros**, e 5 para quem exige tolerar duas falhas. É o mesmo raciocínio que a aula 23 da trilha Docker aplicou aos managers do Swarm (que também usam Raft).

Sem quórum, o cluster etcd fica **somente leitura**: as escritas não são aceitas. No Kubernetes, isso significa que o API server ainda pode ler (de cache), mas qualquer mudança falha, e os pods que já rodam continuam rodando, sem criar nem corrigir nada.

### Desempenho e manutenção

O custo dominante do etcd é o `fsync` do log de escrita (WAL) a cada confirmação, então **disco rápido e baixa latência** importam mais do que CPU. Discos lentos fazem o líder perder batimentos, gerando eleições e lentidão em todo o cluster. Outros limites que viram incidente:

- O banco tem uma cota (`--quota-backend-bytes`, **2 GB** por padrão). Ao estourar, o etcd dispara o alarme `NOSPACE` e fica só-leitura até a manutenção.
- O histórico de revisões cresce. O API server **compacta** revisões antigas periodicamente (a cada 5 minutos, por padrão); o espaço só volta ao sistema operacional com uma **desfragmentação** (`etcdctl defrag`).
- Objetos grandes e muitos objetos de curta vida (Events, Jobs finalizados) enchem o banco.

### Backup: o snapshot

O backup oficial é o **snapshot** de um membro, uma cópia consistente do banco em um instante. O etcd exige TLS com certificados do cliente; em um cluster `kubeadm` eles estão em `/etc/kubernetes/pki/etcd` (aula 4):

```bash
ETCDCTL_API=3 etcdctl snapshot save /backup/etcd-2026-11-30.db \
  --endpoints=https://127.0.0.1:2379 \
  --cacert=/etc/kubernetes/pki/etcd/ca.crt \
  --cert=/etc/kubernetes/pki/etcd/server.crt \
  --key=/etc/kubernetes/pki/etcd/server.key

etcdutl snapshot status /backup/etcd-2026-11-30.db -w table
```

O `snapshot save` exige o *endpoint* e os três arquivos de certificado; sem eles, o comando falha por TLS. O `etcdutl snapshot status` informa o *hash*, a revisão, o número de chaves e o tamanho, e confirma que o arquivo é legível. Um backup só vale se for **copiado para fora** da máquina, **criptografado** (ele contém todos os Secrets) e **testado**. Para diagnosticar o cluster antes e depois:

```bash
etcdctl member list -w table
etcdctl endpoint status --cluster -w table
etcdctl endpoint health --cluster
```

### Restore: um diretório de dados novo

A restauração **não sobrescreve** um etcd em execução: ela cria um **novo diretório de dados** a partir do snapshot, com uma nova identidade de cluster. A ferramenta atual para isso é o `etcdutl` (o `etcdctl snapshot restore` está depreciado):

```bash
etcdutl snapshot restore /backup/etcd-2026-11-30.db --data-dir /var/lib/etcd-restaurado
```

Depois, em um cluster `kubeadm`, o etcd roda como pod estático, e basta apontar o manifesto para o diretório novo: em `/etc/kubernetes/manifests/etcd.yaml`, troque o `hostPath` do volume `etcd-data` de `/var/lib/etcd` para `/var/lib/etcd-restaurado`. O kubelet percebe a mudança do arquivo e recria o pod do etcd com os dados restaurados, e o API server reconecta. Em um cluster de **3 membros**, o procedimento se repete em cada um, com `--name`, `--initial-cluster`, `--initial-advertise-peer-urls` e um `--initial-cluster-token` novo, e todos os API servers devem ser reiniciados depois.

O que o restore devolve é o estado **do instante do snapshot**: tudo o que foi criado depois some, e os objetos apagados depois reaparecem.

## Na prática

O programa em Java abaixo reproduz a conta da tabela e a regra do commit: calcula quórum e tolerância para 1 a 7 membros e mostra uma escrita sendo aceita com 3 e 2 membros vivos, e recusada com 1.

```java
import java.util.ArrayList;
import java.util.List;

public class QuorumDoEtcd {
    static int quorum(int membros) {
        return membros / 2 + 1;
    }

    static int falhasToleradas(int membros) {
        return membros - quorum(membros);
    }

    /** Uma escrita só é confirmada (commit) quando a maioria dos membros a replicou no disco. */
    static boolean escrever(List<Boolean> membrosVivos, String chave, String valor) {
        long confirmacoes = membrosVivos.stream().filter(vivo -> vivo).count();
        boolean commit = confirmacoes >= quorum(membrosVivos.size());
        System.out.printf("PUT %s=%s -> %d/%d confirmações, %s%n", chave, valor, confirmacoes, membrosVivos.size(),
                commit ? "commit" : "sem quórum (a escrita não é aceita)");
        return commit;
    }

    public static void main(String[] args) {
        System.out.println("membros  quórum  falhas toleradas");
        for (int n = 1; n <= 7; n++) {
            System.out.printf("%7d  %6d  %16d%n", n, quorum(n), falhasToleradas(n));
        }

        List<Boolean> tres = new ArrayList<>(List.of(true, true, true));
        escrever(tres, "/registry/pods/default/web", "v1");
        tres.set(2, false);                                  // um membro cai
        escrever(tres, "/registry/pods/default/web", "v2");
        tres.set(1, false);                                  // o segundo cai: perdeu o quórum
        escrever(tres, "/registry/pods/default/web", "v3");
    }
}
```

A saída das três escritas é `3/3 confirmações, commit`, `2/3 confirmações, commit` e `1/3 confirmações, sem quórum`. Uma observação importante: o líder do Raft real não conta "vivos" como acima, e sim as confirmações recebidas dentro de um tempo; o resultado é o mesmo, e a fração vira o motivo de um cluster de 3 ficar parado quando duas VMs caem na mesma zona.

Em termos de rotina, um plano mínimo de backup tem quatro partes: **frequência** (a cada hora, e antes de cada upgrade do cluster), **retenção** (alguns dias, em um bucket versionado e fora do cluster), **criptografia** do arquivo e um **ensaio de restauração** trimestral em um cluster descartável. O ensaio é a parte que as equipes pulam, e é ele que mede o seu RPO e o seu RTO reais.

Dois limites do backup do etcd precisam estar claros. Ele guarda os **objetos** (incluindo os PersistentVolumeClaims e PersistentVolumes), mas **não os dados dos volumes persistentes**: o conteúdo de um disco de banco de dados está no armazenamento (EBS, NFS, Ceph) e precisa de snapshots de volume ou de uma ferramenta como o Velero. E ele não guarda os certificados em `/etc/kubernetes/pki`, que devem ter cópia própria. Em clusters gerenciados (EKS, GKE, AKS), você não acessa o etcd, e a proteção vem do provedor mais um backup de manifestos (o Git, em GitOps) e dos volumes.

## Armadilhas comuns

- **Usar um número par de membros do etcd.** Com 2 membros, perder qualquer um para o cluster; com 4, você tolera o mesmo que com 3.
- **Fazer o snapshot e nunca restaurar.** Descobrir, no incidente, que o arquivo estava vazio, que a versão do `etcdutl` é incompatível ou que ninguém sabe o procedimento é o resultado típico. Ensaie.
- **Guardar o snapshot sem criptografia ou na mesma máquina.** Ele contém todos os Secrets do cluster, e o disco que morreu leva o backup junto.
- **Esquecer os certificados.** O restore precisa dos mesmos certificados do etcd (ou de novos, bem planejados). Sem `/etc/kubernetes/pki`, não há como subir o control plane.
- **Pensar que o backup do etcd salva os dados da aplicação.** Os volumes persistentes têm backup separado, e sem ele um restore devolve o PVC apontando para um disco no estado atual, não no do snapshot.
- **Não monitorar o tamanho do banco.** O `NOSPACE` derruba escritas de todo o cluster. Acompanhe o tamanho, a latência do `fsync` e o número de objetos de curta vida.
- **Sobrescrever o `/var/lib/etcd` no lugar.** O restore deve gerar um diretório novo; aponte o manifesto para ele e guarde o antigo até validar o resultado.

## Checklist de domínio

- [ ] Você explica o Raft em termos de líder, log e commit por maioria, e calcula o quórum para 3, 5 e 4 membros
- [ ] Você sabe por que um número par de membros não ajuda e por que mais membros não são mais rápidos
- [ ] Você executa `etcdctl snapshot save` com endpoint e certificados e valida com `etcdutl snapshot status`
- [ ] Você descreve o restore (diretório novo, ajuste do manifesto do pod estático) e o que se perde
- [ ] Você sabe o que o backup do etcd não cobre (volumes persistentes e certificados)

## Para ir além

- [Kubernetes: operar um cluster etcd para o Kubernetes (backup e restore)](https://kubernetes.io/docs/tasks/administer-cluster/configure-upgrade-etcd/)
- [etcd: documentação oficial](https://etcd.io/docs/)
- [etcd: recuperação de desastre](https://etcd.io/docs/latest/op-guide/recovery/)
- [etcd: limites de tamanho do banco e manutenção](https://etcd.io/docs/latest/op-guide/maintenance/)
- [Raft: visualização do algoritmo](https://raft.github.io/)
