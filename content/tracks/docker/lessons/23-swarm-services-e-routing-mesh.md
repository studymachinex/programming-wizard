> **Em uma frase:** o modo Swarm, embutido no próprio `dockerd`, junta várias máquinas em um cluster em que você declara um **service** (imagem, réplicas, portas, política de atualização) e o cluster mantém esse estado desejado com **tasks**, uma por réplica, reagendando as que caem e aceitando a porta publicada em **qualquer nó** pelo *routing mesh*; é a ponte mais curta entre o Compose de uma máquina e o Kubernetes.

## O problema

O Compose da aula 21 funciona bem em uma máquina. Quando a `loja-api` precisa de três réplicas em três servidores, a pergunta muda: quem decide em que máquina cada container roda, o que acontece se uma máquina morre, como o tráfego chega a uma réplica viva, e como trocar a versão sem derrubar o serviço? Com `docker run` e um script, você reinventa um agendador: um loop que olha o estado, um balanceador que precisa saber os IPs e uma sequência de reinícios feita à mão.

O Swarm resolve esse pacote com os mesmos conceitos que você viu no Docker (imagem, rede, volume, secret) e poucos comandos novos. Estudá-lo é útil por duas razões: ele ainda roda em muitos ambientes pequenos e médios, e o **modelo mental** (estado desejado, reconciliação, serviço, tarefa) é o mesmo que o Kubernetes leva adiante.

## Como funciona

### Managers, workers e o Raft

Um cluster Swarm tem nós de dois papéis. Os **managers** guardam o estado do cluster (serviços, redes, secrets, configs) e tomam decisões de agendamento. Os **workers** só executam tarefas. O estado dos managers fica em um log replicado pelo algoritmo **Raft**: uma escrita só vale quando a **maioria** dos managers a confirma. Por isso o número de managers importa:

| Managers | Quórum (maioria) | Falhas toleradas |
|---|---|---|
| 1 | 1 | 0 |
| 3 | 2 | 1 |
| 5 | 3 | 2 |
| 4 | 3 | 1 (igual a 3) |

Um número **par** não ajuda: 4 managers toleram o mesmo que 3. Sem quórum, o cluster não aceita mudanças (os containers que já rodam continuam rodando, mas ninguém agenda nada). A documentação recomenda um número ímpar, e no máximo sete. Os managers também executam tarefas por padrão; para dedicá-los à gestão, use `docker node update --availability drain <nó>`.

Um cluster de um nó, o que você tem em um notebook, nasce com `docker swarm init --advertise-addr <IP>`. O comando imprime o `docker swarm join --token ...` que os demais nós usam para entrar. Entre os nós, o Swarm precisa de três portas abertas: **2377/tcp** (gestão do cluster), **7946 tcp e udp** (descoberta entre nós, o *gossip*) e **4789/udp** (tráfego das redes overlay, em VXLAN, assunto da próxima aula).

### Service e task

Você não cria containers: cria um **service**, a declaração do que deve existir.

```bash
docker service create --name web --replicas 3 -p 8080:80 nginx:alpine
docker service ls
docker service ps web
```

A saída do `service ls` (verificada em um cluster de um nó) e a do `service ps`:

```text
ID             NAME      MODE         REPLICAS   IMAGE          PORTS
vj21sy36pvur   web       replicated   3/3        nginx:alpine   *:8080->80/tcp

NAME      NODE         CURRENT STATE
web.1     manager-1    Running 16 seconds ago
web.2     manager-1    Running 16 seconds ago
web.3     manager-1    Running 16 seconds ago
```

Cada linha de `service ps` é uma **task**: a unidade de agendamento, com um *slot* (`web.1`) e um container associado. Se o container morre, ou o nó some, o orquestrador **cria uma task nova** em outro lugar; a task antiga fica em `Shutdown` no histórico. É o laço de reconciliação: o estado desejado (3 réplicas) contra o observado.

