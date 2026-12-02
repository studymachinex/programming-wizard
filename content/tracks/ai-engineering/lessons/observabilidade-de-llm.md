> **Em uma frase:** observabilidade de LLM é o trace de cada requisição como árvore de spans (agente, ferramenta, modelo) com tokens, custo e latência como atributos, mais uma política de amostragem que guarda o que importa sem guardar tudo.

## O problema

"O assistente ficou caro" e "o assistente ficou lento" não são diagnósticos. Uma requisição de agente faz seis chamadas de modelo, três ferramentas e uma busca; o custo e o tempo estão espalhados, e o log de aplicação que você tem hoje mostra uma linha por requisição. Pior: o resultado é não determinístico, então você não reproduz o problema rodando de novo. Sem o registro do que **aconteceu**, a investigação vira palpite.

Se você vem de backend Java, o mapa é direto. Spans e traces são os mesmos do OpenTelemetry que você já usa com o agente Java ou o Micrometer Tracing; o `traceId` que você põe no MDC do log é o mesmo. O que muda é o que você pendura em cada span: em vez de `db.statement`, entram modelo, tokens e custo.

## Como funciona

Um **trace** é a árvore de uma requisição. Cada **span** tem pai, início, fim, status e **atributos**. A comunidade do OpenTelemetry publicou convenções semânticas para IA generativa (`gen_ai.request.model`, `gen_ai.usage.input_tokens`, `gen_ai.usage.output_tokens`), e vale seguir os nomes: qualquer ferramenta de observabilidade reconhece. O custo não faz parte da convenção, porque depende da tabela de preços; calcule no momento do registro e grave como atributo.

| Span | Atributos que valem a pena | Pergunta que responde |
|---|---|---|
| `agente` | cliente, versão do prompt, passos | quanto custou esta execução? |
| `ferramenta.*` | nome, argumentos (resumidos), status | qual ferramenta falha ou demora? |
| `modelo` | modelo, tokens de entrada e saída, custo, `finish_reason` | qual chamada pesa? |

O ponto de engenharia é a **atribuição**: o custo mora no span folha (a chamada de modelo), mas a pergunta de negócio é sobre o span raiz. A resposta é somar a subárvore.

```python
from contextlib import contextmanager
from pwai import FakeClock

clock = FakeClock()
spans, pilha = [], []


@contextmanager
def span(nome, **attrs):
    s = {"id": len(spans) + 1, "pai": pilha[-1]["id"] if pilha else None,
         "nome": nome, "ini": clock.now(), "attrs": dict(attrs)}
    spans.append(s)
    pilha.append(s)
    try:
        yield s
    finally:
        s["fim"] = clock.now()
        pilha.pop()


PRECO = {"grande": (3.0, 15.0)}  # US$ por milhão de tokens (valores ilustrativos)


def custo(modelo, tin, tout):
    p_in, p_out = PRECO[modelo]
    return (tin * p_in + tout * p_out) / 1_000_000


with span("agente", cliente="acme"):
    with span("ferramenta.buscar"):
        clock.advance(0.3)
    for tin, tout, seg in [(1800, 120, 1.4), (2600, 300, 2.9)]:
        with span("modelo", modelo="grande") as s:
            clock.advance(seg)
            s["attrs"].update(tokens_in=tin, tokens_out=tout, custo=custo("grande", tin, tout))

for s in spans:
    print(f"{s['id']} pai={s['pai']} {s['nome']:<18} {s['fim'] - s['ini']:.1f}s")
print("custo da execução: US$", round(sum(s["attrs"].get("custo", 0) for s in spans), 5))
# 1 pai=None agente             4.6s
# 2 pai=1 ferramenta.buscar  0.3s
# 3 pai=1 modelo             1.4s
# 4 pai=1 modelo             2.9s
# custo da execução: US$ 0.0195
```

A busca durou 0,3 s e as duas chamadas de modelo, 4,3 s: o gargalo está claro sem abrir código. E o custo de US$ 0,0195 tem dono (`cliente="acme"`), o que permite agregar por cliente e por feature, assunto da próxima aula.

### Amostragem

