> **Em uma frase:** previsão só tem valor quando alimenta uma decisão, e decisões com custos assimétricos pedem um quantil da distribuição (não a média): o ponto de pedido de estoque usa o quantil do erro no prazo de reposição, e a alocação sob restrições é um problema de programação linear que o `scipy` resolve.

## O problema

O modelo prevê 700 unidades de demanda na próxima semana. Quanto você compra? Se faltar produto, perde-se a venda; se sobrar, paga-se estocagem. Os dois erros custam coisas diferentes, e a média da previsão ignora isso. A vaga de "motores de previsão e otimização" pede exatamente esta segunda metade: transformar uma previsão (com incerteza) em **uma ação** que respeita **restrições** (capacidade, orçamento, prazos). Em entrevista, "como usar essa previsão para decidir estoque?" separa quem parou no MAE de quem entrega valor.

## Como funciona

### Estoque: ponto de pedido e nível de serviço

Quando o estoque disponível cai ao **ponto de pedido**, você pede mais. O pedido leva `prazo` dias (lead time) para chegar, e nesse intervalo a demanda consome o estoque: `ponto de pedido = demanda prevista no prazo + estoque de segurança`. O **estoque de segurança** cobre o erro da previsão; com **nível de serviço** de 95%, em 95% dos ciclos de reposição a demanda do prazo não passa do ponto de pedido.

O erro que importa é o da demanda **acumulada** no prazo (erros de dias diferentes se cancelam em parte, e o desvio cresce perto de `raiz(prazo)`). Quando faltar e sobrar custam diferente, o estoque ótimo é o quantil `Cu / (Cu + Co)` da distribuição da demanda (modelo do jornaleiro, *newsvendor*), em que `Cu` é o custo de faltar uma unidade e `Co` o de sobrar uma.

```python
import numpy as np
from statistics import NormalDist

rng = np.random.default_rng(8)
prazo = 7

def demanda_no_prazo(n):                              # demanda diária com picos ocasionais (sintética)
    base = 100 + rng.normal(0, 8, (n, prazo))
    picos = rng.random((n, prazo)) < 0.06
    return (base + picos * rng.exponential(120, (n, prazo))).sum(axis=1)

previsao = 100.0 * prazo                              # previsão de ponto para o prazo (a base, sem os picos)
historico, novos = demanda_no_prazo(3000), demanda_no_prazo(5000)
erros = historico - previsao                          # erro do backtest acumulado no prazo

nivel = 0.95
seg_normal = erros.mean() + NormalDist().inv_cdf(nivel) * erros.std(ddof=1)
seg_empirico = np.quantile(erros, nivel)
for nome, seg in [("normal", seg_normal), ("empírico", seg_empirico)]:
    ponto = previsao + seg
    print(f"{nome:9s} segurança = {seg:6.1f}  ponto de pedido = {ponto:6.1f}  serviço real = {np.mean(novos <= ponto):.3f}")

critico = 5 / (5 + 1)                                 # faltar custa 5 por unidade, sobrar custa 1 (hipotético)
print("quantil crítico:", round(critico, 3), "-> estoque alvo:", round(float(previsao + np.quantile(erros, critico)), 1))
# normal    segurança =  237.4  ponto de pedido =  937.4  serviço real = 0.934
# empírico  segurança =  295.4  ponto de pedido =  995.4  serviço real = 0.955
# quantil crítico: 0.833 -> estoque alvo: 815.6
```

Com picos de cauda longa, `média + z * desvio` entrega 93,4% de serviço para um alvo de 95%; o quantil empírico dos erros entrega 95,5%.

### Alocação: programação linear

Numa **programação linear** você minimiza `c · x` sujeito a restrições lineares (`A_ub x <= b_ub`, `A_eq x == b_eq`) e `x >= 0`. No problema de transporte, `x[i][j]` é o que vai do centro `i` à região `j`, `c[i][j]` é o frete unitário, a saída de cada centro respeita a capacidade e a chegada a cada região é a demanda prevista. `scipy.optimize.linprog` com `method="highs"` resolve problemas desse tamanho sem esforço.

