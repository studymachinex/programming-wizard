> **Em uma frase:** o control plane é o cérebro do cluster: o **API server** é a única porta de entrada e o único componente que fala com o **etcd**, enquanto o **scheduler** e os **controllers** não se falam entre si, só **observam** o API server (por *watch*, não por polling) e escrevem de volta o que decidiram; um `kubectl apply` vira uma cadeia de decisões independentes até um pod rodar.

## O problema

Você roda `kubectl apply -f web.yaml` e, segundos depois, há um pod `Running` em algum nó. Quem decidiu qual nó? Quem criou o pod a partir do Deployment? Quem pediu a imagem ao registry? A resposta curta "o Kubernetes" não ajuda quando um pod fica `Pending` ou um Deployment não cria nada, porque o diagnóstico depende de saber **qual** componente é responsável por **qual** passo.

O erro mais comum de quem chega do Docker é imaginar um "chefe" que manda ordens: o scheduler chama o kubelet, o controller chama o scheduler. Não é assim. Nenhum componente do control plane conversa diretamente com outro. Todos conversam com o API server, que guarda o estado, e cada um reage às mudanças que lhe interessam. Esse desenho desacoplado é o que permite substituir, escalar e reiniciar cada peça sem coordenação.

## Como funciona

### Os quatro componentes

| Componente | Faz | Lê e escreve |
|---|---|---|
| `kube-apiserver` | autentica, autoriza, valida e persiste objetos; serve a API REST e os *watches* | o etcd (só ele) |
| `etcd` | guarda o estado de forma consistente, com revisões e watch | só atende o API server |
| `kube-scheduler` | escolhe um nó para cada pod sem nó | lê pods e nós; escreve `spec.nodeName` |
| `kube-controller-manager` | roda dezenas de controllers (Deployment, ReplicaSet, Node, Job, Endpoints...) | lê e escreve objetos pela API |

O `cloud-controller-manager`, nos clusters de nuvem, é a quarta caixa: separa os controllers que dependem do provedor (criar um load balancer, descobrir que a VM do nó foi apagada).

### O que o API server faz com uma requisição

Um `POST` ou `PUT` passa por uma esteira fixa antes de chegar ao etcd:

1. **Autenticação:** quem é você (certificado de cliente, token, OIDC).
2. **Autorização:** você pode fazer isso (RBAC; aula 35).
3. **Admission mutante:** *webhooks* e plugins que alteram o objeto (injetar valores padrão, um sidecar).
4. **Validação do esquema:** os campos existem, os tipos conferem.
5. **Admission de validação:** regras que só aprovam ou recusam (cotas, Pod Security; aulas 8 e 37).
6. **Persistência:** a gravação no etcd, com uma nova `resourceVersion`.

Só então o `kubectl` recebe a resposta. Note que **até aqui nada rodou**: o objeto está apenas gravado. É por isso que "criado" não significa "funcionando".

### Watch e informers: ninguém faz polling

Como o scheduler descobre um pod novo sem perguntar a cada segundo? Pelo **watch**: uma requisição HTTP longa (`GET /api/v1/pods?watch=true`) em que o API server envia eventos (`ADDED`, `MODIFIED`, `DELETED`) conforme os objetos mudam. Cada cliente real usa um **informer**, que faz *list + watch*: lista tudo uma vez, guarda uma cópia local (cache) com a `resourceVersion` da leitura e abre o watch a partir dela. Se a conexão cai, ele relista e retoma. Como o cache é local, o controller consulta o estado sem sobrecarregar o API server.

O evento recebido não vira uma ação direta: ele entra numa **fila de trabalho** (*workqueue*) com a **chave** do objeto (`namespace/nome`). A fila elimina duplicatas: dez eventos do mesmo pod enquanto o controller estava ocupado viram **um** item, e o controller relê o estado atual. É a ponte entre eventos e a lógica level-triggered da aula 1: o evento só diz "olhe para este objeto".

### A cadeia de um `kubectl apply`

Aplicar um Deployment de 2 réplicas dispara, em ordem:

1. O API server grava o **Deployment**.
2. O *Deployment controller* vê o objeto e cria um **ReplicaSet**.
3. O *ReplicaSet controller* vê o ReplicaSet e cria **2 pods**, ainda sem `spec.nodeName`.
4. O **scheduler** vê pods sem nó, **filtra** os nós que não servem (sem recursos, taints), **pontua** os que sobram e escreve a decisão por uma chamada de *binding*, que preenche `spec.nodeName`. É a **única coisa** que o scheduler escreve.
5. O **kubelet** do nó escolhido vê um pod com o seu nome, pede ao runtime que baixe a imagem e crie os containers (aula 3), e escreve o `status` de volta.

Os eventos de um pod reais mostram os autores de cada passo (saída de `kubectl describe pod`, num cluster de teste):

```text
Events:
  Type    Reason     Age   From               Message
  ----    ------     ----  ----               -------
  Normal  Scheduled  21s   default-scheduler  Successfully assigned time-b/web-6d689fbfdf-8l7f9 to 53a5ab97d568
  Normal  Pulled     21s   kubelet            spec.containers{nginx}: Container image "nginx:alpine" already present on machine
  Normal  Created    21s   kubelet            spec.containers{nginx}: Created container: nginx
  Normal  Started    21s   kubelet            spec.containers{nginx}: Started container nginx
```

