> **Em uma frase:** antes de escolher algoritmo, defina a decisão que o modelo vai apoiar, o custo de cada tipo de erro, a métrica que reflete esse custo e o baseline simples que ele precisa vencer; muitas vezes o enquadramento decide mais que o modelo.

## O problema

Alguém pede "um modelo para detectar fraude" e a primeira reação de quem programa é abrir um notebook e treinar. Só que "detectar fraude" ainda não é um problema de ML: falta saber **quem age sobre a previsão** (bloquear a transação, mandar para revisão humana, só pontuar), **o que custa errar para cada lado** e **com que frequência o evento acontece**. Sem isso, qualquer número que o modelo produza é impossível de julgar, e a entrevista técnica começa exatamente por aí: "como você enquadraria esse problema?".

## Como funciona

Enquadrar é responder cinco perguntas, nesta ordem.

| Pergunta | Exemplo (crédito) | Por que importa |
|---|---|---|
| Qual decisão? | negar, aprovar ou mandar para análise | define se a saída é classe, probabilidade ou ranking |
| Qual o alvo? | atraso de 90 dias em 12 meses | alvo mal definido treina o modelo errado |
| Qual o custo de cada erro? | negar bom cliente x aprovar mau pagador | escolhe métrica e limiar |
| Qual a taxa-base? | quantos por cento são positivos | decide se acurácia serve |
| Qual o baseline? | "aprovar todos", uma regra, a média | o modelo só vale se vencer isso |

O tipo de tarefa sai da decisão: **classificação** (categoria), **regressão** (número), **ranking** (ordenar), **detecção de anomalia** (pouco ou nenhum rótulo). A métrica sai do custo, não do hábito.

O erro mais comum é a acurácia sobre classes desbalanceadas. O bloco abaixo treina um modelo num problema com poucos positivos e o compara com um `DummyClassifier`, o baseline que responde sempre a classe majoritária.

```python
import numpy as np
from sklearn.dummy import DummyClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import accuracy_score, recall_score
from sklearn.model_selection import train_test_split

rng = np.random.default_rng(0)
X = rng.normal(size=(5000, 4))
z = -4.2 + 1.2 * X[:, 0] + 0.8 * X[:, 1]
y = (rng.random(5000) < 1 / (1 + np.exp(-z))).astype(int)
X_tr, X_te, y_tr, y_te = train_test_split(X, y, test_size=0.3, random_state=0, stratify=y)

print(f"taxa de positivos: {y.mean():.3f}")
baseline = DummyClassifier(strategy="most_frequent").fit(X_tr, y_tr)
modelo = LogisticRegression().fit(X_tr, y_tr)
for nome, m in [("baseline", baseline), ("logística", modelo)]:
    p = m.predict(X_te)
    print(f"{nome:10} acurácia={accuracy_score(y_te, p):.3f}  recall={recall_score(y_te, p):.3f}")
# taxa de positivos: 0.035
# baseline   acurácia=0.965  recall=0.000
# logística  acurácia=0.966  recall=0.038
```

A regressão logística "ganha" do baseline por um décimo de ponto e acha 4% dos positivos. Na saída crua o modelo parece bom (96,6%); em relação ao baseline ele quase não fez nada. O limiar padrão de 0,5 é parte do problema, e é por isso que as aulas seguintes tratam de limiar e custo.

## Na prática

**O valor de um modelo é a diferença de custo entre decidir com ele e decidir sem ele.** Dá para estimar isso antes de treinar qualquer coisa, com uma conta de custo esperado por mil decisões:

```python
def custo_por_mil(taxa_base, recall, fpr, custo_fp, custo_fn):
    """Custo esperado por 1.000 decisões: falsos negativos mais falsos positivos."""
    positivos, negativos = 1000 * taxa_base, 1000 * (1 - taxa_base)
    return positivos * (1 - recall) * custo_fn + negativos * fpr * custo_fp


# valores hipotéticos: negar um bom cliente custa 5; aprovar um mau pagador custa 100; 2% são maus pagadores
politicas = {
    "aprovar todos": (0.0, 0.0),
    "negar todos": (1.0, 1.0),
    "modelo A (recall 70%, fpr 10%)": (0.70, 0.10),
    "modelo B (recall 70%, fpr 30%)": (0.70, 0.30),
}
for nome, (recall, fpr) in politicas.items():
    print(f"{nome:32} custo por mil = {custo_por_mil(0.02, recall, fpr, custo_fp=5, custo_fn=100):7.1f}")
# aprovar todos                    custo por mil =  2000.0
# negar todos                      custo por mil =  4900.0
# modelo A (recall 70%, fpr 10%)   custo por mil =  1090.0
# modelo B (recall 70%, fpr 30%)   custo por mil =  2070.0
```

Repare: o modelo B também tem recall de 70%, e mesmo assim custa **mais que não ter modelo** (2.070 contra 2.000), porque a taxa de falsos positivos é alta num universo onde 98% são bons clientes. Esse é o tipo de raciocínio que entrevistas pedem: sair da métrica e chegar na decisão.

**Quando ML não é a resposta:** existe uma regra determinística que resolve (valide o CPF com o dígito verificador, não com um modelo); não há rótulos nem como obtê-los; o custo de um erro é inaceitável sem revisão humana e a revisão já cobre o volume; ou as exigências de explicação são tão rígidas que só uma regra auditável serve. "Regra primeiro, ML depois" costuma ser o caminho: a regra vira o baseline e a fonte de features.

**Detalhe de produção:** o rótulo costuma vir do próprio processo que o modelo vai alterar. Se você só observa se o cliente pagou **quando o crédito foi aprovado**, o treino nunca vê o desfecho dos negados, e um modelo novo é treinado num mundo filtrado pelo modelo antigo. Isso é viés de seleção do rótulo; a mitigação típica é reservar uma pequena parcela de decisões aleatórias para observar o desfecho, e vale perguntar sobre isso logo no desenho.

## Perguntas de entrevista

- **"O modelo tem 98% de acurácia. É bom?"** Depende do baseline e da taxa-base: se 98% já são da classe majoritária, não é. Peça matriz de confusão, recall da classe rara e custo por tipo de erro.
- **"Como decidir se vale usar ML?"** Pergunte pela decisão, pelo custo dos erros, pela disponibilidade de rótulos e por uma regra simples que sirva de baseline. Se a regra resolve, fique com ela.
- **"Que métrica você escolheria?"** A que reflete o custo: precisão e recall com limiar escolhido por custo, ou um ranking (PR-AUC) quando a capacidade de revisão é fixa. Acurácia só com classes equilibradas e custos iguais.

## Armadilhas comuns

- **Começar pelo algoritmo.** Sem decisão, custo e baseline, não há como saber se o resultado serve.
- **Alvo que mistura coisas.** "Cliente ruim" definido por três critérios diferentes treina um modelo que ninguém consegue explicar.
- **Comparar só com outro modelo.** O baseline sem ML é o adversário que importa.
- **Ignorar quem usa a saída.** Um score que ninguém consome é custo sem retorno.

## Checklist de domínio

- [ ] Você descreve a decisão, o alvo, o custo de cada erro e a taxa-base antes de treinar
- [ ] Você monta o baseline (classe majoritária, mediana, regra simples) e compara com ele
- [ ] Você calcula o custo esperado de uma política com a matriz de custos
- [ ] Você explica quando uma regra ou um humano vence um modelo

## Para ir além

- [Google: Rules of Machine Learning](https://developers.google.com/machine-learning/guides/rules-of-ml)
- [scikit-learn: DummyClassifier](https://scikit-learn.org/stable/modules/generated/sklearn.dummy.DummyClassifier.html)
- [scikit-learn: métricas e avaliação de modelos](https://scikit-learn.org/stable/modules/model_evaluation.html)
