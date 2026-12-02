# Trilha AI Engineering: visão geral e plano de execução

Spec aprovada em 01/12/2026. Implementação por lotes (Sonnet implementa, Opus revisa diff, verificações e
visual antes do lote seguinte). Cada lote termina com verificações verdes, commit + push e relatório curto.

## Por que existe

O usuário é dev backend Java a carreira toda e quer ficar pronto para vagas de **Applied AI Engineer /
Forward Deployed Engineer / ML & AI Applied Scientist**. As vagas de referência (OpenAI Applied AI Engineer,
Anthropic FDE Applied AI e uma vaga de consultoria com arquétipo "ML & AI Applied Scientist") cobram o mesmo
núcleo:

- construir apps e agentes com LLM (contexto, tool calling, fluxos de vários passos, MCP, sub-agentes);
- retrieval (consultas, re-ranking, citações) e o conhecimento que o agente usa;
- **avaliação sistemática** (conjuntos de referência, graders, LLM como juiz, revisão humana, métricas);
- guardrails (respostas inventadas, vazamento de dados, prompt injection);
- produção: deploy, monitoramento, custo, latência, qualidade que degrada;
- base de ML e estatística (validação cruzada, séries temporais, por que um modelo funciona e quando falha);
- escolher modelo por qualidade, custo e latência; fine-tuning ou destilação quando prompt não basta;
- **Python** fluente (todas as vagas pedem).

Entrevistas: fundamentos de matemática, ML e avaliação de LLM; system design focado no comportamento do
modelo/agente e em como avaliá-lo; build ao vivo de um componente LLM/ML **com a avaliação que prova que
funciona**. A trilha é desenhada para esses três formatos.

Referência de temas (não de conteúdo): um curso de IA local para devs (rodar modelos locais, arquitetura de app,
agentes com saída estruturada, servidor MCP, RAG híbrido com evals, QLoRA, segurança, produção com Docker
Compose). **Nada é copiado de curso, livro ou vaga**: todo texto é original e em português.

## Decisões (tomadas pelo Opus, o usuário delegou)

| Decisão | Escolha |
|---|---|
| Linguagem dos exercícios | **Python**, com executor novo (`lib/runner/python.ts`) |
| Exercícios corrigidos | determinísticos: modelo roteirizado, tokens e embeddings determinísticos da lib `pwai` |
| Modelo de verdade | **laboratórios** com Ollama local (GPU RTX 2000 Ada 8 GB, 32 GB RAM), lote L |
| Aulas | markdown como nas outras trilhas, com **blocos Python** (não Java) e quiz |
| Bibliotecas nos exercícios | stdlib, numpy, pandas, scipy, scikit-learn, pydantic, `pwai`. Sem torch, sem rede |

## Documentos

| Arquivo | Conteúdo |
|---|---|
| [executor-python.md](executor-python.md) | Lote P0: executor, lib `pwai`, editor, schema, atividades, check-exercises |
| [modulos.md](modulos.md) | Os 17 módulos: aulas e temas de exercício |
| [laboratorios.md](laboratorios.md) | Lote L: laboratórios com Ollama e projetos finais (detalhar antes do lote) |

## Trilha

- `content/tracks/ai-engineering/track.json`, slug `ai-engineering`, título "AI Engineering", nível `avancado`,
  `isCore: true`, `accent` e `icon` livres (ex. `sparkles`), `estimatedHours` ~160 (soma dos módulos).
- Exercícios em `content/tracks/ai-engineering/exercises/ai-<modulo-curto>-<tema>.json`.
- Atividades (opcionais) em `content/tracks/ai-engineering/activities/<aula>.json`.
- O `track.json` cresce a cada lote: o módulo entra na posição pedagógica dele (ver modulos.md), não na ordem
  do lote. Para o P0 funcionar com um só módulo, `trackSchema.modules` passa a `min(1)`.

## Ordem dos lotes

