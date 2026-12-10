# Programming Wizard

**Plataforma local e open source de estudos de engenharia de software, em português.**

Trilhas de Java, Python e IA aplicada, exercícios, revisão espaçada, capstones de portfólio e desafios
“Build your own X” (“construa do zero”) — tudo rodando na sua máquina, com o seu
PostgreSQL e sem login.

[![Next.js](https://img.shields.io/badge/Next.js-15.5-black?logo=nextdotjs)](https://nextjs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.8-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16-4169E1?logo=postgresql&logoColor=white)](https://www.postgresql.org/)
[![Prisma](https://img.shields.io/badge/Prisma-6-2D3748?logo=prisma&logoColor=white)](https://www.prisma.io/)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

> **English:** Programming Wizard is a local-first, open-source study platform for
> software engineering. It includes guided Java and applied AI tracks, exercises, spaced repetition,
> portfolio capstones and a local build-your-own-X challenge runner. The learning
> content is in Portuguese. See [Como rodar](#como-rodar) to run it locally.

![Página de projetos com o catálogo de desafios](docs/screenshots/projects.png)

## Índice

- [O que é](#o-que-é)
- [Destaques](#destaques)
- [Stack](#stack)
- [Requisitos](#requisitos)
- [Como rodar](#como-rodar)
- [Configuração](#configuração)
- [Scripts](#scripts)
- [Como usar a plataforma](#como-usar-a-plataforma)
- [Desafios de construção locais](#desafios-de-construcao-locais)
- [Conteúdo e autoria](#conteúdo-e-autoria)
- [Estrutura do projeto](#estrutura-do-projeto)
- [API interna](#api-interna)
- [Desenvolvimento](#desenvolvimento)
- [Solução de problemas](#solução-de-problemas)
- [Limitações conhecidas](#limitações-conhecidas)
- [Contribuindo](#contribuindo)
- [Licença](#licença)

## O que é

Programming Wizard é uma aplicação **local-first** para estudar engenharia de software
com profundidade. O conteúdo cobre do primeiro programa em Java até sistemas
distribuídos, performance, arquitetura e preparação para entrevistas.

Não é um curso em vídeo nem uma plataforma multiusuário. É um ambiente pessoal de
estudo: o progresso, as notas, o código e as revisões ficam no seu PostgreSQL. A
aplicação não envia seus dados para nenhum serviço externo.

**Números do conteúdo atual:**

| Conteúdo | Quantidade |
|---|---:|
| Trilhas | 18 |
| Módulos | 119 |
| Aulas em markdown | 433 |
| Exercícios corrigidos por testes | 446 (224 em Python, 142 em Java, 80 em SQL) |
| Atividades de código dentro das aulas | 191 |
| Laboratórios de IA com modelo local | 9 |
| Problemas externos curados | 485 |
| Capstones de portfólio | 16 |
| Desafios de construção mapeados | 12 |
| Stages de desafios | 425 |

## Destaques

- **Trilhas guiadas** — 18 trilhas com ementa, aulas, quizzes, takeaways e notas pessoais.
- **Exercícios em Java, Python e SQL** — editor com enunciado, dicas progressivas, testes automáticos e solução comentada.
- **AI Engineering** — trilha de 17 módulos (Python, matemática e ML, LLMs, agentes, RAG, avaliação, segurança, produção)
  com 224 exercícios determinísticos e 9 laboratórios que rodam um modelo de verdade na sua máquina com o Ollama.
- **Revisão espaçada** — fila de revisão com intervalos e qualidade de resposta.
- **Dashboard e progresso** — sequência de dias, meta diária, timer, heatmap e plano semanal.
- **Capstones** — 16 projetos de portfólio com requisitos, stack e critérios de conclusão.
- **Desafios de construção locais** — catálogo de 12 desafios (425 stages), starter repo, instruções,
  runner real, remote git local e hook de submissão. **HTTP Server**, **Git**,
  **DNS Server**, **Tokenizer**, **SQLite**, **Claude Code**, **BitTorrent**, **Kafka**,
  **grep**, **Shell**, **Interpreter** e **Redis** — os 12 desafios — estão jogáveis de ponta a ponta.
- **Busca global** — `Ctrl+K` / `⌘K` para aulas, exercícios, problemas e projetos.
- **Backup** — exportação do progresso em JSON em **Configurações → Exportar backup**.

## Stack

- **Next.js 15.5** com App Router, React 19 e TypeScript
- **Tailwind CSS 3** + `lucide-react`
- **Prisma 6** + **PostgreSQL 16**
- **Redis 7** opcional para cache (a aplicação funciona sem ele)
- **Docker Compose** para Postgres e Redis com volumes persistentes
- **react-markdown** + `rehype-highlight` para o conteúdo
- **Java 21 + Maven** para os desafios de construção locais

## Requisitos

Obrigatórios para a plataforma:

- **Node.js 20+** (testado com Node 24)
- **npm**
- **Docker Desktop** em execução (ou um PostgreSQL 16 próprio)
- **Git**

Opcionais:

- **Java 21 + Maven** para rodar os desafios de construção localmente e o runner de exercícios
- **Redis** para cache; sem ele a aplicação continua funcionando

> Se você já tem um PostgreSQL 16 próprio, pule o `npm run db:up`, ajuste a
> `DATABASE_URL` no `.env` e rode `npm run db:push && npm run seed`. O `docker compose`
> é apenas o caminho mais simples para o ambiente local.

> A plataforma não executa código Java no navegador. Os exercícios são feitos para você
> colar em um projeto Maven/Gradle e rodar no seu ambiente.

## Como rodar

### 1. Clone o repositório

```bash
git clone https://github.com/studymachinex/programming-wizard.git
cd programming-wizard
```

### 2. Instale as dependências

```bash
npm install
```

### 3. Crie o arquivo de ambiente

```bash
cp .env.example .env
```

No **Windows PowerShell**:

```powershell
Copy-Item .env.example .env
```

Os valores padrão já apontam para o `docker-compose.yml` deste repositório.

### 4. Suba o banco e importe o conteúdo

```bash
npm run setup
```

Esse comando:

1. sobe PostgreSQL e Redis com `docker compose`, espera o healthcheck e aplica os índices;
2. aplica o schema Prisma com `prisma db push`;
3. reaplica os índices de performance (`npm run db:indexes`);
4. importa trilhas, aulas, exercícios, problemas e projetos com `npm run seed`.

Os índices também são aplicados automaticamente pelo serviço `indexes` do
`docker-compose.yml` quando o stack sobe com `docker compose up` (mesmo sem rodar o
`setup`). O SQL é idempotente e fica em `prisma/sql/indexes.sql`; em volume novo ele
apenas avisa que o schema ainda não existe e o `setup` reaplica após o `db push`.

Se a máquina for lenta e o `db push` não conectar, rode `npm run db:push` novamente.

### 5. Rode a aplicação

```bash
npm run dev
```

Abra <http://localhost:3000>.

O `npm run dev` cuida do banco por você: se o Docker estiver fechado, abre o Docker Desktop ou o Rancher Desktop
(Windows e macOS), sobe o Postgres e o Redis e só então o servidor. Ao encerrar com **Ctrl+C**, para os dois
containers para não gastarem memória enquanto você não estuda; os dados ficam no volume. Não quer isso (por exemplo,
porque usa o banco por fora da plataforma)? Ponha `PW_CONTAINERS="off"` no `.env`.

### Depois de um `git pull`: basta abrir a plataforma

Você não precisa lembrar quais comandos rodar depois de atualizar o código. A plataforma confere sozinha o que ficou
para trás (dependências, esquema do banco, Prisma Client, índices, executor de SQL, Python dos exercícios e conteúdo)
e, se houver algo, mostra uma janela sobre a tela esmaecida com o botão **Atualizar agora**. Ele roda só o que for
preciso, na ordem certa, e a página volta sozinha no fim. Veja [Atualização pela plataforma](#atualização-pela-plataforma).

Prefere o terminal? `npm run atualizar` faz o mesmo (com o servidor parado, veja abaixo).

### Passo a passo alternativo

```bash
npm run db:up      # sobe Postgres/Redis, espera o healthcheck e aplica os índices
npm run db:push    # prisma db push (também gera o Prisma Client)
npm run db:indexes # reaplica os índices idempotentes (pg_trgm + compostos)
npm run seed       # importa todo o conteúdo
npm run dev
```

### Build de produção

```bash
npm run build
npm run start
```

O build executa `prisma generate` antes do `next build`.

## Configuração

### Variáveis de ambiente

| Variável | Obrigatória | Padrão | Descrição |
|---|---:|---|---|
| `DATABASE_URL` | sim | `postgresql://wizard:wizard@localhost:5434/programming_wizard?schema=public` | Conexão do Prisma com o PostgreSQL |
| `REDIS_URL` | não | `redis://localhost:6380` | Cache opcional; se indisponível, o app ignora |
| `NEXT_TELEMETRY_DISABLED` | não | `1` no `.env.example` | Desativa a telemetria anônima do Next.js |
| `CODE_RUNNER` | não | ligado | `off` desativa a execução de código Java pela plataforma (`/api/run`) e também a atualização pela plataforma |
| `PW_ATUALIZACAO` | não | ligada | `off` desliga a janela de atualização, a faixa de versão nova e a rota `/api/atualizacao` |
| `PW_VERIFICAR_GITHUB` | não | ligada | `off` desliga só a checagem de versão nova no GitHub (nenhum `git fetch` é feito) |
| `PW_CONTAINERS` | não | ligada | `off` faz o `npm run dev` não subir nem parar o Postgres/Redis do `docker-compose.yml` |

### Portas

| Serviço | Porta no host |
|---|---:|
| Aplicação Next.js | `3000` |
| PostgreSQL | `5434` |
| Redis | `6380` |

As portas do banco e do cache são diferentes das padrão para não conflitar com
instalações locais. Se você mudar as portas no `docker-compose.yml`, atualize também o
`.env`.

### Dados e backups

O `docker-compose.yml` usa dois volumes nomeados:

- `pw-postgres-data` — progresso, notas, código, revisões e sessões de estudo;
- `pw-redis-data` — cache, que pode ser perdido sem impacto.

Para parar os containers preservando os dados:

```bash
npm run db:down
```

Para apagar tudo e começar de novo:

```bash
docker compose down -v
npm run setup
```

Para exportar o progresso, use **Configurações → Exportar backup** ou:

```bash
curl http://localhost:3000/api/export
```

O backup é somente exportação; ainda não há importação automática.

### Atualização pela plataforma

A plataforma compara o que está no disco com o que já foi aplicado neste banco (marcas na tabela `AppMeta`) e com a
pasta `node_modules`. O que ela confere, e se trava a tela:

| O quê | Trava a tela? |
|---|---|
| Banco não responde | sim |
| Dependências diferentes do `package-lock.json` | sim |
| Prisma Client mais velho que o `schema.prisma` | sim |
| Esquema do banco mudou (`prisma/schema.prisma`) | sim |
| Índices (`prisma/sql/indexes.sql`) | não |
| Executor de SQL (`scripts/setup-sql-sandbox.mjs`) | não |
| Conteúdo (`content/**`, `prisma/seed.ts`, `lib/content-schema.ts`) | não: a janela abre com **Agora não** |
| Python dos exercícios (só se `.runner/py` já existe) | não: se falhar, vira aviso |
| Versão nova no GitHub | não: faixa no topo |

**Atualizar agora** roda, nesta ordem e só se for preciso: subir o banco no Docker, `npm ci`, backup, `prisma db push`,
`prisma generate`, índices, executor de SQL, Python e a importação do conteúdo. Notas:

- **Backup antes de mudar o esquema.** Se o banco já tem tabelas, um dump vai para `backups/pw-AAAAMMDD-HHMMSS.sql.gz`
  (ficam os 5 mais recentes; a pasta não vai para o git). Sem como fazer o backup (nem Docker Compose com o Postgres,
  nem `pg_dump` no PATH), a atualização para com um aviso. O `db push` roda **sem** `--accept-data-loss`: se o Prisma
  recusar por perda de dados, nada é alterado e a mensagem dele aparece na janela.
- **Reinício do servidor.** `npm ci` e `prisma generate` precisam dele parado (no Windows o Prisma mantém um arquivo
  aberto). O `npm run dev` agora roda um vigia (`scripts/servidor.mjs`) que sobe o Next e o para e religa quando a
  atualização pede; no fim a página recarrega sozinha. Se o servidor foi iniciado de outro jeito (`next dev` direto
  ou `npm start`) e a atualização exige parada, a janela mostra os três comandos para fazer à mão: pare o servidor
  (Ctrl+C), `npm run atualizar`, `npm run dev`.
- **Versão nova no GitHub.** Com `.git`, `git` no PATH e um branch com upstream, a plataforma faz um `git fetch` em
  segundo plano no máximo a cada 6 horas (falha de rede é silenciosa) e mostra "Versão nova disponível". Se não há
  arquivos rastreados modificados e o seu histórico está dentro do do GitHub, o botão baixa (só fast-forward) e aplica.
  Caso contrário, a faixa explica o motivo e mostra `git pull`. Nunca há merge, rebase, stash, reset nem checkout.
- **Terminal.** `npm run atualizar` aplica; `node scripts/atualizar.mjs aplicar --simular` só mostra o plano;
  `node scripts/atualizar.mjs estado --json` mostra a detecção; `--puxar` também avança o código para o GitHub.
- **Desligar.** `PW_ATUALIZACAO=off` (tudo), `PW_VERIFICAR_GITHUB=off` (só o GitHub). Fica desligada sozinha com
  `CODE_RUNNER=off` ou hospedada (`VERCEL`). A rota só responde em `localhost`, a pedidos da própria página.
- **Rodar à mão também conta.** `npm run db:push`, `db:indexes`, `db:sandbox` e `seed` gravam a própria marca, então
  a plataforma não pede para refazer o que você já fez. O `seed` também limpa o cache do Redis no fim.

### Redis opcional

Se o Redis estiver fora do ar, a aplicação continua funcionando. O cliente foi
configurado para falhar silenciosamente e nunca derrubar uma requisição por causa do
cache.

## Scripts

| Comando | O que faz |
|---|---|
| `npm run dev` | Servidor de desenvolvimento, sob o vigia que a atualização usa para reiniciá-lo (`scripts/servidor.mjs`) |
| `npm run atualizar` | Aplica o que estiver desatualizado depois de um `git pull` (dependências, banco, índices, conteúdo); veja [Atualização pela plataforma](#atualização-pela-plataforma) |
| `npm run test:atualizacao` | Testes da atualização (detecção, plano, motor, git e vigia, em pastas temporárias) |
| `npm run build` | `prisma generate` + build de produção |
| `npm run start` | Servidor de produção |
| `npm run typecheck` | Verifica os tipos TypeScript sem gerar arquivos |
| `npm run db:up` | Sobe PostgreSQL/Redis, espera o healthcheck e aplica índices |
| `npm run db:down` | Para os containers (preserva volumes) |
| `npm run db:push` | Aplica o schema Prisma, gera o client e registra a marca do esquema |
| `npm run db:indexes` | Reaplica os índices de performance de forma idempotente |
| `npm run db:studio` | Abre o Prisma Studio |
| `npm run seed` | Importa todo o conteúdo (idempotente) |
| `npm run setup` | Sobe banco, aplica schema + índices e semeia |
| `npm run ambiente` | Mostra o que da trilha AI Engineering está pronto (`-- instalar`, `-- instalar treino`, `-- remover treino`, `-- cancelar`) |
| `npm run lab` | Lista os laboratórios de IA; `npm run lab -- <slug>` cria a sua pasta de trabalho |
| `npm run lab:avaliar -- <slug>` | Avalia a sua solução com o modelo local e grava a nota |
| `npm run lab:selftest` | Testa os laboratórios contra um servidor falso, sem Ollama |
| `npm run validate:content` | Valida o conteúdo com Zod antes do seed |
| `npm run check:exercises` | Roda exercícios e atividades no runner: a solução passa e o starter falha |
| `npm run challenge:http` | Compila e valida a referência dos 14 stages do HTTP Server |
| `npm run challenge:git` | Compila e valida a referência dos 7 stages do Git |
| `npm run challenge:dns` | Compila e valida a referência dos 8 stages do DNS Server |
| `npm run challenge:tokenizer` | Compila e valida a referência dos 8 stages do Tokenizer |
| `npm run challenge:sqlite` | Compila e valida a referência dos 9 stages do SQLite |
| `npm run challenge:claude-code` | Compila e valida a referência dos 18 stages do Claude Code |
| `npm run challenge:bittorrent` | Compila e valida a referência dos 19 stages do BitTorrent |
| `npm run challenge:kafka` | Compila e valida a referência dos 25 stages do Kafka |
| `npm run challenge:grep` | Compila e valida a referência dos 33 stages do grep |
| `npm run challenge:shell` | Compila e valida a referência dos 76 stages do Shell |
| `npm run challenge:interpreter` | Compila e valida a referência dos 84 stages do Interpreter |
| `npm run challenge:redis` | Compila e valida a referência dos 124 stages do Redis |
| `npm run cc -- <cmd>` | CLI dos desafios: `start`, `task`, `test`, `submit`, `status`, `list`, `reset` |

## Ambiente da trilha AI Engineering

A trilha AI Engineering tem, no topo da página, o painel **Configurar ambiente**: um botão que instala o que ela
precisa, sem caçar instalador. As aulas já podem ser lidas sem nada disso. Nada começa sem clique: antes de instalar,
o painel mostra a lista do que será feito, o tamanho de cada download, o espaço livre e as licenças, e pede confirmação.
O terminal faz o mesmo: `npm run ambiente` (estado), `npm run ambiente -- instalar` (essenciais),
`npm run ambiente -- instalar treino` e `npm run ambiente -- remover treino`.

| Passo | O que é | Tamanho |
|---|---|---|
| Python dos exercícios (essencial) | venv em `.runner/py` | 365 MB no disco |
| Ollama (essencial) | programa que roda os modelos no seu computador | cerca de 2 GB de download no Windows, 3,4 GB instalado |
| Modelos padrão (essencial) | `qwen3.5:4b-q4_K_M` (3,3 GB) e `embeddinggemma` (0,6 GB) | cerca de 3,9 GB |
| `qwen3.5:4b-q8_0` (opcional) | só para o laboratório de quantizações | 5,2 GB |
| Ambiente de treino (opcional) | venv `.runner/treino` com PyTorch (CUDA), para o laboratório de QLoRA; exige GPU NVIDIA com 6 GB ou mais | cerca de 2,2 GB de download (2,1 GB só do PyTorch), 3,8 GB no disco |

No Windows o Ollama é instalado com o `winget`; no macOS, com o Homebrew, se houver. No Linux (ou sem gerenciador) o
painel não roda script baixado nem pede senha de administrador: mostra o link e o comando oficiais para você rodar. O
painel só existe em `localhost` e some com `CODE_RUNNER=off` ou quando o projeto roda hospedado. Com `OLLAMA_URL`
apontando para outra máquina, ele só confere o servidor.

## Como usar a plataforma

1. **Dashboard** (`/`) — sequência de dias, meta diária, próxima aula, revisões e timer.
2. **Trilhas** (`/trilhas`) — ementa completa por módulo, com progresso por aula e exercício.
3. **Aula** (`/trilhas/<trilha>/aulas/<aula>`) — texto, código, quiz, takeaways, notas
   e botão de conclusão. Nas trilhas de algoritmos, cada aula tem um visualizador e termina numa
   seção **Atividades**, com exercícios validados pelo runner e itens de autoavaliação.
4. **Exercícios** (`/exercicios`) — editor Java com dicas, solução de referência e botão
   **Rodar testes**, que executa os testes JUnit na própria plataforma e marca o exercício como
   resolvido quando todos passam.
5. **Desafios externos** (`/desafios`) — 147 problemas curados por nível, com link direto e
   controle de resolvido.
6. **Projetos** (`/projetos`) — 13 capstones e o catálogo de desafios.
7. **Revisão espaçada** (`/revisao`) — fila com intervalos e botões de qualidade.
8. **Progresso** (`/progresso`) — heatmap de atividade, minutos, aulas, exercícios e problemas.
9. **Plano** (`/plano`) — organização semanal do estudo.
10. **Configurações** (`/configuracoes`) — perfil, meta diária, backup e reset.

Atalho: **Ctrl+K** (ou **⌘K**) abre a busca global.

## Desafios de construção locais

A plataforma oferece desafios “Build your own X”, no formato “construa do zero”, sem
depender de serviço externo:
starter repo, instruções por stage, runner de testes, remote git local e um hook que
confirma a conclusão no push.

**Jogáveis de ponta a ponta:** HTTP Server (14 stages), Git (7), DNS Server (8),
Tokenizer (8), SQLite (9), Claude Code (18), BitTorrent (19), Kafka (25), grep (33), Shell (76), Interpreter (84) e Redis (124). As
páginas ficam em `http://localhost:3000/projetos/desafios/<desafio>` (`http-server`,
`git`, `dns-server`, `tokenizer`, `sqlite`, `claude-code`, `bittorrent`, `kafka`, `grep`, `shell`, `interpreter`, `redis`)
e também pela aba Projetos.

![Página do desafio HTTP Server](docs/screenshots/challenge.png)

### O fluxo

```text
npm run cc -- start http-server
        │
        ├─ copia challenges/http-server/starter/java
        │  para challenges/.workspaces/http-server-java
        ├─ git init + commit inicial
        └─ remote "wizard" → challenges/.workspaces/.remotes/http-server.git
                                └─ hook post-receive
                                     ├─ checkout do commit em worktree temporário
                                     ├─ mvn package
                                     ├─ runStages() via TCP cru
                                     └─ grava o progresso
```

1. **Criar workspace** — copia o starter, inicializa o git e configura o remote `wizard`.
2. **Ler o stage** — instruções em markdown com objetivo, exemplo, critérios e dicas.
3. **Editar** `src/main/java/Main.java` no workspace.
4. **Testar** — `npm run cc -- test` compila e roda os 14 stages sem commitar.
5. **Submeter** — `npm run cc -- submit` faz commit, `git push wizard HEAD:master` e o hook
   `post-receive` compila o commit em um worktree temporário, roda os testes e grava o
   progresso.

### Comandos

```bash
npm run cc -- start http-server   # cria o workspace (ou: git, dns-server, tokenizer, sqlite, claude-code, bittorrent, kafka, grep, shell, interpreter, redis)
npm run cc -- task               # instruções do stage atual
npm run cc -- task --stage 4     # instruções de um stage específico
npm run cc -- test               # compila e testa, sem commitar
npm run cc -- submit             # commit + push + hook
npm run cc -- status             # checklist e último resultado
npm run cc -- list               # catálogo com progresso
npm run cc -- reset --yes        # zera o progresso (não apaga o código)
```

`test` e `submit` rodam todos os stages, mas o critério é o **stage atual**: stages
futuros ainda não implementados não contam como falha. `submit` avança o progresso até
o primeiro stage que falhar. `start --force` recria o workspace, zera o progresso e
recria o remote local.

Também é possível usar o git diretamente:

```bash
cd challenges/.workspaces/http-server-java
git push wizard master
```

O progresso fica em `challenges/.workspaces/.state/<desafio>.json`, que é ignorado pelo
git. O runner roda no seu host, com Java/Maven instalados; não há sandbox de container
nesta versão.

### Desafio Git

Um desafio de CLI: o seu programa é chamado como `git <comando>` e o tester confere cada
stage com o git real (`init`, `cat-file`, `hash-object`, `ls-tree`, `write-tree`,
`commit-tree` e `clone` via smart HTTP). O clone usa um servidor local com
`git http-backend`, sem internet. Código em [`challenges/git`](challenges/git) e
instruções em [`content/desafios/git`](content/desafios/git).

```bash
npm run cc -- start git
npm run challenge:git   # valida a referência
```

### Desafio DNS Server

Servidor UDP na porta 2053 que monta e interpreta pacotes DNS em binário: header com
flags, question, answer, compressão de nomes e, no último stage, forwarding para um
resolver. O tester sobe um resolver falso local, então roda offline. Código em
[`challenges/dns-server`](challenges/dns-server) e instruções em
[`content/desafios/dns-server`](content/desafios/dns-server).

```bash
npm run cc -- start dns-server
npm run challenge:dns   # valida a referência
```

### Desafio Tokenizer

Um tokenizer BPE do zero, sem rede: bytes UTF-8, contagem de pares, merges, treino,
encode/decode, a pré-tokenização com regex do GPT-2 e, no último stage, os mesmos token
IDs do GPT-2 a partir do `vocab.bpe` original (versionado em
[`challenges/tokenizer/data/gpt2`](challenges/tokenizer/data/gpt2), licença MIT da
OpenAI). Instruções em [`content/desafios/tokenizer`](content/desafios/tokenizer).

```bash
npm run cc -- start tokenizer
npm run challenge:tokenizer   # valida a referência
```

### Desafio SQLite

Leitura de arquivos `.db` do SQLite sem biblioteca: header, páginas de B-tree, registros,
schema, `SELECT`/`WHERE`, tabelas de milhares de páginas e busca por índice. O tester
gera bancos aleatórios com `node:sqlite` (**Node 22.13+**) e usa o próprio SQLite como
referência. Código em [`challenges/sqlite`](challenges/sqlite) e instruções em
[`content/desafios/sqlite`](content/desafios/sqlite).

```bash
npm run cc -- start sqlite
npm run challenge:sqlite   # valida a referência
```

### Desafio Claude Code

Um agente de código de linha de comando: API Chat Completions, tool calling, loop do
agente, ferramentas `read`/`write`/`bash`, skills (argumentos, composição, scripts,
subagentes) e um cliente LSP. Funciona com OpenAI, OpenRouter ou Ollama via
`OPENAI_BASE_URL`, `OPENAI_API_KEY` e `MODEL`; nos testes, um LLM falso e um language
server de brinquedo rodam localmente, **sem nenhuma API paga**. Código em
[`challenges/claude-code`](challenges/claude-code) e instruções em
[`content/desafios/claude-code`](content/desafios/claude-code).

```bash
npm run cc -- start claude-code
npm run challenge:claude-code   # valida a referência
```

### Desafio BitTorrent

Um cliente BitTorrent: bencode, `.torrent` e info hash, tracker HTTP, protocolo peer wire,
download de peças com verificação de hash e magnet links (BEP 9/10). O tester sobe um
tracker e peers locais que validam o protocolo — nada sai da máquina. Código em
[`challenges/bittorrent`](challenges/bittorrent) e instruções em
[`content/desafios/bittorrent`](content/desafios/bittorrent).

```bash
npm run cc -- start bittorrent
npm run challenge:bittorrent   # valida a referência
```

### Desafio Kafka

Um broker que fala o protocolo binário do Kafka: ApiVersions, DescribeTopicPartitions
(lendo o log de metadados KRaft), Fetch e Produce com record batches em disco. O broker
recebe um `server.properties` (`listeners`, `log.dirs`); o tester gera os logs e age como
cliente. Código em [`challenges/kafka`](challenges/kafka) e instruções em
[`content/desafios/kafka`](content/desafios/kafka).

```bash
npm run cc -- start kafka
npm run challenge:kafka   # valida a referência
```

### Desafio grep

Um `grep -E` com o seu próprio motor de expressões regulares (sem `java.util.regex`):
classes, âncoras, quantificadores com backtracking, alternação, grupos e backreferences,
além de `-o`, `--color`, busca em arquivos e `-r`. Código em
[`challenges/grep`](challenges/grep) e instruções em
[`content/desafios/grep`](content/desafios/grep).

```bash
npm run cc -- start grep
npm run challenge:grep   # valida a referência
```

### Desafio Shell

Um shell POSIX simplificado: REPL, builtins, execução de programas do `PATH`, quoting,
redirecionamento, pipelines, jobs em background, histórico (setas e arquivo), expansão de
variáveis e um editor de linha próprio com autocompletar de comandos, arquivos e completers
programáveis. O tester conversa com o shell por pipes (sem pseudo-terminal), mandando as
teclas como bytes, e usa programas auxiliares próprios — roda igual em Linux, macOS e
Windows. Código em [`challenges/shell`](challenges/shell) e instruções em
[`content/desafios/shell`](content/desafios/shell).

```bash
npm run cc -- start shell
npm run challenge:shell   # valida a referência
```

### Desafio Interpreter

Um interpretador *tree-walk* para Lox, a linguagem do livro
[Crafting Interpreters](https://craftinginterpreters.com) (Robert Nystrom): scanner, parser,
avaliação de expressões, variáveis e escopos, controle de fluxo, funções e closures, resolução
estática, classes e herança. Os comandos `tokenize`, `parse`, `evaluate` e `run` são comparados
com scanners/geradores de referência e programas escritos para cada stage. Código em
[`challenges/interpreter`](challenges/interpreter) e instruções em
[`content/desafios/interpreter`](content/desafios/interpreter).

```bash
npm run cc -- start interpreter
npm run challenge:interpreter   # valida a referência
```

### Desafio Redis

Um servidor compatível com o Redis (RESP): strings com expiração, listas com `BLPOP`,
streams com `XREAD BLOCK`, transações e `WATCH`, replicação master/réplica com `WAIT`,
leitura de RDB, persistência AOF, pub/sub, sorted sets, bitmaps, comandos geoespaciais e
ACL. O tester sobe o servidor sempre com `--port` numa porta livre e simula clientes,
masters e réplicas. Código em [`challenges/redis`](challenges/redis) e instruções em
[`content/desafios/redis`](content/desafios/redis).

```bash
npm run cc -- start redis
npm run challenge:redis   # valida a referência
```

### Estrutura do desafio HTTP Server

- [`content/desafios/http-server/course.json`](content/desafios/http-server/course.json)
  — metadados e manifesto dos 14 stages.
- [`content/desafios/http-server/stages/`](content/desafios/http-server/stages)
  — instruções em markdown.
- [`challenges/http-server/starter/java`](challenges/http-server/starter/java) — starter repo.
- [`challenges/http-server/java`](challenges/http-server/java) — implementação de referência.
- [`challenges/engine`](challenges/engine) — CLI `cc`, workspace, evaluator e hook.
- [`docs/desafios/ROADMAP.md`](docs/desafios/ROADMAP.md) — status dos 12 desafios,
  ordem recomendada, tópicos e lacunas.
- [`content/desafios/catalog.json`](content/desafios/catalog.json) — catálogo público
  gerado com todos os stages.

Validar a implementação de referência:

```bash
npm run challenge:http
```

## Conteúdo e autoria

```text
content/
  tracks/
    <slug>/
      track.json          # manifesto: módulos, aulas, quiz, exercícios
      lessons/*.md        # uma aula por arquivo, markdown puro
      exercises/*.json    # exercícios Java + testes JUnit 5
  problems/
    <trilha>.json         # problemas externos curados
  projects.json           # capstones globais
  desafios/           # catálogo, cursos e instruções dos desafios
  AUTHORING.md            # guia de formato e qualidade
```

O seed é **idempotente** (upserts por slug): rode `npm run seed` quantas vezes quiser
depois de editar o conteúdo.

Validação antes de semear:

```bash
npm run validate:content
```

O validador confere schemas Zod, slugs únicos, arquivos referenciados, presença de Java,
tamanho mínimo das aulas e consistência entre manifesto e arquivos.

Detalhes de formato, tom e critérios de qualidade estão em
[`content/AUTHORING.md`](content/AUTHORING.md).

## Estrutura do projeto

```text
app/                 rotas do App Router e server actions
  api/search/        busca global
  api/export/        backup JSON do progresso
  projetos/          capstones e desafios de construção
components/          UI (aulas, exercícios, quiz, notas, timer, heatmap...)
content/             trilhas, aulas, exercícios, problemas, capstones e desafios de construção
challenges/          starters, referências e engine dos desafios
  engine/            CLI cc, workspace git, evaluator e hook post-receive
  http-server/       starter/java, java (referência) e tests/
docs/                roadmap, guias e screenshots
lib/                 Prisma, Redis, schemas Zod, utilidades e agregações
prisma/              schema.prisma e seed.ts
scripts/             validate-content.ts e utilitários de validação
docker-compose.yml   PostgreSQL 16 + Redis 7 com volumes
```

## API interna

- `GET /api/search?q=termo` — busca a partir de 2 caracteres; devolve trilhas, aulas,
  exercícios, problemas e projetos.
- `GET /api/export` — backup completo do perfil local em JSON.
- `POST /api/run` — `{ kind: "exercise" | "activity", id, code }`. Compila o código com os testes
  guardados no banco e devolve o resultado de cada teste.

### Runner de código

O runner compila e executa o código **na sua máquina**, com o JDK do `PATH` (Java 21: `javac` e `java`),
sem sandbox de container. Cada execução roda num processo separado, com limite de memória e de
tempo por teste. Na primeira execução, ele baixa a JUnit com o Maven para `.runner/` (que fica
fora do git). Não exponha a aplicação na rede com o runner ligado; se for preciso, use
`CODE_RUNNER=off`.

## Desenvolvimento

Antes de abrir um pull request, rode:

```bash
npm run typecheck
npm run validate:content
npm run build
```

Para inspecionar o banco:

```bash
npm run db:studio
```

O catálogo dos desafios fica em `content/desafios/catalog.json` e é usado pela UI.

## Solução de problemas

**Porta em uso (3000, 5434 ou 6380).** Pare o processo conflitante ou ajuste as portas no
`docker-compose.yml` e no `.env` (lembre de atualizar `DATABASE_URL` e `REDIS_URL`).

**`prisma db push` não conecta.** Confirme `docker ps` e espere o healthcheck do Postgres
ficar `healthy`. O `npm run setup` usa `docker compose up -d --wait postgres redis`; em
máquinas lentas, rode `npm run db:push` novamente.

**`EPERM ... query_engine-windows.dll.node` no Windows.** O servidor Next em execução
mantém a DLL do Prisma aberta. Pare `npm run dev`/`npm run start`, rode `npm run db:push`
(ou `npm run setup`) e suba o app de novo.

**Tipos antigos de rota no `.next`.** Se você renomeou pastas de rota, limpe o cache antes
do build:

```powershell
Remove-Item -Recurse -Force .next
npm run build
```

**Quero zerar o progresso sem perder o conteúdo.** Use **Configurações → Resetar
progresso**. Para apagar também o banco e reimportar tudo: `docker compose down -v` e
`npm run setup`.

**Redis fora do ar.** O app continua funcionando; o cache é opcional e falha
silenciosamente.

**O desafio HTTP Server não compila.** Confirme `java -version` (Java 21) e
`mvn -version`. O runner usa `mvn -q -B package` no workspace.

**O push do desafio foi rejeitado.** Rode `npm run cc -- start http-server --force` para
recriar workspace, progresso e remote local do zero, ou faça um `git pull` no workspace.

## Limitações conhecidas

- Perfil único local (`Profile.id = "local"`), sem autenticação e sem multiusuário.
- Os testes dos desafios de construção rodam no seu host (Java/Maven), não em um sandbox
  de container.
- Os 12 desafios do catálogo estão jogáveis (425 stages).
- O progresso dos desafios fica em JSON local (`challenges/.workspaces/.state/`), não no
  PostgreSQL.
- Os links de problemas externos exigem internet.
- O backup JSON é somente exportação; não há importação nesta versão.
- O conteúdo educacional é em português.

## Contribuindo

Contribuições são bem-vindas: correções de conteúdo, novos exercícios, melhorias de UI,
novos desafios e documentação. Leia [`CONTRIBUTING.md`](CONTRIBUTING.md) antes de abrir um
pull request.

Para mudanças de conteúdo, o guia de formato e qualidade está em
[`content/AUTHORING.md`](content/AUTHORING.md).

## Licença

Distribuído sob a licença **MIT**. Veja [`LICENSE`](LICENSE).

As instruções dos desafios foram escritas para esta plataforma.
