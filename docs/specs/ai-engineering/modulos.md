# Módulos da trilha AI Engineering

Ordem pedagógica no `track.json` = ordem desta lista. Cada módulo: slug, aulas (título de trabalho; o
implementador pode ajustar o título, não o escopo) e temas de exercício (um tema = um exercício, salvo
indicação). Prefixo de slug dos exercícios entre parênteses.

Público: dev backend Java experiente, iniciante em Python e em IA. Ritmo: rápido no que ele já sabe
(engenharia, testes, produção), cuidadoso no que é novo (estatística, ML, comportamento de modelo).

---

## 1. `python-para-java` — Python para quem vem do Java (`ai-py-`) · 6 aulas · 20 exercícios

Aulas:
1. O modelo mental do Python para quem pensa em Java (tipagem dinâmica, tudo é objeto, nomes vs variáveis, mutabilidade, `None`, truthiness, igualdade `==` vs `is`)
2. Coleções e compreensões (list/dict/set/tuple, slicing, comprehensions, `enumerate`, `zip`, `sorted` com `key`, `collections`)
3. Funções, módulos e erros (args/kwargs, defaults mutáveis, closures, decorators, exceções, context managers)
4. Tipos e dados estruturados (type hints, `dataclass`, `Enum`, `Protocol`, pydantic v2 para validar entrada)
5. Iteradores, geradores e async (generators, `yield`, streaming, `asyncio` básico, `gather` e timeout)
6. pytest e numpy em 1 hora (fixtures, parametrize, `approx`; arrays, broadcasting, vetorização vs laço)

Exercícios: agrupar e contar com `Counter`/`defaultdict`; parse de log com regex e comprehension; janela
deslizante com `deque`; ordenar registros por várias chaves; armadilha do default mutável (corrigir função);
decorator de retry com contagem; decorator de cache com TTL usando `FakeClock`; context manager que mede e
garante limpeza; dataclass imutável com validação (`__post_init__`); modelo pydantic com validação e erros
legíveis; `Protocol` para trocar implementação (repositório em memória); `Enum` com máquina de estados;
gerador que pagina uma API falsa; gerador que agrupa em lotes (`batched`); parser de stream SSE (linhas
`data:` -> eventos) com gerador; `asyncio.gather` com limite de concorrência (semáforo) sobre funções falsas;
numpy: normalizar matriz por linha (L2) sem laço; numpy: top-k por linha com `argpartition`; pandas:
agrupar e pivotar pedidos; escrever os testes pytest de uma função dada (o exercício verifica os testes do
aluno contra implementações certas e quebradas — "mutation testing" didático).

## 2. `matematica-estatistica` — Matemática e estatística aplicada (`ai-mat-`) · 6 aulas · 15 exercícios

Aulas:
1. Vetores, produto escalar, normas e similaridade (o que é um embedding geometricamente)
2. Matrizes e o que uma camada linear faz (multiplicação, projeção, softmax, estabilidade numérica)
3. Probabilidade para quem decide (condicional, Bayes, base rate, distribuições que aparecem: Bernoulli, binomial, Poisson, normal)
4. Estimação e incerteza (média, variância, intervalo de confiança, bootstrap)
5. Testes de hipótese e A/B (p-valor sem mito, poder, tamanho de amostra, múltiplas comparações)
6. Otimização: gradiente descendente na mão (função de perda, taxa de aprendizado, convergência)

Exercícios: similaridade de cosseno e distância euclidiana vetorizadas (e quando dão ranking diferente);
softmax numericamente estável e log-sum-exp; temperatura aplicada a logits; Bayes: teste com falso positivo
(base rate); intervalo de confiança por bootstrap com semente; IC de proporção (Wilson) vs normal; teste A/B
de duas proporções (z) com decisão; tamanho de amostra para detectar diferença mínima; correção de
Bonferroni/Holm; teste pareado por permutação (comparar dois modelos nos mesmos casos); gradiente descendente
para regressão linear; gradiente com mini-batch e early stopping; PCA via SVD (variância explicada);
correlação vs causalidade: detectar Simpson em dados agregados; média, mediana e percentis robustos com
outliers.

## 3. `ml-classico` — ML clássico de ponta a ponta (`ai-ml-`) · 7 aulas · 20 exercícios

