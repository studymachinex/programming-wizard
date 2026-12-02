> **Em uma frase:** cada métrica responde a uma pergunta diferente (quantos acertos, quantos alarmes falsos, quantos casos perdidos, como o modelo ordena, se a probabilidade é confiável, quanto erra em unidades), e a escolha certa vem do custo do erro e da prevalência do evento, não do hábito.

## O problema

"O F1 subiu 2 pontos" e "a AUC é 0,92" não dizem se o modelo serve. A métrica depende de quem age sobre a previsão: uma equipe de revisão com capacidade fixa se importa com a precisão do topo do ranking; um bloqueio automático, com o custo de cada falso positivo. E em regressão, a métrica percentual que o negócio adora pode explodir justamente nos dias que mais importam.

## Como funciona

A base é a matriz de confusão (`tp`, `fp`, `fn`, `tn`) para um limiar:

| Métrica | Fórmula | Responde |
|---|---|---|
| Precisão | `tp / (tp + fp)` | dos alertas, quantos eram reais |
| Recall (sensibilidade) | `tp / (tp + fn)` | dos casos reais, quantos achei |
| F1 | `2·P·R / (P + R)` | equilíbrio entre os dois (média harmônica) |
| FPR | `fp / (fp + tn)` | dos negativos, quantos acusei sem motivo |

**ROC-AUC** mede a chance de um positivo sorteado receber nota maior que um negativo sorteado: avalia o **ordenamento**, sem limiar. **PR-AUC** (average precision) resume a curva precisão-recall e é a métrica sensível à prevalência. A razão é que a precisão depende da taxa-base, o que o teorema de Bayes mostra direto:

```python
import numpy as np
from sklearn.metrics import average_precision_score, roc_auc_score

def precisao(prevalencia, tpr, fpr):
    """Pelo teorema de Bayes: de tudo que o modelo marca como positivo, quanto é positivo de verdade."""
    return prevalencia * tpr / (prevalencia * tpr + (1 - prevalencia) * fpr)

for prev in (0.5, 0.1, 0.01):
    print(f"prevalência {prev:5.0%}: com TPR 90% e FPR 5%, a precisão é {precisao(prev, 0.9, 0.05):.1%}")

# conferência por simulação: mesmo classificador, 1% de positivos
rng = np.random.default_rng(0)
y = (rng.random(200_000) < 0.01).astype(int)
nota = rng.normal(0, 1, y.size) + 2.0 * y
print(f"ROC-AUC = {roc_auc_score(y, nota):.3f}   average precision = {average_precision_score(y, nota):.3f}")
# prevalência   50%: com TPR 90% e FPR 5%, a precisão é 94.7%
# prevalência   10%: com TPR 90% e FPR 5%, a precisão é 66.7%
# prevalência    1%: com TPR 90% e FPR 5%, a precisão é 15.4%
# ROC-AUC = 0.920   average precision = 0.273
```

O mesmo classificador (TPR e FPR idênticos) tem precisão de 94,7% numa base equilibrada e 15,4% com 1% de positivos: de cada 100 alertas, 85 são alarme falso. A ROC-AUC de 0,92 não conta isso, porque o FPR é relativo aos negativos, que são muitos. Por isso, em eventos raros, **olhe PR-AUC e a precisão no topo do ranking** (precisão@k, com `k` igual à capacidade de revisão).

**Calibração.** Se a probabilidade será usada como probabilidade (custo esperado, priorização, mostrar ao usuário), ela precisa ser **confiável**: entre os casos com `p ≈ 0,7`, cerca de 70% devem ser positivos. Mede-se com o **Brier score** (`mean((p - y) ** 2)`) e com o diagrama de confiabilidade (faixas de probabilidade prevista contra frequência observada). Calibrar com Platt é uma transformação monótona das notas: melhora o Brier e não muda a AUC.

```python
import numpy as np
from sklearn.calibration import calibration_curve
from sklearn.ensemble import RandomForestClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import brier_score_loss
from sklearn.model_selection import train_test_split

rng = np.random.default_rng(0)
X = rng.normal(size=(6000, 6))
z = 1.2 * X[:, 0] - 0.9 * X[:, 1] + 0.8 * X[:, 2] * X[:, 3]
y = (rng.random(6000) < 1 / (1 + np.exp(-z))).astype(int)
X_tr, X_te, y_tr, y_te = train_test_split(X, y, test_size=0.5, random_state=0)

for nome, m in [("logística", LogisticRegression()), ("floresta", RandomForestClassifier(300, min_samples_leaf=1, random_state=0))]:
    p = m.fit(X_tr, y_tr).predict_proba(X_te)[:, 1]
    freq, media = calibration_curve(y_te, p, n_bins=5, strategy="quantile")
    print(f"{nome:10} Brier = {brier_score_loss(y_te, p):.3f}")
    print("   previsto médio:", media.round(2), "\n   frequência real:", freq.round(2))
# logística  Brier = 0.181
#    previsto médio: [0.14 0.32 0.5  0.67 0.86]
#    frequência real: [0.16 0.29 0.5  0.67 0.87]
# floresta   Brier = 0.178
#    previsto médio: [0.14 0.31 0.49 0.69 0.87]
#    frequência real: [0.15 0.28 0.48 0.72 0.86]
```

