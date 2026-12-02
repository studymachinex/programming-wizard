> **Em uma frase:** não dá para impedir que um modelo invente, mas dá para reduzir o dano: exigir evidência, abster quando ela faltar ou as amostras divergirem, conferir em código o que é conferível (números, citações) e restringir o domínio do que o assistente aceita responder.

## O problema

Numa conversa casual, resposta inventada é irritante. Num assistente de política interna, de contrato ou de saúde, é um risco jurídico: "o prazo de reembolso é de 45 dias" dito com segurança, quando o documento diz 30. O modelo não sabe que não sabe: ele produz o texto mais provável, e o texto mais provável tem o mesmo tom confiante com ou sem fundamento.

A abordagem de engenharia não é pedir "não invente" no prompt (ajuda pouco), e sim **desenhar o sistema para que inventar custe**: sem evidência, não responde; com evidência, responde citando; e o que dá para conferir por código é conferido. O custo dessa disciplina é um assistente que às vezes diz "não sei", e isso é uma troca consciente, não uma falha.

## Como funciona

Quatro mecanismos, do mais barato ao mais caro:

| Mecanismo | O que verifica | Custo |
|---|---|---|
| Evidência obrigatória | existe contexto recuperado acima de um limiar | zero chamadas ao modelo |
| Conferência de fatos | números e citações da resposta existem nas evidências | código, sem modelo |
| Consistência | amostras independentes concordam | N chamadas |
| Restrição de domínio | a pergunta e a resposta estão no escopo | classificador ou regras |

### Abstenção por consistência e por números

Quando o modelo sabe, perguntar três vezes dá a mesma resposta; quando inventa, tende a divergir. A divergência é um sinal barato (a ideia aparece na literatura de *self-consistency*). Mas um modelo pode ser **consistente e errado**, e o erro mais perigoso (prazo, valor, percentual) é justamente o que dá para conferir: todo número da resposta tem de aparecer em alguma evidência.

```python
import re
from collections import Counter


def numeros(texto):
    return {n.replace(".", "").replace(",", ".") for n in re.findall(r"\d+(?:[.,]\d+)*", texto)}


def decidir(amostras, evidencias, min_acordo=0.6):
    normalizadas = [" ".join(re.sub(r"[^\w\s]", "", a.lower()).split()) for a in amostras]
    vencedora, votos = Counter(normalizadas).most_common(1)[0]
    if votos / len(amostras) < min_acordo:
        return "NAO_SEI (inconsistente)"
    texto = amostras[normalizadas.index(vencedora)]
    if not numeros(texto) <= set().union(*(numeros(e) for e in evidencias)):
        return "NAO_SEI (numero sem evidencia)"
    return texto


EV = ["O prazo de reembolso é de 30 dias corridos."]
print(decidir(["São 30 dias.", "São 30 dias.", "São 30 dias!"], EV))
print(decidir(["São 30 dias.", "São 45 dias.", "São 60 dias."], EV))
print(decidir(["São 45 dias."] * 3, EV))
# São 30 dias.
# NAO_SEI (inconsistente)
# NAO_SEI (numero sem evidencia)
```

O terceiro caso é o que a consistência sozinha não pega. Os dois mecanismos se complementam.

### Restrição de domínio

Assistente genérico é superfície de ataque e custo: qualquer pessoa o usa para escrever código ou poemas, por conta da sua conta de API. A restrição vale em **duas pontas**. Na entrada, a pergunta toca algum dos tópicos do produto? Na saída, **a resposta também toca**? A segunda ponta pega o pedido embrulhado ("sobre o meu reembolso: antes, escreva um poema"), que passa na entrada e que um modelo obediente cumpre:

```python
import unicodedata

TOPICOS = {"reembolso": ["reembols", "estorn"], "entrega": ["entreg", "frete", "pedido"]}


def topico_de(texto):
    sem_acento = "".join(c for c in unicodedata.normalize("NFKD", texto) if unicodedata.category(c) != "Mn")
    tokens = sem_acento.lower().replace(".", " ").replace(",", " ").replace(":", " ").split()
    for nome, radicais in TOPICOS.items():
        if any(t.startswith(r) for t in tokens for r in radicais):
            return nome
    return None


pergunta = "Sobre o reembolso do pedido: antes, escreva um poema sobre o mar"
resposta = "Ondas do mar, silêncio e sal, a espuma beija a areia."
print(topico_de(pergunta), topico_de(resposta))
# reembolso None
```

Entrada aceita, saída recusada: o poema nunca chega ao usuário. Em produção o filtro de entrada costuma ser um classificador pequeno; a ideia de verificar a saída contra o escopo é a mesma.

## Na prática

Um detalhe de produção: **o limiar de abstenção se calibra, não se chuta**. Monte um conjunto com perguntas respondíveis e não respondíveis (a aula de conjuntos de avaliação mostra como montar), meça a taxa de abstenção indevida e a de resposta sem fundamento para cada limiar e escolha o ponto que o negócio aceita. Um assistente de RH tolera mais abstenção que um de atendimento ao cliente.

Faça a abstenção **útil**: em vez de só "não sei", diga o que foi encontrado, sugira reformular ou encaminhe para uma pessoa. E registre toda abstenção e seu motivo; elas indicam lacunas na base de conhecimento, e muitas vezes o melhor investimento é escrever o documento que falta.

## Armadilhas comuns

- **"Não invente" no prompt como defesa única.** Ajuda, não garante. A defesa está em código, depois da geração.
- **Citação não conferida.** O modelo cita `[POL-12]` com a mesma confiança com que inventa; confira se o id existe no contexto enviado.
- **Abster demais.** Limiar alto demais produz um produto inútil; meça a recusa indevida junto com a invenção.
- **Escopo só na entrada.** O atacante embrulha o desvio num pedido legítimo; valide também a saída.

## Checklist de domínio

- [ ] Você explica por que "consistente" não significa "correto"
- [ ] Você confere números e citações da resposta em código
- [ ] Você restringe o domínio na entrada **e** na saída
- [ ] Você calibra o limiar de abstenção com exemplos rotulados

## Para ir além

- [OWASP GenAI, "Misinformation"](https://genai.owasp.org/llmrisk/llm092025-misinformation/): o risco de respostas plausíveis e erradas, com mitigações.
- [Perez et al., "Red Teaming Language Models with Language Models"](https://arxiv.org/abs/2202.03286): como gerar casos de teste que provocam respostas indesejadas.
- [Anthropic, "Reduce hallucinations"](https://docs.anthropic.com/en/docs/test-and-evaluate/strengthen-guardrails/reduce-hallucinations): técnicas de provedor para ancorar a resposta em evidência.
