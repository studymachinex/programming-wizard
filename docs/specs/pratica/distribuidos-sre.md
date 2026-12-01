# Lotes D e E: Sistemas Distribuídos e CI/CD, Cloud & SRE

Exercícios em Java, rodando no runner que já existe (JUnit 5 via `PwTestRunner`). Arquivos em
`content/tracks/<trilha>/exercises/<prefixo>-<tema>.json`, listados no `exercises` do módulo em `track.json`.
Seguir o formato dos exercícios atuais (ver `content/tracks/sistemas-distribuidos/exercises/dist-quorum-failover.json`).

## Convenções (valem para D e E)

- **Determinismo absoluto.** Nada de `Thread.sleep`, `System.currentTimeMillis`, `Instant.now()`,
  `Random` sem semente, threads reais ou rede real. Tempo vem de um relógio injetado (`long now` passado nas
  chamadas, ou uma classe `FakeClock` no próprio arquivo); rede é uma fila de mensagens que o teste controla
  (entregar, atrasar, reordenar, perder, particionar).
- **Um arquivo `Solution`** com as classes aninhadas necessárias, como nos exercícios atuais. O starter já
  traz a infraestrutura de simulação pronta (rede, relógio, tipos de mensagem) e deixa em branco **só** a
  lógica que o exercício treina, com `throw new UnsupportedOperationException("implemente")` ou retorno
  neutro.
- Testes cobrem o caminho feliz **e** a falha que o conceito resolve (partição, mensagem duplicada, relógio
  adiantado, nó que volta). Nomes de teste em português descrevendo o comportamento.
- Enunciado: contexto real curto (onde isso aparece em produção), contrato da API em lista, e o que os testes
  verificam. 2–4 dicas progressivas. Dificuldade e `estimatedMinutes` calibrados (a maioria `medio`, 30–60 min).
- Cada teste bem abaixo de 6 s; o arquivo inteiro abaixo de 45 s.

## D. Sistemas Distribuídos (~40, hoje 2)

| Módulo | Exercícios |
|---|---|
| fundamentos (9) | relógio de Lamport (ordem total com desempate por id); vector clock (comparar: antes, depois, concorrente); detectar conflito com vector clock em réplicas; linearizabilidade de um registro (verificar histórico pequeno); leitura monotônica com versão no cliente; eleição de líder do Raft (termos, votos, timeout injetado); replicação de log do Raft simplificada (append, commit index por maioria); lease com fencing token (escrita velha rejeitada); detector de falhas por heartbeat com suspeita e confirmação |
| comunicacao (8) | retry com backoff exponencial + full jitter (semente fixa) e orçamento de retries; timeout budget propagado entre chamadas; circuit breaker (fechado, aberto, meio-aberto) com relógio injetado; bulkhead com limite de concorrência e fila; dedup de mensagens por id com janela; idempotency key com corpo divergente → conflito; versionamento de contrato (consumidor tolerante a campo novo); hedged request (usa a primeira resposta, cancela a outra) |
| dados-distribuidos (10) | consistent hashing com vnodes (mover ≈ K/N chaves); quórum R+W>N com read repair; hinted handoff; anti-entropia com Merkle tree (achar blocos divergentes); CRDT G-Counter e PN-Counter; CRDT LWW-Register e OR-Set; rebalanceamento de partições sem mover tudo; saga com compensação na ordem inversa; outbox transacional + relay idempotente; 2PC com coordenador que cai (participante bloqueado) |
| arquitetura (5) | event sourcing (reconstruir estado e snapshot); projeção CQRS com eventos fora de ordem por agregado (seq); detecção de evento duplicado na projeção; anti-corruption layer (tradução de modelo); rate limiter distribuído token bucket com estado compartilhado simulado |
| resiliencia-e-operacao (5) | load shedding por prioridade; backpressure com fila limitada; failover com promoção de réplica e perda de escrita não replicada (RPO); split-brain evitado com quórum + fencing; propagação de falha em cascata (dimensionar timeouts) |
| estudos-de-caso (3) | geohash/células para vizinhos (matching estilo Uber, simplificado); fan-out híbrido de feed (celebridade = pull); dedup de notificação em duas camadas |

Ordem: D1 = fundamentos + comunicacao + metade de dados-distribuidos (~22); D2 = o restante (~20).

## E. CI/CD, Cloud & SRE (~35, hoje 0)

| Módulo | Exercícios |
|---|---|
| cicd (13) | ordenar um pipeline como DAG (detectar ciclo, níveis paralelos); cache por hash dos insumos (o que invalida); artefato imutável e promoção entre ambientes (mesmo digest); matriz de build com exclusões; versionamento semântico a partir de commits convencionais; gate de cobertura e de vulnerabilidade (política com exceções que expiram); canary com análise estatística simples (taxa de erro e p99 contra baseline); blue/green com troca e rollback; rolling update com maxSurge/maxUnavailable (sequência de estados); feature flag com rollout por hash estável do usuário; detecção de drift entre estado desejado e real; plano tipo Terraform (criar/alterar/destruir a partir de dois estados); lock de estado concorrente |
| cloud (11) | avaliação de política IAM (deny explícito vence, condições, curingas); menor privilégio a partir de ações usadas; cálculo de CIDR e sub-redes sem sobreposição; regra de security group (o tráfego passa?); custo mensal comparando sob demanda, reservado e spot; escolha de fila vs stream (simulação de consumidores e retenção); visibilidade e redrive de mensagens em SQS simulado (visibility timeout, DLQ); cache com TTL e stampede (single-flight); pré-assinatura de URL com expiração (HMAC); autoscaling por métrica com cooldown e limites; lifecycle de objetos (transições por idade) |
| sre (11) | SLI a partir de logs de requisições (boas/total); error budget restante e projeção; burn rate em duas janelas (alerta rápido e lento); agregação de percentis com histograma (por que não fazer média de p99); detecção de anomalia simples (média móvel e desvio); deduplicação e agrupamento de alertas; escalonamento de on-call com rodízio e exceções; runbook como máquina de estados; postmortem: linha do tempo a partir de eventos; capacidade: Little's law e quantas instâncias; amostragem de traces (head vs tail, manter erros) |

Ordem: E1 = cicd + metade de cloud (~18); E2 = o restante (~17).

## Critérios de aceite (D e E)

1. `npx tsx scripts/check-exercises.ts <prefixo>`: todas as soluções passam e todos os starters falham.
2. `npm run validate:content` e `npm run seed` verdes; exercícios aparecem nos módulos certos.
3. Nenhum teste depende de tempo real, rede real, thread ou aleatoriedade sem semente.
4. Enunciados originais em português, com contexto de produção e contrato claro.
