> **Em uma frase:** o TLS do Ingress usa um Secret `kubernetes.io/tls` **no mesmo namespace**, e o **SNI** da conexão escolhe qual certificado o controller apresenta; a reescrita de caminho é uma anotação do controller (não é portável); e os erros do controller têm causa certa: **404** (nenhuma regra casou), **503** (o Service não tem endpoints prontos ou o selector está errado) e **502** (o pod recusou ou fechou a conexão).

## O problema

Uma sexta-feira, depois do deploy, o site passa a responder `503 Service Unavailable` por um minuto e meio. Na segunda, o certificado do `loja.exemplo.com` expira e o navegador mostra o alerta de "conexão não segura", porque o controller passou a apresentar o certificado de fábrica dele. No meio do mês, uma aplicação Java com `server.servlet.context-path=/` quebra ao ser publicada em `/api`, pois o Ingress manda `/api/pedidos` e a aplicação só conhece `/pedidos`.

Os três problemas são do mesmo lugar, a borda HTTP do cluster, e têm a mesma característica: o sintoma aparece no controller, mas a causa está duas ou três camadas atrás. Esta aula percorre cada um com a causa, o comando que a mostra e a correção.

## Como funciona

### TLS no Ingress

O Ingress **termina o TLS** no controller: o navegador negocia o TLS com ele, e dali para o pod o tráfego segue em HTTP puro, por padrão (aulas 18 e 19 da trilha de Redes mostram o handshake e o SNI). O certificado vem de um Secret do tipo `kubernetes.io/tls`, com exatamente duas chaves, `tls.crt` e `tls.key`:

```bash
kubectl create secret tls loja-tls --cert=tls.crt --key=tls.key
kubectl get secret loja-tls
NAME       TYPE                DATA   AGE
loja-tls   kubernetes.io/tls   2      0s
```

```yaml
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: loja-tls
spec:
  ingressClassName: traefik
  tls:
    - hosts: [loja.exemplo.com]
      secretName: loja-tls
  rules:
    - host: loja.exemplo.com
      http:
        paths:
          - {path: /secure, pathType: Prefix, backend: {service: {name: api, port: {number: 80}}}}
```

O Secret **precisa estar no mesmo namespace do Ingress**: não há referência entre namespaces aqui. O certificado precisa cobrir o host (CN ou, hoje, o SAN `DNS:loja.exemplo.com`).

Quem decide **qual** certificado apresentar é o **SNI** (*Server Name Indication*): o cliente escreve o nome do host em claro no `ClientHello`, antes de qualquer criptografia, e o controller escolhe o certificado pelo nome. No laboratório (Traefik 3.3.6), uma requisição com SNI `loja.exemplo.com` recebeu o certificado do Secret, e outra, com SNI `outro.exemplo.com`, recebeu o de fábrica:

```text
SNI loja.exemplo.com    subject: CN=loja.exemplo.com
SNI outro.exemplo.com   subject: CN=TRAEFIK DEFAULT CERT
```

