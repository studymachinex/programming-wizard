> **Em uma frase:** um embedding transforma um token (ou um texto) num vetor em que "parecido" vira "perto", e a atenção é o mecanismo que deixa cada posição do texto olhar para as outras e misturar as informações relevantes, com pesos calculados na hora.

## O problema

Você usa um LLM todo dia e ele continua sendo uma caixa preta: por que "banco" na frase "sentei no banco da praça" não é tratado como o banco que empresta dinheiro? Por que a busca semântica encontra "reembolso" quando o usuário escreveu "devolver o produto"? E por que dobrar o tamanho do contexto custa muito mais que o dobro? As três perguntas se respondem com duas ideias: **embeddings** e **atenção**. Você não precisa da matemática completa do transformer para trabalhar bem com ele; precisa da intuição certa, que é o que esta aula dá.

## Como funciona

### Embeddings: significado como posição

Um embedding é uma lista de números (de algumas centenas a milhares) que representa um token ou um texto. O treino organiza o espaço de modo que itens usados em contextos parecidos fiquem **próximos**. A medida usual de proximidade é o **cosseno do ângulo** entre dois vetores: 1 significa mesma direção, 0 ortogonal (sem relação), -1 direções opostas. Com os vetores normalizados, o cosseno é só o produto escalar.

Aqui vão três vetores de 3 dimensões feitos à mão, para enxergar o mecanismo (as dimensões são "realeza", "ser humano feminino" e "fruta"; num modelo real as dimensões não têm nome):

```python
import numpy as np


def cosseno(a, b):
    a, b = np.asarray(a, dtype=float), np.asarray(b, dtype=float)
    return float(a @ b / (np.linalg.norm(a) * np.linalg.norm(b)))


rainha = [0.9, 0.9, 0.0]
rei = [0.9, 0.1, 0.0]
banana = [0.0, 0.0, 1.0]

print(round(cosseno(rainha, rei), 3))     # 0.781: parecidos
print(round(cosseno(rainha, banana), 3))  # 0.0: sem relação
```

Há dois tipos de embedding na prática. Os **de entrada**, uma tabela que associa cada token do vocabulário a um vetor, e os **de texto**, produzidos por um modelo dedicado que lê uma frase ou um parágrafo e devolve um vetor só; são estes que alimentam a busca semântica (RAG). Ponto de produção importante: vetores de modelos diferentes (ou de versões diferentes do mesmo modelo) **não são comparáveis**. Trocar de modelo de embedding obriga a recalcular o índice inteiro.

### Atenção: olhar para o que importa

Na frase "o gato não subiu no telhado porque **ele** estava cansado", o que "ele" significa? O modelo precisa ligar "ele" a "gato" a quatro posições de distância. A atenção faz isso assim: cada posição gera três vetores a partir do seu embedding. A **consulta** (*query*, `q`) é "o que estou procurando"; a **chave** (*key*, `k`) é "o que eu ofereço"; o **valor** (*value*, `v`) é "a informação que entrego se me escolherem". Para uma posição, o modelo:

1. compara `q` com a chave `k` de cada posição por produto escalar, dividindo por `sqrt(d)` (para os números não crescerem com a dimensão);
2. transforma as notas em pesos que somam 1 com um **softmax**;
3. devolve a **média dos valores `v` ponderada por esses pesos**.

```python
import numpy as np


def softmax(x):
    e = np.exp(x - np.max(x))     # subtrair o máximo evita overflow
    return e / e.sum()


d = 2
q = np.array([1.0, 0.0])                                   # "ele": procura um sujeito
K = np.array([[1.0, 0.0], [0.0, 1.0], [0.9, 0.1]])         # "gato", "telhado", "ele mesmo"
V = np.array([[10.0, 0.0], [0.0, 10.0], [8.0, 1.0]])       # a informação de cada um

pesos = softmax(K @ q / np.sqrt(d))
print(np.round(pesos, 3))                # [0.412 0.203 0.384]: quem recebe mais atenção
print(np.round(pesos @ V, 2))            # [7.2  2.42]: mistura ponderada dos valores
```

Os pesos mostram para onde a posição "olhou": "gato" e "ele mesmo" recebem mais que "telhado". O transformer repete isso em **várias cabeças** (cada uma aprende um tipo de relação), em dezenas de camadas, e para **todas as posições ao mesmo tempo**. Em geração de texto vale a **máscara causal**: a posição `i` só olha para `j <= i`, porque o futuro ainda não existe.

## Na prática

Duas consequências de engenharia saem direto da conta. Primeira: cada posição se compara com todas as anteriores, então a matriz de pesos tem tamanho `n x n`, e o custo cresce com o **quadrado** do contexto. Dobrar o prompt quadruplica o trabalho de atenção; é por isso que contexto longo é lento e caro, mesmo com otimizações. Segunda: a atenção **mistura** informação, não "lembra" fatos. O modelo usa o que está no contexto com muito mais confiabilidade do que o que está só nos seus parâmetros, e é por isso que dar o documento ao modelo (RAG) funciona melhor que perguntar de memória.

O detalhe que quem opera sente na pele: a atenção **não trata todas as posições por igual**. Em contextos longos, informação no **meio** do prompt tende a ser usada pior que a do começo e a do fim, um efeito medido em pesquisa conhecido como "perdido no meio". Se uma instrução crítica está enterrada no meio de 60 mil tokens, ela pode ser ignorada. Posicione instruções importantes no início ou no fim, repita-as perto da pergunta, e meça com os seus dados em vez de assumir que contexto maior é sempre melhor.

## Armadilhas comuns

- **Misturar embeddings de modelos diferentes** no mesmo índice: as distâncias deixam de ter sentido.
- **Comparar vetores sem normalizar** quando o ranking deveria ser por cosseno: o produto escalar bruto favorece vetores de norma grande.
- **Tratar atenção como memória.** O que não está no contexto (ou nos pesos) o modelo não sabe; e o que saiu da janela, esqueceu.
- **Achar que contexto maior é sempre melhor.** Custo cresce, e a qualidade pode cair com informação irrelevante em volta.
- **Interpretar pesos de atenção como explicação** do raciocínio do modelo: são uma peça do cálculo, não uma justificativa.

## Checklist de domínio

- [ ] Você explica o que um embedding representa e o que o cosseno mede
- [ ] Você descreve query, key e value e o papel do softmax
- [ ] Você explica a máscara causal e por que o custo da atenção cresce com o quadrado do contexto
- [ ] Você sabe por que trocar de modelo de embedding exige reindexar
- [ ] Você sabe onde colocar instruções críticas num prompt longo

## Para ir além

- [Vaswani et al., 2017: Attention Is All You Need](https://arxiv.org/abs/1706.03762)
- [Jay Alammar: The Illustrated Transformer](https://jalammar.github.io/illustrated-transformer/)
- [Mikolov et al., 2013: Efficient Estimation of Word Representations in Vector Space](https://arxiv.org/abs/1301.3781)
- [Liu et al., 2023: Lost in the Middle](https://arxiv.org/abs/2307.03172)
