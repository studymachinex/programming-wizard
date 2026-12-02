> **Em uma frase:** backtest honesto é repetir a previsão em várias origens no tempo, usando só o passado de cada uma, medir o erro por horizonte com uma métrica escalada (MASE) e transformar os erros observados em intervalos de previsão cuja cobertura você confere.

## O problema

Um modelo de previsão "tem MAE 7,7". Contra o quê? Em qual horizonte? Em qual trecho? Uma única divisão treino/teste dá **um** número, que depende de quão tranquilo foi aquele trecho. E a previsão que vira decisão (estoque, capacidade) precisa de uma **faixa**, não de um ponto. Esta aula cobre o que fica entre treinar o modelo e confiar nele: **origem móvel**, **métricas comparáveis** e **intervalos empíricos**. (Divisão temporal simples e MAPE ficam no módulo de ML clássico.)

## Como funciona

### Origem móvel e erro por horizonte

Em cada **origem** `o`, você finge estar no instante `o`: recorta `serie[:o]`, prevê os próximos `h` pontos e compara com `serie[o:o+h]`. Repetindo para muitas origens, você obtém uma matriz de erros `(origens, h)`: média por coluna dá o erro **por horizonte**; a dispersão por linha mostra a variação entre períodos. O ponto de honestidade: a função de previsão só recebe `serie[:o]`.

```python
import numpy as np

rng = np.random.default_rng(21)
n = 300
t = np.arange(n)
padrao = np.array([100, 108, 112, 115, 130, 150, 90.0])
y = 300 + 0.5 * t + np.tile(padrao - padrao.mean(), n // 7 + 1)[:n] + rng.normal(0, 6, n)   # sintético

def backtest(serie, prever, h, inicio, passo=1):
    origens = range(inicio, serie.size - h + 1, passo)
    previsoes = np.array([prever(serie[:o].copy(), h) for o in origens])   # só o passado de cada origem
    reais = np.array([serie[o:o + h] for o in origens])
    return reais - previsoes

ingenua = lambda hist, h: np.full(h, hist[-1])
sazonal = lambda hist, h: np.array([hist[-7:][k % 7] for k in range(h)])

h = 14
e_ing = backtest(y, ingenua, h, inicio=150)
e_saz = backtest(y, sazonal, h, inicio=150)
print("origens:", e_saz.shape[0])
print("MAE sazonal nos horizontes 1, 7, 8, 14:", np.round(np.abs(e_saz).mean(axis=0)[[0, 6, 7, 13]], 1))
print("MAE ingênua nos horizontes 1, 7, 8, 14:", np.round(np.abs(e_ing).mean(axis=0)[[0, 6, 7, 13]], 1))

escala = np.abs(np.diff(y[:150])).mean()            # MASE: erro do ingênuo de 1 passo NO TREINO
print("MASE sazonal:", round(float(np.abs(e_saz).mean() / escala), 2), "| MASE ingênua:", round(float(np.abs(e_ing).mean() / escala), 2))
mae_origem = np.abs(e_saz).mean(axis=1)
print("MAE por origem: min", round(float(mae_origem.min()), 1), "mediana", round(float(np.median(mae_origem)), 1), "max", round(float(mae_origem.max()), 1))
# origens: 137
# MAE sazonal nos horizontes 1, 7, 8, 14: [7.  7.2 8.1 8.2]
# MAE ingênua nos horizontes 1, 7, 8, 14: [18.3  7.2 20.3  8.2]
# MASE sazonal: 0.4 | MASE ingênua: 1.1
# MAE por origem: min 4.3 mediana 7.7 max 10.6
```

Três leituras. O erro da ingênua oscila de 18,3 a 7,2 conforme o horizonte (nos múltiplos de 7 o último valor cai no mesmo dia da semana), o que uma média geral esconderia. O erro por origem varia de 4,3 a 10,6: uma única divisão poderia ter cravado qualquer um desses números. E o **MASE** (MAE do modelo dividido pelo MAE do ingênuo de 1 passo no treino; para dados sazonais, o denominador usa o ingênuo sazonal) é `< 1` quando bate o ingênuo, não tem unidade e funciona com zeros. O **sMAPE** (`200 * |e| / (|real| + |previsto|)`) também evita a explosão do MAPE quando o real é pequeno, mas precisa de regra para `0/0`.

### Intervalos de previsão empíricos