Há dois modos de serviço. `replicated` (o padrão) mantém `N` réplicas distribuídas pelos nós. `global` mantém **uma por nó**, o que serve para agentes de monitoramento e coletores de log (`--mode global`). `docker service scale web=5` ou `docker service update --replicas 5 web` muda o estado desejado. O Swarm também usa o `HEALTHCHECK` da imagem (aula 16): uma task cujo container fica `unhealthy` é substituída. É a peça que o Docker Engine sozinho não tinha.

### Routing mesh

Quando você publica uma porta de um serviço, o padrão é o modo **ingress**: a porta `8080` passa a ser aceita em **todos os nós do cluster**, tenham ou não uma réplica. Um pedido que chega ao nó A, onde não há réplica, é encaminhado pela rede overlay especial `ingress` até uma task viva, em qualquer nó, com balanceamento por **IPVS** no kernel. O balanceador externo pode apontar para qualquer nó, e um nó pode sair sem que o cliente perceba.

```bash
docker service inspect web --format '{{json .Endpoint.Ports}}'
```

A resposta (`PublishMode` `ingress`):

```text
[{"Protocol":"tcp","TargetPort":80,"PublishedPort":8080,"PublishMode":"ingress"}]
```

O preço do ingress é um salto extra de rede e a **perda do IP de origem** do cliente: a aplicação enxerga o IP do nó, não o do usuário. Quando isso importa (limites por IP, auditoria), publique em modo `host`:

```bash
docker service create --name agente --mode global \
  --publish mode=host,target=80,published=8081 nginx:alpine
```

No modo `host`, a porta só abre **no nó em que a task roda**, sem routing mesh e sem NAT do ingress. Combinar `--mode global` com `mode=host` é o desenho comum para proxies de borda: um em cada nó, cada um com a porta própria.

### Rolling update

Trocar a imagem de um serviço é um *rolling update* configurável:

```bash
docker service update --image nginx:1.27-alpine \
  --update-parallelism 1 --update-delay 3s \
  --update-failure-action rollback --update-order start-first web
```

`update_config` controla o ritmo: `parallelism` (quantas tasks de cada vez), `delay` (a pausa entre lotes), `failure_action` (`pause`, o padrão, `continue` ou `rollback`), `monitor` (por quanto tempo vigiar cada task nova) e `order`. Com `stop-first` (o padrão), a task antiga para **antes** de a nova iniciar, e a capacidade cai por instantes. Com `start-first`, a nova inicia **antes** de a antiga parar, e a capacidade se mantém, ao custo de recursos extras durante a troca. O `docker service rollback web` volta à especificação anterior. Os valores efetivos aparecem em `docker service inspect web --format '{{json .Spec.UpdateConfig}}'`.

### Stacks e secrets

O mesmo arquivo do Compose, com a chave `deploy:`, vira um conjunto de serviços com `docker stack deploy -c compose.yaml loja`. Os serviços ganham o prefixo `loja_`, e `deploy:` define réplicas, recursos, `restart_policy`, `update_config` e `placement`. Algumas chaves de desenvolvimento são ignoradas nesse modo (`build:` e `depends_on`, por exemplo), e a imagem precisa estar em um registry que **todos** os nós alcancem (aula 18).

Os **secrets** do Swarm (`docker secret create db_pass -`) ficam no log do Raft, criptografados, e chegam só aos containers dos serviços que os declaram, como um arquivo em `/run/secrets/<nome>`, em um **tmpfs** (o conteúdo existe só na memória do nó). Em um teste local, `grep run/secrets /proc/mounts` mostrou `tmpfs /run/secrets/db_pass tmpfs ro,relatime`. A aula 26 volta a eles.

## Na prática

Um serviço escrito em Java que diz quem respondeu torna o balanceamento visível. O servidor abaixo usa só o `com.sun.net.httpserver` do JDK:

```java
import com.sun.net.httpserver.HttpServer;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;

public class Quem {
    public static void main(String[] args) throws Exception {
        String host = InetAddress.getLocalHost().getHostName();
        String slot = System.getenv().getOrDefault("TASK_SLOT", "?");
        HttpServer server = HttpServer.create(new InetSocketAddress(8080), 0);
        server.createContext("/quem", ex -> {
            byte[] corpo = ("container=" + host + " slot=" + slot + "\n").getBytes(StandardCharsets.UTF_8);
            ex.sendResponseHeaders(200, corpo.length);
            ex.getResponseBody().write(corpo);
            ex.close();
        });
        server.start();
        System.out.println("escutando em :8080 como " + host);
    }
}
```

