# Lote L: laboratórios com modelo de verdade (esboço; detalhar antes do lote)

Os exercícios corrigidos são determinísticos (modelo roteirizado). Os laboratórios fecham o ciclo com um
**modelo de verdade rodando local** (Ollama na GPU do usuário: RTX 2000 Ada 8 GB, 32 GB RAM; modelos de 3–8 B
quantizados) e são avaliados **como em produção**: por um conjunto de casos e uma nota mínima, não por
igualdade de texto.

## Pré-requisito

- Ollama instalado pelo usuário (o lote L começa pedindo confirmação; não instalar sem ok). Variáveis
  `OLLAMA_URL` (padrão `http://localhost:11434`) e `OLLAMA_MODEL` (padrão a definir no lote, ex. um modelo
  instruct de 3–8 B em Q4) no `.env.example`.
- Nada de laboratório roda no `check-exercises` nem no CI: dependem de GPU e são não determinísticos.

## Formato (proposta a confirmar no lote)

```
content/tracks/ai-engineering/labs/<slug>/
  lab.json        # título, módulo, aula onde aparece, nota mínima, tempo estimado
  README.md       # enunciado: o que construir, passos, como rodar
  starter/        # esqueleto Python que o aluno copia para o workspace
  casos.jsonl     # casos de avaliação (entrada, referência, critérios)
  avaliar.py      # roda o código do aluno contra o modelo local e dá a nota
```

- `npm run lab -- <slug>` copia o starter para `labs-workspace/<slug>/` (gitignored), uma vez.
- `npm run lab:avaliar -- <slug>` roda `avaliar.py` com o venv do runner, imprime a tabela por caso e a nota
  com intervalo de confiança, e grava o resultado para a plataforma marcar o laboratório como concluído
  (mecanismo a definir: endpoint local ou arquivo lido pela página).

## Laboratórios previstos

| Módulo | Laboratório |
|---|---|
| ia-local | Benchmark de 2 quantizações do mesmo modelo na mesma tarefa (tokens/s, TTFT, qualidade) |
| apps-com-llm | Extrator com saída estruturada e reparo; nota = % de JSON válido e campos corretos |
| agentes | Agente com 3 ferramentas locais (arquivos, SQLite, HTTP falso) e limites do harness |
| mcp-e-coding-agents | Servidor MCP real (stdio) consumido por um cliente; tools de arquivos e SQLite |
| rag | RAG híbrido sobre o corpus de políticas; nota = recall@5 + groundedness |
| avaliacao | Juiz local calibrado contra rótulos humanos (kappa mínimo) |
| seguranca-guardrails | Suíte de injeção contra o agente do lab de agentes; taxa de ataque máxima |
| producao-llmops | Docker Compose (app + Ollama + healthchecks) com traces e custo por requisição |
| fine-tuning | QLoRA de um modelo pequeno (1–3 B) numa tarefa estreita e exportação GGUF para o Ollama; comparar com o base na eval |

Projetos finais: ver o fim de modulos.md.
