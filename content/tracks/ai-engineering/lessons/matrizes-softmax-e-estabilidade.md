> **Em uma frase:** uma camada de rede neural é uma multiplicação de matrizes mais um vetor de viés, o softmax converte os números que ela produz (logits) em probabilidades, e a versão ingênua do softmax estoura com logits grandes, o que se resolve subtraindo o máximo.

## O problema

Quando alguém diz "o modelo tem 7 bilhões de parâmetros", quase todos esses parâmetros são números em matrizes, e quase todo o tempo de execução é multiplicação de matrizes. E toda vez que um modelo de classificação ou um LLM escolhe uma resposta, o último passo é um softmax. Você precisa de duas coisas: saber ler formas (`(3, 4) @ (4, 2)`) sem se perder, e saber por que o softmax "óbvio" devolve `nan` em produção quando os números ficam grandes.

## Como funciona

### Matrizes: formas primeiro

Uma matriz `(n, m)` tem `n` linhas e `m` colunas. O produto `A @ B` exige que a **última dimensão de A seja igual à primeira de B**: `(n, k) @ (k, m)` dá `(n, m)`. Cada elemento do resultado é o produto escalar de uma linha de A com uma coluna de B. Na prática, as linhas de `X` são os **exemplos** (um embedding por linha) e `W` transforma cada um:

```python
import numpy as np

# 3 textos (linhas), cada um com um embedding de 4 números
X = np.array([[1.0, 0.0, 2.0, 1.0],
              [0.0, 1.0, 1.0, 0.0],
              [2.0, 1.0, 0.0, 1.0]])           # forma (3, 4)

# camada linear: 4 números entram, 2 saem (por exemplo, 2 classes)
W = np.array([[0.5, -1.0],
              [1.0,  0.0],
              [0.0,  0.5],
              [-0.5, 1.0]])                    # forma (4, 2)
b = np.array([0.1, -0.1])                      # forma (2,)

Y = X @ W + b                                  # (3, 4) @ (4, 2) -> (3, 2); b é somado em cada linha
print(Y.shape)                                 # (3, 2)
print(Y[0])                                    # [0.1 0.9]
# linha 0, coluna 0: 1*0.5 + 0*1.0 + 2*0.0 + 1*(-0.5) + 0.1 = 0.1
# linha 0, coluna 1: 1*(-1) + 0*0.0 + 2*0.5 + 1*1.0 - 0.1 = 0.9
```

Isso é uma **camada linear**: `y = x W + b`. Ela faz uma **projeção**: leva um vetor de 4 dimensões para 2. Um transformer é uma pilha dessas camadas com não linearidades no meio, e a atenção é outro conjunto de multiplicações de matrizes (consulta contra chaves). Duas matrizes `(n, k)` e `(k, m)` custam `n * k * m` multiplicações, e é essa conta que explica por que a GPU, boa em fazer milhares delas em paralelo, domina o treino.

**Ponte com Java:** o equivalente seria três laços aninhados sobre `double[][]`. O `@` do numpy chama uma biblioteca de álgebra linear compilada e é de ordens de grandeza mais rápido que o laço em Python puro; pense nele como uma chamada a uma biblioteca nativa, não como Python.

### Softmax e o estouro numérico

A saída da última camada são **logits**: números reais quaisquer. O **softmax** os transforma em probabilidades positivas que somam 1: `softmax(x)_i = exp(x_i) / soma_j exp(x_j)`. Calculado ao pé da letra, `exp(1000)` não cabe em `float64` (o limite é por volta de `exp(709)`), vira `inf`, e `inf / inf` é `nan`. Sem exceção, sem aviso útil: só um `nan` que contamina tudo depois. A saída é subtrair o **máximo** dos logits antes de exponenciar: o softmax não muda (a constante some na divisão), e o maior termo vira `exp(0) = 1`.

