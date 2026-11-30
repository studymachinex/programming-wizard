> **Em uma frase:** a **Gateway API** é o sucessor do Ingress: separa o papel de quem fornece a infraestrutura (**GatewayClass**), de quem opera a plataforma (**Gateway**, com as portas, os hosts e o TLS) e dos times de aplicação (**HTTPRoute**, com as regras), e traz no próprio contrato o que o Ingress deixava para anotações: peso entre backends, match por cabeçalho e método, reescrita, redirecionamento e referências entre namespaces controladas por **ReferenceGrant**.

## O problema

O Ingress (aulas 24 e 25) resolve o caso simples, mas esbarra em três limites. O **primeiro** é a mistura de papéis: no mesmo objeto, o time da aplicação escolhe o host, o certificado e as regras de caminho, e a plataforma não tem como dizer "esses hosts são seus, esses são do time de pagamentos" sem convenção. O **segundo** é a falta de expressividade: peso, canário por cabeçalho, reescrita e timeouts não existem na API, e viram anotações que mudam de controller para controller. O **terceiro** é o isolamento: um Ingress só enxerga Services do próprio namespace, e não há modelo para compartilhar um balanceador entre times com regras de quem pode anexar o quê.

A aula 23 terminou com uma tabela de necessidades que o canário só com Services não atende (peso fino, cabeçalho, mirror). A Gateway API foi desenhada para elas. O projeto é mantido pelo SIG Network e a API chegou à disponibilidade geral (**GA**) na versão **1.0**, em outubro de 2023, com `GatewayClass`, `Gateway` e `HTTPRoute` em `v1`. A API Ingress, congelada, segue funcionando, mas as funcionalidades novas só entram na Gateway API.

> Os exemplos desta aula **não** foram executados no laboratório do módulo: a Gateway API exige a instalação dos CRDs e de um controller que a implemente, e o Traefik do k3s precisa de configuração adicional para isso. Os campos seguem a documentação da API `v1`.

## Como funciona

### Três papéis, três objetos

Diferente do Ingress, a Gateway API **não vem com o Kubernetes**: os CRDs (`gateway.networking.k8s.io`) são instalados à parte, e quem executa é uma implementação (Envoy Gateway, Istio, Cilium, Traefik, NGINX Gateway Fabric, os balanceadores das nuvens e outras). A divisão de responsabilidade é a ideia central:

| Objeto | Escopo | Dono | O que define |
|---|---|---|---|
| `GatewayClass` | cluster | provedor da infraestrutura | qual controller implementa (`controllerName`) |
| `Gateway` | namespace | operador da plataforma | listeners: porta, protocolo, host, TLS e quem pode anexar rotas |
| `HTTPRoute` | namespace | time da aplicação | hosts, matches, filtros e backends |

O operador cria o `Gateway` (um balanceador com portas e certificados) e decide **quem pode usá-lo** com `allowedRoutes`. Cada time cria `HTTPRoute`s no seu namespace e as **anexa** ao Gateway por `parentRefs`:

```yaml
apiVersion: gateway.networking.k8s.io/v1
kind: Gateway
metadata:
  name: publico
  namespace: infra
spec:
  gatewayClassName: envoy
  listeners:
    - name: https
      port: 443
      protocol: HTTPS
      hostname: "*.exemplo.com"
      tls:
        mode: Terminate
        certificateRefs:
          - {kind: Secret, name: wildcard-exemplo}
      allowedRoutes:
        namespaces:
          from: Selector
          selector:
            matchLabels: {acesso-ao-gateway: publico}
```

O `allowedRoutes.namespaces.from` aceita `Same` (só o namespace do Gateway), `All` ou `Selector` (por label de namespace). É isso que o Ingress não tinha: a plataforma entrega a porta 443 e o certificado, mas **só** os namespaces rotulados podem pendurar rotas nela. O certificado fica com quem opera a plataforma, e o time de aplicação nunca precisa tocar na chave privada.

### HTTPRoute: matches, filtros e pesos

```yaml
apiVersion: gateway.networking.k8s.io/v1
kind: HTTPRoute
metadata:
  name: loja
  namespace: loja
spec:
  parentRefs:
    - {name: publico, namespace: infra}
  hostnames: ["loja.exemplo.com"]
  rules:
    - matches:
        - path: {type: PathPrefix, value: /api}
          headers:
            - {name: x-canario, value: "1"}
      backendRefs:
        - {name: api-v2, port: 80}
    - matches:
        - path: {type: PathPrefix, value: /api}
      filters:
        - type: URLRewrite
          urlRewrite:
            path: {type: ReplacePrefixMatch, replacePrefixMatch: /}
      backendRefs:
        - {name: api-v1, port: 80, weight: 95}
        - {name: api-v2, port: 80, weight: 5}
    - matches:
        - path: {type: Exact, value: /saude}
          method: GET
      backendRefs:
        - {name: api-v1, port: 80}
```

