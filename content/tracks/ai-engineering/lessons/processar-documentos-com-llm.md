> **Em uma frase:** um modelo transforma documento em dado, mas quem decide se o dado entra no sistema é o código ao redor dele: validação de negócio, um limiar de confiança calibrado com exemplos reais e uma fila para a pessoa quando houver dúvida.

## O problema

Notas fiscais, contratos, laudos e e-mails chegam como texto livre e o seu sistema precisa de campos, rótulos e resumos. Um modelo faz as três coisas bem em demonstração. Em produção, o que dói é o **erro silencioso**: o JSON é válido, os tipos estão certos, e o total está errado porque o modelo leu `1.250,00` como 125. Nada quebra, a nota entra na contabilidade, e o erro aparece no fechamento do mês.

Quem já operou um fluxo assim sabe que a pergunta de produto não é "o modelo acerta?", e sim "**o que acontece quando ele erra?**". A resposta tem três peças: validar o que dá para validar sem o modelo, medir a confiança de forma honesta e mandar a dúvida para uma pessoa.

## Como funciona

### Três tarefas, três réguas

| Tarefa | Saída | Como avaliar |
|---|---|---|
| Extração | campos tipados (número, data, total) | acerto por campo, com normalização, mais regras de negócio |
| Classificação | um rótulo de uma taxonomia | acurácia por nível e precisão por faixa de confiança |
| Resumo | texto curto | cobertura de um checklist de pontos obrigatórios e limite de tamanho |

Não existe uma métrica única. Extração tem resposta exata; classificação tem um conjunto fechado de rótulos (com a saída de escape `nao_classificado`, como na aula de saída estruturada); resumo não tem resposta única, mas tem um **checklist**: a lista de fatos que não podem faltar. Verificar "o resumo menciona prazo, multa e foro" é código, não opinião, e dispensa um segundo modelo como juiz para o essencial.

### Validação cruzada: o documento contra ele mesmo

A defesa mais barata contra erro de extração é uma regra que o próprio documento precisa cumprir: a soma dos itens bate com o total, o vencimento não é anterior à emissão, o CNPJ tem dígitos verificadores válidos. O modelo pode errar um número, mas dificilmente erra de modo que **todas** as regras continuem satisfeitas.

```python
from datetime import date
from decimal import Decimal, ROUND_HALF_UP


def dinheiro(valor):
    """Converte pelo texto do número: Decimal(0.1) herdaria o erro binário do float."""
    return Decimal(str(valor)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def validar_nota(nota):
    problemas = []
    soma = sum(dinheiro(Decimal(str(i["quantidade"])) * Decimal(str(i["preco"]))) for i in nota["itens"])
    if soma != dinheiro(nota["total"]):
        problemas.append(f"total_diverge:{soma}!={dinheiro(nota['total'])}")
    if date.fromisoformat(nota["vencimento"]) < date.fromisoformat(nota["emissao"]):
        problemas.append("vencimento_antes_da_emissao")
    return problemas


nota = {
    "itens": [{"quantidade": 3, "preco": 0.10}, {"quantidade": 1.5, "preco": 9.99}],
    "total": 15.29,
    "emissao": "2026-03-10",
    "vencimento": "2026-04-10",
}
print(validar_nota(nota))                                   # []
print(validar_nota({**nota, "total": 152.9}))               # ['total_diverge:15.29!=152.90']
print(3 * 0.10 + 1.5 * 9.99)                                # 15.285 (a conta com float cai no meio centavo)
```

Repare em dois detalhes que vêm do mundo financeiro que você já conhece do Java: dinheiro em `Decimal` (o equivalente do `BigDecimal`), nunca em `float`, e a regra de arredondamento explícita por item. A última linha mostra o motivo: com `float` a soma fica em `15.285`, exatamente no meio centavo, e qualquer comparação vira loteria.

### Confiança só vale se for calibrada

