> **Em uma frase:** `Up` só diz que o processo existe, não que a aplicação atende; o `HEALTHCHECK` roda um comando de tempos em tempos e marca o container como `starting`, `healthy` ou `unhealthy`, mas o Docker, sozinho, **não faz nada** com um container `unhealthy`; e o `.dockerignore` é o par que mantém o contexto de build pequeno e livre de segredos.

## O problema

O painel mostra `Up 3 days` para a `pedidos-api`, e os clientes recebem 503 há uma hora: a JVM está viva, mas o pool de conexões com o banco travou depois de uma queda de rede. Para o Docker, o processo existe, logo o container está bem. Outro dia, alguém roda `docker build .` e a imagem sai com 1,4 GB: o `COPY . .` levou o `.git`, o `target/` antigo e um `.env` com a senha do banco de desenvolvimento.

São dois lados do mesmo cuidado com a imagem: dizer ao Docker **como saber** se a aplicação está viva, e dizer ao build **o que não entra**.

## Como funciona

### HEALTHCHECK

A instrução define um comando que o Docker executa **dentro do container**. O código de saída decide: `0` é saudável, `1` é não saudável (o `2` é reservado). O estado fica em `docker ps` e em `docker inspect`:

| Estado | Quando |
|---|---|
| `starting` | do início do container até o primeiro sucesso (falhas dentro do `start-period` não contam) |
| `healthy` | o último teste passou |
| `unhealthy` | `retries` falhas consecutivas depois do `start-period` |

As opções, com os valores padrão: `--interval=30s` (entre testes), `--timeout=30s` (um teste que passa disso conta como falha), `--start-period=0s` (carência para a JVM subir) e `--retries=3`. Há também `--start-interval` (a cada quantos segundos testar durante o `start-period`, padrão 5 s, no Docker 25 em diante). `HEALTHCHECK NONE` desliga o da imagem base.

O ponto que quase todo mundo supõe errado: **o Docker Engine não reinicia nem remove um container `unhealthy`**. O estado é uma informação: aparece em `docker ps`, gera o evento `health_status` e é lida por quem sabe usá-la, como o Docker Swarm (que substitui a tarefa), o Compose com `depends_on: condition: service_healthy` (aula 22), proxies e ferramentas de *autoheal*. Já o Kubernetes ignora o `HEALTHCHECK` da imagem e usa as próprias probes. Uma política `restart: always` também não reage a `unhealthy`: ela só reage ao processo que **termina**.

Num container de JRE não há `curl`. As saídas são instalar `curl` na imagem (mais superfície), usar `wget` do busybox, ou escrever a sonda em Java. O endpoint do servidor e a sonda abaixo formam um par completo; o servidor só responde 200 quando o arquivo `/tmp/pronto` existe, para você simular o banco conectado:

```java
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;

public class Saude {
    public static void main(String[] args) throws IOException {
        HttpServer servidor = HttpServer.create(new InetSocketAddress(8080), 0);
        servidor.createContext("/saude", troca -> {
            boolean pronto = Files.exists(Path.of("/tmp/pronto")); // simula "banco conectado"
            byte[] corpo = (pronto ? "{\"status\":\"UP\"}" : "{\"status\":\"DOWN\"}").getBytes(StandardCharsets.UTF_8);
            troca.sendResponseHeaders(pronto ? 200 : 503, corpo.length);
            troca.getResponseBody().write(corpo);
            troca.close();
        });
        servidor.start();
        System.out.println("escutando em :8080");
    }
}
```

```java
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;

public class Sonda {
    public static void main(String[] args) {
        try {
            HttpClient cliente = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(2)).build();
            HttpRequest req = HttpRequest.newBuilder(URI.create(args[0])).timeout(Duration.ofSeconds(2)).build();
            int status = cliente.send(req, HttpResponse.BodyHandlers.discarding()).statusCode();
            System.exit(status == 200 ? 0 : 1); // 0 = saudável, 1 = não saudável
        } catch (Exception e) {
            System.exit(1);
        }
    }
}
```

```dockerfile
FROM eclipse-temurin:21-jdk
WORKDIR /app
COPY Saude.java Sonda.java ./
RUN javac Saude.java Sonda.java
HEALTHCHECK --interval=3s --timeout=3s --start-period=4s --retries=2 \
  CMD ["java", "-cp", "/app", "Sonda", "http://localhost:8080/saude"]
CMD ["java", "-cp", "/app", "Saude"]
```

