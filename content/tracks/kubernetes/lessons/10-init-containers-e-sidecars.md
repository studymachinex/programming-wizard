> **Em uma frase:** **init containers** rodam um de cada vez, em ordem, e cada um precisa **terminar com sucesso** antes de o próximo (e dos containers principais) começar; o **sidecar nativo** é um init container com `restartPolicy: Always`, que sobe antes da aplicação, **continua rodando** durante a vida do pod e só recebe o SIGTERM depois que a aplicação sai.

## O problema

Uma API Java sobe, tenta abrir o pool de conexões e o banco ainda não aceita conexões: a JVM sai com erro, o kubelet reinicia o container, ele tenta de novo, e o pod fica oscilando entre `Error` e `CrashLoopBackOff` até o banco aparecer. Funciona, mas é ruidoso: cada tentativa vira um restart no contador, um alerta e, com o backoff, até 5 minutos de espera depois que o banco já voltou.

O outro problema é o inverso: um proxy de mTLS ou um agente de logs que **precisa estar de pé antes** da aplicação para que as primeiras requisições não falhem, e que precisa **continuar de pé depois** que a aplicação sai, para entregar as últimas linhas de log. Em um pod de dois containers comuns, o Kubernetes não dá nenhuma garantia de ordem: todos sobem juntos e recebem o SIGTERM juntos. Os init containers e os sidecars nativos existem para pôr ordem nessas duas pontas do ciclo de vida.

## Como funciona

### Init containers

Os `initContainers` são uma lista no `spec` do pod. O kubelet roda **um por vez, na ordem da lista**, e o próximo só começa quando o anterior termina com **código 0**. Se um falha, ele é reiniciado conforme a `restartPolicy` do pod (e, com `Never`, o pod inteiro falha). Só depois do último init container os containers `containers` são criados, todos de uma vez. Eles têm a própria imagem e podem ter ferramentas que a aplicação não carrega (`psql`, `curl`, `git`), e compartilham com a aplicação os **volumes** declarados, que é o canal para entregar o resultado do trabalho (um arquivo de configuração gerado, um repositório clonado).

Em um pod de teste com três init containers, o primeiro esperando o DNS do Service `banco`, o `kubectl get pod` mostrou o progresso na coluna `STATUS`:

```text
NAME   READY   STATUS     RESTARTS   AGE
api    0/2     Init:0/3   0          8s       # o primeiro ainda espera o banco
api    0/2     Init:1/3   0          22s      # banco apareceu; segue para o segundo
api    2/2     Running    0          26s      # init terminaram; containers principais rodando
```

`Init:N/M` quer dizer "N init containers concluídos de M". No `describe`, os que ainda não começaram aparecem como `Waiting` com `reason: PodInitializing`, e os terminados como `Terminated` com `reason: Completed` e `exitCode: 0`. A fase do pod segue `Pending` durante todo o `Init`, e a condição `Initialized` só vira `True` ao final.

Usos que valem um init container: **esperar uma dependência** (`until nslookup banco; do sleep 2; done`), **rodar uma migração** antes da primeira réplica da versão nova, **preparar um volume** (baixar um modelo, ajustar permissões com `chown`), **clonar configuração** de um repositório. Duas regras de ouro: eles precisam ser **idempotentes** (podem rodar de novo a cada recriação do pod, e a cada restart do pod se o init falhar) e **curtos**: um init que nunca termina trava o pod em `Init` para sempre.

### Sidecars nativos

Antes, um sidecar era um container comum dentro de `containers`. Os problemas: sem ordem de início (a aplicação podia subir antes do proxy), sem ordem de saída (todos recebiam o SIGTERM ao mesmo tempo) e, em um Job, um sidecar que nunca termina impedia o pod de completar.

O **sidecar nativo** resolve isso com uma mudança mínima: é um item de `initContainers` com `restartPolicy: Always`. A feature nasceu como alfa na 1.28, entrou ligada por padrão como beta na 1.29 e virou **estável na 1.33**.

```yaml
spec:
  initContainers:
    - name: espera-banco            # init comum: roda e termina
      image: busybox:1.36
      command: ["sh", "-c", "until nslookup banco; do sleep 2; done"]
    - name: proxy                   # sidecar nativo: fica rodando
      image: envoyproxy/envoy:v1.31-latest
      restartPolicy: Always
      startupProbe:
        httpGet: { path: /ready, port: 9901 }
  containers:
    - name: app
      image: pedidos-api:1.4.2
```

O comportamento muda em três pontos:

1. **Início:** o kubelet começa o sidecar e, quando ele está *started* (tem processo rodando e, se houver `startupProbe`, ela passou), segue para o próximo item da lista. A aplicação só sobe depois. Em um teste, o log registrou `proxy iniciou` e logo depois `app iniciou`.
2. **Vida:** o sidecar **não** é esperado para terminar. Ele roda durante o pod inteiro e, se cair, é reiniciado de forma independente dos containers principais (a `restartPolicy` do pod pode ser `Never` e o sidecar ainda reinicia). Uma `readinessProbe` dele conta para a prontidão do pod.
3. **Fim:** no encerramento, o kubelet **adia** o término dos sidecars até os containers principais saírem, e então os desliga na **ordem inversa** da declaração. O teste mostrou:

```text
app recebeu SIGTERM
app saiu                     # 3 s depois, a aplicação terminou
proxy recebeu SIGTERM        # só agora o sidecar é avisado
```

