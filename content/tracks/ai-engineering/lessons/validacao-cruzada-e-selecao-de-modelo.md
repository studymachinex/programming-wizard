> **Em uma frase:** a validação cruzada estima o desempenho em dados novos reaproveitando os dados em várias dobras, mas cada decisão tomada olhando a nota de validação (modelo, hiperparâmetro, limiar) consome um pouco dela, e só um teste intocável ou uma validação cruzada aninhada dá uma estimativa honesta.

## O problema

Você testa 120 combinações de hiperparâmetros, escolhe a melhor nota e reporta esse número. Ele está otimista **por construção**: é o máximo de 120 estimativas ruidosas, e o máximo de variáveis ruidosas é maior que a média delas. Esse é o "overfitting de validação" (também chamado *data snooping* ou viés de seleção), e é a razão para o conjunto de teste existir. Em entrevistas: "como você escolhe e avalia um modelo sem se enganar?".

## Como funciona

**k-fold.** Divida os dados em `k` dobras; treine em `k-1` e valide na restante; repita `k` vezes e faça a média das notas. Cada linha é validada uma vez, e você ganha também o **desvio** entre dobras, que mede o quanto a estimativa varia. Variações:

| Variante | Quando usar |
|---|---|
| `StratifiedKFold` | classificação, principalmente com classe rara (mantém a proporção em cada dobra) |
| `GroupKFold` | várias linhas por entidade (cliente, paciente) |
| `TimeSeriesSplit` | dados ordenados no tempo (treino sempre antes da validação) |
| `RepeatedStratifiedKFold` | conjunto pequeno: repete com sementes diferentes e estabiliza a média |

O bloco abaixo avalia um `Pipeline` e mostra como a nota oscila entre dobras.

```python
import numpy as np
from sklearn.linear_model import LogisticRegression
from sklearn.model_selection import RepeatedStratifiedKFold, StratifiedKFold, cross_val_score
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

rng = np.random.default_rng(0)
X = rng.normal(size=(400, 5))
y = (X[:, 0] - X[:, 1] + rng.normal(0, 1.5, 400) > 0).astype(int)
pipe = make_pipeline(StandardScaler(), LogisticRegression())

um_cv = cross_val_score(pipe, X, y, cv=StratifiedKFold(5, shuffle=True, random_state=0))
print("5 dobras:", um_cv.round(3), f"média {um_cv.mean():.3f}  desvio {um_cv.std():.3f}")
repetido = cross_val_score(pipe, X, y, cv=RepeatedStratifiedKFold(n_splits=5, n_repeats=10, random_state=0))
print(f"5x10 dobras: média {repetido.mean():.3f}  desvio entre dobras {repetido.std():.3f}")
# 5 dobras: [0.738 0.812 0.612 0.675 0.762] média 0.720  desvio 0.070
# 5x10 dobras: média 0.725  desvio entre dobras 0.045
```

Uma dobra deu 0,612 e outra 0,812: com 400 linhas, o número de uma divisão só carrega muita incerteza. Ao reportar, mostre a média **e** o desvio.

**Seleção de modelo.** Para escolher entre modelos ou hiperparâmetros, a regra é: o conjunto usado para escolher não pode ser o usado para reportar. O protocolo mínimo é treino/validação/teste (ou CV no desenvolvimento e um teste único no fim). Quando o dado é pouco e você não quer gastar um teste, a **validação cruzada aninhada** repete a busca inteira dentro de cada dobra externa: o laço interno escolhe, o externo avalia, e o resultado mede a **qualidade do procedimento de escolha**.

O experimento a seguir usa dados **sem nenhum sinal** (o acerto esperado é 50%) e 120 combinações de hiperparâmetros.

