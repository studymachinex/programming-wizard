> **Em uma frase:** em Python, variáveis são etiquetas coladas em objetos (não caixas tipadas), e quase todo bug que pega um dev Java vem de esquecer isso: mutabilidade compartilhada, `None` confundido com falso e `==` trocado por `is`.

## O problema

Você escreve Java há anos e sabe ler código Python: parece pseudocódigo. O problema é que a sintaxe parecida esconde um modelo de execução diferente, e é nas diferenças que os bugs entram em produção. Um serviço de IA típico é cheio de configuração (temperatura, limite de tokens, lista de ferramentas), de dicionários vindos de JSON e de funções pequenas coladas umas nas outras. É exatamente o terreno onde "tudo é objeto, nomes apontam para objetos" morde.

Esta aula monta o modelo mental certo em cinco ideias. As aulas seguintes (coleções, funções, tipos, async) assumem que ele está firme.

## Como funciona

### Nomes apontam para objetos

Em Java, `int x = 5` reserva um espaço tipado chamado `x`. Em Python, `x = 5` cria (ou reaproveita) um objeto inteiro e cola o nome `x` nele. Atribuir não copia nada:

```python
a = [1, 2, 3]
b = a            # b é outro nome para o MESMO objeto
b.append(4)
print(a)         # [1, 2, 3, 4]

c = list(a)      # cópia rasa: objeto novo, com os mesmos elementos
c.append(5)
print(a, c)      # [1, 2, 3, 4] [1, 2, 3, 4, 5]

print(a is b, a is c, a == c)  # True False False
```

O equivalente Java é uma referência a `ArrayList`: `var b = a` também não copia. A diferença é que, em Python, isso vale para **tudo**, inclusive para os números e as strings, que por sorte são imutáveis e por isso nunca surpreendem.

### Mutável e imutável

| Imutáveis | Mutáveis |
|---|---|
| `int`, `float`, `bool`, `str`, `tuple`, `frozenset`, `None` | `list`, `dict`, `set`, objetos de classes comuns |

Só os mutáveis permitem que uma função altere o que o chamador enviou. Por isso a regra de ouro das APIs Python é: **a função ou devolve um valor novo, ou muta o argumento e devolve `None`** (como `list.sort()`), nunca os dois. `sorted(xs)` devolve lista nova; `xs.sort()` ordena no lugar e retorna `None`. Escrever `ordenado = xs.sort()` é um bug clássico: `ordenado` vira `None`.

### `==` compara valor, `is` compara identidade

`==` chama `__eq__` (como `equals` em Java). `is` pergunta se são o mesmo objeto (como `==` em Java para referências). A pegadinha: o CPython reaproveita inteiros pequenos e algumas strings, então `a is b` pode dar `True` por acidente em testes simples e `False` em produção. Regra prática: use `is` somente com `None`, `True` e `False` (`if x is None`). Para todo o resto, `==`.

### `None` e truthiness

`None` é o `null`. Além dele, Python trata como "falso" qualquer valor vazio ou zero: `0`, `0.0`, `""`, `[]`, `{}`, `set()`. Isso é conveniente (`if mensagens:` testa lista não vazia) e perigoso quando o zero é um valor válido:

```python
def temperatura_efetiva(configurada=None):
    return configurada or 0.7        # BUG: temperatura 0.0 vira 0.7

def temperatura_correta(configurada=None):
    return 0.7 if configurada is None else configurada

print(temperatura_efetiva(0.0))   # 0.7  (o usuário pediu saída determinística!)
print(temperatura_correta(0.0))   # 0.0
```

Esse é o bug de produção que vale guardar: `x or padrão` troca silenciosamente `0`, `""` e `[]` pelo padrão. Em parâmetro de modelo, `temperature=0` é um pedido legítimo de determinismo. Teste contra `None` explicitamente sempre que o zero for um valor possível.

### Tipagem dinâmica, com anotações opcionais

Não há declaração de tipo em tempo de compilação: o erro de tipo aparece quando a linha executa. As anotações (`def total(itens: list[float]) -> float`) são documentação verificável por ferramentas como `mypy`, mas o interpretador as ignora. A aula 4 mostra como transformá-las em validação real com `dataclass` e pydantic. Por ora: escreva anotações em funções públicas, porque elas são o contrato que o Java dava de graça.

## Na prática

O ponto onde o modelo mental mais paga é o **argumento padrão mutável**. O valor padrão é avaliado **uma vez**, quando a função é definida, e fica guardado na própria função:

```python
def registrar(evento, historico=[]):      # armadilha
    historico.append(evento)
    return historico

print(registrar("a"))  # ['a']
print(registrar("b"))  # ['a', 'b']  <- o mesmo objeto, compartilhado entre chamadas

def registrar_ok(evento, historico=None):
    if historico is None:
        historico = []
    historico.append(evento)
    return historico
```

Num servidor de longa duração isso vira vazamento de memória e, pior, **vazamento de dados entre requisições**: o histórico do usuário A aparece na resposta do usuário B. O mesmo vale para uma constante de módulo como `CONFIG_PADRAO = {...}` devolvida e alterada por quem chamou: copie (`dict(CONFIG_PADRAO)`) antes de mexer.

Cópia merece um cuidado extra: `list(xs)`, `xs[:]` e `xs.copy()` são **rasas**. Se os elementos são dicts, a lista nova ainda aponta para os mesmos dicts. Use `copy.deepcopy` quando precisar isolar de verdade, sabendo que custa caro em estruturas grandes.

Tabela de ponte para o dia a dia:

| Java | Python |
|---|---|
| `null` | `None` |
| `a.equals(b)` | `a == b` |
| `a == b` (referências) | `a is b` |
| `List.of(...)` (imutável) | `tuple` |
| `Objects.requireNonNullElse(x, d)` | `d if x is None else x` |

## Armadilhas comuns

- **`x or padrão` com zero válido.** Troque por `is None` quando `0`, `""` ou `[]` forem entradas legítimas.
- **Default mutável** (`def f(x, acc=[])`). Use `None` e crie o objeto dentro da função.
- **Comparar com `is` fora de `None`.** Funciona por acaso com inteiros pequenos; falha com valores calculados.
- **Esperar cópia na atribuição.** `b = a` nunca copia; confirme com `is` quando houver dúvida.
- **Usar o retorno de um método que muta.** `lista.sort()`, `lista.append(x)` e `dict.update(...)` devolvem `None`.

## Checklist de domínio

- [ ] Você explica por que `b = a` e depois `b.append(1)` altera `a`
- [ ] Você reconhece, lendo uma assinatura, um default mutável e sabe corrigi-lo
- [ ] Você sabe quando `is` é correto e quando deveria ser `==`
- [ ] Você escreve `if x is None` quando zero ou vazio são valores válidos

## Para ir além

- [Modelo de dados do Python (referência oficial)](https://docs.python.org/3/reference/datamodel.html)
- [FAQ oficial de programação: argumentos padrão, cópias e identidade](https://docs.python.org/3/faq/programming.html)
- [Tipos embutidos: truthiness e comparações](https://docs.python.org/3/library/stdtypes.html)
