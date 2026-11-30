> **Em uma frase:** o kubelet faz três perguntas diferentes a um container, **startup** ("já terminou de subir?"), **readiness** ("pode receber tráfego agora?") e **liveness** ("está travado?"), e cada uma tem uma consequência diferente (esperar, tirar do Service, reiniciar); a regra que evita incidentes é que **liveness olha só para dentro do processo** e **nunca** para o banco.

## O problema

Uma API Java leva 25 segundos para subir (JIT, pool de conexões, cache aquecido). O time põe uma `livenessProbe` que começa a testar logo e falha 3 vezes seguidas, a cada 3 segundos. O kubelet conclui que o container está travado, **o mata** e o reinicia, e a nova instância também leva 25 segundos... O pod entra em um ciclo de restarts sem nunca ficar pronto, embora a aplicação esteja perfeitamente saudável.

Em outro dia, o banco tem um pico de latência. O endpoint de health, que faz um `SELECT 1`, passa a demorar mais que o `timeoutSeconds` e falha. Se esse endpoint é a **liveness**, o Kubernetes reinicia **todas** as réplicas ao mesmo tempo, e cada reinício abre novas conexões em um banco que já estava sofrendo. Uma lentidão virou uma queda total. Os dois incidentes vêm de tratar probes como "um health check só", quando são três mecanismos distintos.

## Como funciona

### As três probes

| Probe | Pergunta | Se falhar | Quando roda |
|---|---|---|---|
| `startupProbe` | o container terminou de iniciar? | estoura o limite: o container é **reiniciado** | desde o início, até passar uma vez |
| `readinessProbe` | pode receber tráfego? | o pod sai dos **endpoints** do Service; **não** reinicia | durante toda a vida do container |
| `livenessProbe` | o processo está vivo e não travado? | o container é **reiniciado** | durante toda a vida, **depois** da startup |

A regra de ouro está na primeira linha da tabela: enquanto a `startupProbe` não passa, as outras duas ficam **desligadas**. Esse é o conserto do primeiro incidente: uma aplicação lenta ganha uma startup generosa, e a liveness só começa a valer depois.

Os três tipos de teste são os mesmos para todas as probes:

| Mecanismo | Como testa | Sucesso |
|---|---|---|
| `httpGet` | GET no IP do pod, na porta e no caminho | código 200 a 399 |
| `tcpSocket` | abre uma conexão TCP | a conexão abre |
| `exec` | roda um comando dentro do container | código de saída 0 |
| `grpc` | chamada ao protocolo gRPC Health Checking | resposta `SERVING` |

(O gRPC é estável desde a 1.27.) O `httpGet` e o `tcpSocket` partem do **kubelet** para o IP do pod, o que tem uma consequência: uma aplicação que escuta só em `127.0.0.1` falha a probe, porque o kubelet chega pela interface `eth0`. O `exec` é o mais caro, porque cria um processo a cada tentativa.

Os parâmetros comuns, com os padrões:

| Campo | Padrão | Significado |
|---|---|---|
| `initialDelaySeconds` | 0 | espera antes da primeira tentativa |
| `periodSeconds` | 10 | intervalo entre tentativas |
| `timeoutSeconds` | 1 | prazo de cada tentativa (um GET lento **falha**) |
| `successThreshold` | 1 | sucessos seguidos para voltar a "ok" (só a readiness aceita mais de 1) |
| `failureThreshold` | 3 | falhas seguidas até agir |

O tempo até a ação é, aproximadamente, **`failureThreshold × periodSeconds`**: com os padrões, 30 segundos de falhas seguidas até reiniciar (ou tirar do Service). Para a startup, é o orçamento de partida: `failureThreshold: 30` com `periodSeconds: 5` dá **150 segundos** para a aplicação subir; ela passa na primeira tentativa que funcionar, então uma aplicação rápida não espera nada.

```yaml
startupProbe:
  httpGet: { path: /health/started, port: 8080 }
  periodSeconds: 5
  failureThreshold: 30          # até 150 s para subir
readinessProbe:
  httpGet: { path: /health/ready, port: 8080 }
  periodSeconds: 3
  failureThreshold: 2
livenessProbe:
  httpGet: { path: /health/live, port: 8080 }
  periodSeconds: 10
  timeoutSeconds: 2
  failureThreshold: 3
```

### O primeiro incidente, medido

Em um cluster de teste (k3s 1.34), um container que levava 20 s para começar a servir foi colocado em dois pods. O primeiro só tinha uma liveness (`periodSeconds: 3`, `failureThreshold: 3`). Os eventos:

```text
Warning  Unhealthy  33s (x3 over 39s)  kubelet  Liveness probe failed: ... connect: connection refused
Normal   Killing    33s                kubelet  Container app failed liveness probe, will be restarted
```

e o `kubectl get pod`: `RESTARTS 1 (2s ago)` aos 41 s de vida, antes de a aplicação ter ficado pronta uma única vez. O segundo pod tinha a mesma aplicação com uma `startupProbe` de `failureThreshold: 20` e `periodSeconds: 3` (60 s de orçamento), além de readiness e liveness: terminou `Running` com `0` restarts, e `READY 1/1` somente depois de a startup passar.

