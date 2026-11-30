> **Em uma frase:** ConfigMap e Secret chegam ao pod de dois jeitos que se comportam de formas opostas: como **variável de ambiente** o valor é lido **uma vez**, na partida do container, e só muda com um reinício; como **volume** o arquivo é atualizado pelo kubelet, com um atraso de até cerca de um minuto, e a aplicação precisa reler; o `subPath` **nunca** atualiza, e o Secret é **base64, não criptografia**.

## O problema

O time muda o limite de crédito no ConfigMap, aplica, e nada acontece: o pod continua com o valor antigo, porque a configuração entrou por variável de ambiente. Outro time monta o mesmo ConfigMap como volume, muda o valor, e em um minuto o arquivo está novo, mas a aplicação Java lê o arquivo só na partida, então continua com o valor antigo da mesma forma. Um terceiro grava um Secret em YAML no repositório achando que o `base64` o protege, e a senha de produção fica em texto recuperável por qualquer pessoa com acesso de leitura.

O fio comum é entender **como** a configuração chega ao processo e **quando** ela é lida, porque a resposta muda o que você precisa fazer depois de editar um ConfigMap: reiniciar, esperar ou implementar o reload.

## Como funciona

### ConfigMap: dados não sensíveis, em quatro formas de consumo

Um **ConfigMap** guarda pares chave-valor (`data` para texto e `binaryData` para binário) de até **1 MiB** no total, um limite que o API server aplica. No laboratório, uma tentativa de criar um de 1,1 MB terminou assim:

```text
error: failed to create configmap: ConfigMap "grande" is invalid: []: Too long: may not be more than 1048576 bytes
```

O pod consome o ConfigMap de quatro formas:

| Forma | Como | Quando o valor é lido |
|---|---|---|
| Variável de ambiente | `env.valueFrom.configMapKeyRef` ou `envFrom` | na criação do container |
| Argumento da linha de comando | variável `$(NOME)` em `command` ou `args` | na criação do container |
| Volume | `volumes.configMap`, montado como arquivos | continuamente, atualizado pelo kubelet |
| API | a aplicação consulta a API (`GET /api/v1/.../configmaps`) | quando a aplicação quiser, precisando de RBAC |

Para ver a diferença na prática, o laboratório rodou um pod que a cada 5 segundos imprime a variável de ambiente, o arquivo do volume e o arquivo montado com `subPath`, todos do mesmo ConfigMap:

```yaml
containers:
  - name: c
    image: busybox:1.36
    env:
      - name: LOG_LEVEL
        valueFrom: {configMapKeyRef: {name: app-config, key: LOG_LEVEL}}
    volumeMounts:
      - {name: cfg, mountPath: /etc/config}
      - {name: cfg, mountPath: /etc/sub/LOG_LEVEL, subPath: LOG_LEVEL}
volumes:
  - name: cfg
    configMap: {name: app-config}
```

Depois de `kubectl patch cm app-config --type merge -p '{"data":{"LOG_LEVEL":"DEBUG"}}'`, às 23:12:57, as linhas do pod foram:

```text
23:13:59 env=INFO vol=INFO subpath=INFO
23:14:04 env=INFO vol=INFO subpath=INFO
23:14:09 env=INFO vol=DEBUG subpath=INFO
```

O volume mudou **72 segundos** depois do patch; a variável e o `subPath` **nunca** mudaram. O atraso tem duas partes: o kubelet sincroniza os volumes periodicamente (a cada cerca de um minuto, o `syncFrequency`) e usa um cache do ConfigMap, então o tempo total fica entre alguns segundos e pouco mais de um minuto; não é um valor garantido. Quanto ao `subPath`: o arquivo é montado como um *bind mount* de um arquivo específico, que não acompanha a troca do diretório do volume, e por isso **nunca atualiza** (a documentação do Kubernetes diz isso explicitamente). Evite `subPath` quando precisar de reload.

### Como o volume atualiza: a troca do `..data`

O kubelet não reescreve o arquivo. Ele grava a versão nova em um diretório com carimbo de tempo e **troca atomicamente** um link simbólico. Dentro do pod, é isso que aparece:

```bash
kubectl exec projetado -- sh -c 'ls -l /etc/projetado'
lrwxrwxrwx    1 root     root      13 Nov 30 23:16 config -> ..data/config
lrwxrwxrwx    1 root     root      11 Nov 30 23:16 meta -> ..data/meta
lrwxrwxrwx    1 root     root      14 Nov 30 23:16 segredo -> ..data/segredo
```

e o `..data` aponta para um diretório como `..2026_11_30_23_16_17.1980888347`. A troca atômica garante que a aplicação **nunca vê uma mistura** de arquivos antigos e novos. Para quem monitora o arquivo em Java, o detalhe importa: um `WatchService` registrado **no arquivo** não recebe evento nenhum, porque o arquivo em si não é modificado. É preciso observar o **diretório** e reagir à criação do `..data`.

