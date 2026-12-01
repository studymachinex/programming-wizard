> **Em uma frase:** um pod se autentica na API com uma **ServiceAccount**, e o kubelet monta no pod um **token projetado** (um JWT com prazo, audiência e vínculo com o pod) em `/var/run/secrets/kubernetes.io/serviceaccount/`; já as **pessoas não são objetos do Kubernetes**: elas chegam com um **certificado de cliente** (CN é o usuário, O são os grupos), com um token **OIDC** ou com um token emitido sob demanda, e o RBAC (aula 35) é quem decide o que cada identidade pode fazer.

## O problema

A aplicação `loja-api` precisa descobrir os pods vizinhos pela API, e alguém a configura com um token copiado de um Secret criado "para a aplicação". O token não expira, está em um `application.yml` no Git, e quem o encontrar tem o acesso que a conta tinha **para sempre**, mesmo depois de o pod ser apagado. No mesmo time, a Maria entrou e pediu "um usuário no cluster", e ninguém acha o `kubectl create user`: ele não existe.

As duas perguntas (como um **pod** prova quem é e como uma **pessoa** prova quem é) têm respostas diferentes no Kubernetes, e as duas mudaram nos últimos anos para o lado mais seguro: tokens de vida curta ligados ao pod e identidades humanas vindas de fora do cluster.

## Como funciona

### ServiceAccount: a identidade do pod

A **ServiceAccount** é um objeto de namespace. Todo namespace nasce com uma chamada `default`, e um pod que não declara `serviceAccountName` usa essa. A identidade que o RBAC enxerga é uma string com o namespace e o nome, e o pedido carrega grupos automáticos. No laboratório, `kubectl auth whoami --as=system:serviceaccount:rbac:app` mostrou:

```text
ATTRIBUTE   VALUE
Username    system:serviceaccount:rbac:app
Groups      [system:serviceaccounts system:serviceaccounts:rbac system:authenticated]
```

Por isso um RoleBinding pode apontar para o grupo `system:serviceaccounts:rbac` e conceder uma permissão a **todas** as ServiceAccounts do namespace.

### O token: do Secret eterno ao token projetado

Antes da versão 1.22, o Kubernetes criava para cada ServiceAccount um **Secret** com um token JWT **sem expiração**, sem audiência e sem vínculo com o pod. Esses tokens eram o tesouro dos atacantes: vazavam em imagens, logs e repositórios, e valiam até alguém lembrar de apagar o Secret. Dois passos mudaram isso:

- **1.22 (estável): tokens projetados (bound).** O kubelet pede à API (a **TokenRequest API**) um token **temporário**, com audiência, ligado ao pod, e o entrega em um volume `projected`. Quando o pod é apagado, o token deixa de valer.
- **1.24: o Secret automático acabou.** Criar uma ServiceAccount não gera mais Secret de token; no laboratório, `kubectl -n rbac get secrets` devolveu `No resources found`. Quem ainda precisar de um token de longa duração (de um sistema legado) o cria **explicitamente**, com um Secret do tipo `kubernetes.io/service-account-token`, sabendo do risco.

O que o kubelet monta, visto no `spec.volumes` do pod do laboratório:

```json
{"name":"kube-api-access-hz595","projected":{"defaultMode":420,"sources":[
  {"serviceAccountToken":{"expirationSeconds":3607,"path":"token"}},
  {"configMap":{"items":[{"key":"ca.crt","path":"ca.crt"}],"name":"kube-root-ca.crt"}},
  {"downwardAPI":{"items":[{"fieldRef":{"fieldPath":"metadata.namespace"},"path":"namespace"}]}}]}}
```

São três arquivos em `/var/run/secrets/kubernetes.io/serviceaccount/`: o `token` (renovado pelo kubelet antes de vencer, em geral aos 80% do prazo), o `ca.crt` (a CA do cluster, para validar o TLS do API server) e o `namespace`. Dentro do pod, o API server é alcançável em `https://kubernetes.default.svc`, e a variável `KUBERNETES_SERVICE_HOST` aponta para ele.

Decodificando o token do pod do laboratório (a parte central do JWT), os claims relevantes são:

```json
{"aud":["https://kubernetes.default.svc.cluster.local","k3s"],
 "iss":"https://kubernetes.default.svc.cluster.local",
 "sub":"system:serviceaccount:rbac:app",
 "kubernetes.io":{"namespace":"rbac",
   "pod":{"name":"cliente","uid":"e61148b4-..."},
   "node":{"name":"056c675470f9","uid":"7018ff12-..."},
   "serviceaccount":{"name":"app","uid":"add18853-..."},
   "warnafter":1796088265}}
```

