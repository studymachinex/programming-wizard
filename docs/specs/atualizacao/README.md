# Atualização pela própria plataforma

Pedido: quem clona o projeto do GitHub não deveria precisar saber quais comandos rodar depois de um `git pull`.
A plataforma detecta o que está desatualizado, trava a tela com uma janela sobre o fundo esmaecido e um botão
**Atualizar agora** roda só o que for preciso (dependências, esquema do banco, índices, conteúdo, reinício do
servidor). Também avisa quando há versão nova no GitHub e, se der para avançar sem conflito, baixa e aplica.

Vale para qualquer pessoa que clonou o repositório, em Windows, macOS e Linux, com `npm run dev`.

## 1. O que é detectado

Toda a detecção mora num módulo **sem dependências** (`scripts/atualizacao/detectar.mjs`, só `node:*`), importado
pelo servidor Next (`lib/atualizacao.ts`), pelos scripts e pelos testes. Nada de lógica duplicada em dois lugares.

| Item | Como saber se está em dia | Bloqueia a tela? |
|---|---|---|
| `banco` | `SELECT 1` com o `pg` (já é dependência) e **timeout de 2 s**; sem resposta, o resto não é avaliado | sim |
| `dependencias` | para cada dependência direta do `package.json`, a versão em `node_modules/<nome>/package.json` é igual à de `packages["node_modules/<nome>"].version` do `package-lock.json` | sim |
| `cliente` | `prisma/schema.prisma` igual a `node_modules/.prisma/client/schema.prisma` (comparar com fins de linha normalizados) | sim |
| `esquema` | hash do `prisma/schema.prisma` igual ao gravado na tabela `AppMeta` (chave `esquema`) | sim |
| `indices` | hash de `prisma/sql/indexes.sql` igual a `AppMeta.indices` | não |
| `sandbox` | hash de `scripts/setup-sql-sandbox.mjs` igual a `AppMeta.sandbox` | não |
| `conteudo` | hash de `content/**`, `prisma/seed.ts` e `lib/content-schema.ts` igual a `AppMeta.conteudo` | não, mas a janela abre (com "Agora não") |
| `python` | só se `.runner/py` já existir: o carimbo `.runner/py/.pw-stamp` bate com o hash do `runner/python/requirements.txt` (mesma regra do `setup-python-runner.mjs`) | não; falha vira aviso |
| `remoto` | versão nova no GitHub (seção 5) | não: faixa no topo |

Regras dos hashes:
- sha256; arquivos de texto com `\r\n` trocado por `\n` antes do hash (checkout no Windows e no Linux têm que dar o mesmo valor);
- o hash do conteúdo percorre os arquivos em ordem alfabética do caminho relativo com `/`, e entra o caminho junto do conteúdo;
- o conteúdo tem ~1.500 arquivos e 15 MB: no servidor, guarde o resultado em memória e só recalcule quando a
  "assinatura barata" mudar (lista de caminhos + tamanho + mtime, via `stat`), checada no máximo a cada 3 s.
  Meça e anote no relatório quanto custa a checagem quando nada mudou (alvo: < 50 ms).

`AppMeta` é um modelo novo no `schema.prisma` (`key String @id`, `value String`, `updatedAt DateTime @updatedAt`),
para o `db push` não tentar apagá-lo. A leitura usa SQL cru e, se a tabela não existir, trata como "nunca aplicado".
Tabela vazia e nenhuma trilha no banco = **primeira configuração** (título diferente na janela).

**Quem grava as marcas**: o próprio comando que aplica, para que rodar à mão também conte.
- `npm run db:push` passa a ser `prisma db push && node scripts/atualizacao/marcar.mjs esquema`;
- `prisma/seed.ts` grava `conteudo` no fim (e só se terminar sem erro);
- `scripts/apply-indexes.mjs` grava `indices`; `scripts/setup-sql-sandbox.mjs` grava `sandbox`;
- `marcar.mjs` usa `pg` e o `DATABASE_URL` (do ambiente ou do `.env`, como os outros scripts leem).

O `seed.ts` passa também a limpar o cache do Redis no fim (`cacheDelPrefix("pw:")` ou equivalente; Redis fora do
ar não é erro). Hoje um seed manual deixa aulas antigas por até 5 minutos.

## 2. Aplicar: `scripts/atualizar.mjs`

Script sem dependências de `node_modules` no processo principal (ele pode reinstalá-las). Comandos:
- `node scripts/atualizar.mjs estado --json`: o resultado da detecção (para CLI e testes);
- `node scripts/atualizar.mjs aplicar [--puxar] [--simular]`: roda os passos; `--simular` só imprime o plano;
- `npm run atualizar` = `aplicar` (caminho manual, documentado no README).

Passos, nesta ordem, cada um só se for necessário:

| # | Passo | Comando | Servidor parado? |
|---|---|---|---|
| 0 | puxar (só com `--puxar`) | `git merge --ff-only @{u}` depois de reconferir as condições da seção 5 | não |
| 1 | banco | se não responde e o `DATABASE_URL` aponta para `localhost`/`127.0.0.1` e existe `docker-compose.yml`: `docker compose up -d --wait postgres redis`. Docker fora do ar: erro com a mensagem "Abra o Docker Desktop (ou Rancher Desktop) e tente de novo" | não |
| 2 | dependências | `npm ci --no-audit --no-fund` | **sim** |
| 3 | backup | antes de mudar o esquema (e só se o banco já tem tabelas): dump em `backups/pw-AAAAMMDD-HHMMSS.sql.gz` (zlib do node). Tente `docker compose exec -T postgres pg_dump ...` e, se não houver compose, `pg_dump` do PATH com o `DATABASE_URL`. Guarde os 5 mais recentes. Sem como fazer backup: pare com erro e explique (nunca seguir sem backup em silêncio) | não |
| 4 | esquema | `npx prisma db push --skip-generate` **sem** `--accept-data-loss`; se o Prisma recusar por perda de dados, pare e mostre a mensagem dele + onde está o backup; depois `marcar.mjs esquema` | não |
| 5 | cliente | `npx prisma generate` | **sim** (no Windows a DLL fica travada com o servidor rodando) |
| 6 | índices | `node scripts/apply-indexes.mjs` | não |
| 7 | sandbox | `node scripts/setup-sql-sandbox.mjs` | não |
| 8 | python | `node scripts/setup-python-runner.mjs` (falha = aviso, não erro) | não |
| 9 | conteúdo | `npx tsx prisma/seed.ts` (sem `--reset`, nunca) | não |

- Depois do passo 0 a detecção é refeita: o pull muda o que precisa rodar.
- Ao chegar ao primeiro passo que exige servidor parado, pede ao vigia (seção 3) para parar o Next, roda o que
  exige parada e pede para subir de novo logo depois do último desses passos. Os passos seguintes rodam com o
  servidor no ar.
- **Sem vigia** (servidor subiu com `next dev` direto, ou `npm start`) e com passo que exige parada: não roda nada;
  o estado devolve `precisaManual: true` e a janela mostra: parar o servidor (Ctrl+C), `npm run atualizar`, `npm run dev`.
- Trava: um arquivo em `.runner/atualizacao/trava.json` com pid e renovação periódica (copie o padrão de
  `lib/ambiente.ts`/`scripts/ambiente.mjs`). Segundo pedido com a trava viva → 409.
- Progresso em `.runner/atualizacao/estado.json` (gravação atômica: arquivo temporário + rename):
  `{ id, iniciadoEm, terminadoEm?, ok?, servidor: "rodando"|"parando"|"parado"|"subindo", passos: [{ id, titulo, estado: "pendente"|"rodando"|"ok"|"erro"|"aviso"|"pulado", detalhe?, log? }] }`
  com `log` = últimas ~40 linhas da saída do passo. Log completo em `.runner/atualizacao/ultima.log`.
- Programas e argumentos são fixos no script. Nada que vem do navegador vira argumento além de `puxar: boolean`.
- No Windows, `npm`/`npx` precisam de `shell: true` ou `npm.cmd`; siga o que `scripts/ambiente.mjs` já faz.
- Timeouts generosos por passo (npm ci 15 min, seed 10 min) e mensagem clara se estourar.

## 3. O vigia: `scripts/servidor.mjs`

`"dev": "node scripts/servidor.mjs dev"`, repassando argumentos extras. Só `node:*`.
- Sobe `node node_modules/next/dist/bin/next dev --turbopack ...` com `stdio: "inherit"` e
  `PW_VIGIA=1` no ambiente (é assim que o servidor sabe que pode pedir reinício).
- Controle por arquivo em `.runner/atualizacao/controle.json` (`{ pedido: "parar"|"subir", id }`), checado a cada
  500 ms; responde em `.runner/atualizacao/servidor.json` (`{ estado, pid, id }`).
- Parar mata a **árvore** de processos: no Windows `taskkill /PID <pid> /T /F`; no Unix, sobe o filho com
  `detached: true` e mata o grupo (`process.kill(-pid, "SIGTERM")`, depois SIGKILL se não sair em 5 s).
- Se o Next cair sozinho (sem pedido), o vigia sai com o mesmo código: nada de laço de reinício.
- Ctrl+C no terminal: encerra o filho e sai.
- Enquanto `node_modules/next` não existir (npm ci no meio), espera antes de subir.
- O `start` continua `next start` (produção). Lá, passo que exige parada vira `precisaManual`.

## 4. A janela (UI)

