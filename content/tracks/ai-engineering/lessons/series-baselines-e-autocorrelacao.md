> **Em uma frase:** uma série temporal é uma lista de valores em que a ordem importa, e antes de usar qualquer modelo você decompõe o que ela tem (tendência, sazonalidade, autocorrelação) e mede um baseline simples, porque um baseline sazonal bem escolhido derrota muito modelo sofisticado.

## O problema

Você vai prever pedidos por dia de um serviço. Alguém sugere um modelo de deep learning; outra pessoa, uma média móvel. Sem uma régua, não dá para saber qual está certo, e "o modelo novo tem erro 12" não significa nada se o método mais bobo do mundo erra 11. Em entrevista, "como você sabe que seu modelo de previsão é bom?" começa e termina em **baseline**.

Séries temporais também quebram duas intuições de quem vem de CRUD e de ML tabular: as linhas **não são independentes** (o valor de hoje se parece com o de ontem) e a **ordem não pode ser embaralhada**. Quase todo erro grave do assunto vem de ignorar uma dessas duas.

## Como funciona

### Os componentes

Uma série diária costuma ser a soma (modelo **aditivo**) de três coisas: **tendência** (o nível sobe ou desce devagar), **sazonalidade** (um padrão que se repete a cada `m` pontos; `m = 7` para ciclo semanal em dados diários) e **ruído**. Se a amplitude do ciclo cresce com o nível, é **multiplicativo**; o logaritmo o torna aditivo.

### Autocorrelação

A **autocorrelação no lag k** mede o quanto a série se parece com ela mesma `k` passos antes: `r_k = soma((y_t - média) * (y_(t-k) - média)) / soma((y_t - média)²)`. Um pico em `k = 7` denuncia ciclo semanal. O código abaixo usa uma série sintética de 140 dias: nível 400, tendência de 0,8 por dia, efeito de dia da semana e ruído (semente fixa, nada disso é medição real).

```python
import numpy as np

rng = np.random.default_rng(11)
n = 140                                              # 20 semanas de pedidos diários (dados sintéticos)
t = np.arange(n)
padrao = np.array([100, 108, 112, 115, 130, 150, 90])   # segunda a domingo
y = 400 + 0.8 * t + np.tile(padrao - padrao.mean(), n // 7) + rng.normal(0, 6, n)

def autocorrelacao(x, k):
    x = x - x.mean()
    return float((x[k:] * x[:-k]).sum() / (x * x).sum())

print("autocorrelação por lag:", {k: round(autocorrelacao(y, k), 2) for k in (1, 2, 3, 7, 14)})

# decomposição clássica: tendência = média móvel de 7 dias; sazonalidade = média por dia da semana
tendencia = np.convolve(y, np.ones(7) / 7, mode="valid")        # n - 6 pontos, alinhados ao centro
sem_tendencia = y[3:-3] - tendencia
sazonal = np.array([sem_tendencia[(np.arange(sem_tendencia.size) + 3) % 7 == d].mean() for d in range(7)])
print("efeito por dia da semana:", np.round(sazonal, 1))
print("inclinação da tendência por dia:", round(float(np.polyfit(np.arange(tendencia.size), tendencia, 1)[0]), 2))
# autocorrelação por lag: {1: 0.73, 2: 0.62, 3: 0.63, 7: 0.86, 14: 0.75}
# efeito por dia da semana: [-15.7  -6.   -4.1  -0.5  13.7  37.2 -25. ]
# inclinação da tendência por dia: 0.81
```

O lag 7 (0,86) é o maior, mas repare que os outros lags também são altos: a **tendência** infla a autocorrelação em todos eles. Para enxergar só a sazonalidade, tire a tendência antes (diferença ou decomposição). A média móvel de 7 dias cobre um ciclo inteiro e por isso o remove; a inclinação recuperada (0,81) fica perto dos 0,8 simulados.

### Baselines

- **Média histórica**: ignora tendência e sazonalidade.
- **Ingênuo**: o último valor. É o melhor baseline para séries que andam como passeio aleatório.
- **Sazonal ingênuo**: o valor de `m` passos atrás. É o que se bate em dados com ciclo forte.
- **Média das últimas semanas por dia da semana**: suaviza o ruído, mas atrasa a tendência.

