> **Em uma frase:** um **Service** é um nome DNS e um IP virtual estáveis na frente de um conjunto de pods que muda o tempo todo; os pods são escolhidos por **labels**, só os **prontos** entram na lista de **EndpointSlices**, e os quatro tipos (`ClusterIP`, `NodePort`, `LoadBalancer`, `ExternalName`) diferem em **quem consegue alcançá-lo**: o `NodePort` é um `ClusterIP` mais uma porta em cada node, e o `LoadBalancer` é um `NodePort` mais um balanceador externo.

## O problema

Um pod `web` precisa chamar a `api`. A API tem três réplicas, e cada pod tem um IP que o cluster escolheu na hora em que o pod nasceu. Guardar esse IP na configuração funciona até o primeiro deploy: o pod é substituído, o IP muda, e o `web` continua batendo em um endereço que não existe mais. Um rolling update troca todos os IPs em minutos; um autoscaler cria e apaga pods o dia inteiro.

O Service resolve isso separando **identidade** de **instância**. A identidade é um nome (`api`) e um IP virtual (o `ClusterIP`); as instâncias são os pods que, naquele momento, carregam as labels certas e estão prontos. Cada Service tem o seu próprio jeito de falhar (selector que não casa, `targetPort` errado, readiness que nunca passa), e dominar a cadeia **Service, EndpointSlice, kube-proxy** é metade do trabalho de diagnosticar rede em Kubernetes.

## Como funciona

### Selector, EndpointSlice e readiness

Um Service tem um `selector` (um mapa de labels) e uma lista de portas. O **controller de EndpointSlice** observa os pods do namespace, guarda os que casam com o selector e grava o resultado em objetos **EndpointSlice**. Cada slice guarda no máximo **100 endpoints** por padrão (ajustável até 1.000), e cada endpoint carrega três condições: `ready`, `serving` e `terminating`. Em um cluster de teste (k3s 1.34), o Service `api` de três réplicas produziu:

```text
kubectl get svc api
NAME   TYPE        CLUSTER-IP     EXTERNAL-IP   PORT(S)   AGE
api    ClusterIP   10.43.12.235   <none>        80/TCP    7s

kubectl get endpointslices -l kubernetes.io/service-name=api
NAME        ADDRESSTYPE   PORTS   ENDPOINTS                          AGE
api-l6tmx   IPv4          8080    10.42.2.32,10.42.1.23,10.42.3.24   8s
```

O objeto antigo, `Endpoints`, ainda existe e o `kubectl get endpoints` ainda funciona, mas está **descontinuado desde a 1.33** (o comando imprime o aviso `v1 Endpoints is deprecated in v1.33+; use discovery.k8s.io/v1 EndpointSlice`): ele não suporta dual-stack e trunca a lista em 1.000 endpoints.

A **readiness** manda na lista. Com a probe de um dos pods falhando (a imagem de teste aceita `POST /health` com o código desejado), o pod ficou `0/1` e o endpoint ganhou `ready=false`:

```text
10.42.2.32 ready=true
10.42.3.24 ready=true
10.42.1.24 ready=false
```

Seis segundos depois de a probe voltar a passar, o pod estava de volta. O pod **continua vivo**: ele só sai da distribuição. É o mecanismo que protege o deploy (aula 14) e o desligamento (aula 12).

### O ClusterIP é virtual

O `10.43.12.235` não está em nenhuma interface de rede: nenhum processo escuta nele. Quem dá sentido ao endereço é o `kube-proxy`, que programa regras no kernel de **cada node** (aula 21). Duas consequências práticas:

