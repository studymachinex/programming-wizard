> **Em uma frase:** a arquitetura de referência põe um gateway entre o produto e os provedores (cota por tenant, prioridade, fallback, disjuntor, filas) e trata incidente de IA como incidente de software: contenha, ache a mudança nos traces, corrija e transforme em teste.

## O problema

Quando três equipes chamam o provedor de modelos cada uma do seu jeito, você tem três clientes HTTP com políticas de retry diferentes, uma chave de API em três lugares, um limite de tokens por minuto que ninguém enxerga e nenhum lugar para pôr a regra "o lote noturno não pode atrapalhar o chat". Num dia de instabilidade do provedor, os retries das três equipes somam e a recuperação demora mais.

A resposta é a que você já conhece de microsserviços: um ponto de entrada comum com as políticas de resiliência, como um API gateway com Resilience4j, só que com unidade de medida em **tokens**.

## Como funciona

### O gateway de modelos

Uma arquitetura de referência tem estas peças, nesta ordem de chamada:

| Peça | Faz | Falha que evita |
|---|---|---|
| Autenticação e cota | identifica o tenant e limita tokens por minuto | vizinho barulhento consome o limite de todos |
| Fila com prioridade | interativo antes de lote, com capacidade finita | chat lento por causa de um job |
| Cache | prefixo no provedor e resposta exata na borda | pagar duas vezes pela mesma pergunta |
| Roteamento e fallback | escolhe modelo; muda quando um falha | indisponibilidade de um provedor vira indisponibilidade sua |
| Observabilidade | trace, tokens e custo por chamada | incidente sem evidência |

O fallback tem um perigo clássico: continuar tentando o provedor que caiu. O **disjuntor** (*circuit breaker*) abre depois de N falhas seguidas, desvia o tráfego para a alternativa e, depois de um tempo, deixa passar uma tentativa para saber se o principal voltou.

```python
from pwai import FakeClock, ModelError, ScriptedModel, ServerError, Message


class Disjuntor:
    """Abre depois de N falhas seguidas; depois de um tempo, deixa passar uma tentativa."""

    def __init__(self, clock, limite=3, espera_s=30.0):
        self.clock, self.limite, self.espera_s = clock, limite, espera_s
        self.falhas, self.aberto_em = 0, None

    def permite(self):
        return self.aberto_em is None or self.clock.now() - self.aberto_em >= self.espera_s

    def registrar(self, ok):
        self.falhas = 0 if ok else self.falhas + 1
        self.aberto_em = None if ok else (self.clock.now() if self.falhas >= self.limite else self.aberto_em)


def chamar(cadeia, disjuntores, msgs):
    for nome, modelo in cadeia:
        d = disjuntores[nome]
        if not d.permite():
            continue
        try:
            r = modelo.chat(msgs)
            d.registrar(True)
            return nome, r.message.content
        except ModelError:
            d.registrar(False)
    raise RuntimeError("todos os modelos indisponíveis")


clock = FakeClock()
principal = ScriptedModel([ServerError(503)] * 3 + ["voltei"])
reserva = ScriptedModel(["resposta da reserva"] * 5)
d = {"principal": Disjuntor(clock), "reserva": Disjuntor(clock)}
cadeia = [("principal", principal), ("reserva", reserva)]
msgs = [Message("user", "oi")]
for i in range(5):
    print(i, chamar(cadeia, d, msgs), "chamadas ao principal:", len(principal.calls))
clock.advance(30)
print("depois de 30 s:", chamar(cadeia, d, msgs))
# 0 ('reserva', 'resposta da reserva') chamadas ao principal: 1
# 1 ('reserva', 'resposta da reserva') chamadas ao principal: 2
# 2 ('reserva', 'resposta da reserva') chamadas ao principal: 3
# 3 ('reserva', 'resposta da reserva') chamadas ao principal: 3
# 4 ('reserva', 'resposta da reserva') chamadas ao principal: 3
# depois de 30 s: ('principal', 'voltei')
```

Três falhas abrem o disjuntor; nas chamadas 3 e 4, o principal nem é consultado (continua com 3 chamadas), e só depois dos 30 s uma tentativa passa e o principal responde.

### Retry sem tempestade

