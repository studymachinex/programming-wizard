> **Em uma frase:** o **kind** (Kubernetes in Docker) cria um cluster completo, com control plane e workers, em que **cada nó é um container Docker** rodando systemd, containerd e kubelet, e é o `kubeadm` que, por dentro desses containers, gera os certificados, sobe os componentes como pods estáticos e junta os nós; ver isso funcionando em um notebook é a forma mais barata de ver como um cluster de produção é montado.

## O problema

Estudar Kubernetes só lendo é como estudar Docker sem rodar `docker run`: os conceitos não grudam. Mas montar um cluster de verdade exige três máquinas, uma rede entre elas, certificados e um bom tempo de configuração. O Docker Desktop e o Rancher Desktop oferecem um cluster de um nó com um clique, o que serve para testar um manifesto, mas esconde tudo o que importa: onde estão os componentes, como o nó entra no cluster, o que acontece quando um deles cai.

O kind resolve a lacuna. Ele foi criado para testar o próprio Kubernetes e é muito usado em CI (um cluster descartável por pipeline). A recompensa de estudo é grande: o cluster tem a **mesma estrutura** de um cluster `kubeadm` comum, só que cada "máquina" é um container que você inspeciona com `docker exec`.

## Como funciona

### Nós que são containers

O kind usa uma imagem especial, a `kindest/node`, que traz o necessário para ser uma "mini-máquina": **systemd** como processo 1, **containerd** como runtime, **kubelet** e o `kubeadm`, mais os binários e as imagens do control plane já embutidos (para subir sem internet). Cada nó roda **privilegiado** e se comporta como uma VM leve. Dentro de um nó, o containerd cria os containers dos pods: containers dentro de um container, aninhados no mesmo kernel do host.

Com a configuração padrão (`kind create cluster`), o resultado é um cluster de **um nó** chamado `kind`, com contexto `kind-kind` no seu kubeconfig. Para estudar distribuição, descreva mais nós:

```yaml
kind: Cluster
apiVersion: kind.x-k8s.io/v1alpha4
nodes:
  - role: control-plane
    extraPortMappings:
      - containerPort: 30080
        hostPort: 8080
  - role: worker
  - role: worker
```

```bash
kind create cluster --name estudo --config kind.yaml
kubectl cluster-info --context kind-estudo
docker ps --format '{{.Names}}\t{{.Image}}'
```

A última linha mostra os nós como containers comuns (formato de exemplo):

```text
estudo-worker2          kindest/node:<versão>
estudo-worker           kindest/node:<versão>
estudo-control-plane    kindest/node:<versão>
```

O API server do control plane escuta em `6443` **dentro** do container; o kind publica essa porta em `127.0.0.1` com um número aleatório e grava no kubeconfig. O `extraPortMappings` do exemplo faz o mesmo para a porta 30080, para você alcançar um Service do tipo NodePort pelo `localhost:8080`. Com três control planes, o kind sobe também um container de balanceamento (HAProxy) na frente dos API servers.

### O que o kubeadm faz

O `kubeadm` é a ferramenta oficial para formar um cluster a partir de máquinas. Em vez de um instalador monolítico, ele executa **fases**, e o kind as roda dentro do container do control plane. Em ordem, o `kubeadm init`:

1. **Preflight:** confere requisitos (runtime, portas, swap).
2. **Certificados:** gera uma autoridade certificadora e os certificados dos componentes em `/etc/kubernetes/pki`: `ca.crt` e `ca.key`, o certificado do `apiserver`, os de cliente do kubelet e uma CA própria para o **etcd** em `/etc/kubernetes/pki/etcd`.
3. **Kubeconfigs:** cria `admin.conf`, `kubelet.conf`, `controller-manager.conf` e `scheduler.conf` em `/etc/kubernetes`.
4. **Pods estáticos:** escreve os manifestos de `kube-apiserver`, `kube-controller-manager`, `kube-scheduler` e `etcd` em `/etc/kubernetes/manifests`. O kubelet, que já roda como serviço, lê o diretório e **sobe o control plane**: o problema do ovo e da galinha se resolve porque o kubelet não precisa do API server para iniciar pods estáticos.
5. **Marca o nó:** aplica o *taint* `node-role.kubernetes.io/control-plane:NoSchedule`, para que pods de aplicação não caiam nele (o kind remove o taint quando o cluster tem um nó só).
6. **Token e addons:** cria o token de bootstrap e instala o **CoreDNS** e o **kube-proxy**. O **CNI** não vem do kubeadm: o kind instala o seu (o `kindnet`), e em um cluster comum você aplica um (Calico, Cilium, Flannel).

Os workers entram com `kubeadm join <endereço:6443> --token ... --discovery-token-ca-cert-hash sha256:...`. O token prova que o nó foi autorizado, e o *hash* da CA impede que ele confie num API server falso. Depois, o kubelet do worker usa um certificado emitido para ele e passa a renovar a Lease do nó.

Para ver isso com os próprios olhos:

```bash
docker exec estudo-control-plane ls /etc/kubernetes/manifests
docker exec estudo-control-plane ls /etc/kubernetes/pki
kubectl -n kube-system get pods -o wide
```

A primeira lista `etcd.yaml`, `kube-apiserver.yaml`, `kube-controller-manager.yaml` e `kube-scheduler.yaml`; a segunda, os certificados. No `get pods`, os pods estáticos aparecem com o nome do nó como sufixo (`etcd-estudo-control-plane`): são **espelhos** (*mirror pods*) que o kubelet cria no API server só para que você os enxergue; apagá-los pelo `kubectl` não os derruba.

## Na prática

Um fluxo de trabalho típico com o kind, do código ao cluster:

```bash
docker build -t loja-api:dev .
kind load docker-image loja-api:dev --name estudo
kubectl create deployment loja-api --image=loja-api:dev
```

Duas armadilhas aparecem logo. A primeira: a imagem construída no Docker do host **não existe** para o containerd de dentro do nó, por isso o `kind load docker-image` (ele exporta a imagem e a importa em cada nó). A segunda: com a tag `:latest` o padrão de `imagePullPolicy` é `Always` e o kubelet tentará baixá-la de um registry que não a tem; use uma tag explícita (`:dev`), que leva `IfNotPresent`.

Para derrubar e recriar o ambiente em segundos, `kind delete cluster --name estudo` apaga os containers e remove o contexto do kubeconfig. Isso torna o kind ideal para **experimentar falhas** que você jamais faria em um cluster real: `docker stop estudo-worker` simula a queda de um nó; o node controller o marcará `NotReady` e, depois do prazo, os pods serão recriados nos outros nós.

Compare as opções locais antes de escolher:

| Ferramenta | Como é um nó | Ponto forte |
|---|---|---|
| kind | container Docker com kubeadm | vários nós, cópia fiel do kubeadm, ótimo em CI |
| minikube | VM ou container | addons prontos, drivers variados |
| k3d / k3s | container com o k3s | muito leve, mas o k3s troca peças (SQLite no lugar do etcd) |
| Docker/Rancher Desktop | uma VM | um clique, um nó só |

Nenhuma delas é produção. Em produção, o `kubeadm` roda direto em máquinas (ou VMs), com um balanceador na frente de 3 ou 5 control planes, ou você usa o serviço gerenciado do provedor.

## Armadilhas comuns

- **Esquecer de carregar a imagem.** O pod fica em `ErrImagePull` com uma imagem que "existe" no seu `docker images`. Use `kind load docker-image` ou um registry local.
- **Deixar o cluster consumir a máquina inteira.** Cada nó é um container com kubelet e containerd; três nós já ocupam algo na casa de 1 a 2 GB. No Docker Desktop, confira a memória da VM.
- **Confundir contextos.** Um `kind create cluster` troca o contexto atual do kubeconfig. Rode `kubectl config current-context` antes de aplicar qualquer coisa, para não mirar no cluster errado.
- **Certificados vencidos em um cluster `kubeadm` de longa vida.** Os certificados dos componentes valem **1 ano** e a CA, 10. Sem uma atualização do cluster no período, o control plane para: o API server, o scheduler, o controller-manager e o `admin.conf` passam a usar certificados vencidos (o certificado de cliente do kubelet se renova sozinho). `kubeadm certs check-expiration` mostra os prazos, e o upgrade renova os certificados.
- **Tratar o kind como produção.** Um nó é um container de um host só: se o Docker cai, o "cluster" inteiro cai, e não há alta disponibilidade real nem discos de verdade.
- **Editar manifestos de pods estáticos sem cuidado.** Salvar um `kube-apiserver.yaml` com erro derruba o API server; o kubelet reinicia o pod a cada alteração do arquivo.

## Checklist de domínio

- [ ] Você descreve o que há dentro de um nó do kind (systemd, containerd, kubelet) e por que ele é privilegiado
- [ ] Você enumera as fases do `kubeadm init` e o papel de `/etc/kubernetes/pki` e `/etc/kubernetes/manifests`
- [ ] Você explica como o control plane sobe como pods estáticos sem um API server
- [ ] Você sabe como um worker prova que pode entrar (token e hash da CA)
- [ ] Você carrega uma imagem local em um cluster kind e sabe por que isso é necessário

## Para ir além

- [kind: guia de início rápido](https://kind.sigs.k8s.io/docs/user/quick-start/)
- [kind: configuração de clusters (nós, port mappings, alta disponibilidade)](https://kind.sigs.k8s.io/docs/user/configuration/)
- [kind: carregar imagens locais](https://kind.sigs.k8s.io/docs/user/quick-start/#loading-an-image-into-your-cluster)
- [Kubernetes: criar um cluster com o kubeadm](https://kubernetes.io/docs/setup/production-environment/tools/kubeadm/create-cluster-kubeadm/)
- [Kubernetes: gerenciar certificados com o kubeadm](https://kubernetes.io/docs/tasks/administer-cluster/kubeadm/kubeadm-certs/)