A consequência prática é a que importava: o proxy continua vivo enquanto a aplicação drena as últimas requisições, e o agente de logs ainda coleta as linhas do shutdown.

Em um **Job**, o sidecar nativo não impede a conclusão: quando o container principal termina, o pod completa e o sidecar é desligado. Foi um dos motivos da mudança.

### Quando não usar init container

Para esperar uma dependência, o init container é uma opção, não a única. A alternativa é a **própria aplicação** tentar de novo, e em Java isso cabe em poucas linhas, com espera crescente:

```java
import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.time.Duration;

public class EsperaDependencia {

    /** Tenta abrir uma conexão TCP até o prazo total, com espera crescente (200 ms, 400 ms, ... teto de 2 s). */
    static boolean esperar(String host, int porta, Duration prazo) throws InterruptedException {
        long fim = System.nanoTime() + prazo.toNanos();
        long espera = 200;
        int tentativa = 0;
        while (System.nanoTime() < fim) {
            tentativa++;
            try (Socket s = new Socket()) {
                s.connect(new InetSocketAddress(host, porta), 500);
                System.out.println("dependência pronta na tentativa " + tentativa);
                return true;
            } catch (IOException e) {
                System.out.println("tentativa " + tentativa + " falhou (" + e.getClass().getSimpleName()
                        + "), nova em " + espera + " ms");
                Thread.sleep(espera);
                espera = Math.min(espera * 2, 2000);
            }
        }
        return false;
    }

    public static void main(String[] args) throws Exception {
        boolean ok = esperar("banco", 5432, Duration.ofSeconds(60));
        System.exit(ok ? 0 : 1);
    }
}
```

Com um servidor que passa a escutar depois de 1,5 s, a saída foi: quatro falhas (`ConnectException`, esperas de 200, 400, 800 e 1600 ms) e sucesso na quinta tentativa. A aplicação que se protege sozinha também sobrevive a um banco que cai **depois** da subida, coisa que o init container não cobre, porque ele só roda uma vez no início.

## Na prática

A regra de escolha: use **init container** para trabalho que precisa **terminar antes** de a aplicação existir e que usa outras ferramentas ou outras permissões (migração, preparação de volume, `chown`); use o **sidecar nativo** para um processo que **acompanha** a aplicação (proxy, agente de logs ou métricas, sincronizador de configuração); e deixe a **aplicação** tolerar dependências ausentes quando for possível, porque ela é o único lugar que enxerga falhas durante a vida do processo.

Algumas observações para a operação:

- **Requests dos init containers:** o pod reserva o **maior** entre o maior request de um init container (que roda sozinho) e a soma dos containers principais, mais a soma dos sidecars nativos, que ficam ativos o tempo todo. Uma migração com `memory: 2Gi` pode inflar o request efetivo do pod.
- **Migração em init container:** com 10 réplicas subindo ao mesmo tempo, dez migrações disputam o banco. Use um lock (Flyway e Liquibase têm) ou rode a migração em um Job separado antes do rollout.
- **Diagnóstico:** `kubectl logs api -c espera-banco` mostra o log de um init container; `kubectl describe pod api` mostra em qual ele está e os restarts de cada um.

## Armadilhas comuns

- **Init container que nunca termina.** O pod fica em `Init:0/1` para sempre. Se o processo precisa ficar rodando, ele é um sidecar (`restartPolicy: Always`) ou um container normal.
- **Init container não idempotente.** Ele roda de novo a cada recriação do pod; uma migração ou um `INSERT` sem proteção duplica o efeito.
- **Sidecar sem `startupProbe`.** O kubelet considera o sidecar iniciado assim que o processo existe, não quando ele está pronto, e a aplicação pode subir antes de o proxy aceitar conexões.
- **Contar com sidecar nativo em cluster antigo.** Antes da 1.29 o campo é ignorado ou rejeitado; confira a versão do cluster. A partir da 1.33 é estável e não depende de gate.
- **Confundir o `READY` com os containers principais.** O sidecar nativo conta para o `READY` do pod (em um teste, `2/2` com um sidecar e uma aplicação); uma readiness dele que falha derruba o pod inteiro dos endpoints.
- **Desligamento sem ordem em sidecars antigos.** Containers comuns recebem o SIGTERM em ordem arbitrária e ao mesmo tempo. Se a ordem importa e o cluster não tem sidecar nativo, use um `preStop` para sincronizar.

## Checklist de domínio

- [ ] Você descreve a ordem dos init containers e lê o `Init:N/M` do `kubectl get pod`
- [ ] Você escolhe entre init container, sidecar nativo e retry na aplicação para uma dependência
- [ ] Você escreve um sidecar nativo (`initContainers` com `restartPolicy: Always`) e explica as versões beta e estável
- [ ] Você explica a ordem de início e de término de um sidecar nativo e por que isso ajuda logs e proxies
- [ ] Você calcula o request efetivo de um pod com init containers e sidecars
- [ ] Você escreve em Java uma espera por dependência com backoff e prazo total

## Para ir além

- [Kubernetes: init containers](https://kubernetes.io/docs/concepts/workloads/pods/init-containers/)
- [Kubernetes: sidecar containers](https://kubernetes.io/docs/concepts/workloads/pods/sidecar-containers/)
- [Kubernetes: encerramento de pods com sidecars](https://kubernetes.io/docs/concepts/workloads/pods/pod-termination/)
- [Kubernetes: configurar um pod com um init container](https://kubernetes.io/docs/tasks/configure-pod-container/configure-pod-initialization/)
