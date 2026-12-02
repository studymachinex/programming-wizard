> **Em uma frase:** vazamento (leakage) é qualquer informação de fora do momento da previsão que entra no treino ou na avaliação, e a defesa é montar tudo (imputação, escala, seleção de features) dentro de um pipeline ajustado só no treino e separar os dados do jeito que a produção vai separar: por tempo ou por entidade.

## O problema

O resultado da validação é lindo e, em produção, o modelo se comporta como um modelo aleatório. Em quase todo caso assim há vazamento: o modelo "viu" na avaliação algo que não existirá quando ele prever de verdade. É o erro mais caro em ML aplicado porque **não dá erro nenhum**: o código roda, a métrica sobe e a primeira pessoa a descobrir é o cliente. Em entrevista, "explique data leakage com um exemplo" é praticamente garantido.

## Como funciona

Há três famílias de vazamento.

1. **Pré-processamento fora do treino.** Escalar, imputar ou selecionar features com estatísticas do conjunto inteiro empresta ao treino informação do teste. Para escalador e imputador o efeito costuma ser pequeno; para **seleção de features** ou codificação por alvo, pode ser enorme.
2. **Linhas relacionadas dos dois lados.** Várias transações do mesmo cliente, várias fotos do mesmo paciente: um split por linha deixa o modelo reconhecer a entidade.
3. **Futuro no treino.** Dados ordenados no tempo embaralhados, ou uma feature calculada com informação posterior ao momento da decisão (o "total gasto no mês" usado para prever, no dia 3, uma fraude do mesmo mês).

O primeiro bloco reproduz o caso mais didático, de uma seleção de features com 2.000 colunas de **ruído puro** e rótulos aleatórios. O acerto esperado é 50%.

```python
import numpy as np
from sklearn.feature_selection import SelectKBest, f_classif
from sklearn.linear_model import LogisticRegression
from sklearn.model_selection import StratifiedKFold, cross_val_score
from sklearn.pipeline import make_pipeline

rng = np.random.default_rng(0)
X = rng.normal(size=(100, 2000))      # 2.000 colunas de ruído puro
y = rng.integers(0, 2, 100)           # rótulos sem relação nenhuma com X
cv = StratifiedKFold(5, shuffle=True, random_state=0)
modelo = LogisticRegression(max_iter=1000)

X_escolhido = SelectKBest(f_classif, k=20).fit_transform(X, y)   # a seleção viu TODOS os rótulos
errado = cross_val_score(modelo, X_escolhido, y, cv=cv).mean()
dentro = cross_val_score(make_pipeline(SelectKBest(f_classif, k=20), modelo), X, y, cv=cv).mean()
print(f"seleção fora do CV:   acurácia = {errado:.2f}")
print(f"seleção dentro do CV: acurácia = {dentro:.2f}")
# seleção fora do CV:   acurácia = 0.81
# seleção dentro do CV: acurácia = 0.52
```

Com a seleção fora da validação, o modelo "descobre" 81% de acerto em dados que são puro ruído: escolher as 20 colunas mais correlacionadas com `y` usando **todos** os rótulos fixa, por sorte, colunas que também correlacionam nas dobras de validação. A cura é mecânica: tudo que aprende algo dos dados entra num `Pipeline`, e a validação cruzada refaz o ajuste em cada dobra.

O segundo bloco mostra o vazamento por entidade. Cada cliente tem uma "assinatura" fixa e um rótulo sorteado por cliente; não existe sinal nenhum que se generalize para clientes novos.

