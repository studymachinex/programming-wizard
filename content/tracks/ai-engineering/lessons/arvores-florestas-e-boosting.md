> **Em uma frase:** árvores particionam o espaço de features com perguntas de "sim ou não", florestas calam o ruído de árvores individuais ao fazer a média de muitas, e gradient boosting soma árvores pequenas que corrigem o erro das anteriores; em dados tabulares costumam vencer modelos lineares quando há interações, mas não extrapolam.

## O problema

Dados tabulares reais têm colunas de tipos e escalas diferentes, valores faltando e **interações** (o risco de um cliente depende da renda *combinada* com o tempo de conta). Modelos lineares exigem que você descreva essas interações como features; árvores as encontram sozinhas. Em entrevistas, "por que gradient boosting costuma ganhar em dados tabulares, e quando ele falha?" é pergunta recorrente.

## Como funciona

**Árvore de decisão.** A cada nó, o algoritmo testa cada feature e cada ponto de corte e escolhe o par que mais reduz a **impureza** (Gini ou entropia na classificação, variância na regressão) dos dois filhos. Repete recursivamente até um critério de parada (`max_depth`, `min_samples_leaf`). A previsão de uma folha é a classe majoritária (ou a média) das linhas que caíram nela. Sem limite, a árvore cresce até **decorar** o treino: nota 1,0 no treino e pior fora.

**Floresta aleatória (random forest).** Treina centenas de árvores, cada uma numa amostra bootstrap das linhas e, a cada nó, olhando só um subconjunto sorteado de features, e faz a média. Árvores profundas têm baixo viés e alta variância; tirar a média de árvores pouco correlacionadas derruba a variância.

**Gradient boosting.** Faz o contrário: árvores **rasas** (fracas) treinadas em sequência. Cada uma ajusta o **resíduo** (o gradiente da perda) do modelo até ali, e entra na soma com um peso pequeno (`learning_rate`). Mais árvores reduzem o viés, até começar a decorar o ruído; por isso se usa **early stopping** com uma validação.

O primeiro bloco usa um alvo com interação (XOR de duas features) e 10% de rótulos trocados:

```python
import numpy as np
from sklearn.ensemble import RandomForestClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.model_selection import train_test_split
from sklearn.tree import DecisionTreeClassifier

rng = np.random.default_rng(0)
n = 1500
X = rng.normal(size=(n, 6))
y = ((X[:, 0] > 0) ^ (X[:, 1] > 0)).astype(int)            # interação: XOR de duas features
y = np.where(rng.random(n) < 0.1, 1 - y, y)                # 10% de rótulos trocados (ruído)
X_tr, X_va, y_tr, y_va = train_test_split(X, y, test_size=0.4, random_state=0, stratify=y)

print("profundidade  treino   validação")
for d in (1, 2, 4, None):
    arvore = DecisionTreeClassifier(max_depth=d, random_state=0).fit(X_tr, y_tr)
    print(f"{str(d):>12}  {arvore.score(X_tr, y_tr):.3f}    {arvore.score(X_va, y_va):.3f}")
floresta = RandomForestClassifier(n_estimators=200, random_state=0).fit(X_tr, y_tr)
logistica = LogisticRegression().fit(X_tr, y_tr)
print(f"floresta (200 árvores): validação {floresta.score(X_va, y_va):.3f}")
print(f"regressão logística:    validação {logistica.score(X_va, y_va):.3f}")
# profundidade  treino   validação
#            1  0.547    0.485
#            2  0.547    0.485
#            4  0.790    0.757
#         None  1.000    0.763
# floresta (200 árvores): validação 0.870
# regressão logística:    validação 0.500
```

Três lições saem da tabela. A logística fica em 0,5: o XOR não é separável por uma reta, e só interação ou features novas resolvem. A árvore sem limite tem treino 1,0 e validação 0,763: decorou. E a floresta chega a 0,870 ao tirar a média de árvores que erram em lugares diferentes. Repare também que as árvores de profundidade 1 e 2 ficaram paradas: um algoritmo **guloso** não enxerga o ganho de uma interação até ter profundidade para combinar as duas perguntas.

## Na prática

**Por que ganham em dados tabulares:** não precisam de escala, aceitam colunas de tipos misturados, capturam interações sem engenharia manual, e são robustas a transformações monótonas e a outliers nas features (só importa a ordem). A família `HistGradientBoosting*` do scikit-learn (e implementações como XGBoost e LightGBM) também aceita `NaN` diretamente e treina rápido:

```python
import numpy as np
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.model_selection import train_test_split

rng = np.random.default_rng(0)
X = rng.normal(size=(3000, 8))
y = (X[:, 0] + X[:, 1] * X[:, 2] + rng.normal(0, 1.5, 3000) > 0).astype(int)
X[rng.random(X.shape) < 0.1] = np.nan                      # 10% de valores faltando: o modelo aceita direto
X_tr, X_te, y_tr, y_te = train_test_split(X, y, test_size=0.3, random_state=0)

modelo = HistGradientBoostingClassifier(max_iter=500, early_stopping=True, validation_fraction=0.2,
                                        n_iter_no_change=15, random_state=0).fit(X_tr, y_tr)
print("árvores usadas:", modelo.n_iter_, "de no máximo 500")
print(f"acurácia no teste: {modelo.score(X_te, y_te):.3f}")
# árvores usadas: 31 de no máximo 500
# acurácia no teste: 0.667
```

O early stopping parou em 31 árvores: com ruído alto, mais árvores só decoram. Os hiperparâmetros que mais importam: `learning_rate` (menor exige mais árvores), `max_depth`, `min_samples_leaf` e a regularização L2.

**Onde falha: extrapolação.** Uma árvore prevê a média das linhas de uma folha, então fora da faixa vista no treino ela repete o valor da última folha. Um modelo linear segue a tendência.

```python
import numpy as np
from sklearn.ensemble import GradientBoostingRegressor
from sklearn.linear_model import LinearRegression

rng = np.random.default_rng(0)
x_tr = rng.uniform(0, 10, 300)
y_tr = 2 * x_tr + rng.normal(0, 1, 300)                    # relação linear simples
x_novo = np.array([[5.0], [10.0], [15.0], [20.0]])         # 15 e 20 estão fora da faixa do treino (0 a 10)

arvores = GradientBoostingRegressor(random_state=0).fit(x_tr.reshape(-1, 1), y_tr)
reta = LinearRegression().fit(x_tr.reshape(-1, 1), y_tr)
print("x          :", x_novo.ravel())
print("verdade    :", (2 * x_novo.ravel()))
print("boosting   :", arvores.predict(x_novo).round(1))
print("linear     :", reta.predict(x_novo).round(1))
# x          : [ 5. 10. 15. 20.]
# verdade    : [10. 20. 30. 40.]
# boosting   : [10.3 19.6 19.6 19.6]
# linear     : [10.  20.  29.9 39.8]
```

Para demanda que cresce, preços com inflação ou qualquer série com tendência, o boosting "trava" no teto do treino. Soluções: prever a **diferença** ou a taxa em vez do nível, adicionar um componente linear, ou usar um modelo de série temporal.

**Detalhe de produção:** a importância "padrão" de uma floresta (redução de impureza) favorece features com muitos valores distintos, incluindo ids, e é calculada nos dados de treino. Prefira a importância por permutação em dados de validação (aula 7) antes de contar uma história para o negócio.

## Perguntas de entrevista

- **"Por que boosting ganha em tabular?"** Captura interações e não linearidades sem engenharia manual, não depende de escala, aceita tipos misturados e valores faltando, e corrige o erro de forma sequencial com regularização por árvore rasa, taxa de aprendizado e early stopping.
- **"Floresta contra boosting?"** Floresta reduz **variância** (média de árvores profundas independentes) e é difícil de estragar; boosting reduz **viés** (árvores rasas em sequência) e rende mais, mas exige ajuste de `learning_rate`, profundidade e parada.
- **"Quando árvores falham?"** Extrapolação, dados com estrutura espacial ou sequencial que exigem features especiais, e relações aditivas simples com pouco dado, em que um modelo linear é mais estável.

## Armadilhas comuns

- **Árvore sem `min_samples_leaf`** ou sem `max_depth`: decora o treino.
- **Escalar features esperando melhorar árvores**: não muda nada.
- **Boosting sem validação para parar**: número fixo de árvores escolhido no olho.

## Checklist de domínio

- [ ] Você explica como uma árvore escolhe o corte e por que ela decora o treino
- [ ] Você distingue floresta (reduz variância) de boosting (reduz viés)
- [ ] Você usa early stopping com uma validação que não é o teste
- [ ] Você reconhece onde árvores falham (extrapolação) e como contornar

## Para ir além

- [scikit-learn: árvores de decisão](https://scikit-learn.org/stable/modules/tree.html)
- [scikit-learn: métodos de ensemble (floresta e gradient boosting)](https://scikit-learn.org/stable/modules/ensemble.html)
- [Grinsztajn et al.: Why do tree-based models still outperform deep learning on tabular data? (arXiv 2207.08815)](https://arxiv.org/abs/2207.08815)
- [Chen e Guestrin: XGBoost, a scalable tree boosting system (arXiv 1603.02754)](https://arxiv.org/abs/1603.02754)
