> **Em uma frase:** nem todo Service é um IP virtual com proxy: o **headless** (`clusterIP: None`) entrega ao DNS os **IPs dos pods** e deixa o cliente escolher; o **ExternalName** é só um **CNAME**, sem proxy e sem portas; e as **traffic policies** (`externalTrafficPolicy`, `internalTrafficPolicy`) e o `trafficDistribution` decidem **para quais endpoints** o tráfego pode ir, trocando balanceamento uniforme por preservação do IP de origem, menos saltos ou proximidade.

## O problema

Um cliente de banco com réplicas precisa falar com o primário, e só com ele. Um cliente gRPC precisa saber todos os pods para balancear por requisição. Uma aplicação precisa chamar uma API que ainda mora fora do cluster, mas o nome interno precisa ficar estável para a migração futura. E o time de segurança quer ver o **IP real do cliente** nos logs, mas todos aparecem como o IP de um node. Um Service comum (ClusterIP) não resolve nenhum desses casos, porque esconde os pods atrás de um IP virtual e reescreve a origem.

A aula 24 da trilha Docker mostrou a mesma escolha no Swarm: o **VIP** (um endereço, o balanceamento no kernel) contra o **`dnsrr`** (a lista de IPs, a escolha no cliente). No Kubernetes, o VIP é o **ClusterIP**, e o `dnsrr` é o **Service headless**. Esta aula cobre os dois, o ExternalName e as políticas de tráfego.

## Como funciona

### Headless: a lista de IPs no DNS

Com `clusterIP: None`, o Service não recebe IP virtual, e o kube-proxy não programa nenhuma regra para ele. O DNS passa a devolver **um registro A por pod pronto**. No laboratório (k3s 1.34), o mesmo conjunto de três pods por trás de dois Services:

```text
nslookup api.default.svc.cluster.local         (ClusterIP)
Name:   api.default.svc.cluster.local
Address: 10.43.12.235

nslookup api-h.default.svc.cluster.local       (headless)
Name:   api-h.default.svc.cluster.local
Address: 10.42.3.24
Name:   api-h.default.svc.cluster.local
Address: 10.42.2.32
Name:   api-h.default.svc.cluster.local
Address: 10.42.1.24
```

```yaml
apiVersion: v1
kind: Service
metadata:
  name: api-h
spec:
  clusterIP: None
  selector:
    app: api
  ports:
    - port: 80
      targetPort: 8080
```

Os endpoints seguem o mesmo mecanismo (EndpointSlices, só os prontos), mas **não há proxy**: a conexão vai direto ao IP do pod, sem DNAT e sem conntrack do Service. As consequências:

| | ClusterIP | Headless |
|---|---|---|
| O que o DNS devolve | Um IP virtual | Os IPs dos pods (um A por pod) |
| Quem escolhe o pod | O kube-proxy, por conexão | O cliente |
| Se o pod muda | O IP do Service não muda | O cliente precisa **renovar** a lista |
| Uso típico | Serviços stateless | StatefulSets (`db-0.db`), gRPC com balanceamento no cliente, descoberta de pares |

Um Service headless **com** `selector` gera EndpointSlices e registros DNS por pod. Para um StatefulSet, o headless também cria o nome estável de cada pod (`db-0.db.ns.svc.cluster.local`, aula 18). E o campo `publishNotReadyAddresses: true` inclui no DNS os pods **ainda não prontos**, para a descoberta de pares em clusters que se formam durante a subida (o cluster de banco que precisa se enxergar antes de ficar pronto). Um Service headless **sem** selector não gera endpoints: você os grava à mão.

O cliente precisa **re-resolver**. O JDK guarda respostas de DNS em cache (30 s por padrão, sem `SecurityManager`; ajuste com `networkaddress.cache.ttl`), e uma lista antiga aponta para pods que já saíram. O resolvedor abaixo guarda os membros por um TTL local, ordena os IPs e faz **round robin no cliente**, o que o kube-proxy faria no lugar:

