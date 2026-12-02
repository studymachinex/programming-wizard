> **Em uma frase:** a suavização exponencial é um modelo de poucos parâmetros que dá previsões fortes (nível e tendência atualizados a cada ponto), e quando você prefere um modelo tabular como gradient boosting precisa montar features só com o passado, escolher a estratégia de múltiplos passos e lembrar que árvores não extrapolam tendência.

## O problema

Você já tem o baseline sazonal. Para batê-lo, há dois caminhos: modelos **estatísticos** que consomem a série diretamente (suavização exponencial, ARIMA) e a **reformulação tabular**: transformar a série em linhas de features e usar qualquer regressor. Cada um tem armadilhas que não aparecem no tutorial. Em entrevista, "como você preveria demanda com gradient boosting?" é clássica, e a resposta ruim é "jogo os dados no modelo".

## Como funciona

### Suavização exponencial

A previsão é uma média ponderada do passado com pesos que decaem geometricamente. Na versão **simples (SES)** só há o **nível**: `nivel_t = alfa * y_t + (1 - alfa) * nivel_(t-1)`, em que `y_t` é o valor novo, `nivel_(t-1)` a estimativa anterior e `alfa` (entre 0 e 1) o quanto confiar no valor novo. A previsão de qualquer horizonte é o último nível. **Holt** acrescenta a **tendência** (inclinação por passo, suavizada por `beta`) e prevê `nivel + k * tendencia` para `k` passos à frente; **Holt-Winters** acrescenta ainda os índices sazonais. Os parâmetros se escolhem minimizando o erro de previsão de um passo.

```python
import numpy as np

def ses(y, alfa):
    nivel = y[0]
    for v in y[1:]:
        nivel = alfa * v + (1 - alfa) * nivel
    return nivel

def holt(y, alfa, beta, h):
    nivel, tend = y[0], y[1] - y[0]
    for v in y[1:]:
        previsto = nivel + tend
        novo = alfa * v + (1 - alfa) * previsto
        tend = beta * (novo - nivel) + (1 - beta) * tend
        nivel = novo
    return nivel + tend * np.arange(1, h + 1)

rng = np.random.default_rng(5)
y = 200 + 1.5 * np.arange(130) + rng.normal(0, 8, 130)      # tendência de alta com ruído (sintético)
treino, teste = y[:-14], y[-14:]

for alfa in (0.1, 0.5, 0.9):
    prev = np.full(14, ses(treino, alfa))
    print(f"SES alfa={alfa}: MAE = {np.mean(np.abs(teste - prev)):6.1f}")
prev_holt = holt(treino, 0.3, 0.1, 14)
print(f"Holt:          MAE = {np.mean(np.abs(teste - prev_holt)):6.1f}")
# SES alfa=0.1: MAE =   26.0
# SES alfa=0.5: MAE =   18.2
# SES alfa=0.9: MAE =   18.9
# Holt:          MAE =    6.9
```

Nenhum `alfa` salva o SES numa série com tendência: ele prevê uma linha reta horizontal. O Holt, que extrapola a inclinação, erra cerca de 40% do que erra o melhor SES. O `alfa` baixo é pior aqui porque a série sobe: um nível "lento" fica sempre atrasado.

### Modelos tabulares: features de lag e janela

Cada linha tem como alvo `y_t` e como features valores **anteriores**: lags (`y_(t-1)`, `y_(t-7)`), médias de janelas que terminam em `t - 1` e variáveis de calendário. A regra é uma só: **a feature de `y_t` só pode usar o que existia antes de `t`**. O vazamento mais comum é a média móvel que inclui o ponto atual (`rolling(7).mean()` sem deslocar). O teste de sanidade é comportamental: se você reescreve o futuro e uma feature do passado muda, há vazamento.

Para prever `h` passos, há duas estratégias. A **recursiva** usa um modelo de um passo e realimenta as próprias previsões: simples, mas o erro se acumula. A **direta** treina um modelo por horizonte (ou um só com o horizonte como feature): sem acúmulo, mais modelos. Features de **calendário** (dia da semana, feriado) são conhecidas no futuro e funcionam em qualquer horizonte sem recursão.

### Árvores não extrapolam

Gradient boosting prevê, no fim, valores que viu no treino. Numa série com tendência de alta, o teste cai fora da faixa do treino e o modelo "empaca". A saída é remover a tendência do alvo: prever a **diferença** para `y_(t-7)` (ou a razão) e somar de volta.

