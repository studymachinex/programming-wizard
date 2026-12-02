> **Em uma frase:** probabilidade condicional e o teorema de Bayes dizem quanto acreditar numa hipótese depois de ver um sinal, e a lição central é que a taxa de acerto de um detector não é a chance de o alerta estar certo: isso depende de quão rara é a coisa procurada (a base rate).

## O problema

Um filtro de conteúdo "acerta 95% das mensagens abusivas e 98% das boas". Parece ótimo. Quando ele bloqueia uma mensagem, qual a chance de ela ser mesmo abusiva? A maioria das pessoas responde "uns 95%" e erra por muito. Esse é o raciocínio por trás de moderação, detecção de fraude, alertas de monitoramento e, em entrevista, da pergunta clássica do "teste médico com falso positivo". Você também precisa de três distribuições que aparecem o tempo todo em sistemas: binomial (quantas falhas em `n` tentativas), Poisson (quantos eventos por hora) e normal (o sino).

## Como funciona

### Condicional e Bayes

`P(A | B)` lê-se "probabilidade de A dado B". `P(bloqueada | abusiva) = 95%` (sensibilidade) é diferente de `P(abusiva | bloqueada)` (precisão). O **teorema de Bayes** converte um no outro:

`P(abusiva | bloqueada) = P(bloqueada | abusiva) * P(abusiva) / P(bloqueada)`

onde `P(bloqueada) = sens * prev + (1 - esp) * (1 - prev)`, somando as duas formas de uma mensagem ser bloqueada (abusiva detectada ou boa bloqueada por engano). `P(abusiva) = prev` é a **base rate**. A forma mais fácil de enxergar é com **frequências naturais**: uma população de 100.000 mensagens, 2% abusivas.

```python
# Um filtro de conteúdo: sensibilidade 95%, especificidade 98%, 2% das mensagens são abusivas
# (valores hipotéticos para o exemplo)
prev, sens, esp = 0.02, 0.95, 0.98

pop = 100_000
abusivas = pop * prev                      # 2.000
vp = abusivas * sens                       # 1.900 abusivas bloqueadas
fp = (pop - abusivas) * (1 - esp)          # 1.960 mensagens boas bloqueadas
precisao = vp / (vp + fp)                  # P(abusiva | bloqueada)
print(round(vp), round(fp), round(precisao, 3))      # 1900 1960 0.492

# a mesma conta pela fórmula de Bayes
p_bloqueio = sens * prev + (1 - esp) * (1 - prev)
print(round(sens * prev / p_bloqueio, 3))            # 0.492

# com 0,1% de prevalência o mesmo filtro erra quase sempre
prev2 = 0.001
p2 = sens * prev2 + (1 - esp) * (1 - prev2)
print(round(sens * prev2 / p2, 3))                   # 0.045
```

Com 2% de mensagens abusivas, **menos da metade** (49,2%) dos bloqueios é de fato abusiva; com 0,1%, só 4,5%. O detector não mudou, a base rate mudou. É a razão pela qual alertas de monitoramento para eventos raros geram fadiga: mesmo um bom detector produz mais alarmes falsos que verdadeiros quando o evento é raro.

Dois eventos são **independentes** quando saber de um não muda a probabilidade do outro: `P(A e B) = P(A) * P(B)`. Muita gente assume independência por conveniência; veja o detalhe de produção abaixo.

### Distribuições que aparecem

- **Bernoulli**: um experimento sim/não com probabilidade `p` (uma chamada falha ou não). Média `p`, variância `p(1-p)`.
- **Binomial**: o número de sucessos em `n` Bernoullis independentes. `P(k) = C(n, k) * p^k * (1-p)^(n-k)`. Média `n*p`.
- **Poisson**: o número de eventos raros e independentes num intervalo, dada a taxa média `lam`. `P(k) = e^(-lam) * lam^k / k!`. Média e variância valem `lam`. Serve para chegadas de requisições e erros por hora.
- **Normal** (gaussiana): o sino, descrito por média e desvio padrão. Cerca de 68% dos valores ficam a 1 desvio da média, 95% a 2 e 99,7% a 3. Aparece porque somas de muitas coisas pequenas tendem a ele (teorema central do limite), e por isso as médias amostrais são aproximadamente normais.