Aulas:
1. Enquadrar o problema antes do modelo (objetivo, restrição, métrica que importa, baseline, quando ML não é a resposta)
2. Dados: limpeza, features, vazamento de dados (leakage) e split correto (temporal, por grupo)
3. Regressão linear e logística por dentro (perda, regularização L1/L2, interpretação)
4. Árvores, random forest e gradient boosting (por que ganham em dados tabulares)
5. Validação cruzada e seleção de modelo (k-fold, estratificado, por grupo, nested; overfitting de validação)
6. Métricas de classificação e regressão (precisão, recall, F1, ROC-AUC, PR-AUC, calibração, MAE/RMSE, custo do erro)
7. Desbalanceamento, limiar de decisão e explicação (pesos, reamostragem, escolher limiar por custo, importância por permutação)

Exercícios: detectar vazamento num pipeline dado (corrigir para ajustar o scaler só no treino); split por
grupo (cliente não aparece em treino e teste); split temporal; regressão logística com gradiente na mão
(comparar com sklearn); regularização: curva de validação e escolha de alfa; k-fold estratificado na mão;
`Pipeline` + `ColumnTransformer` com numéricas e categóricas; matriz de confusão e métricas na mão;
ROC-AUC na mão (rank) e conferência com sklearn; escolher limiar que minimiza custo esperado; calibração
(reliability bins, Brier) e Platt; métricas de regressão e por que MAPE engana perto de zero; baseline
ingênuo que o modelo precisa vencer; importância por permutação; gradient boosting com early stopping;
busca de hiperparâmetros com validação cruzada sem tocar no teste; scoring de crédito ponta a ponta
(do CSV à métrica de negócio); detecção de drift de feature (PSI); detectar overfitting pelo gap
treino/validação; erro de "data snooping" — conjunto de teste usado na escolha (corrigir o protocolo).

## 4. `series-temporais` — Séries temporais, previsão e otimização (`ai-ts-`) · 4 aulas · 10 exercícios

Aulas:
1. Séries temporais: tendência, sazonalidade, autocorrelação e baselines que são difíceis de bater
2. Previsão: suavização exponencial, features de lag e modelos tabulares para séries
3. Backtesting honesto (origem móvel, horizonte, MASE/sMAPE, intervalos de previsão)
4. Da previsão à decisão: otimização (estoque, alocação, programação linear com scipy)

Exercícios: baselines ingênuo e sazonal ingênuo; suavização exponencial simples e Holt; features de lag e
janela sem vazamento; backtesting com origem móvel; MASE e sMAPE; intervalo de previsão por resíduos
empíricos; detecção de anomalia em série com sazonalidade; previsão de demanda com gradient boosting e
features de calendário; estoque: ponto de pedido com previsão e nível de serviço; alocação com
`scipy.optimize.linprog`.

## 5. `llm-por-dentro` — Como um LLM funciona (`ai-llm-`) · 6 aulas · 12 exercícios

Aulas:
1. Tokens: BPE, por que contar tokens importa (custo, limite de contexto, idiomas)
2. Embeddings e atenção na intuição certa (o que é um transformer sem matemática desnecessária)
3. Gerando texto: logits, temperatura, top-k, top-p, sementes e por que a saída varia
4. Janela de contexto, KV cache, prefill vs decode, latência (TTFT e tokens/s)
5. Família de modelos: base vs instruct, raciocínio, tamanhos, quantização (Q4/Q5/Q8) e o que se perde
6. Custo e escolha de modelo (preço por token, cache de prompt, batch, quando um modelo menor basta)

Exercícios: BPE de brinquedo (treinar merges e tokenizar); contar tokens de uma conversa e cortar histórico
para caber no orçamento (mantendo system e última pergunta); amostragem com temperatura/top-k/top-p
(semente fixa); atenção scaled dot-product com numpy (uma cabeça, máscara causal); estimador de memória de
pesos e KV cache por quantização e contexto; simulador de latência (prefill + decode) e TTFT; calculadora
de custo por requisição e por mês com cache de prompt; escolher modelo por restrição (qualidade mínima,
latência p95, custo) a partir de uma tabela; janela deslizante de resumo (quando resumir o histórico);
perplexidade a partir de log-probs; logit bias / banir tokens; comparar saídas por semente (determinismo e
por que `temperature=0` não garante igualdade).

## 6. `ia-local` — IA local na sua máquina (`ai-local-`) · 4 aulas · 8 exercícios (+ laboratórios no lote L)

Aulas:
1. Hardware e modelo: VRAM, RAM, CPU, quantização e o que roda no seu notebook
2. Ollama e API compatível com OpenAI (pull, modelfile, parâmetros, contexto)
3. Benchmark honesto (tokens/s, TTFT, aquecimento, variância, comparar Q4 vs Q8 na mesma tarefa)
4. Local vs API: privacidade, custo, latência, qualidade e quando misturar

