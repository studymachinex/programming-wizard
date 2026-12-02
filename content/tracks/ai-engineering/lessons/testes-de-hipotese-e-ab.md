> **Em uma frase:** um teste de hipótese pergunta se a diferença observada seria surpreendente caso não houvesse efeito nenhum; o p-valor mede essa surpresa, o poder mede a chance de enxergar um efeito real, e o tamanho da amostra, o número de espiadas e o número de comparações decidem se o resultado merece confiança.

## O problema

Você roda um A/B: a variante B converte 11,0% contra 10,0% da A. Lançar? Com poucos usuários, essa diferença é ruído. E há a armadilha mais traiçoeira: o time "dá uma olhada" no painel todo dia e encerra o teste quando aparece `p < 0,05`, ou testa 20 variações e comemora a que "ganhou". A taxa real de falsos positivos fica bem acima dos 5% prometidos. É o conteúdo central de "A/B testing" em entrevista e a base da avaliação de LLMs.

## Como funciona

### As definições, sem mito

- **Hipótese nula (H0):** "não há diferença"; ponto de partida do cálculo.
- **p-valor:** a probabilidade de observar uma diferença **pelo menos tão extrema** quanto a vista, **assumindo que H0 é verdadeira**. Um `p = 0,02` diz que, sem efeito nenhum, você veria algo assim em cerca de 2% das repetições. Ele **não** é a probabilidade de H0 ser verdadeira, nem a de B ser melhor, nem a chance de o resultado se repetir.
- **Nível de significância `alfa`** (convencionalmente 0,05): o limite que você fixa **antes** para rejeitar H0; é a taxa de falsos positivos (erro tipo I) que você aceita.
- **Poder:** a probabilidade de **rejeitar H0 quando existe um efeito real** de um dado tamanho. Poder de 80% significa que, se o efeito é aquele, você o detecta em 80% das repetições; o resto são falsos negativos (erro tipo II).
- **Efeito mínimo detectável (MDE):** o menor efeito que o seu plano (amostra, `alfa`, poder) consegue enxergar.

"Sem significância" **não** quer dizer "sem efeito": com amostra pequena, o teste não tinha poder. E um `p` minúsculo com amostra gigante pode ser um efeito irrelevante: olhe o tamanho do efeito e o intervalo, não só o p-valor.

### Teste z de duas proporções e tamanho da amostra

Sob H0 as variantes compartilham a mesma taxa `p` (a combinada) e o erro padrão da diferença é `raiz(p(1-p)(1/n_a + 1/n_b))`. O `z` é a diferença dividida por esse erro; o p-valor bilateral é `2 * (1 - Phi(|z|))`. O tamanho por grupo para detectar `delta` (de `p1` para `p2`) é `(z_alfa + z_poder)² * (p1(1-p1) + p2(1-p2)) / delta²`.

```python
from math import ceil, sqrt
from statistics import NormalDist

N = NormalDist()


def teste_z(conv_a, n_a, conv_b, n_b):
    pa, pb = conv_a / n_a, conv_b / n_b
    p = (conv_a + conv_b) / (n_a + n_b)                       # taxa combinada sob H0
    ep = sqrt(p * (1 - p) * (1 / n_a + 1 / n_b))
    z = (pb - pa) / ep
    return z, 2 * (1 - N.cdf(abs(z)))                          # p-valor bilateral


def n_por_grupo(p1, delta, alfa=0.05, poder=0.8):
    p2 = p1 + delta
    z = N.inv_cdf(1 - alfa / 2) + N.inv_cdf(poder)
    return ceil(z * z * (p1 * (1 - p1) + p2 * (1 - p2)) / delta**2)


# 10,0% contra 11,0%, 10.000 por grupo (números hipotéticos)
z, p = teste_z(1000, 10_000, 1100, 10_000)
print(f"z={z:.3f}  p={p:.4f}")                                # z=2.307  p=0.0211

# o mesmo +1 ponto com 2.000 por grupo
z, p = teste_z(200, 2_000, 220, 2_000)
print(f"z={z:.3f}  p={p:.4f}")                                # z=1.032  p=0.3023

# por grupo, para detectar 10% -> 11% com 80% de poder
print(n_por_grupo(0.10, 0.01))                                # 14749
print(n_por_grupo(0.10, 0.005))                               # 57760: metade do efeito, ~4x os usuários
```

O mesmo ponto de diferença é significativo com 10.000 por grupo e inconclusivo com 2.000; detectar a metade do efeito exige cerca de **quatro vezes** os usuários, pois `n` cresce com `1 / delta²`.

