> **Em uma frase:** `ENTRYPOINT` e `CMD` definem o que vira o **PID 1** do container, e é o PID 1 que recebe o SIGTERM do `docker stop`; se ele for um `/bin/sh -c` que não repassa o sinal, a aplicação nunca sabe que deve encerrar, o Docker espera 10 segundos e a mata com SIGKILL.

## O problema

Todo deploy da `pedidos-api` termina com `Exited (137)` e leva exatamente 10 segundos por instância. Pedidos em andamento são cortados, o pool de conexões nunca é fechado e, no Kubernetes, o rollout demora o dobro do necessário. O código tem um shutdown hook bem escrito. Ele simplesmente nunca roda, porque o sinal não chega à JVM.

A aula 6 mostrou o sintoma. Aqui está a causa: a diferença entre a **forma exec** e a **forma shell** de `ENTRYPOINT` e `CMD`, e o que o kernel faz de especial com o processo de PID 1.

## Como funciona

### ENTRYPOINT, CMD e as duas formas

`ENTRYPOINT` é o executável fixo da imagem; `CMD` são os argumentos padrão (ou o comando, se não houver `ENTRYPOINT`), e quem escreve `docker run imagem outro-comando` substitui só o `CMD`. O comando final é `ENTRYPOINT` + `CMD`.

| Forma | Escrita | O que o Docker executa |
|---|---|---|
| **exec** | `ENTRYPOINT ["java", "-jar", "app.jar"]` | o programa direto, **sem shell** |
| **shell** | `ENTRYPOINT java -jar app.jar` | `/bin/sh -c "java -jar app.jar"` |

Na forma shell, o PID 1 é o `sh`, e a JVM é filha dele. O `sh` não repassa sinais ao filho. (Alguns shells fazem `exec` implícito quando o `-c` tem um único comando simples, e outros não; qualquer `&&`, `;` ou pipe mantém o `sh` vivo. Não conte com essa otimização.) A forma exec também não expande variáveis: `["java", "-jar", "$JAR"]` passa a string `$JAR` literal. Para expandir é preciso um shell explícito, e aí a próxima seção importa.

### O que o `docker stop` faz

O `docker stop` envia **SIGTERM** (ou o sinal de `STOPSIGNAL`, por exemplo `SIGQUIT` no nginx) ao PID 1 do container e espera 10 segundos (`-t` muda o prazo, e `stop_grace_period` no Compose). Passado o prazo, envia **SIGKILL**. Dois detalhes do PID 1:

1. O kernel **não aplica a ação padrão** dos sinais ao PID 1 de um namespace. Um programa sem *handler* para SIGTERM simplesmente o ignora quando é PID 1 (fora do container, ele morreria). A JVM instala o handler, então roda os shutdown hooks e sai com **143** (128 + 15).
2. O PID 1 é responsável por **colher processos zumbis**: filhos órfãos são reparentados a ele. Uma aplicação que cria subprocessos e não os espera acumula zumbis.

O teste abaixo usa o mesmo `Servico` (um shutdown hook que imprime mensagens) das quatro maneiras, com `docker stop -t 6`:

| Como o processo sobe | PID 1 | Tempo do stop | Saída | Hook rodou? |
|---|---|---|---|---|
| `["java", "/app/Servico.java"]` (exec) | a JVM | 1 s | 143 | sim |
| `sh -c 'java ...; echo fim'` (shell) | o `sh` | 7 s | 137 | não |
| `sh -c 'exec java ...'` | a JVM | 1 s | 143 | sim |
| `--init` com o mesmo `sh -c '...; echo fim'` | `docker-init` | 1 s | 143 | **não** |

A última linha é sutil: com `--init`, o `docker-init` (o **tini**) vira o PID 1, repassa o SIGTERM ao filho (o `sh`) e colhe zumbis. O `sh` morre na hora, mas a JVM, neta, é encerrada junto com o container sem tratar o sinal. O `--init` resolve o PID 1; **não** conserta uma cadeia de shells no meio. A solução completa é a JVM ser o filho direto, por forma exec ou por `exec` no script.

### O padrão do entrypoint script

Muitas imagens precisam preparar algo antes de iniciar (ajustar permissões, gerar configuração a partir de variáveis). O padrão é um script, com `exec "$@"` no fim, que **substitui** o shell pelo programa:

```sh
#!/bin/sh
set -e
echo "preparando: ajustando permissões e variáveis"
exec "$@"
```