Exercícios: recomendar modelo e quantização pelo hardware; cliente de API compatível com OpenAI contra
servidor falso (montar requisição, ler resposta e streaming); parser de streaming NDJSON (formato Ollama) e
SSE (formato OpenAI); estatística de benchmark (descartar aquecimento, mediana, p95, IC); fila com limite de
concorrência para um servidor local de 1 GPU; fallback local -> remoto por timeout/erro; roteador por
sensibilidade de dado (PII fica no local); estimativa de custo local (energia) vs API.

## 7. `apps-com-llm` — Aplicações com LLM (`ai-app-`) · 6 aulas · 15 exercícios

Aulas:
1. Anatomia de uma chamada (mensagens, papéis, system prompt, parâmetros) e o prompt como código versionado
2. Engenharia de contexto: o que entra, em que ordem, quanto custa (few-shot, instruções, dados, delimitadores)
3. Saída estruturada: JSON Schema, validação com pydantic, reparo e retry com limite
4. Streaming na prática (UX, cancelamento, tool calls em stream, montar a resposta parcial)
5. Confiabilidade: retries com backoff, timeouts, rate limit, fallback de modelo, idempotência
6. Cache (exato e semântico), batch e o mesmo em Java (Spring AI / LangChain4j em uma tabela)

Exercícios: montar mensagens a partir de template com variáveis e escape de delimitadores; prompt
versionado com registro e diff de versões; few-shot: selecionar exemplos mais parecidos (HashEmbedder) dentro
de orçamento de tokens; extrair JSON de resposta "suja" (cercas de código, texto antes/depois); validar com
pydantic e pedir reparo ao modelo com a mensagem de erro (máx. 2 tentativas); classificação com enum
fechado e "não sei"; montar resposta a partir de stream de deltas (texto e tool call fragmentada); cancelar
stream ao atingir limite; retry com backoff exponencial + jitter (semente) respeitando `retry_after`;
fallback em cadeia de modelos com orçamento total de tempo (`FakeClock`); circuit breaker por modelo;
cache exato por hash de (modelo, mensagens, parâmetros) com TTL; cache semântico com limiar e o falso
acerto que ele causa (o teste pega); rate limiter de tokens por minuto (token bucket em tokens);
orquestrar map-reduce para resumir documento maior que o contexto.

## 8. `agentes` — Agentes e tool calling (`ai-ag-`) · 7 aulas · 18 exercícios

Aulas:
1. Do chat ao agente: o loop (modelo -> tool call -> resultado -> modelo) e quando NÃO usar agente (workflow fixo basta)
2. Ferramentas bem desenhadas: nome, descrição, schema, erros úteis, idempotência, permissões
3. O harness: loop, limites (passos, tokens, tempo, custo), condições de parada, logs
4. Padrões de workflow: encadeamento, roteamento, paralelização, orquestrador-trabalhadores, avaliador-otimizador
5. Memória e estado: histórico, resumo, memória de longo prazo, compactação de contexto
6. Multi-agente e sub-agentes: quando dividir, contexto isolado, passagem de resultado, custo
7. Falhas de agente: loops, ferramenta errada, argumentos inventados, efeitos colaterais, humano no loop

Exercícios: executor de tool calls (despacha por nome, valida argumentos contra JSON Schema, devolve erro
estruturado ao modelo); loop de agente com `ScriptedModel` até resposta final; limites do harness (passos,
tokens, custo) com motivo de parada; tool calls paralelas na mesma resposta (ordem dos resultados por id);
detecção de loop (mesma chamada repetida) e intervenção; ferramenta que falha: retry vs devolver erro ao
modelo; confirmação humana para ferramentas com efeito colateral (aprovar/negar); permissões por ferramenta
(allowlist por papel); roteador (classifica e envia para o fluxo certo); paralelização com votação
(maioria entre 3 respostas); orquestrador-trabalhadores (planejar subtarefas, juntar resultados);
avaliador-otimizador com critério de parada; compactação de histórico ao passar do orçamento preservando
tool results necessários; memória de longo prazo com recuperação por similaridade; sub-agente com contexto
isolado e resumo de volta; plano -> execução com replanejamento quando um passo falha; trajetória: gravar
o rastro (passos, tokens, custo, latência) em formato de trace; agente de suporte completo (3 ferramentas,
política de escalonamento) contra roteiro.

