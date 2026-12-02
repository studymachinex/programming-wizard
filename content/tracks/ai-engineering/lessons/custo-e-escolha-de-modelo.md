> **Em uma frase:** o custo de uma aplicação com LLM é tokens vezes preço, com a saída bem mais cara que a entrada; as alavancas são cache de prompt, batch e usar o menor modelo que cumpre a tarefa, e a escolha certa sai de uma tabela de qualidade, latência e custo medidos por você.

## O problema

O protótipo custou 40 dólares em um mês de testes. Em produção, com 20 mil requisições por dia, a fatura projetada é de milhares, e ninguém sabe dizer qual parte vem do quê. Pior: a primeira reação costuma ser "troque por um modelo mais barato", que pode derrubar a qualidade sem que ninguém perceba. Para decidir com critério você precisa de uma conta simples (feita antes de lançar), de um conhecimento do que reduz custo sem mudar a resposta, e de um jeito de comparar modelos que não seja o tamanho do nome.

## Como funciona

### A conta de uma requisição

Preços são listados em **dólares por milhão de tokens**, separados para entrada e saída. A saída custa várias vezes mais por token (no exemplo abaixo, cinco vezes), porque é gerada um token por vez. Uma requisição custa:

```
custo = (tokens_entrada x preço_entrada + tokens_saída x preço_saída) / 1.000.000
```

Dois preços adicionais mudam muito a conta quando você os usa. A **leitura de cache de prompt** é uma fração do preço da entrada (aqui, 10%), e a **escrita no cache** custa um pouco mais que a entrada normal (aqui, 25% a mais). O desconto de **batch** vale para requisições que podem esperar horas. Os preços abaixo são **valores de exemplo**, não a tabela de um provedor; consulte a tabela atual do seu fornecedor.

```python
ENTRADA, SAIDA = 3.00, 15.00          # US$ por milhão de tokens (exemplo)
LEITURA_CACHE, ESCRITA_CACHE = 0.30, 3.75


def custo(prefixo, variavel, saida, estado="sem_cache"):
    if estado == "acerto":
        entrada = prefixo * LEITURA_CACHE + variavel * ENTRADA
    elif estado == "falha":
        entrada = prefixo * ESCRITA_CACHE + variavel * ENTRADA
    else:
        entrada = (prefixo + variavel) * ENTRADA
    return (entrada + saida * SAIDA) / 1_000_000


# assistente com prompt de sistema + documentos fixos de 6000 tokens, pergunta de 400, resposta de 300
base = custo(6000, 400, 300)
com_cache = 0.9 * custo(6000, 400, 300, "acerto") + 0.1 * custo(6000, 400, 300, "falha")
reqs_mes = 10_000 * 30
print(f"sem cache: US$ {base * reqs_mes:,.0f}/mês   com cache (90% de acerto): US$ {com_cache * reqs_mes:,.0f}/mês")
print(f"economia: {(1 - com_cache / base):.0%}")
# sem cache: US$ 7,110/mês   com cache (90% de acerto): US$ 2,871/mês
# economia: 60%
```

Repare em **onde** o dinheiro está: 6.000 dos 6.400 tokens de entrada são o prefixo repetido. É por isso que o cache de prompt é a primeira otimização a procurar quando o prompt tem uma parte grande e estável. A conta tem um limite: se poucas requisições reaproveitam o cache, a escrita (mais cara) pesa mais que a economia. O ponto de equilíbrio sai da fórmula `(escrita - entrada) / (escrita - leitura)`, cerca de 22% de acerto neste exemplo. Abaixo disso, o cache custa mais do que não usá-lo.

### Cascata: o menor modelo primeiro

Outra alavanca é **rotear**: mandar a requisição a um modelo barato e só escalar para o caro quando a resposta do primeiro não é confiável (confiança baixa, validação que falhou). Se 75% das requisições se resolvem no modelo pequeno, o custo médio cai muito, mas a conta precisa incluir o desperdício: as requisições escaladas pagam **os dois** modelos.

