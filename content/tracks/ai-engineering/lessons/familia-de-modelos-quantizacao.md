> **Em uma frase:** "o modelo" é na verdade uma família de variantes (base ou instruct, pequeno ou grande, com ou sem raciocínio, em precisão cheia ou quantizada), e escolher entre elas é trocar memória, velocidade e custo por qualidade, uma troca que você só enxerga medindo na sua tarefa.

## O problema

Você vê nomes como `modelo-8b-instruct-q4` e `modelo-70b-q8` e precisa decidir qual usar. O 70b é "melhor" mas não cabe na sua GPU; o 8b cabe, mas será que escreve JSON direito? A versão `q4` ocupa um quarto da memória, mas o que se perde? E o modelo de "raciocínio" resolve problemas mais difíceis, mas a latência triplica. Sem saber o que cada sufixo significa, a escolha vira palpite ou, pior, "o maior que o orçamento permite".

## Como funciona

### Base, instruct e raciocínio

Um **modelo base** foi treinado só para prever o próximo token em texto da internet e livros: ele *continua* o texto, não *obedece* ao pedido. Dê a ele "Qual a capital da França?" e ele pode continuar com outras perguntas de prova. Um modelo **instruct** (ou *chat*) passou por uma segunda fase, o ajuste fino com exemplos de instruções e respostas e com preferências humanas, que o ensina a seguir ordens e conversar. Quase todo produto usa a variante instruct; a base serve a quem vai ajustar o modelo por conta própria.

Os modelos de **raciocínio** são treinados para produzir uma cadeia de pensamento longa antes da resposta final. Ganham em matemática, código e planejamento. Pagam em **latência e custo**: os tokens de raciocínio são gerados (e geralmente cobrados como saída) mesmo que você não os veja, e podem ser dez vezes mais numerosos que a resposta.

### Tamanho: parâmetros e custo

Os parâmetros são os pesos aprendidos; modelos de 1 a 8 bilhões (**b**) rodam em notebook, 30 a 70 b pedem GPUs grandes, e os de centenas de bilhões vivem em datacenters. Modelos maiores tendem a seguir instruções complexas, lidar com ambiguidade e errar menos fatos, mas são mais lentos e mais caros por token. Em tarefas estreitas e bem definidas (classificar, extrair campos), um modelo pequeno bem instruído muitas vezes basta, e a diferença de custo é de uma ordem de grandeza.

### Quantização: menos bits por peso

Um peso em precisão cheia ocupa 16 bits (fp16/bf16). A **quantização** guarda cada peso em menos bits (8, 5, 4) mapeando os valores para uma grade de poucos níveis, com uma escala por grupo de pesos. O nome `q4` ou `q8` indica isso. O ganho é direto em memória; o preço é um erro de arredondamento em cada peso.

```python
def peso_gb(params_bilhoes, bits_efetivos):
    return params_bilhoes * 1e9 * bits_efetivos / 8 / 1e9


# bits efetivos incluem o overhead das escalas por grupo (valores de exemplo)
for nome, bits in [("fp16", 16.0), ("q8", 8.5), ("q5", 5.5), ("q4", 4.5)]:
    print(f"{nome:>4}: 8b = {peso_gb(8, bits):5.1f} GB   70b = {peso_gb(70, bits):6.1f} GB")
```

Quantizar de 16 para 4 bits reduz a memória a pouco mais de um quarto, o que decide se o modelo cabe na GPU. E o erro? Dá para medi-lo com uma quantização uniforme simples sobre pesos sintéticos:

```python
import numpy as np


def quantizar(pesos, bits, grupo=64):
    """Quantização simétrica por grupo: escala = maior valor absoluto / níveis."""
    p = pesos.reshape(-1, grupo)
    niveis = 2 ** (bits - 1) - 1
    escala = np.abs(p).max(axis=1, keepdims=True) / niveis
    return (np.round(p / escala) * escala).reshape(pesos.shape)


rng = np.random.default_rng(0)
w = rng.normal(0, 0.02, size=4096 * 64)      # pesos de uma camada, valores de exemplo
for bits in (8, 4):
    erro = np.abs(w - quantizar(w, bits)).mean()
    print(bits, "bits -> erro absoluto médio", f"{erro:.2e}", f"({erro / np.abs(w).mean():.1%} do peso médio)")
# 8 bits -> 1.01e-04 (0.6% do peso médio)
# 4 bits -> 1.83e-03 (11.5% do peso médio)
```

Na saída acima, o erro em 4 bits é cerca de 18 vezes o de 8 bits (11,5% contra 0,6% do peso médio). Cada peso muda pouco, mas milhares de camadas somam o ruído, e ele aparece na qualidade de saída. Em termos práticos, o que se observa é que 8 bits costuma ficar muito próximo da precisão cheia, e 4 bits perde algo mensurável, mais em modelos pequenos, em contexto longo, em código e em saída estruturada, que punem qualquer deslize. Não existe regra universal: a única resposta confiável é rodar **a sua** avaliação nas duas variantes.

## Na prática

Um roteiro de decisão. Comece pelo menor modelo que cumpre a tarefa e suba só se a avaliação mostrar necessidade. Dentro de um tamanho, prefira a maior precisão que cabe com folga na memória (lembre do KV cache da aula anterior). Se precisa de um modelo maior do que cabe em fp16, um maior em `q4`/`q5` frequentemente supera um menor em fp16, mas compare. Use raciocínio só onde a tarefa exige (matemática, planejamento em vários passos) e nunca como padrão para tudo.

O detalhe que quem está em produção aprende: **o nome da quantização não é um padrão único**. `q4` de um formato de arquivo, de uma biblioteca ou de um provedor significa esquemas diferentes (escala por grupo, pesos sensíveis mantidos em mais bits), com qualidades diferentes no mesmo número de bits. Compare variantes pela avaliação, não pelo rótulo. Outro: trocar a quantização ou a versão de um modelo muda o comportamento sem aviso; fixe a versão em produção e reexecute sua suíte de avaliação antes de atualizar.

## Armadilhas comuns

- **Usar um modelo base como assistente.** Ele não segue instruções; use a variante instruct.
- **Escolher pelo tamanho do nome.** Um 8b bem ajustado supera um 70b antigo em tarefas estreitas; teste.
- **Ligar raciocínio em tudo.** Latência e custo sobem sem ganho em tarefas simples.
- **Julgar a quantização por conversa casual.** Os efeitos aparecem em código, JSON e contexto longo; avalie nessas tarefas.
- **Ignorar a memória do cache** ao decidir se "o modelo cabe na GPU".

## Checklist de domínio

- [ ] Você explica a diferença entre modelo base e instruct
- [ ] Você sabe o que muda em custo e latência num modelo de raciocínio
- [ ] Você estima a memória dos pesos por parâmetros e bits efetivos
- [ ] Você explica o que a quantização troca e onde o erro costuma aparecer
- [ ] Você compara variantes de um modelo com uma avaliação própria, não pelo rótulo

## Para ir além

- [Ouyang et al., 2022: InstructGPT, treinando modelos a seguir instruções](https://arxiv.org/abs/2203.02155)
- [Wei et al., 2022: Chain-of-Thought Prompting](https://arxiv.org/abs/2201.11903)
- [Dettmers et al., 2022: LLM.int8()](https://arxiv.org/abs/2208.07339)
- [Dettmers et al., 2023: QLoRA](https://arxiv.org/abs/2305.14314)
