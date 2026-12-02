> **Em uma frase:** o modelo não lê letras nem palavras, lê tokens (pedaços de texto de um vocabulário fixo aprendido por BPE), e como custo, limite de contexto e velocidade são medidos em tokens, estimar e contar tokens é a primeira habilidade de quem constrói com LLM.

## O problema

Você manda um prompt de 3.000 palavras e recebe um erro de contexto, ou a fatura de um mês vem três vezes maior que a estimativa feita "por palavra". Ambos têm a mesma causa: provedores cobram e limitam por **token**, e a relação entre palavras e tokens não é fixa. Ela muda com o idioma, com o tipo de texto (código e JSON gastam muito) e com o modelo, porque cada família de modelos usa o seu próprio vocabulário. Sem entender o que é um token você não consegue orçar contexto, prever custo nem explicar por que um mesmo texto em português sai mais caro que em inglês.

## Como funciona

### Um vocabulário de pedaços

Um modelo tem um **vocabulário** fixo (algo entre 30 mil e 250 mil entradas). O *tokenizador* quebra o texto nesses pedaços e substitui cada um por um número inteiro; o modelo só vê os números. O vocabulário é um compromisso: com só caracteres, as sequências ficam longas demais; com palavras inteiras, o vocabulário explode e qualquer palavra nova (um nome, um erro de digitação) fica fora. A solução mais usada é a de **subpalavras**.

O algoritmo clássico é o **BPE (byte pair encoding)**. Ele começa com cada caractere como um símbolo e repete: conta qual **par de símbolos vizinhos** é mais frequente no corpus de treino e o funde num símbolo novo. Cada fusão (*merge*) entra no vocabulário. Depois de milhares de fusões, "informação" vira um token só, enquanto uma palavra rara como "paralelepípedo" se quebra em três ou quatro pedaços. Veja um único passo do algoritmo:

```python
from collections import Counter

# frequência de cada palavra no corpus de treino (cada palavra começa como seus caracteres)
palavras = Counter({tuple("lower"): 2, tuple("lowest"): 3, tuple("wide"): 1})

pares = Counter()
for simbolos, freq in palavras.items():
    for par in zip(simbolos, simbolos[1:]):
        pares[par] += freq            # o par vale a frequência da palavra inteira

print(pares.most_common(3))          # três pares empatados com 5; um desempate decide
melhor = pares.most_common(1)[0][0]
print("vai virar um símbolo só:", "".join(melhor))
```

O par mais frequente é fundido e o processo recomeça. Tokenizar um texto novo é aplicar as fusões **na ordem em que foram aprendidas**. A consequência prática: o que é comum no corpus de treino vira poucos tokens; o que é raro, muitos.

### Por que a contagem varia

| Texto | Efeito típico |
|---|---|
| Inglês comum | Menos tokens por palavra (vocabulário treinado majoritariamente nele) |
| Português, espanhol | Mais tokens por palavra, sobretudo com acentos e palavras longas |
| Código, JSON, tabelas | Muitos tokens: chaves, aspas, indentação e nomes de campo se repetem |
| Números e emojis | Costumam virar vários tokens pequenos |

Por isso a "regra do polegar" (cerca de quatro caracteres ou três quartos de palavra por token em inglês) serve para uma ordem de grandeza e nada mais. Para planejar de verdade, conte com o **tokenizador do modelo que você vai usar**, ou use a contagem de uso que a própria API devolve em cada resposta.

### Orçamento de contexto

Todo modelo tem uma **janela de contexto**: o máximo de tokens que cabem entre tudo que você envia **e** o que ele responde. A conta que você faz em toda requisição:

```python
janela = 128_000
reserva_resposta = 4_000       # espaço para o modelo escrever
sistema = 1_200
ferramentas = 900              # as definições de ferramentas também contam
pergunta = 350
margem = 0.05                  # erro entre sua contagem e a do servidor

orcamento_util = int((janela - reserva_resposta) * (1 - margem))
sobra_para_historico = orcamento_util - sistema - ferramentas - pergunta
turnos = sobra_para_historico // 600   # um turno de conversa médio ~600 tokens
print(orcamento_util, sobra_para_historico, turnos)   # 117800 115350 192
```

Quando o histórico passa do orçamento, é preciso cortar ou resumir. Cortar por **turnos inteiros**, mantendo o prompt de sistema e a última pergunta, é a política mais simples; resumir o trecho antigo preserva mais informação ao custo de uma chamada extra. Os exercícios deste módulo implementam as duas.

## Na prática

Três decisões saem direto da contagem de tokens. **Custo:** a fatura é `tokens de entrada x preço + tokens de saída x preço`, e a saída custa várias vezes mais que a entrada por token. **Latência:** o modelo gera um token por vez, então respostas longas são lentas (aula 4). **Qualidade:** contexto cheio não é contexto bom; encher a janela com texto irrelevante piora a resposta e a conta.

O detalhe que só aparece em produção: a sua contagem local **nunca bate exatamente** com a do servidor, porque o servidor soma tokens que você não vê (marcadores de papel de cada mensagem, definições de ferramentas, o esquema JSON de saída estruturada). Quem corta o histórico na exata contagem local recebe erro de contexto de vez em quando, no pior momento. Reserve uma margem de alguns por cento e trate o erro de contexto (`ContextLengthError`) como um caso esperado: reduza e tente de novo, em vez de deixar a requisição do usuário falhar.

## Armadilhas comuns

- **Estimar custo por palavra ou por caractere** sem medir uma amostra real do seu idioma e dos seus documentos.
- **Reaproveitar a contagem de um modelo para outro.** Vocabulários diferentes dão contagens diferentes.
- **Esquecer a reserva da resposta.** Se o prompt ocupa a janela inteira, o modelo não tem onde escrever e a resposta sai cortada.
- **Ignorar o custo das ferramentas e do esquema.** Cada definição de ferramenta vai no prompt de toda requisição.
- **Cortar uma mensagem no meio.** Remova turnos completos; um resultado de ferramenta sem a chamada que o originou confunde o modelo.

## Checklist de domínio

- [ ] Você explica o que é um token e por que "palavra" não é a unidade
- [ ] Você descreve o BPE: contar pares vizinhos, fundir o mais frequente, repetir
- [ ] Você sabe por que o mesmo texto custa mais tokens em português do que em inglês
- [ ] Você monta o orçamento de uma requisição incluindo sistema, ferramentas e a reserva da resposta
- [ ] Você trata o erro de contexto como situação normal, não como exceção rara

## Para ir além

- [Sennrich et al., 2016: Neural Machine Translation of Rare Words with Subword Units (BPE)](https://arxiv.org/abs/1508.07909)
- [Kudo e Richardson, 2018: SentencePiece](https://arxiv.org/abs/1808.06226)
- [Hugging Face: resumo dos tokenizadores](https://huggingface.co/docs/transformers/tokenizer_summary)
