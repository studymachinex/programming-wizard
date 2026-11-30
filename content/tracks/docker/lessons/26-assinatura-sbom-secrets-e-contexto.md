> **Em uma frase:** uma imagem confiável responde a quatro perguntas (quem a produziu, o que há dentro, quão vulnerável está e como foi construída), e cada uma tem sua ferramenta: **assinatura** com o cosign, **SBOM** e **provenance** anexados pelo BuildKit, **scan** com Trivy, Scout ou Grype; e os **segredos** entram no container como arquivo, nunca em variável de ambiente, enquanto o `docker context` evita errar de máquina ao operar daemons remotos.

## O problema

O pipeline publica `ghcr.io/acme/loja-api:1.4.2`. Dois meses depois, alguém com acesso ao registry reenvia **outra imagem** sob a mesma tag, e o servidor de produção, que faz `docker pull` e `docker run`, a executa sem notar: a tag é um ponteiro mutável (aula 18), e nada no `pull` prova **quem** a construiu. Em outro dia, uma biblioteca do classpath ganha uma CVE crítica, e a pergunta "em quais imagens em produção está essa versão do Jackson?" não tem resposta, porque ninguém guardou a lista do que entrou em cada build. E a senha do banco, passada em `-e DB_PASSWORD=...`, aparece em um dump de diagnóstico enviado ao suporte.

Esta aula fecha a trilha com o que protege a **cadeia de suprimentos** de uma imagem e o **segredo** que ela usa, e com a ferramenta que impede um deploy no servidor errado.

## Como funciona

### Assinar a imagem: cosign

Um **digest** (aula 18) prova a integridade: aquele conteúdo exato. Mas não diz quem o publicou. A **assinatura** liga um digest a uma identidade. O **cosign**, do projeto Sigstore, assina imagens OCI e guarda a assinatura **no próprio registry**, ao lado da imagem. Há dois caminhos:

- **Com chave:** `cosign generate-key-pair` cria `cosign.key` e `cosign.pub`; `cosign sign --key cosign.key <imagem>@<digest>` assina e `cosign verify --key cosign.pub <imagem>@<digest>` verifica. Simples, mas a chave privada precisa ser guardada, protegida e rotacionada.
- **Sem chave (*keyless*):** o CI se autentica por **OIDC** (a identidade do GitHub Actions, por exemplo); a autoridade **Fulcio** emite um certificado de **vida curta** vinculado a essa identidade; a assinatura é registrada no **Rekor**, um log de transparência público e imutável. Não há chave a guardar. Quem verifica pergunta pela identidade, não por uma chave: `cosign verify --certificate-identity-regexp '^https://github.com/acme/loja-api/' --certificate-oidc-issuer https://token.actions.githubusercontent.com <imagem>@<digest>`.

Sempre assine o **digest**, não a tag: a tag pode mudar depois da assinatura. A verificação, por sua vez, só serve se acontecer **no deploy**: um passo no pipeline ou, no Kubernetes, um controlador de admissão (o *policy controller* do Sigstore ou o Kyverno, com regras `verifyImages`) que recusa qualquer imagem sem assinatura válida da identidade esperada. Assinar sem verificar é só um enfeite.

O **Docker Content Trust** (`DOCKER_CONTENT_TRUST=1`, baseado no Notary v1) é o mecanismo histórico do próprio Docker para o mesmo problema. Hoje é tratado como legado, e o ecossistema migrou para o Sigstore (e para o Notation, do Notary v2). Vale conhecer o nome, porque aparece em documentação antiga, mas o caminho para um projeto novo é o cosign.

### SBOM e provenance

O **SBOM** (*Software Bill of Materials*) é a lista de tudo o que entrou na imagem: pacotes do sistema, bibliotecas Java, versões. Com ele, a pergunta "quem usa esta versão do Jackson?" vira uma consulta. O **provenance** descreve **como** a imagem foi construída: de qual commit, por qual builder, com quais parâmetros, no formato **SLSA**. O BuildKit gera os dois como **attestations**, documentos assinados pelo build e anexados à imagem:

```bash
docker buildx build --sbom=true --provenance=mode=max -t ghcr.io/acme/loja-api:1.4.2 --push .
```

