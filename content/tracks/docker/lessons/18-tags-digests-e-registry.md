> **Em uma frase:** uma **tag** é um apelido que qualquer pessoa com permissão de push pode apontar para outra imagem a qualquer hora, e `latest` é só o nome padrão de uma tag, sem nenhum significado de "mais recente"; o **digest** (`imagem@sha256:...`) é a identidade do conteúdo e nunca muda, e é ele que faz um deploy ser reprodutível.

## O problema

Na quinta-feira, a `pedidos-api` roda bem com a imagem `loja/api:1.0` em três nós. Na sexta, o autoscaler cria um quarto nó, que baixa `loja/api:1.0` do registry e recebe um conteúdo **diferente** do dos outros três: alguém reenviou a tag `1.0` com uma correção. Agora há duas versões do mesmo "1.0" em produção, o bug só aparece em um quarto dos pedidos, e o `docker ps` mostra a mesma tag nos quatro.

O mesmo acontece com a base: `FROM eclipse-temurin:21-jre` hoje e daqui a dois meses são imagens diferentes (patches de segurança do sistema e da JVM). Isso é desejável para quem quer atualizações e desastroso para quem quer reprodutibilidade. A escolha entre os dois precisa ser **consciente**.

## Como funciona

### O nome completo de uma imagem

Uma referência tem até quatro partes: `[registry/]repositório[:tag][@digest]`. Se faltar o registry, o padrão é `docker.io` (e um nome sem `/` vira `library/nome`); se faltar a tag **e** o digest, a tag é `latest`:

| Texto | Registry | Repositório | Tag | Digest |
|---|---|---|---|---|
| `nginx` | docker.io | library/nginx | latest | (nenhum) |
| `loja/api:1.4.2` | docker.io | loja/api | 1.4.2 | (nenhum) |
| `ghcr.io/acme/api:1.4.2` | ghcr.io | acme/api | 1.4.2 | (nenhum) |
| `localhost:5000/api@sha256:ab...ab` | localhost:5000 | api | (nenhuma) | sha256:ab...ab |

O programa abaixo implementa essa análise em Java, com a regra do registry (o primeiro trecho só é registry se tiver `.` ou `:` ou for `localhost`) e a regra do `latest`:

```java
import java.util.regex.Matcher;
import java.util.regex.Pattern;

public class RefImagem {
    record Ref(String registry, String repositorio, String tag, String digest) {}

    // [registry/]repositorio[:tag][@sha256:...]
    static final Pattern P = Pattern.compile(
        "^(?:([^/]+[.:][^/]*|localhost)/)?([a-z0-9._/-]+?)(?::(\\w[\\w.-]{0,127}))?(?:@(sha256:[a-f0-9]{64}))?$");

    static Ref analisa(String texto) {
        Matcher m = P.matcher(texto);
        if (!m.matches()) throw new IllegalArgumentException("referência inválida: " + texto);
        String registry = m.group(1) == null ? "docker.io" : m.group(1);
        String repo = m.group(2);
        if (registry.equals("docker.io") && !repo.contains("/")) repo = "library/" + repo;
        String tag = m.group(3);
        if (tag == null && m.group(4) == null) tag = "latest"; // o padrão só vale sem digest
        return new Ref(registry, repo, tag, m.group(4));
    }

    public static void main(String[] args) {
        String digest = "sha256:" + "ab".repeat(32);
        for (String s : new String[] {"nginx", "loja/api:1.4.2", "ghcr.io/acme/api:1.4.2", "localhost:5000/api@" + digest}) {
            System.out.println(analisa(s));
        }
    }
}
```

### Tag é ponteiro; digest é conteúdo

Um registry guarda **manifestos**: o JSON que lista a configuração e as camadas da imagem. O **digest** é o SHA-256 desse manifesto, então qualquer mudança em qualquer camada gera outro digest. A tag é uma entrada na tabela do repositório que aponta para um digest, e o `docker push` com a mesma tag **troca o ponteiro** (a imagem antiga fica sem nome, `<none>`, mas continua existindo e acessível pelo digest).

Num teste local com um registry de desenvolvimento, enviei `alpine:3` como `localhost:5055/loja/api:1.0`, depois reenviei `alpine:3.20` com a **mesma** tag e, em uma máquina sem cache, `docker run localhost:5055/loja/api:1.0` trouxe a segunda imagem. A tag é a mesma e o conteúdo é outro. Os registries públicos fazem isso o tempo todo com as tags móveis: `alpine:3`, `eclipse-temurin:21-jre` e `latest` são reapontadas a cada release. Dentro desta própria trilha, a base `alpine:3` já mudou de digest entre dois builds de teste feitos com poucas horas de diferença.