```python
import numpy as np


def softmax_ingenuo(x):
    e = np.exp(x)
    return e / e.sum()


def softmax(x):
    e = np.exp(x - np.max(x))                 # o maior expoente vira exp(0) = 1
    return e / e.sum()


def log_sum_exp(x):
    m = np.max(x)
    return m + np.log(np.exp(x - m).sum())


logits = np.array([1000.0, 1001.0, 1002.0])
with np.errstate(all="ignore"):
    print(softmax_ingenuo(logits))             # [nan nan nan]
print(np.round(softmax(logits), 4))            # [0.09   0.2447 0.6652]

# entropia cruzada = -log(prob da classe certa) = log_sum_exp(logits) - logit_da_classe_certa
print(round(float(log_sum_exp(logits) - logits[2]), 4))   # 0.4076
```

O `log_sum_exp` é o mesmo truque aplicado a `log(soma(exp(x)))`. Ele é a base da **perda de entropia cruzada**: `perda = -log(p_classe_certa) = log_sum_exp(logits) - logit_certo`. Calcular `log(softmax(x))` em dois passos perde precisão quando uma probabilidade é minúscula (o `log` de zero é `-inf`); a forma direta não perde.

## Na prática

Uma aplicação direta de matrizes é a **PCA** (análise de componentes principais): centralize os dados (subtraia a média de cada coluna), aplique `np.linalg.svd` e as primeiras linhas de `Vt` são as direções de maior variância; projetar nelas comprime embeddings, e `S² / soma(S²)` diz a fração da variância que cada direção explica. Esquecer de centralizar é o erro clássico.

Bibliotecas de verdade (PyTorch, `scipy.special.softmax`, `logsumexp`) já fazem a subtração do máximo e fundem softmax e log; em código seu, use-as em vez de escrever à mão. Escrever à mão serve para entender e para entrevista.

**Detalhe de produção:** a faixa numérica depende do tipo. Em `float16` o maior valor representável é 65.504, então `exp(12)` (cerca de 162.755) já vira `inf`; em `bfloat16` a faixa é a de `float32`, mas a precisão é menor. Por isso o softmax e a perda costumam ser calculados em `float32` mesmo quando o resto do modelo roda em precisão menor, e um `nan` que aparece no meio do treino ou da inferência quase sempre começa num exp sem estabilização.

## Perguntas de entrevista

- **Por que subtrair o máximo antes do softmax?** Evita overflow em `exp`; não muda o resultado porque a constante some na divisão.
- **Qual a forma de `(n, k) @ (k, m)` e o custo?** `(n, m)`, com `n * k * m` multiplicações.
- **Para que serve o viés `b`?** Deixa a camada deslocar a saída; sem ele a transformação linear passaria sempre pela origem.
- **O que é um logit?** O número cru antes do softmax; logit maior, probabilidade maior, mas só a diferença entre logits importa.

## Armadilhas comuns

- **Erro de forma silencioso:** `(3,)` e `(3, 1)` se comportam diferente no broadcasting; confira `.shape` ao depurar.
- **Softmax no eixo errado:** em uma matriz `(exemplos, classes)` o eixo é o último (`axis=-1`).
- **Aplicar `log` depois de `softmax`:** use `log_softmax` ou `log_sum_exp`.
- **Confiar que `nan` aparece como erro:** não aparece; teste `np.isfinite` nas saídas críticas.

## Checklist de domínio

- [ ] Você prevê a forma do resultado de um produto de matrizes sem rodar
- [ ] Você explica o que uma camada linear faz com um vetor
- [ ] Você implementa softmax estável e log-sum-exp
- [ ] Você calcula a entropia cruzada de um exemplo à mão

## Para ir além

- [scipy.special.logsumexp](https://docs.scipy.org/doc/scipy/reference/generated/scipy.special.logsumexp.html)
- [scipy.special.softmax](https://docs.scipy.org/doc/scipy/reference/generated/scipy.special.softmax.html)
- [scikit-learn: PCA](https://scikit-learn.org/stable/modules/generated/sklearn.decomposition.PCA.html)
- [Vaswani et al.: Attention Is All You Need (arXiv 1706.03762)](https://arxiv.org/abs/1706.03762)
