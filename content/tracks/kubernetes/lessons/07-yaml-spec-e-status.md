> **Em uma frase:** todo objeto do Kubernetes tem a mesma anatomia (`apiVersion`, `kind`, `metadata`, `spec` e `status`), em que o **`spec`** é o que você deseja e o **`status`** é o que os controllers observaram; saber ler as pontes entre os dois (`metadata.generation` e `status.observedGeneration`), usar a `resourceVersion` para evitar sobrescritas e consultar o `kubectl explain` é o que torna o YAML algo que você entende, e não algo que copia.

## O problema

A maioria das pessoas aprende Kubernetes copiando YAML. Funciona até o primeiro erro: `unknown field "replica"`, uma indentação que muda o significado, um campo que "não pega" depois do `apply`. Sem o modelo mental do objeto, cada falha vira busca no Stack Overflow.

Há uma pergunta mais profunda por trás do YAML: se você pode editar um objeto, e os controllers também escrevem nele, como evitar que um apague a alteração do outro? E como um script sabe que o cluster **já processou** a mudança que você acabou de aplicar? As respostas estão em campos que quase ninguém lê, e que esta aula coloca no centro.

## Como funciona

### As cinco partes

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
  namespace: time-b
  labels:
    app: web
  annotations:
    time: pagamentos
spec:
  replicas: 2
  selector:
    matchLabels:
      app: web
  template:
    metadata:
      labels:
        app: web
    spec:
      containers:
        - name: web
          image: nginx:alpine
status: {}
```

- **`apiVersion` e `kind`** dizem **qual tipo** de objeto é, e em qual grupo e versão da API ele vive (`apps/v1`, `v1`, `batch/v1`; aula 5). Eles escolhem o endereço REST e o esquema de validação.
- **`metadata`** identifica o objeto: `name`, `namespace`, `labels`, `annotations` e campos que o **servidor** preenche (`uid`, `creationTimestamp`, `resourceVersion`, `generation`, `ownerReferences`, `managedFields`).
- **`spec`** é o estado desejado. A forma dele depende do `kind`.
- **`status`** é o estado observado, escrito pelos controllers (ou pelo kubelet, no caso do pod). Você pode incluir `status` no YAML, mas o API server o ignora na criação.

Alguns tipos não têm `spec`: o `ConfigMap` e o `Secret` têm `data`, e o `Namespace` tem pouco além do nome. O `kubectl explain` (abaixo) mostra a forma de cada um.

### `generation` e `observedGeneration`

Como um script sabe se o controller já **enxergou** a sua mudança? Comparando duas contagens:

- `metadata.generation` é um inteiro que o API server **incrementa a cada alteração do `spec`** (não conta mudança de rótulos nem de `status`).
- `status.observedGeneration` é a geração que o **controller** processou por último.

Enquanto `observedGeneration < generation`, o `status` ainda descreve a **versão anterior** do `spec`, e conclusões baseadas nele estão erradas. Em um cluster de teste:

```text
depois de criar:  generation=1  observedGeneration=1  readyReplicas=2
depois do scale:  generation=2  observedGeneration=2
```

O `kubectl rollout status` e o `kubectl wait --for=condition=Available` fazem esse teste por baixo. O programa abaixo, em Java, reproduz a decisão do `rollout status` lendo o JSON de um Deployment (o formato devolvido por `GET /apis/apps/v1/namespaces/<ns>/deployments/<nome>`).

```java
import java.util.regex.Matcher;
import java.util.regex.Pattern;

public class StatusDoDeployment {
    /** Lê um campo numérico do JSON (extrator mínimo; em código real, use Jackson). Devolve 0 se o campo não existe. */
    static long numero(String json, String campo) {
        Matcher m = Pattern.compile("\"" + campo + "\":(\\d+)").matcher(json);
        return m.find() ? Long.parseLong(m.group(1)) : 0;
    }

    /** A mesma decisão do `kubectl rollout status`: o controller já viu o spec atual e todas as réplicas estão novas e disponíveis. */
    static String situacao(String json) {
        long generation = numero(json, "generation");
        long observada = numero(json, "observedGeneration");
        long desejadas = numero(json, "replicas");
        long atualizadas = numero(json, "updatedReplicas");
        long disponiveis = numero(json, "availableReplicas");

        if (observada < generation) return "o controller ainda não viu a geração " + generation + " (observada: " + observada + ")";
        if (atualizadas < desejadas) return atualizadas + " de " + desejadas + " réplicas atualizadas";
        if (disponiveis < atualizadas) return disponiveis + " de " + atualizadas + " réplicas disponíveis";
        return "concluído";
    }

