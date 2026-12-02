> **Em uma frase:** com classes desbalanceadas, o primeiro passo é medir pela métrica certa e escolher o limiar pelo custo do erro; pesos e reamostragem mudam o modelo mas distorcem as probabilidades, e a explicação do que o modelo usa deve ser medida em dados de validação (importância por permutação), com o cuidado de que features correlacionadas dividem o crédito.

## O problema

Fraude, churn, falha de equipamento: o evento que importa é raro, e o algoritmo padrão, que minimiza o erro médio, aprende a ignorá-lo. A reação típica é "balancear as classes" (pesos, oversampling, SMOTE) e achar que o problema acabou. Só que isso mexe nas probabilidades, não escolhe limiar nenhum e, mal aplicado, vaza dados. A pergunta de entrevista é "como você lida com dados desbalanceados?", e a resposta curta tem ordem: **métrica, limiar, pesos, e só então reamostragem**.

## Como funciona

**1. Métrica certa.** PR-AUC, precisão e recall no limiar de operação, custo esperado. Acurácia não.

**2. Limiar pelo custo.** O modelo devolve uma probabilidade e quem decide é um corte. O limiar padrão 0,5 só é ótimo para custos iguais. Para uma probabilidade **calibrada** `p`, bloquear vale a pena quando `p * custo_fn > (1 - p) * custo_fp`, ou seja, `p > custo_fp / (custo_fp + custo_fn)`. Com os dois custos conhecidos (valores hipotéticos, como 5 e 100), o limiar fica perto de 0,048. Na prática se varre os limiares e se escolhe o de menor custo **em dados de validação**, nunca no teste.

**3. Pesos de classe.** `class_weight="balanced"` faz o erro numa linha positiva pesar mais, e o modelo passa a "se importar" com a classe rara. Funciona como alavanca de **recall**, e tem um efeito colateral que o bloco abaixo mostra.

```python
import numpy as np
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import precision_score, recall_score
from sklearn.model_selection import train_test_split

rng = np.random.default_rng(0)
X = rng.normal(size=(20000, 5))
z = -4.5 + 1.1 * X[:, 0] + 0.9 * X[:, 1] + 0.5 * X[:, 2]
y = (rng.random(20000) < 1 / (1 + np.exp(-z))).astype(int)
X_tr, X_te, y_tr, y_te = train_test_split(X, y, test_size=0.5, random_state=0, stratify=y)
print(f"taxa de positivos no teste: {y_te.mean():.3f}")

for nome, peso in [("sem pesos", None), ("class_weight='balanced'", "balanced")]:
    m = LogisticRegression(class_weight=peso).fit(X_tr, y_tr)
    p = m.predict_proba(X_te)[:, 1]
    previsto = p >= 0.5
    print(f"{nome:24} prob. média = {p.mean():.3f}  precisão = {precision_score(y_te, previsto):.2f}  recall = {recall_score(y_te, previsto):.2f}")
# taxa de positivos no teste: 0.029
# sem pesos                prob. média = 0.029  precisão = 0.67  recall = 0.02
# class_weight='balanced'  prob. média = 0.354  precisão = 0.08  recall = 0.77
```

Sem pesos, o modelo é **calibrado** (probabilidade média 0,029, igual à taxa real), mas com limiar 0,5 acha só 2% dos positivos. Com `balanced`, o recall vai a 77% e a precisão cai a 8%, e a probabilidade média sobe a 0,354, doze vezes a taxa real: o modelo agora fala como se os positivos fossem comuns. Se essa probabilidade entra numa conta de custo esperado, a conta fica errada, e é preciso **recalibrar** (Platt ou isotônica num conjunto separado) ou corrigir a priori. Em muitos casos a solução mais limpa é treinar **sem pesos** e só **mover o limiar**.

**4. Reamostragem.** Oversampling (repetir ou sintetizar positivos) e undersampling (descartar negativos) só podem ser aplicados **dentro do treino de cada dobra**. Reamostrar antes de separar copia a mesma linha para treino e validação. O efeito sobre as probabilidades é o mesmo dos pesos.

## Na prática

**Explicar o que o modelo usa.** A importância "de fábrica" de árvores (redução de impureza) é calculada no treino e favorece features com muitos valores. A **importância por permutação** é independente do modelo: embaralha uma coluna do conjunto de **validação** e mede quanto a métrica cai. O bloco abaixo coloca uma quase-cópia da feature mais importante:

```python
import numpy as np
from sklearn.ensemble import RandomForestClassifier
from sklearn.inspection import permutation_importance
from sklearn.model_selection import train_test_split

rng = np.random.default_rng(0)
n = 2000
x0 = rng.normal(size=n)
X = np.column_stack([x0, x0 + rng.normal(0, 0.05, n), rng.normal(size=n), rng.normal(size=n)])  # coluna 1 é quase cópia da 0
y = (x0 + 0.5 * X[:, 2] + rng.normal(0, 0.8, n) > 0).astype(int)
X_tr, X_va, y_tr, y_va = train_test_split(X, y, test_size=0.4, random_state=0)


def importancias(colunas):
    floresta = RandomForestClassifier(200, min_samples_leaf=5, random_state=0).fit(X_tr[:, colunas], y_tr)
    r = permutation_importance(floresta, X_va[:, colunas], y_va, n_repeats=10, random_state=0, scoring="accuracy")
    return r.importances_mean


com_copia = importancias([0, 1, 2, 3])
sem_copia = importancias([0, 2, 3])
print("com a cópia  : x0 = %+.3f  cópia = %+.3f  x2 = %+.3f  ruído = %+.3f" % tuple(com_copia))
print("sem a cópia  : x0 = %+.3f                 x2 = %+.3f  ruído = %+.3f" % tuple(sem_copia))
# com a cópia  : x0 = +0.080  cópia = +0.051  x2 = +0.053  ruído = -0.009
# sem a cópia  : x0 = +0.233                 x2 = +0.056  ruído = -0.004
```

Sem a cópia, `x0` vale 0,233 de acurácia; com a cópia, o crédito se divide em 0,080 e 0,051, porque embaralhar só uma das duas deixa a outra segurar a previsão. Quem lê "x0 importa pouco" tira a conclusão errada. Para features correlacionadas, agrupe-as e embaralhe juntas, ou interprete o grupo. A importância mede a dependência **do modelo**, e não causalidade: ela diz o que o modelo usa, não o que mudaria o desfecho se você agisse. Para explicar uma previsão individual existem SHAP e LIME, que valem a leitura mas têm as mesmas ressalvas.

**Detalhe de produção:** o limiar escolhido numa janela de dados envelhece junto com a taxa-base e com os custos. Registre, junto com o modelo, o limiar, os custos assumidos e a prevalência da validação; quando o negócio mudar o custo do falso negativo, o limiar muda **sem retreinar**, e isso deve ser um parâmetro de configuração e não uma constante no código.

## Perguntas de entrevista

- **"Dados desbalanceados: o que fazer?"** Primeiro escolher a métrica (PR-AUC, custo), depois mover o limiar pelo custo; usar `class_weight` se precisar de mais recall; reamostrar só dentro do treino de cada dobra; e recalibrar se usar a probabilidade.
- **"Por que o limiar não é 0,5?"** Porque 0,5 pressupõe custos iguais e prevalência equilibrada; o ótimo teórico para probabilidades calibradas é `custo_fp / (custo_fp + custo_fn)`.
- **"Como você explica o que o modelo faz?"** Importância por permutação em validação para o global, atenção a features correlacionadas, e SHAP ou exemplos para o local; sempre dizendo que não é causalidade.

## Armadilhas comuns

- **SMOTE ou oversampling antes do split.**
- **Usar `predict_proba` de um modelo com pesos** como se fosse probabilidade real.
- **Escolher o limiar no teste** (o limiar é um hiperparâmetro).
- **Importância calculada no treino** de um modelo que decorou.
- **Interpretar importância como efeito causal.**

## Checklist de domínio

- [ ] Você escolhe o limiar por custo esperado em dados de validação
- [ ] Você explica o que `class_weight` faz com as probabilidades e como corrigir
- [ ] Você reamostra apenas dentro do treino de cada dobra
- [ ] Você calcula e interpreta importância por permutação, inclusive com features correlacionadas

## Para ir além

- [scikit-learn: ajustar o limiar de decisão (TunedThresholdClassifierCV)](https://scikit-learn.org/stable/modules/classification_threshold.html)
- [scikit-learn: importância por permutação](https://scikit-learn.org/stable/modules/permutation_importance.html)
- [Elkan: The Foundations of Cost-Sensitive Learning (IJCAI 2001)](https://cseweb.ucsd.edu/~elkan/rescale.pdf)
- [Lundberg e Lee: A Unified Approach to Interpreting Model Predictions (arXiv 1705.07874)](https://arxiv.org/abs/1705.07874)