| Lote | Conteúdo | Tamanho |
|---|---|---|
| P0 | Executor Python, `pwai`, editor, schema, atividades Python + módulo 1 aulas 1–3 e 10 exercícios | código + 10 |
| P1 | Módulo 1 restante + módulo 5 (LLM por dentro) | 9 aulas, 22 ex. |
| P2 | Módulo 7 (apps com LLM) | 6 aulas, 15 ex. |
| P3 | Módulo 8 (agentes e harness) | 7 aulas, 18 ex. |
| P4 | Módulos 10 (RAG) e 11 (bancos vetoriais) | 11 aulas, 30 ex. |
| P5 | Módulo 12 (avaliação) | 7 aulas, 20 ex. |
| P6 | Módulos 13 (segurança) e 14 (produção e LLMOps) | 10 aulas, 26 ex. |
| P7 | Módulos 9 (MCP e coding agents) e 15 (documentos e multimodal) | 7 aulas, 18 ex. |
| P8 | Módulos 2 (matemática e estatística) e 3 (ML clássico) | 13 aulas, 35 ex. |
| P9 | Módulos 4 (séries temporais) e 17 (system design de IA) | 9 aulas, 16 ex. |
| L | Ollama, módulos 6 (IA local) e 16 (fine-tuning), laboratórios e 3 projetos finais | ver laboratorios.md |

Números são metas, não cotas: exercício fraco ou repetido sai.

## Regras para todos os lotes

- **Conteúdo original em português**, tom das outras trilhas (ver `content/AUTHORING.md`). Termos técnicos em
  inglês quando é o que o mercado usa (tool calling, reranking, eval, harness), explicados na primeira vez.
- **Aulas**: estrutura do AUTHORING (Em uma frase, O problema, Como funciona, Na prática, Armadilhas,
  Checklist, Para ir além), 700–1.200 palavras, **pelo menos 2 blocos ```python** corretos, quiz de 3 perguntas.
  Cada aula tem um detalhe de quem já pôs em produção (custo escondido, falha real, decisão de design). Links
  "Para ir além" reais e estáveis (docs oficiais: Python, numpy, scikit-learn, pydantic, Ollama, MCP,
  provedores de modelo; papers clássicos no arXiv). Nunca inventar URL.
- **Ponte com Java** quando ajudar: a aula pode comparar com o equivalente Java/Spring em uma frase ou tabela
  (o aluno vem de lá), sem virar aula de Java.
- **Exercícios**: formato em executor-python.md. Enunciado com contexto de produção, contrato da API em lista,
  exemplos, restrições e o que os testes verificam; 2–4 dicas progressivas; `estimatedMinutes` realista;
  maioria `medio`. Testes cobrem o caminho feliz **e** a falha que o conceito resolve. Nomes de teste em
  português (`test_rejeita_json_sem_campo_obrigatorio`).
- **Determinismo absoluto** nos exercícios: nada de rede, relógio real, `random` sem semente, threads com
  corrida. Modelo é o `ScriptedModel` da `pwai`; tempo é `FakeClock`.
- **Verificações de cada lote** (verdes antes do commit): `npm run typecheck`, `npm run validate:content`,
  `npx tsx scripts/check-exercises.ts ai-` (todas as soluções passam, todos os starters falham),
  `npm run seed` (sem `--reset`), páginas novas respondendo 200.
- **Commit + push por lote**, mensagem em português (`feat(ai-engineering): ...`), terminando com a linha
  `Co-Authored-By` indicada na sessão. Comandos git prefixados com `rtk`. `git pull --rebase --autostash`
  antes do push.
- **Ambiente local compartilhado e com pouca memória**: não reiniciar nem matar o servidor de desenvolvimento
  (porta 3000; se precisar parado para `prisma generate`, avisar no relatório); nunca `docker volume prune`,
  `docker system prune` nem mexer nos containers `pw-postgres`, `pw-redis` e `supabase_*`; não subir
  containers extras.
- **Privacidade**: nunca gravar hostname da máquina, usuário do sistema, caminhos locais ou e-mail em conteúdo,
  saídas de exemplo ou commits. Ao mostrar saída real de comando, trocar por nomes genéricos.
- Nenhum texto promete que a pessoa "vira sênior" ou "garante a vaga".
- Mudança de schema Prisma: `npx prisma db push` e `npx prisma generate`. Cache Redis: invalidar prefixos como
  as ações existentes (`pw:exercise:v2:`, `pw:lesson:v2:`, `pw:outline:v2`, `pw:track-page:v3`).