```python
import numpy as np
from sklearn.ensemble import GradientBoostingRegressor

rng = np.random.default_rng(3)
n = 260
t = np.arange(n)
y = 100 + 0.9 * t + 12 * np.sin(2 * np.pi * t / 7) + rng.normal(0, 3, n)   # tendência + ciclo semanal (sintético)

def montar(serie, lags=(1, 7), janela=7):
    inicio = max(max(lags), janela)
    X = [[serie[i - k] for k in lags] + [serie[i - janela:i].mean()] for i in range(inicio, serie.size)]
    return np.array(X), serie[inicio:]

corte, inicio = 220, 7
X, alvo = montar(y)
tr = np.arange(alvo.size) + inicio < corte                 # separa pelo tempo, sem embaralhar
modelo = GradientBoostingRegressor(random_state=0).fit(X[tr], alvo[tr])
direto = modelo.predict(X[~tr])
print("prevendo o nível:", round(float(np.mean(np.abs(alvo[~tr] - direto))), 1))

base = np.array([y[i - 7] for i in range(inicio, n)])     # valor de 7 dias atrás
modelo_d = GradientBoostingRegressor(random_state=0).fit(X[tr], (alvo - base)[tr])
dif = modelo_d.predict(X[~tr]) + base[~tr]
print("prevendo a diferença sazonal:", round(float(np.mean(np.abs(alvo[~tr] - dif))), 1))
print("maior y do treino:", round(float(y[:corte].max()), 1), "| maior y do teste:", round(float(y[corte:].max()), 1))
# prevendo o nível: 11.7
# prevendo a diferença sazonal: 4.1
# maior y do treino: 308.2 | maior y do teste: 342.5
```

## Na prática

Use suavização exponencial como segundo baseline: poucos parâmetros e difícil de bater em séries curtas. Passe ao modelo tabular quando houver muitas séries parecidas, variáveis explicativas (preço, promoção, feriado) ou efeitos não lineares.

**Detalhe de produção:** o **horizonte operacional** vem da decisão, não do modelo: se o fornecedor leva 14 dias e você revisa o pedido a cada 7, a previsão útil cobre 21 dias, e é o erro **nesse** horizonte que importa, não o de um passo. Modelos se degradam quando o mundo muda (nova promoção, mudança de preço), então defina o **retreino** por gatilho ou calendário e acompanhe o erro em produção contra o baseline: se o modelo perde para o sazonal ingênuo por semanas, ele é um custo, não um ativo. Feriados móveis e eventos entram como features de calendário, não como ajuste manual sem registro.

## Perguntas de entrevista

- **Como prever séries com gradient boosting?** Features de lag, janela (só passado) e calendário; separar por tempo; estratégia direta ou recursiva para vários passos.
- **O que é vazamento em série temporal?** Qualquer feature que use `y_t` ou o futuro para prever `y_t`.
- **Por que árvores falham com tendência?** Preveem valores vistos no treino; modele a diferença ou a razão.
- **Recursivo ou direto?** Recursivo acumula erro; direto custa mais modelos.
- **O que faz o `alfa`?** Controla a velocidade de esquecimento: alto reage rápido e carrega ruído, baixo suaviza e atrasa.

## Armadilhas comuns

- **`rolling().mean()` sem deslocar** (a janela inclui o ponto atual).
- **Escolher `alfa` olhando o teste**; escolha na validação.
- **Embaralhar** linhas de treino e teste.
- **Avaliar só um passo** quando a decisão usa 21 dias.

## Checklist de domínio

- [ ] Você escreve a recursão de nível e tendência e explica `alfa` e `beta`
- [ ] Você monta features de lag e janela sem olhar o futuro e testa isso
- [ ] Você compara estratégia recursiva e direta
- [ ] Você explica por que árvores não extrapolam e como contornar

## Para ir além

- [FPP3: suavização exponencial simples](https://otexts.com/fpp3/ses.html)
- [FPP3: método de tendência linear de Holt](https://otexts.com/fpp3/holt.html)
- [FPP3: preditores úteis (calendário e outras variáveis)](https://otexts.com/fpp3/useful-predictors.html)
- [scikit-learn: GradientBoostingRegressor](https://scikit-learn.org/stable/modules/generated/sklearn.ensemble.GradientBoostingRegressor.html)