Modelos devolvem uma "confiança", seja uma probabilidade pedida no prompt, seja derivada de logprobs. Esse número é um **ranking** (documentos com 0,95 costumam ser mais certos que os de 0,6), não uma probabilidade verdadeira. A calibração é feita com dados: pegue algumas centenas de documentos já conferidos por uma pessoa e procure o menor limiar cuja precisão, entre os documentos aceitos, atinge a meta do negócio.

```python
def limiar_para(precisao_alvo, amostras):
    """Menor limiar de confiança cuja precisão, entre os documentos aceitos, atinge o alvo.

    `amostras` é uma lista de (confianca, acertou) de documentos já conferidos por uma pessoa.
    """
    for limiar in sorted({c for c, _ in amostras}):
        aceitos = [acertou for c, acertou in amostras if c >= limiar]
        if sum(aceitos) / len(aceitos) >= precisao_alvo:
            return limiar, len(aceitos) / len(amostras)
    return None


amostras = (
    [(0.98, True)] * 40 + [(0.93, True)] * 25 + [(0.93, False)] * 1
    + [(0.85, True)] * 10 + [(0.85, False)] * 4
    + [(0.70, True)] * 5 + [(0.70, False)] * 8
    + [(0.40, True)] * 2 + [(0.40, False)] * 5
)
print(limiar_para(0.97, amostras))   # (0.93, 0.66)  -> automatiza 66% com 97% de precisão
print(limiar_para(0.90, amostras))   # (0.85, 0.8)   -> 80% dos documentos, 90% de precisão
print(limiar_para(0.999, amostras))  # (0.98, 0.4)
```

Cada linha é uma decisão de negócio, não de modelo: quanto mais precisão você exige, menos documentos passam sozinhos e mais caem na fila humana. O limiar vira configuração, com os números que justificam a escolha.

## Na prática

O desenho que se repete é de **três baldes**: aprovado (entra no sistema), revisão (uma pessoa confere, com o motivo anotado) e falha (não houve resposta aproveitável: erro do provedor, contexto estourado). Documentos que falham a validação cruzada vão para revisão **mesmo com confiança alta**, porque o modelo pode estar confiante e errado.

Em classificação hierárquica (`juridico` > `contrato` > `locacao`), peça a confiança por nível e **recue para o último nível confiável**: um documento "jurídico/contrato" na fila geral é útil; um "jurídico/contrato/locação" errado vai para o time errado.

Registre a taxa de cada balde por semana. Quando a fila de revisão cresce sem que o volume tenha mudado, algo mudou nos documentos ou no modelo, e você descobre pelo painel, não pelo cliente.

## Armadilhas comuns

- **Medir só o formato.** JSON válido não é dado correto; sem regra de negócio, o erro entra calado.
- **Comparar texto bruto com o gabarito.** `"R$ 1.234,56"` contra `1234.56` conta como erro e esconde o desempenho real; normalize os dois lados antes de avaliar.
- **Confiar na confiança do modelo sem calibrar.** Meça a precisão por faixa e escolha o limiar com dados.
- **Detalhe de produção:** o conjunto usado para escolher o limiar envelhece. Layout novo de fornecedor, scanner trocado ou um modelo atualizado deslocam a curva, então recalibre com uma amostra recente a cada mudança e de tempos em tempos.
- **Resumo sem checklist.** "Ficou bom" não se mede; "mencionou o prazo e a multa" sim.

## Checklist de domínio

- [ ] Você escreve uma validação cruzada (soma, datas, dígitos verificadores) com `Decimal`
- [ ] Você escolhe um limiar de confiança a partir de amostras conferidas e explica o que se perde
- [ ] Você monta os três baldes (aprovado, revisão, falha) e registra o motivo
- [ ] Você avalia resumo com checklist e limite de tamanho

## Para ir além

- [Python: o módulo decimal](https://docs.python.org/3/library/decimal.html)
- [pydantic: validadores](https://docs.pydantic.dev/latest/concepts/validators/)
- [Structured Outputs na documentação da OpenAI](https://developers.openai.com/api/docs/guides/structured-outputs)
- [Suporte a PDF na documentação da Anthropic](https://platform.claude.com/docs/en/build-with-claude/pdf-support)
