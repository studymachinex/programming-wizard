> **Em uma frase:** `depends_on` na forma curta só controla a ordem em que os containers são **criados e iniciados**, não o momento em que o banco passa a aceitar conexões; para esperar de verdade, use `condition: service_healthy` com um `healthcheck` honesto, e mantenha na aplicação um retry com backoff, porque o banco também pode cair depois da subida.

## O problema

Em um `docker compose up` a frio, a `loja-api` inicia, tenta abrir o pool de conexões e morre com `Connection refused` (em Java, `java.net.ConnectException`; no driver JDBC, `PSQLException: Connection to db:5432 refused`). O Postgres está "Up" desde 300 ms antes, mas na primeira execução ele ainda cria o cluster de dados, roda os scripts de `/docker-entrypoint-initdb.d`, reinicia e só então abre a porta. O `depends_on: [db]` foi respeitado: o container `db` **foi iniciado** antes. Só que iniciado não é pronto.

O sintoma que confunde é a intermitência: na segunda vez tudo funciona (o volume já tem dados e o banco sobe em 1 s), no CI falha uma vez a cada três, e o time coloca um `sleep 10` no entrypoint. Um `sleep` falha na máquina lenta e desperdiça tempo na rápida. Resolver de verdade tem duas partes: o **Compose** esperar a prontidão e a **aplicação** tolerar a indisponibilidade.

## Como funciona

### O que o `depends_on` curto garante

Com `depends_on: [db]` (equivalente a `condition: service_started`), o Compose cria e inicia `db`, e **logo depois** inicia a `api`. A condição é "o processo principal foi iniciado", o mesmo estado que o `docker ps` mostra como `Up`. Ele também dá a ordem inversa no `down` (a `api` para antes do `db`) e faz `docker compose up api` trazer o `db` junto. Nada além disso.

### As três condições

```yaml
services:
  api:
    build: .
    depends_on:
      db:
        condition: service_healthy
        restart: true
      migra:
        condition: service_completed_successfully
      cache:
        condition: service_started

  migra:
    build: ./migracoes
    depends_on:
      db:
        condition: service_healthy

  db:
    image: postgres:16-alpine
    environment:
      POSTGRES_PASSWORD: ${DB_PASSWORD:?defina DB_PASSWORD}
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -h 127.0.0.1 -U postgres"]
      interval: 3s
      timeout: 3s
      retries: 20
      start_period: 10s

  cache:
    image: redis:7-alpine
```

- **`service_started`**: o container iniciou. É o padrão e serve para o que sobe rápido e é tolerante, como o Redis, que a aplicação trata com timeout próprio.
- **`service_healthy`**: o `healthcheck` do serviço (aula 16) está `healthy`. O Compose mostra `Container db Waiting` e depois `Healthy` e só então inicia a `api`. Sem `healthcheck` definido na imagem nem no arquivo, a condição não pode ser satisfeita e o `up` falha na hora, com `container db has no healthcheck configured`.
- **`service_completed_successfully`**: o container terminou com **código 0**. É o padrão para *jobs de uma vez*: migração de schema (Flyway, Liquibase), carga inicial, geração de certificado. Com código diferente de 0, a subida inteira falha.

O campo `restart: true` pede que, se o Compose **reiniciar** o `db` (por um `docker compose restart db` ou por uma atualização da configuração), reinicie também os dependentes. E `required: false` deixa o `depends_on` de um serviço opcional, de um *profile* que pode não estar ativo, sem derrubar o resto.

O teste de saúde precisa dizer a verdade. O `pg_isready` sem `-h` consulta o **socket Unix**, e durante a primeira inicialização a imagem oficial do Postgres sobe um servidor **temporário**, sem escutar em TCP, para rodar os scripts de init. Usar `-h 127.0.0.1` obriga o teste a passar pela porta TCP, a mesma que a aplicação vai usar, e que só abre no servidor definitivo. Um healthcheck que testa um caminho diferente do real é uma mentira que o Compose acredita.

### `up --wait`

`docker compose up -d --wait` volta ao terminal apenas quando todos os serviços estão `running` e, onde há healthcheck, `healthy`; se algum falhar, o comando termina com erro. É a peça que faltava para scripts e CI: `up -d --wait && ./testes-de-integracao.sh` não depende de `sleep`.

### Por que a aplicação ainda precisa de retry

O Compose só cuida da **subida**. Depois, o banco pode reiniciar (atualização, falta de memória, uma `restart` policy em ação, uma falha de rede), e a aplicação, já rodando, recebe o mesmo `Connection refused`. Se ela só funcionar quando o banco já estava pronto na partida, a dependência foi escondida, não resolvida. Em produção a ordem de subida nem existe: um orquestrador inicia tudo ao mesmo tempo, em máquinas diferentes. O padrão robusto é **tentar de novo com espera crescente** (*exponential backoff*) e com **jitter**, uma pequena variação aleatória, para que várias instâncias não martelem o banco no mesmo instante.

