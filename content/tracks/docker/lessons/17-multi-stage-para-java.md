> **Em uma frase:** o build de uma aplicação Java precisa de JDK, Maven e código-fonte, mas o runtime só precisa de uma JRE e do JAR; o **multi-stage** compila em um estágio e copia só o resultado para outro, e dá para ir mais longe, com uma JRE sob medida pelo `jlink` e com o JAR em camadas para que o cache funcione também no registry.

## O problema

A primeira imagem da `pedidos-api` é um único estágio: parte de `maven:3-eclipse-temurin-21`, copia o projeto, roda `mvn package` e executa o JAR. Resultado: uma imagem de mais de 600 MB que carrega o Maven, o JDK inteiro, o repositório `~/.m2` com centenas de megabytes e o código-fonte, e que leva 40 segundos para ser baixada em cada nó novo do cluster. Um atacante que invadir o container encontra um compilador e as ferramentas para baixar e montar ferramentas.

Nada disso é necessário em produção. O que precisa existir no runtime é uma JVM, o JAR e as bibliotecas. O Dockerfile pode descrever os dois mundos e entregar só o segundo.

## Como funciona

### Dois estágios

Cada `FROM` abre um estágio. `COPY --from=build` traz arquivos de um estágio anterior, e **só o último estágio** (ou o indicado por `--target`) compõe a imagem final. Os outros ficam no cache de build, mas não vão para o registry:

```dockerfile
FROM maven:3-eclipse-temurin-21 AS build
WORKDIR /src
COPY pom.xml .
RUN --mount=type=cache,target=/root/.m2 mvn -B dependency:go-offline
COPY src ./src
RUN --mount=type=cache,target=/root/.m2 mvn -B -o package -DskipTests

FROM eclipse-temurin:21-jre
RUN useradd --system --uid 10001 --no-create-home app
WORKDIR /app
COPY --from=build --chown=10001:10001 /src/target/pedidos-api.jar app.jar
USER 10001
ENTRYPOINT ["java", "-XX:MaxRAMPercentage=75", "-XX:+ExitOnOutOfMemoryError", "-jar", "app.jar"]
```

A ordem das linhas segue a aula 13: dependências primeiro, código por último. O ganho de tamanho vem em degraus; os números abaixo são ordens de grandeza, que variam com a base, a versão e o que a aplicação carrega:

| Imagem | Ordem de grandeza | O que tem |
|---|---|---|
| Um estágio (Maven + JDK + fontes) | ~650 MB | tudo |
| Multi-stage com `eclipse-temurin:21-jre` | ~190 MB | JRE completa + JAR |
| Multi-stage com JRE feita pelo `jlink` | ~90 MB | só os módulos que a aplicação usa |

Num teste com o programa `Servico` da aula 15, medi cerca de 810 MB com o JDK, 480 MB com a imagem JRE e 176 MB com um `jlink` sobre `debian:12-slim`: o mesmo padrão de queda, com números diferentes. Meça a **sua** imagem com `docker images` e `docker history`.

Uma imagem de JRE tem um limite que aparece logo: ela não traz o compilador, então `java Arquivo.java` (modo de arquivo-fonte, como nos exemplos desta trilha) falha com `Module jdk.compiler not in boot Layer`, e também não traz `jcmd`, `jstack` ou `jmap`. Para depurar, anexe um container de diagnóstico com um JDK ao mesmo namespace de PID, e não coloque o JDK na imagem de produção.

### jlink: a sua JRE

O `jdeps` analisa o JAR e lista os módulos da plataforma de que ele depende; o `jlink` monta uma JRE contendo **só** esses módulos:

```dockerfile
FROM eclipse-temurin:21-jdk AS jre-minima
COPY --from=build /src/target/pedidos-api.jar /app.jar
RUN jdeps --print-module-deps --ignore-missing-deps --multi-release 21 /app.jar > modulos.txt \
 && jlink --add-modules "$(cat modulos.txt),jdk.crypto.ec" \
          --strip-debug --no-man-pages --no-header-files --compress=zip-6 \
          --output /jre-minima

FROM debian:12-slim
COPY --from=jre-minima /jre-minima /opt/jre
COPY --from=jre-minima /app.jar /app/app.jar
ENTRYPOINT ["/opt/jre/bin/java", "-jar", "/app/app.jar"]
```

O `jdeps` não enxerga o que é carregado por reflexão ou por `ServiceLoader` (drivers JDBC, provedores de criptografia, `jdk.crypto.ec` para TLS moderno), então revise a lista e acrescente módulos à mão; testar a imagem com o fluxo real é obrigatório. O custo: você mantém a sua própria distribuição de JRE, e a atualização de segurança da JVM passa a ser uma reconstrução da sua imagem.

### O JAR em camadas

