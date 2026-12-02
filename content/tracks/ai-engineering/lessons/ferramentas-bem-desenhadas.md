> **Em uma frase:** uma ferramenta é o contrato entre um leitor probabilístico (o modelo) e o seu código determinístico; nome, descrição, schema e mensagens de erro são **prompt**, e é neles que a maioria dos agentes ganha ou perde.

## O problema

O modelo escolhe a ferramenta lendo só o que você escreveu: o nome, a descrição e o schema dos parâmetros. Duas ferramentas chamadas `buscar` e `pesquisar` com descrições vagas vão ser confundidas. Um parâmetro `data` sem formato vai receber "ontem". Um erro `KeyError: 'P-1042'` não ensina nada. E uma ferramenta que reembolsa sem chave de idempotência cobra duas vezes quando o harness repete a chamada. Projetar ferramentas é projetar uma **API para um cliente que lê português**, não código para um programador.

## Como funciona

### Nome, descrição e schema

- **Nome**: verbo + objeto, específico (`consultar_pedido`, `buscar_pedidos_do_cliente`). Evite nomes que se sobrepõem.
- **Descrição**: diz **quando usar e quando não usar**, e o que devolve. É a instrução de roteamento.
- **Parâmetros**: tipos restritos (`enum`, `minimum`, formato no `description`) em vez de texto livre. Quanto menos o modelo precisa inventar, menos inventa.
- **Retorno**: só o necessário. Cada campo devolvido volta ao contexto em **todos** os passos seguintes.

Com pydantic o schema sai do tipo, a mesma técnica da aula de saída estruturada:

```python
import json
from typing import Literal

from pydantic import BaseModel, Field

from pwai import ToolSpec


class BuscarPedidos(BaseModel):
    cliente_id: str = Field(description="Id do cliente, formato C-NNNN")
    status: Literal["aberto", "enviado", "entregue"] | None = Field(default=None, description="Filtra por status; omita para todos")
    limite: int = Field(default=5, ge=1, le=20, description="Máximo de pedidos devolvidos")


def spec_de(nome, descricao, modelo_args):
    schema = modelo_args.model_json_schema()
    schema.pop("title", None)
    return ToolSpec(nome, descricao, schema)


spec = spec_de(
    "buscar_pedidos",
    "Lista os pedidos de UM cliente, do mais recente ao mais antigo. Não use para consultar um pedido pelo número (use consultar_pedido).",
    BuscarPedidos,
)
print(spec.parameters["required"], spec.parameters["properties"]["limite"]["maximum"])
print(json.dumps(spec.parameters["properties"]["status"]["anyOf"][0], ensure_ascii=False))
# ['cliente_id'] 20
# {"enum": ["aberto", "enviado", "entregue"], "type": "string"}
```

Repare no `maximum` de `limite`: sem teto, o modelo pede 500 pedidos e você paga os tokens de volta. Lembre também que provedores aceitam só um **subconjunto** do JSON Schema; por isso a validação no seu lado (exercício) continua obrigatória.

### Erros que ensinam

Quando o argumento está errado, o erro é a **única** chance de o modelo se corrigir sem você. Devolva estrutura: um código estável, o que estava errado e **o que fazer a seguir**.

```python
import json

PEDIDOS = {"P-1042": {"status": "enviado"}, "P-1043": {"status": "aberto"}}


def consultar_pedido(pedido_id: str) -> dict:
    if pedido_id in PEDIDOS:
        return {"ok": True, "pedido": PEDIDOS[pedido_id]}
    return {
        "ok": False,
        "erro": "pedido_nao_encontrado",
        "dica": "O id tem o formato P-NNNN. Para listar os pedidos do cliente use buscar_pedidos.",
        "parecidos": [p for p in PEDIDOS if pedido_id in p],
    }


print(json.dumps(consultar_pedido("1042"), ensure_ascii=False))
print(json.dumps(consultar_pedido("P-1042"), ensure_ascii=False))
# {"ok": false, "erro": "pedido_nao_encontrado", "dica": "O id tem o formato P-NNNN. Para listar os pedidos do cliente use buscar_pedidos.", "parecidos": ["P-1042"]}
# {"ok": true, "pedido": {"status": "enviado"}}
```

