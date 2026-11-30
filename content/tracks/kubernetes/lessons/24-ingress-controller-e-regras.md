> **Em uma frase:** o **Ingress** é só a API que descreve regras de roteamento HTTP (host e caminho levam a um Service), e quem as executa é um **Ingress controller** (ingress-nginx, Traefik, HAProxy e outros) escolhido por `ingressClassName`; o contrato de `pathType` é claro (`Exact`, `Prefix` por segmento, prefixo mais longo vence), mas cada controller o cumpre com as suas nuances, e é preciso testar no que você usa.

## O problema

Um Service `LoadBalancer` (aula 20) resolve a entrada de **um** serviço: um IP externo, uma porta. Com vinte serviços HTTP, são vinte balanceadores cobrados pela nuvem, vinte IPs e vinte lugares para configurar TLS. E o Service enxerga só IP e porta (L4): ele não sabe que `loja.exemplo.com` deve ir para um Deployment e `loja.exemplo.com/api` para outro.

O Ingress sobe um nível: **um** ponto de entrada recebe tudo e decide, olhando o cabeçalho `Host` e o caminho, para qual Service mandar. A primeira surpresa de quem começa é criar o objeto e não acontecer nada: `kubectl get ingress` mostra o recurso, o `ADDRESS` fica vazio e o `curl` não conecta. O motivo é que **o Ingress não faz nada sozinho**: o Kubernetes só guarda o objeto. Sem um controller instalado, ele é um YAML decorativo.

## Como funciona

### A API e o controller

O desenho tem duas peças, e a mesma separação aparece em todo o Kubernetes (aula 1):

1. O **objeto Ingress** (`networking.k8s.io/v1`) declara as regras. É estável e congelado: a API não ganha funcionalidades novas, e o que ela não expressa vira anotação de cada controller.
2. O **Ingress controller** é um programa em um Deployment (ou DaemonSet) dentro do cluster. Ele faz *watch* nos Ingresses, Services e EndpointSlices, gera a configuração de um proxy L7 e a recarrega. Ele mesmo é publicado por um Service `LoadBalancer` ou `NodePort`: o tráfego chega a ele por ali (aula 20).

A maioria dos controllers (ingress-nginx, Traefik, HAProxy) envia a requisição **direto para o IP de um pod**, lido das EndpointSlices, e não para o ClusterIP do Service. O Service entra como um nome para os endpoints (o `kube-proxy` da aula 21 fica de fora), o que permite balancear por requisição e usar afinidade de sessão. Por isso o `readiness` (aula 16) continua mandando: um pod fora da lista de endpoints prontos não recebe nada.

A escolha do controller é feita pela **IngressClass**. No k3s do laboratório, o Traefik já vem instalado:

```bash
kubectl get ingressclass
NAME      CONTROLLER                      PARAMETERS   AGE
traefik   traefik.io/ingress-controller   <none>       13m
```

O Ingress aponta para ela com `spec.ingressClassName: traefik`. Em um cluster com dois controllers (um interno e outro público, por exemplo), é esse campo que impede os dois de disputarem o mesmo objeto. A anotação antiga `kubernetes.io/ingress.class` está depreciada. Uma classe pode ser marcada como padrão com a anotação `ingressclass.kubernetes.io/is-default-class: "true"`, e então os Ingresses sem `ingressClassName` caem nela.

Há um aviso importante sobre o controller mais usado. O anúncio oficial do Kubernetes, de 11 de novembro de 2025, informou a **aposentadoria do ingress-nginx** (o projeto da comunidade, `kubernetes/ingress-nginx`): manutenção só de melhor esforço até março de 2026 e, depois disso, sem novas versões nem correções de segurança. As instalações existentes continuam funcionando, mas ficam sem atualização, e o próprio anúncio recomenda migrar para a Gateway API (aula 26) ou outro controller. Note que a **API Ingress em si não foi removida**, e o NGINX Ingress Controller da F5 é um produto separado. Para um cluster novo, escolha um controller mantido (Traefik, HAProxy, Envoy Gateway, Cilium, o balanceador da sua nuvem) ou parta direto para a Gateway API.

### Regras de host e de caminho

```yaml
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: loja
spec:
  ingressClassName: traefik
  rules:
    - host: loja.exemplo.com
      http:
        paths:
          - {path: /,          pathType: Prefix, backend: {service: {name: web, port: {number: 80}}}}
          - {path: /api,       pathType: Prefix, backend: {service: {name: api, port: {number: 80}}}}
          - {path: /api/v2,    pathType: Prefix, backend: {service: {name: api-v2, port: {number: 80}}}}
          - {path: /saude,     pathType: Exact,  backend: {service: {name: api, port: {number: 80}}}}
    - host: "*.exemplo.com"
      http:
        paths:
          - {path: /, pathType: Prefix, backend: {service: {name: web, port: {number: 80}}}}
```

O campo `pathType` é **obrigatório** na `v1` e tem três valores:

