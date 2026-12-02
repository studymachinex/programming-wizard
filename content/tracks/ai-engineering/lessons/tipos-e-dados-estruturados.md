> **Em uma frase:** type hints documentam e deixam ferramentas checarem o código, `dataclass`, `Enum` e `Protocol` modelam o domínio sem cerimônia, e o pydantic transforma entrada de fora (JSON, resposta de modelo) em objetos validados, com erros que dizem o que está errado.

## O problema

Em Java o compilador recusa `int x = "abc"`. Em Python nada impede você de passar uma `str` onde esperava um `float`: o erro só aparece em produção, três funções depois, como um `TypeError` longe da causa. Quando o dado vem de um modelo de linguagem a coisa piora, porque a saída é texto livre que *parece* JSON: um campo some, um número chega como `"129,90"`, um valor fora do conjunto permitido aparece. Você precisa de duas coisas: um jeito de **descrever** os tipos (para leitura e ferramentas) e um jeito de **validar** o que entra de fora do seu código (em tempo de execução, onde os tipos não valem nada sozinhos).

## Como funciona

### Type hints: documentação que ferramentas leem

Anotações como `def f(x: int) -> str` **não são verificadas pelo interpretador**. Elas servem a editores e a verificadores estáticos (mypy, pyright) e ao próprio código que inspeciona tipos. Os mais usados hoje: `list[int]`, `dict[str, float]`, `tuple[str, ...]` (tupla de qualquer tamanho), `X | None` (opcional, no lugar de `Optional[X]`) e `Callable[[int], str]`. Pense nelas como os genéricos do Java, só que sem apagamento e sem compilação que barre.

### dataclass, Enum e Protocol

Uma `dataclass` gera `__init__`, `__repr__` e `__eq__` a partir dos campos: é o `record` do Java. Com `frozen=True` vira imutável (atribuir levanta `FrozenInstanceError`); com `slots=True` usa menos memória. Valor padrão mutável exige `field(default_factory=...)` (a armadilha da aula 1). O `Enum` define um conjunto fechado de valores, e o `Protocol` descreve **tipagem estrutural**: qualquer classe que tenha os métodos certos serve, sem `implements`.

```python
from dataclasses import dataclass
from enum import Enum
from typing import Protocol


class Papel(Enum):
    SISTEMA = "system"
    USUARIO = "user"
    ASSISTENTE = "assistant"


@dataclass(frozen=True, slots=True)
class Mensagem:
    papel: Papel
    texto: str
    tags: tuple[str, ...] = ()


class Modelo(Protocol):
    def responder(self, mensagens: list[Mensagem]) -> str: ...


class ModeloEco:  # não herda de nada: só tem o método certo
    def responder(self, mensagens: list[Mensagem]) -> str:
        return "eco: " + mensagens[-1].texto


def perguntar(modelo: Modelo, texto: str) -> str:
    return modelo.responder([Mensagem(Papel.USUARIO, texto)])


print(perguntar(ModeloEco(), "oi"))   # eco: oi
msg = Mensagem(Papel.USUARIO, "oi")
try:
    msg.texto = "outro"
except AttributeError as erro:
    print(type(erro).__name__)        # FrozenInstanceError
print(Papel("user"), msg)
```

`Papel("user")` busca o membro pelo **valor**; um valor desconhecido levanta `ValueError`, o que é perfeito para rejeitar um papel inventado. A ponte com Java: `Protocol` ocupa o lugar da `interface` que você escreveria só para poder injetar um falso nos testes. Aqui o falso é qualquer objeto com o método `responder`.

### pydantic: validar o que vem de fora

Hints não validam. O **pydantic v2** lê as anotações de uma classe `BaseModel` e **valida e converte** os dados na construção. É o Bean Validation + Jackson do ecossistema Python, e é a base de quase todo código que lida com saída estruturada de LLM.

```python
from pydantic import BaseModel, Field, ValidationError, field_validator


class Extracao(BaseModel):
    cliente: str = Field(min_length=1)
    valor: float = Field(gt=0)
    moeda: str = "BRL"

    @field_validator("moeda")
    @classmethod
    def moeda_em_maiusculas(cls, v: str) -> str:
        return v.upper()


ok = Extracao.model_validate_json('{"cliente": "Ana", "valor": "129.90", "moeda": "brl"}')
print(ok)                                  # valor virou float, moeda virou BRL
try:
    Extracao.model_validate({"cliente": "", "valor": -5})
except ValidationError as erro:
    for e in erro.errors():
        print(e["loc"], e["type"])         # onde e por quê, para cada campo
print(Extracao.model_json_schema()["required"])
```

Três usos que você vai repetir: `model_validate_json` para ler a resposta do modelo; `erro.errors()` (lista estruturada) para montar a mensagem de reparo que volta ao modelo; e `model_json_schema()` para gerar o JSON Schema que o provedor usa para restringir a saída.

## Na prática

Regra de ouro: **dataclass dentro, pydantic na fronteira**. Dentro do seu domínio, onde você controla quem constrói os objetos, uma `dataclass` basta e é mais leve. Em toda fronteira com o mundo (corpo de requisição, arquivo de configuração, resposta de modelo) use pydantic, valide uma vez ali e passe objetos confiáveis para dentro. Um `Protocol` fica entre camadas que você quer trocar (repositório, cliente de modelo, relógio), e um `Enum` substitui strings mágicas como `"user"` e `"assistant"`.

O detalhe que só aparece em produção: o pydantic, por padrão, **converte** (modo *lax*). `"129.90"` vira `129.9` e `"1"` vira `True` num campo `bool`; para um campo de dinheiro isso costuma ser desejável, mas num campo que não admite coerção use `ConfigDict(strict=True)`. E por padrão campos extras são **ignorados em silêncio**: se o modelo inventa `"desconto"` e você não declarou, o dado some sem erro. Quando o contrato é fechado, use `model_config = ConfigDict(extra="forbid")` e o campo inventado vira um erro que você pode devolver ao modelo.

## Armadilhas comuns

- **Confiar nos type hints em runtime.** Eles não validam nada; dados externos passam por pydantic ou por validação manual.
- **Default mutável em dataclass** (`tags: list = []`): o Python recusa `list`, `dict` e `set`, mas instâncias de classes próprias escapam. Use `field(default_factory=...)`.
- **Herdar de `Protocol` achando que é obrigatório.** A graça é não herdar. Para `isinstance`, marque com `@runtime_checkable` (e lembre que ele só confere a existência dos métodos, não as assinaturas).
- **`Optional[X]` sem `None` tratado.** `X | None` obriga a pensar no caso vazio; trate-o com `is None`, não com truthiness.
- **Mensagens de erro do pydantic mostradas ao usuário final.** Elas são para você e para o modelo (reparo), não para a tela.

## Checklist de domínio

- [ ] Você explica por que um type hint não impede `f("texto")` de rodar
- [ ] Você escolhe entre `dataclass` e `BaseModel` pela origem do dado
- [ ] Você modela um conjunto fechado com `Enum` e converte texto externo com tratamento do `ValueError`
- [ ] Você troca uma implementação por outra usando `Protocol`, sem herança
- [ ] Você lê `ValidationError.errors()` e sabe que `extra` precisa ser `forbid` para barrar campos inventados

## Para ir além

- [Documentação do módulo dataclasses](https://docs.python.org/3/library/dataclasses.html)
- [PEP 544: Protocols, subtipagem estrutural](https://peps.python.org/pep-0544/)
- [Pydantic: modelos](https://docs.pydantic.dev/latest/concepts/models/)
- [Pydantic: validadores](https://docs.pydantic.dev/latest/concepts/validators/)
