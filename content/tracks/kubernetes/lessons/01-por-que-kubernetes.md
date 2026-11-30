> **Em uma frase:** Kubernetes é um sistema em que você **declara o estado desejado** (quantas réplicas, qual imagem, quanta memória) e uma coleção de **controllers** compara esse desejo com o que existe, em laço, e age até os dois coincidirem; é a ideia do Swarm da trilha Docker levada a um ecossistema inteiro, e entendê-la é o que separa operar um cluster de decorar comandos.

## O problema

Na trilha Docker, você sobe a `loja-api` com `docker run`, depois com o Compose, e na aula 23 com um service do Swarm. Em todos os casos o ganho foi o mesmo: sair do "executar este comando" para o "este é o estado que eu quero". Agora imagine 40 serviços, 3 times, 12 máquinas e um deploy por hora. As perguntas deixam de ser sobre containers e passam a ser sobre **operação**:

- Em qual máquina cada container deve rodar, considerando CPU, memória e afinidades?
- Se a máquina morrer às 3 da manhã, quem recria os containers em outro lugar?
- Como trocar a versão de um serviço sem derrubá-lo, e voltar atrás se a nova versão falhar?
- Como um serviço encontra o outro se os endereços mudam a cada recriação?
- Como dar a cada time um espaço próprio, com limite de consumo, no mesmo conjunto de máquinas?

Um script de shell responde a algumas dessas perguntas e quebra nas outras. O Kubernetes (K8s, de "K", oito letras, "s") nasceu no Google como uma reescrita aberta das ideias do Borg e hoje é mantido pela CNCF. Ele não é uma ferramenta de deploy: é uma **plataforma para construir plataformas**, com uma API uniforme em que tudo (pods, redes, volumes, permissões, até tipos novos de objeto) é um recurso declarado.

## Como funciona

### Estado desejado e estado atual

Todo objeto do Kubernetes tem duas metades. O **`spec`** é o que você pede: "quero 3 réplicas desta imagem". O **`status`** é o que o sistema observa e escreve de volta: "há 2 prontas, uma está iniciando". Você edita o `spec`; os controllers escrevem o `status`. A aula 7 detalha essa divisão.

Um **controller** é um laço simples, repetido para sempre:

1. Observar o estado desejado (o `spec` dos objetos que ele cuida).
2. Observar o estado atual do mundo.
3. Calcular a diferença.
4. Agir para diminuí-la (criar, atualizar ou apagar algo).
5. Repetir.

Um termostato funciona assim: ele não "liga o aquecedor quando você aperta o botão", compara a temperatura da sala com a desejada e liga ou desliga conforme a diferença. O Swarm que você viu usa o mesmo laço, e o exercício deste módulo pede que você implemente o coração dele.

### Por que comparar estados, e não reagir a eventos

Há dois jeitos de construir um sistema assim. No **disparado por borda** (*edge-triggered*), o controller reage a eventos: "um pod foi apagado, então crie outro". Se o evento se perde (o controller estava reiniciando, a rede falhou), o mundo diverge para sempre. No **disparado por nível** (*level-triggered*), o controller olha o estado e pergunta "quantos pods existem agora, e quantos deveriam?". Perder um evento não importa, porque a próxima leitura enxerga a diferença do mesmo jeito.

O Kubernetes é level-triggered. Os eventos (*watch*) servem para acordar o controller rápido, mas a decisão sempre vem da comparação dos estados. Daí vêm três propriedades que você verá em toda a trilha:

| Propriedade | Significa | Exemplo |
|---|---|---|
| Idempotência | rodar de novo depois de agir não faz nada | com 3 pods e `replicas: 3`, a rodada seguinte não cria nada |
| Autocura | desvios são corrigidos sem intervenção | apagar um pod faz o ReplicaSet criar outro |
| Tolerância a perda de eventos | o laço converge mesmo se perder notificações | um controller reiniciado reconstrói o plano lendo o estado |

### O que vem no pacote

Além do laço, a plataforma entrega as peças das perguntas do início. O **scheduler** escolhe a máquina de cada pod; o **Deployment** troca versões em ondas e permite o *rollback*; o **Service** dá um nome e um IP estáveis a um conjunto de pods que mudam; os **namespaces** e as **quotas** dividem o cluster entre times; o **RBAC** controla quem pode fazer o quê. Cada uma dessas peças é, por baixo, mais um controller com o mesmo laço. As aulas 2 e 3 mostram os componentes que hospedam esses laços.

## Na prática

O programa abaixo é um controller de brinquedo, em Java, que cuida de um "ReplicaSet": mantém `desejadas` réplicas vivas. A cada rodada ele **lê o estado**, calcula a diferença e age; ele não sabe o que aconteceu entre as rodadas.

