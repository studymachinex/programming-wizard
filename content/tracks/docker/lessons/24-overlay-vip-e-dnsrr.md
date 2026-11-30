> **Em uma frase:** uma rede **overlay** estende uma rede virtual por vários nós, encapsulando os pacotes em VXLAN; dentro dela, o nome de um serviço resolve por padrão para um **VIP** estável, balanceado por IPVS entre as tasks, e, com `endpoint_mode: dnsrr`, para **a lista de IPs das tasks**, sem intermediário, que é o que um balanceador externo ou um cliente inteligente precisa.

## O problema

A `loja-api` tem três tasks espalhadas por três nós, e o `loja-web` precisa chamá-la. Em um único host, a rede de usuário da aula 9 resolveria o nome. Entre hosts diferentes, uma bridge não ajuda: cada host tem a sua. E ainda restam as perguntas de produção: o IP de uma task muda a cada substituição, então o cliente não pode guardá-lo; as tasks vêm e vão durante um rolling update; e um HAProxy na frente precisa saber **quais** instâncias existem agora, não apenas um endereço mágico.

A rede overlay e os dois modos de descoberta do Swarm respondem a isso. Escolher entre eles é decidir **onde** o balanceamento acontece: no kernel do nó (VIP) ou no cliente (DNS round robin).

## Como funciona

### A rede overlay

`docker network create -d overlay --attachable loja` cria uma rede com escopo `swarm`: todos os nós a conhecem, e ela é materializada em um nó só quando uma task dele precisa dela. Cada container ganha uma interface `eth0` dentro de uma sub-rede da overlay (por exemplo `10.0.2.0/24`), e containers de nós diferentes se falam como se estivessem no mesmo switch.

Para atravessar a rede física, o pacote original (um quadro Ethernet) é encapsulado em **VXLAN**: vai dentro de um datagrama UDP para o nó de destino, na porta **4789/udp**, e é desencapsulado lá. Duas outras portas completam o quadro (aula 23): **7946 tcp e udp**, em que os nós trocam, por *gossip*, quem tem qual container, e **2377/tcp**, a gestão do cluster. Regras de firewall que bloqueiam essas portas quebram a overlay de forma silenciosa.

O encapsulamento custa **50 bytes** por pacote, e por isso a interface do container tem MTU **1450**, não 1500 (verificado: `eth0@if240 ... mtu 1450`). Se o caminho entre os nós tem um MTU menor (uma VPN, um túnel), pacotes grandes são descartados e conexões "travam" depois do handshake: o problema de MTU e MSS da trilha de redes aparece aqui de novo. A flag `--opt encrypted` liga a criptografia IPsec (ESP) do tráfego de dados, ao custo de CPU e da liberação do protocolo ESP (IP 50) entre os nós.

`--attachable` permite que containers avulsos (`docker run --network loja`) entrem na rede, o que é útil para depurar, como nos exemplos desta aula. Sem a flag, só serviços do Swarm entram. Serviços em overlays **diferentes** não se enxergam: é o isolamento por rede, o mesmo princípio do Compose, agora entre nós.

### VIP: um endereço por serviço

O padrão é `endpoint_mode: vip`. O Swarm reserva **um IP virtual por serviço, por rede**, e o DNS embutido (`127.0.0.11`, o mesmo da aula 9) resolve o nome do serviço para esse IP. O tráfego para o VIP é balanceado, **por conexão**, entre as tasks, por **IPVS** no kernel do nó de origem. As verificações em um cluster com um serviço `api` de 3 tasks:

```text
VIP        api       -> 10.0.1.2          (uma resposta)
tasks.api  tasks.api -> 10.0.1.3, 10.0.1.4, 10.0.1.5
```

As vantagens são concretas: o cliente guarda **um endereço que não muda**, mesmo quando as tasks são trocadas; não há cache de DNS com IPs antigos; e a decisão de balanceamento fica no kernel, sem nenhum processo no caminho. Os efeitos colaterais também:

