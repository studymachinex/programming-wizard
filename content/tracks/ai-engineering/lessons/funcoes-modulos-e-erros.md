> **Em uma frase:** funções são objetos que você passa, embrulha com decorators e protege com context managers, e exceções são o fluxo normal de controle para falhas, não um evento raro como em muito código Java.

## O problema

Chamadas a modelos falham: limite de requisições, tempo esgotado, erro 503, resposta incompleta. Todo código que fala com um provedor precisa de retry, medição de tempo, cache e limpeza de recursos. Em Java isso costuma virar aspectos, interceptors ou classes utilitárias. Em Python o mecanismo é mais simples e mais pequeno: funções de primeira classe, decorators e o protocolo `with`. Quem domina essas três peças escreve em dez linhas o que em Java pede uma hierarquia.

## Como funciona

### Argumentos

Parâmetros posicionais, nomeados, com valor padrão, `*args` (tupla com o excedente posicional) e `**kwargs` (dict com o excedente nomeado). O `*` sozinho na assinatura obriga o que vem depois a ser passado pelo nome, o que deixa chamadas legíveis:

```python
def chamar(modelo, mensagens, *, temperatura=0.0, max_tokens=512, **extras):
    return {"modelo": modelo, "n": len(mensagens), "temperatura": temperatura, "extras": extras}

print(chamar("m1", ["oi"], temperatura=0.2, seed=7))
# chamar("m1", ["oi"], 0.2)  -> TypeError: temperatura é só nomeado
```

Retome o aviso da aula 1: nunca use `[]` ou `{}` como valor padrão.

### Funções são objetos, e closures capturam variáveis

Uma função pode ser passada, guardada num dict e devolvida por outra função. A função interna "fecha" sobre as variáveis do escopo que a criou:

```python
def contador(inicio=0):
    n = inicio
    def proximo():
        nonlocal n          # sem isto, n += 1 criaria uma variável local
        n += 1
        return n
    return proximo

c = contador()
print(c(), c(), c())  # 1 2 3
```

A pegadinha: a closure captura a **variável**, não o valor. Em `[lambda: i for i in range(3)]` as três funções devolvem `2`, porque `i` é o mesmo nome no fim do laço. A correção é fixar o valor com um parâmetro padrão (`lambda i=i: i`) ou usar `functools.partial`.

### Decorators

Um decorator é uma função que recebe uma função e devolve outra. `@nome` acima da definição é só açúcar para `f = nome(f)`. O modelo de retry com espera crescente cabe num decorator com argumentos (uma função que devolve o decorator):

```python
import functools

def retry(max_tentativas, dormir):
    def decorador(func):
        @functools.wraps(func)          # preserva __name__ e __doc__ da original
        def embrulho(*args, **kwargs):
            for tentativa in range(max_tentativas):
                try:
                    return func(*args, **kwargs)
                except ConnectionError:
                    if tentativa == max_tentativas - 1:
                        raise            # esgotou: propaga o erro original
                    dormir(2 ** tentativa)
        return embrulho
    return decorador

falhas = iter([ConnectionError("1"), ConnectionError("2")])

@retry(3, dormir=lambda s: print(f"esperando {s}s"))
def buscar():
    erro = next(falhas, None)
    if erro:
        raise erro
    return "ok"

print(buscar())  # esperando 1s, esperando 2s, ok
```

Dois detalhes que contam em produção. Primeiro, `functools.wraps`: sem ele todas as funções decoradas passam a se chamar `embrulho` nos logs e nos relatórios de teste. Segundo, a lista de exceções que o retry captura: um `except Exception` genérico repete também erros de programação (`KeyError`, `TypeError`), escondendo o bug atrás de três tentativas lentas. Repita só o que é transitório (limite de taxa, tempo esgotado, 5xx) e deixe o resto estourar.

### Exceções e context managers

`try/except/else/finally` funciona como em Java, e `raise ... from erro` preserva a causa. A diferença cultural: Python prefere tentar e tratar a falha (EAFP) a checar antes (LBYL); `try: valor = d[k] except KeyError:` é idiomático.

O `with` garante a limpeza, como `try-with-resources`. Qualquer objeto com `__enter__` e `__exit__` serve, e `contextlib.contextmanager` transforma um gerador em context manager:

```python
import time
from contextlib import contextmanager

@contextmanager
def medir(nome, destino):
    inicio = time.perf_counter()
    try:
        yield
    finally:                       # roda mesmo se o bloco levantar exceção
        destino.append((nome, time.perf_counter() - inicio))

tempos = []
try:
    with medir("chamada", tempos):
        raise TimeoutError("provedor lento")
except TimeoutError:
    pass
print(len(tempos))  # 1: a medição foi registrada apesar da falha
```

### Módulos

Cada arquivo `.py` é um módulo e `import` o carrega **uma vez** (o resultado fica em cache). Código no nível do módulo roda no import, por isso conexões e leituras de arquivo não devem acontecer ali. O idioma `if __name__ == "__main__":` separa o que roda como script do que é importado. Nos exercícios desta trilha, seu código fica em `solution.py` e os testes fazem `from solution import ...`.

## Na prática

Combine as peças em camadas: o decorator de retry fica na função que chama o provedor; o context manager mede e libera recursos; o `except` mais externo traduz erros do provedor em erros do seu domínio. Em testes, injete `dormir` (e relógio) como parâmetro, como no exemplo, para que a suíte não espere de verdade e o resultado seja determinístico. É o mesmo princípio de injetar um `Clock` em Java.

## Armadilhas comuns

- **`except:` ou `except Exception:` sem critério.** Capture o tipo específico, ou reerga com `raise`.
- **Closure em laço.** Fixe o valor com argumento padrão ou `partial`.
- **Decorator sem `functools.wraps`.** Perde nome e docstring, atrapalha logs e testes.
- **Fazer trabalho pesado no import.** O módulo carrega uma vez, em ordem imprevisível, e erros viram falhas de importação.
- **Engolir a exceção original** ao relançar outra: use `raise Novo(...) from erro`.

## Checklist de domínio

- [ ] Você escreve um decorator com argumentos usando `functools.wraps`
- [ ] Você explica por que `lambda: i` em laço devolve sempre o último valor
- [ ] Você escreve um context manager com classe e com `@contextmanager`
- [ ] Você sabe quais exceções um retry deve repetir e quais não

## Para ir além

- [Tutorial oficial: erros e exceções](https://docs.python.org/3/tutorial/errors.html)
- [functools: wraps, partial e cache](https://docs.python.org/3/library/functools.html)
- [contextlib: utilitários para o protocolo with](https://docs.python.org/3/library/contextlib.html)
