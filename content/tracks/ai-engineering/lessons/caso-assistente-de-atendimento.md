> **Em uma frase:** o assistente de atendimento com RAG e ferramentas se defende em oito passos (esclarecer, métrica, eval, arquitetura, capacidade e custo, risco, lançamento e aprofundamento), e a conta de custo e latência por requisição é o que separa um desenho de uma intenção.

## O problema

**Caso (fictício).** Uma rede de varejo online quer um assistente no chat do site para responder dúvidas sobre pedidos, trocas e prazos e consultar o status de pedidos. Hoje 100% do atendimento é humano. A entrevista pede o sistema inteiro, com o entrevistador mexendo no comportamento do modelo.

**Perguntas de esclarecimento.** Qual o volume e o pico (campanhas)? Que ações o assistente faz (só consultar ou também reembolsar)? O que é erro grave (prometer reembolso que a política não permite)? Qual a taxa de resolução e a satisfação do atendimento humano hoje (o baseline)? Quais idiomas e canais?

**Hipóteses do caso:** 40 mil conversas por dia, 3,5 turnos em média, pico de 6 vezes a média, ações apenas de consulta no lançamento.

## Como funciona

**Métricas.** Negócio: conversas resolvidas sem humano (meta de 55%, hipótese), com satisfação igual à humana. Qualidade: acerto da resposta por fatia, fidelidade às fontes (cada afirmação sustentada pelo trecho citado) e erro grave (zero tolerância em políticas de cobrança).

**Plano de eval antes da arquitetura.** Fatias: dúvida de política, status de pedido (usa ferramenta), troca e devolução (crítica), pergunta fora de escopo (deve recusar ou escalar), tentativa de injeção. Casos reais anonimizados e rotulados por atendentes; tamanho por fatia pela conta da aula anterior; gate: nenhuma fatia crítica abaixo da meta e nenhuma regressão acima da margem.

**Arquitetura (fluxo de uma requisição).**

```
canal -> gateway (autenticação, cota por cliente)
      -> guardrail de entrada (injeção, escopo)
      -> reescrita da pergunta (usa o histórico)
      -> busca híbrida (vetorial || lexical) -> rerank
      -> modelo com ferramentas (consultar_pedido, escalar_para_humano)
      -> checagem de saída (citação existe? política respeitada?)
      -> resposta em streaming + log/trace
```

| Componente | Decisão | Por quê |
|---|---|---|
| Ferramentas | só leitura no lançamento | ação com efeito fica para o caso do agente |
| Permissão do pedido | o `cliente_id` vem da sessão, nunca do modelo | o modelo não pode pedir o pedido de outro |
| Escalonamento | regra de confiança e de tema crítico | humano assume com o resumo da conversa |
| Fallback de modelo | gateway com reserva | o provedor cai e o chat continua |

**Capacidade e custo (preços são valores do exercício).** O histórico cresce a cada turno, só o prefixo fixo é cacheável e a saída custa várias vezes a entrada:

```python
import math

# Hipóteses do caso (varejo online fictício) e valores do exercício para preços
conversas_dia = 40_000
turnos = 3.5
req_dia = conversas_dia * turnos
fixos, rag, pergunta, saida = 2500, 1800, 80, 250
historico = (turnos - 1) / 2 * (pergunta + saida)       # histórico médio por requisição
entrada = fixos + rag + pergunta + historico
cache_hit = 0.85
preco_in, preco_cache, preco_out = 3.0, 0.3, 15.0       # por 1M de tokens (valores do exercício)

cacheado = fixos * cache_hit
custo_req = ((entrada - cacheado) * preco_in + cacheado * preco_cache + saida * preco_out) / 1e6
sem_cache = (entrada * preco_in + saida * preco_out) / 1e6
print(f"{req_dia:,.0f} req/dia, entrada média {entrada:,.0f} tokens")
print(f"custo por req: US$ {custo_req:.4f} (sem cache {sem_cache:.4f})")
print(f"custo por mês: US$ {custo_req * req_dia * 30:,.0f} (sem cache {sem_cache * req_dia * 30:,.0f})")

rps_pico = req_dia / 86400 * 6                          # pico 6x a média (hipótese)
print(f"pico: {rps_pico:.1f} req/s -> {rps_pico * saida:,.0f} tokens de saída/s")
print("GPUs a 1.500 tok/s e 50% de uso:", math.ceil(rps_pico * saida / (1500 * 0.5)))

# 140,000 req/dia, entrada média 4,792 tokens
# custo por req: US$ 0.0124 (sem cache 0.0181)
# custo por mês: US$ 52,038 (sem cache 76,136)
# pico: 9.7 req/s -> 2,431 tokens de saída/s
# GPUs a 1.500 tok/s e 50% de uso: 4
```

Sem cache o custo mensal seria cerca de 46% maior. A decisão API contra GPU própria depende do pico: 4 GPUs só para a geração, mais redundância, manutenção e equipe, contra uma conta variável. Com premissas explícitas, a resposta é "API no início; reavalio se o volume crescer muito".

**Orçamento de latência.** O SLO é de 5 segundos no p95 até o fim da resposta:

```python
def total_ms(etapas):
    """Etapas com o mesmo grupo rodam em paralelo e custam o maior p95 do grupo."""
    serial, grupos = 0, {}
    for nome, ms, grupo in etapas:
        if grupo is None:
            serial += ms
        else:
            grupos[grupo] = max(grupos.get(grupo, 0), ms)
    return serial + sum(grupos.values())


plano = [
    ("guardrail de entrada", 150, None),
    ("reescrita da pergunta", 500, None),
    ("busca vetorial", 250, "busca"),
    ("busca lexical", 120, "busca"),
    ("rerank", 600, None),
    ("modelo (até o fim da resposta)", 4200, None),
    ("checagem de saída", 200, None),
]
print("p95 estimado:", total_ms(plano), "ms (SLO 5000 ms)")

sem_rerank = [(n, 0 if n == "rerank" else ms, g) for n, ms, g in plano]
sem_reescrita = [(n, 0 if n.startswith("reescrita") else ms, g) for n, ms, g in plano]
sem_os_dois = [(n, 0 if n == "rerank" or n.startswith("reescrita") else ms, g) for n, ms, g in plano]
print("sem rerank:", total_ms(sem_rerank), "ms | sem reescrita:", total_ms(sem_reescrita), "ms")
print("sem os dois:", total_ms(sem_os_dois), "ms")
# com streaming, o primeiro token sai antes do fim do modelo e da checagem de saída
antes_do_modelo = total_ms(plano[:-2])
print("até o primeiro token (modelo ~700 ms):", antes_do_modelo + 700, "ms")

# p95 estimado: 5900 ms (SLO 5000 ms)
# sem rerank: 5300 ms | sem reescrita: 5400 ms
# sem os dois: 4800 ms
# até o primeiro token (modelo ~700 ms): 2200 ms
```

O plano estoura em 900 ms. Cortar só o rerank ou só a reescrita não basta; os dois juntos fecham em 4,8 s, pagando em qualidade, e a eval diz quanto. Com streaming, o usuário vê o primeiro token perto de 2,2 s.

**Streaming contra checagem de saída.** A checagem só roda com a resposta pronta, então o streaming puro mostra texto ainda não verificado. Há três saídas: liberar frase a frase, cada uma checada antes de aparecer (custa um pouco de latência por frase); segurar a resposta inteira só nos temas críticos, como cobrança e reembolso; ou mostrar ao vivo e corrigir depois, aceitável apenas onde um erro lido por alguns segundos não causa dano. Aqui a escolha é a primeira, com a segunda para temas críticos.

## Na prática

**Riscos e guardrails.** Injeção indireta (texto de e-mail ou avaliação de produto que vire instrução), resposta inventada sobre política, vazamento de dado de outro cliente, custo descontrolado por conversa longa. Camadas: separar dado de instrução, ferramentas de menor privilégio, checagem de citação em código, limite de turnos e orçamento por conversa, monitoramento de recusas.

**Lançamento.** Modo sombra (responde sem mostrar), depois 5% com humano revisando amostra, depois 25% e 100% com canary e rollback automático por qualidade e latência. O gate offline vale para a mudança de prompt, de modelo e de índice.

**Aprofundamento, fraca contra forte:**

| Pergunta | Resposta fraca | Resposta forte |
|---|---|---|
| "O cliente reclama de resposta errada sobre prazo." | "Aumento o top-k." | "Vejo o trace: o trecho certo foi recuperado? Se não, é retrieval (recall@k); se sim e a resposta ignorou, é instrução ou contexto longo. Vira caso de eval." |
| "E se o provedor ficar lento?" | "Tentar de novo." | "Timeout por etapa, fallback para modelo reserva, disjuntor e degradação para resposta curta; retry com jitter para não piorar." |
| "Como reduz o custo pela metade?" | "Troco por modelo barato." | "Meço onde está o custo (entrada, saída, retry), aumento o cache de prefixo, roteio perguntas simples para um modelo menor se o gate na fatia aguentar, limito histórico." |

**Os 60 minutos:** 8 esclarecer, 10 métrica e eval, 12 arquitetura, 15 aprofundar (retrieval, ferramentas e eval), 10 capacidade e riscos, 5 fechamento.

**Detalhe de produção:** o rerank e a reescrita são os cortes de latência mais fáceis de propor e os que mais escondem regressão; corte com a eval aberta e por fatia.

## Armadilhas comuns

- **Custo pela média.** Cada turno carrega o histórico; a conta por conversa cresce mais que o linear.
- **`cliente_id` escolhido pelo modelo.** Identidade vem da sessão autenticada.
- **Sem recusa.** Fatia "fora de escopo" ausente da eval produz um assistente que responde tudo.
- **Somar p95 como se fossem exatos.** É conservador; meça o ponta a ponta e use a soma como orçamento.

## Checklist de domínio

- [ ] Você faz as perguntas de esclarecimento e declara hipóteses de volume e pico
- [ ] Você monta o plano de eval por fatia antes de desenhar
- [ ] Você estima custo com histórico, cache e preço de saída
- [ ] Você soma latência com grupos paralelos e escolhe cortes com a eval
- [ ] Você responde aprofundamentos com causa, medição e regressão

## Para ir além

- [Anthropic: prompt caching](https://docs.anthropic.com/en/docs/build-with-claude/prompt-caching)
- [OWASP Top 10 para aplicações com LLM](https://owasp.org/www-project-top-10-for-large-language-model-applications/)
- [Retrieval-Augmented Generation (Lewis et al.)](https://arxiv.org/abs/2005.11401)
