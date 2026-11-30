> **Em uma frase:** nenhum processo "faz o balanceamento" de um ClusterIP: o **kube-proxy** observa Services e EndpointSlices e programa, em **cada node**, regras de **DNAT** no kernel (iptables, nftables ou IPVS) que sorteiam um endpoint **por conexão** e reescrevem o destino, e o **conntrack** faz o resto dos pacotes seguirem o mesmo caminho; por isso o balanceamento é **estatístico**, **por conexão e não por requisição**, e um cliente HTTP/2 ou gRPC com uma conexão longa fica preso a um único pod.

## O problema

Um time coloca três réplicas de uma API atrás de um Service, abre um teste de carga com um cliente gRPC e olha o painel: um pod a 90% de CPU, os outros dois ociosos. O Service "não balanceia"? Ele balanceia, mas **conexões**, e o cliente abriu uma só. Em outro incidente, com 40.000 Services em um cluster grande, cada mudança de endpoint leva segundos para chegar às regras do kernel, e o tráfego novo continua indo a pods que já morreram.

As duas histórias vêm do mesmo lugar: entender **o que de fato acontece com um pacote** enviado ao ClusterIP. É conhecimento de entrevista (de "como funciona um Service" a "por que o gRPC não balanceia") e de operação, porque explica o que olhar quando o tráfego vai para o lugar errado.

## Como funciona

### O que o kube-proxy faz

O `kube-proxy` roda em cada node (em kubeadm, como DaemonSet; no k3s, dentro do processo do próprio k3s). Ele mantém uma conexão de *watch* com a API para Services e EndpointSlices e, a cada mudança, **reescreve as regras do node**. Ele não está no caminho dos pacotes: depois de programar o kernel, quem trabalha é o netfilter. Foi confirmado no laboratório: `wget -qO- http://127.0.0.1:10249/proxyMode` em um node respondeu `iptables`.

Há três modos no Linux:

| Modo | Como escolhe o endpoint | Situação |
|---|---|---|
| `iptables` | Cadeia de regras com `statistic --mode random` | Padrão atual |
| `nftables` | Equivalente em nftables, com atualização mais rápida | Estável desde a 1.33; exige kernel 5.13 ou mais |
| `ipvs` | Tabela de hash do IPVS, com algoritmos (`rr`, `wrr`, `lc`, `wlc`, `sh`, `dh`, `sed`, `nq` e outros) | **Descontinuado desde a 1.35**; sai do padrão na 1.40 |

Algumas redes de CNI, como o Cilium, dispensam o kube-proxy e fazem o mesmo com eBPF. A aula 10 da trilha Docker mostrou o mesmo princípio para `-p 8080:80` (DNAT e conntrack), e a aula 24 mostrou o VIP do Swarm balanceado por IPVS; aqui é o equivalente do Kubernetes.

### As cadeias do iptables

Em um node do laboratório, com o Service `api` (ClusterIP `10.43.12.235`, três pods), o `iptables-save -t nat` mostrou a cadeia inteira. Primeiro, o pacote que sai de um pod (`OUTPUT`) ou chega ao node (`PREROUTING`) passa por `KUBE-SERVICES`:

```text
-A PREROUTING -m comment --comment "kubernetes service portals" -j KUBE-SERVICES
-A OUTPUT -m comment --comment "kubernetes service portals" -j KUBE-SERVICES
-A KUBE-SERVICES -d 10.43.12.235/32 -p tcp -m comment --comment "default/api cluster IP" -m tcp --dport 80 -j KUBE-SVC-BL4VTDSJDQ5TV32O
```

A regra só casa se o destino for o ClusterIP **e** a porta for a do Service (é por isso que a porta 81 não responde). Ela salta para a cadeia **KUBE-SVC** do Service, que tem uma regra por endpoint:

```text
-A KUBE-SVC-BL4VTDSJDQ5TV32O -m comment --comment "default/api -> 10.42.1.23:8080" -m statistic --mode random --probability 0.33333333349 -j KUBE-SEP-LLJ3FJ53S7JVO4KD
-A KUBE-SVC-BL4VTDSJDQ5TV32O -m comment --comment "default/api -> 10.42.2.32:8080" -m statistic --mode random --probability 0.50000000000 -j KUBE-SEP-QTHM4V26VW7XHFJF
-A KUBE-SVC-BL4VTDSJDQ5TV32O -m comment --comment "default/api -> 10.42.3.24:8080" -j KUBE-SEP-XZ26M6P6TSVJ6QYB
```

Cada cadeia **KUBE-SEP** (*service endpoint*) faz o **DNAT** para um pod (e tem uma regra `KUBE-MARK-MASQ` para o caso de o próprio pod chamar o seu Service):

```text
-A KUBE-SEP-LLJ3FJ53S7JVO4KD -p tcp -m comment --comment "default/api" -m tcp -j DNAT --to-destination 10.42.1.23:8080
```

