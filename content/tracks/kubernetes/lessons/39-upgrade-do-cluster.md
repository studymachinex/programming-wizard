> **Em uma frase:** atualizar um cluster é uma operação em ordem fixa (backup do etcd, **control plane primeiro, um minor por vez**, e depois cada node com `drain`, upgrade do kubelet e `uncordon`), limitada pela política de **version skew** (o kubelet pode ficar até três minors atrás do API server, nunca à frente) e ameaçada por duas coisas previsíveis: **APIs removidas** (manifestos que deixam de existir) e **PodDisruptionBudgets** que impedem o `drain`.

## O problema

O cluster está na 1.29 há dois anos: o que foi instalado "funcionou" e ninguém quis mexer. Hoje essa versão está fora de suporte, sem correções de segurança, e o provedor avisa que vai forçar a atualização. O time decide ir direto para a versão atual, e três coisas dão errado: o `kubeadm` recusa pular versões, o Helm chart do Ingress usa uma API que **já foi removida** e o deploy quebra, e, no meio do upgrade, o `kubectl drain` de um node fica parado por uma hora sem dizer por quê.

Nenhuma dessas surpresas é aleatória. O Kubernetes publica **três versões por ano**, cada uma com suporte de cerca de **14 meses**, o que significa que quem não atualiza pelo menos uma vez por ano fica sem suporte. A rotina de upgrade precisa ser **ensaiada e entediante**, e esta aula mostra cada degrau.

## Como funciona

### Versões e suporte

Uma versão do Kubernetes é `1.34.1`: **major.minor.patch**. Os *minors* (1.33, 1.34, 1.35) saem cerca de **três vezes por ano** e trazem funcionalidades e remoções; os *patches* (1.34.1, 1.34.2) trazem só correções e saem com frequência. O projeto mantém as **três versões minor mais recentes** com patches por cerca de **14 meses** cada (12 meses de suporte mais uma janela de dois meses para atualizar). Alguns provedores oferecem suporte estendido, pago, depois disso. A lição prática: planeje **um upgrade de minor a cada quatro a seis meses**, em vez de um grande salto a cada dois anos.

No laboratório, `kubectl get --raw /version` devolveu `"minor": "34"`, `"gitVersion": "v1.34.1+k3s1"` e também `"minCompatibilityMinor": "33"`: o próprio servidor informa a menor versão com a qual é compatível, um sinal do skew que vem a seguir.

### Version skew: quem pode ser mais velho do quê

A **política de version skew** diz quais componentes podem ter versões diferentes durante e depois de um upgrade. Em resumo, com o `kube-apiserver` na versão `1.N`:

| Componente | Versões aceitas |
|---|---|
| outras instâncias do **kube-apiserver** (HA) | `1.N` ou `1.N-1` (convivem durante o upgrade) |
| **kubelet** e **kube-proxy** | de `1.N-3` até `1.N`, **nunca mais novos** que o API server |
| **kube-controller-manager**, **kube-scheduler**, cloud-controller | `1.N` ou `1.N-1`, nunca mais novos |
| **kubectl** | de `1.N-1` até `1.N+1` |

Dois pontos de atenção. A janela de **três minors** para o kubelet (a regra era de dois antes da 1.28) é o que permite atualizar o control plane várias vezes e os nodes **depois**, mas não é um convite para esticar: quanto maior a diferença, menos testada e mais arriscada a combinação. E o **API server é o primeiro a subir**: um kubelet mais novo que o API server é proibido. Daí a ordem do upgrade: control plane, depois os nodes.

O control plane só sobe **um minor por vez**: da 1.31 para a 1.33, é preciso passar pela 1.32, e as ferramentas (kubeadm, os serviços gerenciados) recusam o salto. Os patches dentro de um minor podem ser saltados à vontade.

### A ordem do upgrade

1. **Leia as notas da versão** (os itens *Urgent Upgrade Notes* e as APIs removidas) e **ensaie em um cluster de teste** com os mesmos manifestos.
2. **Faça o backup do etcd** (aula 6). É o único jeito de voltar, porque o Kubernetes **não suporta downgrade** de control plane.
3. **Atualize o control plane**, um node de cada vez em um HA, começando por um.
4. **Atualize os complementos**: CNI, CoreDNS, kube-proxy (o kubeadm cuida dos dois últimos), CSI, ingress controller, metrics-server.
5. **Atualize os nodes**, um a um ou em lotes pequenos: `drain`, upgrade do kubelet, `uncordon`.

