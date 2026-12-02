> **Em uma frase:** uma chamada a um modelo de chat é uma lista de mensagens com papéis mais alguns parâmetros, o modelo não tem memória entre chamadas, e o prompt que você escreve é código de produção: precisa de versão, variáveis e revisão.

## O problema

Você já integrou dezenas de APIs HTTP. Uma API de LLM parece só mais uma: manda JSON, recebe JSON. As diferenças aparecem na conta e no comportamento. A resposta não é uma função pura do pedido, o "estado" da conversa não existe no servidor (você reenvia tudo a cada chamada), e o custo cresce com o tamanho do que você manda, não com o número de requisições. Quem trata o prompt como uma string solta no meio do código descobre isso tarde: a qualidade cai numa terça-feira e ninguém sabe qual texto estava rodando.

## Como funciona

### Mensagens e papéis

Quase todo provedor aceita uma lista de mensagens, cada uma com um **papel** (`role`):

| Papel | Quem escreve | Para que serve |
|---|---|---|
| `system` | você, o desenvolvedor | regras, tom, formato de saída, o que nunca fazer |
| `user` | a pessoa (ou o seu código, em nome dela) | a pergunta e os dados da tarefa |
| `assistant` | o modelo | respostas anteriores, que você reenvia como histórico |
| `tool` | seu código | resultado de uma ferramenta que o modelo pediu (aula de agentes) |

A forma exata do JSON muda entre provedores (alguns tiram o `system` da lista e o passam num campo à parte), mas o modelo mental é o mesmo. Nas aulas e exercícios desta trilha usamos o tipo `Message` da `pwai`, que segue esse formato comum, e o `ScriptedModel`, um modelo falso que devolve respostas de um roteiro. Código real com um provedor tem este formato:

```python
# ilustrativo: "cliente" é o SDK do provedor que você usa; os nomes variam entre SDKs
resposta = cliente.chat(
    model="nome-do-modelo",
    messages=[
        {"role": "system", "content": "Você é um assistente de suporte. Responda em uma frase."},
        {"role": "user", "content": "Qual é a capital da França?"},
    ],
    temperature=0,
    max_tokens=50,
)
```

Executável aqui, com o modelo roteirizado:

```python
from pwai import Message, ScriptedModel, count_message_tokens

modelo = ScriptedModel(["Paris."])
mensagens = [
    Message("system", "Você é um assistente de suporte. Responda em uma frase."),
    Message("user", "Qual é a capital da França?"),
]
resposta = modelo.chat(mensagens, temperature=0, max_tokens=50)
print(resposta.message.content, resposta.finish_reason, resposta.usage)
# Paris. stop Usage(prompt_tokens=34, completion_tokens=3)
print(modelo.calls[0].params)
# {'temperature': 0, 'max_tokens': 50}
```

### Parâmetros que importam

- **`temperature`**: controla o sorteio do próximo token. Perto de 0 a saída fica estável; valores altos variam mais. Para extração, classificação e qualquer coisa que você vai comparar em teste, use 0. Cuidado: 0 **reduz** a variação, não a elimina (arredondamento em GPU e atualizações do modelo mudam respostas). Não escreva código que dependa de saída idêntica entre execuções.
- **`max_tokens`**: teto da resposta. Se a resposta bater nele, o `finish_reason` vem como `length` (e não `stop`) e o texto está **cortado**. Trate isso como erro: um JSON cortado no meio quebra o parser.
- **`stop`, `top_p`, `seed`**: existem e variam por provedor. Ajuste um parâmetro de cada vez e meça; mexer em `temperature` e `top_p` juntos dificulta saber o que causou a mudança.

### Sem memória: o histórico é seu

O servidor não guarda a conversa. A cada turno você reenvia o prompt de sistema e **todo** o histórico. Isso tem uma consequência de custo que surpreende: a soma dos tokens de entrada de uma conversa cresce de forma quadrática com o número de turnos. Medindo com a contagem aproximada da `pwai`:

```python
from pwai import Message, count_message_tokens

SISTEMA = Message("system", "Você é o suporte de uma loja. Responda curto e cite o prazo quando houver.")
historico = [SISTEMA]
acumulado = 0
for turno in range(1, 7):
    historico.append(Message("user", f"Pergunta {turno} sobre o meu pedido de ontem, por favor."))
    custo = count_message_tokens(historico)   # entrada cobrada neste turno
    acumulado += custo
    historico.append(Message("assistant", "Resposta curta com o prazo de entrega informado."))
    print(turno, custo, acumulado)
# 1 48 48 | 2 88 136 | 3 128 264 | 4 168 432 | 5 208 640 | 6 248 888
```

No sexto turno cada chamada manda 248 tokens, e a soma já passou de 880, embora a pessoa só tenha digitado seis frases curtas. Com respostas longas e prompts de sistema de milhares de tokens, é aqui que a fatura sai do controle. A aula seguinte trata de quanto histórico manter.

### O prompt como código versionado

Um prompt tem as mesmas propriedades de uma consulta SQL ou de um arquivo de configuração: muda o comportamento, tem variáveis e se quebra em silêncio. Trate-o como código: texto em arquivo (não escondido em concatenações), variáveis explícitas, um número de versão e uma **impressão digital** (hash curto) gravada em cada log de chamada.

```python
import hashlib
from dataclasses import dataclass
from string import Template


@dataclass(frozen=True)
class Prompt:
    nome: str
    versao: int
    texto: str

    @property
    def impressao(self) -> str:
        return hashlib.sha256(self.texto.encode("utf-8")).hexdigest()[:8]

    def render(self, **variaveis: str) -> str:
        return Template(self.texto).substitute(variaveis)  # variável faltando -> KeyError


TRIAGEM_V2 = Prompt("triagem", 2, "Classifique o ticket em ${rotulos}. Responda só com o rótulo.")
print(TRIAGEM_V2.render(rotulos="bug, duvida, cobranca"))
# Classifique o ticket em bug, duvida, cobranca. Responda só com o rótulo.
print(TRIAGEM_V2.nome, TRIAGEM_V2.versao, TRIAGEM_V2.impressao)
# triagem 2 4761a734
```

`Template.substitute` levanta `KeyError` quando falta variável, o que é melhor que mandar `{rotulos}` literal ao modelo. Note que o `frozen=True` impede alterar a versão depois de criada.

## Na prática

O que vai no log de cada chamada: nome e versão do prompt, impressão digital, modelo, parâmetros, tokens de entrada e saída, latência e `finish_reason`. Com isso, "a qualidade caiu" vira uma consulta: qual versão estava ativa, com quantos `length`. Mantenha os prompts em arquivos revisados por pull request e rode seu conjunto de casos antes de promover uma versão (módulo de avaliação).

Quando usar um prompt de sistema longo: regras estáveis e muitas. Quando evitar: tudo que muda por requisição pertence à mensagem do usuário, para que o prefixo fique idêntico entre chamadas (os provedores que oferecem cache de prompt só reaproveitam prefixos iguais).

## Armadilhas comuns

- **Ignorar `finish_reason`.** `length` significa resposta cortada. Verifique antes de parsear.
- **`temperature=0` como garantia.** Reduz a variação; testes de integração com modelo real precisam de tolerância, e testes unitários usam modelo roteirizado.
- **Concatenar entrada do usuário dentro do prompt de sistema.** Mistura instrução com dado não confiável. Dados vão na mensagem do usuário, delimitados (próxima aula).
- **Histórico sem limite.** O custo por turno cresce até estourar a janela de contexto.

## Checklist de domínio

- [ ] Você explica por que o histórico precisa ser reenviado e o que isso faz com o custo
- [ ] Você sabe o que é `finish_reason: length` e como tratá-lo
- [ ] Você monta mensagens com papéis corretos e testa com `ScriptedModel`
- [ ] Você versiona prompts e registra a impressão digital nos logs

## Para ir além

- [Documentação de geração de texto da OpenAI](https://platform.openai.com/docs/guides/text)
- [Messages API da Anthropic](https://docs.anthropic.com/en/api/messages)
- [Módulo `string.Template` do Python](https://docs.python.org/3/library/string.html#template-strings)
