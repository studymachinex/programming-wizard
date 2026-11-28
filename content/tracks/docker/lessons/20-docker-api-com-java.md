> **Em uma frase:** tudo o que o CLI faz é uma chamada HTTP à **Docker Engine API**, que escuta em um socket Unix (`/var/run/docker.sock`); com Java 16 ou mais, um `SocketChannel` com `UnixDomainSocketAddress` basta para listar containers e consumir o fluxo de eventos, e quem tem acesso a esse socket manda no host.

## O problema

O time quer um alerta quando um container de produção cai: o `docker events` funciona no terminal, mas ninguém fica olhando um terminal. Uma solução é um pequeno serviço Java que assine os eventos do daemon e dispare uma notificação quando um `die` chegar com código diferente de zero. A biblioteca `docker-java` resolve, mas traz dezenas de dependências e esconde o que acontece. Entender a API em si deixa você capaz de escrever o cliente com o JDK, de depurá-lo com `curl` e de avaliar o risco de dar acesso ao socket a um container.

O obstáculo é prático: o `java.net.http.HttpClient` do JDK **não** fala com sockets Unix. É preciso abrir o socket, escrever o pedido HTTP e ler a resposta, inclusive a codificação *chunked* do fluxo de eventos.

## Como funciona

### A API é REST sobre um socket Unix

O CLI e o `dockerd` conversam por HTTP em `/var/run/docker.sock` (aula 3). Você pode repetir qualquer chamada com `curl`, que fala com sockets Unix:

```bash
curl --unix-socket /var/run/docker.sock http://localhost/version
curl --unix-socket /var/run/docker.sock "http://localhost/v1.54/containers/json?all=true"
curl --unix-socket /var/run/docker.sock --no-buffer "http://localhost/v1.54/events"
```

A **versão da API vai no caminho**: `/v1.54/containers/json`. O `GET /version` (sem prefixo) devolve a do daemon, `ApiVersion`, e a mínima suportada, `MinAPIVersion`. Um cliente que pede uma versão fora da faixa recebe um erro explícito, como `client version 1.99 is too new. Maximum supported API version is 1.54` ou, para uma versão antiga demais, `client version 1.10 is too old. Minimum supported API version is 1.41`. O cliente do exemplo abaixo descobre a versão do daemon e a usa, o que o deixa funcionando em qualquer Docker recente.

Os endpoints que mais importam para monitorar:

| Endpoint | Faz |
|---|---|
| `GET /containers/json` | lista os containers (`?all=true` inclui os parados; `filters=` em JSON restringe) |
| `GET /containers/{id}/json` | o `docker inspect`: estado, `RestartCount`, política |
| `POST /containers/{id}/restart?t=10` | reinicia, com o prazo do SIGTERM |
| `GET /events?filters=...` | fluxo de eventos, com `since` e `until` opcionais |

Os filtros são um objeto JSON codificado na URL: `{"type":["container"],"event":["die"]}`.

### Um cliente em Java

Com `StandardProtocolFamily.UNIX` (Java 16+), o canal se conecta ao arquivo do socket. O HTTP/1.1 é texto: uma linha de pedido, cabeçalhos e uma linha em branco. A resposta traz a linha de status, os cabeçalhos e o corpo, que é de tamanho fixo ou *chunked*. A listagem usa o primeiro; o `/events` usa o segundo, porque a resposta nunca termina:

