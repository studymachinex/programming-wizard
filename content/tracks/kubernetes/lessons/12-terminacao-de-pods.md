> **Em uma frase:** ao apagar um pod, **duas coisas começam ao mesmo tempo e sem coordenação**, o kubelet que encerra os containers (`preStop`, depois `SIGTERM`) e o control plane que tira o pod dos EndpointSlices; por isso um `preStop` com `sleep` e um `terminationGracePeriodSeconds` que cubra tudo, somados a uma aplicação que trata o SIGTERM, são o que separa um deploy sem erros de uma rajada de `502`.

## O problema

Todo deploy troca pods: os antigos são apagados e os novos entram. Em um sistema com tráfego, o time vê um padrão irritante: durante o rollout, aparecem alguns erros `502` e `connection reset`, poucos, mas sempre. Os pods novos estavam prontos, os antigos receberam SIGTERM, e a aplicação até tem um shutdown hook. De onde vêm os erros?

Dois motivos, ambos sobre **ordem**. O primeiro: o SIGTERM chega ao container **antes** de o resto do cluster saber que aquele pod não deve mais receber tráfego, e requisições ainda são roteadas para um processo que já começou a fechar. O segundo: a imagem foi construída com `CMD java -jar app.jar` em forma de shell, o SIGTERM vai para o `sh` (PID 1) e **nunca chega à JVM**; 30 segundos depois, o SIGKILL corta tudo no meio, inclusive requisições em andamento. Entender a linha do tempo da terminação resolve os dois.

## Como funciona

### A sequência

Quando você roda `kubectl delete pod` (ou um Deployment troca um pod, ou o nó é drenado), o API server **não apaga o objeto**: grava um `deletionTimestamp` e o prazo (`terminationGracePeriodSeconds`, padrão **30 s**). O pod passa a `Terminating`. A partir daí, **em paralelo**:

| Quem | O que faz |
|---|---|
| **kubelet** | roda o hook `preStop` de cada container; depois o runtime envia **SIGTERM** ao PID 1; quando o prazo expira, envia **SIGKILL** |
| **controller de EndpointSlice** | marca o endpoint do pod como `ready: false` (e `terminating: true`); o kube-proxy e os Ingress controllers deixam de enviar tráfego novo |
| **kube-proxy / Ingress / mesh** | cada um percebe a mudança **no seu ritmo**, com atraso de milissegundos a vários segundos |

Não existe uma barreira entre a coluna da esquerda e a da direita. O kubelet **não espera** o endpoint sumir antes de mandar o SIGTERM. Se a aplicação responde ao SIGTERM parando de aceitar conexões em 10 ms, e o kube-proxy do nó 7 só atualiza as regras 2 s depois, durante 2 s há requisições novas chegando a um servidor fechado. Essa é a **corrida** que motiva o `preStop`.

O prazo é **um só**: o `terminationGracePeriodSeconds` cobre o `preStop` **mais** o tempo da aplicação depois do SIGTERM. Se o hook gasta 5 s, a aplicação tem os 25 restantes. Passado o prazo, vem o `SIGKILL`, que não pode ser tratado, e o container termina com código **137** (128 + 9). Se o hook ainda está rodando quando o prazo acaba, o kubelet dá uma extensão pequena e única de 2 s.

### O preStop com sleep

A solução clássica é fazer o container **esperar** antes de começar a encerrar, dando tempo para a notícia do endpoint se espalhar:

```yaml
spec:
  terminationGracePeriodSeconds: 45
  containers:
    - name: api
      image: pedidos-api:1.4.2
      lifecycle:
        preStop:
          sleep:
            seconds: 10
```

A ação nativa `sleep` do `preStop` (executada pelo próprio kubelet, **sem** precisar de `/bin/sleep` na imagem, o que a torna a opção para imagens distroless) apareceu como alfa na 1.29, beta ligada por padrão na 1.30 e é **estável desde a 1.34**. Em clusters mais antigos que a 1.30 ou onde o gate esteja desligado, a alternativa é `exec: { command: ["sleep", "10"] }`, que exige o binário `sleep` dentro da imagem.