```python
import numpy as np
from sklearn.ensemble import RandomForestClassifier
from sklearn.metrics import roc_auc_score
from sklearn.model_selection import GroupKFold, KFold, cross_val_predict

rng = np.random.default_rng(1)
n_clientes, por_cliente = 200, 10
assinatura = rng.normal(size=(n_clientes, 5))                  # traços fixos de cada cliente
grupos = np.repeat(np.arange(n_clientes), por_cliente)
X = assinatura[grupos] + rng.normal(0, 0.3, (len(grupos), 5))  # as linhas de um cliente se parecem
y = np.repeat(rng.integers(0, 2, n_clientes), por_cliente)     # rótulo por cliente, sem relação com os traços

floresta = RandomForestClassifier(n_estimators=100, random_state=0)
por_linha = list(KFold(5, shuffle=True, random_state=0).split(X))
por_cliente = list(GroupKFold(5).split(X, groups=grupos))
for nome, dobras in [("KFold por linha", por_linha), ("GroupKFold", por_cliente)]:
    p = cross_val_predict(floresta, X, y, cv=dobras, method="predict_proba")[:, 1]
    print(f"{nome:16} AUC = {roc_auc_score(y, p):.2f}")
# KFold por linha  AUC = 0.87
# GroupKFold       AUC = 0.44
```

O split por linha reporta AUC 0,87 para um problema sem sinal; o split por cliente mostra o que é verdade, uma AUC em torno de 0,5 (0,44 nesta amostra, ruído). A regra geral: **o split de avaliação precisa imitar a separação que a produção vai ter**. Se o modelo vai prever clientes novos, separe por cliente; se vai prever o futuro, separe por tempo (treino antes, teste depois, com um **embargo** quando o alvo olha para frente).

## Na prática

- **Pipeline único.** `Pipeline` + `ColumnTransformer` com imputação, escala e codificação, e o modelo no fim. O objeto inteiro é o artefato que vai para produção; ninguém pode "esquecer" o scaler.
- **Splits.** `GroupKFold` ou `GroupShuffleSplit` por entidade; `TimeSeriesSplit` ou corte cronológico para dados temporais; estratificação para classes raras.
- **Teste intocável.** Separe o teste **primeiro** e não olhe para ele durante a exploração.
- **Features com data de corte.** Para cada feature pergunte: "no instante da decisão, eu já teria esse valor?". Isso é consistência *point-in-time*.

**Detalhe de produção:** o vazamento mais sutil é o de **definição**. A feature existe no treino porque foi calculada depois do fato (um campo "motivo do cancelamento" preenchido pelo atendimento) e simplesmente não existe quando o modelo precisa prever. A métrica offline sai ótima e o serviço de inferência recebe `NaN` nessa coluna. Se uma feature isolada tem importância desproporcional, desconfie do vazamento antes de comemorar.

## Perguntas de entrevista

- **"O que é data leakage? Dê um exemplo."** É informação indisponível na hora da previsão entrando no treino ou na validação, por exemplo ajustar o scaler com o conjunto inteiro antes de separar.
- **"Por que o scaler é ajustado só no treino?"** Porque em produção ele só conhecerá o passado; no teste ele apenas transforma, com a média e o desvio do treino.
- **"Quando o split aleatório está errado?"** Quando há entidades repetidas (agrupe) ou ordem temporal (corte por tempo): nos dois casos a produção separa de outro jeito.

## Armadilhas comuns

- **`fit_transform` no conjunto inteiro** antes do `train_test_split`.
- **Oversampling antes de separar:** cópias da mesma linha caem em treino e validação.
- **Validação cruzada com linhas do mesmo cliente** espalhadas entre as dobras.
- **Feature derivada do alvo** (um agregado que usa o rótulo da própria linha).
- **Ajustar hiperparâmetros olhando o teste** (mais sobre isso na aula de validação).

## Checklist de domínio

- [ ] Você coloca imputação, escala e seleção dentro de um `Pipeline`
- [ ] Você escolhe split por grupo ou por tempo conforme a produção
- [ ] Você explica o embargo em alvos que olham para o futuro
- [ ] Você investiga uma métrica "boa demais" antes de comemorar

## Para ir além

- [scikit-learn: Common pitfalls and recommended practices (data leakage)](https://scikit-learn.org/stable/common_pitfalls.html)
- [scikit-learn: validação cruzada e iteradores (GroupKFold, TimeSeriesSplit)](https://scikit-learn.org/stable/modules/cross_validation.html)
- [scikit-learn: Pipelines e ColumnTransformer](https://scikit-learn.org/stable/modules/compose.html)