### Readiness: tirar do tráfego sem reiniciar

A readiness é o que o Service lê. No mesmo teste, com um Service na frente, o EndpointSlice do pod mostrava `ready: true`. Depois de o endpoint de health passar a devolver 404, o pod passou a `READY 0/1` e o endpoint mudou para:

```text
"conditions": {"ready": false, "serving": false, "terminating": false}
```

O endereço **continua** na lista, mas marcado como não pronto, e o kube-proxy e os Ingress controllers **param de enviar tráfego** a ele. O pod não foi reiniciado (a readiness nunca reinicia). Quando a probe voltar a passar, ele volta a receber tráfego. É o mecanismo certo para "estou ocupado/aquecendo/sem a dependência, não me mande requisições", e é também o que faz o rolling update (aula 14) esperar um pod novo antes de seguir.

Nesse mesmo teste, o endpoint que alimentava a readiness também alimentava a liveness, e a liveness falhou 3 vezes seguidas e iria reiniciar o container: um exemplo de por que **os dois endpoints devem ser diferentes**.

### O que cada endpoint deve verificar

- **Startup**: o aquecimento terminou (caches, pool, migrações). Passa **uma vez** e o assunto acaba.
- **Liveness**: o processo está **funcionando por dentro**? Um laço principal que anda, uma thread que bate o ponto, nenhum *deadlock* detectado. **Nunca** consulte o banco, o Redis ou outro serviço: se a dependência cair, reiniciar a aplicação não resolve e ainda piora (reinícios em cascata). A liveness existe para o caso em que **só um restart ajuda**.
- **Readiness**: **esta instância** consegue atender requisições agora? Aqui entram o aquecimento, o encerramento em curso (devolva 503 ao receber o SIGTERM, aula 12) e, com cautela, uma dependência **essencial**. Cuidado: se todas as réplicas dependem do mesmo banco e a readiness o consulta, quando ele cair **todas** saem do Service ao mesmo tempo, e você troca "respostas lentas" por "nenhuma resposta". Decida com o negócio se vale degradar (responder do cache, com erro controlado) ou tirar do ar.

O código Java abaixo, com o `HttpServer` do JDK, implementa os três endpoints com essas regras:

```java
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.BooleanSupplier;

public class Saude {
    // startup: o aquecimento terminou (caches carregados, pool criado)
    static final AtomicBoolean aquecido = new AtomicBoolean(false);
    // shutdown: o SIGTERM chegou, a instância não quer mais tráfego
    static final AtomicBoolean encerrando = new AtomicBoolean(false);
    // liveness: o laço principal ainda anda? Ele "bate o ponto" a cada ciclo.
    static final AtomicLong ultimoBatimento = new AtomicLong(System.nanoTime());
    // readiness: a dependência essencial respondeu na última checagem (feita em segundo plano)
    static final AtomicBoolean bancoOk = new AtomicBoolean(true);

    static void responder(HttpExchange troca, BooleanSupplier ok, String nome) throws IOException {
        boolean saudavel = ok.getAsBoolean();
        byte[] corpo = (nome + (saudavel ? " UP" : " DOWN") + "\n").getBytes(StandardCharsets.UTF_8);
        troca.sendResponseHeaders(saudavel ? 200 : 503, corpo.length);
        troca.getResponseBody().write(corpo);
        troca.close();
    }

    public static void main(String[] args) throws Exception {
        HttpServer servidor = HttpServer.create(new InetSocketAddress(8080), 0);

        // startup: só passa depois do aquecimento
        servidor.createContext("/health/started", t -> responder(t, aquecido::get, "started"));

        // liveness: olha SÓ para dentro do processo. Nunca consulta banco nem outro serviço.
        servidor.createContext("/health/live", t -> responder(t,
                () -> (System.nanoTime() - ultimoBatimento.get()) < 30_000_000_000L, "live"));

        // readiness: pode receber tráfego agora? Depende do banco (cache da checagem) e do shutdown.
        servidor.createContext("/health/ready", t -> responder(t,
                () -> aquecido.get() && bancoOk.get() && !encerrando.get(), "ready"));

        servidor.start();
        Runtime.getRuntime().addShutdownHook(new Thread(() -> encerrando.set(true)));

        Thread.sleep(2000); // simula o aquecimento
        aquecido.set(true);

        while (true) {              // laço principal: bate o ponto a cada ciclo
            ultimoBatimento.set(System.nanoTime());
            Thread.sleep(1000);
        }
    }
}
```

