> **Em uma frase:** o Docker Compose descreve em um arquivo YAML os serviços, as redes e os volumes de uma aplicação com vários containers, e com `docker compose up` cria tudo isso sob um nome de projeto: uma rede própria com DNS pelo nome do serviço, volumes nomeados e containers que você sobe e derruba juntos.

## O problema

A `loja-api` precisa de um Postgres, de um Redis e, para o time de dados, de uma ferramenta de migração que roda uma vez. Sem o Compose, o onboarding é uma página de `docker network create`, `docker volume create` e quatro `docker run` com dezenas de flags, na ordem certa, que cada pessoa digita de um jeito. Uma flag esquecida (o volume do banco, por exemplo) e os dados somem no próximo `docker rm`.

O arquivo do Compose transforma essa receita em **código versionado**: o que sobe, em qual rede, com quais variáveis e quais volumes. Ele não é um orquestrador de produção (isso vem nas aulas de Swarm e de Kubernetes): é a forma padrão de descrever e reproduzir um ambiente de várias peças em **uma** máquina, no notebook, no CI e em servidores pequenos.

## Como funciona

### Compose v2 e o nome do projeto

O Compose atual é um **plugin do Docker CLI** (`docker compose`, com espaço), escrito em Go. O antigo `docker-compose` em Python (v1) está descontinuado. O arquivo se chama `compose.yaml` (o nome preferido; `docker-compose.yml` ainda é aceito) e **não precisa** mais da chave `version:`: ela é obsoleta, ignorada, e o Compose avisa se você a deixar.

Tudo o que o Compose cria pertence a um **projeto**, cujo nome vem, nesta ordem, de `-p`, da variável `COMPOSE_PROJECT_NAME`, da chave `name:` no arquivo ou do nome do diretório. O nome do projeto vira prefixo e *label* dos recursos: containers `loja-api-1`, rede `loja_default`, volume `loja_pgdata`. É assim que `docker compose down` sabe o que apagar sem tocar no que não é seu.

### Serviços, rede e DNS

Cada entrada de `services:` é um **serviço**: um molde (imagem ou `build:`) que gera um ou mais containers. Sem configurar nada, o Compose cria **uma rede bridge por projeto**, a `<projeto>_default`, e liga todos os serviços a ela. Como é uma rede definida pelo usuário (aula 9), o DNS embutido resolve o **nome do serviço** para o IP do container. A API usa `jdbc:postgresql://db:5432/loja` e funciona, sem IP fixo e sem `links:` (obsoleto).

```yaml
name: loja

services:
  api:
    build: .
    ports:
      - "8080:8080"
    environment:
      DB_URL: jdbc:postgresql://db:5432/${DB_NAME:-loja}
      CACHE_HOST: cache
    depends_on:
      - db
      - cache

  db:
    image: postgres:16-alpine
    environment:
      POSTGRES_PASSWORD: ${DB_PASSWORD:?defina DB_PASSWORD no .env}
    volumes:
      - pgdata:/var/lib/postgresql/data

  cache:
    image: redis:7-alpine

volumes:
  pgdata:
```

Os pontos que mais importam neste arquivo:

- **Só a API publica porta.** `db` e `cache` não têm `ports:`: ficam acessíveis **dentro** da rede do projeto e invisíveis para fora. `expose:` apenas documenta; não abre nada.
- **Volume nomeado.** `pgdata` é declarado em `volumes:` no fim e montado no `db`. O nome real é `loja_pgdata`. O `docker compose down` **preserva** o volume; só `down -v` o apaga.
- **`depends_on` em forma curta** ordena a criação e o início (`db` e `cache` antes de `api`), mas **não espera o banco aceitar conexões**. Esse é o tema da próxima aula.
- **Interpolação.** `${DB_NAME:-loja}` usa um valor padrão; `${DB_PASSWORD:?mensagem}` aborta com erro se a variável não existir. O Compose lê automaticamente um arquivo `.env` no diretório do projeto para **interpolar o próprio YAML**. Isso é diferente de `env_file:`, que passa as variáveis do arquivo para dentro do container.

### Mais de uma rede, perfis e sobreposição

Para separar o que se enxerga, declare redes e ligue cada serviço só às que precisa: um `proxy` na rede `frontend`, a `api` em `frontend` e `backend`, o `db` só em `backend`. O proxy não alcança o banco, mesmo estando no mesmo projeto.

`profiles:` marca serviços opcionais, que **não sobem por padrão**. Um serviço `job` com `profiles: [tools]` só é criado com `docker compose --profile tools up` ou executado de forma explícita com `docker compose run --rm job`. E o arquivo `compose.override.yaml`, se existir ao lado do `compose.yaml`, é mesclado automaticamente por cima dele: é o lugar das diferenças de desenvolvimento (porta de debug, bind mount do código) sem poluir o arquivo base.

## Na prática