O gate roda **no `app/layout.tsx` antes de qualquer consulta ao banco** (hoje `ensureProfile`/`getGlobalStats`
quebram a página inteira quando o banco está fora ou o esquema mudou):
- `bloqueia` → o layout renderiza só `<TelaAtualizacao>` (sem AppShell e sem tocar no Prisma);
- senão → AppShell normal + `<AvisoAtualizacao>` (cliente) para o caso dispensável (conteúdo/índices/sandbox/python)
  e para a faixa de versão nova.

Visual, no estilo do resto da plataforma (escuro, mesmo roxo de destaque, fontes e raios do AppShell):
- fundo `fixed inset-0` esmaecido com blur; cartão centralizado; `role="dialog"`, `aria-modal`, foco preso
  no cartão, Esc não fecha quando bloqueia;
- títulos: "Atualização necessária" / "Primeira configuração" / "O banco não está respondendo";
- lista do que mudou em português simples ("O esquema do banco mudou", "Há conteúdo novo: aulas, exercícios ou
  problemas", "Dependências novas")… e o que vai rodar;
- botão **Atualizar agora**; no caso dispensável, também **Agora não** (some até o hash mudar; guardar no
  `sessionStorage`);
- durante a execução: lista de passos com ícone de estado, o atual com spinner, tempo decorrido;
  na fase de reinício, "Reiniciando a plataforma… a página volta sozinha" e o polling tolera falhas de rede;
- fim ok: "Pronto" e recarrega a página em 1,5 s; erro: passo que falhou, `detalhe`, o `log` num bloco rolável,
  **Tentar de novo** e o comando manual equivalente;
- `precisaManual`: mostra os três comandos em blocos copiáveis, sem botão de rodar.

Polling de `GET /api/atualizacao` a cada 1 s enquanto roda; parado, não faz polling (o layout já reavalia a cada
navegação). Se a pessoa recarregar no meio, a janela retoma pelo `estado.json`.

## 5. Versão nova no GitHub

- Só se houver `.git`, `git` no PATH e branch com upstream. Desligável com `PW_VERIFICAR_GITHUB=off`.
- `git fetch --quiet` no máximo a cada 6 h, **em segundo plano** (nunca segura uma requisição), timeout 20 s, falha
  silenciosa (offline). Momento da última checagem em `.runner/atualizacao/remoto.json`.
- Estado: `atras` (`git rev-list --count HEAD..@{u}`), `podeAvancar` = nenhum arquivo rastreado modificado
  (`git status --porcelain --untracked-files=no` vazio) **e** HEAD ancestral de `@{u}` (`git merge-base --is-ancestor`).
- Faixa no topo, dispensável por 24 h (`localStorage`): "Versão nova disponível (N commits)". Com `podeAvancar`,
  botão **Atualizar agora** → `aplicar --puxar`. Sem, explica o motivo (alterações locais / histórico divergente)
  e mostra `git pull` como comando, sem botão.
- Nunca `git pull` com merge, rebase, stash, reset ou checkout. Só fast-forward.

## 6. Rota e segurança

`app/api/atualizacao/route.ts`: `GET` devolve detecção + progresso; `POST {"acao":"aplicar","puxar":boolean}`
inicia o script destacado (como `iniciarInstalacao` em `lib/ambiente.ts`). Reaproveite `recusarOrigem` e
`recusarPost` de `lib/ambiente.ts` (mova para um módulo comum se ficar mais limpo): host local, Origin igual ao
host, JSON, corpo pequeno, schema zod estrito.

Tudo desligado (sem gate, sem faixa, rota 403) quando `VERCEL` existir, `CODE_RUNNER=off` ou `PW_ATUALIZACAO=off`.

## 7. Documentação

README: em "Como rodar", dizer que depois de um `git pull` basta abrir a plataforma (ou `npm run atualizar`);
explicar a janela, o backup em `backups/`, o vigia do `npm run dev` e as variáveis de desligar. `.gitignore`:
`backups/`. `.env.example`: as duas variáveis novas, comentadas.

## 8. Testes

`npm run test:atualizacao` (`node --test`), sem tocar no banco real nem no servidor da porta 3000:
- hash: `\r\n` e `\n` dão o mesmo valor; ordem de arquivos estável; mudar um arquivo muda o hash;
- dependências: versão instalada diferente da do lock é detectada (pasta temporária falsa);
- cliente desatualizado e `AppMeta` ausente → bloqueia; só conteúdo → não bloqueia;
- planejamento: dado um resultado de detecção, os passos e as paradas do servidor saem na ordem certa
  (exponha a função de plano para testar sem executar nada); sem vigia + passo que exige parada → `precisaManual`;
- git: parsing e decisão de `podeAvancar` com um repositório temporário (`git init` em pasta temporária, dois
  commits, upstream local) — inclusive árvore suja e histórico divergente;
- vigia: com um processo filho falso (um script node que abre uma porta), parar mata a árvore e subir volta.
  Permita trocar o comando do filho **só** pelos testes (função exportada), não por variável de ambiente.
- rota: origem estranha → 403; corpo inválido → 400; desligado → 403.
