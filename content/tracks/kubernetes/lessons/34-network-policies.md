> **Em uma frase:** a **NetworkPolicy** é um firewall declarativo para pods, em L3/L4: sem nenhuma política, **todo** tráfego é permitido; assim que um pod é selecionado por uma política de uma direção (entrada ou saída), ele passa a **negar o que não for liberado**, as políticas apenas se **somam** (não existe regra de negação) e só têm efeito se o plugin de rede **implementa** o objeto.

## O problema

A rede plana da aula 32 é um presente para a comunicação e um risco para a segurança. Um pod do namespace `dev`, comprometido por uma dependência vulnerável, consegue abrir conexão com o banco de produção, ler o serviço de metadados da nuvem e varrer as portas dos vizinhos, porque nada no caminho diz que não pode. A separação por namespaces (aula 8) organiza, mas **não isola a rede**.

A NetworkPolicy é a resposta nativa. Ela é simples de enunciar e traiçoeira de escrever: um traço de YAML no lugar errado troca um **E** por um **OU** e abre o que devia estar fechado, e um default-deny de saída sem liberar o DNS derruba a aplicação inteira.

## Como funciona

### Isolamento e liberação

O modelo tem duas ideias, e a aula inteira depende de separá-las:

1. **Seleção.** Uma NetworkPolicy vive em um namespace e escolhe pods **desse namespace** com `podSelector` (um seletor vazio, `{}`, escolhe **todos** os pods do namespace). Os `policyTypes` dizem sobre quais direções ela fala: `Ingress` (entrada), `Egress` (saída) ou os dois.
2. **Liberação.** Um pod escolhido por alguma política em uma direção fica **isolado** naquela direção: só passa o que **alguma** política que o escolhe liberar explicitamente. Um pod que nenhuma política escolhe continua totalmente aberto.

Duas consequências. A primeira: **as políticas são aditivas**. Não há ordem nem precedência: a permissão final é a **união** das regras de todas as políticas que escolhem o pod. Para "negar uma coisa", você não escreve uma regra de negação (não existe), você deixa de liberá-la. A segunda: o isolamento é **por direção**. Um default-deny de entrada (`policyTypes: [Ingress]`) não mexe na saída do pod.

Quando `policyTypes` é omitido, o padrão é `Ingress` **sempre** e `Egress` **somente se** a política tem a seção `egress`. Por isso uma política que só declara regras de `egress`, sem `policyTypes`, isola **também a entrada** do pod. Por isso é boa prática escrever `policyTypes` explicitamente.

### O formato

A forma mais curta de negar toda a entrada em um namespace:

```yaml
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: default-deny-ingress
  namespace: loja
spec:
  podSelector: {}        # todos os pods do namespace
  policyTypes: [Ingress] # sem regras: nada entra
```

Para liberar o `api` a falar com o banco na 5432, e **só** ele:

```yaml
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: db-aceita-api
  namespace: loja
spec:
  podSelector:
    matchLabels: {app: db}
  policyTypes: [Ingress]
  ingress:
    - from:
        - podSelector:
            matchLabels: {app: api}
      ports:
        - protocol: TCP
          port: 5432
```

Cada item de `from` (na entrada) e de `to` (na saída) é um **peer**, e há três tipos: `podSelector` (pods do **mesmo namespace da política**), `namespaceSelector` (**todos** os pods dos namespaces que casam) e `ipBlock` (uma faixa CIDR, com `except` opcional, para endereços de fora do cluster). Um namespace tem sempre o label `kubernetes.io/metadata.name` com o próprio nome, o que permite escolher um namespace pelo nome sem rotulá-lo.

### E ou OU: a armadilha do traço

Quando `namespaceSelector` e `podSelector` estão no **mesmo item**, o peer exige os dois (**E**): "pods `app=web` **dos** namespaces `env=dev`". Quando estão em **itens separados** (cada um com seu traço), valem os dois grupos (**OU**): "todos os pods dos namespaces `env=dev`, **e também** os pods `app=web` do namespace da política".

```yaml
ingress:   # E: um item só, com os dois seletores
  - from:
      - namespaceSelector: {matchLabels: {env: dev}}
        podSelector:       {matchLabels: {app: web}}

ingress:   # OU: dois itens; o primeiro abre TODOS os pods de env=dev
  - from:
      - namespaceSelector: {matchLabels: {env: dev}}
      - podSelector:       {matchLabels: {app: web}}
```

A diferença é **uma indentação e um traço**, e o `kubectl apply` aceita as duas formas sem aviso. O exercício do módulo implementa exatamente essa lógica.

### O que o laboratório mostrou