O ciclo diário de comandos:

```bash
docker compose config            # mostra o modelo final, já com variáveis resolvidas
docker compose up -d --build     # cria rede, volumes e containers; reconstrói imagens com build:
docker compose ps                # estado dos serviços do projeto
docker compose logs -f api       # logs de um serviço (ou de todos, sem o nome)
docker compose exec db psql -U postgres
docker compose run --rm job      # um container avulso, com as mesmas redes e volumes
docker compose down              # remove containers e rede; mantém volumes nomeados
docker compose down -v           # também remove os volumes: apaga os dados
```

Uma saída típica de `docker compose ps` e dos recursos criados pelo projeto `loja`:

```text
SERVICE   STATUS                   PORTS
api       Up 1 second
cache     Up 4 seconds             6379/tcp
db        Up 4 seconds (healthy)   5432/tcp

NETWORK ID     NAME           DRIVER    SCOPE
21e665b32b38   loja_default   bridge    local
DRIVER    VOLUME NAME
local     loja_pgdata
```

O `docker compose config` merece o hábito: mostra o YAML depois da interpolação e da mesclagem de arquivos, e é nele que você descobre que a variável vazia virou string vazia ou que um override mudou a porta.

Como o nome do serviço é resolvido pelo DNS do projeto, o código Java não precisa saber nada de IP. O programa abaixo, executado dentro de um container do Compose com `DB_URL` definida, imprime o que o DNS devolve para o host da URL (testado com `java Descobre.java` em uma imagem `eclipse-temurin:21-jdk`):

```java
import java.net.InetAddress;
import java.net.URI;

public class Descobre {
    public static void main(String[] args) throws Exception {
        String url = System.getenv().getOrDefault("DB_URL", "jdbc:postgresql://localhost:5432/loja");
        URI uri = URI.create(url.substring("jdbc:".length()));
        System.out.println("DB_URL = " + url);
        for (InetAddress ip : InetAddress.getAllByName(uri.getHost())) {
            System.out.println(uri.getHost() + " -> " + ip.getHostAddress());
        }
    }
}
```

A saída tem a forma `db -> 172.26.0.2`: o IP é efêmero e muda a cada recriação, e o nome `db` é o que se mantém. O mesmo programa fora do Compose, com o padrão `localhost`, mostra por que **a mesma aplicação precisa de uma URL diferente** em cada ambiente, e por que a URL deve vir de variável de ambiente (ou de arquivo), nunca de uma constante no código.

## Armadilhas comuns

- **Apontar a aplicação para `localhost`.** Dentro do container, `localhost` é o próprio container. O banco é `db`, o nome do serviço. Quem roda a API **fora** do Compose, no IDE, usa `localhost` e a porta publicada.
- **Publicar a porta do banco "só para olhar".** `ports: "5432:5432"` expõe o Postgres na máquina inteira e, em um servidor, para a rede. Use `docker compose exec db psql` ou publique em `127.0.0.1:5432:5432`.
- **Esperar que `down` preserve o que está no container.** Ele apaga os containers e as camadas graváveis. Só o que está em volume sobrevive, e `down -v` apaga até isso.
- **`container_name` fixo.** Impede escalar (`--scale api=3`) e colide entre projetos. Deixe o Compose gerar os nomes e use o nome do **serviço** como endereço.
- **Confundir `.env` com `env_file`.** O primeiro alimenta a interpolação do YAML; o segundo entrega variáveis ao processo. Um segredo no `.env` commitado vai para o Git.
- **Manter `version: "3.8"` por hábito.** Funciona, mas é ignorado e gera aviso. Em arquivos antigos, `docker compose config` mostra o que realmente vale.
- **Tratar o Compose como produção.** Sem várias máquinas, sem rollout, sem reagendar tarefas de um nó que morreu. Para isso existem o Swarm e o Kubernetes.

## Checklist de domínio

- [ ] Você explica o que é um projeto Compose e como o nome vira prefixo de rede, volume e containers
- [ ] Você sabe por que `db` funciona como hostname, e por que `localhost` não funciona dentro do container
- [ ] Você declara volumes nomeados, e diferencia `down` de `down -v`
- [ ] Você usa `.env`, `${VAR:-padrão}` e `${VAR:?erro}` e distingue `.env` de `env_file`
- [ ] Você separa redes, usa `profiles` e `compose.override.yaml` e inspeciona tudo com `docker compose config`

## Para ir além

- [Docker Docs: visão geral do Compose](https://docs.docker.com/compose/)
- [Compose Specification](https://docs.docker.com/reference/compose-file/)
- [Docker Docs: redes no Compose](https://docs.docker.com/compose/how-tos/networking/)
- [Docker Docs: variáveis de ambiente e interpolação](https://docs.docker.com/compose/how-tos/environment-variables/)
- [Docker Docs: profiles](https://docs.docker.com/compose/how-tos/profiles/)
