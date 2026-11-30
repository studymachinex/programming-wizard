> **Em uma frase:** o `kubectl` é só um cliente HTTP: ele lê o **kubeconfig** (cluster, usuário e contexto), autentica-se e converte cada comando em requisições REST à API do cluster (`GET /api/v1/namespaces`, `POST /apis/apps/v1/...`); com `-v=8` você vê essas requisições, e qualquer programa, em Java inclusive, pode fazer o mesmo com um token e a CA do cluster.

## O problema

"O `kubectl get pods` não mostra nada." "Apliquei no cluster errado." "Dá `Forbidden`, mas eu sou admin." Nos três casos, o comando está certo e o problema está **entre** o `kubectl` e a API: qual cluster, com qual identidade, em qual namespace, e que requisição efetivamente saiu. Quem trata o `kubectl` como uma caixa-preta passa horas chutando.

A outra metade do problema aparece quando o código precisa falar com o cluster: um operador, um job de manutenção, um serviço que lista seus próprios pods. Se você sabe que o `kubectl` não tem poderes especiais (é um cliente da API pública), escrever esse código é uma questão de montar a requisição certa.

## Como funciona

### O kubeconfig

O kubeconfig é um arquivo YAML (por padrão `~/.kube/config`, ou o que a variável `KUBECONFIG` indicar; ela aceita vários arquivos separados por `:` ou `;`, que o `kubectl` mescla). Tem três listas e um ponteiro:

| Seção | Contém | Exemplo |
|---|---|---|
| `clusters` | endereço do API server e a CA que o assina | `server: https://127.0.0.1:6443`, `certificate-authority-data` |
| `users` | credenciais | certificado e chave de cliente, token, ou um plugin executável (`exec`) |
| `contexts` | uma tripla cluster + usuário + namespace padrão | `kind-estudo` |
| `current-context` | qual contexto vale agora | `kind-estudo` |

```bash
kubectl config get-contexts
kubectl config current-context
kubectl config use-context kind-estudo
kubectl config set-context --current --namespace=pedidos
kubectl config view --minify
```

Os comandos mostram e trocam o contexto; o `--minify` exibe só o que vale agora, e `--raw` revela os dados sensíveis (o `view` normal os omite). Em serviços gerenciados, o usuário costuma ser um plugin `exec` que chama a CLI do provedor (`aws eks get-token`, `gke-gcloud-auth-plugin`) e devolve um token de vida curta. Um kubeconfig com certificado de administrador é uma **credencial de root do cluster**: trate como senha.

### A API REST

Tudo no Kubernetes é um recurso servido por uma API HTTP organizada em **grupos**:

| Caminho | Grupo | Exemplos |
|---|---|---|
| `/api/v1` | núcleo (legado, sem nome de grupo) | pods, services, namespaces, nodes, configmaps |
| `/apis/apps/v1` | `apps`, versão `v1` | deployments, replicasets, statefulsets, daemonsets |
| `/apis/batch/v1` | `batch` | jobs, cronjobs |
| `/apis/<grupo>/<versão>` | todos os outros, incluindo CRDs | `networking.k8s.io/v1`, `rbac.authorization.k8s.io/v1` |

Uma URL completa tem o formato `/apis/apps/v1/namespaces/time-b/deployments/web`: grupo, versão, namespace, recurso e nome. O **verbo** HTTP combinado com o formato da URL define a operação, que o RBAC chama de *verbo* (aula 35):

| HTTP | Verbo Kubernetes |
|---|---|
| `GET` de um nome | `get` |
| `GET` de uma coleção | `list` |
| `GET ...?watch=true` | `watch` |
| `POST` | `create` |
| `PUT` | `update` |
| `PATCH` | `patch` |
| `DELETE` | `delete` / `deletecollection` |

Para descobrir o que existe, o próprio cluster responde. `kubectl api-resources` lista tipos, grupos, se são por namespace e os verbos aceitos (num cluster de teste, `kubectl api-resources --api-group=apps -o wide`):

```text
NAME          SHORTNAMES   APIVERSION   NAMESPACED   KIND         VERBS
deployments   deploy       apps/v1      true         Deployment   create,delete,deletecollection,get,list,patch,update,watch
replicasets   rs           apps/v1      true         ReplicaSet   create,delete,deletecollection,get,list,patch,update,watch
```

