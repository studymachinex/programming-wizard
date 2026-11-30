> **Em uma frase:** o data plane é o que roda em cada nó: o **kubelet** observa os pods destinados àquele nó e os materializa pedindo ao **container runtime** (containerd ou CRI-O, que por baixo usam o `runc` da trilha Docker) pela interface **CRI**, enquanto o **kube-proxy** observa Services e programa as regras de rede (iptables, IPVS ou nftables) que levam o tráfego até os pods, sem ficar no caminho dos pacotes.

## O problema

O control plane decide; o nó executa. Quando um pod fica em `ContainerCreating` por minutos, em `ImagePullBackOff`, ou quando um Service responde em alguns nós e não em outros, o defeito está **no nó**, e o `kubectl get pods` não explica. Para investigar você precisa saber que programas existem naquela máquina, o que cada um faz e o que eles esperam uns dos outros.

Quem vem do Docker costuma procurar o `dockerd` e não o encontra: no Kubernetes moderno, o Docker Engine não está no caminho. Isso gerou muita confusão em 2020, quando o projeto anunciou a remoção do `dockershim`; entender o motivo mostra como as peças se encaixam.

## Como funciona

### Três programas por nó

| Programa | Responsabilidade | Fala com |
|---|---|---|
| `kubelet` | garante que os pods do nó existam e estejam saudáveis; reporta o status | API server, runtime (CRI), CNI, CSI |
| container runtime | baixa imagens, cria e para containers | kubelet (gRPC/CRI), `runc` |
| `kube-proxy` | traduz Services em regras de rede locais | API server, kernel (netfilter) |

Um nó também roda o plugin de rede (CNI, aula 32) e, em geral, agentes de log e métricas, que costumam ser DaemonSets (aula 17).

### O kubelet

O kubelet é o único componente do cluster que **não** é só um cliente do API server: ele é um agente que cuida de uma máquina. Seu laço é o mesmo da aula 1, restrito a um nó. Ele observa os pods cujo `spec.nodeName` é o nome do seu nó, compara com o que o runtime informa e age. Para cada pod, ele:

- pede ao runtime que crie o *sandbox* do pod (a rede) e os containers, na ordem certa (init containers primeiro);
- chama o CNI para configurar a rede do pod, e o CSI para montar volumes;
- monta ConfigMaps, Secrets e o token da ServiceAccount;
- executa as **probes** (aula 16) e reinicia containers conforme a `restartPolicy`;
- escreve o `status` do pod de volta no API server.

Ele também informa que o nó está vivo: renova a cada poucos segundos um objeto `Lease` no namespace `kube-node-lease` e atualiza periodicamente o `status` do `Node` (capacidade, condições `Ready`, `MemoryPressure`, `DiskPressure`). Se o node controller deixa de ver esses sinais, marca o nó como `NotReady` e, depois de um prazo, despeja os pods. O kubelet ainda aplica o **despejo por pressão** (*eviction*): quando a memória ou o disco do nó se esgotam, ele mata pods, começando pelos que usam mais do que pediram.

Além do API server, o kubelet lê **pods estáticos**: arquivos YAML em um diretório local (`/etc/kubernetes/manifests`, em clusters `kubeadm`). É assim que o control plane de um cluster `kubeadm` sobe: o kubelet inicia o `kube-apiserver`, o `etcd`, o scheduler e o controller-manager a partir de arquivos, antes mesmo de existir um API server para consultar. A aula 11 retoma o tema.

### O container runtime e a CRI

O kubelet não sabe criar containers; ele fala com um runtime pela **CRI** (*Container Runtime Interface*), uma API gRPC com duas partes: o serviço de runtime (criar, iniciar e parar sandboxes e containers) e o de imagens (baixar, listar, remover). Os runtimes mais usados são o **containerd** e o **CRI-O**.

Aqui está a ponte com a trilha Docker (aula 3, arquitetura do Docker). A cadeia que você viu lá (`docker` CLI, `dockerd`, `containerd`, `containerd-shim`, `runc`) perde as duas primeiras peças:

```text
kubelet  --CRI (gRPC)-->  containerd  -->  containerd-shim  -->  runc  -->  processo do container
```

O `dockerd` oferecia recursos de que o Kubernetes não precisa (build, redes próprias, volumes do Docker, Swarm), então ele era uma camada a mais. Durante anos o kubelet trouxe uma adaptação interna, o **dockershim**, que traduzia a CRI para a API do Docker. Ela foi **removida na versão 1.24**; quem ainda quer o Docker Engine como runtime usa o adaptador externo `cri-dockerd`. Para quem constrói imagens com `docker build`, nada muda: a imagem OCI é a mesma, e o containerd a executa igual.

A ferramenta para depurar o runtime direto no nó é o `crictl`, que fala CRI (o `docker ps` não enxerga nada ali):

```bash
crictl ps
crictl pods
crictl images
crictl logs <id-do-container>
```

No containerd, os containers ficam em um **namespace** próprio, `k8s.io` (não confunda com os namespaces do Kubernetes nem com os do kernel); `ctr -n k8s.io containers ls` os lista. Em um cluster de teste, `kubectl get nodes -o wide` mostra o runtime de cada nó na última coluna:

```text
NAME           STATUS   ROLES           AGE   VERSION        INTERNAL-IP   OS-IMAGE           KERNEL-VERSION                     CONTAINER-RUNTIME
53a5ab97d568   Ready    control-plane   10s   v1.34.1+k3s1   172.17.0.2    K3s v1.34.1+k3s1   6.6.87.2-microsoft-standard-WSL2   containerd://2.1.4-k3s2
```

### O kube-proxy

O Service (aula 20) é um IP virtual que não pertence a nenhuma interface. Quem o torna real é o **kube-proxy**: ele observa Services e *EndpointSlices* no API server e, em cada nó, programa o kernel para que um pacote destinado ao IP do Service seja redirecionado (DNAT) a um dos pods. Ele tem três modos de implementação:

| Modo | Mecanismo | Característica |
|---|---|---|
| `iptables` (padrão histórico) | cadeias de regras com probabilidades | simples; as regras crescem com os Services e são lidas em ordem |
| `ipvs` | tabela de hash do IPVS | escala melhor, com vários algoritmos de balanceamento |
| `nftables` | tabelas e conjuntos do nftables | modo novo, **GA a partir da 1.33**, com atualização incremental mais eficiente |

A ideia central é que, nos modos `iptables` e `nftables`, o kube-proxy **não está no caminho dos pacotes**: ele só escreve as regras; quem encaminha é o kernel. Se o processo `kube-proxy` morre, o tráfego continua a fluir com as regras já instaladas; o que para é a **atualização** (um pod novo não entra nas regras). A aula 21 abre essas regras.

Nem todo cluster usa kube-proxy: alguns CNIs (como o Cilium) substituem o kube-proxy por programas eBPF e implementam os Services sozinhos.

## Na prática

Para ver o data plane de um nó, o caminho de depuração tem sempre a mesma ordem. Primeiro, o `kubectl`, para saber se o nó está saudável e o que roda nele:

```bash
kubectl get nodes -o wide
kubectl describe node <nó>
kubectl get pods -A -o wide --field-selector spec.nodeName=<nó>
```

O `describe node` mostra a capacidade, o que já foi reservado por `requests` e as **condições** (`Ready`, `MemoryPressure`, `DiskPressure`, `PIDPressure`). Depois, no próprio nó:

```bash
systemctl status kubelet
journalctl -u kubelet -n 100 --no-pager
crictl ps -a
```

A maior parte dos problemas de pod que "não sobe" cai em quatro causas: a imagem não baixa (log do kubelet e `crictl images`), o runtime não responde (`crictl` falha), o CNI não configurou a rede (pod preso em `ContainerCreating` com evento `failed to setup network for sandbox`) ou falta espaço em disco (o kubelet apaga imagens não usadas quando o disco passa de um limite).

Uma decisão operacional importante é a **versão do kubelet**: ele pode ficar até **três versões menores atrás** do API server (o contrário não é permitido). É o que torna possível atualizar um cluster em etapas: primeiro o control plane, depois os nós, um por um (aula 39).

## Armadilhas comuns

- **Usar `docker ps` num nó e concluir que "não há containers".** O runtime é o containerd, e o Docker pode nem estar instalado. Use `crictl` ou `kubectl`.
- **Esperar que o `docker build` do nó afete o cluster.** Imagens construídas no daemon do Docker do nó não existem para o containerd (outro armazenamento). Publique no registry, ou, em um cluster `kind`, use `kind load docker-image`.
- **Achar que reiniciar o kube-proxy "limpa" um problema de rede.** Ele só reescreve as regras; se o problema está nos endpoints, no CNI ou no DNS, reiniciar não muda nada.
- **Ignorar as condições do nó.** `DiskPressure=True` faz o kubelet despejar pods e impede novos agendamentos. O `describe node` mostra isso, e o `get pods` sozinho, não.
- **Esquecer que o nó sem Lease renovado não é detectado na hora.** Um nó que perde a rede continua `Ready` por até 50 segundos por padrão (40 antes da 1.32), e os pods só saem dele depois de mais 5 minutos (tolerations padrão), a não ser que você ajuste.
- **Misturar versões fora da política.** Um kubelet mais novo que o API server não é suportado e quebra de formas sutis.

## Checklist de domínio

- [ ] Você descreve o que o kubelet, o runtime e o kube-proxy fazem em um nó
- [ ] Você traça o caminho kubelet, CRI, containerd, shim e `runc`, e explica por que o `dockerd` saiu dele
- [ ] Você explica a remoção do dockershim na 1.24 e quando o `cri-dockerd` entra
- [ ] Você sabe que o kube-proxy programa o kernel e não encaminha pacotes nos modos iptables e nftables
- [ ] Você usa `crictl`, `kubectl describe node` e o log do kubelet para depurar um nó

## Para ir além

- [Kubernetes: componentes do nó](https://kubernetes.io/docs/concepts/architecture/#node-components)
- [Kubernetes: container runtimes e a CRI](https://kubernetes.io/docs/setup/production-environment/container-runtimes/)
- [Kubernetes: kube-proxy](https://kubernetes.io/docs/reference/command-line-tools-reference/kube-proxy/)
- [Kubernetes: despejo por pressão de recursos no nó](https://kubernetes.io/docs/concepts/scheduling-eviction/node-pressure-eviction/)
- [Kubernetes: depuração de nós com crictl](https://kubernetes.io/docs/tasks/debug/debug-cluster/crictl/)
