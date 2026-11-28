> **Em uma frase:** a *restart policy* diz ao daemon o que fazer quando o processo de um container termina (`no`, `on-failure[:N]`, `always` ou `unless-stopped`), com um backoff que começa em 100 ms, dobra até um minuto e recomeça depois de 10 segundos de execução estável; e o `docker events` é o diário em que tudo isso, e mais o que o Docker faz com seus containers, fica registrado.

## O problema

O banco de relatórios cai às 3 da manhã por falta de memória e ninguém o levanta até as 8. No mês seguinte alguém coloca `--restart always` em todos os containers e, em uma sexta-feira, um deploy com um erro de configuração faz a `pedidos-api` morrer em um segundo, reiniciar e morrer de novo, centenas de vezes, enchendo o log e a CPU do nó. Outra pessoa roda `docker stop` na manutenção e o container volta sozinho depois de um reboot, em plena janela de manutenção.

A política certa evita as três coisas, e para escolhê-la é preciso saber exatamente o que cada uma faz e o que o daemon registra sobre isso.

## Como funciona

### As quatro políticas

Definidas com `docker run --restart <política>` (ou `restart:` no Compose) e alteráveis com `docker update --restart`:

| Política | Reinicia quando o processo termina | Depois que **você** pára o container | Quando o daemon reinicia |
|---|---|---|---|
| `no` (padrão) | nunca | fica parado | não volta |
| `on-failure[:N]` | só com código de saída diferente de 0, até `N` vezes | fica parado | não volta |
| `always` | sempre, até com código 0 | fica parado **até o daemon reiniciar** | volta |
| `unless-stopped` | sempre | fica parado | volta, **a menos que** tenha sido parado à mão |

Os detalhes que contam:

- **`always` e o `docker stop`.** Um container `always` que você parou à mão não é reiniciado no momento. Mas na próxima vez que o daemon subir (reboot do host, atualização do Docker), ele volta, mesmo parado de propósito. A `unless-stopped` existe para respeitar esse pedido: o que você parou continua parado depois do reboot.
- **`on-failure` e `N`.** `on-failure:3` permite **três reinícios** (quatro execuções no total); o `RestartCount` do `docker inspect` mostra quantos já ocorreram. A contagem é acumulada: mesmo que cada execução dure um minuto, depois do terceiro reinício o container fica `Exited`. `on-failure` não volta com o reinício do daemon.
- **`--rm` não combina.** `docker run --rm --restart always` falha com `conflicting options: cannot specify both --restart and --rm`.
- **A política só vale para o que sobe de verdade.** Segundo a documentação, ela só passa a valer depois que o container inicia com sucesso (fica rodando por pelo menos 10 s, monitorado pelo Docker), o que impede um container que nunca sobe de entrar em um laço. Ela vale para containers, não para serviços do Swarm (que têm `--restart-condition` próprio).

### O backoff

O daemon não reinicia um processo que cai na hora, em laço: ele espera antes de cada reinício, e a espera **dobra** a cada falha seguida, de 100 ms até o teto de **1 minuto**. Se o container ficar rodando por 10 segundos ou mais antes de cair, a espera volta a 100 ms. Num teste local com `--restart on-failure:5` e um comando que sai com 1 na hora, medi os intervalos entre o `die` e o `start` seguinte: cerca de 0,15 s, 0,2 s, 0,4 s, 0,8 s e 1,6 s (a primeira, de 100 ms, mais o custo de recriar o container), e depois o `RestartCount=5`, estado `exited`. Com um container que roda 11 s e sai com 1 e `on-failure:2`, a espera caiu para cerca de 0,15 s a cada reinício (reset), mas o limite de 2 reinícios continuou valendo: três execuções, e fim.

O programa abaixo calcula esse calendário. Ele mostra por que um laço de falhas não derruba o nó: depois de uns dez reinícios, o container é tentado uma vez por minuto:

```java
import java.time.Duration;
import java.util.Locale;

public class Backoff {
    static final Duration INICIAL = Duration.ofMillis(100);
    static final Duration TETO = Duration.ofMinutes(1);

    /** Espera antes da n-ésima reinicialização consecutiva (n começa em 1). */
    static Duration espera(int n) {
        Duration d = INICIAL;
        for (int i = 1; i < n && d.compareTo(TETO) < 0; i++) d = d.multipliedBy(2);
        return d.compareTo(TETO) > 0 ? TETO : d;
    }

    public static void main(String[] args) {
        Duration acumulado = Duration.ZERO;
        for (int n = 1; n <= 12; n++) {
            acumulado = acumulado.plus(espera(n));
            System.out.printf(Locale.ROOT, "reinício %2d: espera %6d ms (acumulado %5.1f s)%n", n, espera(n).toMillis(), acumulado.toMillis() / 1000.0);
        }
    }
}
```

