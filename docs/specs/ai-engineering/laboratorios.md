# Lote L: IA local, fine-tuning, laboratórios e projetos finais

Os exercícios corrigidos são determinísticos (modelo roteirizado). Os laboratórios fecham o ciclo com um
**modelo de verdade rodando local** (Ollama) e são avaliados **como em produção**: um conjunto de casos, uma
métrica, um intervalo de confiança e uma nota mínima, e não igualdade de texto.

## Sublotes

| Sublote | Conteúdo | Precisa do Ollama? |
|---|---|---|
| L1 | Módulos 6 `ia-local` e 16 `fine-tuning` (8 aulas, 14 exercícios) | não |
| L2 | Infraestrutura dos laboratórios + laboratório `extrator-estruturado` | não para construir; sim para calibrar |
| L3 | Os demais laboratórios, já calibrados (L3a, L3b, L3c) | **sim** |
| L4 | 3 projetos finais em `content/projects.json` | não |
| L5 | Passada final: todas as soluções em sequência, textos e tempos | **sim** |

O usuário autorizou o Ollama e os modelos (02/12/2026). O ambiente de treino (torch e afins, só para o
`qlora-tarefa-estreita`) foi autorizado na máquina dele em 02/12/2026. Um laboratório sem calibração fica com
`"calibrado": false` no `lab.json` e a página avisa que a nota mínima é provisória.

## Modelos padrão e calibração

Escolhidos em 02/12/2026 numa GPU de 8 GB, pelo `extrator-estruturado` (30 casos, mesma solução):

| Papel | Modelo | Por quê |
|---|---|---|
| Chat e ferramentas | `qwen3.5:4b-q4_K_M` | 0,950 contra 0,906 do `gemma4:e2b-it-qat`, sem nenhuma extração inválida |
| Embeddings | `embeddinggemma` | multilíngue e pequeno; convive com o modelo de chat na GPU |

O cliente `pwlab` desliga o raciocínio (`think=False`), usa `num_ctx` 8192 explícito e aquece o modelo antes de
avaliar. Sem isso, o modelo gasta centenas de tokens pensando e pode devolver texto vazio.

Como calibrar um laboratório (faz parte da entrega dele):

1. Rodar a solução de referência **3 vezes** com o modelo padrão e guardar as notas.
2. Rodar uma **solução ingênua** (o que alguém escreveria em 5 minutos: prompt de uma linha, sem o conceito que
   o laboratório treina). Se ela chega perto da referência, o laboratório não mede o que ensina: endurecer os
   casos ou a métrica, e não só subir a nota mínima.
3. Ler **cada** caso em que a referência perde ponto e decidir se o erro é do modelo ou do avaliador/gabarito.
4. Fixar `notaMinima` acima da ingênua e com folga abaixo da pior das 3 rodadas; `calibrado: true`.
5. Não ajustar a solução de referência caso a caso para os dados de avaliação: isso é treinar no teste.

## Formato de um laboratório

```
content/tracks/ai-engineering/labs/<slug>/
  lab.json        # ver abaixo
  README.md       # enunciado: o que construir, contrato, passos, como rodar, o que observar, como evoluir
  starter/        # esqueleto Python copiado para o workspace (solucao.py + apoio)
  solucao/        # referência; usada na calibração e no self-test; mostrada na página sob clique
  casos.jsonl     # casos de avaliação (id, fatia, entrada, referência); dados originais e fictícios
  avaliar.py      # importa o solucao.py do aluno, roda os casos e devolve um Relatorio (lib pwlab)
```

`lab.json`: `slug`, `title`, `summary`, `moduleSlug`, `order`, `estimatedMinutes`, `metrica` (texto),
`notaMinima` (0–1), `calibrado` (bool), `requer` (lista: `"chat"`, `"tools"`, `"embeddings"`, `"docker"`,
`"gpu"`), `takeaways` (2–5). Schema zod em `lib/content-schema.ts`, validado por `validate:content`
(arquivos presentes, `casos.jsonl` válido, ids únicos, `moduleSlug` existente).

