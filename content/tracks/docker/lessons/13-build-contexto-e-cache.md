> **Em uma frase:** o `docker build` envia uma pasta inteira (o **contexto**) ao BuildKit, que executa o Dockerfile instrução por instrução e **reaproveita** o resultado de cada uma quando a chave de cache não mudou; entender o que entra nessa chave, e que a invalidação acontece **em cascata**, é a diferença entre um build de 8 segundos e um de 8 minutos.

## O problema

A `pedidos-api` leva 7 minutos para buildar no CI, e a cada correção de uma vírgula o Maven baixa 300 MB de dependências de novo. O `docker build .` começa com `transferring context: 1.2GB`, porque a pasta tem o `.git`, o `target/` antigo e um `node_modules` esquecido. O cache existe e ninguém o aproveita: a ordem das linhas do Dockerfile o invalida sempre no primeiro passo caro.

Duas perguntas resolvem quase tudo: **o que o build envia** e **o que decide se um passo é refeito**.

## Como funciona

### O contexto

O argumento `.` de `docker build .` é o **contexto**: o cliente empacota essa pasta (menos o que o `.dockerignore` excluir) e a entrega ao BuildKit, o motor de build padrão desde o Docker 23. O Dockerfile só consegue `COPY` o que estiver dentro dele; e quanto maior o contexto, mais tempo se perde antes do primeiro passo. O BuildKit transfere de forma incremental (só o que as instruções `COPY` realmente pedem e que mudou), mas um `.git` de 800 MB ainda custa para ser examinado.

### A chave de cache

Cada instrução vira um nó do grafo de build, e o resultado dela é guardado sob uma chave. A chave combina:

| Instrução | O que entra na chave |
|---|---|
| `FROM` | o digest da imagem base (um `FROM x:1` que mudou de conteúdo invalida tudo) |
| `RUN` | o **texto** do comando, as variáveis `ENV`/`ARG` visíveis e a chave do passo anterior |
| `COPY` e `ADD` | o **checksum do conteúdo** dos arquivos copiados (e metadados como o modo) e a chave do passo anterior |
| `WORKDIR`, `ENV`, `USER` | o próprio texto e a chave do passo anterior |

Duas consequências que pegam todo mundo:

1. **O `RUN` não olha o mundo externo.** `RUN apt-get update && apt-get install -y curl` tem o mesmo texto hoje e em seis meses; o BuildKit reaproveita a camada velha, com índices de pacote velhos. O mesmo vale para `RUN git clone ...` e `RUN curl .../latest`. Para forçar a renovação use `--no-cache`, `--pull` (baixa a base de novo) ou mude um argumento que faça parte do texto.
2. **A invalidação é em cascata.** A chave de cada passo inclui a do anterior. Se o passo 3 muda, **todos** os seguintes são refeitos, mesmo que o conteúdo deles não tenha relação com a mudança.

O programa abaixo calcula essa cadeia para um Dockerfile de quatro passos, lendo os arquivos reais. Mude o `src/App.java` e só a última chave muda; mude o `pom.xml` e todas as que vêm depois dele mudam:

```java
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.util.HexFormat;
import java.util.List;

public class ChaveDeCache {
    record Passo(String instrucao, List<Path> arquivos) {}

    static String sha256(byte[]... partes) throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        for (byte[] p : partes) md.update(p);
        return HexFormat.of().formatHex(md.digest()).substring(0, 12);
    }

    public static void main(String[] args) throws Exception {
        List<Passo> passos = List.of(
            new Passo("FROM eclipse-temurin:21-jdk", List.of()),
            new Passo("COPY pom.xml .", List.of(Path.of("pom.xml"))),
            new Passo("RUN mvn dependency:go-offline", List.of()),
            new Passo("COPY src ./src", List.of(Path.of("src/App.java"))));
        String chave = "";
        for (Passo p : passos) {
            byte[] conteudo = new byte[0];
            for (Path f : p.arquivos()) conteudo = Files.readAllBytes(f); // COPY/ADD: o conteúdo entra na chave
            chave = sha256(chave.getBytes(StandardCharsets.UTF_8), p.instrucao().getBytes(StandardCharsets.UTF_8), conteudo);
            System.out.printf("%s  %s%n", chave, p.instrucao());
        }
    }
}
```

