> **Em uma frase:** dentro do cluster, o DNS é o **CoreDNS**: cada pod recebe um `resolv.conf` apontando para o ClusterIP do `kube-dns`, com uma lista de domínios de busca (`search`) e `options ndots:5`, e por causa do `ndots:5` um nome com menos de cinco pontos, como `api.loja` ou `example.com`, passa primeiro por **todos os sufixos do cluster** (várias consultas A e AAAA que terminam em NXDOMAIN) antes de ser resolvido de verdade.

## O problema

Uma API Java chama `https://pagamentos.exemplo.com` mais de mil vezes por segundo. As métricas do CoreDNS mostram **oito consultas por chamada**, seis delas respondidas com `NXDOMAIN`, e a latência do p99 da API tem um degrau de alguns milissegundos que ninguém consegue explicar com o código. Em outro episódio, em um node cheio, uma chamada a um Service some por **cinco segundos** exatos, uma vez a cada tantas, e logo em seguida funciona.

As duas histórias têm a mesma origem: o DNS do cluster é **a primeira dependência de toda chamada**, e o desenho que torna `http://api` mágico (um nome curto que funciona dentro do namespace) tem um custo, que aparece quando o nome é externo ou quando o volume é alto. Esta aula mostra o desenho, mede o custo no laboratório e lista as saídas.

## Como funciona

### O que o pod recebe

O kubelet monta no pod um `/etc/resolv.conf` próprio (a política padrão é `dnsPolicy: ClusterFirst`). No laboratório, um pod no namespace `loja` tinha:

```text
$ kubectl -n loja exec cli -- cat /etc/resolv.conf
search loja.svc.cluster.local svc.cluster.local cluster.local
nameserver 10.43.0.10
options ndots:5
```

O `nameserver` é o ClusterIP do Service `kube-dns` (no `kube-system`), que aponta para os pods do **CoreDNS**; as portas `53/UDP` e `53/TCP` mais a `9153` das métricas aparecem no `kubectl get svc`. A lista de `search` tem sempre três entradas: o namespace do pod, `svc.cluster.local` e `cluster.local`. É ela que permite `curl http://api` dentro do namespace `loja`, e `curl http://api.outro` para outro namespace.

O CoreDNS é configurado por um `Corefile` em um ConfigMap do `kube-system`. O do laboratório (k3s) tem estas peças, que se repetem com pequenas variações no kubeadm:

```text
.:53 {
    errors
    health
    ready
    kubernetes cluster.local in-addr.arpa ip6.arpa {
      pods insecure
      fallthrough in-addr.arpa ip6.arpa
    }
    prometheus :9153
    forward . /etc/resolv.conf
    cache 30
    loop
    reload
    loadbalance
}
```

O plugin `kubernetes` responde pela zona `cluster.local` **a partir da API**: ele observa Services, EndpointSlices e pods e monta as respostas na memória. Tudo o que não é da zona vai para o plugin `forward`, que usa o `resolv.conf` do **node** (um DNS da nuvem, o da empresa), com `cache 30` para guardar respostas por até 30 segundos. O `loop` detecta o laço clássico em que o upstream aponta de volta para o próprio CoreDNS.

### Que nomes existem

| Nome | Resposta |
|---|---|
| `api.loja.svc.cluster.local` | A/AAAA: o ClusterIP do Service (ou os IPs dos pods, se for headless, aula 22) |
| `_http._tcp.api.loja.svc.cluster.local` | SRV: porta nomeada do Service |
| `db-0.db.loja.svc.cluster.local` | IP do pod `db-0` de um StatefulSet, por um Service headless |
| `10-42-0-5.loja.pod.cluster.local` | IP do pod (os pontos do IP viram hifens) |
| Service `ExternalName` | CNAME para o nome externo |

No laboratório, `nslookup api.loja.svc.cluster.local` devolveu `10.43.173.143`, o ClusterIP, e a consulta reversa desse IP devolveu `api.loja.svc.cluster.local`. Um detalhe de operação: a resposta de um Service comum é **um IP só** (o virtual), então o DNS não balanceia nada; o balanceamento acontece depois, no kube-proxy (aula 21).

### O custo do `ndots:5`