Em vez de supor erro normal e centrado, use os próprios erros do backtest: para cada horizonte, o quantil `alfa` e o quantil `1 - alfa` dos erros, somados à previsão de ponto. O intervalo herda **viés** e **assimetria** reais, e a **cobertura** (fração de reais dentro dele) é conferível em origens que não entraram na calibração.

```python
import numpy as np

rng = np.random.default_rng(21)
n = 300
t = np.arange(n)
padrao = np.array([100, 108, 112, 115, 130, 150, 90.0])
y = 300 + 0.5 * t + np.tile(padrao - padrao.mean(), n // 7 + 1)[:n] + rng.normal(0, 6, n)

def backtest(serie, prever, h, inicio):
    origens = range(inicio, serie.size - h + 1)
    previsoes = np.array([prever(serie[:o].copy(), h) for o in origens])
    reais = np.array([serie[o:o + h] for o in origens])
    return reais - previsoes, previsoes, reais

sazonal = lambda hist, h: np.array([hist[-7:][k % 7] for k in range(h)])
h, nivel = 14, 0.9
erros, _, _ = backtest(y[:230], sazonal, h, inicio=100)         # calibra só com o passado
q_baixo, q_alto = np.quantile(erros, [(1 - nivel) / 2, 1 - (1 - nivel) / 2], axis=0)

_, previsoes, reais = backtest(y, sazonal, h, inicio=230)       # origens que a calibração não viu
dentro = (reais >= previsoes + q_baixo) & (reais <= previsoes + q_alto)
sigma = erros.std(ddof=1)
normal = np.abs(reais - previsoes) <= 1.645 * sigma
print("viés médio dos erros:", round(float(erros.mean()), 1))
print("cobertura empírica:", round(float(dentro.mean()), 3), "| cobertura do intervalo normal:", round(float(normal.mean()), 3))
# viés médio dos erros: 5.1
# cobertura empírica: 0.91 | cobertura do intervalo normal: 0.852
```

O sazonal ingênuo subestima de forma sistemática (a série sobe), então o intervalo normal centrado na previsão cobre só 85% e o empírico, que se desloca junto com o viés, cobre 91% para um alvo de 90%.

## Na prática

Defina origem inicial, passo e horizontes pelo uso real, compare os modelos nas **mesmas origens** e reporte erro por horizonte, MASE e cobertura.

**Detalhe de produção:** a cobertura é uma métrica de monitoramento, não só de validação. Em produção, guarde cada previsão com o instante em que foi feita e, quando o real chegar, calcule a cobertura móvel; cobertura caindo é o primeiro sinal de que o regime mudou (promoção nova, mudança de preço) e é o gatilho natural de **retreino**. Guardar só a última previsão, ou reescrever as antigas ao retreinar, apaga a evidência.

## Perguntas de entrevista

- **Por que origem móvel e não uma divisão só?** Dá a dispersão do erro e o erro por horizonte; uma divisão pode ser sorte.
- **O que é MASE?** MAE dividido pelo MAE do ingênuo (sazonal) no treino; abaixo de 1 bate o ingênuo.
- **Por que sMAPE e não MAPE?** Evita explosão com reais pequenos, mas tem o caso `0/0` a tratar.
- **Como fazer intervalo de previsão sem supor normalidade?** Quantis dos erros de backtest por horizonte.
- **Como saber se o intervalo está bom?** Cobertura fora da calibração, perto do nível pedido.

## Armadilhas comuns

- **Passar a série inteira para a função de previsão** dentro do backtest.
- **Calcular a escala do MASE no período de teste** em vez do treino.
- **Calibrar e medir a cobertura nos mesmos erros.**
- **Um intervalo único para todos os horizontes.**

## Checklist de domínio

- [ ] Você escreve um backtest de origem móvel que só enxerga o passado
- [ ] Você reporta erro por horizonte e MASE, não só uma média
- [ ] Você monta intervalos por quantis dos erros e confere a cobertura fora da calibração
- [ ] Você descreve como monitorar cobertura em produção

## Para ir além

- [FPP3: validação cruzada de séries temporais (origem móvel)](https://otexts.com/fpp3/tscv.html)
- [FPP3: avaliando a precisão das previsões (MASE)](https://otexts.com/fpp3/accuracy.html)
- [FPP3: intervalos de previsão](https://otexts.com/fpp3/prediction-intervals.html)
- [Hyndman e Koehler: Another look at measures of forecast accuracy (MASE)](https://robjhyndman.com/papers/mase.pdf)
