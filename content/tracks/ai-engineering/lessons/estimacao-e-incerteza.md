> **Em uma frase:** toda métrica medida numa amostra é uma estimativa que treme, e o intervalo de confiança é a forma honesta de dizer o quanto: o erro padrão cai com a raiz de `n`, o bootstrap dá o intervalo para qualquer estatística, e proporções pedem o intervalo de Wilson.

## O problema

"A latência média é 190 ms", "a taxa de resolução é 72%". Esses números vêm de uma **amostra**, não da população inteira (todas as requisições que existirão). Se você refizer a medição com outra amostra, o número muda. A pergunta de negócio ("a v2 é melhor?", "o custo cabe no orçamento?") só se responde sabendo o quanto esse número pode mudar. Em entrevista, "o que é um intervalo de confiança?" separa quem usou estatística de quem decorou, e a resposta errada mais comum é a mais tentadora.

## Como funciona

### Média, variância e erro padrão

A **média** `x̄` resume o centro. A **variância amostral** `s² = soma((x - x̄)²) / (n - 1)` mede a dispersão, e o **desvio padrão** `s` é a raiz dela (na mesma unidade dos dados). Divide-se por `n - 1` (correção de Bessel) porque a média foi estimada dos mesmos dados e isso faz os desvios parecerem menores do que são; no numpy, `ddof=1`.

O desvio padrão descreve a dispersão **dos dados**. O **erro padrão da média**, `s / raiz(n)`, descreve a dispersão **da média** entre amostras diferentes. É ele que encolhe quando você coleta mais dados, e encolhe com a **raiz** de `n`: para dividir a incerteza por 2, quadruplique a amostra. Um intervalo aproximado de 95% para a média é `x̄ ± 1,96 * erro padrão`.

```python
import numpy as np

rng = np.random.default_rng(42)
media_real, desvio_real = 100.0, 15.0          # população conhecida (só em simulação)

# 1) uma amostra: média, desvio (n-1), erro padrão e IC aproximado de 95%
amostra = rng.normal(media_real, desvio_real, size=100)
m = amostra.mean()
s = amostra.std(ddof=1)                         # ddof=1: divide por n-1
ep = s / np.sqrt(amostra.size)                  # erro padrão da média
print(f"média={m:.2f}  desvio={s:.2f}  erro padrão={ep:.2f}  IC95=[{m - 1.96 * ep:.2f}, {m + 1.96 * ep:.2f}]")
# média=99.25  desvio=11.65  erro padrão=1.17  IC95=[96.96, 101.53]

# 2) o que "95%" significa: repita o experimento 2000 vezes e conte quantos IC contêm a média real
cobriu = 0
for _ in range(2000):
    a = rng.normal(media_real, desvio_real, size=100)
    e = a.std(ddof=1) / np.sqrt(a.size)
    cobriu += (a.mean() - 1.96 * e) <= media_real <= (a.mean() + 1.96 * e)
print(f"IC contém a média real em {cobriu / 2000:.1%} das repetições")   # 94.0%

# 3) quadruplicar n reduz o erro padrão pela metade
for n in (100, 400, 1600):
    print(n, round(desvio_real / np.sqrt(n), 3))      # 1.5, 0.75, 0.375
```

### O que o intervalo de confiança significa (e o que não significa)

O intervalo de 95% é o resultado de um **procedimento** que, repetido em muitas amostras, produz intervalos que contêm o valor verdadeiro em cerca de 95% das vezes (a segunda parte do código mostra isso). O valor verdadeiro é fixo, o intervalo é que varia de amostra para amostra. Por isso a frase "há 95% de probabilidade de o parâmetro estar neste intervalo" é, estritamente, incorreta para um intervalo já calculado. A leitura prática correta: "a faixa de valores compatíveis com os dados, no nível de 95%". Intervalo largo é informação, não defeito: diz que a amostra não permite concluir mais.

### Bootstrap: intervalo para qualquer estatística

Não existe fórmula simples para o erro da **mediana** ou do **p95**. O **bootstrap** substitui a fórmula por computação: sorteie, **com reposição**, `n` valores da própria amostra, calcule a estatística, repita milhares de vezes, e use os percentis 2,5% e 97,5% das estatísticas como intervalo. Para proporções, a aproximação normal falha nas pontas (veja o `0 em 50` abaixo); o **intervalo de Wilson** não.