| pathType | Como casa | Exemplo com `/foo` |
|---|---|---|
| `Exact` | o caminho inteiro, caractere a caractere | `/foo` sim; `/foo/` e `/foo/bar` não |
| `Prefix` | por **segmento** (elementos separados por `/`) | `/foo`, `/foo/` e `/foo/bar` sim; `/foobar` não |
| `ImplementationSpecific` | decidido pelo controller | pode ser regex, prefixo simples ou outra coisa |

Quando mais de um caminho casa, a regra é: vence o **caminho mais longo**, e em empate o `Exact` vence o `Prefix`. Assim, `/api/v2/itens` vai para `api-v2`, `/api/pedidos` vai para `api`, `/` pega o resto, e `/saude` exato ganha do prefixo `/`. A barra final do prefixo é ignorada (`/aaa/bbb/` casa com `/aaa/bbb`), e o prefixo `/` casa com tudo.

O **host** pode ser exato ou um curinga `*.exemplo.com`. O curinga cobre **um nível só**: `api.exemplo.com` casa, mas `a.b.exemplo.com` e o próprio `exemplo.com` não. Uma regra sem `host` vale para qualquer host. E o `spec.defaultBackend` recebe o que nenhuma regra pegou; sem ele, o que sobra depende do controller, que normalmente devolve o 404 dele.

Observe o que o Ingress **não** diz: não há peso, nem roteamento por cabeçalho, nem reescrita, nem retry, nem redirecionamento. Tudo isso vive em anotações específicas (`nginx.ingress.kubernetes.io/...`, `traefik.ingress.kubernetes.io/...`), que não são portáveis, e é esse limite que motivou a Gateway API.

### O contrato contra o controller real

No laboratório (k3s 1.34.1 com Traefik 3.3.6), o Ingress acima foi exercitado com `curl -H "Host: ..."`. O contrato e a realidade nem sempre coincidem:

| Pedido | Resposta do laboratório | Pelo contrato |
|---|---|---|
| `loja.exemplo.com/api/x` | `api` | `api` |
| `loja.exemplo.com/api/v2/x` | `api-v2` | `api-v2` |
| `loja.exemplo.com/apix` | `api` (!) | `web`: o `Prefix` é por segmento |
| `loja.exemplo.com/saude` (Exact) | `web` (!) | `api` |
| `outro.com/` sem `defaultBackend` | 404 do Traefik | 404 do controller |

Duas divergências, e as duas têm explicação. O Traefik, por padrão, compara o `Prefix` **caractere a caractere**, e só o modo estrito (`providers.kubernetesIngress.strictPrefixMatching`, desligado por padrão) segue a especificação por segmento. E a prioridade entre rotas do Traefik vem do **tamanho da regra**: o `Exact` curto `/saude` perdeu para o `Prefix /`, e só um `Exact` mais longo (testei `/saude-do-servico-longo`) ganhou. Nada disso é um defeito do Ingress: é a diferença entre a especificação e uma implementação. A lição é prática: **teste a precedência no seu controller** antes de depender dela, em vez de confiar só na tabela da documentação.

### O roteamento, em Java

O programa abaixo implementa o contrato (segmentos, `Exact` primeiro e prefixo mais longo) e roda os mesmos pedidos. Ele é o que o exercício do módulo, `k8s-roteador-de-ingress`, pede em versão completa, com host curinga, backend padrão e validação:

```java
import java.util.List;
import java.util.Optional;

public class RoteadorIngress {
    enum Tipo { EXACT, PREFIX }

    record Caminho(String path, Tipo tipo, String servico) {}

    record Regra(String host, List<Caminho> caminhos) {}

    /** Casa por segmento: "/api" casa "/api" e "/api/x", mas não "/apix". */
    static boolean casa(Caminho c, String path) {
        if (c.tipo() == Tipo.EXACT) return c.path().equals(path);
        String prefixo = c.path().endsWith("/") ? c.path().substring(0, c.path().length() - 1) : c.path();
        return prefixo.isEmpty() || path.equals(prefixo) || path.startsWith(prefixo + "/");
    }

    /** O Exact vence; entre prefixos, vence o mais longo. */
    static Optional<String> rotear(List<Regra> regras, String host, String path) {
        Caminho melhor = null;
        for (Regra r : regras) {
            if (!r.host().equalsIgnoreCase(host)) continue;
            for (Caminho c : r.caminhos()) {
                if (!casa(c, path)) continue;
                boolean melhora = melhor == null
                        || (c.tipo() == Tipo.EXACT && melhor.tipo() != Tipo.EXACT)
                        || (c.tipo() == melhor.tipo() && c.path().length() > melhor.path().length());
                if (melhora) melhor = c;
            }
        }
        return Optional.ofNullable(melhor).map(Caminho::servico);
    }

    public static void main(String[] args) {
        List<Regra> regras = List.of(new Regra("loja.exemplo.com", List.of(
                new Caminho("/", Tipo.PREFIX, "web"),
                new Caminho("/api", Tipo.PREFIX, "api"),
                new Caminho("/api/v2", Tipo.PREFIX, "api-v2"),
                new Caminho("/saude", Tipo.EXACT, "saude"))));
        for (String p : List.of("/", "/api", "/api/pedidos", "/apix", "/api/v2/itens", "/saude", "/saude/", "/outro")) {
            System.out.printf("%-14s -> %s%n", p, rotear(regras, "loja.exemplo.com", p).orElse("404"));
        }
        System.out.printf("%-14s -> %s%n", "outro.com /", rotear(regras, "outro.com", "/").orElse("404"));
    }
}
```