Retry de falha transitória é correto, retry sincronizado é uma tempestade. Use backoff exponencial com **jitter** (sorteio aleatório dentro da janela), um teto de tentativas e, de preferência, um orçamento global de retries (por exemplo, no máximo 10% do tráfego).

```python
import random


def espera(tentativa, base=0.5, teto=20.0, rng=None):
    """Backoff exponencial com jitter total: sorteia entre 0 e o teto da tentativa."""
    return rng.uniform(0, min(teto, base * 2 ** tentativa))


rng = random.Random(7)
print([round(espera(t, rng=rng), 2) for t in range(6)])
# 1.000 clientes falhando juntos: sem jitter todos voltam no mesmo instante
sem_jitter = {min(20.0, 0.5 * 2 ** 3) for _ in range(1000)}
com_jitter = {round(espera(3, rng=rng), 1) for _ in range(1000)}
print("instantes distintos na 4ª tentativa:", len(sem_jitter), "sem jitter,", len(com_jitter), "com jitter")
# [0.16, 0.15, 1.3, 0.29, 4.29, 5.85]
# instantes distintos na 4ª tentativa: 1 sem jitter, 41 com jitter
```

Sem jitter, mil clientes que falharam juntos voltam no mesmo instante e derrubam o provedor de novo; com jitter, a volta se espalha.

### Filas e capacidade

Trabalho que ninguém espera (reindexar documentos, rodar eval, classificar backlog) vai para uma **fila** consumida em ritmo controlado, com prioridade menor que o tráfego interativo e com o ritmo ajustado ao limite de tokens do contrato. Pedido maior que a capacidade de um ciclo precisa ser recusado na entrada, senão fica preso na fila para sempre.

## Na prática

**Incidentes de IA** têm um roteiro. (1) **Contenha**: desligue a funcionalidade, volte à versão anterior (um hash, não um deploy) ou ative o fallback; o objetivo é parar o dano, não entender. (2) **Ache a mudança**: com o trace guardando a configuração usada (prompt, modelo, índice), compare a taxa de sucesso antes e depois de cada mudança; a culpada é a que tem a queda, e não necessariamente a primeira nem a última. (3) **Corrija** a causa. (4) **Escreva o caso**: o que falhou entra no conjunto de avaliação para que não volte. O postmortem é sem culpados e termina em ações com dono.

Tenha um **kill switch** por funcionalidade (uma flag que desliga o recurso de IA e mostra o caminho sem IA) e treine acioná-lo. O dia do incidente é o pior para descobrir que a flag não funciona.

**Detalhe de produção:** o modelo de fallback quase nunca é equivalente. Ele tem outro tokenizador (o mesmo texto gera outro número de tokens e estoura a janela de contexto), outro formato de ferramenta e outra qualidade. Teste o caminho de fallback com o mesmo conjunto de avaliação, e monitore a taxa de uso do fallback: se ele está atendendo 30% do tráfego há uma semana, o principal tem um problema que ninguém está olhando.

## Armadilhas comuns

- **Retry em todas as camadas.** Três camadas com 3 tentativas viram 27 chamadas por requisição.
- **Fallback nunca testado.** Funciona na apresentação e falha no incidente.
- **Cota global sem cota por tenant.** Um cliente com laço de agente consome o contrato inteiro.
- **Incidente sem trace da configuração.** Sem saber o que mudou, a investigação é por tentativa e erro.

## Checklist de domínio

- [ ] Você desenha um gateway com cota por tenant, prioridade, cache e fallback
- [ ] Você implementa disjuntor e retry com backoff, jitter e teto
- [ ] Você descreve o roteiro de incidente: conter, achar a mudança, corrigir, escrever o caso
- [ ] Você testa o fallback com o mesmo eval e monitora quanto tráfego ele recebe

## Para ir além

- [Google SRE Book: tratando falhas em cascata](https://sre.google/sre-book/addressing-cascading-failures/)
- [Google SRE Book: cultura de postmortem](https://sre.google/sre-book/postmortem-culture/)
- [AWS Architecture Blog: backoff exponencial e jitter](https://aws.amazon.com/blogs/architecture/exponential-backoff-and-jitter/)
- [OpenTelemetry: convenções semânticas para IA generativa](https://opentelemetry.io/docs/specs/semconv/gen-ai/)
