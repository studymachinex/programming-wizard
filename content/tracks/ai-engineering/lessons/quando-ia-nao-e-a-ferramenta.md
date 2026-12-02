> **Em uma frase:** a resposta mais valiosa de uma rodada de system design às vezes é "isso não precisa de IA", e ela só convence quando vem com critérios (a regra cobre, a resposta já existe, há rótulos, o erro custa caro), números e uma alternativa mais barata ao alcance do cliente.

## O problema

O cliente chega com a solução: "queremos um LLM para validar o CPF no cadastro", "um chatbot para achar a política de férias", "IA para prever quem cancela". Em cada um, existe ferramenta melhor: uma regra com dígito verificador, uma busca no portal, um modelo clássico sobre a tabela de clientes. Dizer "não" sem método soa como falta de ambição; dizer "sim" a tudo gera um sistema caro, lento e difícil de auditar. A rodada observa se você tem **critério** e **comunicação**.

## Como funciona

Cinco perguntas, nesta ordem, decidem o caminho:

| Pergunta | Se a resposta for | Caminho |
|---|---|---|
| Uma regra determinística resolve quase tudo (95% ou mais)? | sim | regra, com humano para o resto |
| A resposta já existe num documento? | sim | busca (talvez com citação), não geração |
| A saída é texto novo (resumo, rascunho, conversa)? | sim | LLM, com eval e guardrails |
| Há rótulos suficientes (mil ou mais)? | sim | ML clássico |
| Faltam rótulos? | tabela: regra e coleta; texto: LLM como ponto de partida | começar simples |

O LLM é a ferramenta certa para linguagem aberta; para o resto, ele compete com ferramentas mais baratas, rápidas, estáveis e explicáveis. Os custos mostram a diferença (valores do exercício; o fixo do ML inclui treino e operação):

```python
# Custo por 1.000 decisões (valores do exercício): regra, ML clássico e LLM.
opcoes = {
    "regra":       {"fixo_mes": 0,    "por_mil": 0.0},
    "ml_classico": {"fixo_mes": 400,  "por_mil": 0.01},
    "llm":         {"fixo_mes": 0,    "por_mil": 6.0},   # ~2.000 tokens de entrada + 150 de saída por chamada
}
for volume in (5_000, 200_000, 5_000_000):
    custos = {n: o["fixo_mes"] + o["por_mil"] * volume / 1000 for n, o in opcoes.items()}
    print(f"{volume:>9,} decisões/mês:", {n: round(c) for n, c in custos.items()})

#     5,000 decisões/mês: {'regra': 0, 'ml_classico': 400, 'llm': 30}
#   200,000 decisões/mês: {'regra': 0, 'ml_classico': 402, 'llm': 1200}
# 5,000,000 decisões/mês: {'regra': 0, 'ml_classico': 450, 'llm': 30000}
```

Com pouco volume, o ML clássico custa mais que o LLM por causa do custo fixo; com milhões de decisões, o LLM passa a custar dezenas de vezes mais. O ponto de virada fica perto de 65 mil decisões por mês nessas premissas, e é uma conta que você faz em voz alta.

**A cascata como meio-termo.** Muitas vezes a resposta não é "regra ou LLM", é regra primeiro e LLM no resto:

```python
# Cascata: a regra resolve o que sabe; o LLM só recebe o resto.
volume_mes = 500_000
cobertura_regra = 0.72           # hipótese: fração que a regra resolve com confiança
custo_llm_por_mil = 6.0

so_llm = volume_mes / 1000 * custo_llm_por_mil
cascata = volume_mes * (1 - cobertura_regra) / 1000 * custo_llm_por_mil
print(f"só LLM: US$ {so_llm:,.0f}/mês | cascata: US$ {cascata:,.0f}/mês | economia {1 - cascata / so_llm:.0%}")

# a cascata só é segura se a regra quase nunca errar quando decide
erro_regra_quando_decide = 0.004
erros_por_mes = volume_mes * cobertura_regra * erro_regra_quando_decide
print(f"erros da regra por mês: {erros_por_mes:.0f}")

# só LLM: US$ 3,000/mês | cascata: US$ 840/mês | economia 72%
# erros da regra por mês: 1440
```

A economia é grande, mas a regra só é segura se acertar quando decide. Aqui 0,4% de erro sobre 72% do volume são 1.440 erros por mês, e a pergunta passa a ser se esse número é aceitável para o negócio.

## Na prática

**Como dizer "não" ao cliente.** Fale do objetivo dele, não da tecnologia: "o que você precisa é que ninguém digite um CPF inválido. Uma regra faz isso em microssegundos, sem custo por chamada, e nunca erra. Um modelo de linguagem às vezes erraria e custaria mais. Vamos usar IA onde ela traz algo que a regra não traz, como entender a descrição livre do chamado." Três ingredientes: o que ele ganha, o que o modelo perderia (custo, latência, erro) e o que você propõe no lugar.

**Quando IA é a ferramenta certa.** Entrada em linguagem natural e variada, saída que precisa ser escrita, regras impossíveis de enumerar, ou um ganho que paga a eval e a operação. Mesmo assim, comece com um baseline simples: se a regra de 20 linhas resolve 70%, o LLM entra no restante e o custo cai.

**Explicar a quem não é engenheiro.** Use a unidade que o cliente entende: "de cada 100 casos, a regra resolve 72 sem erro; para os 28 restantes, um modelo ajuda e uma pessoa confere os 5 mais arriscados". Evite "probabilístico" sem exemplo: diga que o modelo pode errar de modo convincente e mostre como o desenho limita isso (revisão, citação, recusa).

**Aprofundamento:**

| Pergunta | Resposta fraca | Resposta forte |
|---|---|---|
| "Por que não usar um LLM para tudo?" | "Porque é caro." | "Custo, latência e variabilidade; onde há regra ou rótulo, a alternativa é mais barata e auditável. Uso o LLM onde há linguagem aberta." |
| "O cliente insiste em IA." | "Então fazemos." | "Proponho um piloto com baseline simples e um critério de decisão acordado antes; se o LLM não vencer, ficamos com o baseline." |
| "Como prova que a regra basta?" | "Parece que cobre." | "Meço a cobertura e o erro da regra numa amostra rotulada e comparo o custo do resto com e sem modelo." |

**Detalhe de produção:** o custo escondido da IA é a eval e a operação (rotular, monitorar, reavaliar a cada troca de modelo). Uma regra tem custo de manutenção quando o negócio muda; um modelo, também, mais a deriva. Inclua os dois na comparação.

## Armadilhas comuns

- **LLM para validar formato.** Dígito verificador, data e esquema são determinísticos.
- **Gerar o que já está escrito.** Se a resposta existe em um documento, retorne-a com citação.
- **ML sem rótulos.** Sem alvo confiável, comece por regra e coleta.
- **Recusar sem alternativa.** "Não" só convence com uma proposta mais barata ou um piloto com critério.

## Checklist de domínio

- [ ] Você aplica as cinco perguntas de decisão e cita o caminho
- [ ] Você calcula o ponto de virada entre custo fixo e custo por chamada
- [ ] Você propõe cascata e discute o erro da regra quando ela decide
- [ ] Você explica "IA não é a ferramenta" em linguagem de negócio
- [ ] Você inclui custo de eval e operação na comparação

## Para ir além

- [Google: Rules of Machine Learning](https://developers.google.com/machine-learning/guides/rules-of-ml)
- [Anthropic: Building effective agents](https://www.anthropic.com/engineering/building-effective-agents)
- [NIST: AI Risk Management Framework](https://www.nist.gov/itl/ai-risk-management-framework)
