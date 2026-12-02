> **Em uma frase:** código não consome prosa, consome dados com formato garantido; então você descreve o formato com JSON Schema, valida a resposta com pydantic e, se falhar, devolve o erro ao modelo para uma correção com limite de tentativas.

## O problema

Um modelo responde bem em texto livre, mas o seu sistema precisa de `categoria`, `urgencia`, uma lista de itens. Se você faz `json.loads(resposta)` e confia, funciona em 95% das chamadas e quebra no resto: o modelo escreve "Claro! Aqui está:" antes do JSON, troca um campo por sinônimo, devolve `"urgencia": "alta"` onde esperava número, ou corta a resposta no meio por causa do `max_tokens`. Como em qualquer fronteira de sistema, a regra é a mesma do backend que você já faz: **valide tudo que entra**. A saída do modelo é entrada não confiável.

## Como funciona

### Três níveis de garantia

| Nível | Como | Garantia |
|---|---|---|
| Só prompt | "responda em JSON neste formato" | nenhuma: é um pedido |
| Modo JSON | o provedor força um JSON sintaticamente válido | sintaxe sim, formato não |
| Saída estruturada | você envia um JSON Schema e o decodificador é restrito a ele | formato, nos provedores que suportam |

Mesmo no nível mais forte, valide do seu lado: o schema aceito por cada provedor cobre só um subconjunto do JSON Schema, restrições como `maximum` podem não ser aplicadas, e trocar de provedor muda a garantia. A validação no cliente é o que torna o sistema portável.

### O schema vem do tipo

Escrever JSON Schema à mão duplica o contrato. Com pydantic o tipo Python é a fonte única: ele valida e gera o schema que você manda ao provedor.

```python
import json
from typing import Literal

from pydantic import BaseModel, Field


class Ticket(BaseModel):
    categoria: Literal["bug", "cobranca", "duvida", "nao_sei"]
    urgencia: int = Field(ge=1, le=5)
    resumo: str = Field(max_length=80)


print(json.dumps(Ticket.model_json_schema(), ensure_ascii=False))
# {"properties": {"categoria": {"enum": ["bug", "cobranca", "duvida", "nao_sei"], "title": "Categoria", "type": "string"},
#  "urgencia": {"maximum": 5, "minimum": 1, "title": "Urgencia", "type": "integer"},
#  "resumo": {"maxLength": 80, ...}}, "required": ["categoria", "urgencia", "resumo"], "title": "Ticket", "type": "object"}
```

Repare no `"nao_sei"` dentro do enum. É uma decisão de design: um classificador de conjunto fechado **precisa** de uma saída de escape, senão o modelo é obrigado a escolher um rótulo errado quando o texto não se encaixa em nenhum.

### Validar e ler o erro

`model_validate_json` junta duas verificações (é JSON? tem o formato certo?) e levanta `ValidationError` com a lista de problemas, cada um com o caminho do campo (`loc`) e uma mensagem:

```python
from pydantic import ValidationError

ruim = '{"categoria": "problema", "urgencia": 9, "resumo": "App fecha"}'
try:
    Ticket.model_validate_json(ruim)
except ValidationError as erro:
    for e in erro.errors():
        print(".".join(map(str, e["loc"])), "->", e["msg"])
# categoria -> Input should be 'bug', 'cobranca', 'duvida' or 'nao_sei'
# urgencia -> Input should be less than or equal to 5
try:
    Ticket.model_validate_json("claro! aqui está o json")
except ValidationError as erro:
    print(erro.errors()[0]["type"])   # json_invalid
```

Essas mensagens são boas para humanos e **também para o modelo**, o que leva ao próximo padrão.

### Reparo com limite

Quando a validação falha, devolva ao modelo a resposta ruim e a lista de erros, e peça a correção. Resolve a maioria dos casos com uma chamada extra. O limite é obrigatório: sem ele, um modelo que insiste no erro vira um laço que gasta dinheiro. Dois reparos costumam bastar; se não resolveu, o problema está no prompt ou no schema, e repetir mais vezes não ajuda.

```python
from pwai import Message, ScriptedModel
from pydantic import ValidationError


def extrair(modelo, mensagens, max_reparos=2):
    conversa = list(mensagens)                       # não muta a lista do chamador
    for tentativa in range(1, max_reparos + 2):
        bruto = modelo.chat(conversa, temperature=0).message.content
        try:
            return Ticket.model_validate_json(bruto), tentativa
        except ValidationError as erro:
            if tentativa > max_reparos:
                raise                                 # esgotou: falha explícita
            problemas = "\n".join(f"- {'.'.join(map(str, e['loc']))}: {e['msg']}" for e in erro.errors())
            conversa += [Message("assistant", bruto), Message("user", f"Corrija:\n{problemas}")]


modelo = ScriptedModel([ruim, '{"categoria": "bug", "urgencia": 4, "resumo": "App fecha ao abrir"}'])
ticket, tentativas = extrair(modelo, [Message("user", "O app fecha quando abro, urgente!")])
print(ticket, tentativas)
# categoria='bug' urgencia=4 resumo='App fecha ao abrir' 2
print(modelo.calls[1].messages[-1].content)
# Corrija:
# - categoria: Input should be 'bug', 'cobranca', 'duvida' or 'nao_sei'
# - urgencia: Input should be less than or equal to 5
```

## Na prática

Desenhe o schema pensando no **modelo**, não só no consumidor: nomes de campo autoexplicativos, `description` nos campos mais ambíguos, enums fechados com escape e o menor número de campos opcionais. Campos novos em schemas com muitos itens aumentam a taxa de erro; prefira dois passos simples (extrair, depois derivar) a um schema enorme.

Quando a validação final falha, decida o que o produto faz: fila de revisão humana, resposta padrão, nova tentativa com outro modelo. Registre a taxa de reparo: se 30% das chamadas precisam de reparo, o prompt está fraco, e cada reparo é uma chamada paga a mais com latência dobrada.

## Armadilhas comuns

- **Parsear sem validar.** `json.loads` aceita `"urgencia": "alta"`. O erro só aparece três funções depois, longe da causa.
- **Ignorar `finish_reason == "length"`.** JSON cortado dá `json_invalid`; reparar não resolve, o certo é aumentar `max_tokens` ou encurtar a saída.
- **Reparo sem limite.** Dois ou três no máximo, e a falha final precisa ser tratada.
- **Aceitar rótulo fora do conjunto.** Em classificação, rótulo desconhecido vira `nao_sei`, não uma exceção que derruba o fluxo nem um palpite.
- **Schema com restrição que o provedor ignora.** Confirme no cliente, sempre.

## Checklist de domínio

- [ ] Você gera o JSON Schema a partir de um modelo pydantic
- [ ] Você lê um `ValidationError` e extrai campo e mensagem
- [ ] Você implementa reparo com mensagem de erro e limite de tentativas
- [ ] Você inclui uma saída de escape em classificações de conjunto fechado

## Para ir além

- [Structured Outputs na documentação da OpenAI](https://platform.openai.com/docs/guides/structured-outputs)
- [pydantic: JSON Schema](https://docs.pydantic.dev/latest/concepts/json_schema/)
- [pydantic: tratamento de erros de validação](https://docs.pydantic.dev/latest/errors/validation_errors/)
- [Understanding JSON Schema](https://json-schema.org/understanding-json-schema)