O `aud` (audiência) diz **para quem** o token foi emitido: um serviço externo que valida tokens do cluster deve exigir a **sua** audiência, e não aceitar qualquer token do cluster. O claim `kubernetes.io.pod` é o vínculo com o pod. Uma observação do laboratório: o `exp` desse token estava a cerca de **um ano** do `iat`, enquanto `warnafter` marcava 1 hora. É o efeito do `--service-account-extend-token-expiration` (padrão ligado), que estende a validade para dar tempo de clientes antigos migrarem; o prazo "de verdade" é o `warnafter`, e o kubelet renova o arquivo a cada hora. A aplicação precisa **reler o arquivo** com frequência.

### Tokens sob demanda

Para quem não é um pod (uma pipeline, um script), `kubectl create token` chama a TokenRequest API e devolve um token curto, com audiência opcional:

```text
$ kubectl -n rbac create token app --duration=10m --audience=api-pagamentos
```

No laboratório, o token tinha `aud: ["api-pagamentos"]` e `exp - iat = 600` segundos. Sem os parâmetros, o padrão foi de 1 hora (`3600`).

### Desligar o token de quem não precisa

Todo pod recebe o token **por padrão**, mesmo que a aplicação nunca fale com a API. Em um pod comprometido, esse token é uma credencial a menos para o atacante procurar. Desligue em quem não usa:

```yaml
apiVersion: v1
kind: ServiceAccount
metadata:
  name: app
  namespace: rbac
automountServiceAccountToken: false
---
apiVersion: v1
kind: Pod
metadata:
  name: relatorios
spec:
  serviceAccountName: app
  automountServiceAccountToken: false   # vale no pod também (e vence a da ServiceAccount)
```

### Usuários: não são objetos

`kubectl get users` responde `the server doesn't have a resource type "users"`. O cluster **não guarda pessoas**. Ele aceita as credenciais que o autenticador valida e extrai uma identidade (nome e grupos) da própria credencial. As formas mais comuns:

| Forma | Como a identidade chega | Observação |
|---|---|---|
| **Certificado de cliente** | `CN=maria` é o usuário; cada `O=devs` é um grupo | assinado pela CA do cluster; **não há revogação** |
| **OIDC** | o *id token* de um provedor (Keycloak, Entra, Google) com os claims de usuário e grupos | a recomendação para humanos |
| **Token de ServiceAccount** | `system:serviceaccount:ns:nome` | para automação |
| **Webhook / proxy autenticador** | um serviço externo valida | integrações |

O fluxo do certificado, que o laboratório percorreu inteiro, usa a API de **CertificateSigningRequest**:

```text
$ openssl genrsa -out maria.key 2048
$ openssl req -new -key maria.key -out maria.csr -subj "/CN=maria/O=devs"
$ kubectl apply -f csr-maria.yaml     # signerName: kubernetes.io/kube-apiserver-client
                                      # usages: ["client auth"], expirationSeconds: 86400
$ kubectl certificate approve maria
$ kubectl get csr maria
NAME    SIGNERNAME                            REQUESTEDDURATION   CONDITION
maria   kubernetes.io/kube-apiserver-client   24h                 Approved,Issued
$ kubectl get csr maria -o jsonpath='{.status.certificate}' | base64 -d > maria.crt
```

Com o certificado e a chave no `kubeconfig` (aula 5), a Maria é identificada:

```text
$ kubectl auth whoami
Username    maria
Groups      [devs system:authenticated]
```

E, sem nenhum RoleBinding, ela é **autenticada, mas não autorizada**: `get pods -n default` devolveu `Forbidden: User "maria" cannot list resource "pods"`. Um `RoleBinding` com `--group=devs` ao ClusterRole `view` abriu a leitura de `rbac`, e só dele. Note que a pessoa se autentica pelo **grupo** `devs`: o RBAC não precisa conhecer a Maria, só o grupo, o que é o jeito certo de administrar.

O limite do certificado é a **revogação**: o API server não consulta uma lista de revogação. Um certificado vazado vale até expirar, então o prazo deve ser curto (a CSR aceita `expirationSeconds`, mínimo de 10 minutos). Por isso, para pessoas, a prática é o **OIDC**: o acesso acaba quando o provedor de identidade desativa a conta.

