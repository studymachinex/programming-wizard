> **Em uma frase:** a busca exata compara a consulta com todos os vetores e é a verdade contra a qual se mede qualquer índice; a aproximada troca uma fração do recall por latência, e a dimensionalidade alta faz essa troca ser inevitável e difícil de ajustar sem medir.

## O problema

O RAG do módulo anterior funciona com mil trechos: uma multiplicação de matriz e pronto. Com 20 milhões de chunks de 1.024 dimensões, a mesma conta lê cerca de 80 GB de memória **por consulta**. Nenhuma máquina responde isso em 50 ms para centenas de consultas por segundo. A saída é um índice que examina só uma fração dos vetores, e a pergunta de engenharia passa a ser: quanto da resposta certa você aceita perder, e como saber quanto está perdendo?

## Como funciona

### Busca exata (flat)

Comparar a consulta com todos os `n` vetores custa `O(n·d)` por consulta. Em termos de hardware, o gargalo costuma ser a **largura de banda de memória** (ler `n·d·4` bytes), não a aritmética. Por isso a versão em lote, com uma única multiplicação `consultas @ base.T`, ganha tanto de um laço: ela usa BLAS e reaproveita cada vetor lido para várias consultas. A busca exata é correta por construção, simples e, até algumas centenas de milhares de vetores, frequentemente a melhor escolha. Ela também é o **oráculo** para medir o resto.

### Por que não dá para ser exato e rápido: a maldição da dimensionalidade

Índices de árvore (k-d tree) funcionam bem em 2 ou 3 dimensões e deixam de funcionar perto de 20: em dimensão alta, as distâncias de um ponto a todos os outros **se concentram**, o vizinho mais próximo fica quase tão longe quanto o mais distante, e nenhuma partição do espaço consegue descartar regiões inteiras com segurança. O código abaixo mede isso com dados aleatórios:

```python
import numpy as np

rng = np.random.default_rng(0)


def contraste(dim, n=5000):
    """Quão mais longe está o vizinho mais distante do mais próximo, relativo ao mais próximo."""
    base = rng.normal(size=(n, dim))
    q = rng.normal(size=dim)
    d = np.linalg.norm(base - q, axis=1)
    return (d.max() - d.min()) / d.min()


for dim in (2, 8, 32, 128, 768):
    print(f"dim={dim:4d}  contraste={contraste(dim):.2f}")
# dim=   2  contraste=145.87
# dim=   8  contraste=5.84
# dim=  32  contraste=1.07
# dim= 128  contraste=0.48
# dim= 768  contraste=0.19
```

Dados reais de embedding não são uniformes (têm estrutura, e é ela que os índices exploram), mas o efeito explica por que os índices vetoriais são **aproximados**: eles abrem mão de garantir o vizinho exato e apostam que, na prática, a estrutura dos dados deixa achar quase todos.

### Recall contra latência

O **recall@k** é a fração dos `k` vizinhos exatos que o índice devolveu. Todo índice tem um parâmetro que troca recall por trabalho (`nprobe` no IVF, `ef_search` no HNSW). O bloco abaixo monta um "índice" muito simples, que parte a base em listas ao redor de pontos sorteados, e mede as duas pontas da troca: recall e fração da base examinada.