```dockerfile
FROM eclipse-temurin:21-jdk
COPY Servico.java /app/Servico.java
COPY entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh
ENTRYPOINT ["/entrypoint.sh"]
CMD ["java", "/app/Servico.java"]
```

Com `exec`, o `/proc/1/cmdline` do container mostra `java /app/Servico.java`: o script virou a JVM, e o `docker stop` leva 1 segundo e devolve 143. Se você tirar o `exec` (só `"$@"`), o shell espera o filho e engole o sinal: o stop volta a custar o prazo todo e termina com 137. Esse é o erro mais comum dos entrypoints.

## Na prática

O código do outro lado é um **shutdown hook**: a JVM o executa ao receber SIGTERM ou SIGINT, ou quando `System.exit` é chamado. É o lugar de parar de aceitar requisições, esperar as em andamento e fechar recursos. Ele precisa ser rápido (o prazo do `stop` conta) e não deve depender de outras threads que a própria JVM está desligando:

```java
public class Servico {
    public static void main(String[] args) throws Exception {
        Runtime.getRuntime().addShutdownHook(new Thread(() -> {
            System.out.println("SIGTERM recebido: terminando as requisicoes em andamento...");
            try {
                Thread.sleep(500); // simula a drenagem de conexões
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
            System.out.println("encerrado com elegancia");
        }, "shutdown"));

        System.out.println("servico pronto, PID " + ProcessHandle.current().pid());
        Thread.currentThread().join(); // fica vivo até receber um sinal
    }
}
```

Rode com `docker run -d --name s -v "$PWD:/app:ro" eclipse-temurin:21-jdk java /app/Servico.java` e depois `docker stop s; docker logs s`. A primeira linha do log traz `PID 1`: a JVM é o processo principal. Troque o comando por `sh -c 'java /app/Servico.java; echo fim'` e o log mostra `PID 7`, sem as duas mensagens do hook.

Em frameworks, ligue o recurso que o hook usa: no Spring Boot, `server.shutdown=graceful` e `spring.lifecycle.timeout-per-shutdown-phase=20s` (o prazo do framework precisa ser **menor** que o do Docker ou do Kubernetes). No Kubernetes, o equivalente do `stop` é o `terminationGracePeriodSeconds` (30 s por padrão), e o balanceador pode continuar enviando tráfego por alguns segundos depois do SIGTERM: um `preStop` com uma pausa curta evita erros nesse intervalo.

## Armadilhas comuns

- **`CMD java -jar app.jar` (forma shell).** O padrão que gera 137 e 10 s por deploy. Use a forma de lista; se precisar de variáveis, use `exec java $JAVA_OPTS -jar app.jar` em um script.
- **Script sem `exec`.** O último comando do entrypoint precisa ser `exec "$@"`; sem ele o script fica no meio e retém o sinal.
- **`--init` como solução mágica.** Ele ajuda com zumbis e com programas que não tratam sinais como PID 1, mas não atravessa shells intermediários.
- **Hook lento ou que trava.** Um hook que espera um lock ou uma conexão externa estoura o prazo e a JVM leva SIGKILL no meio. Limite o tempo e registre.
- **`docker kill` no deploy.** SIGKILL não tem handler nenhum. Use `docker stop` e, se precisar de prazo maior, `-t 30`.
- **Confundir `CMD` com `ENTRYPOINT`.** Com `ENTRYPOINT` fixo, `docker run img bash` passa `bash` como **argumento** do programa. Para abrir um shell na imagem, use `--entrypoint sh`.

## Checklist de domínio

- [ ] Você diferencia a forma exec da forma shell e diz quem vira o PID 1 em cada uma
- [ ] Você explica por que o PID 1 ignora SIGTERM sem handler e o que a JVM faz com ele
- [ ] Você escreve um entrypoint script com `exec "$@"` e sabe o que acontece sem ele
- [ ] Você decide quando usar `--init` (tini) e conhece a sua limitação
- [ ] Você escreve um shutdown hook e interpreta os códigos 143 e 137

## Para ir além

- [Dockerfile reference: ENTRYPOINT](https://docs.docker.com/reference/dockerfile/#entrypoint)
- [Dockerfile reference: CMD](https://docs.docker.com/reference/dockerfile/#cmd)
- [docker container stop](https://docs.docker.com/reference/cli/docker/container/stop/)
- [tini: a tiny init for containers](https://github.com/krallin/tini)
- [man7.org: pid_namespaces(7)](https://man7.org/linux/man-pages/man7/pid_namespaces.7.html)
