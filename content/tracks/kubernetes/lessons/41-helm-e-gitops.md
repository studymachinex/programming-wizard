> **Em uma frase:** o **Helm** empacota os manifestos de uma aplicação em um **chart** parametrizado por **values** e instala cada instância como uma **release** com revisões e **rollback**; o **GitOps** vai além e faz o **Git ser a fonte da verdade**, com um agente dentro do cluster (**Argo CD** ou **Flux**) que **puxa** o estado do repositório e o reconcilia continuamente com o cluster, detectando **drift** e aplicando `sync`, `self-heal` e `prune`.

## O problema

A `loja` tem dev, homologação e produção, e uma pasta de YAMLs para cada: 40 arquivos quase iguais, com diferenças escondidas no meio (réplicas, domínios, uma variável). Alguém corrige um bug na produção com `kubectl edit` de madrugada e esquece de levar a mudança para o repositório; seis meses depois, ninguém sabe por que a produção tem `replicas: 7` e a homologação, `2`. O pipeline aplica com `kubectl apply` usando um token de `cluster-admin` guardado no CI, e um rollback é "reverter o commit e rodar tudo de novo, e rezar".

Há dois problemas distintos. O primeiro é **empacotar e parametrizar** (o mesmo conjunto de manifestos, com valores diferentes por ambiente) e **versionar a instalação** (voltar à versão anterior com um comando): é o Helm. O segundo é **garantir que o cluster seja o que o Git diz**, sem credenciais de cluster no CI e sem divergência silenciosa: é o GitOps.

## Como funciona

### Chart, values e release

Um **chart** é uma pasta com um formato fixo:

```text
loja/
  Chart.yaml          # nome, versão do chart e versão da aplicação (appVersion)
  values.yaml         # os valores padrão: o contrato do chart
  templates/
    deployment.yaml   # manifestos com {{ .Values.replicaCount }}, {{ include "loja.fullname" . }}...
    service.yaml
    _helpers.tpl      # funções de template reutilizáveis
```

Os templates são arquivos Go template: `replicas: {{ .Values.replicaCount }}` vira `replicas: 3` quando o valor é 3. Os **values** têm uma ordem de precedência: o `values.yaml` do chart, depois os arquivos de `-f`, depois `--set` (o último vence). É o mecanismo que separa o que é **igual** (o chart) do que **muda** por ambiente (um `values-prod.yaml`).

Uma **release** é uma instalação nomeada de um chart em um namespace. Cada `helm install` ou `helm upgrade` cria uma **revisão** numerada, e o estado fica guardado no próprio cluster, em um Secret do tipo `helm.sh/release.v1` por revisão. No laboratório (Helm 4.3.2 contra o k3s):

```text
$ kubectl -n helm-lab get secrets
NAME                         TYPE                 DATA   AGE
sh.helm.release.v1.loja.v1   helm.sh/release.v1   1      70s
sh.helm.release.v1.loja.v2   helm.sh/release.v1   1      54s
...
```

O Helm 3 não tem servidor: o cliente fala direto com a API, com as **suas** credenciais (o Helm 2 tinha o Tiller, um componente dentro do cluster com permissões amplas, que foi o motivo da reescrita). Os comandos do dia a dia:

| Comando | O que faz |
|---|---|
| `helm template loja ./loja -f values-prod.yaml` | renderiza os manifestos **sem instalar** (para revisar e para o CI) |
| `helm lint ./loja` | valida o chart |
| `helm upgrade --install loja ./loja -n loja -f values-prod.yaml` | instala se não existe, atualiza se existe (idempotente) |
| `helm history loja -n loja` | lista as revisões |
| `helm rollback loja 2 -n loja` | volta ao estado da revisão 2 |
| `helm get values loja -n loja` | os valores aplicados |

### O laboratório: instalar, quebrar e voltar

O chart `loja` (gerado por `helm create`, com uma nginx) foi instalado com 2 réplicas, atualizado para 3 e, depois, atualizado com uma tag de imagem inexistente:

```text
$ helm upgrade --install loja ./loja -n helm-lab --create-namespace --set replicaCount=2 --set image.tag=1.27-alpine --wait
Release "loja" does not exist. Installing it now.
STATUS: deployed
REVISION: 1

$ helm upgrade loja ./loja -n helm-lab --reuse-values --set image.tag=1.99-inexistente --wait --timeout 40s
Error: UPGRADE FAILED: resource Deployment/helm-lab/loja not ready. status: InProgress, message: Updated: 1/3
context deadline exceeded

$ helm history loja -n helm-lab
REVISION  UPDATED                   STATUS      CHART       DESCRIPTION
1         Tue Dec  1 00:52:23 2026  superseded  loja-0.1.0  Install complete
2         Tue Dec  1 00:52:39 2026  deployed    loja-0.1.0  Upgrade complete
3         Tue Dec  1 00:52:43 2026  failed      loja-0.1.0  Upgrade "loja" failed: resource Deployment/helm-lab/loja not ready...
```

A revisão 3 ficou `failed`, e o `kubectl get pods` mostrou 3 pods antigos `Running` e 1 pod novo em `ImagePullBackOff`: o rolling update (aula 14) **protegeu** o serviço, mas a release ficou em estado de falha. O `helm rollback loja 2` criou a **revisão 4**, com a descrição `Rollback to 2`: o rollback **não apaga** a história, ele acrescenta uma revisão cujo conteúdo é o da 2.

Em vez de reverter manualmente, as pipelines usam a opção que faz o upgrade falhar **e voltar sozinho**. No Helm 3 era `--atomic`. No laboratório, no Helm 4, o `--atomic` respondeu `Flag --atomic has been deprecated, use --rollback-on-failure instead`, e a falha terminou com `release loja failed, and has been rolled back due to rollback-on-failure being set` (a revisão 5 `failed` e a 6 `Rollback to 4`).

### Helm 3 e Helm 4

O **Helm 4** foi lançado como versão estável em novembro de 2025 (no laboratório, a 4.3.2; o Helm 3 continua recebendo versões). As mudanças que importam: um sistema de plugins redesenhado (com plugins WebAssembly, e os *post-renderers* agora são plugins), **server-side apply** como opção de aplicação (`--server-side`), a espera por recursos baseada no `kstatus` (a mensagem `status: InProgress, message: Updated: 1/3` acima vem daí; `--wait` usa a estratégia `watcher`), e flags renomeadas (`--atomic` virou `--rollback-on-failure`, e `--force` virou `--force-replace`). Os charts com `apiVersion: v2`, que são quase todos, continuam suportados. O próprio projeto avisa que há mudanças incompatíveis na CLI e na saída: **teste o seu fluxo** antes de trocar a versão do Helm do pipeline.

Dois recursos que valem uma menção: os **hooks** (anotações `helm.sh/hook: pre-upgrade` em um Job, para rodar uma migração de banco antes do upgrade) e os **subcharts** (dependências, como um PostgreSQL de desenvolvimento). Charts são distribuídos em repositórios ou, cada vez mais, em registries **OCI** (`helm push` e `oci://`), o mesmo registry das imagens. A alternativa mais leve ao Helm é o **Kustomize** (`kubectl apply -k`), que não tem templates: aplica *overlays* (patches) sobre uma base. Os dois se combinam, e a escolha comum é Helm para o que vem de terceiros e Kustomize (ou Helm próprio) para as aplicações da casa.

### GitOps: o Git como fonte da verdade

O Helm resolve a instalação, mas o `helm upgrade` continua sendo um **comando imperativo** rodado por alguém (ou pelo CI) com credenciais do cluster. O **GitOps** troca isso por quatro princípios (do projeto OpenGitOps): o estado desejado é **declarativo**, **versionado e imutável** (no Git), **puxado automaticamente** por um agente e **reconciliado continuamente**. É o laço da aula 1 (`spec` contra `status`), agora com o repositório como `spec`.

O modelo de **pull** é o ganho de segurança: o agente (Argo CD, Flux) roda **dentro** do cluster e lê o Git; o CI nunca recebe credenciais do cluster. O fluxo típico separa os repositórios: o do **código** (que o CI testa, constrói e publica como imagem) e o de **configuração** (os manifestos ou os values por ambiente). O CI, ao publicar a imagem `1.4.2`, abre um commit ou um pull request no repositório de configuração trocando a tag; **o merge é o deploy**, e o **rollback é um `git revert`**, com histórico e revisão.

O **Argo CD** descreve cada aplicação como um objeto `Application`:

```yaml
apiVersion: argoproj.io/v1alpha1
kind: Application
metadata:
  name: loja
  namespace: argocd
spec:
  project: default
  source:
    repoURL: https://git.exemplo.com/time/config-loja.git
    targetRevision: main
    path: charts/loja                      # um chart Helm, ou manifestos, ou um overlay do Kustomize
    helm:
      valueFiles: [values-prod.yaml]
  destination:
    server: https://kubernetes.default.svc
    namespace: loja
  syncPolicy:
    automated:
      prune: true        # apaga do cluster o que saiu do Git
      selfHeal: true     # desfaz mudanças feitas direto no cluster
    syncOptions: [CreateNamespace=true]
```

O Argo CD compara o que o Git renderiza com o que está no cluster e informa **Synced** ou **OutOfSync**, e **Healthy**, **Progressing** ou **Degraded**. Os três verbos que definem o comportamento: **sync** (aplicar o Git no cluster), **self-heal** (reverter o que alguém mudou à mão: o `kubectl edit` da madrugada some em segundos) e **prune** (remover o que o Git não tem mais, sem o que um recurso apagado do repositório ficaria vivo para sempre). O **Flux** chega ao mesmo lugar com outros objetos: um `GitRepository` (a fonte) e um `Kustomization` ou `HelmRelease` (o que aplicar), operados por controllers separados.

### O laço, em Java

O programa abaixo é a reconciliação em miniatura, a mesma ideia do exercício `k8s-loop-de-reconciliacao`, com as duas opções que definem o comportamento de um agente GitOps. O "Git" é um mapa de recursos para imagens; o "cluster", outro mapa:

```java
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;

public class Gitops {
    /**
     * Calcula as ações para levar o cluster ao estado do Git.
     * automatico: o sync automático está ligado. mudouNoGit: houve um commit novo (e não só drift).
     */
    static List<String> reconciliar(Map<String, String> git, Map<String, String> cluster, boolean automatico, boolean selfHeal, boolean prune, boolean mudouNoGit) {
        boolean aplica = automatico && (mudouNoGit || selfHeal); // commit novo sincroniza; drift só com self-heal
        List<String> acoes = new ArrayList<>();
        Map<String, String> todos = new TreeMap<>(git);
        cluster.keySet().forEach(k -> todos.putIfAbsent(k, null));
        for (String nome : todos.keySet()) {
            String desejado = git.get(nome), atual = cluster.get(nome);
            if (desejado != null && atual == null) {
                acoes.add(aplica ? "criar " + nome + " (" + desejado + ")" : "OutOfSync: " + nome + " está no Git e falta no cluster");
            } else if (desejado != null && !desejado.equals(atual)) {
                String detalhe = nome + ": " + atual + " -> " + desejado;
                acoes.add(aplica ? "atualizar " + detalhe + (mudouNoGit ? "" : "  (self-heal do drift)") : "OutOfSync: " + detalhe);
            } else if (desejado == null) {
                acoes.add(automatico && prune ? "apagar " + nome + " (prune)" : "OutOfSync: " + nome + " não está no Git");
            }
        }
        return acoes;
    }

    public static void main(String[] args) {
        Map<String, String> git = Map.of("web", "loja/web:1.4.2", "api", "loja/api:2.0.1", "worker", "loja/worker:1.0.0");
        Map<String, String> cluster = Map.of("web", "loja/web:1.4.1", "api", "loja/api:2.0.9", "antigo", "loja/legado:0.1");
        System.out.println("-- commit novo no Git, automático com prune e self-heal");
        reconciliar(git, cluster, true, true, true, true).forEach(a -> System.out.println("  " + a));
        System.out.println("-- só drift (ninguém commitou), automático com self-heal");
        reconciliar(git, cluster, true, true, true, false).forEach(a -> System.out.println("  " + a));
        System.out.println("-- só drift, automático sem self-heal nem prune");
        reconciliar(git, cluster, true, false, false, false).forEach(a -> System.out.println("  " + a));
        System.out.println("-- sync manual: tudo OutOfSync até alguém sincronizar");
        reconciliar(git, cluster, false, false, false, true).forEach(a -> System.out.println("  " + a));
        System.out.println("-- idempotente: segunda rodada, cluster igual ao Git");
        System.out.println("  " + reconciliar(git, git, true, true, true, false));
    }
}
```

