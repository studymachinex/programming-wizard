> **Em uma frase:** um **Deployment** não cria pods: ele cria **ReplicaSets**, um por versão do `template`, e cada ReplicaSet mantém N pods iguais; o laço de reconciliação aparece em dois níveis (o ReplicaSet repõe pods, o Deployment troca de ReplicaSet), e é essa divisão que permite rollout, histórico e rollback.

## O problema

Um pod avulso não se cura: se o nó cai, ele some, e ninguém o recria. Apagar um pod "na mão" também não o troca por outro. Você precisa de algo que garanta "sempre 3 cópias disso" (o laço da aula 1 aplicado a pods) e, além disso, que saiba **trocar de versão** sem derrubar o serviço.

Duas necessidades, dois controllers. O **ReplicaSet** resolve a primeira: mantém o número de pods de um template. O **Deployment** resolve a segunda: em vez de mudar os pods de um ReplicaSet (o que não pode, porque o template de um ReplicaSet não atualiza pods existentes), cria um **ReplicaSet novo** para a versão nova e move os pods de um para o outro, aos poucos. O ReplicaSet antigo fica guardado com 0 réplicas, e é isso que torna o rollback instantâneo.

## Como funciona

### Três níveis, três donos

Em um cluster de teste (k3s 1.34), `kubectl create deployment web --image=nginx:1.27-alpine --replicas=3` produziu:

```text
NAME                  READY   UP-TO-DATE   AVAILABLE   AGE   LABELS
deployment.apps/web   3/3     3            3           3s    app=web

NAME                             DESIRED   CURRENT   READY   AGE   LABELS
replicaset.apps/web-79ffc79c64   3         3         3       3s    app=web,pod-template-hash=79ffc79c64

NAME                       READY   STATUS    RESTARTS   AGE   LABELS
pod/web-79ffc79c64-6fq9b   1/1     Running   0          3s    app=web,pod-template-hash=79ffc79c64
pod/web-79ffc79c64-7l5c8   1/1     Running   0          3s    app=web,pod-template-hash=79ffc79c64
pod/web-79ffc79c64-ks86c   1/1     Running   0          3s    app=web,pod-template-hash=79ffc79c64
```

Os nomes contam a história: o ReplicaSet é `<deployment>-<hash>`, e o pod é `<replicaset>-<sufixo aleatório>`. O `79ffc79c64` é o **`pod-template-hash`**, um hash do `spec.template` que o Deployment põe como **label** no ReplicaSet e nos pods. Ele serve para separar versões: os ReplicaSets do mesmo Deployment têm o **mesmo** `selector` de aplicação (`app=web`), e é o hash que impede que um ReplicaSet "adote" os pods do outro.

A relação de posse fica gravada em `metadata.ownerReferences`: o pod aponta para `ReplicaSet/web-79ffc79c64`, e o ReplicaSet para `Deployment/web`. Isso tem duas consequências: o **coletor de lixo** apaga os filhos quando o pai é apagado (`kubectl delete deploy web` leva ReplicaSets e pods; `--cascade=orphan` os deixaria soltos), e cada controller só mexe no que é **seu**.

| Nível | O que garante | O que mexe |
|---|---|---|
| **Deployment** | qual versão deve ser a atual, e como trocar | cria e escala ReplicaSets |
| **ReplicaSet** | N pods com um template | cria e apaga pods |
| **Pod** | um grupo de containers em um node | nada: é o trabalho em si |

### O ReplicaSet repõe pods

Apagar um pod de um Deployment de 3 réplicas devolveu, 2 s depois, três pods de novo, um deles com 8 s de idade: o ReplicaSet viu 2 pods contra 3 desejados e criou outro. Não importa **por que** o pod sumiu (você o apagou, o nó caiu, o pod foi despejado): o laço é o mesmo.

O Deployment, por sua vez, **zela** pelo próprio ReplicaSet. Escalar o ReplicaSet à mão para 5 (`kubectl scale rs ... --replicas=5`) foi revertido pelo `deployment-controller`, que registrou nos eventos `Scaled down replica set web-79ffc79c64 from 5 to 3`. A regra: quem tem dono, obedece ao dono; para mudar o número de pods, mude o **Deployment**.

### Só o template dispara um rollout

Mudar `spec.replicas` **não** cria ReplicaSet novo: o Deployment só escala o ReplicaSet atual. Mudar qualquer coisa em `spec.template` (imagem, variável de ambiente, probe, recursos, uma label do template) muda o hash e dispara um **rollout**: um ReplicaSet novo com o hash novo.

```bash
kubectl set image deploy/web nginx=nginx:1.28-alpine
kubectl rollout status deploy/web
kubectl rollout history deploy/web
```