```java
import java.util.ArrayList;
import java.util.List;
import java.util.Random;

public class ControllerDeBrinquedo {
    record Pod(String nome, boolean pronto) {}

    static final List<Pod> cluster = new ArrayList<>();
    static int contador = 0;

    /** Uma rodada do laço: observa, calcula a diferença e age. Devolve quantas ações executou. */
    static int reconciliar(int desejadas) {
        long vivas = cluster.stream().filter(Pod::pronto).count();
        int diferenca = (int) (desejadas - vivas);
        if (diferenca > 0) {
            for (int i = 0; i < diferenca; i++) cluster.add(new Pod("web-" + (++contador), true));
        } else if (diferenca < 0) {
            for (int i = 0; i < -diferenca; i++) cluster.remove(cluster.size() - 1);
        }
        return Math.abs(diferenca);
    }

    public static void main(String[] args) {
        Random sorteio = new Random(42);
        int desejadas = 3;
        for (int rodada = 1; rodada <= 6; rodada++) {
            if (rodada == 3 && !cluster.isEmpty()) cluster.remove(sorteio.nextInt(cluster.size())); // um pod morre
            if (rodada == 5) desejadas = 2;                                                       // o usuário reduz o desejo
            int acoes = reconciliar(desejadas);
            System.out.printf("rodada %d: desejadas=%d existentes=%d ações=%d%n", rodada, desejadas, cluster.size(), acoes);
        }
    }
}
```

Executado com `java ControllerDeBrinquedo.java`, a saída é:

```text
rodada 1: desejadas=3 existentes=3 ações=3
rodada 2: desejadas=3 existentes=3 ações=0
rodada 3: desejadas=3 existentes=3 ações=1
rodada 4: desejadas=3 existentes=3 ações=0
rodada 5: desejadas=2 existentes=2 ações=1
rodada 6: desejadas=2 existentes=2 ações=0
```

Observe as rodadas 2, 4 e 6: sem diferença, nenhuma ação. O pod que morreu na rodada 3 foi reposto sem que o código soubesse de **qual** evento se tratava. Um controller real tem o mesmo esqueleto, com três diferenças importantes: lê o estado de uma API (e não de uma lista local), reage a notificações para não esperar um intervalo fixo, e trata falhas parciais com filas de tentativas. A aula 2 mostra como.

Para decidir se vale a pena adotar o Kubernetes, compare o custo com o ganho. Ele compensa quando há muitos serviços, vários times, necessidade de autocura e deploys frequentes. Para duas ou três aplicações em uma ou duas máquinas, o Compose (ou um serviço gerenciado de containers) costuma custar uma fração da operação. O próprio cluster é um sistema distribuído com seus modos de falha: o control plane, as atualizações de versão (o projeto lança três versões menores por ano e mantém cada uma por cerca de 14 meses) e a rede entre os nós são trabalho seu, a não ser que você use um serviço gerenciado (EKS, GKE, AKS).

## Armadilhas comuns

- **Tratar o Kubernetes como um `docker run` remoto.** Criar pods soltos com `kubectl run` em produção ignora o laço: nenhum controller cuida deles, e a máquina que cair leva o pod embora. Use um Deployment.
- **Esperar efeito imediato.** O sistema é **eventualmente consistente**: depois de um `apply`, o `status` demora a refletir o `spec`. Quem escreve scripts que assumem "acabou" sem esperar a convergência (`kubectl rollout status`, `kubectl wait`) cria testes instáveis.
- **Brigar com o controller.** Se você apaga um pod "à mão" para forçar uma versão, o ReplicaSet o recria. Para mudar o resultado, mude o `spec` do dono, não os filhos.
- **Confundir "rodando" com "saudável".** Um pod em `Running` pode estar sem receber tráfego. A aula 16 mostra as probes que separam as duas coisas.
- **Adotar por moda.** Um cluster pequeno e mal operado derruba mais serviços do que o script que ele substituiu. Meça o que dói hoje antes de pagar o custo de operação.
- **Achar que Kubernetes é só orquestração de containers.** Ele orquestra qualquer coisa que tenha um controller: volumes, certificados, bancos de dados (operators), DNS. É isso que o torna uma plataforma, e o que o torna grande.

## Checklist de domínio

- [ ] Você explica a diferença entre `spec` e `status` e quem escreve cada um
- [ ] Você descreve o laço de um controller (observar, comparar, agir) e por que ele é idempotente
- [ ] Você distingue um sistema level-triggered de um edge-triggered e diz o que acontece com um evento perdido em cada um
- [ ] Você mapeia os conceitos do Swarm (service, task, manager) nos do Kubernetes
- [ ] Você sabe dizer quando o Kubernetes não vale o custo

## Para ir além

- [Kubernetes: visão geral do que é o Kubernetes](https://kubernetes.io/docs/concepts/overview/)
- [Kubernetes: controllers](https://kubernetes.io/docs/concepts/architecture/controller/)
- [Kubernetes: objetos e o modelo declarativo](https://kubernetes.io/docs/concepts/overview/working-with-objects/)
- [Kubernetes: política de versões e suporte](https://kubernetes.io/releases/version-skew-policy/)