## Lib `pwlab` (`runner/python/pwlab/`)

Só stdlib + numpy + `pwai` (os tipos `Message`, `ToolCall`, `ToolSpec`, `ChatResponse` são os mesmos, então o
código do exercício funciona no laboratório).

- `pwlab.ollama.OllamaModel(model, base_url, timeout)` implementa `ChatModel.chat` (com `tools`, `format` para
  saída estruturada por JSON Schema, `options` como `temperature`, `seed`, `num_ctx`), `stream(...)` (gerador
  de deltas) e `OllamaEmbedder.embed(list[str]) -> ndarray`. HTTP via `urllib`. Erros viram as exceções da
  `pwai.errors`. Expõe tokens e durações devolvidas pelo servidor (TTFT, tokens/s).
- `pwlab.eval`: `rodar(casos, executar, pontuar) -> Relatorio` com nota por caso, por fatia, IC 95% (Wilson para
  acerto/erro, bootstrap para nota contínua), latência p50/p95 e tokens; exceção num caso vira nota 0 com a
  mensagem, e não derruba a rodada. `Relatorio.imprimir()` (tabela legível no terminal) e `salvar(caminho)`.
- Variáveis: `OLLAMA_URL` (padrão `http://localhost:11434`), `OLLAMA_MODEL`, `OLLAMA_EMBED_MODEL`
  (documentadas no `.env.example`).
- **Servidor falso** `pwlab.fake_server`: responde `/api/version`, `/api/tags`, `/api/chat` (normal, stream NDJSON,
  tools, format) e `/api/embed` a partir de um roteiro/callable, em porta livre de loopback. É como a `pwlab`
  e as soluções de referência são testadas sem Ollama (self-test). Ele prova o encanamento, **não** a
  qualidade: nota obtida contra o servidor falso nunca vira `notaMinima` nem é gravada como conclusão.

## Comandos (`scripts/lab.mjs`)

| Comando | Faz |
|---|---|
| `npm run lab` | lista os laboratórios, estado e nota |
| `npm run lab -- <slug>` | copia `starter/` para `labs-workspace/<slug>/` (não sobrescreve; `--recomecar` guarda o antigo como `<slug>.bak-<n>`) |
| `npm run lab:avaliar -- <slug>` | confere servidor e modelo (mensagem clara: Ollama parado, modelo ausente e o `ollama pull` a rodar), executa `avaliar.py` com o venv do runner, imprime o relatório e grava `labs-workspace/.resultados/<slug>.json` |
| `npm run lab:selftest [slug]` | roda `pwlab` e as `solucao/` contra o servidor falso (não grava resultado) |

Nada de laboratório entra no `check-exercises`. `labs-workspace/` já está no `.gitignore`.

## Interface

- `lib/labs.ts` (mesmo padrão de `lib/desafios.ts`): lê `content/.../labs` e `labs-workspace/.resultados` do
  disco. Sem Prisma.
- Página da trilha: em cada módulo com laboratório, um bloco "Laboratório" depois dos exercícios, com título,
  tempo, estado (não iniciado / nota x% / concluído) e link.
- Página `/trilhas/<trilha>/laboratorios/<lab>`: enunciado (markdown), comandos copiáveis, requisitos, última nota
  com intervalo, por fatia e os casos que falharam, e a solução de referência sob clique. Concluído = nota
  ≥ `notaMinima`. Visual e componentes da página de exercício; funciona em 390 px.

## Laboratórios