`kubectl api-versions` lista os grupos e versões, e `kubectl explain` documenta os campos (aula 7).

### Vendo o HTTP com `-v`

O nível de verbosidade do `kubectl` é o melhor depurador. Em `-v=6` aparece cada requisição com o status; em `-v=8`, também os cabeçalhos e o corpo da resposta. Em um cluster de teste, `kubectl get ns default -v=8` produz (resumido):

```text
"Request" verb="GET" url="https://127.0.0.1:6551/api/v1/namespaces/default" headers=<
	Accept: application/json;as=Table;v=v1;g=meta.k8s.io,application/json;as=Table;v=v1beta1;g=meta.k8s.io,application/json
	User-Agent: kubectl1.35.3.exe/v1.35.3 (windows/amd64) kubernetes/6c1cd99
 >
"Response" status="200 OK" headers=<
	Content-Type: application/json
 > milliseconds=12
```

Note o cabeçalho `Accept` pedindo uma `Table`: o `kubectl get` não monta as colunas sozinho, é o **servidor** que as devolve (as colunas "printer" de cada recurso). O `-v=8` mostra ainda a falha de identidade: um `401 Unauthorized` significa que o servidor não sabe **quem** você é (token inválido ou vencido); um `403 Forbidden` significa que ele sabe, mas você **não pode** (RBAC). Para consultar a API sem o `kubectl` interpretar nada, use `kubectl get --raw`:

```bash
kubectl get --raw /api
kubectl get --raw /apis/apps/v1
kubectl get --raw "/apis/apps/v1/namespaces/time-b/deployments?limit=1"
kubectl auth whoami
kubectl auth can-i create deployments -n time-b
```

O `auth whoami` mostra a identidade que a API enxerga (usuário e grupos), e `auth can-i` pergunta ao RBAC se uma ação é permitida, e é o primeiro comando de um `Forbidden`.

## Na prática

O programa em Java abaixo faz o que o `kubectl get namespaces` faz: monta a requisição `GET /api/v1/namespaces`, autentica com um **token de portador** (`Authorization: Bearer ...`) e confia na CA do cluster, o equivalente ao `certificate-authority-data` do kubeconfig. Dentro de um pod, os valores padrão apontam para o endereço interno da API (`https://kubernetes.default.svc`) e para o token e a CA que o kubelet monta em `/var/run/secrets/kubernetes.io/serviceaccount/`; a aula 36 aprofunda esse caminho.

```java
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.KeyStore;
import java.security.cert.CertificateFactory;
import java.security.cert.X509Certificate;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import javax.net.ssl.SSLContext;
import javax.net.ssl.TrustManagerFactory;

public class ListaNamespaces {
    /** Cria um contexto TLS que confia só na CA do cluster (o mesmo que o kubectl faz com certificate-authority-data). */
    static SSLContext confiarNaCa(Path caPem) throws Exception {
        X509Certificate ca;
        try (var in = Files.newInputStream(caPem)) {
            ca = (X509Certificate) CertificateFactory.getInstance("X.509").generateCertificate(in);
        }
        KeyStore repositorio = KeyStore.getInstance(KeyStore.getDefaultType());
        repositorio.load(null, null);
        repositorio.setCertificateEntry("ca-do-cluster", ca);
        TrustManagerFactory tmf = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm());
        tmf.init(repositorio);
        SSLContext contexto = SSLContext.getInstance("TLS");
        contexto.init(null, tmf.getTrustManagers(), null);
        return contexto;
    }

    public static void main(String[] args) throws Exception {
        String api = System.getenv().getOrDefault("K8S_API", "https://kubernetes.default.svc");
        String token = System.getenv("K8S_TOKEN");
        Path ca = Path.of(System.getenv().getOrDefault("K8S_CA", "/var/run/secrets/kubernetes.io/serviceaccount/ca.crt"));

        HttpClient http = HttpClient.newBuilder().sslContext(confiarNaCa(ca)).build();
        HttpRequest requisicao = HttpRequest.newBuilder(URI.create(api + "/api/v1/namespaces"))
                .header("Authorization", "Bearer " + token)
                .header("Accept", "application/json")
                .GET()
                .build();

        HttpResponse<String> resposta = http.send(requisicao, HttpResponse.BodyHandlers.ofString());
        System.out.println("HTTP " + resposta.statusCode());
        if (resposta.statusCode() != 200) {
            System.out.println(resposta.body());
            return;
        }
        // Um extrator mínimo, só para o exemplo: em código real, use um parser JSON (Jackson).
        Matcher m = Pattern.compile("\"name\":\"([^\"]+)\"").matcher(resposta.body());
        while (m.find()) System.out.println("namespace: " + m.group(1));
    }
}
```

