> **Em uma frase:** um agente é um laço em que o modelo escolhe ferramentas e o seu código as executa até haver uma resposta final; é poderoso, caro e menos previsível, então só vale a pena quando o caminho **não** pode ser decidido de antemão.

## O problema

Você já chamou um modelo e recebeu texto. Agora o pedido é "descubra onde está o pedido P-1042 e, se atrasou, abra um chamado". O modelo sozinho não consulta o seu sistema de pedidos, e você não sabe de antemão quantos passos serão necessários. A resposta da indústria é o **tool calling**: você descreve ferramentas, o modelo devolve um **pedido** para usá-las e o seu código executa. Repetindo isso num laço, nasce o agente.

Antes de construir um, vale responder a pergunta que as entrevistas fazem: **isso precisa ser um agente?** A maior parte dos casos de produção não precisa.

## Como funciona

### O laço

O modelo **nunca executa nada**. Ele devolve uma mensagem com `tool_calls` (nome da ferramenta, argumentos e um `id`). O seu código executa, anexa uma mensagem de papel `tool` com o **mesmo `id`** e chama o modelo outra vez. Termina quando a resposta não tem `tool_calls`.

```python
import json

from pwai import Message, ScriptedModel, ToolCall, ToolSpec


def consultar_pedido(pedido_id: str) -> dict:
    return {"pedido_id": pedido_id, "status": "enviado", "previsao": "2 dias"}


FERRAMENTAS = {"consultar_pedido": consultar_pedido}
SPECS = [ToolSpec(
    "consultar_pedido",
    "Consulta o status de um pedido pelo id",
    {"type": "object", "properties": {"pedido_id": {"type": "string"}}, "required": ["pedido_id"]},
)]

modelo = ScriptedModel([
    [ToolCall("call_1", "consultar_pedido", {"pedido_id": "P-1042"})],
    "Seu pedido P-1042 foi enviado e chega em 2 dias.",
])
mensagens = [Message("user", "Cadê o meu pedido P-1042?")]
for passo in range(1, 6):
    resposta = modelo.chat(mensagens, tools=SPECS)
    mensagens.append(resposta.message)
    if not resposta.message.tool_calls:
        break
    for call in resposta.message.tool_calls:
        resultado = FERRAMENTAS[call.name](**call.arguments)
        mensagens.append(Message("tool", json.dumps(resultado, ensure_ascii=False), tool_call_id=call.id))

for m in mensagens:
    print(m.role, m.tool_call_id or "-", (m.content or "[pede consultar_pedido]")[:48])
# user - Cadê o meu pedido P-1042?
# assistant - [pede consultar_pedido]
# tool call_1 {"pedido_id": "P-1042", "status": "enviado", "pr
# assistant - Seu pedido P-1042 foi enviado e chega em 2 dias.
```

O `ScriptedModel` é o modelo de mentira da `pwai`: devolve o roteiro que você escreveu, então o laço roda igual todas as vezes (com um provedor real a única diferença é o objeto que responde). A mensagem do assistente **com** `tool_calls` precisa ficar no histórico, e o `tool_call_id` é o que liga resultado e pedido.

### Chat, workflow e agente

A distinção que o artigo "Building effective agents" popularizou:

| | Quem decide o próximo passo | Previsibilidade | Custo e latência |
|---|---|---|---|
| Chamada única | ninguém: uma resposta | alta | 1 chamada |
| **Workflow** | o **seu código** (fluxo fixo; o modelo preenche passos) | alta | N chamadas conhecidas |
| **Agente** | o **modelo**, a cada passo | baixa | N desconhecido, com teto |

Um workflow é como um serviço Spring com um `if/else` e três chamadas a modelos: você sabe o grafo inteiro. Um agente é um laço com `switch` num despachante de comandos escolhidos em tempo de execução. Tudo o que o laço tem a mais, você paga em testes, em limites e em observabilidade.

```python
from pwai import Message, ScriptedModel


def triagem(modelo, texto):
    """Workflow fixo: classificar, depois redigir. Duas chamadas, sempre."""
    categoria = modelo.chat([Message("user", f"Classifique em bug, cobranca ou duvida: {texto}")]).message.content
    resposta = modelo.chat([Message("user", f"Escreva a resposta ao cliente ({categoria}): {texto}")]).message.content
    return categoria, resposta


modelo = ScriptedModel(["cobranca", "Vamos revisar a sua cobrança hoje."])
print(triagem(modelo, "Fui cobrado duas vezes"), len(modelo.calls))
# ('cobranca', 'Vamos revisar a sua cobrança hoje.') 2
```

Se o caminho é conhecido, isso basta: testável, barato, com latência constante. Escolha agente quando o número e a ordem dos passos dependem do que as ferramentas devolvem (investigar um incidente, pesquisar em fontes variadas, corrigir código até os testes passarem).

## Na prática

Um bom roteiro de decisão: comece com **uma chamada**; se falta informação, acrescente retrieval; se o fluxo tem etapas conhecidas, faça workflow; só se o caminho for realmente aberto, use agente, e com limites desde o primeiro dia (aula 3).

**O custo escondido:** a cada passo o histórico **inteiro** volta ao modelo. O prompt cresce a cada ferramenta, então o custo total cresce de forma quase quadrática no número de passos:

```python
from pwai import Message, count_message_tokens

historico = [Message("system", "Você é um assistente de suporte."), Message("user", "Cadê o meu pedido?")]
resultado = "dado " * 300  # uma ferramenta que devolve ~300 tokens
acumulado = 0
for passo in range(1, 6):
    enviado = count_message_tokens(historico)
    acumulado += enviado
    print(passo, enviado, acumulado)
    historico += [Message("assistant", "chamando a ferramenta"), Message("tool", resultado)]
# 1 24 24
# 2 338 362
# 3 652 1014
# 4 966 1980
# 5 1280 3260
```

Cinco passos enviam mais de 3 mil tokens de **entrada** para gerar uma resposta curta. É por isso que cache de prefixo e compactação de histórico (aula 5) importam. (A contagem da `pwai` é uma aproximação didática, não um tokenizador real, mas a forma da curva é a mesma.)

## Armadilhas comuns

- **Agente onde um `if` resolveria.** Ganha imprevisibilidade e perde testabilidade.
- **Esquecer a mensagem do assistente com `tool_calls`** ao devolver o resultado: o provedor rejeita ou o modelo se confunde.
- **Confiar que o modelo "executou".** Ele só pediu. Quem executa, valida e responde por efeitos colaterais é o seu código.
- **Laço sem teto.** Todo `while` de agente precisa de limite de passos e de custo.

## Checklist de domínio

- [ ] Você descreve o laço modelo -> `tool_call` -> resultado -> modelo e o papel do `tool_call_id`
- [ ] Você distingue chamada única, workflow e agente e escolhe pelo grau de incerteza do caminho
- [ ] Você explica por que o custo cresce mais que linear com os passos
- [ ] Você sabe dizer, para um caso real, por que um workflow fixo bastaria

## Para ir além

- [Anthropic: Building effective agents](https://www.anthropic.com/engineering/building-effective-agents)
- [Anthropic: visão geral de tool use](https://docs.anthropic.com/en/docs/agents-and-tools/tool-use/overview)
- [OpenAI: function calling](https://platform.openai.com/docs/guides/function-calling)
- [ReAct: Synergizing Reasoning and Acting in Language Models (arXiv)](https://arxiv.org/abs/2210.03629)