A conta do prazo: `preStop` (10 s) + drenagem das requisições em andamento (até 20 s) + folga (15 s) = 45 s. Subestimar o prazo é o erro comum: o SIGKILL corta o que ainda não terminou.

Um teste em um pod de k3s com `sleep` de 5 s, uma JVM com shutdown hook de 2 s e uma requisição lenta (3 s) em andamento fez o `kubectl delete` levar **9 s**: 5 s de `preStop`, 2 s de drenagem e o encerramento. A requisição lenta terminou com `200`. Os eventos do pod registraram `Killing` ao começar, e `Readiness probe failed ... 503` assim que o SIGTERM chegou à aplicação.

### O SIGTERM precisa chegar à JVM

O que o kubelet envia vai ao **PID 1 do container**. É o mesmo assunto da aula 15 da trilha Docker: com `CMD java -jar app.jar` em forma de shell, o PID 1 é o `sh`, que não repassa sinais. No cluster, com um pod cujo comando era `sh -c "java ..."`, o `kubectl delete` levou **32 segundos**: os 30 do prazo mais 2 de overhead, terminando em SIGKILL. Com o `java` como comando direto (ou `exec java ...`, ou um `ENTRYPOINT ["java", "-jar", "app.jar"]` na forma exec), o SIGTERM chega à JVM e o shutdown hook roda: foram os 9 s da medição anterior, já com o `preStop`. Um shell que declara `trap` para o TERM e sai levou 2 s.

### Shutdown gracioso em Java

A JVM reage ao SIGTERM executando os **shutdown hooks** registrados com `Runtime.addShutdownHook`. O hook abaixo faz o que uma aplicação de produção precisa: passa a readiness para `503` (para a probe tirar o pod do balanceamento), espera uma folga curta, e então fecha o servidor esperando as requisições em andamento:

```java
import com.sun.net.httpserver.HttpServer;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;

public class ShutdownGracioso {
    static final AtomicBoolean encerrando = new AtomicBoolean(false);
    static final AtomicInteger emAndamento = new AtomicInteger();

    public static void main(String[] args) throws Exception {
        HttpServer servidor = HttpServer.create(new InetSocketAddress(8080), 0);
        servidor.setExecutor(Executors.newFixedThreadPool(8));

        // readiness: passa a responder 503 assim que o encerramento começa
        servidor.createContext("/ready", troca -> {
            troca.sendResponseHeaders(encerrando.get() ? 503 : 200, -1);
            troca.close();
        });
        // um endpoint lento, para ter uma requisição em andamento durante o SIGTERM
        servidor.createContext("/lento", troca -> {
            emAndamento.incrementAndGet();
            try {
                Thread.sleep(3000);
                byte[] corpo = "concluida\n".getBytes(StandardCharsets.UTF_8);
                troca.sendResponseHeaders(200, corpo.length);
                troca.getResponseBody().write(corpo);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            } finally {
                emAndamento.decrementAndGet();
                troca.close();
            }
        });
        servidor.start();
        System.out.println("servidor no ar na porta 8080");

        // o hook roda quando a JVM recebe SIGTERM (ou SIGINT) e antes de ela terminar
        Runtime.getRuntime().addShutdownHook(new Thread(() -> {
            System.out.println("SIGTERM recebido: readiness passa a 503");
            encerrando.set(true);
            try {
                Thread.sleep(2000);               // folga para os balanceadores pararem de enviar tráfego
                System.out.println("parando o servidor, em andamento: " + emAndamento.get());
                servidor.stop(10);                 // espera até 10 s pelas requisições em andamento
                System.out.println("encerrado, pendentes: " + emAndamento.get());
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        }, "shutdown-gracioso"));
    }
}
```

Em frameworks, o equivalente é configuração: Spring Boot usa `server.shutdown=graceful` com `spring.lifecycle.timeout-per-shutdown-phase=20s`; Quarkus, `quarkus.shutdown.timeout=20s`. Em ambos, o prazo do framework precisa ser **menor** que o `terminationGracePeriodSeconds` menos o `preStop`, senão o SIGKILL vence.

## Na prática

Uma regra para dimensionar:

```text
terminationGracePeriodSeconds  >  preStop + (timeout de shutdown da aplicação) + folga
        45 s                   >   10 s    +            20 s                   +  15 s
```

E uma lista de verificação para um serviço HTTP:

1. A imagem usa forma **exec** (`ENTRYPOINT ["java", ...]`), ou o script de entrada termina com `exec java ...`, para o SIGTERM chegar à JVM.
2. A aplicação trata o SIGTERM: readiness em 503, para de aceitar, drena as requisições, fecha o pool.
3. Há um `preStop` com `sleep` de alguns segundos (5 a 15 costuma bastar; o valor depende do tempo de propagação do seu proxy ou mesh) e o prazo cobre tudo.
4. Os timeouts do Ingress ou do cliente são coerentes com a drenagem: uma requisição de 60 s não cabe em um prazo de 30.

Para acompanhar em um cluster real:

```bash
kubectl delete pod pedidos-api-7d9f8 &
kubectl get pod pedidos-api-7d9f8 -w            # Terminating até o objeto sumir
kubectl get endpointslices -l kubernetes.io/service-name=pedidos-api -w
kubectl get events --field-selector involvedObject.name=pedidos-api-7d9f8
```

Em um **nó drenado** ou **desligado**, o mesmo fluxo vale: o drain apaga os pods respeitando o prazo (e os PodDisruptionBudgets, aula 18). Um pod `Terminating` que não sai costuma ter um **finalizer** pendente ou um nó inalcançável, e `--force --grace-period=0` apenas apaga o objeto da API sem confirmar que o processo morreu: use só quando tiver certeza de que o nó está perdido.

Containers de **sidecar nativo** (aula 10) têm o SIGTERM adiado até os principais saírem, então um proxy continua entregando respostas enquanto a aplicação drena.

## Armadilhas comuns

- **Imagem com `CMD` em forma de shell.** O SIGTERM não chega à JVM, e cada deploy gasta 30 s até o SIGKILL (código 137), cortando requisições. Use a forma exec ou `exec java`.
- **Prazo menor que o preStop mais o shutdown.** O SIGKILL chega no meio da drenagem. Some os tempos e dê folga.
- **Sem `preStop` e sem folga.** O SIGTERM e a remoção do endpoint disparam juntos; os erros `502` aparecem em rajada curta a cada deploy.
- **`preStop` com `exec` em imagem distroless.** Não há `sleep` na imagem, o hook falha e o kubelet segue adiante sem esperar. Use a ação `sleep` nativa (1.30+, estável na 1.34).
- **`terminationGracePeriodSeconds: 0`.** Pula o `preStop` e mata na hora; não é "encerrar rápido", é "não encerrar".
- **Forçar a remoção com `--force --grace-period=0` como rotina.** Só apaga o objeto da API; o processo pode continuar rodando no nó.
- **Readiness que não muda durante o encerramento.** A probe continua devolvendo 200 enquanto o processo fecha; devolva 503 assim que o SIGTERM chegar.

## Checklist de domínio

- [ ] Você descreve a sequência de terminação e o que roda em paralelo (kubelet e remoção do endpoint)
- [ ] Você explica a corrida entre o SIGTERM e o balanceamento, e por que o `preStop` com `sleep` ajuda
- [ ] Você dimensiona o `terminationGracePeriodSeconds` somando `preStop`, drenagem e folga
- [ ] Você diagnostica um SIGTERM que não chega à JVM por causa da forma shell do `CMD` (código 137)
- [ ] Você escreve um shutdown hook em Java que troca a readiness e drena as requisições
- [ ] Você sabe em quais versões a ação `sleep` do `preStop` é beta e estável

## Para ir além

- [Kubernetes: encerramento de pods](https://kubernetes.io/docs/concepts/workloads/pods/pod-termination/)
- [Kubernetes: hooks de ciclo de vida de containers](https://kubernetes.io/docs/concepts/containers/container-lifecycle-hooks/)
- [Kubernetes: EndpointSlices](https://kubernetes.io/docs/concepts/services-networking/endpoint-slices/)
- [Spring Boot: graceful shutdown](https://docs.spring.io/spring-boot/reference/web/graceful-shutdown.html)