- **Só as portas do Service funcionam.** `curl http://10.43.12.235:80/` respondeu `200`; na porta 81, a conexão ficou pendurada até o timeout (`000`). A documentação também diz que o ClusterIP não responde a `ping`, porque não existe um host por trás dele. Atenção ao testar: no laboratório (Docker Desktop), o `ping` respondeu **até para um IP não alocado** (`10.43.200.200`), por causa da rede do ambiente. Teste a porta com `curl` ou `nc`, não com `ping`.
- **O IP vem de uma faixa reservada.** No kubeadm, o padrão é `10.96.0.0/12`; no k3s, `10.43.0.0/16` (por isso este texto mostra `10.43.x.x`, e a cena da aula, `10.96.x.x`).

O DNS do cluster (CoreDNS, aula 33) cria o registro `api.default.svc.cluster.local`, que respondeu o ClusterIP: `Name: api.default.svc.cluster.local  Address: 10.43.12.235`. Dentro do mesmo namespace, o nome curto `api` basta. De outro namespace, use `api.default` ou o FQDN.

### port, targetPort e nodePort

```yaml
apiVersion: v1
kind: Service
metadata:
  name: api
spec:
  selector:
    app: api
  ports:
    - name: http
      port: 80            # a porta do Service (do ClusterIP)
      targetPort: http    # a porta do container (número ou nome)
```

`port` é onde o Service escuta; `targetPort` é a porta do container que recebe o tráfego (se omitido, é igual a `port`, a causa clássica de "conexão recusada"). Usar **porta nomeada** (`ports: [{name: http, containerPort: 8080}]` no pod, `targetPort: http` no Service) mantém os dois objetos sincronizados quando a porta muda. O `nodePort` só existe nos tipos `NodePort` e `LoadBalancer`.

### Os quatro tipos

| Tipo | Quem alcança | O que cria |
|---|---|---|
| `ClusterIP` | Só o cluster | Um IP virtual e o nome DNS |
| `NodePort` | Quem chega a um node | O ClusterIP **mais** uma porta (padrão `30000-32767`) aberta **em todos os nodes** |
| `LoadBalancer` | A internet (ou a rede externa) | O NodePort **mais** um balanceador externo que aponta para os nodes |
| `ExternalName` | Só o cluster | Um registro `CNAME`; sem IP, sem proxy (aula 22) |

O NodePort é uma regra em cada node: `http://IP-de-qualquer-node:30080` chega ao Service, mesmo que nenhum pod esteja naquele node. Com um NodePort fixo em `30080`, o teste a partir de outra máquina respondeu com um pod qualquer das três réplicas. Em produção ele raramente aparece sozinho, porque expõe uma porta alta em toda a frota.

O **LoadBalancer** é o tipo que **depende do ambiente**. Em uma nuvem, o controller do provedor (cloud-controller-manager) cria um balanceador (ELB, Cloud Load Balancing...), grava o IP ou o DNS dele em `status.loadBalancer` e aponta o balanceador para o NodePort dos nodes. No laboratório, o resultado foi outro, porque o k3s traz o seu próprio **ServiceLB** (o antigo klipper-lb):

```text
kubectl get svc api-lb
NAME     TYPE           CLUSTER-IP      EXTERNAL-IP                                   PORT(S)          AGE
api-lb   LoadBalancer   10.43.178.31    172.27.0.2,172.27.0.3,172.27.0.4,172.27.0.5   8081:32680/TCP   11s
```

O k3s criou um **DaemonSet** (`svclb-api-lb-...`, um pod por node, como na aula 17) cujos pods escutam a porta `8081` do host e repassam ao Service, e o `EXTERNAL-IP` é a lista de IPs dos nodes. Em um cluster na nuvem, o mesmo manifesto teria **um** IP público e custaria dinheiro por Service. Resumindo o que é de quem:

| Genérico (qualquer cluster) | Específico do k3s |
|---|---|
| O Service, o selector, os EndpointSlices, o ClusterIP e o NodePort | O ServiceLB (DaemonSet `svclb-*`) que implementa o `LoadBalancer` |
| `LoadBalancer` = NodePort + balanceador externo | O `EXTERNAL-IP` ser a lista de IPs dos nodes |
| O Ingress como objeto | O Traefik instalado por padrão como controller; a faixa `10.43.0.0/16` |