Cada regra (`rules`) tem `matches` (qualquer um que case ativa a regra), `filters` e `backendRefs`. O que o Ingress deixava para anotações virou campo:

- **`weight`** nos `backendRefs` divide o tráfego em proporção: `95` e `5` dão 95% e 5% (a proporção é peso sobre a soma; o padrão é 1; peso `0` não recebe nada). É o canário por peso que a aula 23 pedia, sem multiplicar pods.
- **`matches`** olham o caminho (`Exact`, `PathPrefix`, `RegularExpression`), os **cabeçalhos**, o **método** e os parâmetros de query. A primeira regra manda `x-canario: 1` direto para a `v2`.
- **`filters`** aplicam transformações padronizadas: `RequestHeaderModifier`, `RequestRedirect`, `URLRewrite` (o `strip prefix` da aula 25, agora portável) e `RequestMirror` (copia o tráfego para outro backend, sem responder ao cliente).
- **`parentRefs`** liga a rota ao Gateway. Uma rota pode se anexar a mais de um.

Quando várias regras casam, a precedência está **escrita na especificação**: caminho `Exact` primeiro; depois o `PathPrefix` com mais caracteres; depois um match de método; depois o que tem mais cabeçalhos; depois o que tem mais parâmetros de query. Empates ficam com a rota mais antiga (pela data de criação) e, persistindo, com a ordem alfabética de `namespace/nome`. O `PathPrefix`, como no Ingress, casa por **segmento** (`/abc` casa `/abc/def`, não `/abcd`). A diferença é que o contrato é **testado pela suíte de conformidade** da API, e não depende do humor de cada controller.

### Referências entre namespaces: ReferenceGrant

A rota do time `loja` pode querer mandar uma parte do tráfego para um Service de outro namespace (`catalogo`). Por segurança, isso **não é permitido por padrão**: o dono do namespace de destino precisa autorizar, com um `ReferenceGrant` criado **no namespace do alvo**:

```yaml
apiVersion: gateway.networking.k8s.io/v1beta1
kind: ReferenceGrant
metadata:
  name: loja-pode-usar-catalogo
  namespace: catalogo
spec:
  from:
    - {group: gateway.networking.k8s.io, kind: HTTPRoute, namespace: loja}
  to:
    - {group: "", kind: Service}
```

O desenho é o mesmo de uma política de confiança: quem **recebe** a referência concede. Sem o grant, a rota fica com a condição `ResolvedRefs: False` e a referência é ignorada, em vez de falhar em silêncio. O mesmo mecanismo permite que um `Gateway` use um Secret de outro namespace (o certificado curinga da plataforma, por exemplo). Para diagnosticar, o `kubectl describe httproute` mostra as condições `Accepted` e `ResolvedRefs` por pai, e o `Gateway` mostra `Accepted` e `Programmed`.

### O peso, em Java

Para sentir o que o `weight` faz, o programa abaixo sorteia o backend pela proporção dos pesos e aplica um match de cabeçalho antes. Ele modela o que o proxy faz com `backendRefs`, e não o protocolo da API:

```java
import java.util.List;
import java.util.Map;
import java.util.Random;
import java.util.TreeMap;

public class SplitPorPeso {
    record BackendRef(String servico, int peso) {}

    /** Sorteia um backend com probabilidade peso / soma dos pesos, como o weight de um backendRef. */
    static String escolher(List<BackendRef> refs, Random rnd) {
        int soma = refs.stream().mapToInt(BackendRef::peso).sum();
        int ponto = rnd.nextInt(soma);
        for (BackendRef r : refs) {
            ponto -= r.peso();
            if (ponto < 0) return r.servico();
        }
        throw new IllegalStateException("pesos inválidos");
    }

    /** Regra com match por cabeçalho: quem manda x-canario: 1 vai direto para o canário. */
    static String rotear(Map<String, String> cabecalhos, List<BackendRef> refs, Random rnd) {
        if ("1".equals(cabecalhos.get("x-canario"))) return "web-v2";
        return escolher(refs, rnd);
    }

    public static void main(String[] args) {
        List<BackendRef> refs = List.of(new BackendRef("web-v1", 95), new BackendRef("web-v2", 5));
        Random rnd = new Random(42);
        Map<String, Integer> contagem = new TreeMap<>();
        for (int i = 0; i < 10_000; i++) contagem.merge(rotear(Map.of(), refs, rnd), 1, Integer::sum);
        System.out.println("10.000 requisições, pesos 95/5: " + contagem);

        contagem.clear();
        for (int i = 0; i < 1_000; i++) contagem.merge(rotear(Map.of("x-canario", "1"), refs, rnd), 1, Integer::sum);
        System.out.println("1.000 requisições com x-canario: 1: " + contagem);
    }
}
```

