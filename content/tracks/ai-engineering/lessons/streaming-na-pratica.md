> **Em uma frase:** streaming entrega a resposta em pedaços à medida que o modelo gera, o que derruba a latência percebida de segundos para centenas de milissegundos, mas troca uma resposta pronta por um fluxo de deltas que você precisa montar, interromper e fechar.

## O problema

Um modelo gera um token por vez. Uma resposta de 400 tokens leva vários segundos, e sem streaming o usuário olha para um spinner até o último token. Com streaming, o primeiro pedaço aparece em geral em menos de um segundo e a pessoa começa a ler enquanto o resto é gerado. O ganho é de **percepção** (o tempo total quase não muda), mas é o que separa um chat que parece vivo de um que parece travado.

O custo é de engenharia: você deixa de ter um objeto `resposta` e passa a ter um iterador de eventos parciais. Texto chega fatiado em lugares arbitrários, uma chamada de ferramenta chega com o JSON dos argumentos picado, a conexão pode cair no meio, e o usuário pode clicar em "Parar" enquanto o provedor continua gerando (e cobrando).

## Como funciona

### O protocolo

A maioria dos provedores usa *Server-Sent Events* (SSE): uma resposta HTTP que fica aberta e envia linhas `data: {...}` até o fim. Cada evento é um **delta**, e o SDK transforma isso em um iterador. O formato varia, mas o conteúdo é sempre o mesmo: pedaços de texto, pedaços de chamadas de ferramenta (com `index`, `id`, `name` e um trecho do JSON dos argumentos) e, no fim, o motivo de término (`stop`, `tool_calls`, `length`) e muitas vezes o uso de tokens.

Para os exemplos usamos um gerador que imita esse fluxo. Em produção seria `for delta in cliente.stream(...)`, ilustrativo e específico do SDK.

### Montar a resposta parcial

Duas regras: concatene o texto na ordem, e **não interprete o JSON dos argumentos antes do fim**, porque durante o stream ele está pela metade.

```python
import json


def fluxo():
    """Imita o stream de um provedor: texto fatiado e uma chamada de ferramenta fragmentada."""
    yield {"texto": "Vou "}
    yield {"texto": "consultar."}
    yield {"tool": {"index": 0, "id": "c1", "name": "buscar_pedido"}}
    yield {"tool": {"index": 0, "args": '{"numero":'}}
    yield {"tool": {"index": 0, "args": ' 4821}'}}
    yield {"fim": "tool_calls"}


texto, ferramentas, motivo = [], {}, None
for delta in fluxo():
    if "texto" in delta:
        texto.append(delta["texto"])
        print("tela:", "".join(texto))         # atualiza a interface a cada pedaço
    if "tool" in delta:
        t = delta["tool"]
        f = ferramentas.setdefault(t["index"], {"id": None, "name": None, "args": []})
        f["id"] = t.get("id", f["id"])
        f["name"] = t.get("name", f["name"])
        f["args"].append(t.get("args", ""))
    if "fim" in delta:
        motivo = delta["fim"]

for f in ferramentas.values():
    print(f["name"], json.loads("".join(f["args"])), motivo)
# tela: Vou
# tela: Vou consultar.
# buscar_pedido {'numero': 4821} tool_calls
```

Se o motivo vier como `length`, os argumentos podem estar cortados e o `json.loads` vai falhar: trate como erro explícito, não como dado vazio. Duas chamadas de ferramenta pedidas juntas chegam **intercaladas**, por isso o agrupamento por `index`. O exercício desta aula pede esse montador completo.

### Cancelar de verdade

Parar de ler o stream não encerra a geração no provedor. Se você só faz `break`, a conexão pode continuar aberta, o modelo segue produzindo e a conta continua subindo. É preciso **fechar** o stream (`close()` num gerador, sair do `with` do SDK, cancelar a tarefa assíncrona). O gerador abaixo avisa quando é fechado:

```python
from pwai import count_tokens


def stream_lento():
    entregues = 0
    try:
        for fatia in ["Era ", "uma ", "vez ", "um ", "gato ", "muito ", "curioso"]:
            entregues += 1
            yield fatia
    finally:
        print(f"(provedor avisado: geração encerrada após {entregues} fatias)")


def consumir(fatias, max_tokens):
    texto = ""
    for fatia in fatias:
        texto += fatia
        if count_tokens(texto) >= max_tokens:
            fatias.close()                        # sem isto, a geração continuaria por trás
            return texto, True
    return texto, False


print(consumir(stream_lento(), max_tokens=3))
# (provedor avisado: geração encerrada após 3 fatias)
# ('Era uma vez ', True)
```

Note que a contagem é feita sobre o texto **acumulado**: uma palavra pode vir partida entre dois deltas, e contar cada fatia separadamente erra o limite.

## Na prática

Pontos que pesam em produção:

- **Mede-se o TTFT** (*time to first token*) além da latência total; é a métrica que o usuário sente. Se o TTFT sobe, o problema costuma estar na fila do provedor ou num prompt enorme, não na geração.
- **Proxies e CDNs** podem acumular a resposta e entregar tudo de uma vez, anulando o streaming. Desligue o buffering no proxy reverso para essas rotas e envie um comentário de *keep-alive* periódico.
- **Erro no meio do stream** é normal: o HTTP já respondeu 200 e a falha chega como evento ou como queda de conexão. Guarde o texto parcial, mostre o estado ao usuário e defina se repete do zero (a resposta pode divergir) ou continua.
- **Stream não combina com validação de saída estruturada**: o JSON só é validável no fim. Para extração, normalmente você não precisa de streaming; use-o onde há uma pessoa lendo.

Quando não usar: tarefas em lote, extração e qualquer chamada em que o resultado só importa inteiro.

## Armadilhas comuns

- **`break` sem fechar.** A geração continua no provedor. Feche o stream, em `finally` ou com `with`.
- **`json.loads` por delta.** O JSON parcial não é válido; só converta no fim.
- **Contar tokens por fatia.** Conte o acumulado.
- **Atualizar a interface a cada token.** Em respostas longas isso sobrecarrega o navegador; agrupe por quadro de animação ou a cada poucas dezenas de milissegundos.
- **Ignorar o fim anormal.** Sem o evento de término, a resposta está incompleta; não a trate como pronta.

## Checklist de domínio

- [ ] Você monta texto e chamadas de ferramenta a partir de deltas
- [ ] Você sabe por que cancelar exige fechar o stream
- [ ] Você mede TTFT e distingue de latência total
- [ ] Você trata erro no meio do stream e fim sem evento de término

## Para ir além

- [Streaming na documentação da Anthropic](https://docs.anthropic.com/en/docs/build-with-claude/streaming)
- [Streaming de respostas na documentação da OpenAI](https://platform.openai.com/docs/guides/streaming-responses)
- [MDN: usando Server-Sent Events](https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events/Using_server-sent_events)
