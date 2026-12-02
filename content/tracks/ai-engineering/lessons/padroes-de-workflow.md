> **Em uma frase:** antes de soltar um agente, combine cinco padrões de workflow (encadeamento, roteamento, paralelização, orquestrador-trabalhadores e avaliador-otimizador) em que o seu código controla a estrutura e o modelo preenche os passos.

## O problema

"Agente" costuma ser a primeira ideia e, quase sempre, a mais cara. Muitas tarefas têm uma estrutura que **você** conhece: classificar e depois tratar, resumir 40 documentos em paralelo e juntar, escrever e depois revisar. Para essas, um workflow com chamadas bem escolhidas é mais barato, mais rápido e muito mais fácil de testar. Os cinco padrões abaixo (a taxonomia vem do artigo "Building effective agents") cobrem a maior parte do que vai a produção.

## Como funciona

| Padrão | Estrutura | Use quando |
|---|---|---|
| **Encadeamento** | A -> B -> C, com uma checagem entre os passos | a tarefa se decompõe em etapas fixas |
| **Roteamento** | classifica e envia para um fluxo especializado | entradas de tipos diferentes pedem tratamentos diferentes |
| **Paralelização** | N chamadas ao mesmo tempo: seções independentes ou **votação** | partes independentes, ou erro caro e você quer consenso |
| **Orquestrador-trabalhadores** | o modelo planeja as subtarefas, trabalhadores executam, o orquestrador junta | as subtarefas **não** são conhecidas de antemão |
| **Avaliador-otimizador** | gera, avalia contra um critério, reescreve | há um critério claro e a revisão realmente melhora |

### Encadeamento e roteamento

No encadeamento, cada passo recebe a saída do anterior e você coloca um **portão** (validação) entre eles: se a extração não passou no schema, nem chama o passo seguinte. O roteamento é o mais útil na prática: uma chamada barata classifica e o resto do sistema fica especializado. O cuidado é a **fronteira**: a classificação é entrada não confiável.

```python
import json

from pwai import Message, ScriptedModel

ROTAS = {
    "cobranca": lambda t: "-> fila de cobrança",
    "suporte": lambda t: "-> fila técnica",
    "humano": lambda t: "-> atendente",
}


def rotear(modelo, texto, padrao="humano"):
    sistema = "Classifique em: " + ", ".join(ROTAS) + '. Responda JSON: {"rota": "..."}'
    resposta = modelo.chat([Message("system", sistema), Message("user", texto)], temperature=0)
    try:
        rota = json.loads(resposta.message.content)["rota"]
    except (ValueError, KeyError, TypeError):
        rota = padrao                    # JSON quebrado: cai no fluxo seguro
    if rota not in ROTAS:
        rota = padrao                    # rota inventada: idem
    return rota, ROTAS[rota](texto)


modelo = ScriptedModel(['{"rota": "cobranca"}', '{"rota": "financeiro"}', "não sei"])
for texto in ["cobraram duas vezes", "quero a nota fiscal", "???"]:
    print(rotear(modelo, texto))
# ('cobranca', '-> fila de cobrança')
# ('humano', '-> atendente')
# ('humano', '-> atendente')
```

O `temperature=0` na classificação reduz variação, e a rota padrão (aqui, uma pessoa) garante que **toda** entrada tem destino.

### Paralelização com votação

Quando um erro custa caro (apagar um e-mail como spam, barrar uma transação), pergunte N vezes com temperatura maior que zero e fique com a maioria. A **concordância** vira sinal: 3 a 0 é confiável; sem maioria, o certo é não decidir e escalar.

```python
from collections import Counter

from pwai import Message, ScriptedModel

modelo = ScriptedModel(["Sim.", "sim", "Não"])
amostras = [modelo.chat([Message("user", "Isto é spam?")], temperature=0.8).message.content for _ in range(3)]
votos = Counter(a.strip().lower().rstrip(".") for a in amostras)   # normaliza antes de contar
vencedora, quantos = votos.most_common(1)[0]
print(dict(votos), vencedora, round(quantos / len(amostras), 2))
# {'sim': 2, 'não': 1} sim 0.67
```