```python
import numpy as np
from math import sqrt
from statistics import NormalDist

# latências hipotéticas em ms, com cauda longa
rng = np.random.default_rng(7)
lat = rng.lognormal(mean=5.3, sigma=0.5, size=120)

# bootstrap da mediana: reamostra com reposição, recalcula, usa os percentis
idx = rng.integers(0, lat.size, size=(5000, lat.size))
medianas = np.median(lat[idx], axis=1)
print(round(float(np.median(lat)), 1), np.round(np.quantile(medianas, [0.025, 0.975]), 1))
# 190.1 [174.7 203.9]


# proporção: Wilson contra a aproximação normal, com 0 erros em 50 casos
def wilson(k, n, nivel=0.95):
    z = NormalDist().inv_cdf(1 - (1 - nivel) / 2)
    p = k / n
    d = 1 + z * z / n
    centro = (p + z * z / (2 * n)) / d
    metade = z * sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d
    return max(0.0, centro - metade), min(1.0, centro + metade)

k, n = 0, 50
p = k / n
normal = (p - 1.96 * sqrt(p * (1 - p) / n), p + 1.96 * sqrt(p * (1 - p) / n))
print("normal:", normal)                                   # (0.0, 0.0): "erro exatamente zero"
print("wilson:", tuple(round(x, 4) for x in wilson(k, n)))  # (0.0, 0.0713)
```

Nenhum erro em 50 casos **não** significa que a taxa de erro é zero: o intervalo de Wilson diz que valores até cerca de 7% são compatíveis com o que você viu. A aproximação normal responde "exatamente zero", o que é falso e perigoso para quem decide.

## Na prática

Reporte sempre `estimativa [IC]`, nunca só o ponto. Use a fórmula `x̄ ± 1,96 * ep` para médias de amostras razoáveis, bootstrap para mediana, percentis e métricas customizadas, Wilson para proporções. Em dados com valores extremos (latência, custo por requisição), reporte mediana e p95 com intervalo além da média.

**Detalhe de produção:** o erro padrão supõe observações **independentes**. Se você tem 200 requisições de 10 usuários, são 10 unidades independentes, não 200: as requisições do mesmo usuário se parecem entre si. Tratá-las como independentes faz o intervalo sair estreito demais e a conclusão parecer mais firme do que é. A correção é reamostrar (no bootstrap) ou agregar **por usuário**, que é a unidade independente.

## Perguntas de entrevista

- **O que é um intervalo de confiança de 95%?** O procedimento captura o valor verdadeiro em 95% das repetições; não é a probabilidade de o parâmetro estar no intervalo já calculado.
- **Desvio padrão ou erro padrão?** O primeiro mede a dispersão dos dados; o segundo, a incerteza da média, `s / raiz(n)`.
- **Por que dividir por `n - 1`?** A média estimada dos mesmos dados subestima a dispersão; a correção torna a variância não enviesada.
- **Como estimar a incerteza de uma mediana?** Bootstrap.
- **Quanto mais dados para reduzir o intervalo à metade?** Quatro vezes.

## Armadilhas comuns

- **Ler o IC como probabilidade sobre o parâmetro.**
- **Confundir desvio padrão com erro padrão** ao reportar.
- **Tratar observações correlacionadas como independentes.**
- **Usar a aproximação normal em proporções perto de 0 ou 1** ou com `n` pequeno.

## Checklist de domínio

- [ ] Você calcula média, desvio (n-1), erro padrão e IC de uma amostra
- [ ] Você explica o significado correto do intervalo de 95%
- [ ] Você faz um bootstrap com semente para mediana e percentis
- [ ] Você escolhe Wilson para proporções e sabe por quê

## Para ir além

- [SciPy: scipy.stats.bootstrap](https://docs.scipy.org/doc/scipy/reference/generated/scipy.stats.bootstrap.html)
- [SciPy: BinomTestResult.proportion_ci (Wilson)](https://docs.scipy.org/doc/scipy/reference/generated/scipy.stats._result_classes.BinomTestResult.proportion_ci.html)
- [NumPy: numpy.std (parâmetro ddof)](https://numpy.org/doc/stable/reference/generated/numpy.std.html)