A saída vai de `reinício 1: espera 100 ms` a `reinício 10: espera 51200 ms (acumulado 102.3 s)` e fica em `60000 ms` dali em diante.

### docker events

O daemon publica um fluxo de eventos de tudo o que acontece. O `docker events` o lê em tempo real; `--since` e `--until` pedem o histórico, e `--filter` restringe por tipo (`type=container`), evento (`event=die`), nome ou rótulo. Para o container com `on-failure:2` que sai com 3, o fluxo foi:

```text
2026-11-28T20:48:13 container create <id> (image=alpine:3, name=d2e)
2026-11-28T20:48:13 container start  <id> (image=alpine:3, name=d2e)
2026-11-28T20:48:14 container die    <id> (execDuration=0, exitCode=3, image=alpine:3, name=d2e)
2026-11-28T20:48:14 container start  <id> (image=alpine:3, name=d2e)
2026-11-28T20:48:14 container die    <id> (execDuration=0, exitCode=3, image=alpine:3, name=d2e)
2026-11-28T20:48:14 container start  <id> (image=alpine:3, name=d2e)
2026-11-28T20:48:14 container die    <id> (execDuration=0, exitCode=3, image=alpine:3, name=d2e)
```

O evento `die` traz o `exitCode` (143 e 137 da aula 15, e o `oom` que vem antes de um 137 por memória) e o `execDuration`, que mostra se a execução passou dos 10 s. Um `docker stop` produz `kill` (com o `signal`), `die` e `stop`; um `docker restart`, os dois mais `restart`. Para quem prefere a API, o mesmo fluxo está em `GET /events`, com os filtros em JSON na query string, e é o que a aula 20 consome com Java.

## Na prática

Escolha pelo papel do container:

- **Serviço que deve estar sempre no ar** (a API, um banco de um único nó): `unless-stopped`, para sobreviver a reboots sem desobedecer a um `docker stop` de manutenção. `always` serve quando você quer que ele volte mesmo depois de parado.
- **Tarefa que pode falhar e ser repetida** (um consumidor de fila, um job): `on-failure:5`. Se o erro é permanente, o limite impede o laço; e o código 0 (terminou o trabalho) não reinicia.
- **Comando de uma vez só**: `no`.

O backoff protege a máquina, mas não o diagnóstico: um container com `RestartCount` crescendo e `Status` alternando entre `Restarting` e `Up 2 seconds` é um *crash loop*. Procure no `docker logs` e no `exitCode` do `die`, e combine a política com `-XX:+ExitOnOutOfMemoryError` na JVM (aula 17), para um `OutOfMemoryError` virar uma saída com erro, e não um processo meio vivo que a política não percebe.

Duas lembranças da aula 16: a política **não** reage a `unhealthy` (só ao processo que termina), e a espera é a do daemon, sem alertar ninguém. Monitore o `RestartCount` e os eventos `die`, para saber que o container está caindo, e não só que continua de pé.

## Armadilhas comuns

- **`always` para tudo.** Um erro permanente vira um laço sem fim, com uma tentativa por minuto para sempre. Use `on-failure:N` para o que pode falhar de forma definitiva.
- **`always` depois de um `docker stop` de manutenção.** O container volta no próximo reboot. Se isso não é desejado, use `unless-stopped`.
- **Achar que `on-failure:3` é "três tentativas no total".** São três **reinícios**, depois da primeira execução (quatro execuções).
- **Esperar que a política conserte um container travado.** Um processo vivo e doente não "termina"; sem uma verificação externa (aula 16), nada o reinicia.
- **Alterar a política sem `docker update`.** A política é do container; o `docker update --restart` muda a de um container existente, sem recriá-lo.
- **Confundir o `restart` de um evento com a política.** O evento `restart` é do comando `docker restart`; uma reinicialização pela política aparece como `die` seguido de `start`.

## Checklist de domínio

- [ ] Você descreve as quatro políticas, inclusive o que acontece depois de um `docker stop` e de um reinício do daemon
- [ ] Você explica o backoff: 100 ms, dobrando até 1 minuto, com reset depois de 10 s rodando
- [ ] Você lê o `RestartCount` e interpreta um laço de reinícios
- [ ] Você filtra o `docker events` por tipo, evento e container, e lê o `exitCode` do `die`
- [ ] Você escolhe a política certa para um serviço, uma tarefa e um comando único

## Para ir além

- [Docker Docs: Start containers automatically](https://docs.docker.com/engine/containers/start-containers-automatically/)
- [docker system events](https://docs.docker.com/reference/cli/docker/system/events/)
- [docker container update](https://docs.docker.com/reference/cli/docker/container/update/)
- [Docker Engine API: Monitor events](https://docs.docker.com/reference/api/engine/version/v1.54/#tag/System/operation/SystemEvents)
