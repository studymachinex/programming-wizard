> **Em uma frase:** a API de um modelo falha o tempo todo de formas previsíveis (429, 5xx, timeout), e a diferença entre um app que cai e um que degrada com elegância está em repetir só o que é transitório, respeitar o que o provedor pede, trocar de modelo dentro de um orçamento de tempo e tornar as repetições seguras.

## O problema

Provedores de modelo têm limites de taxa, picos de carga e incidentes. Em volume real você vai ver 429 todos os dias e 5xx toda semana. Um `try/except` genérico com três tentativas imediatas piora o cenário: se mil requisições falham juntas e repetem juntas, a carga volta toda ao mesmo tempo e derruba o provedor de novo. Você já conhece o vocabulário de sistemas distribuídos (retry, backoff, circuit breaker, idempotência); o que muda aqui é que cada tentativa **custa tokens e segundos**, e que o provedor te diz quando voltar.

## Como funciona

### Classifique o erro antes de repetir

| Erro | Transitório? | Ação |
|---|---|---|
| 429 (limite de taxa) | sim | esperar o `retry-after` e repetir |
| 5xx, timeout, conexão caída | sim | backoff com jitter e repetir |
| 400 (pedido inválido), 401, 403 | não | falhar na hora: repetir não muda nada |
| Contexto maior que a janela | não | cortar o contexto; não repetir igual |
| Resposta inválida (formato) | depende | reparo com limite (aula 3), não retry cego |

### Backoff exponencial com jitter, respeitando `retry_after`

Espera crescente (1 s, 2 s, 4 s...) com um teto, e **sorteio dentro do intervalo** (*full jitter*) para espalhar os clientes. Quando o provedor manda `retry-after` (cabeçalho HTTP definido na RFC 9110), ele é a espera: ignorá-lo desperdiça tentativas num bloqueio que ainda dura.

```python
import random

from pwai import FakeClock, Message, ModelTimeoutError, RateLimitError, ScriptedModel, ServerError

REPETIVEIS = (RateLimitError, ServerError, ModelTimeoutError)


def com_retry(chamada, clock, rng, max_tentativas=5, base=1.0, teto=30.0):
    for n in range(max_tentativas):
        try:
            return chamada()
        except REPETIVEIS as erro:
            if n == max_tentativas - 1:
                raise                                          # esgotou: a falha é do chamador
            espera = getattr(erro, "retry_after", None)
            if espera is None:
                espera = rng.uniform(0, min(teto, base * 2**n))  # full jitter
            clock.sleep(espera)


clock = FakeClock()
modelo = ScriptedModel([RateLimitError(retry_after=20), ServerError(503), "pronto"])
resposta = com_retry(lambda: modelo.chat([Message("user", "oi")]).message.content, clock, random.Random(7))
print(resposta, len(modelo.calls), round(clock.now(), 2))
# pronto 3 20.65
```

O `FakeClock` troca a espera real por um contador, e a semente fixa torna o sorteio reproduzível: é assim que se testa retry sem dormir. O total de 20,65 s é os 20 s do `retry_after` mais um sorteio dentro de 0 a 2 s.

### Fallback com orçamento de tempo

Se o modelo principal falha, tente um menor ou de outro provedor. A armadilha é o tempo: três modelos com timeout de 20 s cada dão um minuto de espera. Defina um **orçamento total** por requisição e repasse a cada tentativa só o que sobrou:

```python
from pwai import FakeClock, Message, ModelError, ModelTimeoutError, ScriptedModel


def com_fallback(modelos, mensagens, clock, orcamento_s, timeout_s):
    inicio = clock.now()
    for nome, modelo in modelos:
        restante = orcamento_s - (clock.now() - inicio)
        if restante <= 0:
            raise TimeoutError("orçamento de tempo esgotado antes de tentar " + nome)
        try:
            resposta = modelo.chat(mensagens, timeout=min(timeout_s, restante))
            return nome, resposta.message.content
        except ModelError:
            continue
    raise RuntimeError("todos os modelos falharam")


clock = FakeClock()


def lento_e_falha(mensagens, tools):
    clock.advance(8)
    raise ModelTimeoutError()


grande = ScriptedModel([lento_e_falha])
pequeno = ScriptedModel(["resposta do modelo menor"])
print(com_fallback([("grande", grande), ("pequeno", pequeno)], [Message("user", "oi")], clock, 10, 8))
print(pequeno.calls[0].params)
# ('pequeno', 'resposta do modelo menor')
# {'timeout': 2.0}
```