A regra do resolvedor (glibc e musl) é esta: um nome terminado em **ponto** é absoluto (FQDN) e vai direto; um nome com **pelo menos `ndots` pontos** é tentado como está primeiro e, se falhar, com os sufixos; um nome com **menos** pontos passa **primeiro pelos sufixos de `search`**, em ordem, e só no fim é tentado como está. Cada tentativa é uma consulta **A** e outra **AAAA**, em paralelo.

Com o log do CoreDNS ligado, o laboratório mostrou o que cada nome custa:

| Chamada | Consultas ao CoreDNS |
|---|---|
| `http://api` (Service do mesmo namespace) | 2: `api.loja.svc.cluster.local` (A e AAAA) já responde |
| `http://api.loja` (nome com 1 ponto) | 4: `api.loja.loja.svc.cluster.local` falha (NXDOMAIN), depois `api.loja.svc.cluster.local` responde |
| `http://example.com` | **8**: os três sufixos (6 consultas, todas NXDOMAIN) e só então `example.com.` |
| `http://example.com.` (com ponto final) | 2: vai direto |

O nome curto de um Service no mesmo namespace é barato, porque o primeiro sufixo acerta. O **nome externo** é o caso caro: seis consultas desperdiçadas por chamada, e como o CoreDNS responde as inexistentes localmente em microssegundos, a conta aparece mais na **carga** (consultas por segundo no CoreDNS e no conntrack do node) do que na latência de cada chamada. O ponto de equilíbrio muda em uma rede em que o CoreDNS está sobrecarregado, ou quando as consultas inexistentes **não** respondem rápido.

### Como reduzir

As saídas, da mais barata à mais estrutural:

1. **FQDN com ponto final** nas chamadas externas e frequentes (`https://pagamentos.exemplo.com./`). Em Java isso pede cuidado: o ponto final funciona na resolução, mas afeta o `Host` e a verificação do certificado em alguns clientes, então teste o seu.
2. **Baixar o `ndots`** só nos pods que precisam, com `dnsConfig`:

```yaml
spec:
  dnsConfig:
    options:
      - name: ndots
        value: "2"
```

No laboratório, com `ndots:1`, `example.com` (um ponto, que já satisfaz o limite) foi resolvido com **2 consultas**. A contrapartida: com `ndots:2`, um nome com dois pontos ou mais, como `api.loja.svc`, passa a ser tentado como absoluto primeiro (uma consulta que falha) antes dos sufixos. Tudo continua funcionando, porque o resolvedor ainda tenta os sufixos quando a primeira tentativa falha.

3. **`NodeLocal DNSCache`**: um cache DNS em cada node (um DaemonSet) que atende os pods localmente e fala com o CoreDNS por TCP. Corta a carga e a latência, e evita o problema da próxima seção.
4. **Cache na aplicação** (cuidado com o TTL da JVM, a seguir) e o **CoreDNS escalado** (`cache`, mais réplicas, o autoscaler de DNS proporcional ao tamanho do cluster).

### A corrida do conntrack (a pausa de 5 segundos)

O resolvedor da glibc envia a consulta A e a AAAA pelo **mesmo socket UDP**, quase ao mesmo tempo. Quando o destino é o ClusterIP do `kube-dns`, o pacote passa por DNAT do kube-proxy, e duas consultas simultâneas do mesmo socket podem criar **duas entradas de conntrack** concorrentes; uma delas é descartada, a resposta se perde, e o cliente espera o timeout de **5 segundos** antes de repetir. O sintoma é a pausa exata de 5 s, intermitente, em nodes com muito tráfego de DNS. As mitigações são o `NodeLocal DNSCache` (que dispensa o conntrack para essas consultas), `options single-request-reopen` ou `use-vc` no `dnsConfig`, e kernels mais novos, que corrigiram parte dessas corridas (o problema é conhecido desde 2017), embora o sintoma ainda apareça em cargas específicas.

### Em Java

O primeiro programa reproduz a regra do resolvedor: dado o `resolv.conf` do pod e um nome, lista os candidatos na ordem em que o resolvedor os tenta e conta as consultas (A e AAAA):