```python
from math import comb, exp, factorial
from statistics import NormalDist

# Binomial: em n tentativas independentes, cada uma com probabilidade p, quantas dão certo?
def binomial_pmf(k, n, p):
    return comb(n, k) * p**k * (1 - p) ** (n - k)

# 10 chamadas, cada uma falha com 5% de chance: P(0 falhas) e P(2 ou mais falhas)
print(round(binomial_pmf(0, 10, 0.05), 4))                                 # 0.5987
print(round(1 - binomial_pmf(0, 10, 0.05) - binomial_pmf(1, 10, 0.05), 4)) # 0.0861

# Poisson: contagem de eventos raros num intervalo, com taxa média lam
def poisson_pmf(k, lam):
    return exp(-lam) * lam**k / factorial(k)

# média de 3 erros por hora: chance de uma hora com 8 ou mais erros
print(round(1 - sum(poisson_pmf(k, 3) for k in range(8)), 4))              # 0.0119

# Normal: média 200 ms, desvio 20 ms (valores hipotéticos)
n = NormalDist(mu=200, sigma=20)
print(round(n.cdf(240) - n.cdf(160), 4))     # 0.9545: dentro de 2 desvios
print(round(n.inv_cdf(0.99), 1))             # 246.5: o p99 sob esse modelo
```

**Ponte com Java:** `statistics.NormalDist` e `math.comb` vêm na biblioteca padrão; para distribuições completas, `scipy.stats` faz o papel que o Apache Commons Math faz no mundo Java.

## Na prática

Antes de comemorar a precisão de um detector, pergunte a base rate e refaça a tabela de frequências. Para calibrar alertas, a pergunta útil é: "dos alertas que chegam ao plantão, que fração é real?" (precisão), não "dos eventos reais, que fração o alerta pega?" (sensibilidade).

**Detalhe de produção:** a conta "falha em 3 tentativas = `p^3`" só vale com **independência**. Se as chamadas falham por uma causa comum (o mesmo provedor fora do ar, o mesmo prompt que sempre estoura o limite), a segunda tentativa tem **alta** chance de falhar dado que a primeira falhou, e `p^3` subestima muito o risco. Retries ajudam contra falhas aleatórias e quase nada contra falhas correlacionadas; por isso entram também fallback para outro provedor e circuit breaker.

## Perguntas de entrevista

- **Um teste com 99% de acerto deu positivo. Qual a chance de a pessoa ter a doença?** Depende da prevalência: use Bayes ou frequências naturais. Com prevalência baixa, pode ser bem menor que 50%.
- **Diferença entre `P(A|B)` e `P(B|A)`?** São coisas distintas, ligadas por Bayes; confundi-las é a "falácia da taxa de base".
- **Quando usar Poisson e quando binomial?** Binomial: número fixo `n` de tentativas. Poisson: contagem de eventos raros em um intervalo, sem `n` fixo.
- **O que é independência?** `P(A e B) = P(A) P(B)`; saber de A não informa sobre B.

## Armadilhas comuns

- **Ignorar a base rate** e reportar só "acurácia" de um detector de evento raro.
- **Assumir independência** entre falhas, retries ou erros de avaliação do mesmo usuário.
- **Chamar tudo de normal.** Latência tem cauda longa e é assimétrica; a normal subestima a cauda.
- **Somar probabilidades de eventos que se sobrepõem** sem subtrair a interseção.

## Checklist de domínio

- [ ] Você resolve um problema de base rate com frequências naturais
- [ ] Você escreve a fórmula de Bayes e explica cada termo
- [ ] Você escolhe entre binomial, Poisson e normal para um problema novo
- [ ] Você explica quando a suposição de independência é perigosa

## Para ir além

- [Python: statistics.NormalDist](https://docs.python.org/3/library/statistics.html#statistics.NormalDist)
- [SciPy: estatística e distribuições (tutorial)](https://docs.scipy.org/doc/scipy/tutorial/stats.html)
- [Allen Downey: Think Bayes](https://allendowney.github.io/ThinkBayes2/)