Subindo esse container e criando e removendo o arquivo, o `docker ps` mostra a sequência: `Up 6 seconds (health: starting)`, depois `Up 15 seconds (healthy)` e, depois de `rm /tmp/pronto`, `Up 24 seconds (unhealthy)`, com `State.Status` continuando em `running`. Observe também que cada teste inicia uma JVM nova (centenas de milissegundos de CPU); com um intervalo curto isso pesa, e um endpoint HTTP interno testado por `wget` costuma ser mais barato.

O que o teste deve verificar: a **capacidade de atender** (por exemplo, `/saude` que consulta o pool de conexões com um timeout curto), e não o simples fato de a porta estar aberta. Evite testar dependências externas profundas, ou uma queda do banco marcará todas as réplicas como `unhealthy` ao mesmo tempo.

### .dockerignore

O `.dockerignore` fica na raiz do contexto, e as suas linhas excluem arquivos **antes** de o contexto ser enviado ao BuildKit (aula 13). Ele usa padrões parecidos com os do `.gitignore`, com `**` para qualquer profundidade e `!` para abrir exceções:

```text
.git
.idea
**/*.iml
target/
.env
.env.*
*.log
docker-compose*.yml
!target/app.jar
```

Ele economiza tempo (um contexto de 1,2 GB passa a ter 3 MB) e protege: um `.env` ignorado não pode ser copiado por um `COPY . .` por engano. A exceção `!target/app.jar` mostra um padrão útil quando o JAR é gerado fora do Docker: ignore tudo de `target/` e libere só o artefato. O arquivo `Dockerfile.dockerignore` ao lado do Dockerfile permite uma lista por Dockerfile.

## Na prática

Para acompanhar a saúde: `docker ps --format '{{.Names}} {{.Status}}'`, `docker inspect --format '{{json .State.Health}}' api` (traz o `FailingStreak` e o log dos últimos 5 testes, com saída e código) e `docker events --filter event=health_status`. Em produção o desenho típico é: o `HEALTHCHECK` alimenta o orquestrador (Swarm, Compose com `service_healthy`), e uma verificação **externa** (monitoramento, balanceador) decide o tráfego. Se você precisa de reinício automático em Docker puro, use um processo que observe o evento e execute `docker restart`, ciente de que isso é um acessório, não uma função do Engine.

Escolha `start-period` pelo tempo de partida real (uma JVM com Spring leva de 10 a 40 s), `interval` na casa de 10 a 30 s e `timeout` menor que o `interval`. Um `retries` de 3 evita que uma pausa de GC marque o container como doente.

## Armadilhas comuns

- **Achar que `unhealthy` reinicia.** Não reinicia. O container continua `running` e recebendo tráfego se ninguém ler o estado.
- **`HEALTHCHECK` sem `start-period`.** A JVM ainda sobe, o teste falha 3 vezes e o container vira `unhealthy` antes de ficar pronto. Defina a carência.
- **Teste que depende de ferramenta ausente.** `curl` não existe em imagens mínimas; o teste falha com código 127 e o container fica `unhealthy` para sempre. Teste o comando dentro da imagem.
- **Teste caro e frequente.** Subir uma JVM a cada 5 s consome CPU contínua. Aumente o intervalo ou use uma ferramenta leve.
- **`.dockerignore` que ignora o que o Dockerfile precisa.** Um `target/` ignorado quebra o `COPY target/app.jar`. Use `!target/app.jar` ou construa dentro do Docker (aula 17).
- **Segredo que sobrevive em outra camada.** O `.dockerignore` só protege o **contexto**. Um `.env` já commitado no Git, copiado por outro caminho, ainda vaza. Trate as duas coisas.

## Checklist de domínio

- [ ] Você descreve os estados `starting`, `healthy` e `unhealthy` e as quatro opções do `HEALTHCHECK`
- [ ] Você explica por que o Docker, sozinho, não reinicia um container `unhealthy` e quem consome esse estado
- [ ] Você escreve uma sonda sem `curl` para uma imagem Java
- [ ] Você monta um `.dockerignore` com exceções e mede o contexto antes e depois
- [ ] Você escolhe `start-period`, `interval` e `retries` com base no tempo de subida real

## Para ir além

- [Dockerfile reference: HEALTHCHECK](https://docs.docker.com/reference/dockerfile/#healthcheck)
- [Docker Docs: .dockerignore e contexto de build](https://docs.docker.com/build/concepts/context/#dockerignore-files)
- [docker container run: opções de health](https://docs.docker.com/reference/cli/docker/container/run/)
- [Docker Docs: eventos do daemon](https://docs.docker.com/reference/cli/docker/system/events/)