```java
import java.util.ArrayList;
import java.util.List;

public class ResolvConf {
    record Conf(List<String> search, int ndots) {}

    /** Ordem de tentativa de um nome, como o resolvedor da glibc/musl. */
    static List<String> candidatos(String nome, Conf conf) {
        if (nome.endsWith(".")) return List.of(nome);          // FQDN: vai direto
        long pontos = nome.chars().filter(c -> c == '.').count();
        List<String> sufixos = new ArrayList<>();
        for (String s : conf.search()) sufixos.add(nome + "." + s + ".");
        List<String> ordem = new ArrayList<>();
        if (pontos >= conf.ndots()) {                           // nome "absoluto o bastante": como está primeiro
            ordem.add(nome + ".");
            ordem.addAll(sufixos);
        } else {                                                // senão, sufixos primeiro
            ordem.addAll(sufixos);
            ordem.add(nome + ".");
        }
        return ordem;
    }

    /** Quantas consultas (A + AAAA) até acertar o candidato na posição dada (começa em 0). */
    static int consultasAte(int posicaoDoAcerto) {
        return (posicaoDoAcerto + 1) * 2;
    }

    public static void main(String[] args) {
        Conf pod = new Conf(List.of("loja.svc.cluster.local", "svc.cluster.local", "cluster.local"), 5);
        String[][] casos = {
            {"api", "loja.svc.cluster.local."},
            {"api.loja", "svc.cluster.local."},
            {"example.com", null},
            {"example.com.", null},
        };
        for (String[] c : casos) {
            List<String> lista = candidatos(c[0], pod);
            int acerto = c[1] == null ? lista.size() - 1 : indiceDoAcerto(lista, c[0], c[1]);
            System.out.printf("%-14s -> %d consultas%n", c[0], consultasAte(acerto));
            for (String s : lista.subList(0, acerto + 1)) System.out.println("    " + s);
        }
        Conf baixo = new Conf(pod.search(), 1);
        System.out.println("example.com com ndots:1 -> " + candidatos("example.com", baixo).get(0) + " primeiro");
    }

    private static int indiceDoAcerto(List<String> lista, String nome, String sufixo) {
        return lista.indexOf(nome + "." + sufixo);
    }
}
```

A saída reproduz a tabela: `api` em 2 consultas, `api.loja` em 4 (a tentativa `api.loja.loja.svc.cluster.local.` falha antes), `example.com` em 8 e `example.com.` em 2.

O segundo programa trata do outro lado, o **cache da JVM**. Por padrão, o `InetAddress` guarda resoluções bem-sucedidas por **30 segundos** (sem `SecurityManager`) e as negativas por 10; o `networkaddress.cache.ttl` muda isso. Para um Service (ClusterIP estável) o padrão é bom; para um nome que o DNS faz girar (um banco gerenciado que faz failover trocando o IP), um TTL alto mantém a aplicação falando com o IP morto:

```java
import java.net.InetAddress;
import java.security.Security;

public class CacheDns {
    public static void main(String[] args) throws Exception {
        System.out.println("TTL positivo configurado: " + Security.getProperty("networkaddress.cache.ttl")
            + " (null = padrão da JVM, 30 s)");
        System.out.println("TTL negativo configurado: " + Security.getProperty("networkaddress.cache.negative.ttl")
            + " (o java.security do JDK já define 10 s)");
        // Antes de criar qualquer conexão: respeita o TTL do DNS em vez do fixo de 30 s
        Security.setProperty("networkaddress.cache.ttl", "10");
        long t0 = System.nanoTime();
        InetAddress a = InetAddress.getByName("localhost");
        long t1 = System.nanoTime();
        InetAddress b = InetAddress.getByName("localhost");
        long t2 = System.nanoTime();
        System.out.printf("1a resolução: %.2f ms; 2a (cache): %.2f ms; mesmo IP: %s%n",
            (t1 - t0) / 1e6, (t2 - t1) / 1e6, a.equals(b));
    }
}
```

## Na prática

**Meça antes de mexer.** Ligue o plugin `log` do CoreDNS por alguns minutos (no k3s, um ConfigMap `coredns-custom` com `log.override`; em outros clusters, a linha `log` no `Corefile`) e conte as consultas por nome. O volume de `NXDOMAIN` de nomes que parecem externos com sufixos do cluster é o sinal do `ndots`. Em produção, use as métricas do plugin `prometheus` (`coredns_dns_responses_total` por `rcode`, `coredns_dns_request_duration_seconds`).

