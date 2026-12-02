# Lote A: botão "Configurar ambiente" da trilha

Pedido do usuário (02/12/2026): quem baixar o projeto prepara tudo o que a trilha precisa por **um botão no início da
trilha**, sem caçar instalador. O que é pesado e só serve a um laboratório fica separado e opcional.

## Componentes

| Passo | O que instala | Grupo | Necessário para |
|---|---|---|---|
| `python` | venv `.runner/py` (`runner:python`) | essencial | exercícios |
| `ollama` | o programa Ollama | essencial | laboratórios |
| `modelos` | modelo de chat e de embeddings padrão | essencial | laboratórios |
| `quantizacao` | `qwen3.5:4b-q8_0` | opcional | `benchmark-quantizacao` |
| `treino` | venv `.runner/treino` com torch (CUDA) e afins | opcional | `qlora-tarefa-estreita` |

- O botão principal, **Configurar ambiente**, executa só os essenciais que faltam, em ordem. Cada opcional tem o
  próprio botão, com tamanho e para que serve.
- O `npm run setup` não muda. Quem prefere o terminal usa `npm run ambiente` (estado), `npm run ambiente -- instalar`
  (essenciais), `npm run ambiente -- instalar treino` e `npm run ambiente -- remover treino`.
- **Nada começa sem clique**. Antes de instalar, a tela mostra a lista do que será feito, o tamanho de cada download,
  o espaço livre em disco e os links das licenças (Ollama e modelos), e pede confirmação.

## Motor: `scripts/ambiente.mjs`

Fonte única da lógica; a tela e o terminal chamam o mesmo script.

- `estado --json`: por passo `{ id, estado: "pronto"|"faltando"|"indisponivel"|"parado", detalhe, tamanhoMB }`. Só
  lê: não instala nem inicia nada, responde em poucos segundos mesmo com o Ollama parado.
- `instalar <passos...>`: idempotente, pula o que está pronto, e grava o progresso em
  `.runner/ambiente/estado.json` (passo atual, porcentagem quando houver, últimas linhas, erro, pid). Escrita atômica.
- Uma instalação por vez (trava com pid; trava de processo morto é descartada). Cancelar encerra a árvore de
  processos e deixa a retomada segura: o Ollama continua downloads parciais; um venv incompleto, sem carimbo, é
  refeito.
- `ollama`: se já existe, não mexe. Windows: `winget install --id Ollama.Ollama -e` (confere hash). macOS: `brew install
  ollama` se houver Homebrew. Linux, ou sem gerenciador: **não** executa script baixado nem pede senha de
  administrador; devolve `indisponivel` com o link e o comando oficiais para a pessoa rodar, e um botão de
  "verificar de novo". Instalado mas parado: inicia o servidor. Com `OLLAMA_URL` remoto, só confere.
- `modelos`: `POST /api/pull` em stream, com porcentagem. Respeita `OLLAMA_MODEL` e `OLLAMA_EMBED_MODEL`.
- `treino`: precisa de GPU NVIDIA com ao menos 6 GB (`nvidia-smi`); senão `indisponivel`, com o motivo. Versões fixas em
  `runner/treino/requirements.txt`, índice oficial do PyTorch, conferência final de `torch.cuda.is_available()`.
- Espaço em disco conferido antes de cada passo (tamanho + folga de 2 GB).
- Padrões de modelo lidos de um lugar só, sem uma terceira cópia.

## Rota e segurança: `app/api/ambiente/route.ts`

`GET` devolve estado + progresso; `POST { acao: "instalar"|"cancelar"|"remover", passos }`.

Uma página qualquer aberta no navegador não pode disparar instalação na máquina:

- passos e ações por lista fixa (zod); nenhum texto do navegador vira argumento, caminho, URL ou nome de modelo;
- `POST` exige `Content-Type: application/json`, `Host` local (`localhost`, `127.0.0.1`, `[::1]`) e `Origin` igual ao
  host; `Origin` ausente é recusado;
- desligado (403, e o painel some) com `CODE_RUNNER=off` ou quando roda hospedado (`VERCEL`);
- `spawn` sem shell, com `process.execPath` e o script do repositório. A instalação sobrevive à navegação na tela.

## Tela

No topo da página da trilha, antes da ementa, só em trilhas com `ambiente: true` no `track.json` (campo novo, opcional):

- **Falta algo essencial:** painel com a frase do que falta, lista curta dos passos com estado e tamanho, e o botão
  **Configurar ambiente**. Deixa claro que as aulas já podem ser lidas e quais partes dependem de quê.
- **Instalando:** passo atual, barra de progresso, últimas linhas recolhidas, botão cancelar. Recarregar a página ou
  navegar e voltar mostra o mesmo progresso (consulta a cada 1–2 s só enquanto há instalação).
- **Tudo pronto:** uma linha discreta "Ambiente pronto", que abre os detalhes e os opcionais.
- **Erro:** mensagem em português com o que fazer e "Tentar de novo".
- Na página do laboratório, o que faltar para **aquele** laboratório aparece com link para o painel.
- A página da trilha não espera a checagem para renderizar: o estado carrega no cliente.
- Visual e componentes existentes; teclado, `aria-live` no progresso, 390 px sem rolagem horizontal.

## Aceite

1. Com tudo pronto, o `estado` confirma e `instalar` é no-op.
2. Simulação de cada estado (faltando, instalando, erro, indisponível, parado) por variável de teste que só o script lê, sem
   desinstalar nada da máquina de quem desenvolve.
3. `POST` com `Origin` de outro site, sem `Origin`, com `Host` externo, com passo fora da lista ou com outro
   `Content-Type` é recusado, com teste.
4. Cancelar no meio de um passo simulado encerra os processos e permite recomeçar.
5. `typecheck`, `validate:content`, `seed` e `lab:selftest` verdes; capturas dos estados em desktop e 390 px.
6. README do projeto com uma seção curta: o botão, os comandos e os tamanhos.