## 9. `mcp-e-coding-agents` — MCP, skills e coding agents (`ai-mcp-`) · 4 aulas · 10 exercícios

Aulas:
1. MCP: o problema que resolve, cliente/servidor, tools, resources, prompts, transporte (stdio, HTTP)
2. Construindo um servidor MCP (JSON-RPC 2.0, `initialize`, `tools/list`, `tools/call`, erros) e segurança dele
3. Skills, sub-agentes e harness de coding agent (como Claude Code/Codex organizam contexto e ferramentas)
4. Trabalhar com coding agents: especificar, delegar, revisar, controlar custo de tokens

Exercícios: parser e despachante JSON-RPC 2.0 (request, notification, erros padrão); handshake `initialize`
com negociação de capacidades; `tools/list` e `tools/call` com validação de schema; resources com URI e
paginação por cursor; servidor de arquivos MCP com sandbox de diretório (bloquear `..` e links);
ferramenta SQL somente leitura (recusar escrita); cliente MCP que converte tools do servidor para o formato
de tool calling do modelo; carregador de skills (frontmatter + quando ativar por descrição); orçamento de
contexto de um coding agent (quais arquivos entram); revisar diff gerado por agente: detectar problemas
comuns com regras (testes apagados, segredo no código, `TODO` deixado).

## 10. `rag` — RAG e retrieval (`ai-rag-`) · 7 aulas · 20 exercícios

Aulas:
1. Por que RAG (e quando fine-tuning, contexto longo ou busca simples resolvem melhor)
2. Ingestão e chunking (tamanho, sobreposição, por estrutura, metadados, atualização incremental)
3. Busca lexical: BM25 por dentro
4. Busca vetorial e híbrida (embeddings, fusão por RRF, filtros de metadados)
5. Reranking e reescrita de consulta (cross-encoder, HyDE, multi-query, decomposição)
6. Gerar com evidência: montagem de contexto, citações, "não sei" quando não há evidência
7. RAG em produção: frescor, permissões por documento, custo, avaliação contínua

Exercícios: chunking por tamanho com sobreposição respeitando limites de frase; chunking por estrutura
(títulos markdown) com metadados herdados; dedup de chunks quase iguais (shingles/Jaccard); índice
invertido + BM25 na mão (k1, b) sobre `corpus_politicas`; busca vetorial com `HashEmbedder` e top-k;
fusão híbrida com RRF; filtros de metadados antes vs depois da busca (e o top-k que some); MMR para
diversidade; reranking com scorer dado (reordenar top-50 -> top-5); reescrita multi-query e união;
decomposição de pergunta composta; montar contexto dentro do orçamento de tokens, ordenado e com ids;
validar citações (toda afirmação cita um chunk existente que contém o trecho); responder "não sei" abaixo
de limiar de evidência; permissões: filtrar documentos por ACL do usuário antes do modelo; atualização
incremental do índice (documento editado e removido); frescor: preferir versão mais nova da política;
pergunta com data relativa (resolver "mês passado" com `FakeClock`); pipeline RAG completo com
`ScriptedModel` e citações; diagnóstico: dado um conjunto de falhas, classificar se é erro de retrieval
ou de geração.

## 11. `bancos-vetoriais` — Bancos vetoriais e índices (`ai-vdb-`) · 4 aulas · 10 exercícios

Aulas:
1. Busca exata vs aproximada (recall vs latência, curse of dimensionality)
2. Índices: IVF, HNSW e quantização (PQ, escalar) por dentro
3. pgvector e bancos dedicados (Qdrant, Weaviate, Milvus, OpenSearch): como escolher
4. Operar: filtros, multi-tenant, reindexação ao trocar de modelo de embedding, custo de memória

Exercícios: busca exata com numpy (produto matricial) e top-k; IVF: k-means e busca em `nprobe` listas;
medir recall@k do aproximado contra o exato; HNSW simplificado (grafo de uma camada, busca gulosa com
`ef`); quantização escalar int8 e erro de distância; product quantization (codebooks e distância
assimétrica); estimar memória do índice por vetor/dimensão/quantização; filtro com pré-filtragem vs
pós-filtragem e o recall que cai; multi-tenant: isolar por tenant sem vazar resultado; migração de modelo de
embedding com dupla escrita e corte.

## 12. `avaliacao` — Avaliação de sistemas de IA (`ai-eval-`) · 7 aulas · 20 exercícios