Depois da troca, o `kubectl describe deploy web` mostra a sequência no campo `Events` (com 3 réplicas, em passos de um pod), e o `kubectl get rs` os dois ReplicaSets lado a lado:

```text
OldReplicaSets:  web-79ffc79c64 (0/0 replicas created)
NewReplicaSet:   web-755db55b9 (3/3 replicas created)

Normal  ScalingReplicaSet  deployment-controller  Scaled up replica set web-755db55b9 from 0 to 1
Normal  ScalingReplicaSet  deployment-controller  Scaled down replica set web-79ffc79c64 from 3 to 2
Normal  ScalingReplicaSet  deployment-controller  Scaled up replica set web-755db55b9 from 1 to 2
Normal  ScalingReplicaSet  deployment-controller  Scaled down replica set web-79ffc79c64 from 2 to 1
Normal  ScalingReplicaSet  deployment-controller  Scaled up replica set web-755db55b9 from 2 to 3
Normal  ScalingReplicaSet  deployment-controller  Scaled down replica set web-79ffc79c64 from 1 to 0

NAME             DESIRED   CURRENT   READY   AGE
web-755db55b9    3         3         3       11s
web-79ffc79c64   0         0         0       79s
```

Note que o ReplicaSet antigo **não foi apagado**: ficou com 0 réplicas. É o histórico. O número de ReplicaSets antigos guardados é `spec.revisionHistoryLimit` (padrão **10**); passando disso, os mais velhos são apagados e as revisões deles somem do `rollout history`. Colocar `0` desliga o rollback.

### Histórico e rollback

Cada versão do template é uma **revisão**. `kubectl rollout history deploy/web` lista as revisões, e a coluna `CHANGE-CAUSE` vem da anotação `kubernetes.io/change-cause` (você a escreve; o `--record` está descontinuado). `kubectl rollout history deploy/web --revision=2` mostra o template daquela revisão.

`kubectl rollout undo deploy/web` (ou `--to-revision=N`) não "desfaz" nada no sentido de editar o histórico: ele **escala o ReplicaSet de volta e reaproveita o template antigo**, que vira uma revisão **nova**. Depois de uma troca para uma imagem ruim e um `undo`, o histórico ficou:

```text
REVISION  CHANGE-CAUSE
1         <none>
3         atualiza nginx para 1.28
4         atualiza nginx para 1.28
```

A revisão 2 (o template bom, que voltou) foi renumerada como **4**, e a **3** é o template ruim, que ficou com 0 réplicas; as duas mostram a mesma causa porque a anotação do Deployment é copiada para cada revisão que nasce. Ou seja: o `undo` troca **entre ReplicaSets existentes**, o que é rápido porque o ReplicaSet antigo já está lá. O que ele **não** desfaz é efeito colateral fora do pod: uma migração de banco, uma mensagem já publicada.

Outras operações do mesmo grupo: `rollout pause` e `resume` (para agrupar várias mudanças em um só rollout), `rollout restart` (troca o hash adicionando a anotação `kubectl.kubernetes.io/restartedAt` ao template, o que força pods novos sem mudar a imagem) e, em `spec.strategy`, `RollingUpdate` (o padrão) ou `Recreate` (apaga tudo e cria de novo, com indisponibilidade; a aula 14 detalha o primeiro).

### O pod se reconhece pelo nome, ou pelas labels

Em um pod de Deployment, o nome carrega o ReplicaSet. O programa abaixo, em Java, extrai as três identidades a partir da variável `POD_NAME`, que o pod recebe pela **Downward API** (`env` com `valueFrom.fieldRef.fieldPath: metadata.name`):

```java
import java.util.Optional;

public class QuemSouEu {

    /** Os três nomes embutidos no nome de um pod criado por um Deployment: <deployment>-<hash do template>-<sufixo>. */
    record IdentidadeDoPod(String deployment, String replicaSet, String pod) {}

    static Optional<IdentidadeDoPod> analisar(String nomeDoPod) {
        int ultimo = nomeDoPod.lastIndexOf('-');
        if (ultimo <= 0) return Optional.empty();
        int penultimo = nomeDoPod.lastIndexOf('-', ultimo - 1);
        if (penultimo <= 0) return Optional.empty();
        String deployment = nomeDoPod.substring(0, penultimo);
        String hash = nomeDoPod.substring(penultimo + 1, ultimo);
        // o ReplicaSet tem o mesmo nome do pod sem o sufixo final
        return Optional.of(new IdentidadeDoPod(deployment, deployment + "-" + hash, nomeDoPod));
    }

    public static void main(String[] args) {
        String nome = Optional.ofNullable(System.getenv("POD_NAME")).orElse("web-755db55b9-hhwf7");
        String versao = Optional.ofNullable(System.getenv("APP_VERSION")).orElse("1.28");
        System.out.println("versão da aplicação: " + versao);
        System.out.println(analisar(nome)
                .map(i -> "deployment=" + i.deployment() + " replicaset=" + i.replicaSet() + " pod=" + i.pod())
                .orElse("não parece um pod de Deployment: " + nome));
        System.out.println(analisar("pod-avulso").map(Object::toString).orElse("não parece um pod de Deployment: pod-avulso"));
    }
}
```