Usar o digest: `docker pull alpine@sha256:f59abe...`, `FROM eclipse-temurin:21-jre@sha256:d77e09...` e `image: loja/api@sha256:...` em arquivos de deploy. Quando há tag **e** digest (`loja/api:1.0@sha256:...`), o Docker usa o **digest** e ignora a tag (ela serve só como comentário legível). Para descobrir o digest: `docker images --digests`, `docker buildx imagetools inspect loja/api:1.0` ou a saída do `docker push` (`digest: sha256:... size: ...`).

Uma tag como `eclipse-temurin:21-jre` pode apontar para um **índice** (*manifest list*): um manifesto de manifestos, um por plataforma (`linux/amd64`, `linux/arm64`). O `docker pull` escolhe a entrada da sua plataforma. O digest do índice é multiplataforma e o de cada entrada é de uma arquitetura só. Se você fixa o digest de uma arquitetura em um `FROM`, o build quebra na máquina de outra.

### Uma política de tags

O que costuma funcionar:

- **Tags de versão imutáveis**: `1.4.2` aponta sempre para a mesma imagem. Alguns registries (o ECR, por exemplo) permitem **tornar as tags imutáveis**, e o `push` repetido falha.
- **Tag por commit** (`loja/api:3f9c1a2`): rastreável até o código; ótima para CI.
- **Tags móveis** (`1.4`, `1`) apontando para o último patch, para quem aceita atualizações.
- **Promoção sem reconstruir**: a imagem testada em staging é a mesma enviada à produção; só ganha outra tag (`docker buildx imagetools create -t loja/api:prod loja/api:3f9c1a2`) e o digest permanece. Reconstruir "a mesma versão" produz outra imagem.
- **Nunca `latest` em deploy.** Um nó que já tem a `latest` em cache não a baixa de novo ao criar um container, e um nó novo baixa a atual: dois nós, duas versões.

## Na prática

Para a base de um Dockerfile, a prática segura é fixar a versão no `FROM` com o digest e deixar uma ferramenta (Dependabot, Renovate) abrir um *pull request* quando houver um novo digest: você ganha a reprodutibilidade e continua recebendo patches, com revisão e teste no meio. Uma imagem fixada por digest e nunca atualizada acumula vulnerabilidades. Fixar não é congelar para sempre.

No registry, a rotina inclui: autenticar (`docker login`, de preferência com um token de acesso e não a senha), enviar (`docker push`), definir **retenção** (apagar tags antigas, caso contrário o armazenamento cresce sem limite) e ficar atento aos **limites de pull** do Docker Hub, que podem derrubar o deploy de um cluster inteiro que puxa a mesma base sem autenticação. Um espelho ou registry próprio (ECR, GHCR, Harbor, ou o `registry:2` em um host) evita isso e permite controlar o que entra. Para testar localmente: `docker run -d -p 5000:5000 registry:2` e `docker push localhost:5000/loja/api:1.0`.

## Armadilhas comuns

- **`latest` em produção.** Não é "a mais nova": é o que alguém marcou por último, ou nada. Fixe versões.
- **Reenviar uma tag de versão.** Alguém "corrige" o `1.0`, e agora cada nó tem uma coisa. Corrija com `1.0.1` e torne as tags imutáveis onde o registry permitir.
- **Fixar o digest de uma arquitetura só.** O build do Mac com Apple Silicon e o do CI amd64 divergem. Fixe o digest do **índice**.
- **Fixar e esquecer.** Digests nunca atualizados são um passivo de segurança. Automatize a revisão.
- **Apagar a tag e achar que apagou a imagem.** O conteúdo continua acessível pelo digest até a coleta de lixo do registry; e uma imagem referenciada por digest em produção some se a retenção a apagar.
- **Confundir o ID local com o digest.** `docker images` mostra o ID da imagem (o hash da configuração), que difere do digest do manifesto no registry.

## Checklist de domínio

- [ ] Você decompõe `registry/repositório:tag@digest` e sabe os padrões de cada parte
- [ ] Você explica por que `latest` não significa "mais recente" e por que tags são mutáveis
- [ ] Você referencia uma imagem por digest e sabe o que acontece quando há tag e digest juntos
- [ ] Você distingue o digest de um índice multiplataforma do de uma arquitetura
- [ ] Você define uma política de tags com promoção sem reconstruir

## Para ir além

- [Docker Docs: Tags and digests (build best practices)](https://docs.docker.com/build/building/best-practices/#pin-base-image-versions)
- [OCI Distribution Specification](https://specs.opencontainers.org/distribution-spec/)
- [OCI Image Specification](https://specs.opencontainers.org/image-spec/)
- [Docker Docs: Deploy a registry server](https://docs.docker.com/registry/deploying/)