No k3s do laboratório (1.34.1, que embute o controller de NetworkPolicy do kube-router sobre o Flannel), três pods no namespace `loja`: `api` (label `app=api`, escuta na 8080 e tem um Service), `web` e `cli` (label `run=cli`), e um `cli2` em `default`. A sequência foi esta:

```text
(sem política)
$ kubectl -n loja exec cli -- wget -q -T 3 -O- http://10.42.0.5:8080
api-ok

(default deny de entrada em loja)
$ kubectl apply -f default-deny-ingress.yaml
$ kubectl -n loja exec cli -- wget -q -T 3 -O- http://10.42.0.5:8080
wget: can't connect to remote host (10.42.0.5): Connection refused

(libera cli -> api na 8080: podSelector run=cli, mesmo namespace)
$ kubectl -n loja exec cli -- wget ... http://10.42.0.5:8080      ->  api-ok
$ kubectl -n default exec cli2 -- wget ... http://10.42.0.5:8080  ->  Connection refused
$ kubectl -n loja exec cli -- wget ... http://10.42.0.6:8080      ->  Connection refused (o web não foi liberado)
```

Três observações. A política funcionou, então o controller embutido **enforça**. O pod de `default` continuou bloqueado, porque o `podSelector` sozinho só vale para o namespace da política. E o bloqueio apareceu como **`Connection refused`** (neste controller, o pacote é rejeitado), enquanto outros plugins **descartam** os pacotes em silêncio e o cliente vê um **timeout**; o sintoma muda, a causa é a mesma.

### O DNS quebrado sem querer

Depois, um default-deny de **saída** no pod `cli`, e o resultado:

```text
$ kubectl -n loja apply -f deny-egress-cli.yaml     # podSelector run=cli, policyTypes [Egress], sem regras
$ kubectl -n loja exec cli -- wget -q -T 3 -O- http://api
wget: bad address 'api'
$ kubectl -n loja exec cli -- nslookup api.loja.svc.cluster.local
;; connection timed out; no servers could be reached
$ kubectl -n loja exec cli -- wget -q -T 3 -O- http://10.42.0.5:8080
wget: can't connect to remote host (10.42.0.5): Connection refused
```

O pod perdeu o DNS antes de perder a conexão: o nome nem resolve (`bad address`). A correção é liberar UDP **e** TCP 53 para o `kube-dns`:

```yaml
spec:
  podSelector: {matchLabels: {run: cli}}
  policyTypes: [Egress]
  egress:
    - to:
        - namespaceSelector:
            matchLabels: {kubernetes.io/metadata.name: kube-system}
          podSelector:
            matchLabels: {k8s-app: kube-dns}
      ports:
        - {protocol: UDP, port: 53}
        - {protocol: TCP, port: 53}
```

Com isso, `nslookup` devolveu `10.43.173.143`, mas o `wget` ainda recebeu `Connection refused`: o DNS passou e a **conexão com a API** ainda não estava liberada. Só uma terceira política (egress para `app=api` na 8080) fechou o circuito, e o `wget http://api` voltou a responder `api-ok`. Cada camada (nome, depois conexão) é uma liberação separada, e a política avalia o tráfego **depois** do DNAT do Service: a porta que ela libera é a do **pod** (8080), e não a do Service (80).

### O que ela não faz

- **Só L3/L4.** A política enxerga IP, porta e protocolo, nunca caminho HTTP, método ou identidade da aplicação; para isso há extensões do CNI (Cilium) ou uma malha de serviço.
- **Sem nome de domínio.** Não dá para liberar `api.stripe.com`; só IPs (`ipBlock`). Cilium e Calico têm políticas próprias por FQDN.
- **É stateful.** A resposta de uma conexão liberada volta sem precisar de regra.
- **Não bloqueia o node.** Um pod não consegue impedir o tráfego do node em que roda (as probes do kubelet passam) nem o `localhost`.
- **Depende do CNI.** O objeto é aceito por qualquer cluster, mas só tem efeito com um plugin que o implementa (Calico, Cilium, o kube-router do k3s). Com o Flannel puro, a política é **gravada e ignorada**.

## Na prática

O padrão que funciona é **negar por namespace e liberar por serviço**:

1. Em cada namespace de aplicação, um `default-deny` de entrada **e** de saída (`podSelector: {}`, `policyTypes: [Ingress, Egress]`).
2. Uma política de **DNS** (UDP e TCP 53 para o `kube-dns`) para todos os pods.
3. Uma política por relação legítima: o controller de Ingress (namespace e pods) pode falar com os serviços HTTP; o `api` fala com o `db`; o Prometheus lê as métricas.
4. Egress externo por `ipBlock` e só o necessário, com `except` para o endereço do serviço de metadados da nuvem (`169.254.169.254`), que dá credenciais do node a quem o alcança.

