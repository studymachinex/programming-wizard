> **Em uma frase:** o Kubernetes exige uma **rede plana**, em que todo pod alcança todo pod pelo IP dele, **sem NAT**, em qualquer node; ele não implementa essa rede, e sim delega a um **plugin CNI** (Flannel, Calico, Cilium, o CNI da nuvem), que dá um IP a cada pod (do bloco `podCIDR` do node) e decide como o pacote cruza de um node para outro.

## O problema

Na trilha Docker, cada host tinha sua própria bridge `docker0` e o IP de um container não valia fora do host: para alcançar o container de outra máquina era preciso publicar uma porta (`-p 8080:80`), e o tráfego passava por NAT (aula 10), ou montar uma rede overlay do Swarm (aula 24). Esse modelo é ótimo para um host e péssimo para dezenas: cada aplicação precisaria saber em qual host o vizinho caiu e qual porta ele publicou.

O Kubernetes resolve isso com uma regra simples de enunciar e difícil de implementar: **cada pod tem um IP próprio, e esse IP é o mesmo para quem olha de dentro e de fora**. Um pod no node-1 abre uma conexão para `10.42.2.7` (um pod do node-3) como se estivessem na mesma LAN. Não há `-p`, não há mapeamento de portas, e a aplicação Java que registra o próprio IP em um sistema de descoberta registra um endereço que os outros conseguem usar.

A pergunta da aula: **quem faz isso funcionar?** A resposta curta é que o cluster não vem com rede. Um cluster recém-criado com `kubeadm`, sem um plugin de rede instalado, deixa os nodes em `NotReady` e o CoreDNS em `Pending`: a rede de pods é uma peça que você escolhe.

## Como funciona

### O contrato do modelo de rede

A documentação resume o modelo em poucas garantias. Os pods se comunicam com todos os outros pods, **em qualquer node, sem NAT**. Os agentes de um node (kubelet, serviços do sistema) falam com todos os pods daquele node. E o IP que um pod enxerga como o seu é o **mesmo** que os outros enxergam. Os containers do mesmo pod compartilham o namespace de rede (a aula 9 mostrou o container `pause` que o segura), então falam por `localhost`.

Isso **não inclui** os Services: o ClusterIP é um IP virtual, resolvido pelo kube-proxy (aulas 20 e 21), e vive por cima dessa rede de pods. Também não inclui isolamento: a rede é plana **e aberta**, e só uma NetworkPolicy (aula 34) restringe.

### Quem chama o plugin

O kubelet não cria interfaces de rede. Quando ele quer iniciar um pod, pede ao runtime (containerd, pela CRI) que crie o **sandbox** (o container `pause`, dono do namespace de rede), e o runtime chama o plugin definido em `/etc/cni/net.d/`. A interface CNI é pequena: um executável que recebe um comando (`ADD`, `DEL`, `CHECK`), o caminho do namespace de rede e uma configuração JSON, e devolve o IP atribuído.

No laboratório (k3s 1.34.1, que embute o Flannel), o arquivo `10-flannel.conflist` define uma **cadeia de plugins**:

```json
{
  "name": "cbr0",
  "cniVersion": "1.0.0",
  "plugins": [
    { "type": "flannel", "delegate": { "hairpinMode": true, "forceAddress": true, "isDefaultGateway": true } },
    { "type": "portmap", "capabilities": { "portMappings": true } },
    { "type": "bandwidth", "capabilities": { "bandwidth": true } }
  ]
}
```

O `flannel` cria o par de interfaces virtuais (veth) e liga o pod à bridge `cni0` do node, o `portmap` implementa o `hostPort` e o `bandwidth` aplica limites de banda por anotação. Quem entrega **o endereço** é o IPAM, e aqui está a segunda metade do modelo.

### IPAM: um bloco de IPs por node

O cluster tem um bloco grande para pods, o **cluster CIDR** (no laboratório, `10.42.0.0/16`), e o kube-controller-manager reparte esse bloco em fatias, uma por node, gravadas em `node.spec.podCIDR` (no laboratório, `10.42.0.0/24`). O plugin sorteia os IPs dos pods **dentro da fatia do node**, localmente, sem consultar ninguém. Duas consequências aparecem na prática:

- O **tamanho da fatia** limita os pods por node: uma `/24` tem 254 endereços utilizáveis, e o kubelet aceita por padrão `maxPods: 110`, o que deixa folga para a rotatividade (um IP recém-liberado não é reutilizado de imediato).
- O **número de fatias** limita os nodes: um `/16` partido em `/24` dá 256 nodes. Para clusters maiores, o cluster CIDR precisa ser maior, e isso **não se muda depois** sem recriar o cluster.

A rota para um pod sabe o node dele pela fatia: o destino `10.42.2.7` pertence à `10.42.2.0/24`, que é do node-3. Resta decidir **como** o pacote chega lá.

### Overlay ou roteamento

Há duas famílias de resposta, e entender a diferença explica quase tudo sobre desempenho e depuração:

| Estratégia | Como o pacote cruza os nodes | Exemplos |
|---|---|---|
| **Overlay** | O pacote do pod é **encapsulado** em UDP e viaja entre os IPs dos nodes | Flannel (VXLAN), Calico (IPIP ou VXLAN), Cilium (VXLAN ou Geneve) |
| **Roteamento direto** | Os nodes anunciam as fatias de pod (BGP ou rotas na rede) e o pacote viaja **sem** encapsulamento | Calico (BGP), Cilium (native routing), CNI da nuvem |

No overlay, a rede física só enxerga pacotes entre nodes, o que funciona em qualquer infraestrutura, ao custo do cabeçalho extra. No roteamento direto, a rede precisa **saber** as rotas dos pods (BGP com os roteadores, ou tabelas de rota gerenciadas pela nuvem), e ganha desempenho. Nos clusters gerenciados é comum que o CNI use os próprios IPs da rede virtual: o VPC CNI da AWS atribui a cada pod um IP secundário de uma interface elástica do node, e o pod é um cidadão da VPC.

Entre os plugins mais usados, o **Flannel** é o mais simples (rede plana, sem NetworkPolicy própria), o **Calico** cobre roteamento por BGP, várias opções de encapsulamento, NetworkPolicy e um dataplane opcional em eBPF, e o **Cilium** usa eBPF para encaminhar, aplicar políticas (inclusive em L7) e, opcionalmente, substituir o kube-proxy.

### O custo do encapsulamento: MTU

No laboratório, as interfaces do pod e do VXLAN mostraram:

```text
$ kubectl exec cli -- ip addr show eth0
2: eth0@if7: <BROADCAST,MULTICAST,UP,LOWER_UP,M-DOWN> mtu 1450 qdisc noqueue qlen 1000
    inet 10.42.0.4/24 brd 10.42.0.255 scope global eth0
$ ip -d link show flannel.1
3: flannel.1: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1450 ...
    vxlan id 1 local 172.27.0.2 dev eth0 ... dstport 8472
```

A interface do node tem MTU 1500, e a do pod, **1450**: os 50 bytes de diferença são o cabeçalho do VXLAN (Ethernet interno de 14, VXLAN de 8, UDP de 8 e IP externo de 20). Um pacote do pod com 1500 bytes, ao ser encapsulado, ficaria com 1550 e não caberia no enlace, então o plugin reduz o MTU do pod. Esse é o assunto da aula 21 da trilha Redes (MTU, MSS e PMTUD), agora em um lugar onde o erro é fácil.

Os dois programas abaixo fazem as contas da aula. O primeiro reparte um cluster CIDR em fatias e calcula a capacidade; o segundo calcula o MTU do pod e o MSS do TCP para cada encapsulamento:

```java
public class Ipam {
    /** Quantos nodes cabem: 2^(máscara da fatia - máscara do cluster). */
    static long nodesPossiveis(int prefixoCluster, int prefixoNode) {
        return 1L << (prefixoNode - prefixoCluster);
    }

    /** IPs utilizáveis em uma fatia: 2^(32 - prefixo) - 2 (rede e broadcast). */
    static long ipsPorNode(int prefixoNode) {
        return (1L << (32 - prefixoNode)) - 2;
    }

    /** Fatia do node de índice i, no formato 10.42.i.0/24 para um cluster 10.42.0.0/16. */
    static String fatia(int base2oOcteto, int indice, int prefixoNode) {
        int bloco = 1 << (32 - prefixoNode);
        long deslocamento = (long) indice * bloco;
        long ip = (10L << 24) | ((long) base2oOcteto << 16) | deslocamento;
        return "%d.%d.%d.%d/%d".formatted(ip >>> 24, (ip >>> 16) & 255, (ip >>> 8) & 255, ip & 255, prefixoNode);
    }

    public static void main(String[] args) {
        System.out.println("nodes em /16 com fatias /24: " + nodesPossiveis(16, 24));
        System.out.println("IPs por fatia /24:           " + ipsPorNode(24) + " (kubelet: maxPods 110)");
        System.out.println("nodes em /16 com fatias /26: " + nodesPossiveis(16, 26) + " com " + ipsPorNode(26) + " IPs cada");
        for (int i = 0; i < 3; i++) System.out.println("node-" + (i + 1) + " -> " + fatia(42, i, 24));
        System.out.println("node 255   -> " + fatia(42, 255, 24));
    }
}
```

```java
public class MtuEncapsulamento {
    record Encap(String nome, int overhead) {}

    public static void main(String[] args) {
        int mtuFisico = 1500;
        Encap[] tipos = {
            new Encap("sem encapsulamento (BGP, VPC CNI)", 0),
            new Encap("IPIP (Calico)", 20),
            new Encap("VXLAN (Flannel, Calico, Cilium)", 50),
            new Encap("Geneve (Cilium, mínimo)", 50),
            new Encap("WireGuard (criptografia do CNI)", 60),
        };
        System.out.printf("%-38s %8s %12s %10s%n", "encapsulamento", "overhead", "MTU do pod", "MSS TCP");
        for (Encap e : tipos) {
            int mtuPod = mtuFisico - e.overhead();
            int mss = mtuPod - 40; // cabeçalhos IPv4 (20) e TCP (20)
            System.out.printf("%-38s %8d %12d %10d%n", e.nome(), e.overhead(), mtuPod, mss);
        }
        System.out.println();
        System.out.println("Com jumbo frames (MTU 9001 na nuvem) e VXLAN: pod = " + (9001 - 50));
    }
}
```