```python
import numpy as np
from sklearn.model_selection import GridSearchCV, StratifiedKFold, cross_val_score, train_test_split
from sklearn.tree import DecisionTreeClassifier

rng = np.random.default_rng(0)
X = rng.normal(size=(120, 10))
y = rng.integers(0, 2, 120)                                 # nenhum sinal: o acerto esperado é 50%
X_dev, X_teste, y_dev, y_teste = train_test_split(X, y, test_size=0.5, random_state=0, stratify=y)

grade = {"max_depth": [1, 2, 3, 4, 5, 6, 8, None], "min_samples_leaf": [1, 2, 3, 5, 8],
         "max_features": [None, "sqrt", 0.3]}                # 120 combinações
busca = GridSearchCV(DecisionTreeClassifier(random_state=0), grade, cv=StratifiedKFold(5, shuffle=True, random_state=0))
busca.fit(X_dev, y_dev)
print(f"melhor nota da busca (a que o relatório ingênuo mostraria): {busca.best_score_:.3f}")
print(f"o mesmo modelo no teste, aberto uma vez:                {busca.score(X_teste, y_teste):.3f}")

externo = cross_val_score(
    GridSearchCV(DecisionTreeClassifier(random_state=0), grade, cv=StratifiedKFold(5, shuffle=True, random_state=1)),
    X_dev, y_dev, cv=StratifiedKFold(5, shuffle=True, random_state=2),
)
print(f"validação cruzada aninhada (a busca refeita em cada dobra externa): {externo.mean():.3f}")
# melhor nota da busca (a que o relatório ingênuo mostraria): 0.667
# o mesmo modelo no teste, aberto uma vez:                0.467
# validação cruzada aninhada (a busca refeita em cada dobra externa): 0.467
```

A busca "descobre" 66,7% num problema sem sinal; o teste e a validação aninhada mostram o valor real, abaixo de 50% (ruído de amostra pequena, 60 linhas no teste). O número do relatório ingênuo é o **máximo** de 120 tentativas; os outros dois não participaram da escolha.

## Na prática

- **Reserve o teste antes de qualquer exploração** e abra uma vez. Se o resultado desagradar e você voltar a mexer, o teste virou validação: reserve outro ou assuma o número como otimista.
- **Compare modelos nas mesmas dobras** (a mesma semente) e olhe a diferença **por dobra**; uma diferença menor que o desvio entre dobras não é evidência.
- **Prefira a busca simples**: o ganho de uma grade enorme sobre uma pequena costuma ser menor que o ruído da validação. Busca aleatória e *early stopping* custam menos.
- **Escolha o modelo mais simples dentro do erro**: se dois modelos empatam dentro do desvio entre dobras, fique com o mais simples (mais barato, mais estável).

**Detalhe de produção:** a validação cruzada reajusta o modelo `k` vezes, e a busca em grade multiplica isso por cada combinação; 120 combinações com 5 dobras são 600 ajustes (mais um final). Em modelos pesados, o custo de computação decide o desenho do experimento, e `n_jobs` ajuda só até o limite de memória. Fixe `random_state` em tudo para a comparação ser reproduzível.

## Perguntas de entrevista

- **"k-fold ou holdout?"** Holdout é mais barato e serve com muito dado; k-fold aproveita melhor dados escassos e dá uma medida de dispersão. Em ambos, o teste final fica à parte.
- **"Para que serve a validação cruzada aninhada?"** Para estimar o desempenho do procedimento inteiro de escolha (inclusive a busca de hiperparâmetros) sem usar um teste dedicado.
- **"Como validar uma série temporal?"** Treino sempre anterior à validação (`TimeSeriesSplit` ou janela deslizante), com embargo se o alvo olha para frente. Nunca embaralhe.

## Armadilhas comuns

- **Reportar `best_score_` da busca** como se fosse desempenho esperado.
- **Pré-processar fora do pipeline** antes da validação cruzada (vazamento por dobra).
- **Usar `shuffle` em série temporal** ou ignorar grupos.
- **Escolher o limiar de decisão no mesmo conjunto em que se reporta** a métrica de negócio.
- **Comparar modelos em dobras diferentes** e atribuir ao algoritmo a diferença que é de sorteio.

## Checklist de domínio

- [ ] Você escolhe a variante de k-fold conforme a estrutura dos dados
- [ ] Você reporta média e desvio, e não uma divisão só
- [ ] Você explica por que a melhor nota da busca é otimista
- [ ] Você descreve a validação cruzada aninhada e quando vale o custo

## Para ir além

- [scikit-learn: validação cruzada (iteradores e estimativa de desempenho)](https://scikit-learn.org/stable/modules/cross_validation.html)
- [scikit-learn: ajuste de hiperparâmetros (GridSearchCV e validação aninhada)](https://scikit-learn.org/stable/modules/grid_search.html)
- [Cawley e Talbot: On Over-fitting in Model Selection (JMLR)](https://www.jmlr.org/papers/v11/cawley10a.html)