A saída mostra quatro comportamentos. Com um **commit novo**, o `web` vai para `1.4.2`, o `api` (em que alguém pôs `2.0.9` à mão: o **drift**) volta para `2.0.1`, o `worker` é criado e o `antigo` é apagado pelo `prune`. Com **só drift** e `self-heal` ligado, as mesmas correções acontecem, marcadas como self-heal. Sem `self-heal` e `prune`, o agente apenas aponta as diferenças, e o recurso a mais fica `OutOfSync`. Com o sync manual, tudo é `OutOfSync` até alguém sincronizar. E, quando o cluster já é igual ao Git, a lista é vazia: o laço é **idempotente**.

## Na prática

- **Separe os repositórios** de código e de configuração, e deixe o CI atualizar a tag **no repositório de configuração**, por commit ou pull request. O histórico do Git passa a ser o histórico de deploys, com autor e revisão.
- **Um chart por aplicação, values por ambiente.** `values.yaml` com padrões seguros e `values-dev.yaml`, `values-prod.yaml` com as diferenças, e o `helm template` no CI para revisar o que será aplicado. Valide os manifestos renderizados contra o cluster (`kubectl apply --dry-run=server`) e contra as APIs removidas da aula 39.
- **Segredos fora do Git em texto claro** (aula 27). Use **Sealed Secrets**, **SOPS** ou o **External Secrets Operator**, que buscam o valor em um cofre; o Git guarda só a referência (ou o segredo cifrado).
- **Ative `self-heal` e `prune` com consciência.** O self-heal elimina o drift, mas **bloqueia a correção de emergência feita com `kubectl`**: o time precisa de um caminho rápido (um commit direto na branch de produção, ou uma pausa temporária da sincronização). O prune exige certeza do que o repositório contém.
- **Cuidado com campos que outros controllers mudam.** O `replicas` de um Deployment com HPA (aula 30) é alterado pelo autoscaler, e o Argo CD (ou o Flux) o reverteria a cada sincronização: configure `ignoreDifferences` (ou deixe o campo fora do manifesto).
- **Entrega progressiva por cima.** O Argo Rollouts e o Flagger acrescentam canário e blue-green, com análise de métricas, ao que a aula 23 fez só com Services.
- **Observe a sincronização.** Alerte sobre aplicações `OutOfSync` por muito tempo e sobre `Degraded`; o estado do GitOps é um painel de saúde do cluster.

## Armadilhas comuns

- **`kubectl edit` em produção com GitOps ligado.** Com self-heal, a mudança é revertida; sem ele, vira drift que ninguém vê. O ajuste vai pelo Git.
- **Apagar do Git sem `prune`.** O recurso continua vivo no cluster, órfão, e a sincronização acusa `OutOfSync` para sempre.
- **Dados sensíveis em `values.yaml` no repositório.** Qualquer pessoa com leitura do Git os lê, para sempre, no histórico.
- **`helm upgrade --install` sem `--wait` (ou `--rollback-on-failure`) no pipeline.** A release é marcada como `deployed` antes de os pods ficarem prontos.
- **Misturar Helm imperativo e GitOps no mesmo recurso.** Duas fontes de verdade que se contradizem; escolha uma.
- **Migrar para o Helm 4 sem testar.** As flags e a saída mudaram, e o server-side apply altera como conflitos são resolvidos; valide os pipelines.
- **Charts sem `values.schema.json`.** Um valor com o tipo errado só falha na renderização, e um erro de digitação em `--set` passa em silêncio; o schema valida a entrada.
- **Esquecer o `ignoreDifferences` com HPA.** O GitOps e o autoscaler brigam pelo campo `replicas`.

## Checklist de domínio

- [ ] Você descreve a estrutura de um chart e a precedência dos values
- [ ] Você usa `helm upgrade --install`, `history` e `rollback`, e sabe que o rollback cria uma nova revisão
- [ ] Você sabe onde a release é guardada e o que mudou do Helm 2 (Tiller) ao 3 e ao 4
- [ ] Você enuncia os princípios do GitOps e a vantagem do modelo pull
- [ ] Você explica `sync`, `self-heal`, `prune` e `drift`, e escreve um `Application` do Argo CD
- [ ] Você trata segredos, HPA e correções de emergência dentro de um fluxo GitOps

## Para ir além

- [Helm: documentação](https://helm.sh/docs/)
- [Helm: guia de templates do chart](https://helm.sh/docs/chart_template_guide/)
- [Argo CD: Getting Started](https://argo-cd.readthedocs.io/en/stable/getting_started/)
- [Flux: conceitos](https://fluxcd.io/flux/concepts/)
- [OpenGitOps: princípios](https://opengitops.dev/)