Para testar, crie uma ServiceAccount com o papel somente leitura, gere um token de vida curta e aponte o programa para o cluster (variáveis `K8S_API`, `K8S_TOKEN` e `K8S_CA` com o caminho do `ca.crt` extraído do kubeconfig):

```bash
kubectl create serviceaccount leitor
kubectl create clusterrolebinding leitor-view --clusterrole=view --serviceaccount=default:leitor
kubectl create token leitor
```

Em um teste, com um token válido a saída foi `HTTP 200` seguida de um `namespace:` por linha; com um token inválido, `HTTP 401` e um objeto `Status` com `"reason":"Unauthorized"`. E o `kubectl --as=system:serviceaccount:default:leitor get secrets` devolveu o `403`: `secrets is forbidden: User "system:serviceaccount:default:leitor" cannot list resource "secrets" in API group "" in the namespace "default"`. A mensagem de `Forbidden` diz exatamente o que faltou: usuário, verbo, recurso, grupo e namespace.

Em um serviço real, use a biblioteca oficial (`io.kubernetes:client-java`) ou o Fabric8, que lidam com o kubeconfig, a renovação de tokens, o *watch* com reconexão e a serialização. Escrever o cliente à mão é útil para entender; manter um em produção, não.

## Armadilhas comuns

- **Aplicar no contexto errado.** O contexto atual é um estado global do seu terminal. Confira `kubectl config current-context` antes de comandos destrutivos, e dê nomes inequívocos aos contextos (`prod-sa-east-1`).
- **Esquecer o namespace.** `kubectl get pods` consulta o namespace do contexto (`default` por padrão) e mostra vazio se o app está em outro. Use `-n` ou `-A`.
- **Confundir 401 com 403.** O primeiro é identidade (token vencido, kubeconfig errado), o segundo é permissão (RBAC). Corrigir um com o remédio do outro não funciona.
- **Gravar kubeconfig de administrador em CI.** Uma credencial de root em variável de pipeline é um vazamento esperando acontecer. Use uma ServiceAccount com RBAC mínimo e tokens de vida curta.
- **Usar `--insecure-skip-tls-verify` para "fazer funcionar".** Desligar a verificação do certificado permite um intermediário fingir ser o API server. Aponte a CA correta, como no código acima.
- **Comparar versões do cliente e do servidor ignorando a política.** O `kubectl` suporta uma diferença de **uma versão menor** para mais ou para menos em relação ao API server. `kubectl version` mostra as duas.

## Checklist de domínio

- [ ] Você descreve clusters, users e contexts no kubeconfig e troca de contexto e namespace com segurança
- [ ] Você escreve o caminho REST de um recurso do grupo núcleo e de um recurso de `apps`
- [ ] Você mapeia os verbos do HTTP nos verbos do RBAC (`get`, `list`, `watch`, `create`...)
- [ ] Você usa `kubectl -v=8` e `get --raw` para ver o que realmente é enviado
- [ ] Você distingue 401 de 403 e usa `auth whoami` e `auth can-i` para diagnosticar
- [ ] Você monta um cliente HTTP que autentica com um token e valida a CA do cluster

## Para ir além

- [Kubernetes: organizar o acesso a clusters com kubeconfig](https://kubernetes.io/docs/concepts/configuration/organize-cluster-access-kubeconfig/)
- [Kubernetes: acessar a API a partir de um pod](https://kubernetes.io/docs/tasks/run-application/access-api-from-pod/)
- [Kubernetes: convenções da API e verbos](https://kubernetes.io/docs/reference/using-api/api-concepts/)
- [Kubernetes: referência do kubectl](https://kubernetes.io/docs/reference/kubectl/)
- [Kubernetes: cliente oficial em Java](https://github.com/kubernetes-client/java)