A saída segue o contrato: `/apix` vai para `web` (casa só o prefixo `/`), `/saude` vai para `saude`, e `/saude/` (com a barra) volta para `web`, porque o `Exact` não casa. Um host que nenhuma regra conhece termina em `404`.

## Na prática

Para testar um Ingress sem DNS, use o cabeçalho `Host` (ou `--resolve`, que também define o SNI do TLS da próxima aula): `curl -H "Host: loja.exemplo.com" http://IP-DO-CONTROLLER/api`. E `kubectl describe ingress loja` mostra, para cada regra, o Service e os **IPs de pod** atrás dele, o primeiro lugar para olhar quando o roteamento não faz o que deveria:

```bash
kubectl describe ingress loja
Rules:
  Host               Path  Backends
  ----               ----  --------
  loja.exemplo.com
                     /      web:80 (10.42.0.7:8080,10.42.0.8:8080)
                     /api   api:80 (10.42.0.10:8080,10.42.0.9:8080)
  vazio.exemplo.com
                     /   vazio:80 ()
```

Os parênteses vazios em `vazio:80 ()` são o sinal de um Service sem endpoints, o assunto da próxima aula.

Duas decisões de projeto aparecem cedo. A primeira é **um Ingress central ou um por aplicação**. O padrão mais comum é um por aplicação, no namespace dela (o Ingress só referencia Services do **próprio namespace**), com cada time dono das suas regras e o controller compartilhado. A segunda é o `defaultBackend`: sem ele, hosts desconhecidos recebem o 404 padrão do controller, o que é seguro; com ele, qualquer host mal digitado cai na sua aplicação. Use um backend padrão só se a página de erro for um serviço seu e proposital.

Outro ponto: o controller é um ponto único de entrada, então ele precisa ter **mais de uma réplica**, `PodDisruptionBudget` (aula 18) e requests/limits adequados (aula 15). Um controller com uma réplica transforma um `kubectl drain` em indisponibilidade de todos os sites.

## Armadilhas comuns

- **Ingress sem controller.** O objeto existe, o `ADDRESS` é vazio e nada responde. Confira `kubectl get ingressclass` e se há pods do controller rodando.
- **Esquecer `ingressClassName`.** Sem classe padrão, nenhum controller adota o Ingress; com dois controllers e sem o campo, a disputa fica imprevisível.
- **Confiar que `/foo` não casa com `/foobar`.** A especificação garante o casamento por segmento; o seu controller pode não garantir (o Traefik, por padrão, não). Teste.
- **Achar que `Exact` sempre ganha.** No contrato ele vence o `Prefix` do mesmo caminho, mas a prioridade real é do controller. Escreva um teste de roteamento com `curl` para os caminhos críticos.
- **Referenciar Service de outro namespace.** O Ingress só enxerga Services do próprio namespace; entre namespaces é preciso um `ExternalName` ou a Gateway API com `ReferenceGrant` (aula 26).
- **Curinga que cobre mais do que parece.** `*.exemplo.com` cobre um nível; `exemplo.com` e `a.b.exemplo.com` ficam de fora.
- **Dependência de anotações.** Reescrita, timeouts, limites e autenticação em anotações de um controller prendem você a ele; documente quais anotações o seu cluster usa.
- **Escolher o ingress-nginx hoje, sem ler o aviso de aposentadoria.** Um projeto sem correções de segurança é um risco na porta de entrada do cluster.

## Checklist de domínio

- [ ] Você explica por que um Ingress sem controller não faz nada e o que a IngressClass resolve
- [ ] Você descreve o caminho de uma requisição: balanceador, controller, IP do pod
- [ ] Você aplica `Exact`, `Prefix` por segmento, prefixo mais longo e host curinga de um nível
- [ ] Você sabe o que o `defaultBackend` faz e o que acontece sem ele
- [ ] Você sabe que o ingress-nginx foi aposentado e lista alternativas
- [ ] Você testa a precedência no seu controller com `curl -H "Host: ..."`

## Para ir além

- [Kubernetes: Ingress](https://kubernetes.io/docs/concepts/services-networking/ingress/)
- [Kubernetes: Ingress controllers](https://kubernetes.io/docs/concepts/services-networking/ingress-controllers/)
- [Kubernetes: aposentadoria do Ingress NGINX](https://kubernetes.io/blog/2025/11/11/ingress-nginx-retirement/)
- [Traefik: provedor Kubernetes Ingress](https://doc.traefik.io/traefik/reference/install-configuration/providers/kubernetes/kubernetes-ingress/)