Com o **kubeadm**, o upgrade do primeiro node do control plane é:

```text
$ apt-get install -y kubeadm=1.34.2-1.1             # primeiro o próprio kubeadm
$ kubeadm upgrade plan                               # versões disponíveis, componentes e checagens
$ kubeadm upgrade apply v1.34.2                      # atualiza API server, controllers, scheduler, etcd e CoreDNS
$ kubectl drain cp-1 --ignore-daemonsets
$ apt-get install -y kubelet=1.34.2-1.1 kubectl=1.34.2-1.1
$ systemctl daemon-reload && systemctl restart kubelet
$ kubectl uncordon cp-1
```

Nos demais nodes do control plane e nos workers, o passo do meio é `kubeadm upgrade node` em vez de `apply`. O `plan` é seguro de rodar a qualquer momento: ele lista as versões para as quais é possível ir e avisa de configurações depreciadas. Nos serviços **gerenciados** (EKS, GKE, AKS) o provedor atualiza o control plane com um clique ou comando, e você cuida dos **grupos de nodes**, que costumam ser substituídos por **rolling** com nodes novos (*surge*): criar o node novo na versão nova, drenar o velho e removê-lo.

### drain, uncordon e o PodDisruptionBudget

O `kubectl drain <node>` faz duas coisas: **cordon** (marca o node como não agendável, o taint `unschedulable` da aula 38) e **evicta** os pods, um a um, pela API de eviction, que respeita o `terminationGracePeriodSeconds` e os **PodDisruptionBudgets** (aula 18). Os pods dos DaemonSets não saem (`--ignore-daemonsets`), e os que usam `emptyDir` pedem `--delete-emptydir-data`. Pods "soltos", sem controller, só saem com `--force` (e não voltam).

O PDB é o que protege a disponibilidade, e também o que **trava** o upgrade. No laboratório, um Deployment de **1 réplica** com um PDB `minAvailable: 1` bloqueou o drain até o tempo limite:

```text
$ kubectl drain 056c675470f9 --ignore-daemonsets --delete-emptydir-data --timeout=20s
evicting pod sched/api-6588678d9d-jwz8r
error when evicting pods/"api-6588678d9d-jwz8r" -n "sched" (will retry after 5s):
  Cannot evict pod as it would violate the pod's disruption budget.
...
error: unable to drain node "056c675470f9" due to error: ... global timeout reached: 20s
```

O drain **repete a cada 5 segundos** e, sem `--timeout`, espera para sempre. Os suspeitos de um drain parado, nesta ordem: um PDB que exige mais pods do que a aplicação pode perder (uma réplica com `minAvailable: 1`, ou `maxUnavailable: 0`); pods sem outro node onde reiniciar; um pod que não termina (finalizers, o `preStop` longo da aula 12). A correção certa é ajustar a **aplicação** (mais réplicas, um PDB coerente), e não `--disable-eviction`, que ignora os PDBs e derruba o serviço.

O `uncordon` devolve o node ao pool. Um detalhe: o scheduler **não rebalanceia** (aula 38): os pods que saíram foram para os outros nodes, e o node atualizado volta **vazio**, recebendo só os pods novos. Em upgrades em rodízio, o último node costuma terminar sem carga.

### APIs removidas

O Kubernetes tem uma **política de depreciação**: uma API GA fica disponível por pelo menos 12 meses (ou três versões) depois de depreciada; uma beta, por 9 meses (ou três versões). Depois disso, ela é **removida**, e quem ainda a usa leva um erro `no matches for kind ... in version ...`. Os casos que mais custaram caro:

| Removida em | API | Substituta |
|---|---|---|
| 1.22 | `extensions/v1beta1` e `networking.k8s.io/v1beta1` (Ingress) | `networking.k8s.io/v1` |
| 1.25 | `batch/v1beta1` (CronJob) | `batch/v1` |
| 1.25 | `policy/v1beta1` (PodDisruptionBudget e **PodSecurityPolicy**) | `policy/v1` e o Pod Security (aula 37) |
| 1.25 e 1.26 | `autoscaling/v2beta1` e `v2beta2` (HPA) | `autoscaling/v2` |
| 1.26, 1.29 e 1.32 | `flowcontrol.apiserver.k8s.io` v1beta1, v1beta2 e v1beta3 | `flowcontrol.apiserver.k8s.io/v1` |