Aplique em **modo de observação** quando o CNI permitir (Cilium e Calico registram o que seria negado) e, onde não permitir, comece por um namespace não crítico. **Teste a política**: um `kubectl exec` com `wget` ou `nc` de um pod permitido e de um negado, sempre por IP **e** por nome, porque são camadas diferentes. E mantenha as políticas no Git junto da aplicação (aula 41): um default-deny sem as liberações no mesmo commit é uma interrupção programada.

No código Java, a diferença entre "recusado" e "descartado" aparece na exceção. Um cliente que registra qual das duas ocorreu poupa horas de diagnóstico:

```java
import java.net.ConnectException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpConnectTimeoutException;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.channels.UnresolvedAddressException;
import java.time.Duration;

public class Conectividade {
    static String testar(String url) {
        HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(2)).build();
        HttpRequest req = HttpRequest.newBuilder(URI.create(url)).timeout(Duration.ofSeconds(3)).build();
        try {
            return "HTTP " + http.send(req, HttpResponse.BodyHandlers.discarding()).statusCode();
        } catch (HttpConnectTimeoutException e) {
            return "TIMEOUT de conexão: pacotes descartados (NetworkPolicy com drop, firewall, rota)";
        } catch (ConnectException e) {
            if (temCausa(e, UnresolvedAddressException.class)) return "DNS não resolve (egress sem a porta 53?)";
            return "RECUSADA: ninguém escuta, ou uma política rejeitou";
        } catch (Exception e) {
            return "outro erro: " + e;
        }
    }

    /** O HttpClient aninha as causas: percorra a cadeia inteira. */
    static boolean temCausa(Throwable t, Class<? extends Throwable> tipo) {
        for (Throwable c = t; c != null; c = c.getCause()) if (tipo.isInstance(c)) return true;
        return false;
    }

    public static void main(String[] args) {
        // Sem servidor na porta: o SO recusa na hora. Em um cluster, o mesmo código distingue recusa de descarte.
        System.out.println("localhost:9      -> " + testar("http://localhost:9/"));
        System.out.println("nome inexistente -> " + testar("http://nao-existe.invalid/"));
    }
}
```

## Armadilhas comuns

- **Esperar efeito sem CNI que a implemente.** A política vai para o etcd e nada muda; confirme com um teste de negação.
- **`namespaceSelector` e `podSelector` em itens separados.** Vira OU e abre todos os pods do namespace; confira a indentação.
- **`podSelector` sozinho para chamar outro namespace.** Ele só enxerga o namespace da política; use o `namespaceSelector`.
- **Default-deny de egress sem DNS.** Nada resolve; libere UDP **e** TCP 53 (respostas grandes usam TCP).
- **Esquecer o controller de Ingress.** O default-deny de entrada derruba o site; libere o namespace do controller.
- **Omitir `policyTypes`.** Uma política só com `egress` isola também a entrada.
- **Achar que `ingress: []` libera tudo.** Lista vazia **nega** tudo; para liberar tudo use uma regra sem `from` (`- {}`).
- **Confiar em política para bloquear o node ou o `hostNetwork`.** Pods em `hostNetwork` e o tráfego do node ficam fora do escopo.
- **Rotular mal.** A política depende de labels; um deploy com `app` diferente fica **fora** da regra (e da exceção também).

## Checklist de domínio

- [ ] Você explica seleção, isolamento por direção e por que as políticas só se somam
- [ ] Você escreve um default-deny de entrada e de saída e uma liberação por label e porta
- [ ] Você distingue o E (mesmo item) do OU (itens separados) em `namespaceSelector` e `podSelector`
- [ ] Você sabe o efeito de omitir `policyTypes` e de `ingress: []` contra `- {}`
- [ ] Você libera o DNS e o controller de Ingress ao negar por padrão
- [ ] Você lista o que a NetworkPolicy não faz (L7, FQDN, node) e a dependência do CNI

## Para ir além

- [Kubernetes: Network Policies](https://kubernetes.io/docs/concepts/services-networking/network-policies/)
- [Kubernetes: declarar uma NetworkPolicy](https://kubernetes.io/docs/tasks/administer-cluster/declare-network-policy/)
- [Kubernetes: AdminNetworkPolicy (rede de políticas do cluster)](https://network-policy-api.sigs.k8s.io/)
- [Cilium: NetworkPolicy](https://docs.cilium.io/en/stable/security/policy/)
