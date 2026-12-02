> **Em uma frase:** pytest testa com funções simples e `assert`, e numpy troca laços Python por operações sobre arrays inteiros, que é o que torna viável comparar uma consulta com milhares de embeddings; dominar os dois é a base para o restante da trilha.

## O problema

Toda a trilha depende de duas habilidades. A primeira é **provar que o código funciona** sem rede e sem sorte: um teste que chama um modelo de verdade falha de forma diferente a cada execução e custa dinheiro. A segunda é **calcular sobre muitos números de uma vez**: um embedding tem centenas de dimensões e uma busca compara a consulta com milhares deles. Um laço `for` em Python puro faz isso, mas centenas de vezes mais devagar: normalizar 100 mil vetores de 128 dimensões leva poucas dezenas de milissegundos vetorizado e dezenas de segundos no laço (medição de ordem de grandeza, varia com a máquina). Quem vem do Java conhece JUnit e arrays; aqui você aprende o equivalente idiomático.

## Como funciona

### pytest em uma tela

O pytest descobre arquivos `test_*.py` e funções `test_*`, e usa o `assert` puro do Python: quando falha, reescreve a expressão e mostra os dois lados. Não há classes nem métodos `assertEquals`. Três recursos cobrem quase tudo:

- **fixture**: função marcada com `@pytest.fixture` que prepara um dado; o teste a recebe pelo **nome do parâmetro** (injeção de dependência por nome);
- **parametrize**: roda o mesmo teste com várias entradas, cada uma aparecendo como um teste separado;
- **`pytest.approx`** para comparar floats (`0.1 + 0.2 == 0.3` é falso em ponto flutuante) e **`pytest.raises`** para exigir uma exceção.

```python
import pytest


def custo(tokens, preco_por_milhao):
    if tokens < 0:
        raise ValueError("tokens negativos")
    return tokens * preco_por_milhao / 1_000_000


@pytest.fixture
def preco():
    return 3.0


def test_custo_de_um_milhao(preco):
    assert custo(1_000_000, preco) == 3.0


@pytest.mark.parametrize("tokens, esperado", [(0, 0.0), (500_000, 1.5), (2_000_000, 6.0)])
def test_custo_varios_tamanhos(preco, tokens, esperado):
    assert custo(tokens, preco) == pytest.approx(esperado)


def test_rejeita_tokens_negativos(preco):
    with pytest.raises(ValueError, match="negativos"):
        custo(-1, preco)


def test_soma_de_floats_pede_approx():
    assert 0.1 + 0.2 != 0.3
    assert 0.1 + 0.2 == pytest.approx(0.3)
```

Salvo num arquivo `test_custo.py`, `pytest -q` roda tudo e mostra um ponto por teste que passou. Os nomes em português que descrevem o comportamento (`test_rejeita_tokens_negativos`) valem como documentação: quando um falha, o nome já diz o que quebrou. Para código que usa relógio ou modelo, **injete** a dependência como parâmetro (um `dormir` ou um modelo falso), do mesmo jeito que você injetaria um `Clock` no Java. É isso que faz os testes serem determinísticos.

### numpy: arrays, formato e broadcasting

Um `ndarray` guarda números de um único tipo num bloco contíguo de memória; as operações rodam em C. O atributo central é o **formato** (`shape`). O *broadcasting* é a regra que permite operar arrays de formatos diferentes: as dimensões são alinhadas pela direita e uma dimensão de tamanho 1 é "esticada". Normalizar cada linha de uma matriz (dividir pela norma da linha) é o exemplo canônico:

```python
import numpy as np

A = np.arange(12, dtype=float).reshape(3, 4)
normas = np.linalg.norm(A, axis=1, keepdims=True)
print(A.shape, normas.shape)           # (3, 4) (3, 1)

B = A / normas                         # (3, 4) dividido por (3, 1): sem laço
print(np.round(np.linalg.norm(B, axis=1), 3))

a = np.array([1, 2, 3])
b = a[:, None]                         # vira coluna: formato (3, 1)
print((a + b).shape)                   # (3, 3): o broadcasting também pode surpreender
```

`axis=1` diz "reduza ao longo das colunas, uma linha por vez" e `keepdims=True` preserva o formato (3, 1) para o broadcasting funcionar. Sem ele, o resultado teria formato (3,) e a divisão falharia ou, pior, faria outra coisa. A última linha mostra o lado perigoso: somar um vetor `(3,)` com uma coluna `(3, 1)` produz uma matriz 3x3 **sem erro**. Num código de similaridade, isso transforma um ranking em lixo silencioso.

Uma busca vetorial é, no fundo, uma multiplicação de matrizes: com consultas `Q` de formato `(n, d)` e documentos `D` de formato `(m, d)` já normalizados, `Q @ D.T` devolve as `n x m` similaridades de cosseno de uma vez. E para pegar os `k` melhores sem ordenar tudo existe `np.argpartition`, que isola os `k` maiores em tempo linear.

## Na prática

Escreva o teste junto com a função, não depois, e cubra sempre dois tipos de caso: o **caminho feliz** e a **falha que o conceito resolve** (a entrada vazia, o negativo, o vetor nulo). Um teste que só tem caminho feliz passa mesmo com o bug. Para checar a qualidade da própria suíte, pegue uma implementação correta, introduza um defeito pequeno (troque `<` por `<=`, tire uma validação) e veja se algum teste falha: se nenhum falhar, falta um teste. O último exercício desta aula faz exatamente isso.

Em numpy, o hábito que mais evita bugs é **conferir formatos**: `assert x.shape == (n, d)` no começo de funções que recebem matrizes, e nomes de variável que dizem a forma (`consultas_nd`). O detalhe de produção: números de ponto flutuante de 32 bits (`float32`), comuns em embeddings para poupar memória, somam com erro maior que os de 64 bits; compare resultados com `np.testing.assert_allclose` e uma tolerância, nunca com `==`. E divisões pela norma de um vetor nulo dão `NaN` que se espalha por todo o ranking: troque a norma zero por 1 antes de dividir.

## Armadilhas comuns

- **Testes que dependem de ordem ou de estado compartilhado.** Cada teste monta o que precisa (fixtures), nunca herda do anterior.
- **Comparar floats com `==`.** Use `pytest.approx` ou `np.allclose`.
- **Laço Python sobre linhas de um array.** Se você escreveu `for linha in matriz`, quase sempre existe uma operação com `axis`.
- **Modificar a entrada sem querer.** `a /= x` em numpy altera o array do chamador; `a / x` cria um novo.
- **Ignorar o formato.** `(n,)` e `(n, 1)` são coisas diferentes e o broadcasting mistura as duas sem avisar.

## Checklist de domínio

- [ ] Você escreve testes com fixture, `parametrize`, `approx` e `raises`
- [ ] Você nomeia testes pelo comportamento e cobre o caso de falha, não só o feliz
- [ ] Você prevê o formato do resultado de uma operação com broadcasting
- [ ] Você normaliza linhas de uma matriz sem laço e sem gerar `NaN`
- [ ] Você sabe por que uma busca por similaridade é um produto de matrizes

## Para ir além

- [pytest: primeiros passos](https://docs.pytest.org/en/stable/getting-started.html)
- [pytest: parametrização](https://docs.pytest.org/en/stable/how-to/parametrize.html)
- [numpy: guia para iniciantes](https://numpy.org/doc/stable/user/absolute_beginners.html)
- [numpy: broadcasting](https://numpy.org/doc/stable/user/basics.broadcasting.html)
