> **Em uma frase:** na rodada de system design de IA você conduz uma conversa de 60 minutos em que a avaliação vem antes da arquitetura, cada escolha tem número e cada risco tem um dono, e o entrevistador aprofunda no comportamento do modelo e em como você sabe que ele funciona.

## O problema

O enunciado costuma ser uma frase: "um cliente quer um assistente para o atendimento dele; projete o sistema". Quem vem de backend tradicional desenha banco, fila e cache em 20 minutos, cita um modelo e um vector database, e só no final alguém pergunta: "como você sabe que as respostas estão certas?". Nessa hora o desenho já está pronto e a resposta vira improviso.

A rodada de Applied AI e de Forward Deployed Engineer testa outra coisa. O entrevistador faz o papel do cliente e quer ver se você consegue transformar um desejo vago em **decisão de negócio, métrica, plano de avaliação e só então arquitetura**, e se defende as escolhas quando ele empurra: "e se o modelo errar nesse caso?", "por que não um modelo menor?", "quanto custa?". Os casos desta trilha são fictícios e as premissas numéricas são **hipóteses do caso**; o que importa é o método.

## Como funciona

O roteiro tem seis blocos. A ordem é o ponto: requisitos, métrica e eval ocupam quase um terço do tempo antes da primeira caixa.

```python
AGENDA = [
    ("esclarecer e fechar o escopo", 8),
    ("métrica de negócio, de qualidade e plano de eval", 10),
    ("arquitetura em blocos e fluxo de uma requisição", 12),
    ("aprofundar: comportamento do modelo e eval", 15),
    ("capacidade, custo, riscos e lançamento", 10),
    ("fechamento: decisões, o que medir, o que ficou aberto", 5),
]
assert sum(m for _, m in AGENDA) == 60

relogio = 0
for etapa, minutos in AGENDA:
    print(f"{relogio:2d}-{relogio + minutos:2d} min  {etapa}")
    relogio += minutos
antes = sum(m for _, m in AGENDA[:2])
print(f"{antes} min de requisitos e eval antes de desenhar a primeira caixa")

#  0- 8 min  esclarecer e fechar o escopo
#  8-18 min  métrica de negócio, de qualidade e plano de eval
# 18-30 min  arquitetura em blocos e fluxo de uma requisição
# 30-45 min  aprofundar: comportamento do modelo e eval
# 45-55 min  capacidade, custo, riscos e lançamento
# 55-60 min  fechamento: decisões, o que medir, o que ficou aberto
# 18 min de requisitos e eval antes de desenhar a primeira caixa
```

| Bloco | Entregável | Sinal que o entrevistador lê |
|---|---|---|
| Esclarecer | usuários, volume, o que é erro grave, o que fica fora | você pergunta o que muda o desenho |
| Métrica e eval | métrica de negócio, de qualidade e plano de eval | você sabe medir antes de construir |
| Arquitetura | blocos e fluxo de uma requisição | você separa o que o modelo faz do que o código garante |
| Aprofundar | comportamento do modelo/agente e como avaliar | profundidade real em 2 pontos, não superfície em 10 |
| Capacidade e risco | custo, latência, ameaças, lançamento | números com premissa explícita |
| Fechamento | decisões, o que medir, o que ficou aberto | autocrítica |

**Perguntas de esclarecimento que mudam o desenho.** Quem usa e o que faz com a resposta? Qual o erro que o cliente não aceita (resposta inventada, vazamento, ação indevida)? Qual o volume e o pico? Existe uma regra ou um processo humano hoje, e qual a taxa de acerto dele? De onde vem o conhecimento e com que frequência muda? Há dado pessoal ou regra de permissão? Cada pergunta se liga a uma decisão: a do volume dimensiona, a do conhecimento escolhe entre contexto e RAG, a do erro grave define guardrails.

**Duas métricas, não uma.** A métrica de negócio é o que o cliente paga (conversas resolvidas sem humano, tempo de atendimento); a de qualidade é o que você mede no modelo (acerto por fatia, fidelidade às fontes). A primeira justifica o projeto; a segunda diz se ele funciona. Se só existir a de qualidade, você otimiza algo que o cliente não compra.

**Eval antes da arquitetura.** O plano responde: quais fatias do tráfego, quantos casos, quem rotula, qual limiar barra o lançamento. O tamanho sai de uma conta que você precisa saber fazer em ordem de grandeza:

```python
import math

Z = 1.96


def casos_para_margem(p, meia_largura):
    """Casos para estimar uma taxa de acerto p com a margem (meia-largura do IC de 95%)."""
    return math.ceil(Z**2 * p * (1 - p) / meia_largura**2)


def casos_por_modelo_para_diferenca(p, delta):
    """Ordem de grandeza: casos por modelo para a diferença delta ficar fora do ruído (amostras independentes)."""
    return math.ceil(2 * Z**2 * p * (1 - p) / delta**2)


for p in (0.80, 0.90):
    linha = "  ".join(f"±{m:.0%}: {casos_para_margem(p, m):4d}" for m in (0.10, 0.05, 0.03))
    print(f"acerto esperado {p:.0%} -> {linha}")
print("por modelo, para ver 3 pontos de diferença:", casos_por_modelo_para_diferenca(0.85, 0.03))

# acerto esperado 80% -> ±10%:   62  ±5%:  246  ±3%:  683
# acerto esperado 90% -> ±10%:   35  ±5%:  139  ±3%:  385
# por modelo, para ver 3 pontos de diferença: 1089
```

A leitura: para estimar um acerto de 90% com ±5 pontos bastam cerca de 140 casos; ver uma diferença de 3 pontos entre dois modelos custa mais de mil casos por modelo. É por isso que a eval se desenha por fatia (poucos casos em fatia rara, muitos em fatia crítica) e não "com uns 200 exemplos".

## Na prática

**Aprofundamento do entrevistador, resposta fraca contra forte.** O padrão se repete em todos os casos desta trilha:

| Pergunta | Resposta fraca | Resposta forte |
|---|---|---|
| "Como sabe que funciona?" | "Testamos com alguns exemplos e ficou bom." | "Conjunto por fatia, tamanho calculado para a margem, gate no CI e amostra de produção rotulada toda semana." |
| "O modelo errou. E agora?" | "Melhoramos o prompt." | "Classifico a causa (retrieval, contexto, instrução, modelo), viro o caso em teste e meço a regressão nas outras fatias." |
| "Por que esse modelo?" | "É o melhor do mercado." | "O menor que passa o gate de qualidade na fatia crítica dentro do orçamento de latência; reavalio quando houver modelo novo." |

**Pensar em voz alta.** O entrevistador avalia o raciocínio. Declare a hipótese ("assumo 40 mil conversas por dia; se for 10 vezes isso, a escolha entre API e GPU própria muda"), faça a conta à vista e diga o que mudaria sua decisão. Trave a conversa quando ela se perder: "proponho aprofundar a avaliação e o retrieval; capacidade eu fecho com uma estimativa".

**Detalhe de quem já pôs em produção:** a pergunta que derruba candidatos não é sobre tecnologia, é "qual é a taxa de acerto do processo atual?". Sem esse número, "o assistente acerta 90%" não diz se é melhoria ou piora. Peça o baseline (humano, regra, FAQ) logo no início.

## Armadilhas comuns

- **Desenhar antes de medir.** Arquitetura sem plano de eval não responde a pergunta que certamente virá.
- **Diagrama sem fluxo.** Mostre o caminho de uma requisição, com latência e custo por etapa, não só as caixas.
- **Ameaças genéricas.** "Segurança" não é um risco; "instrução escondida num documento recuperado" é.
- **Número sem premissa.** Qualquer estimativa precisa dizer de onde vem e o que a invalida.
- **Esquecer a saída de emergência.** Diga o que acontece quando o modelo não sabe: recusar, escalar para humano, pedir esclarecimento.

## Checklist de domínio

- [ ] Você distribui os 60 minutos e fecha escopo, métrica e eval antes de desenhar
- [ ] Você separa métrica de negócio e de qualidade e pede o baseline do processo atual
- [ ] Você calcula o tamanho de uma eval para uma margem e justifica por fatia
- [ ] Você responde a um aprofundamento com causa, medição e regressão, não com "melhorar o prompt"
- [ ] Você declara premissas e diz o que mudaria sua decisão

## Para ir além

- [Anthropic: Building effective agents](https://www.anthropic.com/engineering/building-effective-agents)
- [Hamel Husain: Your AI product needs evals](https://hamel.dev/blog/posts/evals/)
- [Google: Rules of Machine Learning](https://developers.google.com/machine-learning/guides/rules-of-ml)