Um Spring Boot *fat jar* de 60 MB muda inteiro a cada commit, ainda que só 200 KB de código tenham mudado: as dependências estão dentro dele. A solução é **extrair** o JAR em camadas, da que menos muda para a que mais muda, e copiar cada uma com seu próprio `COPY` (a imagem passa a ter camadas separadas para as dependências e para o código):

```dockerfile
FROM eclipse-temurin:21-jre AS extrai
WORKDIR /builder
COPY --from=build /src/target/pedidos-api.jar application.jar
RUN java -Djarmode=tools -jar application.jar extract --layers --destination extracted

FROM eclipse-temurin:21-jre
WORKDIR /app
COPY --from=extrai /builder/extracted/dependencies/ ./
COPY --from=extrai /builder/extracted/spring-boot-loader/ ./
COPY --from=extrai /builder/extracted/snapshot-dependencies/ ./
COPY --from=extrai /builder/extracted/application/ ./
ENTRYPOINT ["java", "-jar", "application.jar"]
```

Agora uma mudança no código só reescreve a camada `application/` (poucos KB); as outras vêm do cache de build **e** são reaproveitadas no `docker pull`, porque os nós já têm essas camadas. Esse é o `-Djarmode=tools` do Spring Boot 3.3 em diante; em versões anteriores o equivalente era `-Djarmode=layertools extract`, com outro nome de launcher. Confira a documentação da sua versão.

## Na prática

Este pequeno programa mostra por que a JVM em container precisa de atenção, e é o que você roda para conferir o efeito de `-XX:MaxRAMPercentage`:

```java
public class Runtime21 {
    public static void main(String[] args) {
        long modulos = ModuleLayer.boot().modules().size();
        long maxMb = Runtime.getRuntime().maxMemory() / (1024 * 1024);
        System.out.printf("java %s, %d módulos, heap máximo %d MB, %d CPUs%n",
            Runtime.version().feature(), modulos, maxMb, Runtime.getRuntime().availableProcessors());
    }
}
```

Com `docker run -m 512m` e a imagem JDK, a saída foi `java 21, 62 módulos, heap máximo 123 MB, 22 CPUs`: a JVM respeita o limite do cgroup, mas por padrão usa só **25%** dele como heap. Com `-XX:MaxRAMPercentage=75` o heap sobe para 371 MB. Deixe margem para metaspace, pilhas das threads e memória nativa, e não passe de 75–80%; senão o OOM killer do cgroup (exit 137) mata o processo antes de a JVM lançar `OutOfMemoryError`. E `-XX:+ExitOnOutOfMemoryError` faz o container sair (e a política de restart, aula 19, agir) em vez de ficar meio vivo.

Trade-offs de base: `eclipse-temurin:21-jre` (Ubuntu, glibc) é a escolha segura; a variante `-alpine` usa musl, menor, mas com diferenças de DNS, de fontes e de bibliotecas nativas; distroless não tem shell, o que reduz superfície e dificulta o diagnóstico. Escolha pelo que o seu time consegue depurar às 3 da manhã.

## Armadilhas comuns

- **Copiar o `target/` inteiro.** Leva fontes e classes intermediárias. Copie só o JAR (ou as camadas extraídas).
- **Rodar `mvn package` no estágio final.** O estágio final perde o ganho: Maven e JDK voltam para a imagem.
- **`jlink` sem `jdk.crypto.ec`** e outros módulos de reflexão. A aplicação sobe e falha no primeiro handshake TLS ou na primeira conexão JDBC.
- **Nome do estágio errado em `--from`.** `COPY --from=build` com o estágio chamado `builder` falha; use `AS` e confira, ou `--from=0`.
- **Esquecer `--target`.** Para depurar ou testar o estágio de build, `docker build --target build` para ali; sem ele, você sempre constrói tudo.
- **Medir só o tamanho local.** O que importa para o deploy é o que se transfere. Camadas compartilhadas com as imagens anteriores não são baixadas de novo, e por isso o JAR em camadas vale mais que a economia de megabytes.

## Checklist de domínio

- [ ] Você escreve um Dockerfile multi-stage em que só JRE, JAR e usuário sem privilégio chegam à imagem final
- [ ] Você explica a queda de tamanho entre JDK, JRE e `jlink` e o que se perde em cada degrau
- [ ] Você usa `jdeps` e `jlink` e sabe por que precisa revisar a lista de módulos
- [ ] Você extrai um Spring Boot em camadas e explica o ganho no cache e no pull
- [ ] Você configura `MaxRAMPercentage` conhecendo o padrão de 25%

## Para ir além

- [Docker Docs: Multi-stage builds](https://docs.docker.com/build/building/multi-stage/)
- [Spring Boot: Efficient container images](https://docs.spring.io/spring-boot/reference/packaging/container-images/efficient-images.html)
- [Oracle: jlink](https://docs.oracle.com/en/java/javase/21/docs/specs/man/jlink.html)
- [Oracle: jdeps](https://docs.oracle.com/en/java/javase/21/docs/specs/man/jdeps.html)