```python
import numpy as np

rng = np.random.default_rng(11)
n = 140
t = np.arange(n)
padrao = np.array([100, 108, 112, 115, 130, 150, 90])
y = 400 + 0.8 * t + np.tile(padrao - padrao.mean(), n // 7) + rng.normal(0, 6, n)
treino, teste = y[:-28], y[-28:]                      # prever as 4 últimas semanas

def mae(real, prev):
    return float(np.mean(np.abs(real - prev)))

h = teste.size
ingenua = np.full(h, treino[-1])
media_historica = np.full(h, treino.mean())
sazonal = np.array([treino[-7:][k % 7] for k in range(h)])
media_4_semanas = np.array([treino[-28:].reshape(4, 7)[:, k % 7].mean() for k in range(h)])

for nome, prev in [("média histórica", media_historica), ("ingênua", ingenua),
                   ("sazonal ingênua", sazonal), ("média das 4 últimas semanas", media_4_semanas)]:
    print(f"{nome:30s} MAE = {mae(teste, prev):6.1f}")
# média histórica                MAE =   56.9
# ingênua                        MAE =   34.6
# sazonal ingênua                MAE =   16.0
# média das 4 últimas semanas    MAE =   23.2
```

A sazonal ingênua corta o erro da ingênua a menos da metade, e vence até a média de 4 semanas: com tendência de alta, quem faz média usa dados mais velhos e fica sistematicamente abaixo. Qualquer modelo novo precisa bater **16,0** neste exemplo, no mesmo período e com a mesma métrica, para valer a complexidade.

## Na prática

Comece por gráfico, autocorrelação, decomposição e baselines no trecho final. Se o modelo sofisticado não ganha do sazonal ingênuo por uma margem que pague o pipeline de treino, fique com o baseline: ele não precisa de retreino e se explica em uma frase.

**Detalhe de produção:** vendas registradas não são demanda. Quando o estoque acaba, as vendas daquele dia são zero (ou o que sobrou), mas a demanda existiu. Treinar em vendas censuradas ensina o modelo a prever pouco justamente nos dias de ruptura, a previsão baixa gera estoque baixo e a ruptura volta: um ciclo que se autoalimenta. Marque as rupturas como dado faltante, não como zero. Do mesmo modo, um dia **sem registro** (coleta fora do ar) não é demanda zero: preencher com zero distorce a sazonalidade, e a decisão (interpolar, repetir o ciclo anterior ou descartar) deve ser explícita no pipeline.

## Perguntas de entrevista

- **O que é um baseline e por que usar?** Um método simples que serve de régua; se o modelo complexo não o supera, não justifica o custo.
- **Como detectar sazonalidade?** Pico da autocorrelação no lag `m` (depois de tirar a tendência) e o gráfico por fase do ciclo.
- **Aditivo ou multiplicativo?** Aditivo quando a amplitude do ciclo é constante; multiplicativo quando cresce com o nível (o logaritmo converte um no outro).
- **Por que a autocorrelação importa?** Vizinhos não são independentes: invalida validação aleatória e intervalos ingênuos.
- **Baseline para ciclo semanal?** O sazonal ingênuo, `m = 7`.

## Armadilhas comuns

- **Escolher o baseline depois de ver o teste.** Defina a régua antes.
- **Ler autocorrelação de série com tendência** sem remover a tendência: tudo parece correlacionado.
- **Preencher dado faltante com zero** sem pensar no que o zero significa.
- **Embaralhar a série** em treino e teste: o modelo vê o futuro.

## Checklist de domínio

- [ ] Você separa tendência, sazonalidade e ruído de uma série simples
- [ ] Você calcula autocorrelação por lag e sabe o que a tendência faz com ela
- [ ] Você monta os baselines ingênuo e sazonal ingênuo e os compara com a mesma métrica
- [ ] Você explica por que vendas não são demanda

## Para ir além

- [Forecasting: Principles and Practice (Hyndman e Athanasopoulos): métodos simples](https://otexts.com/fpp3/simple-methods.html)
- [FPP3: autocorrelação](https://otexts.com/fpp3/acf.html)
- [FPP3: decomposição clássica](https://otexts.com/fpp3/classical-decomposition.html)
- [FPP3: valores faltantes e outliers](https://otexts.com/fpp3/missing-outliers.html)