A saída tem `{web-v1=9509, web-v2=491}` para os pesos 95 e 5 (4,9%, dentro do esperado para 10.000 sorteios) e `{web-v2=1000}` para as requisições com o cabeçalho. Duas diferenças em relação ao canário da aula 23. O peso vale por **requisição** em um proxy L7 (o HTTP/2 e o gRPC não prendem tudo a um pod, como o balanceamento por conexão do kube-proxy). E o percentual é **independente do número de pods**: 5% é 5% com 2 ou com 200 réplicas na `v2`.

## Na prática

A migração do Ingress para a Gateway API é gradual, porque os dois podem coexistir no mesmo cluster. Um caminho comum: instale os CRDs da versão estável (canal *standard*), escolha uma implementação, crie o `GatewayClass` e o `Gateway`, converta as regras de um Ingress em `HTTPRoute`s e mude o DNS depois de testar. O SIG Network mantém uma ferramenta, o **ingress2gateway**, que converte os Ingresses e traduz as anotações de alguns controllers; trate a saída como rascunho a revisar, porque anotação sem equivalente é perdida ou aproximada.

Pense nos limites de responsabilidade antes de escrever o primeiro YAML. A plataforma define `allowedRoutes` e as portas; o time de pagamentos cria as rotas dele e só consegue anexá-las ao Gateway se o namespace estiver rotulado. A mudança de um certificado é feita em um lugar só. E o canário passa a ser um commit no repositório do time: trocar `weight: 95/5` por `80/20`, sem tocar em Deployment nem em Service.

Escolha o que usar com critério: para um cluster pequeno com um único time e regras simples de host e caminho, o Ingress continua suficiente, e o k3s o traz pronto. Para vários times, peso, cabeçalho, reescrita portável, mirror ou mais de um protocolo (`GRPCRoute`, `TLSRoute`, `TCPRoute`), use a Gateway API. Se você está montando um cluster novo hoje e depende do ingress-nginx (aposentado, aula 24), esse é o momento natural de começar pela Gateway API.

## Armadilhas comuns

- **CRDs ausentes ou em versão incompatível.** A implementação exige uma versão mínima da API. Sem os CRDs, o `kubectl apply` do `Gateway` falha com `no matches for kind`.
- **`parentRefs` sem o namespace do Gateway.** Se o Gateway está em `infra` e a rota omite o namespace, o controller procura no namespace da rota e a rota fica sem pai (`Accepted: False`).
- **Namespace sem o rótulo exigido pelo `allowedRoutes`.** A rota é criada, mas o Gateway a ignora; o `describe` mostra o motivo, e o tráfego não chega.
- **Referência entre namespaces sem `ReferenceGrant`.** A condição `ResolvedRefs` fica `False`, e a rota atende só o que resolveu. O grant fica no namespace de **destino**.
- **Tratar o peso como porcentagem.** O peso é proporção sobre a soma: `weight: 1` e `weight: 3` dão 25% e 75%, e um `weight: 0` desliga o backend sem removê-lo.
- **Assumir que todo filtro é suportado.** A API classifica o suporte em *core*, *extended* e específico da implementação; um `RequestMirror` pode não existir no controller escolhido. Confira a tabela de conformidade.
- **Migrar tudo de uma vez.** Os dois modelos convivem; mova um host por vez e compare as respostas.

## Checklist de domínio

- [ ] Você explica a separação entre GatewayClass, Gateway e HTTPRoute e quem opera cada um
- [ ] Você escreve um HTTPRoute com `parentRefs`, `matches` por caminho, cabeçalho e método, e `backendRefs` com `weight`
- [ ] Você sabe quando um ReferenceGrant é necessário e em qual namespace ele fica
- [ ] Você descreve a precedência de matches da especificação e a diferença para o Ingress
- [ ] Você sabe o que o `allowedRoutes` controla
- [ ] Você decide, para um caso concreto, entre Ingress e Gateway API

## Para ir além

- [Kubernetes: Gateway API](https://kubernetes.io/docs/concepts/services-networking/gateway/)
- [Gateway API: introdução e modelo de papéis](https://gateway-api.sigs.k8s.io/)
- [Gateway API: HTTPRoute e divisão de tráfego](https://gateway-api.sigs.k8s.io/guides/traffic-splitting/)
- [Gateway API: modelo de segurança e ReferenceGrant](https://gateway-api.sigs.k8s.io/concepts/security-model/)