### Ingress: roteamento HTTP na borda

Um LoadBalancer por Service não escala: dez serviços HTTP, dez IPs públicos. O **Ingress** é um objeto que descreve regras de **host e caminho**, e quem as executa é um **ingress controller**, um proxy L7 que roda no cluster (NGINX, Traefik, HAProxy, e controllers de nuvem). O Ingress sem controller não faz nada. No laboratório, o Traefik do k3s assumiu um Ingress com duas regras:

```yaml
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: loja
spec:
  rules:
    - host: loja.local
      http:
        paths:
          - {path: /api, pathType: Prefix, backend: {service: {name: api, port: {number: 80}}}}
          - {path: /, pathType: Prefix, backend: {service: {name: web, port: {number: 80}}}}
```

```text
kubectl get ingress
NAME   CLASS     HOSTS        ADDRESS                                       PORTS   AGE
loja   traefik   loja.local   172.27.0.2,172.27.0.3,172.27.0.4,172.27.0.5   80      5s
```

Um `curl -H "Host: loja.local" http://node-3/api` chegou à API (a resposta do pod mostrou `X-Forwarded-Host: loja.local`), e o mesmo host na raiz chegou ao `web`. O controller conversa **direto com os pods** (usa os EndpointSlices do Service, não o ClusterIP). Os detalhes (hosts, TLS, rewrite, Gateway API) são o assunto do módulo 7.

### Chamando um Service de uma aplicação Java

A aplicação chama o nome do Service como qualquer host. O que importa é o que ela faz quando a chamada falha: durante um deploy, um endpoint pode sair da lista segundos depois de uma conexão ser aberta. O cliente abaixo tem timeout de conexão, timeout por requisição e **retry com backoff e jitter**, só para chamadas **idempotentes** (`GET`) e só para erros que repetir pode resolver (`502`, `503`, `504` e falhas de conexão):

```java
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.concurrent.ThreadLocalRandom;
import java.util.concurrent.atomic.AtomicInteger;

public class ChamadaAoService {
    private static final HttpClient CLIENTE = HttpClient.newBuilder()
            .connectTimeout(Duration.ofSeconds(1)) // sem isso, um endpoint morto pendura a thread
            .build();

    /** GET idempotente com retry: repete em erro de conexão e em 502/503/504, com backoff exponencial e jitter. */
    static String buscar(URI uri, int tentativas) throws IOException, InterruptedException {
        IOException ultimo = null;
        for (int i = 0; i < tentativas; i++) {
            try {
                HttpRequest req = HttpRequest.newBuilder(uri).timeout(Duration.ofSeconds(2)).GET().build();
                HttpResponse<String> r = CLIENTE.send(req, HttpResponse.BodyHandlers.ofString());
                int codigo = r.statusCode();
                if (codigo != 502 && codigo != 503 && codigo != 504) {
                    return r.body(); // 2xx, 3xx, 4xx e 500: repetir não ajuda
                }
                ultimo = new IOException("HTTP " + codigo);
            } catch (IOException e) { // connection refused, reset, timeout: o pod pode ter saído do ar
                ultimo = e;
            }
            long base = 100L << i; // 100 ms, 200 ms, 400 ms...
            Thread.sleep(base / 2 + ThreadLocalRandom.current().nextLong(base / 2 + 1));
        }
        throw ultimo;
    }

    public static void main(String[] args) throws Exception {
        AtomicInteger chamadas = new AtomicInteger();
        HttpServer srv = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        srv.createContext("/", t -> { // os dois primeiros acessos falham, como um pod que ainda não está pronto
            int n = chamadas.incrementAndGet();
            byte[] corpo = (n <= 2 ? "indisponivel" : "ok na tentativa " + n).getBytes();
            t.sendResponseHeaders(n <= 2 ? 503 : 200, corpo.length);
            t.getResponseBody().write(corpo);
            t.close();
        });
        srv.start();
        URI uri = URI.create("http://127.0.0.1:" + srv.getAddress().getPort() + "/pedidos");
        System.out.println(buscar(uri, 4));
        srv.stop(0);
    }
}
```

