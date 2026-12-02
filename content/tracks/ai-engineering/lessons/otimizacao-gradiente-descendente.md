> **Em uma frase:** treinar um modelo é minimizar uma função de perda, e o gradiente descendente faz isso repetindo "calcule a inclinação da perda e dê um passo no sentido oposto"; o tamanho do passo (taxa de aprendizado) decide entre convergir devagar, convergir bem ou explodir.

## O problema

Você não escolhe os milhões de pesos de um modelo: eles são **aprendidos**. Para isso é preciso uma medida de quão mal o modelo está (a **perda**) e um método para reduzi-la. É a ideia por trás de qualquer treino, de uma regressão linear ao fine-tuning de um LLM, e a entrevista cobra o mecanismo: o que é o gradiente, por que a taxa de aprendizado importa, o que muda entre batch, mini-batch e SGD, como saber se convergiu, o que fazer quando a perda vira `nan`.

## Como funciona

### A ideia em uma dimensão

A **perda** `L(w)` é um número que cresce quando o modelo erra mais. O **gradiente** `dL/dw` é a derivada: a inclinação da perda no ponto atual. Se é positiva, aumentar `w` aumenta a perda, então você diminui `w`. A regra de atualização é:

`w_novo = w - lr * dL/dw`

onde `lr` é a **taxa de aprendizado**. Para `L(w) = (w - 3)²` a derivada é `2 (w - 3)`, e o mínimo está em `w = 3`. Veja três taxas:

```python
# minimizar f(w) = (w - 3)^2; a derivada é 2 * (w - 3) e o mínimo está em w = 3
def descer(lr, passos=10, w=0.0):
    for _ in range(passos):
        w = w - lr * 2 * (w - 3)          # passo no sentido oposto ao gradiente
    return w

for lr in (0.01, 0.4, 1.1):
    print(f"lr={lr:<5} w depois de 10 passos = {descer(lr):.4f}")
# lr=0.01  w depois de 10 passos = 0.5488   (lento: ainda longe de 3)
# lr=0.4   w depois de 10 passos = 3.0000   (converge)
# lr=1.1   w depois de 10 passos = -15.5752 (o erro cresce a cada passo: diverge)
```

Com `lr` pequeno demais o treino é lento; com `lr` grande demais o passo ultrapassa o mínimo, e cada ultrapassagem é maior que a anterior: o erro `w - 3` é multiplicado por `1 - 2*lr` a cada passo, e quando o módulo disso passa de 1 (aqui `-1,2`), diverge. Em redes reais a perda vira `inf` e depois `nan`.

### Muitos parâmetros, mini-batch

Com vários pesos, o gradiente é um **vetor** com uma derivada por peso, apontando para onde a perda mais sobe; você anda no sentido oposto. Na regressão linear `y_prev = X @ w + b` com perda `média((y_prev - y)²)`, o gradiente em relação a `w` é `(2/n) * X^T @ (y_prev - y)` e em relação a `b`, `(2/n) * soma(y_prev - y)`:

```python
import numpy as np

rng = np.random.default_rng(0)
n = 200
X = rng.normal(size=(n, 2))
y = X @ np.array([2.0, -1.0]) + 3.0 + rng.normal(scale=0.5, size=n)   # verdade: w=(2, -1), b=3

w, b, lr = np.zeros(2), 0.0, 0.1
perdas = []
for passo in range(300):
    erro = X @ w + b - y
    perdas.append(np.mean(erro**2))                 # perda: erro quadrático médio
    w -= lr * (2 / n) * (X.T @ erro)                # gradiente em relação a w
    b -= lr * (2 / n) * erro.sum()                  # gradiente em relação a b

print(np.round(perdas[:3], 3), round(perdas[-1], 3))   # [12.425  8.484  5.824] 0.246
print(np.round(w, 3), round(b, 3))                     # [ 1.975 -0.94 ] 2.999

# solução fechada (mínimos quadrados) para conferir
A = np.column_stack([X, np.ones(n)])
otimo, *_ = np.linalg.lstsq(A, y, rcond=None)
print(np.round(otimo, 3))                               # [ 1.975 -0.94   2.999]
```

