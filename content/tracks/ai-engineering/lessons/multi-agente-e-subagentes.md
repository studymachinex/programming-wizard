> **Em uma frase:** dividir o trabalho entre agentes compra **contexto limpo e paralelismo** ao custo de mais tokens, mais pontos de falha e perda de informação na passagem de resultados; faça isso quando o ganho é claro, não por elegância de arquitetura.

## O problema

Uma pesquisa que lê quinze páginas e faz oito chamadas de ferramenta enche o histórico do agente principal com milhares de tokens que ele não precisa guardar, e esse contexto inchado piora a qualidade das decisões seguintes. A ideia de **sub-agente** é tratar um agente como se fosse uma ferramenta: o principal delega uma tarefa, o sub-agente trabalha numa conversa própria e **devolve só um resumo**. O principal continua leve.

Mas "multi-agente" também virou moda, e boa parte dos sistemas com seis agentes conversando entre si seria mais confiável como um agente com boas ferramentas.

## Como funciona

### Quando dividir e quando não

| Divida quando | Não divida quando |
|---|---|
| a tarefa tem **partes independentes** (pesquisar 5 fornecedores) | as partes dependem do mesmo estado, e cada decisão afeta a seguinte |
| o trabalho intermediário é **grande e descartável** (páginas, logs) | o trabalho é curto: o custo de delegar supera o ganho |
| conjuntos de ferramentas e instruções são **muito diferentes** | um agente com 6 ferramentas resolve |
| você precisa de **paralelismo** para reduzir a latência | a tarefa é de escrita coordenada (edição de código em vários arquivos) |

Relatos públicos de quem construiu esses sistemas (veja os links) convergem num ponto: agentes consomem várias vezes os tokens de um chat, e sistemas multiagente consomem mais ainda. O ganho precisa pagar isso.

### Contexto isolado e resumo de volta

O sub-agente **não** herda o histórico do principal: recebe a tarefa e, no máximo, um contexto mínimo escolhido por quem delega. Isso economiza tokens e evita vazar para ele o que ele não deveria ver.

```python
import json

from pwai import Message, ScriptedModel, ToolCall, count_message_tokens

PAGINA = "texto de uma página longa " * 60


def ler_pagina(n):
    return {"pagina": n, "texto": PAGINA}


def subagente(modelo, tarefa, ferramentas, max_passos=5):
    msgs = [Message("system", "Você pesquisa e resume."), Message("user", tarefa)]  # contexto isolado
    tokens = 0
    for _ in range(max_passos):
        resposta = modelo.chat(msgs)
        tokens += resposta.usage.total_tokens
        msgs.append(resposta.message)
        if not resposta.message.tool_calls:
            return resposta.message.content, tokens, msgs
        for call in resposta.message.tool_calls:
            resultado = json.dumps(ferramentas[call.name](**call.arguments), ensure_ascii=False)
            msgs.append(Message("tool", resultado, tool_call_id=call.id))
    return "não terminei", tokens, msgs


sub = ScriptedModel([
    [ToolCall("s1", "ler_pagina", {"n": 1})],
    [ToolCall("s2", "ler_pagina", {"n": 2})],
    "A Alfa entrega em 3 dias; a Beta, em 6.",
])
resumo, gasto, msgs_sub = subagente(sub, "Compare os prazos de Alfa e Beta", {"ler_pagina": ler_pagina})
principal = [
    Message("user", "Qual fornecedor entrega antes?"),
    Message("assistant", "", tool_calls=[ToolCall("p1", "pesquisar", {})]),
    Message("tool", resumo, tool_call_id="p1"),
]
print("sub-agente:", len(msgs_sub), "mensagens,", count_message_tokens(msgs_sub), "tokens no contexto")
print("principal:", len(principal), "mensagens,", count_message_tokens(principal), "tokens no contexto")
print("tokens gastos pelo sub-agente:", gasto)
# sub-agente: 7 mensagens, 1072 tokens no contexto
# principal: 3 mensagens, 40 tokens no contexto
# tokens gastos pelo sub-agente: 1653
```

Repare nos dois números de tokens: o principal ficou com uma fração do contexto, mas o **gasto** do sub-agente existiu. Ele não aparece no histórico do principal, então precisa **voltar como número** para o orçamento do principal; senão o seu limite de custo fica cego para tudo que foi delegado.

### Paralelismo

Sub-agentes independentes rodam ao mesmo tempo. A latência vira a do mais lento, e a ordem dos resultados deve ser a **do plano**, não a de chegada:

```python
from concurrent.futures import ThreadPoolExecutor

from pwai import Message, ScriptedModel


def trabalhar(tarefa):
    modelo = ScriptedModel([f"resumo de {tarefa}"])   # um modelo por trabalhador
    return modelo.chat([Message("user", tarefa)]).message.content


tarefas = ["fornecedor Alfa", "fornecedor Beta", "fornecedor Gama"]
with ThreadPoolExecutor(max_workers=3) as pool:
    resultados = list(pool.map(trabalhar, tarefas))    # map preserva a ordem de `tarefas`
print(resultados)
# ['resumo de fornecedor Alfa', 'resumo de fornecedor Beta', 'resumo de fornecedor Gama']
```

## Na prática

**Detalhe de produção:** o risco central é o "telefone sem fio". Cada resumo descarta detalhe, e o que o principal decide depende do que sobrou. Para reduzir a perda, peça ao sub-agente um resultado **estruturado** (campos fixos, fontes citadas, ids em vez de prosa), limite o tamanho (sub-agente tagarela reenche o contexto que você protegeu) e devolva **referências** a conteúdo grande (um id de documento, um caminho) em vez do conteúdo. Para tarefas de **escrita** em que várias partes precisam concordar, agentes paralelos tomam decisões incompatíveis porque não enxergam o contexto uns dos outros; prefira um agente só, ou paralelismo apenas na leitura.

E contenha falhas: o sub-agente que não termina ou erra devolve um resultado com **status** (`ok`, `incompleto`, `erro`), não uma exceção que derruba o principal. Dê a ele os mesmos limites de passos, tokens e tempo, e um teto **menor** que o do pai.

## Armadilhas comuns

- **Passar o histórico inteiro ao sub-agente.** Perde o isolamento, o ganho e talvez privacidade.
- **Esquecer de somar o custo do sub-agente** no orçamento do principal.
- **Resumo sem teto**, devolvendo páginas ao contexto que você queria proteger.
- **Agentes em paralelo escrevendo no mesmo recurso**, sem coordenação.
- **Profundidade ilimitada.** Sub-agente que cria sub-agentes: limite a profundidade em 1 ou 2.

## Checklist de domínio

- [ ] Você decide se uma tarefa pede divisão (independência, volume descartável, paralelismo) ou não
- [ ] Você isola o contexto do sub-agente e limita o tamanho do que volta
- [ ] Você devolve status, resumo e tokens gastos, e soma o custo no orçamento do pai
- [ ] Você mantém a ordem dos resultados em execução paralela
- [ ] Você nomeia o risco de perda de informação na passagem de resultados

## Para ir além

- [Anthropic: How we built our multi-agent research system](https://www.anthropic.com/engineering/built-multi-agent-research-system)
- [Anthropic: Building effective agents](https://www.anthropic.com/engineering/building-effective-agents)
- [Cognition: Don't Build Multi-Agents](https://cognition.ai/blog/dont-build-multi-agents)
- [Python: ThreadPoolExecutor](https://docs.python.org/3/library/concurrent.futures.html#threadpoolexecutor)
