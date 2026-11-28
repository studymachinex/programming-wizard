> **Em uma frase:** `ARG` existe só durante o build e **mesmo assim fica escrito no histórico da imagem**, `ENV` fica gravado na imagem e aparece em todo container, e nenhum dos dois é lugar de segredo; já o `USER` numérico tira o processo do root, que é a melhor defesa que custa uma linha de Dockerfile.

## O problema

Um desenvolvedor precisa baixar uma dependência de um repositório privado durante o build e escreve `ARG NPM_TOKEN` e `RUN npm config set //registry/:_authToken=$NPM_TOKEN`. O build funciona, a imagem vai para o registry e, meses depois, uma auditoria roda `docker history` e encontra o token em texto puro, legível por qualquer pessoa que consiga baixar a imagem. O mesmo time roda a API como `root` "porque funciona" e, no dia em que uma falha de upload permite escrever arquivos, o atacante já tem permissão de escrever em qualquer lugar do sistema de arquivos do container.

Os dois problemas são de configuração, não de código, e se resolvem sabendo o que cada instrução grava na imagem.

## Como funciona

### ARG e ENV

| | `ARG` | `ENV` |
|---|---|---|
| Quando vale | só durante o build | no build e em **todo container** criado da imagem |
| Como se define | `--build-arg NOME=valor` | no Dockerfile; no run, `-e NOME=valor` sobrescreve |
| Aparece em `docker inspect` do container? | não | sim, em `Config.Env` |
| Aparece em `docker history`? | **sim**, o valor usado | sim |

O quarto ponto é o que surpreende. O BuildKit registra o valor de cada `ARG` usado em um `RUN` na própria instrução do histórico. Com a imagem construída por `docker build --build-arg TOKEN=s3gredo-123`, a saída é:

```text
RUN |1 TOKEN=s3gredo-123 /bin/sh -c echo "baixando com $TOKEN" > /dev/null # buildkit
ENV MODO=prod
ARG TOKEN=s3gredo-123
```

O valor vazou e ficou **numa camada**, então apagar o arquivo depois não o remove. O mesmo vale para `ENV`: `docker inspect` e `docker history` o mostram. A regra é simples: **nada sensível em `ARG` nem em `ENV`**. Para o build, use `RUN --mount=type=secret,id=npm_token`, com `docker build --secret id=npm_token,src=token.txt`; o arquivo aparece em `/run/secrets/npm_token` só durante aquele `RUN` e o histórico mostra apenas `RUN ... # buildkit`, sem o conteúdo. Para o runtime, entregue o segredo por arquivo montado ou pelo gerenciador de segredos da plataforma (aula 26), e não pelo Dockerfile.

Algumas regras de escopo que geram bugs:

- **`ARG` antes do `FROM`** só vale para a própria linha `FROM` (por exemplo, `ARG JAVA_VERSION=21` e `FROM eclipse-temurin:${JAVA_VERSION}-jre`). Dentro do estágio, é preciso redeclarar `ARG JAVA_VERSION` para usar o valor.
- Cada estágio de um multi-stage tem o seu próprio escopo de `ARG` e `ENV`.
- Para levar um valor do build ao runtime, escreva `ARG VERSAO` e `ENV APP_VERSAO=$VERSAO`. É a combinação para metadados (versão, commit), nunca para segredos.
- O valor de um `ARG` entra na chave de cache dos `RUN` que o usam (aula 13): mudar `--build-arg COMMIT=...` a cada build invalida esses passos. Declare-o logo antes de onde é necessário, e não no topo.

### USER: sair do root

Por padrão, o processo do container roda como UID 0. O root do container não é o root do host (aula 2: namespaces e capabilities limitadas), mas continua forte: escreve em qualquer arquivo da imagem, em volumes montados e, com uma falha de escape, o risco aumenta. A instrução `USER` troca o usuário dos passos seguintes e do processo final.

```dockerfile
FROM eclipse-temurin:21-jre
RUN groupadd --system --gid 10001 app \
 && useradd --system --uid 10001 --gid app --no-create-home app
WORKDIR /app
COPY --chown=10001:10001 target/app.jar app.jar
USER 10001:10001
ENTRYPOINT ["java", "-jar", "app.jar"]
```

Use **UID numérico**: o Kubernetes, ao validar `runAsNonRoot`, não consegue resolver o nome `app` em número e rejeita a imagem. Faça `COPY --chown` para os arquivos que o usuário precisa **escrever** (diretórios de trabalho, logs, `/tmp` próprio), e deixe o resto pertencer ao root e ser somente leitura para o processo: se o `app.jar` for gravável pelo `app`, um atacante pode trocá-lo. Imagens *distroless* trazem usuários prontos (`nonroot`, UID 65532).