- O balanceamento é **por conexão**, de camada 4. Um cliente que abre uma conexão e a reutiliza por horas (HTTP/2, gRPC, um pool de conexões com keepalive) fica preso à **mesma task**, e as demais ficam ociosas. Réplicas novas, criadas ao escalar, não recebem esse tráfego.
- Conexões TCP **ociosas** por muito tempo (o padrão do IPVS é da ordem de 15 minutos) são descartadas sem aviso. Mantenha o `keepalive` do cliente abaixo disso.
- O VIP não fala L7: não olha cabeçalho, não faz *sticky session* por cookie.

### dnsrr: a lista de IPs, sem VIP

Com `--endpoint-mode dnsrr`, o Swarm **não cria o VIP**: o DNS devolve **todos os IPs das tasks**, em ordem rotacionada a cada consulta (*round robin*). O cliente, ou o proxy, é quem escolhe.

```bash
docker network create -d overlay --attachable loja
docker service create --name api   --network loja --replicas 3 nginx:alpine
docker service create --name apirr --network loja --replicas 3 --endpoint-mode dnsrr nginx:alpine
```

Em um cluster de teste, a resolução de dentro da rede `loja` deu:

```text
api        -> 10.0.1.2                          (VIP, um endereço)
apirr      -> 10.0.1.7, 10.0.1.9, 10.0.1.8      (uma por task)
tasks.api  -> 10.0.1.4, 10.0.1.3, 10.0.1.5      (todas as tasks do api, mesmo com VIP)
```

Três regras importam. **Primeira**: `tasks.<serviço>` existe sempre, nos dois modos, e devolve as tasks; é o jeito de um cliente inteligente conhecer as instâncias de um serviço em VIP. **Segunda**: o `dnsrr` é **incompatível com a publicação em modo ingress**: `docker service create --endpoint-mode dnsrr -p 9090:80 ...` falha com `port published with ingress mode can't be used with dnsrr mode`; só `mode=host` é aceito (aula 23). **Terceira**: o `dnsrr` troca estabilidade por flexibilidade: o cliente precisa **renovar** a lista, porque as tasks mudam.

### Quando usar qual

Use **VIP** para o tráfego comum entre serviços com conexões curtas ou pools pequenos: simples e sem cache de DNS. Use **dnsrr** quando há um balanceador ou cliente que **deve** ver cada instância: um HAProxy ou Nginx na frente, um cluster com membros que se conectam por IP (um banco replicado, um broker), ou conexões longas que o VIP deixaria desbalanceadas. A ponte com o Kubernetes é a mesma de sempre: o VIP é o `ClusterIP` de um Service, e o `dnsrr` lembra o *headless service*, que devolve os IPs dos pods.

## Na prática

Um cliente Java que resolve `tasks.api` e faz o round robin por conta própria, renovando a lista de tempos em tempos para acompanhar as trocas de tasks. O relógio e o resolvedor são injetados, o que o torna testável sem rede:

```java
import java.net.InetAddress;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Function;
import java.util.function.LongSupplier;

/** Round robin no cliente sobre os IPs de tasks.<servico>, com a lista renovada a cada `ttlMs`. */
public class Tasks {
    private final String nome;
    private final Function<String, List<String>> dns;
    private final LongSupplier relogioMs;
    private final long ttlMs;
    private final AtomicInteger proximo = new AtomicInteger();
    private volatile List<String> ips = List.of();
    private volatile long expiraEm = Long.MIN_VALUE;

    Tasks(String nome, Function<String, List<String>> dns, LongSupplier relogioMs, long ttlMs) {
        this.nome = nome;
        this.dns = dns;
        this.relogioMs = relogioMs;
        this.ttlMs = ttlMs;
    }

    String escolher() {
        if (relogioMs.getAsLong() >= expiraEm) {
            ips = dns.apply(nome);
            expiraEm = relogioMs.getAsLong() + ttlMs;
        }
        List<String> atuais = ips;
        if (atuais.isEmpty()) throw new IllegalStateException("sem tasks para " + nome);
        return atuais.get(Math.floorMod(proximo.getAndIncrement(), atuais.size()));
    }

    static List<String> resolverNoDnsDoDocker(String nome) {
        try {
            List<String> out = new ArrayList<>();
            for (InetAddress a : InetAddress.getAllByName(nome)) out.add(a.getHostAddress());
            return out;
        } catch (java.net.UnknownHostException e) {
            return List.of();
        }
    }
}
```