```java
import java.net.InetAddress;
import java.net.UnknownHostException;
import java.net.URI;
import java.net.http.HttpRequest;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;

public class ResolvedorHeadless {
    private final String servico;
    private final long ttlMs;
    private volatile List<InetAddress> membros = List.of();
    private volatile long resolvidoEm;
    private final AtomicInteger proximo = new AtomicInteger();

    ResolvedorHeadless(String servico, long ttlMs) {
        this.servico = servico;
        this.ttlMs = ttlMs;
    }

    /** Re-resolve o nome quando o TTL local vence: pods entram e saem, a lista muda. */
    List<InetAddress> membros() throws UnknownHostException {
        if (System.currentTimeMillis() - resolvidoEm > ttlMs || membros.isEmpty()) {
            List<InetAddress> novos = new ArrayList<>(Arrays.asList(InetAddress.getAllByName(servico)));
            novos.sort((a, b) -> a.getHostAddress().compareTo(b.getHostAddress()));
            membros = novos;
            resolvidoEm = System.currentTimeMillis();
        }
        return membros;
    }

    /** Round robin no cliente: é o que o kube-proxy faria, mas aqui a escolha é da aplicação. */
    InetAddress escolher() throws UnknownHostException {
        List<InetAddress> m = membros();
        return m.get(Math.floorMod(proximo.getAndIncrement(), m.size()));
    }

    public static void main(String[] args) throws Exception {
        ResolvedorHeadless r = new ResolvedorHeadless(args.length > 0 ? args[0] : "localhost", 5_000);
        System.out.println("membros: " + r.membros());
        for (int i = 0; i < 4; i++) System.out.println("conexão " + i + " -> " + r.escolher());

        // um detalhe: o HttpClient do JDK não deixa você trocar o Host por padrão
        try {
            HttpRequest.newBuilder(URI.create("http://127.0.0.1:1/")).header("Host", "example.com");
        } catch (IllegalArgumentException e) {
            System.out.println("Host é cabeçalho restrito: " + e.getMessage());
        }
    }
}
```

No cluster, `new ResolvedorHeadless("api-h.default.svc.cluster.local", 5_000)` devolveria os três IPs; localmente, o programa usa `localhost` e alterna entre `127.0.0.1` e `::1`. A última linha antecipa o próximo assunto: o `HttpClient` recusa `Host` com `restricted header name: "Host"`.

### ExternalName: só um CNAME

Um Service `ExternalName` não tem selector, nem IP, nem porta, nem endpoint: o DNS do cluster devolve um **CNAME** para o nome externo. Com `externalName: example.com`:

```text
nslookup ext.default.svc.cluster.local
ext.default.svc.cluster.local   canonical name = example.com
Name:   example.com
Address: 104.20.23.154
```

Isso dá um **nome interno estável** para algo de fora (um banco gerenciado, uma API de terceiros), e a migração para dentro do cluster depois troca só o Service. Os limites são o que pega as pessoas:

- **Não há proxy**: o kube-proxy não participa, e o tráfego sai do pod direto para o destino. Sem balanceamento, sem health check, sem `port` ou `targetPort`.
- **O cabeçalho Host e o SNI continuam sendo o nome do Service.** No laboratório, `curl http://ext/` respondeu `403` (o servidor recebeu `Host: ext`), e com `-H "Host: example.com"` respondeu `200`. Com HTTPS é pior: o certificado é de `example.com`, e o cliente conecta e valida por `ext`, então a verificação falha. A solução é a aplicação usar o **nome real** na URL ou no SNI, o que mostra que `ExternalName` funciona melhor para protocolos que não olham o nome (um banco, por exemplo, com certificado emitido para o nome externo).
- **Em Java, o `HttpClient` não deixa você trocar o `Host`** (cabeçalho restrito, como visto acima), o que obriga a usar o nome real na URL.
- **Só nomes DNS**, não IPs.

### externalTrafficPolicy: Cluster ou Local

Quando o tráfego entra pelo `NodePort` ou `LoadBalancer`, o `externalTrafficPolicy` define o que o kube-proxy faz com ele:

| | `Cluster` (padrão) | `Local` |
|---|---|---|
| Quais endpoints | Qualquer pod do cluster | Só pods **no mesmo node** que recebeu o tráfego |
| IP de origem | **Perdido** (SNAT para o IP do node) | **Preservado** |
| Saltos | Pode haver um segundo salto, node a node | Nenhum |
| Se o node não tem pod | Encaminha para outro node | O tráfego é **descartado** |

No laboratório, um `NodePort` de um Service com três pods (nos nodes 2, 3 e 4), consultado por um cliente de fora de IP `172.27.0.6`:

```text
externalTrafficPolicy: Cluster
node-1: Hostname: api-84b957d8b8-6f4wh   RemoteAddr: 10.42.0.0:25117
node-2: Hostname: api-84b957d8b8-mmf7m   RemoteAddr: 10.42.1.0:18633

externalTrafficPolicy: Local
node-1: (sem resposta, o node não tem pod)
node-2: Hostname: api-84b957d8b8-6f4wh   RemoteAddr: 172.27.0.6:53914
node-3: Hostname: api-84b957d8b8-8v6pw   RemoteAddr: 172.27.0.6:43470
```