### Espiar e comparar demais

Cada vez que você olha o p-valor e decide parar ou continuar, você faz outro teste. Na simulação a seguir A e B são **idênticos** (10% nos dois):

```python
import numpy as np
from math import erf, sqrt

rng = np.random.default_rng(0)


def p_valor(ca, na, cb, nb):
    p = (ca + cb) / (na + nb)
    ep = np.sqrt(p * (1 - p) * (1 / na + 1 / nb))
    z = (cb / nb - ca / na) / ep
    return 1 - erf(abs(z) / sqrt(2))                          # = 2 * (1 - cdf(|z|))


n_final, espiadas, rodadas = 10_000, 10, 1000
olhada_unica = espiando = 0
for _ in range(rodadas):
    a = rng.random(n_final) < 0.10
    b = rng.random(n_final) < 0.10
    olhada_unica += p_valor(a.sum(), n_final, b.sum(), n_final) < 0.05
    # espia 10 vezes e para na primeira com p < 0,05
    for k in range(1, espiadas + 1):
        n = n_final * k // espiadas
        if p_valor(a[:n].sum(), n, b[:n].sum(), n) < 0.05:
            espiando += 1
            break
print(f"olhando uma vez no fim:  {olhada_unica / rodadas:.1%} de falsos positivos")   # 4.2%
print(f"espiando {espiadas} vezes:         {espiando / rodadas:.1%} de falsos positivos")  # 18.1%

# 20 testes sem efeito nenhum: chance de pelo menos um p < 0,05
print(f"{1 - 0.95 ** 20:.1%}")                                # 64.2%
```

Olhar uma vez mantém os falsos positivos perto dos 5% prometidos; espiar dez vezes os leva a cerca de 18%. Com 20 comparações sem efeito algum, a chance de pelo menos um `p < 0,05` é 64,2%. As saídas: **fixe o tamanho da amostra e a data de decisão antes**, use métodos sequenciais se precisar parar cedo, e corrija as comparações múltiplas: **Bonferroni** (`p * m`), **Holm** (mais poderoso, mesma garantia) ou **Benjamini-Hochberg** (controla a fração de falsas descobertas).

## Na prática

Antes de lançar: defina a métrica principal e o MDE que interessa ao negócio, calcule `n`, converta em dias de tráfego e arredonde para semanas inteiras (dias úteis e fins de semana se comportam diferente). Ao analisar, confira primeiro a divisão entre variantes (SRM, *sample ratio mismatch*): se planejou 50/50 e veio 53/47 com dezenas de milhares de usuários, há um bug de atribuição e a conclusão de conversão não vale.

**Detalhe de produção:** a variante nova costuma ter um efeito de **novidade** nos primeiros dias (usuários exploram o que mudou) que pode não se manter. Um teste curto mede a novidade, não o efeito de longo prazo; verifique se o efeito decai ao longo das semanas antes de lançar.

## Perguntas de entrevista

- **O que é o p-valor?** A probabilidade de ver um resultado tão extremo quanto o observado se H0 fosse verdadeira. Não é `P(H0 | dados)`.
- **O que é poder?** A chance de detectar um efeito real de dado tamanho; típico 80%.
- **Resultado sem significância: os grupos são iguais?** Não: pode ser falta de poder; olhe o intervalo.
- **Por que espiar é um problema?** Cada espiada é um teste; os falsos positivos acumulam além do `alfa`.
- **Como lidar com 20 métricas?** Uma principal definida antes; nas demais, corrija (Holm, BH).

## Armadilhas comuns

- **Interpretar `p > 0,05` como "sem efeito"**, parar quando dá significativo ou escolher a métrica depois de ver os dados.
- **Ignorar o SRM** e analisar um experimento com a divisão quebrada.

## Checklist de domínio

- [ ] Você define p-valor, `alfa`, poder e MDE sem consultar
- [ ] Você calcula o tamanho de amostra de um A/B de proporções
- [ ] Você explica por que espiar e comparar demais inflam os falsos positivos
- [ ] Você escolhe e aplica Bonferroni, Holm ou Benjamini-Hochberg

## Para ir além

- [American Statistical Association: declaração sobre p-valores (PDF)](https://www.amstat.org/asa/files/pdfs/p-valuestatement.pdf)
- [SciPy: scipy.stats.false_discovery_control](https://docs.scipy.org/doc/scipy/reference/generated/scipy.stats.false_discovery_control.html)
- [Johari et al.: Always Valid Inference, análise sequencial em A/B (arXiv 1512.04922)](https://arxiv.org/abs/1512.04922)