O resultado é um índice OCI com a imagem e um manifesto extra de attestation. Em um build local, exportado como `--output type=oci`, a inspeção do índice mostrou um manifesto com `vnd.docker.reference.type: attestation-manifest` e duas camadas in-toto: o predicado `https://spdx.dev/Document` (o SBOM em SPDX) e `https://slsa.dev/provenance/v1` (o provenance). Para gerar ou ler um SBOM de uma imagem que já existe: `docker scout sbom <imagem>` ou `syft <imagem>`; os formatos mais comuns são **SPDX** e **CycloneDX**. O cosign também anexa o SBOM como attestation assinada: `cosign attest --predicate sbom.spdx.json --type spdxjson <imagem>@<digest>`.

### Scan de vulnerabilidades

O **scan** cruza o SBOM, ou a própria imagem, com bases de CVEs: `trivy image`, `docker scout cves` e `grype` fazem isso. O número que importa é o que **bloqueia** o pipeline. Toda imagem tem CVEs; um pipeline que falha em qualquer uma ninguém consegue entregar. Uma política viável: bloquear `CRITICAL` e `HIGH` **com correção disponível** (`--ignore-unfixed`), registrar exceções com justificativa e data de reavaliação, e **reescanear** as imagens em produção periodicamente, porque as bases de CVEs mudam e uma imagem limpa ontem pode estar vulnerável hoje.

### Segredos: arquivo, não variável de ambiente

Uma variável de ambiente vaza em vários lugares: aparece em `docker inspect` (qualquer usuário com acesso ao socket a lê), em `/proc/<pid>/environ`, é herdada por todo processo filho, é impressa por ferramentas de diagnóstico e de *crash* e vai parar em logs. A alternativa é o **arquivo**: o segredo é montado em `/run/secrets/<nome>` e a aplicação o lê. No Compose, `secrets:` com `file:` monta o arquivo no container; no Swarm, os secrets ficam no Raft, criptografados, e chegam em um **tmpfs** (aula 23); no Kubernetes, um `Secret` montado como volume. Um experimento com os dois jeitos em um serviço do Compose:

```text
docker inspect seg-leaky-1 --format '{{json .Config.Env}}'
["DB_PASSWORD=s3nh4-do-banco", "PATH=/usr/local/sbin:..."]

docker inspect seg-api-1 --format '{{json .Config.Env}}'
["DB_PASSWORD_FILE=/run/secrets/db_password", "PATH=/opt/java/openjdk/bin:...", ...]
```

No primeiro, a senha está em texto puro na configuração e em `/proc/1/environ`. No segundo, só o **caminho** aparece. Atenção a um detalhe: no Compose standalone, o secret é um **bind mount** do arquivo do host (com as permissões dele), não um tmpfs como no Swarm; proteja o arquivo de origem e mantenha-o fora do Git.

A convenção `NOME_FILE` (adotada pelas imagens oficiais do Postgres e do MySQL) faz a aplicação ler o valor de um arquivo. Em Java, uma função pequena basta, e a leitura de variável direta fica restrita ao desenvolvimento:

```java
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;

public class Segredo {

    /** Lê o segredo de NOME_FILE (caminho do arquivo) e só cai para a variável NOME se o arquivo não existir (útil só em desenvolvimento). */
    static String ler(String nome, boolean permitirEnv) throws IOException {
        String caminho = System.getenv(nome + "_FILE");
        if (caminho != null) return Files.readString(Path.of(caminho)).strip();
        String direto = System.getenv(nome);
        if (permitirEnv && direto != null) return direto;
        throw new IllegalStateException("defina " + nome + "_FILE" + (permitirEnv ? " (ou " + nome + ")" : ""));
    }

    public static void main(String[] args) throws Exception {
        String senha = ler("DB_PASSWORD", false);
        System.out.println("segredo lido: " + senha.length() + " caracteres (o valor não vai para o log)");
    }
}
```

Executado dentro de um container do Compose com `secrets: [db_password]` e `DB_PASSWORD_FILE=/run/secrets/db_password`, imprime `segredo lido: 14 caracteres`. Em um Spring Boot, o mesmo efeito vem de `spring.config.import=configtree:/run/secrets/`, que expõe cada arquivo do diretório como uma propriedade. Para segredos **de build** (um token de repositório privado), o caminho é o `RUN --mount=type=secret` (aulas 13 e 14), que não grava nada em camada.

### docker context: operar daemons remotos