A lista oficial está no guia de **Deprecated API Migration**. Mesmo as depreciações que ainda não removeram nada avisam: no laboratório, `kubectl get endpoints` respondeu `Warning: v1 Endpoints is deprecated in v1.33+; use discovery.k8s.io/v1 EndpointSlice`, e o API server contou o uso em uma métrica:

```text
apiserver_requested_deprecated_apis{group="",removed_release="",resource="endpoints",subresource="",version="v1"} 1
```

Na prática, o **antes do upgrade** é uma varredura em **três lugares**:

- **O cluster em uso:** a métrica `apiserver_requested_deprecated_apis` (com `removed_release` preenchido, é uma API que desaparece em uma versão conhecida) e os avisos do `kubectl`, nos logs de auditoria.
- **Os manifestos e os charts no Git:** o `pluto` (Fairwinds) e o `kubent` varrem manifestos, releases Helm e o cluster atrás de APIs depreciadas ou removidas.
- **Os operadores e os CRDs:** um operador antigo pode usar APIs removidas por baixo; atualize-os **antes** do cluster, lendo a matriz de compatibilidade deles.

Para corrigir um manifesto, o plugin `kubectl convert` (`kubectl-convert`) converte entre versões de API. Releases Helm que guardaram um manifesto removido precisam do plugin `helm mapkubeapis`.

### Versão certa, em Java

O programa abaixo é uma **conferência de skew** e um plano de upgrade: dada a versão do API server, os nodes e o alvo, diz o que está fora da política e a sequência de minors do control plane.

```java
import java.util.ArrayList;
import java.util.List;

public class PoliticaDeVersoes {
    record Versao(int major, int minor, int patch) {
        static Versao de(String s) {
            String[] p = s.replaceFirst("^v", "").split("[.+-]"); // 1.34.1+k3s1 -> 1, 34, 1, k3s1
            return new Versao(Integer.parseInt(p[0]), Integer.parseInt(p[1]), p.length > 2 ? Integer.parseInt(p[2]) : 0);
        }
        @Override public String toString() { return "v" + major + "." + minor + "." + patch; }
    }

    static final int SKEW_KUBELET = 3; // desde a 1.28

    /** O kubelet não pode ser mais novo que o API server nem ter mais de 3 minors de atraso. */
    static String conferirKubelet(Versao apiServer, String nome, Versao kubelet) {
        int dif = apiServer.minor() - kubelet.minor();
        if (dif < 0) return nome + " " + kubelet + ": MAIS NOVO que o API server (proibido)";
        if (dif > SKEW_KUBELET) return nome + " " + kubelet + ": " + dif + " minors atrás (máximo " + SKEW_KUBELET + ")";
        return null;
    }

    /** O control plane sobe um minor por vez: 1.31 -> 1.32 -> 1.33. */
    static List<String> etapasDoControlPlane(Versao atual, Versao alvo) {
        List<String> etapas = new ArrayList<>();
        for (int m = atual.minor() + 1; m <= alvo.minor(); m++) etapas.add("1." + m);
        return etapas;
    }

    public static void main(String[] args) {
        Versao api = Versao.de("v1.34.1");
        String[][] nodes = {{"cp-1", "v1.34.1"}, {"w-1", "v1.31.9"}, {"w-2", "v1.30.4"}, {"w-3", "v1.35.0"}};
        for (String[] n : nodes) {
            String problema = conferirKubelet(api, n[0], Versao.de(n[1]));
            System.out.println(problema == null ? n[0] + " " + n[1] + ": ok" : problema);
        }
        System.out.println("control plane 1.31 -> 1.34: " + etapasDoControlPlane(Versao.de("1.31.0"), Versao.de("1.34.0")));
        System.out.println("depois de cada etapa de control plane, os kubelets antigos precisam continuar a até 3 minors de distância");
    }
}
```

A saída mostra o `w-1` dentro da janela (3 minors), o `w-2` fora dela (4 minors atrás), o `w-3` proibido (mais novo que o API server) e o roteiro `[1.32, 1.33, 1.34]` para o control plane.