É uma simplificação (o BuildKit usa o grafo e os metadados dos arquivos, não essa conta), mas o comportamento observável é o mesmo, e é exatamente o que você vai implementar no exercício desta trilha.

## Na prática

A ordem certa coloca no topo o que muda **pouco** e embaixo o que muda **muito**. Para um projeto Maven:

```dockerfile
FROM maven:3-eclipse-temurin-21 AS build
WORKDIR /src
COPY pom.xml .
RUN --mount=type=cache,target=/root/.m2 mvn -B dependency:go-offline
COPY src ./src
RUN --mount=type=cache,target=/root/.m2 mvn -B -o package -DskipTests
```

Primeiro só o `pom.xml`, depois as dependências; o código fonte entra por último. Uma mudança em `src/` refaz apenas as duas últimas linhas, e o `go-offline` vem do cache. O `RUN --mount=type=cache` vai além: guarda o diretório `/root/.m2` **entre builds**, fora das camadas da imagem. Mesmo quando o `pom.xml` muda e o passo é refeito, o Maven só baixa o que falta. Esse cache não vai para a imagem final, e não existe para quem faz o build em outra máquina, a menos que o CI o exporte.

O BuildKit mostra o que reaproveitou. Depois de mudar um arquivo em `src/`, a saída é parecida com:

```text
=> CACHED [2/6] WORKDIR /src
=> CACHED [3/6] COPY pom.xml .
=> CACHED [4/6] RUN mvn dependency:go-offline
=> [5/6] COPY src ./src
=> [6/6] RUN mvn -o package
```

Para o CI, onde cada execução começa em uma máquina limpa, exporte e importe o cache: `docker buildx build --cache-from type=registry,ref=reg/app:cache --cache-to type=registry,ref=reg/app:cache,mode=max .` (ou `type=gha` no GitHub Actions). E para credenciais durante o build (um token de repositório privado), use `RUN --mount=type=secret,id=tok ...` com `docker build --secret id=tok,src=token.txt`: o arquivo existe em `/run/secrets/tok` só durante o passo e **não** fica em nenhuma camada. A aula 14 mostra por que `ARG` não serve para isso.

## Armadilhas comuns

- **`COPY . .` antes das dependências.** Qualquer mudança em qualquer arquivo invalida o `COPY` e, em cascata, o download das dependências. Copie o descritor primeiro.
- **Cache velho de `apt-get update`.** Separe `RUN apt-get update` de `RUN apt-get install` e o segundo usa índices de meses atrás (e falha com 404). Mantenha os dois no **mesmo** `RUN`, e limpe `/var/lib/apt/lists`, no mesmo passo.
- **Contexto gigante.** Um `.git` e um `target/` no contexto atrasam todo build e invalidam o `COPY . .` por causa de arquivos que a imagem nem usa. Use `.dockerignore` (aula 16).
- **Confiar no cache para ser reprodutível.** O cache é uma otimização, não uma garantia: o mesmo Dockerfile em outra máquina pode resultar em imagem diferente. Builds de release devem rodar com `--pull` e sem cache, ou com o cache controlado pelo CI.
- **Apagar em outra camada.** Um `RUN rm -rf /tmp/*` depois de um `COPY` grande não diminui a imagem (whiteout, aula 5). Apague no mesmo `RUN` que criou, ou use um estágio de build (aula 17).
- **Mudar o `ARG` no meio.** Um `ARG` com valor diferente invalida todos os `RUN` posteriores que o enxergam. Declare-o perto de onde é usado.

## Checklist de domínio

- [ ] Você explica o que o contexto de build é e por que o `.dockerignore` importa
- [ ] Você diz o que entra na chave de cache de `RUN`, `COPY` e `ADD`
- [ ] Você prevê quais passos são refeitos depois de uma mudança, lembrando da cascata
- [ ] Você ordena um Dockerfile Java para que o código mude só as últimas linhas
- [ ] Você usa `--mount=type=cache` e `--mount=type=secret` e sabe o que cada um não grava na imagem

## Para ir além

- [Docker Docs: Build cache](https://docs.docker.com/build/cache/)
- [Docker Docs: Optimize cache usage in builds](https://docs.docker.com/build/cache/optimize/)
- [Docker Docs: Build secrets](https://docs.docker.com/build/building/secrets/)
- [Docker Docs: Build context](https://docs.docker.com/build/concepts/context/)