```java
import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.StandardProtocolFamily;
import java.net.URLEncoder;
import java.net.UnixDomainSocketAddress;
import java.nio.channels.Channels;
import java.nio.channels.SocketChannel;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Cliente mínimo da Docker Engine API sobre o socket Unix (Java 16+). */
public class Monitor {
    static final Path SOCKET = Path.of(System.getProperty("docker.sock", "/var/run/docker.sock"));

    /** Abre uma conexão, envia um GET HTTP/1.1 e devolve o fluxo já posicionado no corpo. */
    static InputStream get(String caminho) throws IOException {
        SocketChannel canal = SocketChannel.open(StandardProtocolFamily.UNIX);
        canal.connect(UnixDomainSocketAddress.of(SOCKET));
        String pedido = "GET " + caminho + " HTTP/1.1\r\nHost: docker\r\nAccept: application/json\r\nConnection: close\r\n\r\n";
        canal.write(java.nio.ByteBuffer.wrap(pedido.getBytes(StandardCharsets.US_ASCII)));
        InputStream in = Channels.newInputStream(canal);
        String status = linha(in);
        if (!status.contains(" 200 ")) throw new IOException("resposta inesperada: " + status);
        boolean chunked = false;
        for (String h = linha(in); !h.isEmpty(); h = linha(in)) {
            if (h.toLowerCase().startsWith("transfer-encoding:") && h.toLowerCase().contains("chunked")) chunked = true;
        }
        return chunked ? new Chunked(in) : in;
    }

    static String linha(InputStream in) throws IOException {
        ByteArrayOutputStream b = new ByteArrayOutputStream();
        for (int c = in.read(); c != -1 && c != '\n'; c = in.read()) if (c != '\r') b.write(c);
        return b.toString(StandardCharsets.US_ASCII);
    }

    /** Decodifica Transfer-Encoding: chunked, o formato do fluxo de /events. */
    static final class Chunked extends InputStream {
        private final InputStream in;
        private int restante = 0;
        private boolean fim = false;

        Chunked(InputStream in) { this.in = in; }

        @Override public int read() throws IOException {
            byte[] um = new byte[1];
            return read(um, 0, 1) == -1 ? -1 : um[0] & 0xFF;
        }

        // Devolve só o que já chegou do chunk atual: sem isso, o read(byte[]) padrão bloquearia
        // esperando encher o buffer, e o evento só apareceria quando o próximo chegasse.
        @Override public int read(byte[] b, int off, int len) throws IOException {
            if (fim) return -1;
            if (restante == 0) {
                String tamanho = linha(in);
                if (tamanho.isEmpty()) tamanho = linha(in); // CRLF depois do chunk anterior
                restante = Integer.parseInt(tamanho.trim(), 16);
                if (restante == 0) { fim = true; return -1; }
            }
            int n = in.read(b, off, Math.min(len, restante));
            if (n > 0) restante -= n;
            return n;
        }
    }

    static String lerTudo(InputStream in) throws IOException {
        return new String(in.readAllBytes(), StandardCharsets.UTF_8);
    }

    static String campo(String json, String regex) {
        Matcher m = Pattern.compile(regex).matcher(json);
        return m.find() ? m.group(1) : "?";
    }

    public static void main(String[] args) throws IOException {
        // 1. A versão da API entra no caminho: descubra a do daemon em /version (sem prefixo).
        String versao = campo(lerTudo(get("/version")), "\"ApiVersion\":\"([^\"]+)\"");
        System.out.println("API do daemon: v" + versao);

        // 2. Containers em execução: GET /containers/json
        String lista = lerTudo(get("/v" + versao + "/containers/json"));
        Matcher m = Pattern.compile("\"Names\":\\[\"/([^\"]+)\"\\].*?\"State\":\"([^\"]+)\"").matcher(lista);
        while (m.find()) System.out.println("  " + m.group(1) + " -> " + m.group(2));

        // 3. Fluxo de eventos filtrado: só 'die' de containers. A conexão fica aberta.
        String filtros = URLEncoder.encode("{\"type\":[\"container\"],\"event\":[\"die\"]}", StandardCharsets.UTF_8);
        System.out.println("aguardando containers que terminam (Ctrl+C para sair)...");
        try (InputStream eventos = get("/v" + versao + "/events?filters=" + filtros);
             BufferedReader leitor = new BufferedReader(new InputStreamReader(eventos, StandardCharsets.UTF_8))) {
            for (String evento = leitor.readLine(); evento != null; evento = leitor.readLine()) {
                String nome = campo(evento, "\"name\":\"([^\"]+)\"");
                String codigo = campo(evento, "\"exitCode\":\"(\\d+)\"");
                System.out.println((codigo.equals("0") ? "terminou" : "ALERTA: falhou") + ": " + nome + " (exit " + codigo + ")");
            }
        }
    }
}
```

O fluxo de eventos tem um detalhe que custa horas de depuração. A resposta é *chunked*, com um evento por chunk. Se o decodificador implementa só `read()` de um byte, o `read(byte[])` herdado de `InputStream` fica **bloqueado até encher o buffer**, e o evento só aparece quando o próximo chegar. Foi o que aconteceu na primeira versão deste código: a listagem funcionava e o alerta nunca disparava. Devolver o que já chegou do chunk atual conserta. As expressões regulares aqui servem para manter o exemplo sem dependências; em produção, use um parser de JSON (Jackson) e pegue `Actor.Attributes.name` e `exitCode` de forma estruturada.

