> **Em uma frase:** os doze fatores são doze perguntas que você faz a um serviço para saber se ele pode ser empacotado, escalado e substituído sem cerimônia; cada "não" vira dívida que aparece em um deploy, em uma réplica nova ou às três da manhã.

## O problema

O serviço de pedidos roda bem na máquina de quem o escreveu. Em produção, três coisas acontecem na mesma semana: a senha do banco aparece em um commit antigo, uma segunda réplica "perde" o carrinho porque a sessão morava na memória da primeira, e um deploy derruba requisições em andamento porque o processo morre sem terminar o que começou.

Nenhum desses problemas é de framework: são decisões sobre onde ficam a configuração, o estado e o ciclo de vida do processo. O texto [The Twelve-Factor App](https://12factor.net/) as organiza em doze fatores, aqui lidos como auditoria de um serviço Java (Spring Boot ou Quarkus) em container.

## Como funciona

| Fator | Sintoma quando violado | No Java e no container |
|---|---|---|
| 1. Codebase | Um repositório por ambiente, correção copiada à mão | Um repositório, vários deploys da mesma versão |
| 2. Dependências | "Funciona na minha máquina" | Tudo no `pom.xml`/Gradle; imagem sem JAR avulso |
| 3. Config | Senha no Git; rebuild para trocar uma URL | Variáveis de ambiente ou arquivo montado; um artefato, muitos ambientes |
| 4. Backing services | Trocar o banco exige alterar código | URL e credencial vêm da config; banco, fila e cache são recursos anexados |
| 5. Build, release, run | Compilar dentro do servidor de produção | Imagem imutável (build) + config (release) + `docker run`/pod (run) |
| 6. Processos | Carrinho perdido ao trocar de réplica | Sessão em Redis ou banco, nunca em `HttpSession` local |
| 7. Port binding | Depende de um Tomcat instalado à parte | Servidor embutido; a porta vem de `SERVER_PORT` ou `QUARKUS_HTTP_PORT` |
| 8. Concorrência | Uma instância gigante; sem como escalar | Mais réplicas atrás do balanceador, threads só dentro do processo |
| 9. Descartabilidade | Deploy derruba requisições; subida de minutos | Shutdown graceful no SIGTERM e startup curto |
| 10. Paridade dev/prod | Bug só em produção; H2 local, Postgres lá | Postgres real no teste (Testcontainers), mesma imagem em todo ambiente |
| 11. Logs | Arquivo enchendo o disco do container | Escrever em stdout; a plataforma coleta |
| 12. Processos administrativos | Migration rodada à mão no console | Job ou comando único com a mesma imagem e a mesma config |

### Fator 3: config fora do código

Config é tudo que muda entre ambientes: URLs, credenciais, limites. O teste do 12factor é simples: você abriria o repositório para o público hoje sem vazar nenhum segredo? O padrão é o artefato ler tudo do ambiente e falhar cedo quando falta algo:

```java
import java.time.Duration;
import org.springframework.boot.context.properties.ConfigurationProperties;

// Registre com @ConfigurationPropertiesScan na classe principal
@ConfigurationProperties(prefix = "app.pagamentos")
public record PagamentosProperties(String baseUrl, Duration timeout) {

    public PagamentosProperties {
        if (baseUrl == null || baseUrl.isBlank()) {
            // falha na subida, não na primeira cobrança
            throw new IllegalStateException("app.pagamentos.base-url não configurada");
        }
        if (timeout == null) {
            timeout = Duration.ofSeconds(2);
        }
    }
}
```

No Spring Boot, `APP_PAGAMENTOS_BASEURL` preenche `app.pagamentos.base-url` por binding relaxado. No Quarkus, `QUARKUS_DATASOURCE_PASSWORD` sobrescreve a propriedade equivalente. O `timeout` tem padrão no código porque não varia por ambiente; a URL não tem, porque um padrão errado em produção é pior que a falha.

### Fator 9: descartabilidade

Um pod é recriado o tempo todo (deploy, nó drenado, autoscaling). O orquestrador manda SIGTERM, espera um prazo (em Kubernetes, 30 segundos por padrão) e então manda SIGKILL. O serviço deve parar de aceitar trabalho, terminar o atual e sair antes disso.

```yaml
# application.yml (Spring Boot)
server:
  shutdown: graceful          # já é o padrão, deixe explícito
spring:
  lifecycle:
    timeout-per-shutdown-phase: 20s
  datasource:
    url: ${DB_URL}            # vem do ambiente, sem valor padrão
    password: ${DB_PASSWORD}
```

O Spring Boot trata o desligamento do servidor web. Em um worker próprio (consumidor de fila, pool de tarefas), o código é seu:

```java
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

public final class Worker {

    private final ExecutorService pool = Executors.newFixedThreadPool(4);

    public void iniciar() {
        Runtime.getRuntime().addShutdownHook(new Thread(this::parar, "shutdown"));
    }

    void parar() {
        pool.shutdown(); // não aceita tarefa nova
        try {
            if (!pool.awaitTermination(20, TimeUnit.SECONDS)) {
                pool.shutdownNow(); // prazo estourou: interrompe
            }
        } catch (InterruptedException e) {
            pool.shutdownNow();
            Thread.currentThread().interrupt();
        }
    }
}
```

O prazo do serviço (20 s) precisa ser menor que o do orquestrador (30 s); senão o SIGKILL chega no meio da limpeza. No Quarkus, o graceful shutdown vem desligado: defina `quarkus.shutdown.timeout`.

### Estado, logs e administração

- **Fator 6.** `HttpSession` em memória funciona com uma réplica e quebra com duas. Mova sessão e cache para um store externo (Spring Session com Redis, por exemplo) e trate o disco do container como descartável.
- **Fator 11.** O Spring Boot e o Quarkus escrevem no console por padrão. Mantenha assim; quem coleta e roteia é a plataforma.
- **Fator 12.** Se a migration roda na subida da aplicação, cada réplica nova tenta migrar ao mesmo tempo. Uma alternativa é um Job do Kubernetes (ou um passo do pipeline) executando a mesma imagem com um comando de migração antes do rollout.

## Na prática

Aplique esta auditoria a um projeto seu:

1. **Procure segredos.** Pesquise o repositório e o histórico por senha, token e URL com credencial. Cada achado é uma dívida de fator 3, e a credencial deve ser considerada vazada e trocada.
2. **Suba duas réplicas.** Com `docker compose up --scale app=2`, faça login e navegue. Perdeu sessão ou upload? Fator 6.
3. **Envie SIGTERM durante uma requisição lenta.** Ela termina ou é cortada? Fator 9.
4. **Troque um backing service.** Aponte para outro Postgres só mudando variável. Precisou de rebuild? Fatores 3 e 4.
5. **Leia os logs do container** com `docker logs`. Vão para stdout, ou existe um arquivo dentro do container? Fator 11.
6. **Anote três dívidas** em ordem de risco e **corrija uma** esta semana.

### Onde a lista envelheceu ou é discutida

O texto é anterior à popularização de Kubernetes e não menciona alguns assuntos de hoje: métricas, tracing, autenticação e contratos de API ficam de fora. Também há debate em pontos específicos:

- **Config só em variável de ambiente.** Ambientes assim podem expor valores em inspeção do container e em dumps de diagnóstico. Hoje é comum montar segredos como arquivos (Secret do Kubernetes) ou buscá-los em um gerenciador de segredos; o Spring Boot lê uma árvore de arquivos com `configtree:`.
- **Concorrência por processos.** Em JVM, threads e réplicas convivem; o ajuste de tamanho de pool e de limites de memória do container pesa tanto quanto o número de réplicas.

## Armadilhas comuns

- **Config em `application-prod.yml` dentro da imagem.** Isso é config embutida no build. Perfis servem para comportamento, não para guardar credenciais.
- **Segredo "removido" mas ainda no histórico do Git.** Apagar o arquivo não apaga o commit; troque a credencial.
- **SIGTERM que nunca chega.** Se o `ENTRYPOINT` usa shell (`sh -c java -jar ...`), o shell fica como PID 1 e pode não repassar o sinal. Use a forma exec do `ENTRYPOINT`.
- **Migration destrutiva no mesmo passo do deploy.** Remover coluna enquanto a versão antiga ainda roda quebra o rollout.

## Checklist de domínio

- [ ] Você enumera os doze fatores e dá o sintoma de violação de cada um
- [ ] Você lê toda a config do ambiente e falha cedo quando falta algo
- [ ] Você garante que o SIGTERM termina o trabalho em andamento dentro do prazo do orquestrador
- [ ] Você audita um projeto, registra três dívidas e corrige uma

## Para ir além

- [The Twelve-Factor App](https://12factor.net/)
- [Spring Boot — Externalized Configuration](https://docs.spring.io/spring-boot/reference/features/external-config.html)
- [Spring Boot — Graceful Shutdown](https://docs.spring.io/spring-boot/reference/web/graceful-shutdown.html)
- [Kubernetes — Pod Lifecycle (terminação)](https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/)
