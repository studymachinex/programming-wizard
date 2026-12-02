> **Em uma frase:** um gerador entrega um item por vez e só trabalha quando alguém pede o próximo, o que casa com respostas em streaming e listagens paginadas; `asyncio` roda muitas chamadas de rede ao mesmo tempo numa única thread, desde que ninguém bloqueie o laço de eventos.

## O problema

Você precisa percorrer 50 mil documentos paginados de uma API, ou mostrar ao usuário a resposta de um modelo conforme ela é gerada, ou disparar 200 chamadas a um provedor sem esperar uma terminar para começar a outra. Carregar tudo numa lista gasta memória e atrasa o primeiro resultado; fazer uma chamada por vez desperdiça o tempo de espera de rede. Em Java isso lembra `Stream`, `Iterator`, `CompletableFuture` e threads virtuais. Python tem o equivalente em duas ideias pequenas: **geradores** (`yield`) e **corrotinas** (`async`/`await`).

## Como funciona

### Iteradores e geradores

Qualquer objeto que um `for` consegue percorrer é um *iterável*; o `for` pede um *iterador* ao objeto e chama `next()` até acabar. Uma função com `yield` vira um **gerador**: chamá-la não executa nada, devolve um iterador; cada `next()` roda o corpo até o próximo `yield` e congela ali, com as variáveis locais preservadas. `yield from outro` entrega tudo o que `outro` produz.

```python
def paginas(total, tamanho):
    for inicio in range(0, total, tamanho):
        print(f"  buscando a partir de {inicio}")
        yield list(range(inicio, min(inicio + tamanho, total)))


def itens(total, tamanho):
    for pagina in paginas(total, tamanho):
        yield from pagina


gen = itens(7, 3)
print(next(gen), next(gen))   # só a primeira página foi buscada
print(list(gen))              # as outras duas são buscadas agora
```

Note a ordem das mensagens: a "busca" da segunda página só acontece quando o consumidor chega ao fim da primeira. É assim que se pagina uma API sem pedir páginas que ninguém vai ler. E a mesma ideia serve para o streaming de um modelo: cada pedaço de texto (*delta*) chega, é entregue, e o próximo só é lido depois.

```python
def stream_fake(texto):
    for palavra in texto.split():
        yield palavra + " "


def acumular(deltas):
    parcial = ""
    for d in deltas:
        parcial += d
        yield parcial


for parcial in acumular(stream_fake("olá mundo cruel")):
    print(repr(parcial))

g = stream_fake("a b")
print(list(g), list(g))   # um gerador só pode ser consumido uma vez
```

Dois comportamentos a decorar: geradores se **esgotam** (o segundo `list(g)` vem vazio) e são encadeáveis, como um *pipeline*: `acumular(stream_fake(...))` não materializa nada. Uma compreensão com parênteses, `(x * 2 for x in itens)`, é um gerador de uma linha, e `sum`, `any`, `max` aceitam isso direto. O módulo `itertools` (`islice`, `batched`, `chain`) traz as peças para fatiar e agrupar fluxos infinitos ou grandes.

### asyncio: concorrência de espera

`async def` define uma **corrotina**; `await` suspende a corrotina enquanto algo demora (rede, disco) e devolve o controle ao *laço de eventos*, que roda outra. É **uma thread só**, com troca cooperativa: perfeito para I/O, inútil para cálculo pesado. `asyncio.gather` roda várias corrotinas juntas e devolve os resultados na ordem; um `Semaphore` limita quantas ficam dentro de uma seção ao mesmo tempo; `asyncio.wait_for` aplica timeout.

```python
import asyncio


async def chamar(i, ativos, pico):
    ativos.append(i)
    pico.append(len(ativos))
    await asyncio.sleep(0.01)      # a "rede"
    ativos.remove(i)
    return i * 10


async def principal():
    semaforo = asyncio.Semaphore(3)
    ativos, pico = [], []

    async def limitada(i):
        async with semaforo:
            return await chamar(i, ativos, pico)

    resultados = await asyncio.gather(*(limitada(i) for i in range(8)))
    return resultados, max(pico)


print(asyncio.run(principal()))   # 8 chamadas, no máximo 3 ao mesmo tempo


async def lenta():
    await asyncio.sleep(10)


async def com_timeout():
    try:
        await asyncio.wait_for(lenta(), timeout=0.05)
    except TimeoutError:
        return "estourou"


print(asyncio.run(com_timeout()))
```

Sem o semáforo as 8 chamadas começariam juntas, e com 800 você levaria um erro 429 (limite de requisições) do provedor. O limite de concorrência é parte do contrato com qualquer API externa.

## Na prática

Para chamadas a modelos, o padrão é: um semáforo do tamanho que o provedor aguenta, timeout por chamada, e `gather(..., return_exceptions=True)` para que uma falha vire um resultado naquela posição em vez de derrubar o lote. Para o streaming, o consumidor é um gerador (ou gerador assíncrono, `async for`) que entrega deltas à interface e acumula o texto parcial. Para listagens, o gerador de páginas esconde o cursor do chamador.

O detalhe que só se aprende com um incidente: **uma chamada bloqueante dentro de `async def` congela o laço inteiro**. Um `requests.get(...)`, um `time.sleep(1)` ou um parse de JSON de 200 MB dentro de uma corrotina impede *todas* as outras de avançarem; os timeouts das demais passam a estourar sem motivo aparente. Use um cliente assíncrono, ou empurre o trecho bloqueante para uma thread com `await asyncio.to_thread(funcao, args)`. Outro: `gather` sem `return_exceptions` propaga a primeira exceção, mas **não cancela** as irmãs, que continuam rodando e gastando dinheiro; `asyncio.TaskGroup` (Python 3.11+) cancela as demais quando uma falha.

## Armadilhas comuns

- **Consumir um gerador duas vezes.** A segunda passada vem vazia. Se precisa percorrer de novo, chame a função geradora outra vez ou materialize com `list`.
- **Validar argumentos dentro do gerador.** O corpo só roda no primeiro `next`; o `ValueError` aparece tarde. Valide numa função externa que devolve o gerador.
- **Esquecer o `await`.** Chamar `chamar(1)` sem `await` cria a corrotina e não a executa (o Python avisa com `RuntimeWarning`).
- **Criar um laço de eventos dentro de outro.** `asyncio.run` é o ponto de entrada, chamado uma vez; dentro de corrotinas use `await`.
- **Usar `async` para cálculo.** Não paraleliza CPU; para isso há processos.

## Checklist de domínio

- [ ] Você escreve um gerador paginado que não busca a página seguinte antes da hora
- [ ] Você explica por que o segundo `list(gen)` vem vazio
- [ ] Você limita a concorrência com `Semaphore` e aplica timeout por chamada
- [ ] Você reconhece o código bloqueante que trava o laço e sabe usar `to_thread`
- [ ] Você sabe o que `gather` faz (e não faz) quando uma tarefa falha

## Para ir além

- [Funcional HOWTO: iteradores e geradores](https://docs.python.org/3/howto/functional.html)
- [asyncio: corrotinas e tarefas](https://docs.python.org/3/library/asyncio-task.html)
- [itertools: blocos para iteração eficiente](https://docs.python.org/3/library/itertools.html)
- [asyncio: desenvolvimento com asyncio (armadilhas e modo debug)](https://docs.python.org/3/library/asyncio-dev.html)
