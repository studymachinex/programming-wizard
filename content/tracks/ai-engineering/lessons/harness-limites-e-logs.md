> **Em uma frase:** o harness é tudo que cerca o modelo (laço, ferramentas, limites, condições de parada e logs), e é ele, não o modelo, que garante que o agente termina, não estoura o orçamento e deixa rastro para depurar.

## O problema

O modelo decide o próximo passo, e ele erra: repete a mesma busca, pede uma ferramenta lenta dez vezes, pensa em círculos. Se o seu laço é um `while True`, esse erro vira conta alta ou requisição pendurada. Em produção, "o agente não terminou" não pode ser uma exceção genérica nem um timeout do gateway: precisa ser um **estado conhecido** que o produto sabe tratar (responder com o que tem, escalar para uma pessoa, pedir para o usuário reformular).

Se você vem do Spring, pense no harness como um `@Transactional` + `TimeLimiter` + `Bulkhead` em torno de uma chamada não determinística, com um log estruturado por passo.

## Como funciona

### Quatro orçamentos e um motivo de parada

| Orçamento | Protege contra | Observação |
|---|---|---|
| **Passos** | laço infinito | o mais simples; sempre presente |
| **Tokens** | contexto que incha | some entrada e saída de **todas** as chamadas |
| **Custo** | conta surpresa | converta tokens em dinheiro; saída custa mais que entrada |
| **Tempo** | requisição pendurada | inclui o tempo das ferramentas, não só do modelo |

Cada execução termina com um **motivo explícito**: `concluido`, `max_passos`, `max_tokens`, `max_custo`, `max_tempo` (e depois `loop`, `negado`...). Confira os limites **antes** de cada chamada ao modelo: assim nenhuma chamada nova é paga depois de o teto ser atingido.

```python
from dataclasses import dataclass

from pwai import ChatResponse, FakeClock, Message, ScriptedModel, ToolCall, Usage


@dataclass
class Limites:
    max_passos: int = 6
    max_tokens: int = 4000
    max_tempo: float = 20.0


def motivo_de_parada(l, passos, tokens, decorrido):
    if passos >= l.max_passos:
        return "max_passos"
    if tokens >= l.max_tokens:
        return "max_tokens"
    if decorrido >= l.max_tempo:
        return "max_tempo"
    return None


clock = FakeClock()


def pede_de_novo(messages, tools):
    clock.advance(2.5)  # cada passo "demora" 2,5 s
    pedido = ToolCall(f"c{len(messages)}", "buscar", {"q": "fatura"})
    return ChatResponse(Message("assistant", "", tool_calls=[pedido]), Usage(900, 40), "tool_calls")


modelo = ScriptedModel([pede_de_novo] * 20)  # um modelo que nunca termina
limites = Limites()
mensagens = [Message("user", "ache a fatura")]
passos = tokens = 0
inicio = clock.now()
while (motivo := motivo_de_parada(limites, passos, tokens, clock.now() - inicio)) is None:
    resposta = modelo.chat(mensagens)
    passos += 1
    tokens += resposta.usage.total_tokens
    mensagens.append(resposta.message)
    mensagens.append(Message("tool", "{}", tool_call_id=resposta.message.tool_calls[0].id))
print(motivo, passos, tokens, clock.now())
# max_tokens 5 4700 12.5
```

O agente parou no quinto passo por tokens, não por passos: o limite que dispara primeiro é o que revela o problema (aqui, uma ferramenta que devolve pouco e um modelo que insiste).

### Logs por passo

Sem log por passo você não responde "por que esse atendimento custou 14 vezes a média". Registre uma linha JSON por passo, com o que importa para custo, latência e depuração:

```python
import json

from pwai import FakeClock, Message, ScriptedModel, ToolCall

clock = FakeClock()
modelo = ScriptedModel([
    [ToolCall("c1", "buscar", {"q": "fatura 4821"})],
    "A fatura 4821 vence dia 10.",
])
mensagens = [Message("user", "Quando vence a fatura 4821?")]
for passo in range(1, 5):
    t0 = clock.now()
    resposta = modelo.chat(mensagens)
    clock.advance(0.8)  # latência simulada do modelo
    chamadas = [c.name for c in resposta.message.tool_calls or []]
    print(json.dumps({
        "passo": passo, "tokens_in": resposta.usage.prompt_tokens, "tokens_out": resposta.usage.completion_tokens,
        "ferramentas": chamadas, "latencia_s": round(clock.now() - t0, 1), "parada": resposta.finish_reason,
    }))
    mensagens.append(resposta.message)
    if not chamadas:
        break
    mensagens.append(Message("tool", '{"vencimento": "dia 10"}', tool_call_id="c1"))
# {"passo": 1, "tokens_in": 13, "tokens_out": 13, "ferramentas": ["buscar"], "latencia_s": 0.8, "parada": "tool_calls"}
# {"passo": 2, "tokens_in": 46, "tokens_out": 9, "ferramentas": [], "latencia_s": 0.8, "parada": "stop"}
```

Em produção essas linhas viram **spans** de um trace (exercício da trilha), com o mesmo `id` de execução para costurar tudo.

## Na prática

**Detalhe de produção:** limite de passos sozinho não basta, porque um passo pode custar 200 tokens ou 30 mil. E o tempo é o que mais surpreende: três ferramentas de 8 s em sequência estouram o prazo de qualquer gateway, então o orçamento de tempo é da **requisição inteira**, repassado a cada ferramenta como o que sobrou (ideia da aula de fallback). Dois refinamentos baratos:

- **Aviso antes do corte.** Quando restam 1 ou 2 passos, acrescente uma mensagem "responda agora com o que já sabe". Muitas execuções terminam bem em vez de cortadas.
- **Limite por usuário e por dia**, além do limite por execução: a execução barata multiplicada por mil usuários e por um bug de retry continua sendo uma conta grande.

Um limite atingido é **resultado de produto**, não erro: devolva `Execucao(motivo="max_passos", resposta=None)`, grave a métrica e deixe quem chamou decidir. É o que o exercício do harness pede.

## Armadilhas comuns

- **Conferir o limite depois da chamada.** Você paga mais uma chamada além do teto.
- **Contar só os tokens da última resposta.** O que custa é a soma, e o prompt reenviado cresce a cada passo.
- **Orçamento de tempo só no modelo.** A ferramenta lenta é quem estoura o prazo.
- **Estourar o limite lançando exceção genérica.** O produto não consegue degradar com elegância.
- **Log com conteúdo sensível.** Registre ids, tamanhos e nomes; o texto completo só com mascaramento e retenção definidos.

## Checklist de domínio

- [ ] Você define passos, tokens, custo e tempo por execução e confere antes de cada chamada
- [ ] Você devolve um motivo de parada explícito em vez de uma exceção genérica
- [ ] Você sabe por que o orçamento de tempo inclui as ferramentas
- [ ] Você registra um log estruturado por passo sem vazar dados sensíveis

## Para ir além

- [Anthropic: Building effective agents (seção sobre condições de parada)](https://www.anthropic.com/engineering/building-effective-agents)
- [OpenTelemetry: convenções semânticas para IA generativa](https://opentelemetry.io/docs/specs/semconv/gen-ai/)
- [Resilience4j: TimeLimiter e Bulkhead](https://resilience4j.readme.io/docs/timeout)