Compare com devolver `None` ou levantar `KeyError`: o modelo ou desiste ou inventa outro id. Com a `dica`, a tentativa seguinte costuma acertar.

### Efeitos colaterais: idempotência e permissão

Ferramentas de **leitura** podem ser repetidas à vontade. As de **escrita** (reembolsar, enviar e-mail, apagar) precisam de três coisas: uma **chave de idempotência** (o harness pode repetir a chamada, e o modelo também), uma **permissão** conferida no código (aula 7) e, quando o custo do erro é alto, uma **aprovação humana**. A chave vem do `tool_call_id` ou de uma combinação estável dos argumentos, nunca de um valor novo a cada tentativa.

```python
reembolsos = {}


def reembolsar(pedido_id: str, valor: float, chave_idempotencia: str) -> dict:
    if chave_idempotencia in reembolsos:
        return {"ok": True, "reembolso_id": reembolsos[chave_idempotencia], "repetido": True}
    reembolsos[chave_idempotencia] = f"R-{len(reembolsos) + 1:03d}"
    return {"ok": True, "reembolso_id": reembolsos[chave_idempotencia], "repetido": False}


print(reembolsar("P-1042", 80.0, "call_9"))
print(reembolsar("P-1042", 80.0, "call_9"), len(reembolsos))
# {'ok': True, 'reembolso_id': 'R-001', 'repetido': False}
# {'ok': True, 'reembolso_id': 'R-001', 'repetido': True} 1
```

## Na prática

**Detalhe de produção:** as `ToolSpec` vão em **toda** chamada, e contam como tokens de entrada. Vinte ferramentas com 150 tokens de schema cada somam 3 mil tokens por passo, antes da conversa começar, e quanto mais ferramentas, pior a escolha do modelo. Entregue poucas ferramentas por tarefa (por papel ou por fase) e prefira poucas ferramentas **mais capazes** a dezenas minúsculas. Trate descrição como código: mudou o texto, rode os casos de avaliação de escolha de ferramenta.

Na ponte com Java: o equivalente a `@Tool` no Spring AI ou no LangChain4j gera esse mesmo schema a partir da assinatura do método. Funciona bem, mas a **descrição** continua sendo escrita por você e é a parte que mais pesa.

## Armadilhas comuns

- **Descrição que só repete o nome** ("consulta pedido"). Diga quando usar e quando não.
- **Texto livre onde cabe `enum`.** O modelo escreve "enviado!" e o seu `if` falha.
- **Erro como exceção crua.** Converta em resultado estruturado com dica; reserve a exceção para falhas do sistema.
- **Retorno gigante.** Pagina, filtra e devolve só campos úteis.
- **Escrita sem idempotência**, ou com a chave gerada dentro do laço de retry.

## Checklist de domínio

- [ ] Você escreve nome e descrição que separam ferramentas parecidas
- [ ] Você gera o schema a partir de um tipo e restringe com `enum` e limites
- [ ] Você devolve erros com código, causa e próxima ação
- [ ] Você protege ferramentas de escrita com chave de idempotência, permissão e aprovação
- [ ] Você estima o custo em tokens do conjunto de ferramentas oferecido

## Para ir além

- [Anthropic: Writing effective tools for agents](https://www.anthropic.com/engineering/writing-tools-for-agents)
- [Anthropic: visão geral de tool use](https://docs.anthropic.com/en/docs/agents-and-tools/tool-use/overview)
- [OpenAI: function calling](https://platform.openai.com/docs/guides/function-calling)
- [Understanding JSON Schema](https://json-schema.org/understanding-json-schema)
