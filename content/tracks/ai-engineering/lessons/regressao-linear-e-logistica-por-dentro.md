> **Em uma frase:** regressão linear e logística são modelos de uma soma ponderada das features (`w·x + b`) treinados por uma perda diferenciável, e o que as torna úteis em produção é que os coeficientes podem ser lidos, regularizados e auditados.

## O problema

Modelos lineares são o primeiro baseline sério para dados tabulares e, em muitas empresas, o modelo que fica em produção: treinam em segundos, têm poucos hiperparâmetros e dão uma explicação por feature. Em entrevista, a pergunta clássica é "o que a regressão logística faz por dentro e como você lê os coeficientes?". Quem só chama `.fit()` não sabe responder.

## Como funciona

**Regressão linear.** Prevê um número: `y_prev = w · x + b`, em que `x` é o vetor de features, `w` os pesos (um por feature) e `b` o viés. Treina minimizando o **erro quadrático médio**, `mean((y - y_prev) ** 2)`. Sem regularização existe solução fechada (mínimos quadrados); o gradiente descendente, tratado no módulo de matemática, chega ao mesmo lugar.

**Regressão logística.** Prevê uma probabilidade. Primeiro calcula o **escore** `z = w · x + b` (pode valer qualquer número real) e o transforma com a sigmoide `p = 1 / (1 + e ** -z)`, que devolve um valor entre 0 e 1. A perda é o **log loss** de cada linha, `log(1 + e ** z) - y * z`, com `y` valendo 0 ou 1: pune pouco quando `p` está perto do rótulo e muito quando o modelo está confiante e errado.

**Como ler os coeficientes.** A logística é linear no *log das odds*: `log(p / (1 - p)) = z`. Então `e ** w_j` é o fator pelo qual as **odds** (`p / (1 - p)`) multiplicam quando a feature `j` sobe uma unidade, com as outras fixas. O bloco abaixo gera dados com coeficientes conhecidos (1,5, -0,8 e 0) e confere a leitura.

```python
import numpy as np
from sklearn.linear_model import LogisticRegression

rng = np.random.default_rng(0)
n = 4000
X = rng.normal(size=(n, 3))                       # três features já padronizadas
z = -1.0 + 1.5 * X[:, 0] - 0.8 * X[:, 1] + 0.0 * X[:, 2]
y = (rng.random(n) < 1 / (1 + np.exp(-z))).astype(int)

m = LogisticRegression(C=1e6).fit(X, y)           # C enorme = quase sem regularização
print("coeficientes  :", m.coef_[0].round(2), " viés:", m.intercept_.round(2))
print("odds ratios   :", np.exp(m.coef_[0]).round(2))
p = m.predict_proba([[1.0, 0.0, 0.0]])[0, 1]
p0 = m.predict_proba([[0.0, 0.0, 0.0]])[0, 1]
print(f"odds sobem {(p / (1 - p)) / (p0 / (1 - p0)):.2f}x quando x0 vai de 0 a +1 desvio (= exp(coef))")
# coeficientes  : [ 1.6  -0.79  0.06]  viés: [-1.04]
# odds ratios   : [4.94 0.45 1.06]
# odds sobem 4.94x quando x0 vai de 0 a +1 desvio (= exp(coef))
```

Os coeficientes estimados ficam perto dos verdadeiros. Ler com cuidado: a interpretação vale com as features na **mesma escala** (por isso se padroniza antes) e com as outras fixas. Features correlacionadas dividem o peso entre si, e o sinal de um coeficiente isolado pode enganar.

**Regularização.** Para evitar pesos grandes que decoram ruído, soma-se à perda uma penalidade: **L2** (Ridge) soma `w_j ** 2`, encolhe todos os pesos e mantém todas as features; **L1** (Lasso) soma `|w_j|` e empurra pesos de features inúteis **exatamente para zero**, fazendo seleção de features. No scikit-learn, `C` é o inverso da força: **`C` pequeno regulariza mais**. Outro detalhe: a penalidade depende da escala das features, então padronize antes.