```python
def custo_cascata(p_resolve_barato, custo_barato, custo_caro):
    # quem não resolve no barato paga o barato E o caro
    return custo_barato + (1 - p_resolve_barato) * custo_caro


so_caro = 0.0237                      # custo por requisição no modelo caro (exemplo)
barato = 0.0020
for p in (0.50, 0.75, 0.90):
    c = custo_cascata(p, barato, so_caro)
    print(f"{p:.0%} resolvidas no barato: US$ {c:.4f} por requisição ({1 - c / so_caro:.0%} de economia)")
# 50% -> US$ 0.0138 (42%);  75% -> US$ 0.0079 (67%);  90% -> US$ 0.0044 (82%)
```

A economia só existe se a **qualidade da cascata** se mantiver, e isso é medido com a sua avaliação: o roteador também erra (manda ao barato uma pergunta difícil e entrega uma resposta ruim com confiança). Sem avaliação, a cascata é uma economia que você não sabe se é real.

### Escolher modelo: restrições, não ranking

Em vez de perguntar "qual é o melhor", escreva as restrições do produto: nota mínima na sua avaliação, latência p95 máxima, contexto necessário, custo por requisição. Filtre os modelos que cumprem tudo e fique com o **mais barato**. Um modelo que outro supera em qualidade, custo e latência ao mesmo tempo (**dominado**) não deve nem entrar na lista. É exatamente o que o exercício deste módulo implementa.

## Na prática

Faça a conta antes do protótipo, com três números: tokens médios de entrada, de saída e requisições por dia. Instrumente cada chamada para registrar tokens, custo e modelo, e some por cliente e por funcionalidade: o custo costuma se concentrar em uma ou duas rotas. Corte primeiro o que não muda a resposta: limite `max_tokens`, reduza o prompt de sistema, ordene o contexto para maximizar o prefixo em cache, mande em batch o que não é interativo. Só depois mexa no modelo, com avaliação nas duas pontas.

O detalhe de produção que a planilha esconde: o custo real passa do custo ideal por causa de **retries, respostas longas demais e tokens de raciocínio**. Uma tentativa repetida por timeout paga a entrada de novo; um modelo de raciocínio gera milhares de tokens ocultos cobrados como saída; uma resposta que escapa do formato e é regerada dobra o custo daquela chamada. Compare a fatura do provedor com a soma dos seus próprios registros de uso todo mês: se divergem, algo está sendo cobrado que você não está contando.

## Armadilhas comuns

- **Estimar com a média e ignorar a cauda.** Algumas requisições (documentos longos) custam 50 vezes a mediana; olhe o p95 do custo.
- **Trocar de modelo sem rodar a avaliação.** A economia aparece na fatura; a perda de qualidade aparece nos clientes, semanas depois.
- **Cache com prefixo instável.** Um campo variável no início do prompt zera a taxa de acerto.
- **Esquecer que a saída é a parte cara.** Pedir "explique em detalhes" quando bastava um rótulo multiplica o custo.
- **Cascata sem medir quem escala.** Se muita coisa escala, você paga os dois modelos e economiza pouco.

## Checklist de domínio

- [ ] Você calcula o custo de uma requisição e o mensal a partir de tokens e preços
- [ ] Você explica quando o cache de prompt compensa e calcula o ponto de equilíbrio
- [ ] Você descreve uma cascata de modelos e inclui o custo de quem escala
- [ ] Você escolhe modelo por restrições (qualidade, p95, custo, contexto) e descarta os dominados
- [ ] Você reconcilia a fatura do provedor com o seu registro de uso

## Para ir além

- [Chen et al., 2023: FrugalGPT, usar LLMs reduzindo custo e mantendo qualidade](https://arxiv.org/abs/2305.05176)
- [Documentação de prompt caching da Anthropic](https://docs.anthropic.com/en/docs/build-with-claude/prompt-caching)
- [Guia de prompt caching da OpenAI](https://platform.openai.com/docs/guides/prompt-caching)
- [Guia da Batch API da OpenAI](https://platform.openai.com/docs/guides/batch)