### O cliente Java

O programa abaixo é uma aplicação Java dentro do pod chamando a API com o token montado. Três pontos são deliberados: confia **só na CA do cluster**, lê o token a **cada chamada** (porque ele é renovado) e mostra o 403 com a mensagem do RBAC:

```java
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.KeyStore;
import java.security.cert.CertificateFactory;
import java.security.cert.X509Certificate;
import java.time.Duration;
import java.util.Base64;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import javax.net.ssl.SSLContext;
import javax.net.ssl.TrustManagerFactory;

public class ApiDoCluster {
    static final Path DIR = Path.of(System.getenv().getOrDefault("SA_DIR", "/var/run/secrets/kubernetes.io/serviceaccount"));
    static final String API = System.getenv().getOrDefault("API_URL", "https://kubernetes.default.svc");

    /** Confia somente na CA do cluster (ca.crt), e não nas CAs públicas da JVM. */
    static SSLContext contextoComACaDoCluster() throws Exception {
        KeyStore ks = KeyStore.getInstance(KeyStore.getDefaultType());
        ks.load(null, null);
        CertificateFactory cf = CertificateFactory.getInstance("X.509");
        try (var in = Files.newInputStream(DIR.resolve("ca.crt"))) {
            int i = 0;
            for (var c : cf.generateCertificates(in)) ks.setCertificateEntry("ca" + i++, (X509Certificate) c);
        }
        TrustManagerFactory tmf = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm());
        tmf.init(ks);
        SSLContext ctx = SSLContext.getInstance("TLS");
        ctx.init(null, tmf.getTrustManagers(), null);
        return ctx;
    }

    /** O kubelet renova o token: leia o arquivo a CADA chamada, e não uma vez só na inicialização. */
    static String token() throws Exception {
        return Files.readString(DIR.resolve("token")).trim();
    }

    static HttpResponse<String> get(HttpClient http, String caminho) throws Exception {
        HttpRequest req = HttpRequest.newBuilder(URI.create(API + caminho))
            .header("Authorization", "Bearer " + token())
            .header("Accept", "application/json")
            .timeout(Duration.ofSeconds(5))
            .GET().build();
        return http.send(req, HttpResponse.BodyHandlers.ofString());
    }

    /** Lê o payload do JWT só para diagnóstico (a assinatura é verificada pelo API server, não por aqui). */
    static String payload(String jwt) {
        return new String(Base64.getUrlDecoder().decode(jwt.split("\\.")[1]), StandardCharsets.UTF_8);
    }

    static String achar(String texto, String regex) {
        Matcher m = Pattern.compile(regex).matcher(texto);
        return m.find() ? m.group(1) : "?";
    }

    public static void main(String[] args) throws Exception {
        String ns = Files.readString(DIR.resolve("namespace")).trim();
        String claims = payload(token());
        System.out.println("sub: " + achar(claims, "\"sub\":\"([^\"]+)\""));
        System.out.println("aud: " + achar(claims, "\"aud\":\\[([^\\]]*)\\]"));
        long exp = Long.parseLong(achar(claims, "\"exp\":(\\d+)"));
        long iat = Long.parseLong(achar(claims, "\"iat\":(\\d+)"));
        System.out.println("validade do token: " + (exp - iat) + " s");

        HttpClient http = HttpClient.newBuilder().sslContext(contextoComACaDoCluster()).connectTimeout(Duration.ofSeconds(3)).build();

        HttpResponse<String> meus = get(http, "/api/v1/namespaces/" + ns + "/pods");
        System.out.println("pods de " + ns + ": HTTP " + meus.statusCode());
        Matcher m = Pattern.compile("\"metadata\":\\{\"name\":\"([^\"]+)\"").matcher(meus.body());
        while (m.find()) System.out.println("  - " + m.group(1));

        HttpResponse<String> outros = get(http, "/api/v1/namespaces/default/pods");
        System.out.println("pods de default: HTTP " + outros.statusCode());
        if (outros.statusCode() == 403) System.out.println("  " + achar(outros.body(), "\"message\": ?\"((?:[^\"\\\\]|\\\\.)*)\"").replace("\\\"", "\""));
    }
}
```