A primeira saída confirma 256 fatias `/24` em um `/16` (254 IPs cada, e `maxPods: 110` cabe com folga), e que reduzir a fatia para `/26` multiplica os nodes (1024) mas deixa só 62 IPs: um node com `maxPods` acima disso esgotaria a fatia. A segunda mostra o MTU 1450 do laboratório e o MSS de 1410 que o TCP negocia.

## Na prática

**Escolha o CNI antes de criar o cluster**, e pelas exigências, não pela fama. Você precisa de NetworkPolicy? O Flannel sozinho **não a aplica** (o k3s embute o controller do kube-router justamente para isso, e no laboratório a política negou e liberou tráfego de verdade). Precisa de política em L7, observabilidade de fluxos ou de dispensar o kube-proxy? Cilium. De BGP com os roteadores do datacenter? Calico. Está em um serviço gerenciado? O CNI da nuvem é o caminho suportado, e trocá-lo depois costuma ser uma migração, não um comando.

**Dimensione o cluster CIDR para o futuro.** Ele precisa caber o maior número de nodes que você espera, multiplicado pela fatia, e **não pode se sobrepor** a nenhuma rede que os pods vão alcançar: a VPC, a VPN, o datacenter. Uma sobreposição é um dos erros mais caros, porque o pod simplesmente não consegue falar com o destino cujo IP pertence também à rede dele, e a correção é recriar o cluster.

**Meça o MTU quando algo "só falha com pacotes grandes".** O sintoma clássico de MTU errado é uma conexão que abre, responde a requisições pequenas e **trava** em respostas grandes: o handshake TLS passa até o `ServerHello` e congela quando chega o certificado. A depuração é a da trilha Redes: `ping -M do -s 1422 <ip-do-pod-remoto>` (1422 mais 28 bytes de cabeçalhos ICMP e IP dão 1450) e comparar o MTU de `eth0` do pod com o da interface do node. Quando há outra camada no caminho (VPN, WireGuard do próprio CNI), o overhead soma.

**Observe a ocupação das fatias.** Um node com muitos pods de vida curta (jobs) pode esgotar a fatia antes de bater o `maxPods`, e os pods novos ficam em `ContainerCreating` com o evento `failed to allocate for range 0: no IP addresses available in range set`.

## Armadilhas comuns

- **Cluster sem CNI.** Os nodes ficam `NotReady` e o CoreDNS `Pending`; instale o plugin antes de qualquer carga.
- **Cluster CIDR sobreposto à rede corporativa ou à VPC.** Pods perdem a rota para destinos legítimos; planeje os blocos antes.
- **Esperar NetworkPolicy do Flannel puro.** O objeto é aceito pela API e **ignorado**; sem um CNI ou controller que o implemente, a política não faz nada.
- **MTU padrão sobre encapsulamento.** Funciona em testes pequenos e quebra em produção com respostas grandes; ajuste o MTU do CNI ao do enlace menos o overhead.
- **Fatia `/24` com `maxPods` alto.** Aumentar `maxPods` para 250 em fatias de 254 IPs deixa sem folga para a rotatividade.
- **Confundir IP de pod com IP estável.** O IP muda a cada recriação do pod; para um endereço estável use um Service.
- **Usar `hostNetwork: true` por conveniência.** O pod sai da rede de pods, ocupa portas do node e ignora NetworkPolicy; reserve para agentes de infraestrutura.
- **Culpar o CNI por tudo.** Antes de investigar o plugin, confirme os fundamentos: o pod tem IP, a rota existe, o destino escuta na porta.

## Checklist de domínio

- [ ] Você enuncia as garantias do modelo de rede (pod a pod sem NAT, IP visto igual por todos) e o que ele não inclui
- [ ] Você descreve o caminho do kubelet até o plugin (CRI, sandbox, `/etc/cni/net.d`, ADD) e a cadeia de plugins
- [ ] Você explica o `podCIDR` por node e calcula nodes e IPs por fatia
- [ ] Você diferencia overlay de roteamento direto e cita um plugin de cada
- [ ] Você calcula o MTU do pod e reconhece o sintoma de MTU errado
- [ ] Você escolhe um CNI a partir de requisitos (NetworkPolicy, BGP, eBPF, nuvem)

## Para ir além

- [Kubernetes: Cluster Networking](https://kubernetes.io/docs/concepts/cluster-administration/networking/)
- [Kubernetes: Network Plugins](https://kubernetes.io/docs/concepts/extend-kubernetes/compute-storage-net/network-plugins/)
- [Especificação CNI](https://github.com/containernetworking/cni/blob/main/SPEC.md)
- [Flannel: backends](https://github.com/flannel-io/flannel/blob/master/Documentation/backends.md)
- [Cilium: visão geral](https://docs.cilium.io/en/stable/overview/intro/)