Com `Cluster`, o pod viu o IP do **node** (`10.42.0.0`, `10.42.1.0`), e o cliente real sumiu. Com `Local`, o pod viu `172.27.0.6`, o cliente de verdade, e o node 1, sem pod local, **não respondeu**. Um Service `LoadBalancer` com `Local` ganha um `healthCheckNodePort` (no teste, `32300`): o balanceador externo consulta essa porta em cada node e **só envia tráfego aos que têm pod pronto**. É o que torna o `Local` usável: nodes sem pod ficam fora do balanceador. O Ingress controller costuma aparecer com o IP do node nos logs justamente por trás de um Service `Cluster`.

O custo é a **distribuição desigual**: o balanceador divide **por node**, não por pod. Com dois pods no node A e um no node B, cada pod do A recebe 25% e o do B recebe 50%. Use `Local` com `topologySpreadConstraints` para espalhar os pods uniformemente, ou aceite o desbalanceamento.

### internalTrafficPolicy e proximidade

O `internalTrafficPolicy: Local` (estável desde a 1.26) faz o mesmo para o tráfego **de dentro do cluster**: o ClusterIP só encaminha para endpoints do **mesmo node** do cliente. No laboratório, um pod no node-4 chamando o Service com a política `Local` falou **só com o pod do node-4** (6 de 6 conexões); sem endpoint local, a conexão é descartada. É o padrão para falar com o agente do node (um DaemonSet da aula 17: coletor de logs, cache local) sem sair da máquina.

Quando se quer só uma **preferência**, e não uma regra rígida, o campo `trafficDistribution` expressa isso: ele sugere ao kube-proxy que prefira endpoints "próximos", e **ainda usa os distantes se não houver outro**. Nas versões atuais, os valores são `PreferSameZone` e `PreferSameNode`; o `PreferClose` é um alias descontinuado de `PreferSameZone` (o campo existe desde a 1.30). Ajuda a reduzir latência e custo de tráfego entre zonas de disponibilidade, sem o risco de descartar conexões que o `Local` traria. Cuidado: se uma zona tem poucos pods, eles recebem toda a carga da zona.

## Na prática

Escolha do tipo de descoberta: ClusterIP quando o cliente é simples e as conexões são curtas; headless quando o cliente balanceia (gRPC), quando a identidade do pod importa (StatefulSet) ou quando o proxy atrapalha; ExternalName só como apelido para algo fora do cluster, com atenção ao nome no TLS. Para o IP de origem, `externalTrafficPolicy: Local` (ou o protocolo PROXY entre balanceador e Ingress) em vez de gambiarra nos logs. Para latência, comece pelo `trafficDistribution` e use `Local` só quando precisar da garantia.

## Armadilhas comuns

- **Cache de DNS no cliente.** A lista de IPs do headless fica velha: configure `networkaddress.cache.ttl` e re-resolva periodicamente.
- **Supor que `ExternalName` faz proxy.** Ele é só CNAME: o `Host` e o SNI seguem o nome interno, e o TLS costuma quebrar.
- **`Local` sem espalhar os pods.** Os nodes sem pod descartam o tráfego, e a carga fica desbalanceada.
- **Esquecer que o `Local` só funciona bem com health check.** Sem o `healthCheckNodePort` no balanceador, parte das conexões cai em nodes sem pod.
- **Contar com o IP de origem atrás de `Cluster`.** O pod vê o IP do node; os logs mostram o mesmo endereço para todos.
- **Headless sem `selector` esperando endpoints.** Nada é gerado: é preciso criar os EndpointSlices.
- **Confundir `trafficDistribution` (preferência) com `Local` (regra).** Um se adapta, o outro descarta.

## Checklist de domínio

- [ ] Você explica a diferença entre ClusterIP e headless, incluindo quem escolhe o pod e o que o DNS devolve
- [ ] Você relaciona ClusterIP e headless com o VIP e o `dnsrr` do Swarm
- [ ] Você descreve o que o ExternalName faz e por que o `Host` e o TLS dão problema
- [ ] Você compara `externalTrafficPolicy` Cluster e Local (IP de origem, saltos, health check e desbalanceamento)
- [ ] Você usa `internalTrafficPolicy: Local` e `trafficDistribution` para evitar saltos e diz a diferença entre os dois
- [ ] Você escreve um cliente Java que re-resolve um Service headless

## Para ir além

- [Kubernetes: Service, headless e ExternalName](https://kubernetes.io/docs/concepts/services-networking/service/#headless-services)
- [Kubernetes: políticas de tráfego de Service](https://kubernetes.io/docs/concepts/services-networking/service-traffic-policy/)
- [Kubernetes: preservar o IP de origem](https://kubernetes.io/docs/tutorials/services/source-ip/)
- [Kubernetes: DNS de Services e pods](https://kubernetes.io/docs/concepts/services-networking/dns-pod-service/)