Nestes dados as duas ficaram bem calibradas. Outros modelos (naive Bayes, SVM, floresta com poucas árvores, redes grandes) podem sair desalinhados, e **só a curva mostra**: nunca suponha.

**Regressão.** `MAE` (erro médio absoluto) é o erro típico, na unidade do alvo; `RMSE` pune erros grandes (é sempre `>= MAE`); `R²` compara com prever a média. O `MAPE` divide o erro pelo valor real e explode perto de zero:

```python
import numpy as np

demanda = np.array([120, 95, 110, 130, 2, 105.0])           # um dia quase sem vendas
previsto = np.array([115, 100, 105, 128, 20, 110.0])
erro = np.abs(demanda - previsto)
print(f"MAE   = {erro.mean():.1f} unidades")
print(f"MAPE  = {np.mean(erro / demanda):.1%}   <- o dia de demanda 2 sozinho contribui com {erro[4] / demanda[4] / len(demanda):.1%}")
print(f"WAPE  = {erro.sum() / demanda.sum():.1%}")
# MAE   = 6.7 unidades
# MAPE  = 153.4%   <- o dia de demanda 2 sozinho contribui com 150.0%
# WAPE  = 7.1%
```

Um dia de demanda 2 (erro de 18 unidades) faz o MAPE passar de 150%, enquanto o WAPE (soma dos erros dividida pela soma da demanda) conta o que o negócio sentiu: 7,1%.

## Na prática

Escolha assim: **custo conhecido**, minimize custo esperado com um limiar (aula 7); **capacidade de revisão fixa**, precisão@k e PR-AUC; **comparar modelos sem limiar**, AUC; **probabilidade usada como tal**, Brier e curva de calibração. Reporte sempre um **intervalo** (bootstrap ou desvio entre dobras): diferenças pequenas com poucos positivos são ruído.

**Detalhe de produção:** F1 e precisão dependem da prevalência, e a prevalência em produção muda (sazonalidade, campanha, fraudador que se adapta). A métrica offline perde o sentido quando a taxa-base de produção difere da da avaliação: monitore a taxa de positivos previstos.

## Perguntas de entrevista

- **"Precisão ou recall?"** Depende do custo: recall quando perder um caso é caro (triagem médica, fraude grave); precisão quando acusar sem motivo é caro (bloqueio automático). O limiar muda a troca entre os dois.
- **"Por que a ROC-AUC engana com dados desbalanceados?"** Porque o FPR é relativo ao grande número de negativos: poucos pontos de FPR já geram muitos falsos alertas diante dos poucos positivos. PR-AUC e precisão@k mostram isso.
- **"O que é calibração e por que importa?"** É o alinhamento entre a probabilidade prevista e a frequência observada; importa quando a probabilidade entra em contas de custo ou é mostrada ao usuário.

## Armadilhas comuns

- **Acurácia como métrica única** com classe rara.
- **MAPE com demanda intermitente** ou perto de zero.
- **Reportar F1 sem dizer o limiar** nem a taxa-base.

## Checklist de domínio

- [ ] Você lê uma matriz de confusão e deriva precisão, recall, F1 e FPR
- [ ] Você explica por que a precisão despenca quando a prevalência cai
- [ ] Você mede calibração com Brier e curva de confiabilidade
- [ ] Você escolhe entre MAE, RMSE, WAPE e MAPE conforme o dado

## Para ir além

- [scikit-learn: métricas e avaliação de modelos](https://scikit-learn.org/stable/modules/model_evaluation.html)
- [scikit-learn: calibração de probabilidades](https://scikit-learn.org/stable/modules/calibration.html)
- [Saito e Rehmsmeier: The Precision-Recall Plot Is More Informative than the ROC Plot (PLOS ONE)](https://journals.plos.org/plosone/article?id=10.1371/journal.pone.0118432)
- [Niculescu-Mizil e Caruana: Predicting Good Probabilities With Supervised Learning (ICML 2005)](https://www.cs.cornell.edu/~alexn/papers/calibration.icml05.crc.rev3.pdf)