**Escreva os nomes de Services com a forma certa para o contexto.** Dentro do mesmo namespace, `api` é suficiente e barato. Entre namespaces, `api.loja` ou, melhor, `api.loja.svc` evita consultas à toa. Para dependências externas, prefira o FQDN com ponto final onde o cliente permite, ou baixe o `ndots` no pod.

**Cuide do TTL e da resolução na JVM.** Clientes HTTP com pool de conexões só resolvem o nome ao abrir uma conexão nova, então o cache da JVM só importa quando as conexões giram. Em Services, o IP é estável; em nomes externos que fazem failover por DNS (bancos gerenciados), configure o TTL e o ciclo de vida do pool para que a aplicação **perceba** a troca (aula 23 da trilha Redes).

**Dimensione o CoreDNS.** Uma réplica não sustenta um cluster grande, e a recomendação do projeto é escalar pelo tamanho do cluster (o *dns-autoscaler* proporcional). As réplicas devem ficar em nodes diferentes (anti-affinity, aula 38) e protegidas por PodDisruptionBudget (aula 18): um upgrade que derruba as duas réplicas ao mesmo tempo derruba **toda** a resolução do cluster.

**Lembre-se de que a NetworkPolicy também alcança o DNS.** Uma política de saída padrão-negar sem liberar UDP e TCP 53 para o `kube-dns` quebra todo nome (aula 34); no laboratório, `nslookup` ficou em *connection timed out* e o `wget` por nome falhou com `bad address`, enquanto o mesmo `wget` pelo IP do pod ainda funcionava.

## Armadilhas comuns

- **Chamadas externas com o `ndots:5` padrão.** Seis consultas desperdiçadas por chamada, multiplicadas pelo volume; use FQDN ou baixe o `ndots`.
- **Confundir `dnsPolicy: Default` com o padrão.** O nome é enganoso: `Default` usa o `resolv.conf` do **node** (no laboratório, `nameserver 8.8.8.8`), e **não** resolve nomes de Services. O padrão real é `ClusterFirst`.
- **`hostNetwork: true` sem `ClusterFirstWithHostNet`.** O pod usa o DNS do node e deixa de resolver Services.
- **Pausas de 5 s intermitentes atribuídas à aplicação.** Investigue o conntrack e considere o NodeLocal DNSCache.
- **CoreDNS com uma réplica, sem PDB.** Qualquer manutenção do node o derruba, e junto vai o DNS do cluster.
- **`ndots:1` copiado para todo o cluster.** Nomes como `api.loja` passam a ser tentados como externos primeiro; teste com os nomes que as aplicações realmente usam.
- **TTL alto na JVM para nomes que fazem failover.** A aplicação continua falando com o IP antigo.
- **Esperar que o DNS balanceie.** Para Services comuns, a resposta é um IP só; o balanceamento é do kube-proxy.

## Checklist de domínio

- [ ] Você lê o `resolv.conf` de um pod (nameserver, search, ndots) e sabe de onde vem cada linha
- [ ] Você descreve o `Corefile` (plugins `kubernetes`, `forward`, `cache`, `loop`) e o que cada um faz
- [ ] Você calcula quantas consultas um nome gera a partir de `ndots` e `search`
- [ ] Você sabe reduzir o custo (FQDN, `dnsConfig`, NodeLocal DNSCache)
- [ ] Você reconhece a pausa de 5 s do conntrack e as mitigações
- [ ] Você sabe o efeito de uma NetworkPolicy de saída sobre o DNS e o do cache de DNS da JVM

## Para ir além

- [Kubernetes: DNS para Services e Pods](https://kubernetes.io/docs/concepts/services-networking/dns-pod-service/)
- [Kubernetes: depurando a resolução de DNS](https://kubernetes.io/docs/tasks/administer-cluster/dns-debugging-resolution/)
- [Kubernetes: NodeLocal DNSCache](https://kubernetes.io/docs/tasks/administer-cluster/nodelocaldns/)
- [CoreDNS: plugin kubernetes](https://coredns.io/plugins/kubernetes/)