Aulas:
1. Por que eval é o centro do trabalho (o que é "boa resposta", com o PM e o especialista de domínio)
2. Conjuntos de avaliação: de onde vêm os casos, referência, cobertura, casos adversariais, versão
3. Métricas automáticas: exatas, sobreposição, estruturadas, de retrieval (recall@k, MRR, nDCG)
4. LLM como juiz: rubrica, comparação par a par, vieses (posição, verbosidade, auto-preferência) e calibração com humanos
5. Fidelidade e alucinação: groundedness, verificação de afirmação contra fonte
6. Estatística de eval: intervalo de confiança, significância de diferença entre versões, tamanho do conjunto
7. Eval contínua: regressão no CI, eval de agente (trajetória), monitoramento em produção

Exercícios: carregar e validar dataset de eval (schema, duplicatas, vazamento treino/eval); exact match e
F1 de tokens normalizados; métricas de extração estruturada (por campo, precisão/recall); recall@k, MRR e
nDCG@k na mão; avaliar o retrieval de `faq_suporte` e achar as perguntas que falham; juiz por rubrica com
`ScriptedModel` (parse robusto da nota e da justificativa); comparação par a par com troca de posição para
anular viés; concordância juiz vs humano (Cohen's kappa) e decisão se o juiz é confiável; calibrar limiar do
juiz contra rótulos humanos; groundedness: cada frase da resposta tem suporte no contexto (verificador
dado); detectar citação inventada; IC por bootstrap da acurácia; teste pareado (McNemar/permutação) entre
versão A e B; tamanho de conjunto para detectar diferença de 3 pontos; gate de regressão no CI (falha se
cair além da margem, por fatia); eval por fatia (idioma, tipo de pergunta) e o Simpson escondido; eval de
trajetória de agente (ferramentas certas, ordem, passos a mais); amostragem de produção para revisão humana
estratificada; relatório de eval (tabela por versão e fatia com IC); harness de eval completo (dataset ->
execução -> graders -> relatório) com `ScriptedModel`.

## 13. `seguranca-guardrails` — Segurança e guardrails (`ai-sec-`) · 5 aulas · 12 exercícios

Aulas:
1. Ameaças em apps de LLM (prompt injection direta e indireta, exfiltração, jailbreak, envenenamento de dados, abuso de ferramenta)
2. Defesa em camadas: separar instrução de dado, privilégio mínimo de ferramentas, humano no loop, saídas validadas
3. Dados sensíveis: PII, segredos, logs, retenção, vazamento entre tenants
4. Limitar respostas inventadas: abstenção, evidência obrigatória, restrição de domínio
5. Testar segurança: suíte de regressão adversarial, red teaming, métricas de ataque

Exercícios: detector de padrões de injeção (heurístico) e por que ele não basta (o teste mostra bypass);
envelopar conteúdo não confiável com delimitadores e escape; agente que lê e-mail: impedir que conteúdo do
e-mail dispare ferramenta (marca de origem nos dados); exfiltração via URL de imagem/markdown (bloquear
domínios não permitidos na saída); redação de PII (CPF, e-mail, telefone, cartão com Luhn) antes de enviar
ao modelo e reidentificação depois; varredura de segredos em prompts e logs; isolamento multi-tenant no
cache e no retrieval; validação de saída com política (lista de ações proibidas); abstenção por evidência
insuficiente; restrição de domínio (pergunta fora do escopo); suíte de regressão adversarial com taxa de
ataque bem-sucedido por versão; limite de abuso de ferramenta (orçamento por usuário).

## 14. `producao-llmops` — Produção e LLMOps (`ai-ops-`) · 5 aulas · 14 exercícios

Aulas:
1. Observabilidade de LLM: traces, spans, atributos (modelo, tokens, custo, latência), amostragem
2. Custo e latência: orçamento por requisição, cache, roteamento de modelo, batch, streaming
3. Qualidade em produção: feedback, avaliação online, drift de entrada e de qualidade
4. Lançar com segurança: shadow, canary, A/B de prompt/modelo, rollback, versionamento de prompt e modelo
5. Arquitetura de referência e operação (gateway de modelos, filas, limites, incidentes de IA)

Exercícios: instrumentar chamadas em spans aninhados (agente -> tool -> modelo) com tokens e custo;
agregar custo por cliente/feature e alertar orçamento; p50/p95/p99 de latência por modelo com histograma;
roteador por dificuldade (modelo barato primeiro, escala quando a confiança é baixa) e avaliação do
custo-qualidade; cache de prompt: ordenar contexto para maximizar prefixo comum; gateway com cota por
tenant (tokens/min) e prioridade; detecção de drift de entrada (distribuição de tópicos/tamanho);
monitor de qualidade online com amostra julgada e alarme por queda significativa; A/B de prompt com
alocação estável por usuário e análise; canary de modelo com critério de promoção/rollback; shadow
traffic: comparar respostas sem afetar usuário; versionamento de prompt+modelo+parâmetros com hash e
reprodutibilidade; feedback do usuário (👍/👎) -> casos de eval; postmortem de incidente de IA a partir de
traces (achar a mudança que causou a regressão).

## 15. `documentos-multimodal` — Documentos e multimodal (`ai-doc-`) · 3 aulas · 8 exercícios

Aulas:
1. Processar documentos com LLM: extração, classificação, resumo (e como avaliar cada um)
2. PDFs, tabelas, OCR e layout: o que se perde e como recuperar estrutura
3. Multimodal: imagens, áudio e fala; custo e quando vale

Exercícios: extração de campos de nota fiscal/contrato com schema e validação cruzada (soma dos itens =
total); classificação de documentos com hierarquia de rótulos e confiança; resumo com cobertura de pontos
obrigatórios (checklist) e limite de tamanho; pipeline de extração em lote com retry e fila de revisão
humana para baixa confiança; reconstruir tabela a partir de blocos de layout (coordenadas); chunking de PDF
por página e seção mantendo referência de página para citação; avaliação de extração (por campo, com
normalização de datas e números); roteamento de páginas: texto direto vs OCR vs modelo multimodal por custo.

## 16. `fine-tuning` — Fine-tuning e destilação (`ai-ft-`) · 4 aulas · 6 exercícios (+ laboratório no lote L)

Aulas:
1. Quando ajustar o modelo (prompt, RAG, fine-tuning, destilação: árvore de decisão com custo)
2. Dados para fine-tuning: formato de conversa, qualidade, dedup, contaminação com eval
3. LoRA e QLoRA por dentro (matrizes de baixo posto, contas de parâmetros e memória)
4. Destilação e avaliação do modelo ajustado (professor -> aluno, regressão de capacidades)

Exercícios: preparar dataset de conversas (validar formato, dedup, split sem vazamento para a eval); contar
parâmetros treináveis de LoRA por camada e rank; estimar memória de treino (pesos 4-bit, adaptadores,
gradientes, otimizador, ativações); LoRA de brinquedo com numpy (ajustar ΔW = BA numa regressão);
destilação: gerar rótulos com professor (`ScriptedModel`), filtrar por confiança e treinar classificador
pequeno (sklearn); comparar base vs ajustado na eval com teste pareado e checar regressão em fatias.

## 17. `system-design-ia` — System design de sistemas de IA (`ai-sd-`) · 5 aulas · 6 exercícios

Aulas:
1. Como conduzir a entrevista de system design de IA (requisitos, métrica, eval primeiro, depois arquitetura)
2. Caso: assistente de atendimento com RAG e ferramentas (escala, custo, segurança, eval)
3. Caso: Q&A sobre documentos internos de uma empresa (permissões, frescor, citações)
4. Caso: agente que executa ações (aprovação, auditoria, rollback) e caso de previsão/score
5. Quando IA não é a ferramenta certa (regra, busca, ML clássico) e como explicar isso ao cliente

Exercícios (cálculo e decisão, verificáveis): estimativa de custo e capacidade do assistente
(requisições/dia, tokens, cache hit, GPUs ou custo de API); orçamento de latência ponta a ponta por etapa
(retrieval, rerank, modelo, ferramentas) e onde cortar; escolher arquitetura por requisitos (tabela de
decisão codificada); plano de eval para o caso (fatias, tamanho, gate) gerado a partir de requisitos;
matriz de riscos e mitigações (verificação de cobertura de ameaças); decidir "IA ou não" para uma lista de
casos com justificativa estruturada.

---

## Projetos finais (lote L, `content/projects.json` com `trackSlug: "ai-engineering"`)

1. **Assistente local completo**: Ollama + RAG híbrido + servidor MCP + evals + guardrails + Docker Compose
   com healthchecks.
2. **Agente de atendimento com avaliação**: ferramentas, escalonamento humano, suíte de eval com juiz
   calibrado e gate de regressão.
3. **Serviço de previsão**: série temporal real (dado público), backtesting, API, monitoramento de erro.
