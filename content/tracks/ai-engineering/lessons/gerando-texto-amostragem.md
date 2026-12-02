> **Em uma frase:** a cada passo o modelo devolve uma pontuação (logit) para cada token do vocabulário, e o texto que você lê depende de como essas pontuações viram uma escolha: temperatura, top-k, top-p e semente controlam quanto o modelo arrisca, e nenhuma combinação garante uma saída idêntica.

## O problema

Você roda o mesmo prompt duas vezes e recebe respostas diferentes. Reclama no suporte do provedor e descobre que `temperature=0` "ajuda, mas não garante". Quer que o assistente de suporte seja consistente e o gerador de ideias seja criativo, e não sabe qual parâmetro mexer. O comportamento tem uma explicação simples, que cabe em dez linhas de Python: o modelo **não escreve texto**, ele produz uma distribuição de probabilidade sobre o próximo token, e um passo de amostragem sorteia dela.

## Como funciona

### Do logit à probabilidade

A última camada do modelo devolve um **logit** por token (um número real, sem escala fixa). O **softmax** transforma os logits em probabilidades que somam 1. A **temperatura** `T` entra antes dele: os logits são divididos por `T`. Com `T < 1` as diferenças se ampliam e a distribuição fica pontuda (o mais provável domina); com `T > 1` elas encolhem e a distribuição se achata; `T = 0` é um caso especial, a escolha **gulosa** (sempre o token de maior logit).

```python
import math


def softmax(logits, temperatura=1.0):
    maior = max(logits.values())
    pesos = {t: math.exp((x - maior) / temperatura) for t, x in logits.items()}
    total = sum(pesos.values())
    return {t: p / total for t, p in pesos.items()}


logits = {" bom": 3.0, " ótimo": 2.5, " ok": 1.0, " ruim": 0.5}
for T in (0.2, 1.0, 2.0):
    probs = softmax(logits, T)
    print(T, {t: round(p, 3) for t, p in probs.items()})
```

Com `T = 0,2` o token " bom" fica perto de 92%; com `T = 2,0` as quatro opções ficam entre 12% e 41%. Repare em `x - maior` no código: subtrair o maior logit não muda o resultado, mas evita que `exp` estoure com logits grandes. É um truque que todo código de softmax precisa ter.

### Cortar a cauda: top-k e top-p

Uma distribuição tem uma longa cauda de tokens improváveis; somada, ela tem chance real de ser sorteada e produzir uma palavra sem sentido. Dois filtros removem a cauda **antes do sorteio**:

- **top-k** mantém só os `k` tokens mais prováveis;
- **top-p** (*nucleus sampling*) mantém o menor conjunto de tokens cuja probabilidade acumulada chega a `p` (por exemplo 0,9). O tamanho do conjunto se adapta: poucos tokens quando o modelo está confiante, muitos quando está em dúvida.

Em ambos, as probabilidades restantes são renormalizadas. Depois vem o sorteio, e é aqui que entra a **semente**: um gerador pseudoaleatório inicializado com a mesma semente produz a mesma sequência de números.

```python
import random


def top_p(probs, p):
    mantidos, acumulado = {}, 0.0
    for token, prob in sorted(probs.items(), key=lambda kv: -kv[1]):
        mantidos[token] = prob
        acumulado += prob
        if acumulado >= p:
            break
    total = sum(mantidos.values())
    return {t: x / total for t, x in mantidos.items()}


def sortear(probs, rng):
    u, acumulado = rng.random(), 0.0
    for token, prob in probs.items():
        acumulado += prob
        if acumulado > u:
            return token
    return token


nucleo = top_p(softmax(logits, 1.0), 0.9)
print({t: round(x, 3) for t, x in nucleo.items()})     # só " ruim" cai fora (0,548 + 0,333 + 0,074 já passa de 0,9)

print([sortear(nucleo, random.Random(42)) for _ in range(3)])   # mesma semente: sempre " ótimo"
rng = random.Random(7)
print([sortear(nucleo, rng) for _ in range(5)])                 # um gerador, vários sorteios
```

Com a semente 42 recriada a cada vez, o resultado é sempre o mesmo token; com um único gerador sorteando cinco vezes, a sequência varia, mas é **reproduzível** se você recriar o gerador com a semente 7.

## Na prática

Regras de uso que funcionam. Tarefas de extração, classificação e saída estruturada: temperatura baixa (0 a 0,3). Texto criativo ou várias alternativas: temperatura média (0,7 a 1). Mexa em **um** controle de cada vez (temperatura **ou** top-p), porque eles se sobrepõem e fica difícil saber qual causou a mudança. Provedores aceitam `seed`, e vale usá-la em testes, mas leia a documentação: normalmente é um esforço de reprodutibilidade, não uma garantia.

O detalhe que quem operou LLM em produção conhece: **`temperature=0` não garante saída idêntica**. O servidor processa as requisições em lotes de tamanhos variáveis e as operações de ponto flutuante dão resultados ligeiramente diferentes conforme a ordem de soma. A diferença é minúscula, na casa do décimo milionésimo. Só importa se dois tokens estão praticamente **empatados**; então o desempate muda, e como cada token depende do anterior, **o resto do texto diverge**. A consequência para testes: nunca escreva uma avaliação que exige texto idêntico a uma resposta de modelo real. Avalie propriedades (formato válido, contém o fato, pontuação por um grader) e meça a concordância entre execuções. O exercício de determinismo deste módulo reproduz exatamente esse efeito.

## Armadilhas comuns

- **Esperar reprodutibilidade de `temperature=0`.** Ela reduz a variação, não a elimina.
- **Combinar temperatura alta com top-p alto e depois "consertar" com prompt.** Primeiro restrinja a amostragem.
- **Usar temperatura alta em saída estruturada.** Aumenta a chance de um token que quebra o JSON.
- **Comparar execuções sem semente nem repetição.** Uma execução só não diz nada sobre a variância.
- **Esquecer que a mesma semente em versões diferentes do modelo dá textos diferentes.** A semente fixa o sorteio, não os logits.

## Checklist de domínio

- [ ] Você explica o que é um logit e como a temperatura o altera antes do softmax
- [ ] Você diferencia top-k e top-p e sabe por que top-p se adapta à confiança do modelo
- [ ] Você escreve um softmax numericamente estável
- [ ] Você explica por que `temperature=0` ainda pode divergir e como isso afeta testes
- [ ] Você escolhe parâmetros por tipo de tarefa

## Para ir além

- [Holtzman et al., 2020: The Curious Case of Neural Text Degeneration (top-p)](https://arxiv.org/abs/1904.09751)
- [Fan et al., 2018: Hierarchical Neural Story Generation (top-k)](https://arxiv.org/abs/1805.04833)
- [Documentação do módulo random do Python](https://docs.python.org/3/library/random.html)