O modelo menor recebeu `timeout=2.0`, não 8: o grande já consumiu 8 dos 10 segundos. Dois detalhes de design: o fallback para um modelo mais fraco pode mudar a qualidade, então registre qual respondeu e **meça** a taxa de uso do fallback; e o prompt que funciona num modelo nem sempre funciona no outro, por isso o conjunto de avaliação precisa rodar contra todos da cadeia.

### Circuit breaker

Se um modelo está de fato fora do ar, cada requisição ainda espera o timeout inteiro antes de cair no fallback. O circuit breaker conta falhas consecutivas e, passado o limite, **recusa na hora** durante um tempo de resfriamento; depois deixa passar uma chamada de teste. É o padrão que você conhece do Resilience4j, aplicado por modelo (um por provedor, não um global). Você implementa um nos exercícios.

### Idempotência: repetir sem fazer duas vezes

Repetir uma chamada de **leitura** é inofensivo. Repetir uma que tem efeito (enviar e-mail, abrir ticket, cobrar, uma ferramenta chamada por um agente) pode duplicar o efeito quando a primeira tentativa tinha dado certo mas a resposta se perdeu no caminho. A solução é uma **chave de idempotência** gerada uma vez por operação lógica e reutilizada em todas as tentativas:

```python
import uuid

efeitos = []


def abrir_ticket(chave, titulo):
    if chave in {e["chave"] for e in efeitos}:
        return "já criado"                  # o serviço de destino deduplica pela chave
    efeitos.append({"chave": chave, "titulo": titulo})
    return "criado"


chave = str(uuid.uuid5(uuid.NAMESPACE_URL, "pedido-4821/abrir-ticket"))   # determinística para a operação
print(abrir_ticket(chave, "Entrega atrasada"), abrir_ticket(chave, "Entrega atrasada"), len(efeitos))
# criado já criado 1
```

Gerar a chave **dentro** do laço de retry é o erro clássico: cada tentativa ganha uma chave nova e a deduplicação some.

## Na prática

Ordem de defesa por chamada: timeout curto na conexão e na leitura, retry com backoff nos erros transitórios, circuit breaker por modelo, fallback dentro do orçamento e, no fim, uma resposta degradada (cache, mensagem padrão) em vez de uma tela de erro. Registre cada tentativa com motivo e duração. O que não se vê no painel vira incidente.

## Armadilhas comuns

- **Retry em `except Exception`.** Repete bugs e erros 400 e esconde o problema real.
- **Backoff sem jitter.** Sincroniza os clientes e prolonga o incidente.
- **Ignorar `retry_after`.** Gasta tentativas dentro da janela de bloqueio.
- **Timeouts empilhados.** Retry vezes fallback vezes timeout estoura o prazo da requisição; some e limite.
- **Retry de ferramenta com efeito, sem idempotência.** Duplica cobrança e e-mail.

## Checklist de domínio

- [ ] Você separa erros transitórios de permanentes e age de forma diferente em cada um
- [ ] Você implementa backoff exponencial com jitter respeitando `retry_after`
- [ ] Você limita fallback por orçamento total de tempo
- [ ] Você explica estados e transições de um circuit breaker
- [ ] Você gera chaves de idempotência fora do laço de retry

## Para ir além

- [AWS Architecture Blog: Exponential Backoff And Jitter](https://aws.amazon.com/blogs/architecture/exponential-backoff-and-jitter/)
- [Martin Fowler: Circuit Breaker](https://martinfowler.com/bliki/CircuitBreaker.html)
- [OpenAI: limites de taxa e como tratá-los](https://platform.openai.com/docs/guides/rate-limits)
- [Stripe: requisições idempotentes](https://docs.stripe.com/api/idempotent_requests)
