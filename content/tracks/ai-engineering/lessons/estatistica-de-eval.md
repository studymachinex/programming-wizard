> **Em uma frase:** uma nota de eval é uma estimativa com incerteza, então você reporta intervalo de confiança, compara versões nos mesmos casos com um teste pareado, calcula quantos casos precisa para ver a diferença que importa e abre os resultados por fatia antes de concluir.

## O problema

"A v2 tem 72% e a v1 tem 70%: melhorou." Com 100 casos, isso é ruído: refaça o eval com outros 100 casos parecidos e a diferença some ou inverte. Times de LLM tomam decisões de lançamento, de troca de modelo e de corte de custo com base em diferenças de um ou dois pontos, em conjuntos pequenos, sem nenhuma medida da incerteza. A estatística necessária é pouca, e entrevistas de AI Engineering perguntam por ela exatamente porque quase ninguém a usa.

## Como funciona

### Intervalo de confiança por bootstrap

A acurácia observada é a média de 0/1 sobre uma **amostra** do que o sistema vai enfrentar. O bootstrap estima a variação sem fórmula: sorteie, **com reposição**, `n` casos do próprio conjunto, calcule a acurácia, repita milhares de vezes e use os percentis (2,5% e 97,5% dão o intervalo de 95%). A semente fixa torna o resultado reproduzível.

```python
import numpy as np


def ic_bootstrap(acertos, n_boot=2000, nivel=0.95, semente=0):
    a = np.asarray(acertos, dtype=float)
    rng = np.random.default_rng(semente)
    medias = a[rng.integers(0, a.size, size=(n_boot, a.size))].mean(axis=1)
    alfa = (1 - nivel) / 2
    return tuple(float(x) for x in np.quantile(medias, [alfa, 1 - alfa]))


for n in (100, 400, 1600):
    acertos = [1] * int(0.72 * n) + [0] * (n - int(0.72 * n))
    baixo, alto = ic_bootstrap(acertos)
    print(f"n={n:4}  acurácia 72%  IC 95% = [{baixo:.3f}, {alto:.3f}]  largura = {alto - baixo:.3f}")
# n= 100  acurácia 72%  IC 95% = [0.630, 0.800]  largura = 0.170
# n= 400  acurácia 72%  IC 95% = [0.675, 0.765]  largura = 0.090
# n=1600  acurácia 72%  IC 95% = [0.697, 0.742]  largura = 0.045
```

A largura cai com a **raiz** de `n`: para reduzir a margem de erro pela metade, quadruplique os casos. Com 100 casos a margem é de cerca de ±9 pontos; os "dois pontos" do início cabem dentro dela com folga.

### Comparar versões: pareado, não independente

As duas versões rodam **nos mesmos casos**, e isso é uma vantagem enorme. Compare só os casos em que elas discordam: `b01` (a nova acertou onde a antiga errou) e `b10` (a nova errou onde a antiga acertou). Se a nova não é melhor, `b01` e `b10` deveriam ser parecidos. O **teste de McNemar exato** é um teste binomial sobre essas discordâncias: sob "sem diferença", cada uma é uma moeda justa.

```python
from math import comb


def mcnemar_exato(b01, b10):
    m, k = b01 + b10, min(b01, b10)
    if m == 0:
        return 1.0
    return min(1.0, 2 * sum(comb(m, i) for i in range(k + 1)) / 2**m)


# 200 casos, A = 65%, B = 67%: B consertou 14 e quebrou 10
print(round(mcnemar_exato(b01=14, b10=10), 3))
# 500 casos, A = 72%, B = 76%: B consertou 30 e quebrou 10
print(round(mcnemar_exato(b01=30, b10=10), 4))
# 0.541
# 0.0022
```

Dois pontos com 14 consertos e 10 quebras: p = 0,54, **nada** a concluir. Quatro pontos com 30 e 10 (a mesma diferença líquida de 4 pontos em 500 casos): p = 0,002. E repare: um teste de duas proporções independentes, que muita gente usa por reflexo, não rejeitaria esses 4 pontos (p em torno de 0,15), porque ignora que os casos são os mesmos. O pareado é a ferramenta mais poderosa que você tem de graça.

### Quantos casos eu preciso?

Antes de montar o conjunto, calcule o tamanho para o que você quer detectar. Com poder de 80% e 5% de significância, detectar 3 pontos de diferença a partir de 70% exige cerca de **3.550 casos por versão** num desenho independente, e cerca de **870 no total** num desenho pareado com 10% de discordância. Metade da diferença pede quatro vezes mais casos. Se o seu conjunto tem 200 casos, ele só enxerga diferenças grandes, e vale dizer isso no relatório em vez de declarar empate.

## Na prática

- **Reporte intervalo, sempre.** Uma tabela `versão | n | acurácia | IC` custa uma linha de código e acaba com discussões.
- **Compare nos mesmos casos** e use o teste pareado; guarde os resultados por caso, não só a média.
- **Abra por fatia.** A média geral pode esconder uma fatia que piorou, e pode até **inverter** a conclusão (paradoxo de Simpson): a versão B ganha no total e perde em todas as fatias porque foi medida com mais perguntas fáceis. Compare por fatia ou padronize os pesos.
- **Cuidado com tantas comparações.** Se você testa 20 variações de prompt no mesmo conjunto e uma "vence" com p = 0,04, esse resultado é esperado por acaso; confirme no conjunto de teste que ninguém usou para escolher.

**Detalhe de produção:** com `temperature > 0` (ou com juiz LLM) o próprio sistema varia entre execuções, e essa variação soma-se à de amostragem dos casos. Antes de aceitar um gate de CI, rode a **mesma versão duas vezes** e meça o quanto a nota oscila; a margem do gate precisa ser maior que esse ruído, ou o time passa a re-executar até ficar verde.

## Armadilhas comuns

- **Reportar acurácia sem intervalo.** Dois pontos de diferença em 100 casos não são evidência.
- **Teste independente em dados pareados.** Perde poder e deixa passar melhorias reais.
- **Concluir pela média.** Simpson e regressões por fatia ficam escondidos.
- **Escolher a melhor entre muitas variações no mesmo conjunto.** Você mede sorte; separe um conjunto de teste.
- **Intervalo de fatia pequena ignorado.** Com 12 casos a margem passa de ±25 pontos.

## Checklist de domínio

- [ ] Você calcula um intervalo de confiança por bootstrap com semente fixa
- [ ] Você compara duas versões com um teste pareado (McNemar ou permutação)
- [ ] Você estima quantos casos precisa para detectar uma diferença de 3 pontos
- [ ] Você explica o paradoxo de Simpson e por que abrir por fatia importa

## Para ir além

- [Miller: Adding Error Bars to Evals (arXiv 2411.00640)](https://arxiv.org/abs/2411.00640)
- [SciPy: scipy.stats.bootstrap](https://docs.scipy.org/doc/scipy/reference/generated/scipy.stats.bootstrap.html)
- [SciPy: scipy.stats.binomtest](https://docs.scipy.org/doc/scipy/reference/generated/scipy.stats.binomtest.html)
