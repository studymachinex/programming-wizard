> **Em uma frase:** o modelo não lembra de nada entre chamadas; "memória" é o que o seu harness decide reenviar, então você escolhe o que fica no histórico, o que vira resumo, o que vira estado explícito e o que vai para uma memória de longo prazo recuperada por similaridade.

## O problema

Cada chamada ao modelo é independente. A impressão de continuidade vem de você reenviar o histórico, e o histórico tem teto (a janela de contexto) e custo (você paga os tokens de novo a cada passo). Num agente com ferramentas o problema piora: cada resultado de ferramenta pode ter milhares de tokens. Sem uma política de memória, o agente vai bem nos 5 primeiros passos e degrada ou quebra no 30º: perde instruções, repete consultas, ou recebe um erro 400 do provedor.

## Como funciona

Quatro camadas, da mais curta à mais longa:

| Camada | O que guarda | Onde vive |
|---|---|---|
| **Histórico** | mensagens recentes, íntegras | no prompt |
| **Resumo** | o que ficou para trás, comprimido | no prompt, 1 mensagem |
| **Estado da tarefa** | fatos estruturados (ids, flags) | JSON do harness, reinjetado |
| **Memória de longo prazo** | fatos duráveis sobre o usuário ou o domínio | banco/índice, recuperada por consulta |

### Compactação por blocos

Quando o histórico passa do orçamento, troque o antigo por um resumo. A armadilha clássica é cortar "as últimas N mensagens": se o corte cai entre a chamada de ferramenta e o resultado, sobra uma mensagem `tool` **órfã** e o provedor rejeita a requisição. Compacte por **blocos** (a mensagem do assistente com seus `tool_calls` e os resultados formam um bloco indivisível):

```python
from pwai import Message, ToolCall


def blocos(msgs):
    saida = []
    for m in msgs:
        if m.role == "tool" and saida and saida[-1][0].tool_calls:
            saida[-1].append(m)
        else:
            saida.append([m])
    return saida


def orfaos(msgs):
    pedidos = {c.id for m in msgs for c in m.tool_calls or []}
    return [m.tool_call_id for m in msgs if m.role == "tool" and m.tool_call_id not in pedidos]


historico = [
    Message("system", "Você é um assistente."),
    Message("user", "consulte o P-1"),
    Message("assistant", "", tool_calls=[ToolCall("c1", "consultar", {"id": "P-1"})]),
    Message("tool", "dado " * 200, tool_call_id="c1"),
    Message("assistant", "P-1 foi enviado."),
    Message("user", "e o P-2?"),
    Message("assistant", "", tool_calls=[ToolCall("c2", "consultar", {"id": "P-2"})]),
    Message("tool", "dado " * 200, tool_call_id="c2"),
]
ingenuo = historico[:1] + historico[-1:]                 # "só a última mensagem"
por_blocos = historico[:1] + blocos(historico[1:])[-1]   # o último bloco inteiro
print("ingênuo:", [m.role for m in ingenuo], "órfãos:", orfaos(ingenuo))
print("blocos:", [m.role for m in por_blocos], "órfãos:", orfaos(por_blocos))
# ingênuo: ['system', 'tool'] órfãos: ['c2']
# blocos: ['system', 'assistant', 'tool'] órfãos: []
```

O resumo entra no lugar do que saiu. E aqui está o **detalhe de produção**: resumo perde exatidão. "O cliente perguntou sobre dois pedidos" não diz que o endereço de entrega do P-2 é a Rua X. Se o agente ainda precisa daquele dado, ele refaz a consulta (custo) ou, pior, **inventa** o endereço. Por isso o chamador precisa poder **fixar** resultados que não podem ser resumidos, ou copiar fatos essenciais para o estado explícito (exercício de compactação).

### Estado explícito

Em tarefas longas, em vez de confiar que o modelo "lembra" do que já fez, mantenha um **estado estruturado** no harness e reinjete-o como fonte da verdade. Ele também permite retomar depois de uma falha (checkpoint):

```python
import json

estado = {"pedido_id": "P-1042", "cep_validado": True, "chamado": None}
checkpoint = json.dumps(estado, ensure_ascii=False)       # grava em disco ou banco
restaurado = json.loads(checkpoint)
restaurado["chamado"] = "CH-001"
print("Estado da tarefa (fonte da verdade): " + json.dumps(restaurado, ensure_ascii=False))
# Estado da tarefa (fonte da verdade): {"pedido_id": "P-1042", "cep_validado": true, "chamado": "CH-001"}
```

### Memória de longo prazo

Para "lembrar" entre sessões, guarde fatos curtos com embedding e recupere só os relevantes à pergunta atual (a mesma mecânica do RAG). Três regras: o **escopo** (usuário) faz parte da consulta, um **limiar** impede injetar lixo quando nada é relevante, e quase-duplicatas atualizam em vez de acumular.

```python
from pwai import HashEmbedder, cosine

emb = HashEmbedder()
memoria = [
    ("u1", "O cliente prefere receber notificações por e-mail e não por SMS"),
    ("u1", "Mora em Recife e trabalha com logística"),
    ("u2", "O cliente tem alergia a amendoim"),
]
vetores = [emb.embed(texto) for _, texto in memoria]


def recuperar(consulta, escopo, k=2, limiar=0.3):
    q = emb.embed(consulta)
    achadas = sorted(((cosine(q, v), t) for (e, t), v in zip(memoria, vetores) if e == escopo), reverse=True)
    return [(round(s, 2), t) for s, t in achadas[:k] if s >= limiar]


print(recuperar("Como o cliente prefere receber notificações? e-mail ou SMS?", "u1"))
print(recuperar("Qual alergia o cliente tem? amendoim?", "u1"))
print(recuperar("Qual alergia o cliente tem? amendoim?", "u2"))
# [(0.76, 'O cliente prefere receber notificações por e-mail e não por SMS')]
# []
# [(0.86, 'O cliente tem alergia a amendoim')]
```

A segunda linha devolve vazio: a alergia é de `u2`, e a memória de um usuário **nunca** pode aparecer para outro. Em produção, "esquecer o usuário" (pedido de remoção de dados) precisa apagar essa memória também.

## Armadilhas comuns

- **Cortar por contagem de mensagens.** Gera `tool` órfã; corte por blocos e por tokens.
- **Resumir resultado de ferramenta de que o agente ainda precisa.** Fixe ou mova o fato para o estado.
- **Memória sem escopo.** Vazamento entre usuários é incidente de privacidade.
- **Sem limiar na recuperação.** Os `k` "menos ruins" entram no prompt e distraem o modelo.
- **Memória que só cresce.** Deduplique, atualize e dê validade.

## Checklist de domínio

- [ ] Você explica as quatro camadas de memória e o que cada uma guarda
- [ ] Você compacta por blocos e nunca deixa `tool` órfã nem chamada sem resposta
- [ ] Você sabe por que um resumo pode apagar o dado de que o agente precisa e como evitar
- [ ] Você isola a memória de longo prazo por usuário e implementa limiar e esquecimento

## Para ir além

- [Anthropic: Effective context engineering for AI agents](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)
- [MemGPT: Towards LLMs as Operating Systems (arXiv)](https://arxiv.org/abs/2310.08560)
- [Generative Agents: Interactive Simulacra of Human Behavior (arXiv)](https://arxiv.org/abs/2304.03442)
