> **Em uma frase:** custo e latência de LLM se controlam com orçamento por requisição, cache de prompt por prefixo, roteamento para o modelo barato quando basta, e medindo percentis (não médias), com streaming para reduzir a espera percebida.

## O problema

O custo de uma aplicação com LLM não cresce com o número de usuários, cresce com **tokens**, e os tokens crescem de formas que o código não deixa óbvias: o histórico da conversa é reenviado a cada turno, o agente repete a chamada com o contexto inteiro, a saída (mais cara que a entrada, na maioria dos provedores) fica verbosa. Já a latência tem cauda longa: a maioria das chamadas volta em um segundo e algumas levam vinte. Uma média de 1,3 s esconde o usuário que esperou 20 s e foi embora.

Para quem vem de backend, a analogia é com consulta a banco: o problema não é a consulta típica, é o N+1, a consulta sem índice e o p99. Os mesmos instintos se aplicam, com uma unidade de custo nova.

## Como funciona

### Orçamento por requisição

Todo laço precisa de teto: de chamadas, de tokens e de dinheiro. O agente que "tenta de novo até acertar" é a fonte mais comum de fatura surpresa, porque cada passo reenvia o histórico crescente e o custo do passo `n` é proporcional a `n`.

```python
class OrcamentoEstourado(Exception):
    pass


class Orcamento:
    """Teto de custo e de passos para uma única requisição de agente."""

    def __init__(self, max_usd, max_chamadas):
        self.max_usd, self.max_chamadas = max_usd, max_chamadas
        self.gasto, self.chamadas = 0.0, 0

    def cobrar(self, usd):
        self.gasto += usd
        self.chamadas += 1
        if self.gasto > self.max_usd or self.chamadas > self.max_chamadas:
            raise OrcamentoEstourado(f"{self.chamadas} chamadas, US$ {self.gasto:.3f}")


b = Orcamento(max_usd=0.05, max_chamadas=8)
try:
    while True:  # agente em laço: cada passo carrega o histórico inteiro de novo
        b.cobrar(0.004 * (b.chamadas + 1))
except OrcamentoEstourado as e:
    print("interrompido:", e)
# interrompido: 5 chamadas, US$ 0.060
```

O teto transforma um laço sem fim em uma falha explícita, que o harness trata (devolver o que já tem, escalar para humano). Sem ele, o custo é limitado só pelo timeout.

### Cache de prompt

Provedores cobram menos pelos tokens de um prefixo que já viram há pouco, e respondem mais rápido. O cache é por **prefixo**: um bloco diferente no começo invalida tudo que vem depois. Por isso a ordem do prompt é decisão de custo: instruções, definição de ferramentas e exemplos (estáveis) primeiro; histórico depois; a pergunta e qualquer dado volátil por último. Consulte a documentação do seu provedor para o tamanho mínimo do prefixo e o tempo de vida do cache.

```python
P_IN, P_CACHE, P_OUT = 3.0, 0.30, 15.0  # US$ por milhão de tokens (ilustrativo)


def custo(prefixo, variavel, saida, cache):
    entrada = prefixo * (P_CACHE if cache else P_IN) + variavel * P_IN
    return (entrada + saida * P_OUT) / 1_000_000


# 6.000 tokens de instruções e ferramentas, 300 da pergunta, 400 de resposta
sem = custo(6000, 300, 400, cache=False)
com = custo(6000, 300, 400, cache=True)
print(f"sem cache {sem * 1000:.2f}  com cache {com * 1000:.2f}  (milésimos de US$ por chamada)")
print("economia por 100 mil chamadas: US$", round((sem - com) * 100_000))
print("com 3 retries por falha em 5% das chamadas, o custo médio sobe", f"{1 + 0.05 * 3:.2f}x")
# sem cache 24.90  com cache 8.70  (milésimos de US$ por chamada)
# economia por 100 mil chamadas: US$ 1620
# com 3 retries por falha em 5% das chamadas, o custo médio sobe 1.15x
```

Os preços acima são ilustrativos, mas a proporção é típica: o prefixo de 6 mil tokens domina a conta e o cache o corta a uma fração. Observe a última linha: retries multiplicam o custo, e o 1,15x de um cenário modesto vira muito mais durante uma instabilidade do provedor.

### Roteamento e batch

Nem toda pergunta precisa do modelo grande. O padrão de **cascata** manda para o modelo barato e escala quando a confiança é baixa; o limiar se escolhe medindo, numa curva de custo contra qualidade do seu conjunto de avaliação, não por intuição. Para trabalho que ninguém espera em tempo real (classificar um backlog, gerar embeddings, rodar eval), as APIs de **batch** dos provedores costumam cobrar bem menos em troca de um prazo de horas.

### Latência: percentil e streaming

Meça **por modelo** e por percentil (p50, p95, p99). Em produção você guarda um histograma de baldes fixos, e o percentil sai do balde com a precisão do tamanho dele. Para a experiência do usuário, a métrica que importa em chat é o **tempo até o primeiro token** (TTFT), e o **streaming** a melhora sem tornar o modelo mais rápido: a resposta de 8 s começa a aparecer em 600 ms.

## Na prática

Uma ordem de ataque que funciona: (1) instrumente custo por span, (2) corte o desperdício óbvio (histórico sem limite, prompt de sistema gigante, retries sem teto), (3) ordene o prompt para o cache, (4) só então considere roteamento, que traz risco de qualidade e exige eval. Cada passo seguinte é mais arriscado que o anterior.

**Detalhe de produção:** um carimbo de data e hora no começo do prompt de sistema ("Hoje é 02/12/2026 14:03:11") zera o cache em toda chamada, porque o prefixo muda a cada segundo. É comum um time pagar o preço cheio por meses sem perceber. A data vai no fim, e com a granularidade mínima necessária (o dia, não o segundo).

## Armadilhas comuns

- **Otimizar custo sem eval.** Trocar para o modelo barato sem medir qualidade só move o custo para o suporte.
- **Cachear com temperatura alta.** Você congela uma resposta que deveria variar, ou nunca acerta o cache.
- **Ignorar o custo da saída.** Pedir "explique em detalhes" quando a interface mostra duas linhas.
- **Timeout igual ao p50.** O usuário vê erro em metade das chamadas; o timeout segue o p99 e o retry tem teto.
- **Streaming sem tratar erro no meio.** A resposta já começou a aparecer quando a falha chega; planeje o que mostrar.

## Checklist de domínio

- [ ] Você coloca teto de chamadas, tokens e dinheiro em todo laço de agente
- [ ] Você ordena o prompt do mais estável ao mais volátil e sabe por que o prefixo importa
- [ ] Você escolhe o limiar de roteamento medindo custo e qualidade
- [ ] Você reporta latência por percentil e por modelo, e conhece o TTFT

## Para ir além

- [Anthropic: documentação de prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching)
- [OpenAI: guia de prompt caching](https://platform.openai.com/docs/guides/prompt-caching)
- [Google SRE Book: os quatro sinais de ouro](https://sre.google/sre-book/monitoring-distributed-systems/)