Um **context** guarda o endereço e as credenciais de um daemon. `docker context create prod --docker "host=ssh://deploy@203.0.113.20"` registra um servidor acessível por SSH (precisa do CLI do Docker lá e de autenticação por chave); `docker context use prod` troca o alvo de todos os comandos seguintes, e `docker --context prod ps` o usa só uma vez. O Compose e o buildx respeitam o context, então `docker --context prod compose up -d` sobe o projeto no servidor sem copiar nada à mão. A alternativa de expor o daemon por TCP (`2375`, sem TLS) é uma das piores configurações possíveis: quem alcança a porta tem root no host. Prefira SSH, ou TCP com TLS mútuo (`2376`).

## Na prática

Um fluxo de publicação e verificação, em ordem:

```bash
docker buildx build --sbom=true --provenance=mode=max --push -t ghcr.io/acme/loja-api:1.4.2 .
DIGEST=$(docker buildx imagetools inspect ghcr.io/acme/loja-api:1.4.2 --format '{{.Manifest.Digest}}')
trivy image --severity HIGH,CRITICAL --ignore-unfixed --exit-code 1 ghcr.io/acme/loja-api@$DIGEST
cosign sign --yes ghcr.io/acme/loja-api@$DIGEST
cosign verify ghcr.io/acme/loja-api@$DIGEST \
  --certificate-identity-regexp '^https://github.com/acme/loja-api/' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
docker --context prod compose up -d
```

O `cosign` e o `trivy` não estavam instalados no ambiente em que esta aula foi escrita: esses comandos seguem a documentação de cada projeto. O build com SBOM e provenance, o `docker context create` e a leitura do segredo em arquivo foram executados e conferidos.

## Armadilhas comuns

- **Assinar a tag.** A tag muda depois; assine e verifique o digest.
- **Assinar e nunca verificar.** Sem a verificação no deploy (um passo do pipeline ou uma política de admissão), a assinatura não protege nada.
- **Chave privada do cosign no repositório.** Prefira o modo keyless com a identidade do CI, ou guarde a chave em um cofre ou KMS.
- **SBOM gerado e esquecido.** Ele só vale se alguém o consulta: guarde-o junto da imagem e use-o para responder "onde está esta biblioteca?".
- **Scan que bloqueia tudo, ou que nunca bloqueia.** Defina o critério (crítica com correção) e uma data de revisão para as exceções.
- **Segredo em `ENV`, `ARG` ou `-e`.** Vaza em `docker inspect`, em `/proc` e em logs. Use arquivo.
- **`.env` com a senha de produção no Git.** O Compose interpola, mas o arquivo é texto puro: mantenha-o fora do controle de versão.
- **Operar no context errado.** Um `docker compose down -v` no `prod` por engano apaga um banco. Mostre o context no prompt do terminal e confira `docker context ls`.
- **Expor o daemon em `tcp://0.0.0.0:2375`.** É root remoto sem senha.

## Checklist de domínio

- [ ] Você explica por que um digest prova integridade mas não autoria, e como a assinatura completa
- [ ] Você descreve o cosign com chave e keyless (OIDC, Fulcio, Rekor) e onde verificar no deploy
- [ ] Você sabe que o Docker Content Trust (Notary v1) é legado e por que o cosign é o caminho
- [ ] Você gera SBOM e provenance com `docker buildx build` e sabe lê-los (SPDX, CycloneDX, SLSA)
- [ ] Você define uma política de scan com Trivy, Scout ou Grype
- [ ] Você entrega segredos por arquivo, com a convenção `_FILE`, e sabe por que `ENV` vaza
- [ ] Você usa `docker context` com SSH para operar servidores remotos

## Para ir além

- [Sigstore: visão geral da assinatura com o cosign](https://docs.sigstore.dev/cosign/signing/overview/)
- [Sigstore: assinatura keyless](https://docs.sigstore.dev/cosign/signing/signing_with_containers/)
- [Docker Docs: attestations de SBOM e provenance no build](https://docs.docker.com/build/metadata/attestations/)
- [SLSA: níveis e provenance](https://slsa.dev/spec/v1.0/provenance)
- [Kyverno: verificação de imagens assinadas](https://kyverno.io/docs/policy-types/cluster-policy/verify-images/)
- [Docker Docs: secrets no Compose](https://docs.docker.com/compose/how-tos/use-secrets/)
- [Docker Docs: contexts](https://docs.docker.com/engine/manage-resources/contexts/)
- [Docker Docs: Content Trust (histórico)](https://docs.docker.com/engine/security/trust/)