```python
import numpy as np
from sklearn.linear_model import LogisticRegression
from sklearn.model_selection import train_test_split

rng = np.random.default_rng(1)
n = 300
X = rng.normal(size=(n, 23))                     # 3 colunas com sinal e 20 de ruído
z = 1.5 * X[:, 0] - 1.0 * X[:, 1] + 0.7 * X[:, 2]
y = (rng.random(n) < 1 / (1 + np.exp(-z))).astype(int)
X_tr, X_va, y_tr, y_va = train_test_split(X, y, test_size=0.4, random_state=0, stratify=y)

print(" C      L2: zeros  acc_val   L1: zeros  acc_val")
for C in (0.01, 0.1, 1.0, 100.0):
    linha = f"{C:6}"
    for l1_ratio in (0, 1):                      # 0 = penalidade L2, 1 = penalidade L1
        m = LogisticRegression(C=C, l1_ratio=l1_ratio, solver="saga", max_iter=5000, random_state=0).fit(X_tr, y_tr)
        zeros = int((np.abs(m.coef_[0]) < 1e-8).sum())
        linha += f"   {zeros:10d}  {m.score(X_va, y_va):.3f}"
    print(linha)
#  C      L2: zeros  acc_val   L1: zeros  acc_val
#   0.01            0  0.725           23  0.500
#    0.1            0  0.733           18  0.758
#    1.0            0  0.725            2  0.758
#  100.0            0  0.725            0  0.725
```

Com `C = 0,1`, a L1 zerou 18 dos 23 pesos e teve a melhor nota de validação junto com `C = 1`; a L2 não zera nenhum. Com `C = 0,01` a L1 elimina **tudo** e vira um chute (50%): regularizar demais é subajuste. `C` é hiperparâmetro e se escolhe por validação cruzada.

## Na prática

Use um modelo linear como **primeiro baseline** depois do baseline ingênuo: se um modelo mais complexo não o vence com folga, fique com o linear. Ele é bom quando a relação é aproximadamente aditiva, quando você precisa explicar (crédito, saúde) e quando há pouco dado. Falha quando há **interações** (o efeito de uma feature depende de outra) e **não linearidades** que você não codificou; a saída é criar features (quadrados, cruzamentos) ou trocar por árvores.

**Detalhe de produção:** modelo linear não aceita `NaN` nem categorias cruas. Todo o pré-processamento (imputação, one-hot, escala) precisa viajar junto no pipeline; um coeficiente sem o scaler que o acompanha não significa nada, e uma categoria nova em produção vira erro se o `OneHotEncoder` não tiver `handle_unknown="ignore"`.

## Perguntas de entrevista

- **"O que significa o coeficiente da logística?"** O aumento no log das odds por unidade da feature, com as outras fixas; `e ** w` é o fator multiplicativo nas odds.
- **"L1 ou L2?"** L1 zera pesos (seleção de features, modelo esparso); L2 encolhe todos e lida melhor com features correlacionadas. Escolha `C` por validação cruzada.
- **"Por que padronizar antes de regularizar?"** A penalidade soma os pesos, e o tamanho de um peso depende da escala da feature: sem padronizar, regulariza-se mais quem tem escala pequena.

## Armadilhas comuns

- **Ler coeficiente sem padronizar** ou com features muito correlacionadas.
- **Achar que `predict_proba` é probabilidade calibrada** em qualquer configuração (com `class_weight` ela deixa de ser; veja a aula de desbalanceamento).
- **Esquecer `max_iter`** e treinar com convergência incompleta.
- **Regularizar sem escolher `C`**: o padrão (`C = 1`) é só um ponto de partida.

## Checklist de domínio

- [ ] Você escreve a sigmoide e o log loss e explica cada símbolo
- [ ] Você converte um coeficiente da logística em odds ratio
- [ ] Você explica L1 contra L2 e o papel de `C`
- [ ] Você sabe quando um modelo linear é suficiente e quando falha

## Para ir além

- [scikit-learn: modelos lineares (regressão logística e regularização)](https://scikit-learn.org/stable/modules/linear_model.html)
- [scikit-learn: pré-processamento e escala](https://scikit-learn.org/stable/modules/preprocessing.html)
- [Google: Rules of Machine Learning (comece com um modelo simples)](https://developers.google.com/machine-learning/guides/rules-of-ml)