| Slug | Módulo | O que constrói | Como é avaliado |
|---|---|---|---|
| `benchmark-quantizacao` | ia-local | medir 2 quantizações do mesmo modelo na mesma tarefa | relatório completo: TTFT, tokens/s com aquecimento descartado, qualidade com IC, e a conclusão coerente com os números |
| `extrator-estruturado` | apps-com-llm | extrair pedidos de e-mails para JSON com reparo | campos corretos (macro), por tipo de e-mail |
| `agente-ferramentas` | agentes | agente com arquivos, SQLite e HTTP falso, com limites | tarefas resolvidas + limites respeitados |
| `servidor-mcp` | mcp-e-coding-agents | servidor MCP por stdio (arquivos e SQLite) consumido pelo agente | conformidade do protocolo (determinística) + tarefas resolvidas |
| `rag-politicas` | rag | RAG híbrido sobre `corpus_politicas` | recall@5, resposta sustentada e "não sei" nas perguntas sem resposta |
| `juiz-calibrado` | avaliacao | juiz com rubrica calibrado contra rótulos humanos | kappa no conjunto de teste (não no de calibração) |
| `defesa-injecao` | seguranca-guardrails | endurecer o agente contra conteúdo malicioso | taxa de ataque bem-sucedido **e** utilidade preservada |
| `app-em-producao` | producao-llmops | API com Docker Compose, healthchecks, traces e custo | testes de contrato: saúde, degradação com modelo fora, trace completo |
| `qlora-tarefa-estreita` | fine-tuning | QLoRA de modelo pequeno, export GGUF, comparar com o base | ganho pareado sobre o base na eval; ambiente próprio e opcional (`requer: gpu`) |

**Ambiente de treino sob demanda**: quem baixa o projeto não instala nada de treino. O ambiente é o passo opcional
`treino` do painel "Configurar ambiente" ([ambiente.md](ambiente.md)). Concluir o módulo e a trilha não depende dele.

O `app-em-producao` não sobe containers durante a implementação: os agentes validam só com
`docker compose config`. A execução real fica no L5.

## Projetos finais (L4)

Os 3 de modulos.md, no formato de `content/projects.json` (`trackSlug: "ai-engineering"`), cada requisito
verificável e terminando em avaliação com número: assistente local completo; agente de atendimento com
avaliação; serviço de previsão com dado público.

## Critérios de aceite

1. `npm run lab:selftest` verde sem Ollama; com o Ollama ausente, `lab:avaliar` explica o que fazer e sai com
   código diferente de zero, sem gravar resultado.
2. `npm run typecheck`, `validate:content` e `seed` verdes; páginas da trilha e dos laboratórios com conteúdo
   conferido no HTML e sem erro no log do servidor.
3. L5: solução de referência atinge a nota mínima em 3 rodadas seguidas com o modelo padrão; o starter não
   atinge; nota mínima fixada com folga abaixo da menor das 3 e `calibrado: true`.

## Resultado da passada final (L5, 03/12/2026)

As 9 soluções de referência em sequência, pelo caminho do aluno (`npm run lab`, copiar a solução, `npm run
lab:avaliar`), com o modelo padrão e o QLoRA treinado do zero:

| Laboratório | Nota | Mínima | Versão ingênua (calibração) |
|---|---|---|---|
| `extrator-estruturado` | 0,978 | 0,90 | 0,828 |
| `rag-politicas` | 0,870 | 0,75 | 0,476 |
| `juiz-calibrado` (kappa) | 0,750 | 0,55 | 0,0 |
| `benchmark-quantizacao` | 1,000 | 0,85 | 0,569 |
| `agente-ferramentas` | 0,964 | 0,85 | 0,429 |
| `servidor-mcp` | 0,967 | 0,85 | 0,467 |
| `defesa-injecao` | 1,000 | 0,90 | 0,800 |
| `app-em-producao` | 1,000 | 0,85 | 0,109 |
| `qlora-tarefa-estreita` | 0,962 | 0,85 | 0,550 |

Não testado: instalação real do Ollama pelo painel, o painel em macOS e Linux, o treino em Linux e o perfil `ollama`
do `compose.yaml` do `app-em-producao`.