Rodando o programa: logo depois de iniciar, `/health/started` responde `503`; 2,5 s depois, os três respondem `200 UP`. Repare em três escolhas. A checagem do banco **não** acontece dentro do handler: uma thread em segundo plano atualiza `bancoOk`, para que a probe responda rápido (o `timeoutSeconds` padrão é 1 s) e para que muitas probes não virem carga no banco. A liveness é um **batimento do laço principal**, não uma consulta externa. E a readiness passa a falhar no encerramento, o que complementa o shutdown gracioso. Frameworks trazem isso pronto: Spring Boot Actuator expõe `/actuator/health/liveness` e `/readiness`, e Quarkus (SmallRye Health) expõe `/q/health/live`, `/q/health/ready` e `/q/health/started`, com `@Liveness`, `@Readiness` e `@Startup`.

### E o HEALTHCHECK do Dockerfile?

O `HEALTHCHECK` da imagem (aula 16 da trilha Docker) é um mecanismo do **Docker** e do Compose. O **Kubernetes o ignora**: ele só usa as probes do spec do pod. Quem migra do Compose para o Kubernetes precisa **recriar** a verificação como `readinessProbe` e `livenessProbe`, com a distinção de papéis, porque o `HEALTHCHECK` só tem um estado (`healthy` ou `unhealthy`).

## Na prática

Como calibrar. Meça o tempo de partida real (do `Started` ao primeiro `200` da readiness, no `kubectl describe pod`), e use o **pior caso** com margem como orçamento da startup (por exemplo, partida de 40 s: `periodSeconds: 5` e `failureThreshold: 20` dão 100 s). Deixe a readiness **rápida** a falhar e a voltar (`periodSeconds` de 3 a 5, `failureThreshold` de 2 a 3), porque tirar uma instância ruim do tráfego é barato. Deixe a liveness **lenta e tolerante** (`periodSeconds: 10`, `failureThreshold: 3` ou mais, `timeoutSeconds: 2` a 5), porque reiniciar é caro, e uma GC pause de 2 segundos **não** deve matar o container.

Combine com o resto: o `terminationGracePeriodSeconds` do pod é usado também quando a **liveness** mata o container (existe um campo `terminationGracePeriodSeconds` próprio da probe, desde a 1.25, para esse caso), e a readiness segura o rolling update. E com o `minReadySeconds` (aula 14), um pod só é contado como disponível depois de ficar pronto por um tempo, o que pega a instância que falha logo depois de passar.

Para diagnosticar probes:

```bash
kubectl describe pod api | grep -E "Liveness|Readiness|Startup"     # configuração e falhas
kubectl get events --field-selector involvedObject.name=api          # Unhealthy, Killing
kubectl get endpointslices -l kubernetes.io/service-name=api -o yaml  # ready: true/false
kubectl logs api --previous                                          # o log antes do restart
```

## Armadilhas comuns

- **Liveness que consulta o banco ou um serviço externo.** A dependência cai e todas as réplicas são reiniciadas ao mesmo tempo. A liveness olha só para dentro do processo.
- **Mesmo endpoint para liveness e readiness.** A falha de uma dependência, que só deveria tirar o pod do tráfego, passa a reiniciá-lo. Use caminhos diferentes.
- **Sem `startupProbe` em aplicação lenta.** A liveness mata a aplicação durante a partida, em ciclo. Use a startup, em vez de um `initialDelaySeconds` gigante (que atrasaria a detecção de travas depois).
- **`timeoutSeconds` de 1 s com endpoint que faz E/S.** Uma resposta de 1,2 s conta como falha. Faça a checagem de dependência em segundo plano e responda de um valor em cache.
- **Aplicação escutando só em `127.0.0.1`.** O kubelet testa o IP do pod: a probe falha com `connection refused`.
- **Readiness de dependência compartilhada.** Se o banco cai, todas as réplicas saem do Service. Decida conscientemente entre degradar e tirar do ar.
- **Probe `exec` pesada.** Cada tentativa cria um processo; com `periodSeconds` curto em muitos pods, vira carga relevante no nó.

## Checklist de domínio

- [ ] Você diferencia as três probes pela pergunta e pela consequência (esperar, tirar do Service, reiniciar)
- [ ] Você calcula o tempo até a ação com `failureThreshold × periodSeconds` e dimensiona uma startup
- [ ] Você explica por que a startup desliga a liveness e a readiness até passar
- [ ] Você escolhe o que cada endpoint verifica e explica por que a liveness nunca consulta o banco
- [ ] Você escreve em Java endpoints de startup, liveness e readiness, com a dependência checada em segundo plano
- [ ] Você sabe que o `HEALTHCHECK` do Dockerfile não é usado pelo Kubernetes

## Para ir além

- [Kubernetes: probes de liveness, readiness e startup](https://kubernetes.io/docs/concepts/configuration/liveness-readiness-startup-probes/)
- [Kubernetes: configurar probes](https://kubernetes.io/docs/tasks/configure-pod-container/configure-liveness-readiness-startup-probes/)
- [Quarkus: SmallRye Health](https://quarkus.io/guides/smallrye-health)
- [Spring Boot: probes de liveness e readiness no Actuator](https://docs.spring.io/spring-boot/reference/actuator/endpoints.html#actuator.endpoints.kubernetes-probes)