## Na prática

- **Crie uma rotina, não um evento.** Atualize um minor a cada quatro a seis meses, primeiro em um cluster de desenvolvimento, depois em homologação, por último em produção, com os mesmos passos.
- **Faça o `plan` e a varredura de APIs antes.** `kubeadm upgrade plan`, `pluto` ou `kubent` e a métrica `apiserver_requested_deprecated_apis`, no CI do repositório de manifestos, antes que o problema chegue ao cluster.
- **Prepare as aplicações para o drain.** Pelo menos **2 réplicas** em serviços que precisam ficar no ar, PDB com `maxUnavailable: 1` (e nunca um que bloqueie 100%), `readiness` honesta (aula 16), `preStop` e graceful shutdown (aula 12) e espalhamento por nodes e zonas (aula 38). O drain só é seguro quando a aplicação é tolerante a perder um pod.
- **Para uma frota de nodes, prefira a substituição.** Em vez de atualizar nodes no lugar, crie nodes novos na versão nova e drene os antigos (*blue-green de nodes*): o rollback é parar de usar os nodes novos, e a imagem do node é imutável.
- **Tenha plano de volta.** O control plane não retrocede: o backup do etcd restaura o **estado**, mas não desfaz uma mudança de versão de binários; o plano é um cluster de reserva ou a capacidade de recriar tudo pelo GitOps (aula 41).
- **Observe durante o upgrade.** Latência e erros dos serviços, o `kubectl get nodes` (as versões) e os pods fora de `Running` em todos os namespaces. Atualize os nodes em lotes pequenos e pare ao primeiro sinal anormal.
- **Em serviços gerenciados**, confira as versões suportadas e as datas de fim de suporte do provedor, que pode atualizar à força depois do prazo.

## Armadilhas comuns

- **Pular minors.** O control plane exige um minor por vez; planeje uma sequência, não um salto.
- **Atualizar nodes antes do control plane.** Um kubelet mais novo que o API server é proibido.
- **Deixar o skew crescer.** Três minors é o limite do kubelet, não um objetivo: nodes antigos demais perdem suporte e correções.
- **Descobrir as APIs removidas no dia do upgrade.** Varra manifestos, charts e operadores antes; um Ingress `v1beta1` num chart antigo é o clássico.
- **PDB que bloqueia tudo.** `minAvailable: 1` com uma réplica ou `maxUnavailable: 0` deixa o drain parado para sempre; ajuste a aplicação e o PDB, e use `--timeout`.
- **Usar `--disable-eviction` ou `--force` para destravar.** Ignoram os PDBs ou removem pods sem controller; a correção é na aplicação.
- **Esquecer os complementos.** CNI, CSI, ingress controller e CoreDNS têm matriz de compatibilidade própria.
- **Não ter backup do etcd.** Sem downgrade, o backup (testado) é o único plano de volta.

## Checklist de domínio

- [ ] Você descreve o ciclo de versões (três minors por ano, cerca de 14 meses de suporte)
- [ ] Você aplica a política de skew (kubelet até três minors atrás, nunca à frente; control plane um minor por vez)
- [ ] Você sabe a sequência do `kubeadm` (plan, apply, drain, kubelet, uncordon) e como os serviços gerenciados diferem
- [ ] Você explica `drain` e `uncordon` e diagnostica um drain parado por PDB
- [ ] Você acha APIs depreciadas e removidas no cluster, nos manifestos e nos operadores
- [ ] Você monta um roteiro de upgrade com backup, ensaio e plano de volta

## Para ir além

- [Kubernetes: Version Skew Policy](https://kubernetes.io/releases/version-skew-policy/)
- [Kubernetes: Upgrade kubeadm clusters](https://kubernetes.io/docs/tasks/administer-cluster/kubeadm/kubeadm-upgrade/)
- [Kubernetes: Deprecated API Migration Guide](https://kubernetes.io/docs/reference/using-api/deprecation-guide/)
- [Kubernetes: Safely Drain a Node](https://kubernetes.io/docs/tasks/administer-cluster/safely-drain-node/)
- [Kubernetes: Releases e períodos de suporte](https://kubernetes.io/releases/patch-releases/)