Esse é o motivo do "certificado inválido" depois de um erro de configuração: se o `secretName` não existe, está em outro namespace, ou o certificado não cobre o host, o controller não falha: ele serve o certificado padrão dele (no ingress-nginx, o "Kubernetes Ingress Controller Fake Certificate"). Quando o certificado muda, o controller recarrega o Secret sozinho, sem reiniciar. Para não renovar à mão, o **cert-manager** (um add-on, não faz parte do Kubernetes) lê uma anotação do Ingress, pede o certificado a uma CA (por exemplo, Let's Encrypt, por ACME), grava o Secret e o renova antes de vencer.

O redirecionamento de HTTP para HTTPS também **não** é do Ingress: é uma anotação ou uma configuração do controller. No k3s, o Traefik atende as duas portas, e a escolha entre redirecionar ou servir nas duas é sua.

### Reescrita de caminho: anotação específica

Quando o Ingress publica `/api` mas o Service espera `/`, alguém precisa tirar o prefixo. A API Ingress **não tem** reescrita; cada controller oferece a sua, e elas não se parecem. No ingress-nginx (conforme a documentação do projeto) é uma anotação com regex e `rewrite-target`:

```yaml
metadata:
  annotations:
    nginx.ingress.kubernetes.io/use-regex: "true"
    nginx.ingress.kubernetes.io/rewrite-target: /$2
spec:
  rules:
    - http:
        paths:
          - path: /api(/|$)(.*)
            pathType: ImplementationSpecific
            backend: {service: {name: api, port: {number: 80}}}
```

No Traefik, a mesma intenção é um **objeto Middleware** (CRD do Traefik) ligado ao Ingress por uma anotação:

```yaml
apiVersion: traefik.io/v1alpha1
kind: Middleware
metadata: {name: tira-api}
spec:
  stripPrefix:
    prefixes: ["/api"]
```

Com a anotação `traefik.ingress.kubernetes.io/router.middlewares: default-tira-api@kubernetescrd` no Ingress, o laboratório mostrou o efeito. O cliente pediu `GET /api/pedidos?x=1`, e o backend (a imagem `traefik/whoami`, que ecoa a requisição) viu:

```text
GET /pedidos?x=1 HTTP/1.1
Host: reescrita.exemplo.com
```

O mesmo resultado, duas sintaxes sem nenhuma relação. Trocar de controller (ou migrar para a Gateway API, cujo HTTPRoute tem o filtro `URLRewrite`) significa **reescrever essa parte**. A alternativa sem reescrita é ensinar a aplicação sobre o prefixo: em Spring, o `server.servlet.context-path`, ou ler o cabeçalho `X-Forwarded-Prefix` que muitos controllers acrescentam.

### O que cada status significa

Os erros HTTP do controller são um diagnóstico gratuito, se você lembrar que ele escolhe o código pelo ponto onde a cadeia quebrou:

| Código | Onde quebrou | Causa mais comum |
|---|---|---|
| 404 | nenhuma regra casou | host ou caminho errado, sem `defaultBackend` |
| 503 | casou a regra, mas **não há endpoint pronto** | Service sem pods prontos, ou selector errado |
| 502 | o controller falou com o pod e a conexão falhou | `targetPort` errado, pod fechando a conexão |
| 504 | o pod não respondeu a tempo | timeout do controller menor que a resposta |

No laboratório, três situações com o mesmo controller:

```bash
curl -si -H "Host: nenhum.exemplo.net" http://localhost:18080/x   # 404 page not found
curl -si -H "Host: vazio.exemplo.com"  http://localhost:18080/    # 503 no available server
curl -si -H "Host: erro.exemplo.com"   http://localhost:18080/    # 502 Bad Gateway
```

O **503** vinha do Service `vazio`, cujo selector era `app=nada` (nenhum pod tem essa label). O primeiro sinal está no `kubectl describe ingress`, que mostra `vazio:80 ()` com os parênteses vazios; o segundo, na EndpointSlice:

```bash
kubectl get endpointslices -l kubernetes.io/service-name=vazio
NAME          ADDRESSTYPE   PORTS     ENDPOINTS   AGE
vazio-664k4   IPv4          <unset>   <unset>     24m

kubectl get pods -l app=nada
No resources found in default namespace.
```

O **502** vinha do Service `portaerrada`, que tinha endpoints, mas com `targetPort: 9999` enquanto o pod escuta na `8080`: `kubectl describe svc portaerrada` mostra `Endpoints: 10.42.0.14:9999,...`. A conexão é recusada, e o controller devolve `Bad Gateway`. A diferença para o 503 é precisa: no 503 a lista de endpoints está **vazia**; no 502 ela tem endereços, mas **nenhum aceita a conexão**.

Um detalhe do k3s: o Traefik foi iniciado com `allowEmptyServices=true`, por isso o Service sem endpoints dá **503**. Sem essa opção (o padrão do Traefik) o mesmo caso daria **404**, porque a rota nem seria criada. Outro motivo para conferir o comportamento do seu controller. O ingress-nginx, para um Service sem endpoints, devolve o 503 dele.

A cadeia completa de diagnóstico é curta: `kubectl describe ingress` (o Service e os IPs de pod foram encontrados?), `kubectl get endpointslices` (existem endpoints **prontos**?), `kubectl get pods --show-labels` (o selector bate com as labels?), `kubectl describe pod` (a readiness está falhando? aula 16) e `kubectl describe svc` (o `targetPort` é o que o container escuta?).

### Um cliente Java que entende os códigos

Um cliente que fala com a aplicação através do Ingress deve repetir só o que é seguro: o 503 (ainda não há endpoint pronto) vale uma repetição com espera crescente; o 502 só para métodos idempotentes; o 404 nunca. O programa abaixo sobe um servidor local que responde 503 duas vezes (como um Service cujos pods ainda não ficaram prontos) e depois 200:

```java
import com.sun.net.httpserver.HttpServer;
import java.net.InetSocketAddress;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.concurrent.atomic.AtomicInteger;

public class ClienteComRetry {
    /** O que um 5xx do Ingress costuma significar, e se vale tentar de novo. */
    static String diagnostico(int status) {
        return switch (status) {
            case 404 -> "nenhuma regra casou (host/path) e não há defaultBackend: não adianta repetir";
            case 502 -> "o controller falou com o pod, mas a conexão foi recusada ou fechada: repetir se for idempotente";
            case 503 -> "o Service não tem endpoints prontos (ou o selector está errado): repetir com espera";
            case 504 -> "o pod não respondeu dentro do timeout do controller: cuidado com repetir";
            default -> "sem diagnóstico específico";
        };
    }

    static boolean vale(int status, String metodo) {
        boolean idempotente = metodo.equals("GET") || metodo.equals("HEAD") || metodo.equals("PUT") || metodo.equals("DELETE");
        return status == 503 || (status == 502 && idempotente);
    }

    static int chamar(HttpClient http, URI uri, int tentativas) throws Exception {
        long espera = 100;
        for (int i = 1; ; i++) {
            HttpRequest req = HttpRequest.newBuilder(uri).timeout(Duration.ofSeconds(2)).GET().build();
            int status = http.send(req, HttpResponse.BodyHandlers.discarding()).statusCode();
            System.out.printf("tentativa %d: HTTP %d  (%s)%n", i, status, diagnostico(status));
            if (status < 500 || !vale(status, "GET") || i == tentativas) return status;
            Thread.sleep(espera);
            espera *= 2;
        }
    }

    public static void main(String[] args) throws Exception {
        AtomicInteger n = new AtomicInteger();
        HttpServer srv = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        srv.createContext("/", ex -> {
            // simula um Service sem endpoints nas duas primeiras chamadas (readiness ainda falhando)
            int codigo = n.incrementAndGet() <= 2 ? 503 : 200;
            ex.sendResponseHeaders(codigo, -1);
            ex.close();
        });
        srv.start();
        try {
            URI uri = URI.create("http://127.0.0.1:" + srv.getAddress().getPort() + "/api/pedidos");
            System.out.println("resultado final: HTTP " + chamar(HttpClient.newHttpClient(), uri, 5));
        } finally {
            srv.stop(0);
        }
    }
}
```

A saída mostra duas tentativas com `HTTP 503` e a terceira com `HTTP 200`. O `504` fica fora da repetição de propósito: o pod pode ter **concluído** o trabalho depois do timeout, e repetir uma escrita duplica o efeito (a aula 20 mostra o cuidado com o retry idempotente).

## Na prática

Duas rotinas evitam a maior parte dos incidentes desta aula. A primeira é **alinhar a readiness com o Ingress**. O 503 do deploy da sexta-feira acontece quando o pod novo entra na lista de endpoints antes de estar pronto, ou quando o antigo sai antes de o novo assumir. Com `readinessProbe` honesta (aula 16), `maxUnavailable: 0` (aula 14) e `preStop` (aula 12), a lista de endpoints do controller nunca fica vazia durante o rollout.

A segunda é **monitorar a validade dos certificados**. Se você usa o cert-manager, alerte sobre o `Certificate` que não está `Ready` e sobre o vencimento próximo; se usa um certificado manual, o Secret expirado é um incidente marcado no calendário. Um bom teste é o `curl` com `--resolve host:443:IP` e `-v`, que mostra o `subject` e a data de `expire` sem depender do DNS.

Para a reescrita, prefira **não precisar dela**: uma aplicação servida na raiz de um host próprio (`api.exemplo.com`) dispensa o prefixo. Quando o prefixo for inevitável, isole a anotação em um único Ingress e anote o controller exigido.

## Armadilhas comuns

- **Secret TLS em outro namespace.** O controller não o encontra e serve o certificado de fábrica, sem nenhum erro no Ingress. Crie o Secret no namespace do Ingress.
- **Certificado que não cobre o host.** Hoje os clientes exigem o SAN; só o CN não basta. Confira com `openssl x509 -text`.
- **Esquecer a cadeia intermediária.** O `tls.crt` precisa trazer o certificado do servidor seguido dos intermediários, ou os clientes que não os têm em cache recusam a conexão.
- **Tratar 503 e 502 como a mesma coisa.** São causas diferentes: lista de endpoints vazia contra endereços que recusam. Olhe a EndpointSlice antes de mexer em qualquer outra coisa.
- **`targetPort` por nome que não existe.** Se o Service aponta para a porta nomeada `http` e o container a chama `web`, o Service fica sem endpoints.
- **Reescrita por anotação sem teste.** Uma regex de `rewrite-target` com um grupo a mais manda a aplicação para `//pedidos`. Confira com um backend que ecoa a requisição.
- **Repetir 504 em operação não idempotente.** O pod pode ter concluído a escrita.
- **Achar que o tráfego até o pod é criptografado.** O TLS termina no controller; para criptografar até o pod, é preciso uma configuração específica do controller ou um service mesh.

## Checklist de domínio

- [ ] Você cria um Secret `kubernetes.io/tls` e o liga ao Ingress com `tls.hosts` e `secretName`
- [ ] Você explica como o SNI escolhe o certificado e por que um erro cai no certificado de fábrica
- [ ] Você sabe que a reescrita é anotação do controller e compara ingress-nginx com Traefik
- [ ] Você diferencia 404, 503, 502 e 504 e diz o primeiro comando de cada diagnóstico
- [ ] Você explica por que o `describe ingress` com `()` aponta para um Service sem endpoints
- [ ] Você escreve um cliente Java que repete só o que é seguro

## Para ir além

- [Kubernetes: Ingress, TLS](https://kubernetes.io/docs/concepts/services-networking/ingress/#tls)
- [Kubernetes: Secrets do tipo TLS](https://kubernetes.io/docs/concepts/configuration/secret/#tls-secrets)
- [cert-manager: Ingress](https://cert-manager.io/docs/usage/ingress/)
- [Traefik: middleware StripPrefix](https://doc.traefik.io/traefik/middlewares/http/stripprefix/)