```python
import numpy as np
from scipy.optimize import linprog

custo = np.array([[4, 6, 9], [5, 3, 8]], dtype=float)      # frete por unidade: 2 centros x 3 regiões (hipotético)
capacidade = np.array([60, 50], dtype=float)
demanda = np.array([30, 40, 30], dtype=float)               # previsão por região (hipotética)
m, n = custo.shape

A_ub = np.zeros((m, m * n))                                  # sai de cada centro <= capacidade
for i in range(m):
    A_ub[i, i * n:(i + 1) * n] = 1
A_eq = np.zeros((n, m * n))                                  # chega a cada região == demanda
for j in range(n):
    A_eq[j, j::n] = 1

res = linprog(custo.ravel(), A_ub=A_ub, b_ub=capacidade, A_eq=A_eq, b_eq=demanda, bounds=(0, None), method="highs")
print("viável:", res.success, "| custo total:", res.fun)
print(res.x.reshape(m, n))
print("preço-sombra das capacidades:", res.ineqlin.marginals)

quebrado = linprog(custo.ravel(), A_ub=A_ub, b_ub=[40, 40], A_eq=A_eq, b_eq=demanda, bounds=(0, None), method="highs")
print("capacidade 40+40:", quebrado.success, "|", quebrado.message[:40])
# viável: True | custo total: 500.0
# [[30.  0. 20.]
#  [ 0. 40. 10.]]
# preço-sombra das capacidades: [-0. -1.]
# capacidade 40+40: False | The problem is infeasible. (HiGHS Status
```

O **preço-sombra** (`marginals`) diz quanto o custo ótimo muda por unidade extra de capacidade: aqui, cada unidade a mais no centro 2 economiza 1 (troca frete de 9 por 8 na região 3). O centro 1 tem preço-sombra zero: capacidade sobrando. Responde "vale expandir este centro?".

## Na prática

Planeje com o **quantil** adequado ao custo, não com a média; use programação linear quando o problema for contínuo e linear, e programação **inteira** (`scipy.optimize.milp`) quando as variáveis forem pedidos de caminhão ou lotes fechados. Trate "inviável" como um resultado, não como exceção: o plano de contingência (permitir falta com penalidade, relaxar uma restrição) precisa existir antes do dia em que a previsão passar da capacidade.

**Detalhe de produção:** a decisão **contamina os dados**. Se o plano limita o estoque, as vendas futuras passam a ser censuradas pelo próprio plano, e treinar a próxima versão do modelo nessas vendas reforça a decisão anterior. Registre separadamente demanda observada, estoque disponível e ações tomadas; reotimize em **horizonte rolante** (a cada ciclo, com a previsão atualizada, aplicando só a primeira decisão); e dê limite de tempo e plano B ao solver: otimização que não termina na janela do pedido noturno vale menos que uma regra simples que termina.

## Perguntas de entrevista

- **Como a previsão vira estoque?** Ponto de pedido: previsão no prazo mais estoque de segurança, calculado como quantil do erro acumulado no prazo para o nível de serviço pedido.
- **Por que o estoque de segurança cresce com a raiz do prazo?** Erros independentes de dias diferentes se somam em variância, não em desvio.
- **Faltar custa 5 e sobrar custa 1: qual quantil?** `5 / (5 + 1)` = 83,3%.
- **O que é preço-sombra?** A variação do custo ótimo por unidade a mais de uma restrição; indica onde o recurso vale mais.
- **E se o problema for inviável?** Devolver o diagnóstico, relaxar com penalidade ou acionar a regra de contingência.

## Armadilhas comuns

- **Planejar com a média** quando os custos de faltar e sobrar são diferentes.
- **Multiplicar o erro diário pelo prazo** em vez de medir o erro acumulado.
- **Deixar a inviabilidade virar exceção** não tratada.
- **Retreinar com vendas censuradas pelo próprio plano.**

## Checklist de domínio

- [ ] Você calcula ponto de pedido com quantil empírico e confere o nível de serviço obtido
- [ ] Você escolhe o quantil pelo custo de faltar e de sobrar
- [ ] Você formula e resolve um problema de transporte com `linprog`
- [ ] Você lê o preço-sombra e trata inviabilidade

## Para ir além

- [SciPy: scipy.optimize.linprog](https://docs.scipy.org/doc/scipy/reference/generated/scipy.optimize.linprog.html)
- [SciPy: scipy.optimize.milp (programação inteira)](https://docs.scipy.org/doc/scipy/reference/generated/scipy.optimize.milp.html)
- [FPP3: intervalos de previsão (a incerteza que alimenta a decisão)](https://otexts.com/fpp3/prediction-intervals.html)
- [Newsvendor model (Wikipedia)](https://en.wikipedia.org/wiki/Newsvendor_model)