Um detalhe do Docker Engine: desde a versão 20.10, o padrão dos containers permite a processos sem privilégio abrirem portas abaixo de 1024 (`net.ipv4.ip_unprivileged_port_start=0`), então `USER` não impede mais de escutar na porta 80. Em outros ambientes isso pode não valer; prefira portas altas (8080).

O programa abaixo mostra o que o processo enxerga: o valor de `MODO`, o UID e o nome que a JVM obteve. Ele ilustra duas coisas ao mesmo tempo: o `ENV` chega pelo ambiente, e o **UID é o que vale**, já que, sem uma entrada em `/etc/passwd`, a JVM nem sabe o nome:

```java
import java.nio.file.Files;
import java.nio.file.Path;

public class Ambiente {
    public static void main(String[] args) throws Exception {
        String modo = System.getenv().getOrDefault("MODO", "dev");
        int uid = (Integer) Files.getAttribute(Path.of("/proc/self"), "unix:uid");
        System.out.println("modo=" + modo + " uid=" + uid + " usuario=" + System.getProperty("user.name"));
        if (uid == 0) System.err.println("AVISO: o processo roda como root");
    }
}
```

```text
$ docker run --rm -e MODO=prod -v "$PWD:/app:ro" eclipse-temurin:21-jdk java /app/Ambiente.java
modo=prod uid=0 usuario=root
AVISO: o processo roda como root

$ docker run --rm -u 10001 -v "$PWD:/app:ro" eclipse-temurin:21-jdk java /app/Ambiente.java
modo=dev uid=10001 usuario=?
```

## Na prática

Para conferir uma imagem antes de publicar: `docker image inspect app:1.0 --format '{{.Config.User}}'` (vazio significa root) e `docker history --no-trunc app:1.0` procurando valores sensíveis. Um teste de CI que falha se `Config.User` estiver vazio é barato e pega regressões. Em tempo de execução, `docker run --user 1000:1000` sobrescreve o `USER` da imagem, útil em desenvolvimento com bind mounts (aula 12), e `docker exec -u 0` entra como root só para diagnóstico.

Quando usar cada coisa: **ARG** para parâmetros do build (versão da base, commit, flags); **ENV** para configuração não sensível do runtime que tem um valor padrão razoável (`JAVA_TOOL_OPTIONS`, `TZ`); `-e` e arquivos de configuração para o que muda por ambiente; **secret mount** para credenciais do build.

## Armadilhas comuns

- **Segredo em `ARG` por achar que "não vai para a imagem final".** Vai para o histórico, e o `docker history` é o primeiro lugar que uma ferramenta de varredura olha. Apagar o arquivo em outro `RUN` não resolve (aula 5).
- **Segredo em `ENV`.** Fica em `docker inspect` de qualquer container, em dumps de diagnóstico e herdado por todo processo filho.
- **`USER app` por nome.** Funciona no Docker e quebra no `runAsNonRoot` do Kubernetes. Use o número.
- **Esquecer o dono dos diretórios gravados.** O processo sem privilégio recebe `AccessDeniedException` em `/app/logs` ou `/tmp/uploads`. Crie e dê o dono antes do `USER` (e antes de um `VOLUME`, aula 12).
- **`ARG` global não visível no estágio.** `ARG` antes do `FROM` some depois dele; redeclare dentro do estágio.
- **Confiar que o root do container é inofensivo.** Com `--privileged`, o socket do Docker montado ou capabilities extras, o root do container vira o root do host. A aula de segurança aprofunda.

## Checklist de domínio

- [ ] Você mostra com `docker history` por que um `ARG` com segredo vaza
- [ ] Você diferencia o escopo de `ARG` e `ENV` e sabe o que muda com `ARG` antes do `FROM`
- [ ] Você passa um token de build com `--mount=type=secret` sem deixá-lo em nenhuma camada
- [ ] Você cria um usuário com UID numérico e acerta o dono dos diretórios que precisam de escrita
- [ ] Você confere `Config.User` de uma imagem pronta

## Para ir além

- [Docker Docs: Build variables](https://docs.docker.com/build/building/variables/)
- [Docker Docs: Build secrets](https://docs.docker.com/build/building/secrets/)
- [Dockerfile reference: USER](https://docs.docker.com/reference/dockerfile/#user)
- [Docker Docs: Best practices for building images](https://docs.docker.com/build/building/best-practices/)