A saída é `ok na tentativa 3`. No cluster, o `URI` seria `http://api/pedidos` (ou `http://api.default.svc.cluster.local/pedidos`). Repare no `HttpClient` estático: ele **reaproveita conexões** (keep-alive), e uma conexão aberta continua indo para o **mesmo pod** enquanto durar (aula 21). Retry sem idempotência é perigoso: repetir um `POST /pagamentos` pode cobrar duas vezes.

## Na prática

Diagnostique de baixo para cima, sempre na mesma ordem: o pod está pronto (`kubectl get pods`)? O Service tem endpoints (`kubectl get endpointslices -l kubernetes.io/service-name=api`)? O nome resolve (`nslookup` dentro de um pod)? A porta responde de dentro do cluster (`curl http://api:80`)? Só depois olhe o NodePort, o LoadBalancer e o Ingress. O comando `kubectl port-forward svc/api 8080:80` testa Service e pod pulando as camadas de fora.

Para escolher o tipo: `ClusterIP` para tudo que é interno; `LoadBalancer` para um ou dois serviços que precisam de IP próprio (TCP que não é HTTP, por exemplo); Ingress (ou Gateway API) para HTTP; `NodePort` só para depuração ou quando o balanceador externo é seu e aponta para os nodes.

## Armadilhas comuns

- **Selector que não casa.** `app: pedidos` no Service contra `app.kubernetes.io/name: pedidos` no pod: o Service existe e não tem endpoints. Compare com `kubectl get pods --show-labels`.
- **`targetPort` esquecido ou errado.** Os endpoints existem, mas a conexão é recusada: o tráfego vai para a porta do Service, não para a do container.
- **Testar o ClusterIP com `ping`.** Ele não responde; teste a porta do Service. E no laboratório o `ping` pode responder por engano.
- **Readiness ausente.** Sem a probe, um pod `Running` que ainda não aceita conexões já recebe tráfego (aula 16).
- **Um LoadBalancer por Service.** Cada um é um IP público e uma conta no provedor. Agrupe HTTP atrás de um Ingress.
- **Supor que o LoadBalancer do laboratório é o da nuvem.** O ServiceLB do k3s coloca o IP dos nodes no `EXTERNAL-IP`; na nuvem, o IP vem do provedor e leva minutos para aparecer.
- **Variáveis de ambiente de Service como descoberta.** `API_SERVICE_HOST` só existe para Services criados **antes** do pod; use o DNS.

## Checklist de domínio

- [ ] Você explica como o Service escolhe os pods (selector, EndpointSlice) e por que só os prontos recebem tráfego
- [ ] Você diferencia `port`, `targetPort` e `nodePort`, e sabe a faixa padrão do NodePort
- [ ] Você descreve a relação ClusterIP, NodePort e LoadBalancer, e o que no `LoadBalancer` é do provedor
- [ ] Você separa o que é genérico do que é específico do k3s (ServiceLB, Traefik, faixa de IPs)
- [ ] Você diagnostica um Service sem endpoints partindo dos pods e das labels
- [ ] Você escreve um cliente Java com timeouts e retry idempotente para chamar um Service

## Para ir além

- [Kubernetes: Service](https://kubernetes.io/docs/concepts/services-networking/service/)
- [Kubernetes: EndpointSlices](https://kubernetes.io/docs/concepts/services-networking/endpoint-slices/)
- [Kubernetes: Ingress](https://kubernetes.io/docs/concepts/services-networking/ingress/)
- [Kubernetes: depurar Services](https://kubernetes.io/docs/tasks/debug/debug-application/debug-service/)
- [K3s: ServiceLB](https://docs.k3s.io/networking/networking-services)