Executado no laboratório com o token da ServiceAccount `app` (que tinha um Role de leitura em `pods` de `rbac`; o token veio de `kubectl create token`, e o `ca.crt` e o `namespace` vieram como no pod), a saída foi: `sub: system:serviceaccount:rbac:app`, `validade do token: 3600 s`, `pods de rbac: HTTP 200` com a lista, e `pods de default: HTTP 403` com a mensagem `pods is forbidden: User "system:serviceaccount:rbac:app" cannot list resource "pods" in API group "" in the namespace "default"`. Sem o cabeçalho de autorização, o mesmo endpoint respondeu **401**: a diferença entre 401 e 403 é a do início da aula 35, autenticação contra autorização.

Em produção, prefira o cliente oficial (`io.kubernetes:client-java` ou o Fabric8), que já faz tudo isso: lê o token de `/var/run/secrets/...`, recarrega e usa a CA do cluster. O programa acima mostra o que acontece por baixo.

## Na prática

- **Uma ServiceAccount por aplicação**, com um Role mínimo (aula 35) e `automountServiceAccountToken: false` onde a API não é usada.
- **Nunca copie tokens para arquivos de configuração ou para o Git.** O token de dentro do pod já existe e é renovado; para pipelines, use `kubectl create token` com `--duration` curto ou, melhor, a federação OIDC do seu provedor de CI (o job troca o token do CI por acesso temporário).
- **Use a audiência para integrar sistemas.** Um serviço que precisa saber "esta chamada vem do pod X do cluster Y" pode receber um token projetado com audiência própria (`serviceAccountToken` com `audience: meu-servico`) e validá-lo pela API **TokenReview**; é também como as nuvens ligam pods a papéis de nuvem sem chaves estáticas (IRSA na AWS, Workload Identity no GKE).
- **Para humanos, OIDC e grupos.** Conceda permissões a **grupos** (que vêm do provedor), e não a usuários individuais. Se for usar certificados (laboratório, contas de emergência), com prazo curto e `O=` dos grupos mínimos.
- **Audite as ServiceAccounts** com permissões amplas: `kubectl get rolebindings,clusterrolebindings -A -o wide` e a busca por sujeitos do tipo `ServiceAccount` ligados a `cluster-admin`, `edit` ou `admin`.

## Armadilhas comuns

- **Usar a ServiceAccount `default` para tudo.** Qualquer permissão dada a ela vale para **todos** os pods do namespace que não declaram outra.
- **Token lido uma vez na inicialização.** O kubelet renova o arquivo, e a aplicação que guardou o valor antigo começa a receber 401 depois que ele expira; releia o arquivo (o cliente oficial já faz isso).
- **Criar Secrets de token "porque o antigo funcionava".** Eles não expiram e vazam; prefira `create token` e o token projetado.
- **Não desligar o mount nos pods que não precisam.** Cada token montado é uma credencial a mais em um pod comprometido.
- **Esperar um objeto User.** Não existe: a identidade vem da credencial; o RBAC se liga ao nome e aos grupos.
- **Certificado de longa duração para pessoas.** Sem revogação, o certificado de um funcionário que saiu continua válido; use prazos curtos ou OIDC.
- **Conceder permissão ao grupo `system:authenticated`.** Todo mundo e toda ServiceAccount autenticados passam a tê-la.
- **Aceitar qualquer token do cluster em um serviço externo.** Exija a **sua** audiência e valide com TokenReview.

## Checklist de domínio

- [ ] Você explica a identidade de uma ServiceAccount (nome, grupos) e o token projetado (prazo, audiência, vínculo com o pod)
- [ ] Você sabe o que mudou em 1.22 e 1.24 e por que o Secret de token eterno é um risco
- [ ] Você lista os arquivos montados em `/var/run/secrets/kubernetes.io/serviceaccount/` e usa `automountServiceAccountToken: false`
- [ ] Você explica por que `kubectl get users` não existe e como uma pessoa se autentica (certificado, OIDC)
- [ ] Você percorre o fluxo CSR (chave, CSR, aprovação, certificado) e sabe a limitação de revogação
- [ ] Você escreve um cliente Java que chama a API com o token montado e relê o arquivo a cada chamada

## Para ir além

- [Kubernetes: Service Accounts](https://kubernetes.io/docs/concepts/security/service-accounts/)
- [Kubernetes: Authenticating](https://kubernetes.io/docs/reference/access-authn-authz/authentication/)
- [Kubernetes: Certificates and Certificate Signing Requests](https://kubernetes.io/docs/reference/access-authn-authz/certificate-signing-requests/)
- [Kubernetes: Configure Service Accounts for Pods](https://kubernetes.io/docs/tasks/configure-pod-container/configure-service-account/)