A perda cai e estabiliza perto de 0,25, a variância do ruído que adicionei (0,5²): é o limite do que o modelo pode explicar. O gradiente descendente chega ao mesmo resultado da solução fechada; a diferença é que ele escala para modelos sem solução fechada.

Variantes (a regra é a mesma, muda quantos exemplos entram em cada gradiente):

| Variante | Exemplos por passo | Característica |
|---|---|---|
| Batch | todos | gradiente exato, passo caro |
| Mini-batch | 32, 256... | estimativa ruidosa e barata; o padrão |
| SGD puro | 1 | muito ruidoso |

O ruído do mini-batch é útil: ajuda a sair de regiões ruins e permite treinar em dados que não cabem na memória. Otimizadores como **momentum** e **Adam** modificam o passo usando o histórico dos gradientes e dependem menos de ajustar `lr` à mão, mas continuam sendo gradiente descendente por baixo.

## Na prática

Receita de depuração: (1) a perda **deve cair** nos primeiros passos; se sobe, `lr` está alto ou há bug no gradiente (verifique com diferenças finitas); (2) features em escalas muito diferentes (idade de 20 a 60 contra renda na casa dos milhares) criam um vale estreito: **padronize** as colunas; (3) acompanhe a perda no **conjunto de validação** e pare quando ela parar de melhorar (**early stopping**), porque a perda de treino continua caindo mesmo depois de o modelo começar a decorar.

**Detalhe de produção:** a perda que vira `nan` no meio do treino quase sempre tem uma de três causas: `lr` alto demais, um exemplo com valor extremo ou entrada inválida que gera um gradiente enorme, ou um `log`/`exp` sem estabilização numérica. Duas defesas baratas: **limitar a norma do gradiente** (*gradient clipping*) e **registrar a perda e a norma do gradiente** por passo, para ver o ponto em que a coisa começa a divergir em vez de descobrir só no final.

## Perguntas de entrevista

- **O que é o gradiente?** O vetor das derivadas parciais da perda; aponta a direção de maior crescimento, por isso andamos no sentido oposto.
- **Por que um `lr` grande demais diverge?** O passo ultrapassa o mínimo por uma margem maior a cada iteração.
- **Batch, mini-batch e SGD?** Diferem em quantos exemplos entram no gradiente; mini-batch equilibra custo e ruído.
- **Como saber se convergiu?** A perda de validação estabiliza; pare por early stopping, não só por número de épocas.
- **Por que padronizar as features?** Escalas diferentes distorcem o relevo da perda e travam ou desestabilizam o treino.

## Armadilhas comuns

- **Calcular o gradiente errado** e não perceber: confira com diferenças finitas num exemplo pequeno.
- **Olhar só a perda de treino:** ela cai mesmo com sobreajuste.
- **Esquecer a semente** e não conseguir reproduzir um treino que deu certo.
- **Ajustar o `lr` olhando uma curva ruidosa de um mini-batch:** compare médias de várias épocas.

## Checklist de domínio

- [ ] Você escreve a regra de atualização e calcula um passo à mão
- [ ] Você deriva o gradiente da regressão linear com erro quadrático médio
- [ ] Você diagnostica uma perda que sobe ou vira `nan`
- [ ] Você explica batch, mini-batch, early stopping e padronização

## Para ir além

- [Ruder: An overview of gradient descent optimization algorithms (arXiv 1609.04747)](https://arxiv.org/abs/1609.04747)
- [scikit-learn: Stochastic Gradient Descent](https://scikit-learn.org/stable/modules/sgd.html)
- [NumPy: numpy.linalg.lstsq](https://numpy.org/doc/stable/reference/generated/numpy.linalg.lstsq.html)