```java
import java.time.Duration;
import java.util.concurrent.Callable;
import java.util.concurrent.ThreadLocalRandom;

public class Retry {

    /** Tenta a operação até `maximo` vezes; a espera dobra de `inicial` até `teto`, com jitter de até 20%. */
    static <T> T comBackoff(Callable<T> operacao, int maximo, Duration inicial, Duration teto) throws Exception {
        long espera = inicial.toMillis();
        for (int tentativa = 1; ; tentativa++) {
            try {
                return operacao.call();
            } catch (Exception e) {
                if (tentativa >= maximo) throw e;
                long jitter = ThreadLocalRandom.current().nextLong(espera / 5 + 1);
                System.out.printf("tentativa %d falhou (%s); nova tentativa em %d ms%n", tentativa, e.getMessage(), espera + jitter);
                Thread.sleep(espera + jitter);
                espera = Math.min(espera * 2, teto.toMillis());
            }
        }
    }

    public static void main(String[] args) throws Exception {
        int[] chamadas = {0};
        String resposta = comBackoff(() -> {
            if (++chamadas[0] < 4) throw new java.net.ConnectException("Connection refused");
            return "conectado na tentativa " + chamadas[0];
        }, 8, Duration.ofMillis(200), Duration.ofSeconds(5));
        System.out.println(resposta);
    }
}
```

Uma execução (os números variam por causa do jitter): as três primeiras tentativas falham, com esperas de cerca de 225, 400 e 924 ms, e a quarta conecta. Na prática, você raramente escreve isso à mão: o **HikariCP** reconecta sozinho em segundo plano e tem `initializationFailTimeout` para decidir se a falha na primeira conexão derruba a aplicação, e bibliotecas como Resilience4j e o Spring Retry trazem o backoff pronto. O importante é **configurar** esse comportamento, em vez de aceitar o padrão que derruba a JVM na primeira recusa.

## Na prática

Um experimento local reproduz tudo. Uma `api` que tenta conectar em `db:5432`, primeiro com `depends_on: [db]` curto e depois com `service_healthy`:

```text
[depends_on curto] a API inicia ao mesmo tempo que o banco termina de preparar o cluster
api-1  | tentativa 1: ConnectException: Connection refused (connect failed) (nova tentativa em 200 ms)
api-1  | tentativa 2: ConnectException: Connection refused (connect failed) (nova tentativa em 400 ms)
api-1  | tentativa 3: conectado a db:5432

[service_healthy] a API só inicia depois que o db informa Healthy
 Container demo2-db-1 Waiting
 Container demo2-db-1 Healthy
 Container demo2-api-1 Started
api-1  | tentativa 1: conectado a db:5432
```

Para depurar, três comandos bastam: `docker compose ps` (a coluna de status mostra `(health: starting)` e `(healthy)`), `docker inspect --format '{{json .State.Health}}' <container>` (o `FailingStreak` e a saída dos últimos testes) e `docker compose logs db` (o banco diz quando está pronto: `database system is ready to accept connections`; na primeira subida a mensagem aparece **duas vezes**, a primeira do servidor temporário de inicialização e a segunda do definitivo). Se a `api` nunca inicia, o culpado quase sempre é o healthcheck do `db`: um comando que não existe na imagem (código 127), uma senha ou usuário errados no `pg_isready -U`, ou um `start_period` curto demais.

Use `docker compose up -d --wait --wait-timeout 120` no CI: o tempo limite evita um job pendurado, e o erro aponta o serviço que não ficou saudável.

## Armadilhas comuns

- **Achar que `depends_on` espera o banco.** Na forma curta, não espera. Sem `condition: service_healthy`, a primeira subida é uma loteria.
- **Healthcheck que não testa o que a aplicação usa.** `pg_isready` pelo socket Unix, ou um `exit 0`, deixa o Compose liberar a API cedo demais. Teste pela mesma porta e pelo mesmo caminho.
- **`sleep` no entrypoint.** Lento onde sobra tempo e insuficiente onde falta. Use healthcheck e retry.
- **Esquecer que a aplicação precisa de retry.** O Compose cuida da subida; as quedas depois dela são da aplicação.
- **`service_healthy` sem `start_period`.** Uma JVM ou um banco com restauração demora mais que `interval x retries`: o serviço vira `unhealthy` antes de terminar de subir. Dê carência.
- **Migração como parte da API.** Quando a migração roda dentro da API e há várias réplicas, duas migram ao mesmo tempo. Um serviço `migra` com `service_completed_successfully` roda **uma vez**.
- **Backoff sem teto e sem jitter.** Esperas que dobram sem limite deixam a aplicação "morta" por minutos depois que o banco voltou; sem jitter, todas as instâncias reconectam juntas.

## Checklist de domínio

- [ ] Você explica a diferença entre um container **iniciado** e um serviço **pronto**
- [ ] Você escreve `depends_on` com `service_started`, `service_healthy` e `service_completed_successfully` e sabe quando usar cada um
- [ ] Você escreve um healthcheck de Postgres que passa pela porta TCP e define `start_period`
- [ ] Você usa `docker compose up --wait` no CI em vez de `sleep`
- [ ] Você implementa ou configura retry com backoff exponencial e jitter na aplicação, e sabe por que ele continua necessário

## Para ir além

- [Docker Docs: ordem de inicialização no Compose](https://docs.docker.com/compose/how-tos/startup-order/)
- [Compose Specification: depends_on](https://docs.docker.com/reference/compose-file/services/#depends_on)
- [Docker Docs: docker compose up (opção --wait)](https://docs.docker.com/reference/cli/docker/compose/up/)
- [HikariCP: configuração (initializationFailTimeout)](https://github.com/brettwooldridge/HikariCP#gear-configuration-knobs-baby)
- [AWS Architecture Blog: Exponential Backoff and Jitter](https://aws.amazon.com/blogs/architecture/exponential-backoff-and-jitter/)