```java
import java.io.IOException;
import java.io.Reader;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardWatchEventKinds;
import java.nio.file.WatchEvent;
import java.nio.file.WatchKey;
import java.nio.file.WatchService;
import java.util.Properties;
import java.util.concurrent.atomic.AtomicReference;

public class ConfigRecarregavel {
    record Config(String logLevel, int limiteCredito) {}

    private final Path dir;
    private final AtomicReference<Config> atual = new AtomicReference<>();

    ConfigRecarregavel(Path dir) throws IOException {
        this.dir = dir;
        recarregar();
    }

    Config config() {
        return atual.get();
    }

    private void recarregar() throws IOException {
        Properties p = new Properties();
        try (Reader r = Files.newBufferedReader(dir.resolve("app.properties"))) {
            p.load(r);
        }
        Config nova = new Config(p.getProperty("log.level", "INFO"), Integer.parseInt(p.getProperty("limite.credito", "1000")));
        if (!nova.equals(atual.getAndSet(nova))) System.out.println("config recarregada: " + nova);
    }

    /**
     * O kubelet atualiza um volume de ConfigMap trocando o link simbólico "..data" (rename atômico), e não
     * reescrevendo o arquivo. Por isso se observa o DIRETÓRIO e se reage a qualquer evento de criação.
     */
    void observar() throws IOException, InterruptedException {
        try (WatchService ws = dir.getFileSystem().newWatchService()) {
            dir.register(ws, StandardWatchEventKinds.ENTRY_CREATE, StandardWatchEventKinds.ENTRY_MODIFY);
            while (true) {
                WatchKey chave = ws.take();
                for (WatchEvent<?> e : chave.pollEvents()) {
                    if (e.context().toString().equals("..data") || e.context().toString().equals("app.properties")) recarregar();
                }
                if (!chave.reset()) return;
            }
        }
    }

    public static void main(String[] args) throws Exception {
        Path dir = Files.createTempDirectory("cfg");
        Path v1 = Files.createDirectory(dir.resolve("..v1"));
        Files.writeString(v1.resolve("app.properties"), "log.level=INFO\nlimite.credito=1000\n");
        Files.createSymbolicLink(dir.resolve("..data"), v1.getFileName());
        Files.createSymbolicLink(dir.resolve("app.properties"), Path.of("..data/app.properties"));

        ConfigRecarregavel c = new ConfigRecarregavel(dir);
        Thread t = Thread.ofVirtual().start(() -> {
            try { c.observar(); } catch (Exception ignored) { }
        });
        Thread.sleep(300);
        System.out.println("antes: " + c.config());

        // o que o kubelet faz: cria a pasta nova, aponta um link temporário para ela e renomeia sobre "..data"
        Path v2 = Files.createDirectory(dir.resolve("..v2"));
        Files.writeString(v2.resolve("app.properties"), "log.level=DEBUG\nlimite.credito=2500\n");
        Path tmp = Files.createSymbolicLink(dir.resolve("..data_tmp"), v2.getFileName());
        Files.move(tmp, dir.resolve("..data"), java.nio.file.StandardCopyOption.REPLACE_EXISTING, java.nio.file.StandardCopyOption.ATOMIC_MOVE);

        Thread.sleep(500);
        System.out.println("depois: " + c.config());
        t.interrupt();
    }
}
```

O programa foi executado em Linux (links simbólicos exigem permissão no Windows) e imprimiu `config recarregada: Config[logLevel=DEBUG, limiteCredito=2500]` ao ver a troca do `..data`. Em uma aplicação real, o `AtomicReference` garante que as threads leiam sempre uma `Config` inteira. Frameworks resolvem isso para você (Spring Cloud Kubernetes, Quarkus), mas só com o volume: **variável de ambiente nunca recarrega**.

### Secret: base64 não é criptografia

O Secret tem o mesmo formato do ConfigMap, com os valores em **base64**. No laboratório:

```bash
kubectl create secret generic db --from-literal=senha=s3nh4-forte
kubectl get secret db -o jsonpath='{.data.senha}'
czNuaDQtZm9ydGU=
kubectl get secret db -o jsonpath='{.data.senha}' | base64 -d
s3nh4-forte
```

Base64 é **codificação**: qualquer pessoa com permissão de `get` em `secrets` (um RBAC, aula 35) lê a senha. O que protege de verdade são camadas em volta:

- **RBAC restrito** a `secrets`, inclusive de leitura (`list` também expõe os valores).
- **Criptografia em repouso** (*encryption at rest*): sem ela, o Secret fica em texto claro no etcd (aula 6) e nos backups dele. É uma **configuração do API server** (`EncryptionConfiguration`, com um provedor local ou um KMS externo), e não um campo do Secret; habilitá-la não muda nada para as aplicações.
- **Cofre externo** (Vault, AWS Secrets Manager, Google Secret Manager) sincronizado por um operador (External Secrets) ou montado por um driver CSI, para que o valor de produção não passe pelo Git.
- **Volume em vez de variável.** O volume de Secret é montado em **`tmpfs`** (memória): no laboratório, `mount` mostrou `tmpfs on /etc/projetado type tmpfs (ro,...)`. Uma variável de ambiente vaza em `/proc/<pid>/environ`, em dumps e em logs de depuração. É a mesma recomendação da trilha Docker (aula 26, secrets e arquivos), agora no Kubernetes.