O desenho é uma árvore: **KUBE-SERVICES** (um salto por Service) → **KUBE-SVC-xxx** (um sorteio por endpoint) → **KUBE-SEP-xxx** (o DNAT). Ao escalar para 2 réplicas, as regras do node passaram a `--probability 0.50000000000` e a última sem condição, exatamente a lógica do próximo bloco.

### Por que 1/3, 1/2, 1

As regras são avaliadas **em ordem**, e a primeira que "sorteia sim" captura a conexão. Com três endpoints, a primeira regra pega 1/3. Das conexões que sobram (2/3), a segunda regra pega 1/2, ou seja, 1/3 do total. O que sobra (1/3) cai na última, sem condição. As probabilidades de cada regra são `1/n`, `1/(n-1)`, ..., `1/2`, `1`. O programa abaixo calcula a cadeia, simula o sorteio e mostra a diferença entre muitas conexões e uma conexão só:

```java
import java.util.Arrays;
import java.util.Locale;
import java.util.Random;

public class CadeiaDoKubeProxy {
    /** Probabilidade de cada regra KUBE-SEP da cadeia: 1/n, 1/(n-1), ..., 1/2 e a última sem condição (1). */
    static double[] probabilidades(int endpoints) {
        double[] p = new double[endpoints];
        for (int i = 0; i < endpoints; i++) p[i] = 1.0 / (endpoints - i);
        return p;
    }

    /** Percorre a cadeia como o iptables: a primeira regra que sorteia "sim" captura a conexão. */
    static int escolher(double[] p, Random r) {
        for (int i = 0; i < p.length - 1; i++) {
            if (r.nextDouble() < p[i]) return i;
        }
        return p.length - 1;
    }

    public static void main(String[] args) {
        double[] p = probabilidades(3);
        System.out.printf(Locale.US, "probabilidades: %.4f %.4f %.4f%n", p[0], p[1], p[2]);

        // a chance efetiva de cada endpoint é o produto: chegar até ele e ser sorteado
        double chegar = 1;
        for (int i = 0; i < p.length; i++) {
            System.out.printf(Locale.US, "endpoint %d recebe %.4f das conexões%n", i, chegar * p[i]);
            chegar *= 1 - p[i];
        }

        Random r = new Random(7);
        for (int conexoes : new int[] {30, 300, 30_000}) {
            int[] cont = new int[3];
            for (int c = 0; c < conexoes; c++) cont[escolher(p, r)]++;
            System.out.println(conexoes + " conexões novas: " + Arrays.toString(cont));
        }

        // HTTP/1.1 keep-alive ou HTTP/2: UMA conexão, 1000 requisições, um só endpoint
        int fixo = escolher(p, r);
        int[] cont = new int[3];
        for (int req = 0; req < 1000; req++) cont[fixo]++;
        System.out.println("1 conexão, 1000 requisições: " + Arrays.toString(cont));
    }
}
```

A saída (com a semente 7): cada endpoint recebe `0.3333`; 30 conexões deram `[6, 10, 14]`, 300 deram `[92, 97, 111]` e 30.000 deram `[9963, 9992, 10045]`; uma conexão com mil requisições deu `[0, 1000, 0]`. É a lei dos grandes números, e o laboratório mostrou o mesmo: 30 conexões novas ao Service `api`, partindo de um pod, foram distribuídas em **13, 4 e 13** entre os três pods. O sorteio é **independente por conexão**, sem memória do passado e sem olhar a carga do pod.

### Conntrack: o primeiro pacote decide

Só o **primeiro pacote** (o `SYN`) percorre as cadeias. O netfilter grava a decisão na tabela do **conntrack** (`ClusterIP:80` ↔ `pod:8080`), e os pacotes seguintes da mesma conexão, nos dois sentidos, usam esse registro: o destino é reescrito na ida e a origem é reescrita de volta na resposta. Duas consequências:

- Uma conexão **já estabelecida** continua indo ao mesmo pod, mesmo que o endpoint saia da lista (ela só quebra quando o pod morre de fato). Por isso o `preStop` da aula 12 deixa o pod servindo por alguns segundos.
- Para **UDP**, que não tem conexão, entradas antigas do conntrack podem apontar para endpoints que não existem mais, e o kube-proxy precisa limpá-las (um problema clássico do DNS).

### Por conexão, não por requisição

Se a conexão é a unidade, tudo que **reaproveita conexões** concentra o tráfego. No laboratório, um único `curl` com seis URLs (que reaproveita a conexão HTTP/1.1) mandou as **seis requisições para o mesmo pod**, enquanto 30 execuções separadas do `curl` se espalharam (13, 4 e 13). HTTP/2 e gRPC multiplexam todas as chamadas em **uma conexão longa**, e o resultado é o pod a 90% e os outros parados. Soluções, da mais simples à mais pesada:

1. **Cliente com balanceamento próprio**: um Service headless (aula 22) e um cliente que resolve todos os IPs e distribui (o `round_robin` do gRPC).
2. **Limitar a vida da conexão**: `maxConnectionAge` no servidor gRPC, ou `Connection: close` periódico, para forçar o re-sorteio.
3. **Proxy L7** (Envoy, um service mesh) que enxerga requisições.

Há ainda `sessionAffinity: ClientIP` (com `sessionAffinityConfig.clientIP.timeoutSeconds`, padrão 10.800 s), que faz o mesmo cliente cair sempre no mesmo pod: o oposto do problema, útil só para estado em memória, e frágil atrás de NAT.

### Custo: iptables é linear, IPVS é hash

As regras do iptables são uma **lista avaliada em sequência**: com dezenas de milhares de Services, `KUBE-SERVICES` tem dezenas de milhares de entradas, e cada pacote novo, no pior caso, percorre quase todas. Atualizar também custa: o kube-proxy reescreve o conjunto inteiro de regras (o parâmetro `minSyncPeriod` agrupa mudanças próximas). O **IPVS** usa uma tabela de hash, com busca em tempo constante e algoritmos de balanceamento de verdade (menos conexões, hash da origem), e foi a resposta para clusters grandes; mas foi **descontinuado na 1.35**, porque o **nftables** (estável na 1.33) entrega o desempenho com a vantagem de ser a API moderna do kernel. Para a maioria dos clusters (centenas de Services), o iptables é suficiente. Em entrevista, a resposta completa é: "iptables é simples e linear; IPVS e nftables escalam melhor; e o balanceamento é por conexão, não por requisição".

## Na prática

Para ver o que o kube-proxy fez em um node, entre nele (`kubectl debug node/... -it --image=...` ou SSH) e rode:

```bash
iptables-save -t nat | grep -E "default/api|KUBE-SVC-" | head
conntrack -L -d 10.43.12.235
kubectl get endpointslices -l kubernetes.io/service-name=api -o wide
```

Se o tráfego vai para onde não deveria, a ordem é: o endpoint está na EndpointSlice como `ready`? O kube-proxy do **node de origem** está saudável (`kubectl -n kube-system get pods`, ou o log do k3s)? As regras do node têm o endpoint? Um node com kube-proxy travado serve regras **velhas**: só os pods daquele node sofrem, o que parece um problema intermitente de aplicação.

No código, prefira clientes que **renovam conexões** e tenham um limite de vida por conexão em serviços gRPC; e meça a distribuição real (requisições por pod) em vez de supor igualdade.

## Armadilhas comuns

- **Esperar balanceamento por requisição.** Com keep-alive e HTTP/2, a conexão decide: um pod pode receber quase tudo.
- **Esperar divisão exata.** 30 conexões não dão 10 por pod; o sorteio é estatístico (a distribuição se aproxima do uniforme só com muitas conexões).
- **Ignorar o conntrack.** Conexões longas sobrevivem à saída do endpoint da lista; ao reduzir réplicas, elas só caem quando o pod termina.
- **Supor que o `kube-proxy` está no caminho dos pacotes.** Ele só programa o kernel: se ele cai, as regras existentes continuam funcionando, e as mudanças deixam de chegar.
- **Escolher IPVS hoje.** O modo está descontinuado; para clusters grandes, avalie nftables (kernel 5.13 ou mais) ou um CNI com eBPF.
- **Depender de `sessionAffinity` como solução de estado.** O pod pode sair, e o cliente atrás de NAT parece um só IP.

## Checklist de domínio

- [ ] Você descreve a cadeia `KUBE-SERVICES`, `KUBE-SVC` e `KUBE-SEP` e o papel de cada uma
- [ ] Você explica as probabilidades 1/3, 1/2 e 1 e por que o resultado é estatístico
- [ ] Você explica o conntrack e por que o primeiro pacote decide a conexão
- [ ] Você diz por que HTTP/2 e gRPC ficam presos a um pod e cita três soluções
- [ ] Você compara iptables, IPVS e nftables, incluindo o estado de cada um
- [ ] Você inspeciona as regras de um node e liga o sintoma à causa

## Para ir além

- [Kubernetes: IPs virtuais e proxies de Service](https://kubernetes.io/docs/reference/networking/virtual-ips/)
- [Kubernetes: kube-proxy](https://kubernetes.io/docs/reference/command-line-tools-reference/kube-proxy/)
- [Kubernetes: balanceamento de carga de gRPC](https://kubernetes.io/blog/2018/11/07/grpc-load-balancing-on-kubernetes-without-tears/)
- [Kubernetes: NFTables mode for kube-proxy](https://kubernetes.io/blog/2025/02/28/nftables-kube-proxy/)