```python
import numpy as np

rng = np.random.default_rng(1)
n, dim, nlist = 20_000, 64, 64
centros = rng.normal(size=(40, dim)) * 0.7
base = (centros[rng.integers(0, 40, n)] + rng.normal(size=(n, dim))).astype(np.float32)
consultas = (centros[rng.integers(0, 40, 100)] + rng.normal(size=(100, dim))).astype(np.float32)


def exata(q, k=10):
    # ||b - q||^2 sem a raiz; uma multiplicação matriz-vetor faz o trabalho pesado
    d2 = (base**2).sum(1) - 2 * base @ q
    return set(np.argpartition(d2, k)[:k])


# "índice" tosco: cada vetor vai para a lista do centroide (uma amostra da base) mais próximo
amostra = base[rng.choice(n, nlist, replace=False)]
rotulo = ((base**2).sum(1)[:, None] - 2 * base @ amostra.T + (amostra**2).sum(1)).argmin(1)
listas = [np.flatnonzero(rotulo == j) for j in range(nlist)]


def aproximada(q, nprobe, k=10):
    ordem = np.argsort(((amostra - q) ** 2).sum(1))[:nprobe]
    cand = np.concatenate([listas[j] for j in ordem])
    d2 = ((base[cand] - q) ** 2).sum(1)
    return set(cand[np.argsort(d2)[:k]]), len(cand)


verdade = [exata(q) for q in consultas]
for nprobe in (1, 2, 4, 8, 16, 64):
    resultados = [aproximada(q, nprobe) for q in consultas]
    recall = np.mean([len(r[0] & v) / 10 for r, v in zip(resultados, verdade)])
    visitado = np.mean([r[1] for r in resultados]) / n
    print(f"nprobe={nprobe:2d}  recall@10={recall:.2f}  fração da base examinada={visitado:.0%}")
# nprobe= 1  recall@10=0.36  fração da base examinada=3%
# nprobe= 2  recall@10=0.55  fração da base examinada=5%
# nprobe= 4  recall@10=0.72  fração da base examinada=11%
# nprobe= 8  recall@10=0.86  fração da base examinada=22%
# nprobe=16  recall@10=0.95  fração da base examinada=40%
# nprobe=64  recall@10=1.00  fração da base examinada=100%
```

Dois fatos saem daqui. Primeiro, a curva tem **retorno decrescente**: dobrar o trabalho de 8 para 16 listas compra nove pontos de recall, e de 16 para 64 compra cinco, a um custo muito maior. Segundo, com `nprobe` igual ao total de listas você volta à busca exata, sem ganho algum. A aula seguinte mostra como particionar de forma muito melhor que sortear pontos.

## Na prática

O procedimento de produção tem quatro passos: (1) colete uma amostra de **consultas reais** (de logs, não do próprio corpus); (2) rode a busca exata nelas para ter a verdade; (3) suba o parâmetro de busca até o recall@k bater a meta que o produto aceita (0,95 é um ponto de partida comum); (4) pare no **primeiro** valor que bate, porque cada passo acima custa latência. Refaça a medição quando o corpus, o modelo de embedding ou o tipo de consulta mudar.

**O que só quem pôs em produção sabe:** o recall medido com consultas "do corpus" (o texto de um chunk usado como pergunta) é otimista. Consultas reais caem em regiões mais esparsas do espaço, onde o índice erra mais. Um índice com 0,98 em teste sintético pode estar em 0,85 no tráfego real, e ninguém percebe porque a resposta ainda "parece boa": o chunk certo simplesmente não foi recuperado e o modelo respondeu com o segundo melhor.

## Armadilhas comuns

- **Medir recall com consultas sintéticas** extraídas do próprio corpus.
- **Comparar índices só por latência média.** Olhe também p95 e p99, que é onde o `nprobe` alto dói.
- **Usar índice aproximado com poucos milhares de vetores.** A busca exata é mais rápida, mais simples e sem erro.
- **Confundir recall com qualidade da resposta.** Recall mede se o índice achou o que a busca exata acharia; se a busca exata já recupera mal, o índice só reproduz o problema mais rápido.

## Checklist de domínio

- [ ] Você escreve a busca exata em lote com produto matricial e explica o custo em memória
- [ ] Você explica por que a dimensão alta impede índices exatos eficientes
- [ ] Você calcula recall@k contra a busca exata e escolhe o parâmetro de busca pelo primeiro valor que atinge a meta
- [ ] Você sabe dizer quando não vale a pena usar índice aproximado

## Para ir além

- [FAISS wiki: Guidelines to choose an index](https://github.com/facebookresearch/faiss/wiki/Guidelines-to-choose-an-index)
- [ANN-Benchmarks: comparação de índices por recall e consultas por segundo](https://ann-benchmarks.com/)
- [Malkov e Yashunin, HNSW: Efficient and robust approximate nearest neighbor search](https://arxiv.org/abs/1603.09320)