Criado com `docker service create --env TASK_SLOT={{.Task.Slot}} ...` (o Swarm substitui modelos como `{{.Task.Slot}}` e `{{.Node.Hostname}}` em `--env`, `--hostname` e `--mount`), um `curl` repetido em **qualquer** nó devolve respostas de containers diferentes: o routing mesh em ação. O `container` é o ID da task, que muda quando ela é substituída; o `slot` é o número lógico da réplica.

Para ver o desenho completo, a sequência mínima de operação é `docker service ls`, `docker service ps <serviço>` (a coluna `ERROR` explica por que uma task falhou), `docker service logs -f <serviço>` (agrega os logs de todas as tasks) e `docker node ls` (o estado dos nós e quem é o `Leader`).

Do ponto de vista de quem vai para o Kubernetes, o mapa é direto: **service** do Swarm corresponde a um *Deployment* mais um *Service*; **task**, a um *Pod*; **manager** e Raft, ao control plane e ao etcd; **routing mesh**, ao `NodePort` e ao kube-proxy; `update_config`, à estratégia de *rolling update*. O que o Kubernetes acrescenta (CRDs, controladores, agendamento por afinidade, um ecossistema enorme) é o motivo da adoção, e o motivo de ele ser mais pesado de operar.

## Armadilhas comuns

- **Um número par de managers, ou só um em produção.** Dois managers toleram **zero** falhas, e um só é ponto único de falha. Use 3 ou 5.
- **Perder o quórum.** Sem a maioria, o cluster fica sem gestão (nada novo é agendado). Reconstruir exige `docker swarm init --force-new-cluster` em um manager sobrevivente.
- **Imagem só no seu notebook.** Um nó que não consegue baixar a imagem deixa a task em `Rejected` ou `Preparing`. Publique em um registry alcançável por todos os nós.
- **Achar que o ingress preserva o IP do cliente.** Não preserva. Use `mode=host` ou um balanceador na frente que passe o IP em um cabeçalho.
- **Esquecer as portas entre os nós.** O bloqueio de `4789/udp` ou `7946` quebra a rede overlay de forma silenciosa: o serviço está de pé, mas as tasks não se falam.
- **`stop-first` em um serviço com poucas réplicas.** Com 2 réplicas e `parallelism: 1`, metade da capacidade some a cada passo. Use `start-first` quando houver folga.
- **Segredo em variável de ambiente por já usar Swarm.** O secret existe para ser um arquivo em tmpfs. Veja a aula 26.

## Checklist de domínio

- [ ] Você explica manager, worker e o quórum do Raft, e escolhe entre 3 e 5 managers
- [ ] Você distingue service de task e replicated de global
- [ ] Você descreve o routing mesh (porta em todos os nós, IPVS) e quando usar `mode=host`
- [ ] Você configura um rolling update com `parallelism`, `delay`, `failure_action` e `start-first`, e sabe fazer o rollback
- [ ] Você mapeia os conceitos do Swarm nos do Kubernetes

## Para ir além

- [Docker Docs: visão geral do modo Swarm](https://docs.docker.com/engine/swarm/)
- [Docker Docs: como os nós funcionam (managers e workers)](https://docs.docker.com/engine/swarm/how-swarm-mode-works/nodes/)
- [Docker Docs: administrar managers e o quórum do Raft](https://docs.docker.com/engine/swarm/admin_guide/)
- [Docker Docs: usar o routing mesh](https://docs.docker.com/engine/swarm/ingress/)
- [Docker Docs: rolling update em um serviço](https://docs.docker.com/engine/swarm/swarm-tutorial/rolling-update/)
- [Docker Docs: gerenciar secrets no Swarm](https://docs.docker.com/engine/swarm/secrets/)