O campo `stringData` aceita texto puro e o API server grava o `base64`; é uma conveniência para escrever o manifesto, e ele nunca é devolvido na leitura. O `type` do Secret (`Opaque`, `kubernetes.io/tls`, `kubernetes.io/dockerconfigjson`, `kubernetes.io/basic-auth`...) valida as chaves exigidas, como no `tls` da aula 25.

### `immutable`, e os projected volumes

Um ConfigMap ou Secret com `immutable: true` **não pode mais ser alterado**, e a única saída é apagar e recriar. O laboratório mostra as duas recusas:

```text
The ConfigMap "fixo" is invalid: data: Forbidden: field is immutable when `immutable` is set
The ConfigMap "fixo" is invalid: immutable: Forbidden: field is immutable when `immutable` is set
```

A segunda mensagem é a pegadinha: não dá nem para voltar o campo para `false`. A contrapartida é dupla: o kubelet **deixa de observar** o objeto (menos carga no API server em clusters com milhares de pods), e uma edição acidental não derruba a produção. O padrão é versionar o nome (`app-config-v7`), apontar o Deployment para ele e deixar o rolling update (aula 14) trocar os pods.

Um **volume projetado** junta várias fontes em um único diretório: ConfigMap, Secret, `downwardAPI` e o token da ServiceAccount, com permissões e caminhos próprios. O laboratório montou os quatro em `/etc/projetado`:

```text
config/log-level      (do ConfigMap)
meta/nome             (do downwardAPI: o nome do pod)
segredo/senha         (do Secret)
token/sa              (token da ServiceAccount, com audience e prazo de 3600 s)
```

O token de ServiceAccount que todo pod recebe é exatamente um volume projetado, com expiração e *audience*, e o kubelet o renova (aula 36).

## Na prática

O padrão mais robusto para Java é: **configuração estável por variável de ambiente ou arquivo lido na partida**, e reload em tempo real só para o que realmente precisa (níveis de log, feature flags). Para o resto, deixe o Deployment fazer o trabalho: coloque no `template` uma anotação com o *hash* do ConfigMap (o Helm faz isso com `checksum/config`, e o Kustomize gera o nome com hash), de modo que mudar a configuração **muda o pod template** e dispara um rollout. Sem isso, `kubectl rollout restart deployment/app` resolve à mão.

Para o Secret, uma regra: nunca o commite. Quem precisa do valor em um pipeline cria o objeto a partir do cofre, e os manifestos no Git referenciam só o nome. Combine com RBAC que dê `get secrets` apenas ao que precisa, e ative a criptografia em repouso se você administra o API server (em um cluster gerenciado, ligue a opção do provedor).

Ao desenhar a aplicação, valide a configuração na leitura: converta, cheque faixas e falhe cedo, como o `ConfigMapping` do Quarkus. Uma `NumberFormatException` na partida aparece no deploy; uma depois do reload aparece às três da manhã.

## Armadilhas comuns

- **Esperar reload de variável de ambiente.** Ela só muda com um pod novo. Use volume com reload ou dispare um rollout.
- **`subPath` com reload.** O arquivo montado por `subPath` nunca recebe a atualização; monte o diretório inteiro.
- **Observar o arquivo em vez do diretório.** A atualização troca o link `..data`, e o evento está no diretório.
- **Achar que a atualização é imediata.** São até cerca de um minuto, e não há garantia de ordem entre pods: dois pods veem a mudança em instantes diferentes.
- **Tratar base64 como proteção.** Qualquer leitor do Secret decodifica. A proteção é RBAC, criptografia em repouso e cofre externo.
- **Secret em variável de ambiente.** Vaza em dumps, `/proc` e ferramentas de diagnóstico; prefira volume.
- **ConfigMap acima de 1 MiB.** O API server recusa; arquivos grandes ficam em um volume ou em armazenamento externo.
- **`immutable: true` sem versionar o nome.** Você perde a capacidade de corrigir um valor sem apagar e recriar.
- **Mudar o ConfigMap sem alterar o pod template.** O Deployment não percebe e não reinicia nada.

## Checklist de domínio

- [ ] Você diferencia variável de ambiente (lida uma vez) de volume (atualizado pelo kubelet)
- [ ] Você sabe que o `subPath` não atualiza e que a atualização leva até cerca de um minuto
- [ ] Você explica a troca atômica do `..data` e por que se observa o diretório em Java
- [ ] Você demonstra que o Secret é base64 e lista o que de fato o protege
- [ ] Você usa `immutable: true` e versiona o nome do ConfigMap
- [ ] Você junta ConfigMap, Secret, downwardAPI e token em um volume projetado

## Para ir além

- [Kubernetes: ConfigMaps](https://kubernetes.io/docs/concepts/configuration/configmap/)
- [Kubernetes: Secrets](https://kubernetes.io/docs/concepts/configuration/secret/)
- [Kubernetes: criptografia de dados em repouso](https://kubernetes.io/docs/tasks/administer-cluster/encrypt-data/)
- [Kubernetes: volumes projetados](https://kubernetes.io/docs/concepts/storage/projected-volumes/)