Guardar 100% dos traces com conteúdo é caro e, com dados pessoais, arriscado. Amostrar no início ("10% das requisições") é barato mas joga fora justamente os traces que você quer: erros e requisições lentas são raros. A solução é a **amostragem na cauda**: decidir depois que o trace terminou, mantendo todo erro, toda requisição lenta e uma fração dos normais.

```python
import zlib


def manter(trace_id, erro, duracao_s, base_pct=10, lento_s=8.0):
    """Amostragem na cauda: decide depois que o trace terminou."""
    if erro or duracao_s >= lento_s:
        return True
    return zlib.crc32(trace_id.encode()) % 100 < base_pct


traces = [(f"t{i}", i % 25 == 0, 1.0 + (i % 7) * 1.5) for i in range(1000)]
mantidos = [t for t in traces if manter(*t)]
erros = sum(1 for t in traces if t[1])
lentos = sum(1 for t in traces if not t[1] and t[2] >= 8.0)
print(len(mantidos), "de", len(traces), "| erros mantidos:", sum(1 for t in mantidos if t[1]), "de", erros,
      "| lentos mantidos:", sum(1 for t in mantidos if not t[1] and t[2] >= 8.0), "de", lentos)
# 373 de 1000 | erros mantidos: 40 de 40 | lentos mantidos: 274 de 274
```

Todos os 40 erros e todos os 274 lentos ficam; entre os normais, só 59 de 686 (a base de 10% do hash). A amostragem é determinística (hash do id), então o mesmo trace tem o mesmo destino em qualquer réplica.

## Na prática

Comece pelo básico: um `trace_id` que atravessa o gateway, o agente e as ferramentas, e um conjunto fixo de atributos. Depois, decida o que fazer com o **conteúdo** (prompt e resposta). Ele é o que mais ajuda no diagnóstico e o que mais custa: um prompt de 8 mil tokens por requisição vira gigabytes por dia, e contém dados de clientes. Um desenho comum é guardar sempre os metadados (tamanhos, hashes, versão do prompt, custo), e o conteúdo completo só nos traces amostrados, com retenção curta e acesso restrito.

**Detalhe de produção:** o custo reportado pelo seu trace e a fatura do provedor quase nunca batem no primeiro mês. As diferenças vêm de tokens que você não vê: o prompt de sistema que o provedor acrescenta, tokens de raciocínio cobrados como saída, retries que o SDK faz por baixo e chamadas em que a conexão caiu depois de o provedor já ter cobrado. Concilie as duas fontes toda semana no começo; uma diferença estável de 3% é aceitável, uma que cresce é bug.

## Armadilhas comuns

- **Registrar só a média.** Média de latência e de custo escondem a cauda, que é onde estão os incidentes.
- **Amostrar na entrada.** Você descarta os erros raros antes de saber que eram erros.
- **Prompt completo em log de aplicação.** Vai parar em ferramenta de busca de logs com acesso amplo e retenção longa.
- **Atributos de alta cardinalidade como rótulo de métrica.** O id do usuário no rótulo derruba o sistema de métricas; deixe-o no trace.
- **Custo calculado só no relatório mensal.** Sem custo por span você descobre o estouro de orçamento quando a fatura chega.

## Checklist de domínio

- [ ] Você modela uma requisição de agente como árvore de spans com pai, duração e status
- [ ] Você registra modelo, tokens e custo por chamada e soma a subárvore
- [ ] Você escolhe amostragem na cauda e explica por que a de entrada perde os erros
- [ ] Você decide o que guardar de conteúdo, por quanto tempo e para quem

## Para ir além

- [OpenTelemetry: convenções semânticas para IA generativa](https://opentelemetry.io/docs/specs/semconv/gen-ai/)
- [OpenTelemetry: spans de IA generativa](https://opentelemetry.io/docs/specs/semconv/gen-ai/gen-ai-spans/)
- [OpenTelemetry: conceitos de amostragem](https://opentelemetry.io/docs/concepts/sampling/)
- [Google SRE Book: monitoramento de sistemas distribuídos](https://sre.google/sre-book/monitoring-distributed-systems/)