A coluna `From` é o melhor mapa para depurar: se não há evento `Scheduled`, o problema é do scheduler (ou não há nó que sirva); se há `Scheduled` e nada do `kubelet`, é o nó.

### Alta disponibilidade

Em produção há 3 (ou 5) réplicas do control plane. O API server é *stateless*, então todas atendem ao mesmo tempo atrás de um balanceador. O scheduler e o controller-manager, ao contrário, precisam de **um líder**: se dois controllers decidissem ao mesmo tempo, haveriam pods duplicados. Eles fazem **eleição de líder** gravando um objeto `Lease` no próprio API server, que o líder renova a cada poucos segundos. Já o etcd forma seu próprio cluster com quórum (aula 6).

## Na prática

O núcleo de todo controller é a fila com deduplicação. O programa abaixo a implementa em Java: três eventos sobre a mesma chave, recebidos enquanto o *worker* está ocupado, viram um único processamento.

```java
import java.util.ArrayDeque;
import java.util.HashSet;
import java.util.Queue;
import java.util.Set;

public class FilaDeTrabalho {
    private final Queue<String> fila = new ArrayDeque<>();
    private final Set<String> naFila = new HashSet<>();

    /** Chamado a cada evento do watch: guarda só a chave, uma vez. */
    public synchronized void adicionar(String chave) {
        if (naFila.add(chave)) fila.add(chave);
    }

    /** Tira a próxima chave; null se não há trabalho. */
    public synchronized String proxima() {
        String chave = fila.poll();
        if (chave != null) naFila.remove(chave);
        return chave;
    }

    public static void main(String[] args) {
        FilaDeTrabalho q = new FilaDeTrabalho();
        q.adicionar("default/web-1");
        q.adicionar("default/web-2");
        q.adicionar("default/web-1");   // MODIFIED repetido enquanto o worker estava ocupado
        q.adicionar("default/web-1");
        String chave;
        while ((chave = q.proxima()) != null) {
            System.out.println("reconciliando " + chave);
        }
    }
}
```

A saída tem duas linhas, uma por objeto, apesar de quatro eventos. É por isso que um controller pode ser lento sem acumular uma fila infinita: o trabalho é limitado ao número de objetos, não ao número de eventos. Quando a reconciliação falha, o controller recoloca a chave na fila com um atraso crescente (*rate limiting* com backoff exponencial), e é isso que você enxerga como "tentando de novo" nos eventos.

Para inspecionar o control plane, em um cluster criado com `kubeadm` (aula 4), os componentes são **pods estáticos** no namespace `kube-system`:

```bash
kubectl -n kube-system get pods -l tier=control-plane
kubectl get --raw='/readyz?verbose'
kubectl -n kube-system get lease
```

O `/readyz?verbose` lista as verificações do API server, entre elas a do etcd (`[+]etcd ok`); o `get lease` mostra os líderes eleitos (`kube-scheduler`, `kube-controller-manager`). Em serviços gerenciados (EKS, GKE, AKS), o control plane não aparece como pods: o provedor o opera e você só enxerga a API.

## Armadilhas comuns

- **Procurar um "orquestrador central".** Não existe. Se o pod não foi agendado, olhe o scheduler; se o ReplicaSet não criou pods, olhe o controller-manager; nenhum chama o outro.
- **Achar que o scheduler inicia o pod.** Ele só escreve `spec.nodeName`. Quem cria os containers é o kubelet do nó.
- **Acessar o etcd diretamente para "consertar" algo.** Só o API server deve escrever lá: é ele que valida, aplica admission e gera as revisões. Escrever no etcd por fora corrompe objetos e pula todas as regras.
- **Esperar atualização instantânea.** Cada elo da cadeia é assíncrono. Um Deployment recém-criado sem pods por 1 segundo não está quebrado.
- **Tratar o API server como banco de dados de aplicação.** Cada leitura sem cache pesa no etcd; um controller mal escrito que lista todos os pods em laço apertado derruba clusters grandes. Use informers.
- **Ignorar a latência do control plane nas falhas.** Se o nó morre, o node controller só marca o nó como `NotReady` depois de um período de tolerância (50 s por padrão desde a 1.32; antes, 40 s), e os pods só são despejados depois de outro prazo (5 minutos por padrão, via tolerations). A recriação não é instantânea.

## Checklist de domínio

- [ ] Você diz qual componente é responsável por cada passo entre o `apply` e o container rodando
- [ ] Você explica por que só o API server fala com o etcd
- [ ] Você descreve list + watch, informer e fila de trabalho, e por que eventos duplicados não causam trabalho duplicado
- [ ] Você sabe que o scheduler só escreve `spec.nodeName`
- [ ] Você explica a eleição de líder por `Lease` e por que o API server pode ter várias réplicas ativas

## Para ir além

- [Kubernetes: componentes de um cluster](https://kubernetes.io/docs/concepts/overview/components/)
- [Kubernetes: controle de acesso ao API server (autenticação, autorização e admission)](https://kubernetes.io/docs/concepts/security/controlling-access/)
- [Kubernetes: agendamento de pods (scheduler)](https://kubernetes.io/docs/concepts/scheduling-eviction/kube-scheduler/)
- [Kubernetes: eleição de líder com Leases](https://kubernetes.io/docs/concepts/architecture/leases/)