## Na prática

Para rodar, o próprio cliente pode estar em um container, com o socket montado, ou direto no host. Com o arquivo `Monitor.java` na pasta atual:

```bash
docker run -d --name monitor -v "$PWD:/app:ro" -v /var/run/docker.sock:/var/run/docker.sock \
  eclipse-temurin:21-jdk java /app/Monitor.java
docker run -d --name falha alpine:3 sh -c 'sleep 1; exit 3'
docker logs monitor
```

A saída do `docker logs monitor`, depois de a lista de containers em execução, é:

```text
API do daemon: v1.54
  monitor -> running
aguardando containers que terminam (Ctrl+C para sair)...
ALERTA: falhou: falha (exit 3)
```

Daí até um alerta de verdade é um passo: no lugar do `println`, chame um webhook, publique em uma fila ou use `POST /containers/{id}/restart` para reagir. Duas melhorias que valem em produção: **reconexão**, porque o fluxo cai quando o daemon reinicia (guarde o horário do último evento e reabra com `since=`), e **filtragem pelo lado do servidor**, como no exemplo, para não processar o ruído de `exec_create`, `attach` e tantos outros eventos.

Em outros ambientes, o endereço muda: no Docker Desktop do Windows a API escuta em um *named pipe* (`npipe:////./pipe/docker_engine`), que o `UnixDomainSocketAddress` não alcança, e o Docker rootless usa `$XDG_RUNTIME_DIR/docker.sock`. A variável `DOCKER_HOST` indica o endereço para o CLI, e um cliente robusto a respeita. Dentro de um container no Docker Desktop, o `/var/run/docker.sock` montado aponta para o daemon da VM.

## Armadilhas comuns

- **Montar o `docker.sock` em um container qualquer.** Quem fala com o socket pode criar um container privilegiado montando o `/` do host: é acesso de root ao host. Montar o socket como `:ro` **não** restringe a API (o `ro` vale para o arquivo, não para os pedidos). Se um serviço precisa só ler, passe por um *proxy* que filtre os endpoints (como o `docker-socket-proxy`) ou use um daemon rootless.
- **Versão da API fixa e antiga.** Um cliente com `/v1.24/` quebra quando o daemon sobe o mínimo suportado (hoje 1.41), e um cliente com versão nova quebra em um daemon velho. Leia a versão em `/version` e negocie.
- **Decodificador *chunked* que bloqueia.** O defeito descrito acima. Teste o fluxo com um evento real, não só com a listagem.
- **Ler um corpo JSON em tempo real sem `Connection: close` nem limites.** Sem tratar `Content-Length` ou `chunked`, o cliente trava esperando um fim que não vem, ou corta o corpo. Cada caso (fixo ou *chunked*) precisa do seu tratamento.
- **Alerta no primeiro `die`.** Um container com política de restart (aula 19) gera um `die` a cada reinício, e um único `exitCode` diferente de zero pode ser só um passo normal do `on-failure`. Alerte pela frequência (por exemplo, 3 `die` em 1 minuto) ou pelo `RestartCount`.
- **Aceitar o corpo sem validar o status.** Uma resposta 400 de versão incompatível é JSON com `message`; o código acima confere o `200` antes de ler.

## Checklist de domínio

- [ ] Você faz as mesmas chamadas do CLI com `curl --unix-socket` e explica a versão no caminho
- [ ] Você conecta a um socket Unix com `UnixDomainSocketAddress` e escreve um GET HTTP/1.1 à mão
- [ ] Você consome o `/events` com filtros e entende o *chunked* e o bloqueio do `read`
- [ ] Você lista containers e lê `State` e `exitCode`, e sabe quando trocar a regex por um parser de JSON
- [ ] Você explica o risco do socket montado em um container e as alternativas

## Para ir além

- [Docker Engine API: visão geral](https://docs.docker.com/reference/api/engine/)
- [Docker Engine API v1.54: referência](https://docs.docker.com/reference/api/engine/version/v1.54/)
- [Java 21: UnixDomainSocketAddress](https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/net/UnixDomainSocketAddress.html)
- [Docker Docs: Protect the Docker daemon socket](https://docs.docker.com/engine/security/protect-access/)