    public static void main(String[] args) {
        String recemEditado = "{\"metadata\":{\"generation\":2},\"spec\":{\"replicas\":3},\"status\":{\"observedGeneration\":1,\"replicas\":2,\"updatedReplicas\":2,\"availableReplicas\":2}}";
        String emAndamento = "{\"metadata\":{\"generation\":2},\"spec\":{\"replicas\":3},\"status\":{\"observedGeneration\":2,\"replicas\":3,\"updatedReplicas\":3,\"availableReplicas\":2}}";
        String pronto = "{\"metadata\":{\"generation\":2},\"spec\":{\"replicas\":3},\"status\":{\"observedGeneration\":2,\"replicas\":3,\"updatedReplicas\":3,\"availableReplicas\":3}}";
        System.out.println(situacao(recemEditado));
        System.out.println(situacao(emAndamento));
        System.out.println(situacao(pronto));
    }
}
```

A saída são três linhas: `o controller ainda não viu a geração 2 (observada: 1)`, `2 de 3 réplicas disponíveis` e `concluído`. O mesmo método, alimentado com o JSON real de um Deployment de teste, devolveu `concluído`. Observe a **primeira** linha: sem comparar as gerações, o programa leria o `status` antigo (2 de 2 prontas) e declararia sucesso antes de o controller sequer ver o novo `spec`. É o erro mais comum em scripts de deploy.

### `resourceVersion` e o controle otimista

A `metadata.resourceVersion` é um valor **opaco** (vem da revisão do etcd; aula 6) que muda a cada gravação do objeto, inclusive de `status`. Ela dá ao API server uma regra simples contra sobrescritas: um `PUT` (update) que carrega uma `resourceVersion` diferente da atual é recusado com **409 Conflict**. Em um cluster de teste, um `kubectl replace` com um JSON lido antes de outra alteração (um `label`) falhou assim:

```text
Error from server (Conflict): error when replacing "dep.json": Operation cannot be fulfilled on deployments.apps "web": the object has been modified; please apply your changes to the latest version and try again
```

O padrão correto é **ler, alterar e tentar de novo** quando houver conflito, e é isso que as bibliotecas fazem (`retry.RetryOnConflict`, no client-go). Nunca interprete a `resourceVersion` como número que você pode comparar ou incrementar: o único uso suportado é igualdade e o de ponto de retomada de um *watch*. Em vez de `PUT`, o `kubectl apply` e o `PATCH` enviam só os campos que você mudou, o que evita muitos conflitos.

### Labels e annotations

| | `labels` | `annotations` |
|---|---|---|
| Serve para | **identificar e selecionar** (Services, Deployments, `kubectl -l`) | guardar **metadados** para ferramentas e pessoas |
| Os controllers consultam | sim, por seletores | não, nunca em seletores |
| Restrições | chave e valor curtos (valor até 63 caracteres, só `[a-z0-9A-Z-_.]`) | valores arbitrários, até 256 KB no total |
| Exemplos | `app=web`, `app.kubernetes.io/name=web`, `tier=front` | `deployment.kubernetes.io/revision`, o dono, um link para o runbook, configuração de um ingress |

Regra de bolso: se algo precisa **escolher** objetos, é label; se é só informação, é annotation. Uma mudança de label no `template` de um Deployment muda o `spec` e dispara um rollout; uma de annotation de metadados do próprio Deployment, não.

### `kubectl explain` e quem escreveu cada campo

O `kubectl explain` é a documentação viva do **seu** cluster: ele lê o esquema OpenAPI do API server, então mostra os campos e versões que realmente existem (inclusive CRDs):

```bash
kubectl explain deployment.spec.strategy
kubectl explain pod.spec.containers.resources --recursive
kubectl explain deployment.status.observedGeneration
```

Cada campo vem com tipo, descrição e, em alguns casos, a indicação de ser obrigatório. É a primeira coisa a consultar quando o `apply` recusa um campo.

Por fim, a pergunta "quem mudou isto?" tem resposta em `metadata.managedFields`. No **client-side apply** clássico, o `kubectl` guarda a última configuração aplicada em uma annotation e calcula um *patch* de três vias. No **server-side apply** (`kubectl apply --server-side`), o próprio servidor registra o **dono de cada campo** (*field manager*): dois gerenciadores que tentam mudar o mesmo campo geram um conflito explícito, em vez de um sobrescrever o outro em silêncio. Em um Deployment de teste, `kubectl get deploy web -o jsonpath='{.metadata.managedFields[*].manager}'` listou, entre outros, `kubectl-create` e `kubectl-label` (os comandos usados) e `k3s` (o controller-manager embutido, que atualiza o `status`; num cluster comum aparece `kube-controller-manager`).

## Na prática

Um fluxo seguro de edição combina quatro comandos, do mais barato para o mais definitivo:

```bash
kubectl apply -f web.yaml --dry-run=server
kubectl diff -f web.yaml
kubectl apply -f web.yaml
kubectl rollout status deployment/web
```

O `--dry-run=server` passa por toda a esteira do API server (validação e admission), sem gravar; o `diff` mostra o que mudaria; o `rollout status` espera a convergência, comparando as gerações como no código acima. Para extrair partes do objeto em scripts, o `-o jsonpath` e o `-o custom-columns` evitam *parsing* de texto:

```bash
kubectl get deploy web -o jsonpath='{.metadata.generation} {.status.observedGeneration}{"\n"}'
kubectl get deploy -l app=web -o custom-columns=NOME:.metadata.name,PRONTAS:.status.readyReplicas
```

Quando o YAML cresce, duplicação vira risco. Ferramentas como Kustomize (embutida no `kubectl apply -k`) e Helm (aula 41) geram o YAML final a partir de camadas e parâmetros; a regra é a mesma: o que vai para o servidor é o objeto completo e validado.

## Armadilhas comuns

- **Indentação.** O YAML usa espaços (nunca tabs), e um nível errado move um campo para outro objeto. Valide com `--dry-run=server` antes de aplicar.
- **Aprovar o deploy lendo o `status` sem checar `observedGeneration`.** O status antigo parece saudável. Compare as gerações, ou use `kubectl rollout status` e `kubectl wait`.
- **Editar o `status` à mão.** O API server aceita `status` só pelo subrecurso `/status`, e o controller o sobrescreve no próximo ciclo.
- **Usar label para metadado e annotation para seleção.** Seletores não enxergam annotations, e uma label com um texto longo é recusada.
- **Mudar o seletor de um Deployment.** O campo `spec.selector` é **imutável** depois da criação; mudar exige recriar o objeto.
- **Tratar `resourceVersion` como número.** Ele é opaco: só vale a igualdade e o uso como ponto de retomada de um watch.
- **Dois sistemas gerenciando o mesmo campo.** Um HPA que ajusta `replicas` e um `apply` que o redefine a cada deploy brigam entre si; omita o campo do YAML quando outro controller o controla.

## Checklist de domínio

- [ ] Você descreve as cinco partes de um objeto e quem escreve cada uma
- [ ] Você explica `generation` contra `observedGeneration` e por que checá-los antes de confiar no `status`
- [ ] Você explica o 409 Conflict e o papel da `resourceVersion` no controle de concorrência otimista
- [ ] Você escolhe entre label e annotation com base em seleção contra informação
- [ ] Você usa `kubectl explain`, `--dry-run=server` e `diff` antes de aplicar
- [ ] Você sabe o que é um field manager e o que muda com o server-side apply

## Para ir além

- [Kubernetes: objetos e a especificação `spec` e `status`](https://kubernetes.io/docs/concepts/overview/working-with-objects/#object-spec-and-status)
- [Kubernetes: labels e seletores](https://kubernetes.io/docs/concepts/overview/working-with-objects/labels/)
- [Kubernetes: annotations](https://kubernetes.io/docs/concepts/overview/working-with-objects/annotations/)
- [Kubernetes: server-side apply](https://kubernetes.io/docs/reference/using-api/server-side-apply/)
- [Kubernetes: convenções da API (resourceVersion, conflitos e watch)](https://kubernetes.io/docs/reference/using-api/api-concepts/)