Com respostas simuladas (primeiro três IPs, depois, passados 6 s, dois), a saída alterna `10.0.1.3`, `.4`, `.5`, `.3` e, depois da renovação, `10.0.1.3`, `.6`, `.3`, `.6`. Um detalhe específico da JVM: o `InetAddress` guarda as respostas em um **cache**, por padrão de 30 segundos (e sem prazo algum quando há um `SecurityManager`), controlado por `networkaddress.cache.ttl` em `java.security`. Em um ambiente em que as tasks mudam, reduza esse valor (por exemplo, `Security.setProperty("networkaddress.cache.ttl", "5")` na partida), ou a lista renovada devolverá os mesmos IPs velhos.

Com um proxy na frente, o HAProxy resolve o serviço pelo DNS do Docker e cria um servidor por task, sem reiniciar (um exemplo ilustrativo):

```text
resolvers docker
    nameserver dns1 127.0.0.11:53
    hold valid 5s

backend api
    balance roundrobin
    server-template api 3 tasks.api:8080 check resolvers docker init-addr libc,none
```

Para investigar, três comandos: `docker service inspect api --format '{{json .Endpoint.VirtualIPs}}'` (o VIP por rede; em `dnsrr` a lista vem vazia), `docker run --rm --network loja alpine nslookup tasks.api` (as tasks) e `docker network inspect loja` (a sub-rede e o `vxlanid`).

## Armadilhas comuns

- **Achar que o VIP balanceia requisições.** Balanceia **conexões**. Com gRPC ou HTTP/2, as chamadas de um cliente vão todas para a mesma task. Use `dnsrr` com balanceamento no cliente, ou um proxy L7.
- **Cliente Java com o cache padrão do DNS no `dnsrr`.** Depois de uma troca de tasks, ele segue para IPs que não existem mais por até 30 s. Ajuste `networkaddress.cache.ttl`.
- **Publicar porta (ingress) em um serviço `dnsrr`.** O Swarm recusa. Publique em `mode=host` ou coloque um proxy, em VIP, na frente.
- **Bloquear 4789/udp ou 7946 no firewall.** Tasks de nós diferentes não se falam, mas `docker service ls` mostra tudo `3/3`.
- **Ignorar o MTU 1450.** Pacotes grandes são descartados em caminhos de MTU menor. Diagnostique com `ping -M do -s` de dentro de um container.
- **Conexão ociosa cortada pelo IPVS.** Pools que mantêm conexões paradas por muito tempo recebem *connection reset*. Mantenha o `keepalive` de TCP abaixo do tempo de ociosidade do IPVS.
- **Confundir a rede `ingress` com a overlay da aplicação.** A `ingress` serve ao routing mesh; as suas redes devem ser overlays próprias.

## Checklist de domínio

- [ ] Você explica a overlay: VXLAN em 4789/udp, gossip em 7946, gestão em 2377, e o MTU 1450
- [ ] Você descreve o VIP (IPVS, por conexão) e o limite com conexões longas
- [ ] Você usa `tasks.<serviço>` e sabe o que o `dnsrr` devolve
- [ ] Você sabe por que `dnsrr` e a publicação ingress são incompatíveis
- [ ] Você escreve um cliente Java que renova a lista de IPs e conhece o cache do `InetAddress`
- [ ] Você compara VIP e dnsrr com o ClusterIP e o headless service do Kubernetes

## Para ir além

- [Docker Docs: redes overlay](https://docs.docker.com/engine/network/drivers/overlay/)
- [Docker Docs: usar redes overlay no Swarm](https://docs.docker.com/engine/swarm/networking/)
- [Docker Docs: portas necessárias no Swarm](https://docs.docker.com/engine/swarm/swarm-tutorial/#open-protocols-and-ports-between-the-hosts)
- [Docker Docs: service create (--endpoint-mode)](https://docs.docker.com/reference/cli/docker/service/create/)
- [Oracle: cache de DNS do InetAddress (networkaddress.cache.ttl)](https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/net/InetAddress.html)
- [RFC 7348: VXLAN](https://www.rfc-editor.org/rfc/rfc7348)