Executado com o nome do pod do exemplo, o programa imprime `deployment=web replicaset=web-755db55b9 pod=web-755db55b9-hhwf7`, e para `pod-avulso` responde que não parece um pod de Deployment. Ter a versão e o ReplicaSet no log de cada requisição é o que permite, durante um rollout, saber **qual versão respondeu** quando algo falha. Fazer *parse* do nome é frágil (o Kubernetes trunca nomes longos), então em código de produção prefira expor a label `pod-template-hash` como variável de ambiente, também pela Downward API (`fieldPath: metadata.labels['pod-template-hash']`).

## Na prática

Um fluxo de trabalho com Deployments:

1. **Declare tudo em YAML** e use `kubectl apply`; o diff entre o YAML e o cluster é o que dispara (ou não) um rollout.
2. **Acompanhe**: `kubectl rollout status deploy/web --timeout=180s`. O comando termina com código diferente de 0 se o rollout não completar, o que o torna um bom passo de pipeline.
3. **Registre a causa** da mudança com a anotação `kubernetes.io/change-cause`, para o histórico ser legível.
4. **Reverta rápido** com `rollout undo` quando a versão nova estiver errada, e investigue depois.

Sobre o `selector`: o `spec.selector.matchLabels` do Deployment é **imutável** depois de criado e precisa casar com as labels do template. Ele define quais pods o Deployment considera seus; um selector que também cobre pods de outro Deployment faz os dois brigarem pelos mesmos pods. Dê a cada Deployment labels distintas (`app.kubernetes.io/name`).

Sobre o histórico: ReplicaSets antigos custam pouco (são só objetos no etcd), mas 10 por Deployment em um cluster com centenas de Deployments pesam. Um `revisionHistoryLimit` de 3 a 5 costuma bastar, e `kubectl get rs` fica legível.

## Armadilhas comuns

- **Editar o ReplicaSet ou o pod na mão.** O Deployment (ou o ReplicaSet) reverte a mudança. Edite o Deployment.
- **Achar que o `scale` dispara rollout.** Só mudanças em `spec.template` criam um ReplicaSet novo.
- **Apagar o pod para "reiniciar" a aplicação em todas as réplicas.** Funciona uma por vez e sem controle. Use `kubectl rollout restart deploy/web`, que respeita a estratégia de rollout.
- **Selectors sobrepostos entre Deployments.** Um Deployment pode adotar pods do outro. Use labels exclusivas.
- **Confiar no `undo` para desfazer dados.** Ele volta o template, não a migração de banco; migrações precisam ser compatíveis nas duas direções.
- **Pôr `revisionHistoryLimit: 0`.** Elimina o rollback rápido. Reduza, mas não zere.
- **Usar a tag `latest` e esperar rollout.** A tag não muda o template, então o hash é o mesmo e **nada acontece**. Use tags imutáveis, ou digest.

## Checklist de domínio

- [ ] Você explica os três níveis (Deployment, ReplicaSet, Pod) e quem é dono de quem
- [ ] Você lê o `pod-template-hash` nos nomes e nas labels e explica para que serve
- [ ] Você sabe que só mudar `spec.template` dispara rollout, e `replicas` não
- [ ] Você usa `rollout status`, `history`, `undo` e `restart`, e entende a renumeração das revisões
- [ ] Você explica o `revisionHistoryLimit` (padrão 10) e o que acontece com os ReplicaSets antigos
- [ ] Você explica por que editar um ReplicaSet à mão é revertido

## Para ir além

- [Kubernetes: Deployments](https://kubernetes.io/docs/concepts/workloads/controllers/deployment/)
- [Kubernetes: ReplicaSet](https://kubernetes.io/docs/concepts/workloads/controllers/replicaset/)
- [Kubernetes: garbage collection e ownerReferences](https://kubernetes.io/docs/concepts/architecture/garbage-collection/)
- [Kubernetes: Downward API](https://kubernetes.io/docs/concepts/workloads/pods/downward-api/)