O custo é N vezes o de uma chamada, então reserve a votação para decisões em que errar custa mais do que as chamadas extras. Para latência, as N chamadas rodam em paralelo (threads ou `asyncio`, como no módulo 1).

### Orquestrador-trabalhadores e avaliador-otimizador

No **orquestrador-trabalhadores**, o plano vem do modelo (JSON de subtarefas), mas a estrutura é do seu código: valide o plano, limite o número de subtarefas, dê a cada trabalhador **só a instrução dele** e deixe uma falha de trabalhador virar "parte faltando" em vez de derrubar tudo. É o padrão por baixo de "pesquisa profunda" e de revisão de código em vários arquivos.

No **avaliador-otimizador**, um modelo gera e outro avalia. O risco é não convergir. O laço precisa de critério de parada e de devolver o **melhor** rascunho, não o último:

```python
import json

from pwai import Message, ScriptedModel

gerador = ScriptedModel(["rascunho v1", "rascunho v2", "rascunho v3"])
avaliador = ScriptedModel([json.dumps({"nota": n}) for n in (5, 7, 6)])
melhor, nota_melhor = None, -1
for rodada in range(1, 4):
    texto = gerador.chat([Message("user", "escreva o e-mail")]).message.content
    nota = json.loads(avaliador.chat([Message("user", texto)]).message.content)["nota"]
    print(rodada, texto, nota)
    if nota <= nota_melhor:
        print("sem melhora: para")
        break
    melhor, nota_melhor = texto, nota
print(melhor, nota_melhor)
# 1 rascunho v1 5
# 2 rascunho v2 7
# 3 rascunho v3 6
# sem melhora: para
# rascunho v2 7
```

## Na prática

**Detalhe de produção:** o avaliador costuma ser o mesmo modelo (ou da mesma família) do gerador, e modelos tendem a preferir o próprio estilo. Se a nota vem de "achei bom", ela mede estilo, não qualidade. Dê ao avaliador um **critério verificável** (lista de requisitos, checagem em código, exemplo de referência) e confira o laço contra um conjunto de avaliação: refinar três vezes sem medir só é mais caro, não necessariamente melhor.

Combine à vontade: roteador na entrada, cada rota com seu encadeamento, votação só no passo crítico. E reavalie com frequência se um agente de verdade é necessário (aula 1).

## Armadilhas comuns

- **Roteador sem rota padrão.** Entrada fora da lista vira exceção ou rota aleatória.
- **Votação com temperatura zero.** As N respostas saem iguais e você pagou N vezes por uma.
- **Plano do orquestrador sem validação** (ids repetidos, 40 subtarefas): ele gasta o que você não autorizou.
- **Trabalhador que recebe a tarefa inteira.** Custo, vazamento entre subtarefas e respostas fora de escopo.
- **Laço de refinamento sem parada** ou que devolve o último rascunho em vez do melhor.

## Checklist de domínio

- [ ] Você escolhe entre encadeamento, roteamento, paralelização, orquestração e refinamento para um caso novo
- [ ] Você trata a saída de classificação e de plano como entrada não confiável
- [ ] Você usa votação com normalização, quórum e escalonamento sem consenso
- [ ] Você dá critérios de parada e devolve o melhor resultado num avaliador-otimizador

## Para ir além

- [Anthropic: Building effective agents](https://www.anthropic.com/engineering/building-effective-agents)
- [Anthropic: como construímos o sistema multiagente de pesquisa](https://www.anthropic.com/engineering/built-multi-agent-research-system)
- [Self-Refine: Iterative Refinement with Self-Feedback (arXiv)](https://arxiv.org/abs/2303.17651)
- [Python: concurrent.futures](https://docs.python.org/3/library/concurrent.futures.html)
