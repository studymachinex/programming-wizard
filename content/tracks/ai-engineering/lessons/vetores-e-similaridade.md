> **Em uma frase:** um vetor é uma lista de números que você soma, escala e compara por geometria; o produto escalar mede o alinhamento entre dois vetores, a norma mede o tamanho, o cosseno separa direção de tamanho, e é essa conta que está por baixo de toda busca por embeddings.

## O problema

Você já usa embeddings: um texto entra, uma lista de 768 ou 1.536 números sai, e a busca devolve "os mais parecidos". Só que "parecido" é uma conta, e a configuração dessa conta (cosseno, produto escalar ou distância euclidiana) muda o ranking. Quem não sabe a diferença configura o índice de qualquer jeito e depois não entende por que um documento óbvio não aparece. Em entrevista de AI Engineering essa é a pergunta de aquecimento: "cosseno ou euclidiana, e quando dá no mesmo?".

## Como funciona

Um vetor com `d` números é um ponto (ou uma seta saindo da origem) num espaço de `d` dimensões. Em 2 ou 3 dimensões você desenha; em 1.536 a conta é a mesma. Três operações bastam:

- **Produto escalar** `a . b`: multiplica coordenada a coordenada e soma. `[1, 2] . [3, 4] = 1*3 + 2*4 = 11`. É grande e positivo quando os vetores apontam para o mesmo lado, zero quando são perpendiculares e negativo quando apontam para lados opostos.
- **Norma** `||a||` (comprimento): `raiz(a . a)`. Para `[3, 4]`, `raiz(9 + 16) = 5`.
- **Cosseno** `cos(a, b) = a . b / (||a|| * ||b||)`: o cosseno do ângulo entre eles, de -1 a 1. Dividir pelas normas **remove o tamanho** e deixa só a direção. Para `[1, 2]` e `[3, 4]`: `11 / (2,236 * 5) = 0,984`.

A **distância euclidiana** `||a - b||` é a régua entre as pontas das setas e depende do tamanho dos vetores. O exemplo abaixo põe um documento "longo" (mesma direção da consulta, norma grande) contra um "curto" e mostra as três medidas discordando:

```python
import numpy as np

consulta = np.array([1.0, 0.0])
docs = np.array([[10.0, 0.5],    # mesma direção, vetor longo
                 [0.5, 0.5]])    # direção diferente, vetor curto

produto = docs @ consulta                                   # produto escalar
cosseno = produto / (np.linalg.norm(docs, axis=1) * np.linalg.norm(consulta))
distancia = np.linalg.norm(docs - consulta, axis=1)

print("produto escalar:", produto)                  # [10.   0.5]
print("cosseno:        ", np.round(cosseno, 4))     # [0.9988 0.7071]
print("distância:      ", np.round(distancia, 3))   # [9.014 0.707]
print("melhor por cosseno:", cosseno.argmax(), "| melhor por distância:", distancia.argmin())
# melhor por cosseno: 0 | melhor por distância: 1
```

O documento 0 é quase idêntico à consulta em direção (cosseno 0,9988), mas está longe na régua (9,01). Por cosseno e produto escalar ele vence; por distância, perde. Qual é "certa" depende de o **tamanho** do vetor carregar significado ou não. Em embeddings de texto, em geral não carrega, e por isso o cosseno é o padrão.

### Normalizar faz as três medidas concordarem

Se você divide cada vetor pela própria norma (norma 1), três coisas acontecem: o produto escalar **vira** o cosseno, e a distância ao quadrado vira `||a - b||^2 = 2 - 2 * cos(a, b)`, uma função decrescente do cosseno. Os três rankings ficam idênticos.

```python
import numpy as np

rng = np.random.default_rng(0)
a, b = rng.normal(size=8), rng.normal(size=8)
a, b = a / np.linalg.norm(a), b / np.linalg.norm(b)      # normaliza: norma 1

cos = a @ b
print(round(float(cos), 4))                               # -0.2489 (cosseno = produto escalar)
print(round(float(np.linalg.norm(a - b) ** 2), 4))       # 2.4977  (||a - b||^2)
print(round(float(2 - 2 * cos), 4))                       # 2.4977  (2 - 2 * cosseno: o mesmo número)

# memória de um índice em memória: float32 usa 4 bytes por número
dim, n_vetores = 1536, 1_000_000
print(f"{dim * 4} bytes por vetor; {n_vetores * dim * 4 / 1e9:.2f} GB para {n_vetores:,} vetores")
# 6144 bytes por vetor; 6.14 GB para 1,000,000 vetores
```

Por isso a prática comum é **normalizar na ingestão** e usar produto escalar no índice: é a conta mais barata e dá o ranking do cosseno.

**Ponte com Java:** em Java você escreveria um laço sobre `double[]` para cada uma dessas operações. O numpy empurra o laço para código compilado, e `docs @ consulta` calcula o produto escalar de todas as linhas de uma vez. A busca exata sobre `n` documentos custa `n * d` multiplicações; os índices aproximados (HNSW, IVF) existem para fugir disso.

## Na prática

Duas regras. Primeira: **use a métrica para a qual o modelo de embedding foi treinado** (a documentação do modelo diz; a maioria usa cosseno). Segunda: quando o índice só oferece produto escalar, normalize antes.

**Detalhe de produção:** o custo de memória é conta de padaria e aparece tarde. Um milhão de vetores de 1.536 dimensões em `float32` ocupa 6,14 GB só de dados, antes do índice (que pode adicionar uma fração grande disso, dependendo do tipo). Trocar para um modelo com mais dimensões multiplica a memória na mesma proporção, e é por isso que quantização e vetores menores entram na conversa de custo.

## Perguntas de entrevista

- **Cosseno ou distância euclidiana?** Cosseno compara direção e ignora o tamanho; a euclidiana mede a distância entre as pontas. Com vetores normalizados dão o mesmo ranking, pois `||a - b||^2 = 2 - 2 cos`.
- **Por que normalizar os embeddings?** Para o produto escalar equivaler ao cosseno (mais barato) e para o tamanho do vetor não distorcer o ranking.
- **O que o produto escalar é igual a zero significa?** Vetores perpendiculares: sem relação linear (no cosseno, "nada em comum").
- **Quanto custa uma busca exata?** `O(n * d)` por consulta; para escalar, usa-se índice aproximado.

## Armadilhas comuns

- **Comparar embeddings de modelos diferentes** (ou de versões diferentes): os espaços não são comparáveis.
- **Usar produto escalar em vetores não normalizados** e se surpreender com documentos "grandes" dominando.
- **Calcular o cosseno de um vetor zerado:** divide por zero. Texto vazio pode gerar embedding degenerado; trate antes.
- **Achar que cosseno alto é "relevante":** é "perto no espaço", e o espaço só reflete o que o modelo aprendeu. Meça com casos reais.

## Checklist de domínio

- [ ] Você calcula produto escalar, norma e cosseno de dois vetores pequenos à mão
- [ ] Você explica quando cosseno e distância euclidiana dão rankings diferentes
- [ ] Você sabe por que normalizar na ingestão e usar produto escalar no índice
- [ ] Você estima a memória de um índice a partir de dimensão e número de vetores

## Para ir além

- [NumPy: absolute beginners](https://numpy.org/doc/stable/user/absolute_beginners.html)
- [scikit-learn: cosine_similarity](https://scikit-learn.org/stable/modules/generated/sklearn.metrics.pairwise.cosine_similarity.html)
- [3Blue1Brown: Essence of linear algebra](https://www.3blue1brown.com/topics/linear-algebra)
