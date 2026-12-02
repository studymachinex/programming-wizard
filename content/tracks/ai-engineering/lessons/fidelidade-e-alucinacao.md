> **Em uma frase:** fidelidade (groundedness) mede se cada afirmação da resposta tem suporte no contexto que o sistema recuperou; você a avalia quebrando a resposta em afirmações, verificando uma a uma contra a fonte e checando as citações, e reprova a resposta inteira se uma única afirmação for inventada.

## O problema

Num assistente com RAG, uma resposta pode estar **fluente, bem formatada e completamente inventada**. O usuário não tem como perceber: o texto soa como o de uma política interna. Pior, o erro costuma ser um **detalhe**: o número, o prazo, o nome do aprovador. A resposta tem quatro frases corretas e uma com "o reembolso cai em 3 dias" que não está em lugar nenhum. Uma métrica de sobreposição com a referência dá nota alta, um juiz distraído também, e a pessoa do atendimento repete o prazo falso para um cliente.

Três coisas diferentes costumam ser chamadas de "alucinação", e cada uma pede uma medição:

| Propriedade | Pergunta | Precisa de |
|---|---|---|
| **Fidelidade** (groundedness) | a resposta contradiz ou extrapola o contexto recuperado? | o contexto |
| **Factualidade** | a resposta é verdadeira no mundo? | uma fonte de verdade externa |
| **Relevância** | a resposta responde ao que foi perguntado? | a pergunta |

Em sistemas corporativos, a fidelidade é a que importa: a "verdade" é o que a política recuperada diz.

## Como funciona

### Afirmações, não respostas

Avaliar a resposta inteira dá uma nota vaga. O padrão é decompor:

1. **Quebrar** a resposta em afirmações (frases, ou fatos atômicos extraídos por um modelo).
2. **Verificar** cada uma contra o contexto com um verificador: regra, modelo de inferência (NLI) ou LLM.
3. **Agregar**: fidelidade = fração de afirmações suportadas. E **reportar a lista das não suportadas**, que é o que o time lê.
4. **Aprovar** só com todas suportadas: com o limite padrão em 100%, uma afirmação inventada reprova a resposta. Média de 80% de frases suportadas é um incidente de 20%.

Duas regras de projeto: **abstenção não é alucinação** ("não encontrei nas políticas" é fiel por definição; a utilidade é cobrada por outra métrica) e um verificador determinístico para **números e entidades** pega o erro mais caro por quase nada.

```python
import re

contexto = [
    "O limite de hospedagem é de R$ 650 por diária em capitais e R$ 450 nas demais cidades.",
    "Em viagens a trabalho, o limite de alimentação é de R$ 120 por dia.",
]
resposta = (
    "O limite de hospedagem é de R$ 650 em capitais. "
    "Nas demais cidades o limite é de R$ 450. "
    "O café da manhã está incluído até R$ 80."
)


def afirmacoes(texto):
    return [f.strip() for f in re.split(r"(?<=[.!?])\s+", texto) if f.strip() and not f.endswith("?")]


def numeros_suportados(afirmacao, contexto):
    base = " ".join(contexto)
    return all(n in base for n in re.findall(r"\d+", afirmacao))


itens = [(a, numeros_suportados(a, contexto)) for a in afirmacoes(resposta)]
fidelidade = sum(ok for _, ok in itens) / len(itens)
print(f"fidelidade {fidelidade:.2f} | aprovada: {fidelidade == 1.0}")
print("sem suporte:", [a for a, ok in itens if not ok])
# fidelidade 0.67 | aprovada: False
# sem suporte: ['O café da manhã está incluído até R$ 80.']
```

Esse verificador é rudimentar de propósito (ele não pega uma frase que troca o assunto mantendo os números). Em produção, a regra de números convive com um verificador LLM ou NLI para o resto, e as duas somam.

### Citações: três falhas diferentes

Quando o sistema cita as fontes (`[POL-014]`), o eval precisa checar a citação também, porque ela **empresta credibilidade** à frase:

- **Inventada:** o id não existe entre os trechos entregues ao modelo.
- **Que não sustenta:** o id existe, mas o trecho fala de outro assunto ou não contém o número afirmado.
- **Ausente:** uma afirmação factual sem fonte, num sistema que exige fonte.

```python
import re

from pwai.data import corpus_politicas

trechos = {c["id"]: c["text"] for c in corpus_politicas() if c["id"] in {"POL-014", "POL-010"}}
resposta = (
    "O limite de hospedagem nas demais cidades é de R$ 450 [POL-014]. "
    "Bebidas alcoólicas não são reembolsáveis [POL-010]. "
    "O reembolso cai em 3 dias úteis [POL-999]."
)
citadas = re.findall(r"\[([A-Z]+-\d+)\]", resposta)
print("inventadas:", [c for c in citadas if c not in trechos])
print("números sem lastro:", [n for n in re.findall(r"R\$ (\d+)", resposta) if n not in " ".join(trechos.values())])
# inventadas: ['POL-999']
# números sem lastro: []
```

A terceira frase tem um id que o modelo nunca viu: citação inventada, detectada sem nenhum modelo. Note que o "3 dias úteis" escapou da checagem de `R$` do final: ele só seria pego por um verificador de afirmação, que é exatamente o motivo de as duas camadas existirem.

## Na prática

Combine as camadas: o verificador de citações roda em **todo** caso (é de graça), o de afirmações por regra e o LLM nos casos em que há contexto, e a amostra de revisão humana calibra os dois. Inclua no dataset **perguntas sem resposta no corpus** e meça a taxa de abstenção correta: um sistema que sempre responde alguma coisa tem fidelidade ruim justamente onde a política não diz nada. Vale também separar, em RAG, a **precisão do contexto** (os trechos recuperados eram relevantes?) e a **revocação do contexto** (os trechos necessários vieram?) da fidelidade da geração: a resposta pode ser fiel a um contexto errado.

**Detalhe de produção:** um verificador LLM do mesmo modelo que gerou a resposta tende a aprovar a própria alucinação, porque ela soa plausível para ele. Use um modelo diferente, ou passe só a afirmação e o contexto (sem a pergunta e sem o resto da resposta), e peça uma de três saídas: suportada, contradita ou não mencionada. "Não mencionada" é o que pega a extrapolação, e é onde as alucinações moram.

## Armadilhas comuns

- **Nota de sobreposição como proxy de fidelidade.** Uma resposta com o número errado sobrepõe quase tudo com a certa.
- **Aprovar com média de afirmações.** Uma inventada em cinco reprova.
- **Ignorar a citação.** Uma citação falsa é pior que nenhuma.
- **Contar abstenção como erro de fidelidade** (ou como acerto de utilidade). São métricas separadas.
- **Verificador sem contexto completo.** Se você corta o contexto para economizar, afirmações corretas viram "não suportadas".

## Checklist de domínio

- [ ] Você diferencia fidelidade, factualidade e relevância
- [ ] Você decompõe a resposta em afirmações e aprova só com todas suportadas
- [ ] Você detecta citação inventada, citação que não sustenta e afirmação sem citação
- [ ] Você inclui perguntas sem resposta e mede a abstenção correta

## Para ir além

- [Ji et al.: Survey of Hallucination in Natural Language Generation (arXiv 2202.03629)](https://arxiv.org/abs/2202.03629)
- [Manakul et al.: SelfCheckGPT (arXiv 2303.08896)](https://arxiv.org/abs/2303.08896)
- [Documentação do Ragas: métricas de fidelidade e contexto](https://docs.ragas.io/en/stable/concepts/metrics/available_metrics/faithfulness/)
