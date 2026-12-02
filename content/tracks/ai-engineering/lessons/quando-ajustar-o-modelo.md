> **Em uma frase:** ajustar o modelo é o degrau mais caro e mais difícil de desfazer, então a ordem certa é avaliação, prompt, RAG, fine-tuning e destilação, e cada degrau só se justifica quando o anterior falhou **numa medição**.

## O problema

O time diz "o modelo não responde do jeito da empresa, vamos fazer fine-tuning". Duas semanas depois há um modelo ajustado que continua sem saber o preço atual dos produtos (conhecimento, não comportamento) e que ficou pior em conversa geral. O erro foi pular a pergunta que decide tudo: **o que, exatamente, está falhando?**

## Como funciona

Cada técnica corrige um tipo de falha diferente:

| Falha observada | Ferramenta | Por quê |
|---|---|---|
| Instrução ambígua, formato errado | **Prompt** (instruções, few-shot, saída estruturada) | Barato, reversível, imediato |
| O modelo não sabe um fato privado ou recente | **RAG** | Conhecimento entra no contexto, com fonte e atualização sem treino |
| Forma, tom, formato ou comportamento inconsistentes mesmo com bom prompt | **Fine-tuning** (LoRA/QLoRA) | Ensina um comportamento estável a partir de exemplos |
| Custo ou latência altos com modelo grande | **Destilação** | Um modelo menor aprende a tarefa estreita do maior |

A regra de ouro: **fine-tuning ensina como responder, RAG fornece o que responder.** Tentar injetar fatos por fine-tuning é caro, esquece com facilidade e não cita fonte. A árvore, em ordem de custo:

```
sem avaliação?                 -> construa a avaliação (nada abaixo é verificável)
prompt ainda não otimizado?    -> instruções, few-shot, saída estruturada
falta conhecimento?            -> RAG
falha de forma com dados bons? -> fine-tuning
custo/latência altos?          -> destilação para modelo menor
```

```python
def proximo_passo(tem_eval, prompt_otimizado, falta_conhecimento, falha_de_forma, custo_ou_latencia_alto, tem_dados):
    """Árvore de decisão: do degrau mais barato para o mais caro."""
    if not tem_eval:
        return "construir a avaliação (sem ela, nenhum degrau é verificável)"
    if not prompt_otimizado:
        return "otimizar o prompt: instruções claras, few-shot, saída estruturada"
    if falta_conhecimento:
        return "RAG: o problema é conhecimento privado ou atual, não comportamento"
    if falha_de_forma:
        return "fine-tuning (LoRA/QLoRA)" if tem_dados else "curar dados antes de ajustar; enquanto isso, few-shot"
    if custo_ou_latencia_alto and tem_dados:
        return "destilação para um modelo menor"
    return "manter prompt + RAG e monitorar"


print(proximo_passo(True, True, True, False, False, True))
print(proximo_passo(True, True, False, True, False, True))
print(proximo_passo(True, True, False, False, True, True))
# saída (executada): RAG ...; fine-tuning (LoRA/QLoRA); destilação para um modelo menor
```

### A conta que justifica (ou não)

Um motivo comum para ajustar é "encurtar o prompt": o modelo ajustado dispensa os exemplos e instruções longas. Vale a conta, porque o custo do ajuste (dados, treino, avaliação, horas de gente) é único e a economia é por requisição. Valores hipotéticos:

```python
def meses_para_pagar(custo_ajuste, req_mes, tokens_economizados_por_req, preco_entrada_1m):
    economia_mes = req_mes * tokens_economizados_por_req / 1e6 * preco_entrada_1m
    return custo_ajuste / economia_mes


# HIPOTÉTICO: o ajuste tira 1.350 tokens de few-shot de cada prompt; entrada a US$ 0,50 por 1M de tokens;
# custo único (dados, treino, avaliação, horas de gente) de US$ 1.500
for req_mes in (200_000, 2_000_000, 20_000_000):
    print(f"{req_mes:>10,} req/mês -> paga em {meses_para_pagar(1500, req_mes, 1350, 0.50):6.1f} meses")
# saída (executada): 11,1 meses; 1,1 mês; 0,1 mês
```

Com volume baixo, a economia de tokens **não paga** o ajuste; o argumento tem de ser qualidade ou latência. E lembre do cache de prompt (aula de custo): ele já derruba o preço do prefixo repetido, o que reduz ainda mais a economia.

## Na prática

Antes de ajustar, confirme quatro coisas: (1) existe uma **avaliação** com a métrica da tarefa, e o prompt bem trabalhado ficou abaixo da meta; (2) a falha é de **comportamento**, não de conhecimento; (3) há **dados** de qualidade (algumas centenas a milhares de exemplos curados; o quanto depende da tarefa e você descobre medindo); (4) você aceita **manter** o modelo: cada versão do modelo base pede novo ajuste e nova avaliação. O detalhe que só quem operou sabe: o ajuste fino costuma **regredir capacidades fora da tarefa** (conversa geral, recusas, outros idiomas), e é por isso que a avaliação do modelo ajustado olha fatias, não só a média (aula 4). O laboratório `qlora-tarefa-estreita`, no fim do módulo, faz o ciclo completo com um modelo pequeno (opcional, pede GPU).

## Armadilhas comuns

- **Fine-tuning para ensinar fatos.** Use RAG; fato muda e o modelo não cita fonte.
- **Ajustar antes de avaliar o prompt.** Muitas "falhas" somem com instruções e exemplos melhores.
- **Dataset pequeno e sujo.** O modelo aprende o ruído com a mesma fidelidade.
- **Esquecer a manutenção.** Troca do modelo base, deriva dos dados e nova avaliação são custos recorrentes.
- **Medir só a tarefa-alvo.** A regressão fora dela passa despercebida.

## Perguntas de entrevista

**Quando você faria fine-tuning em vez de RAG?** Quando a falha é de forma ou comportamento (tom, formato, política de resposta) e o prompt já foi bem trabalhado; para conhecimento, RAG.

**Fine-tuning ensina fatos novos?** Mal e de forma frágil; sem fonte e difícil de atualizar. Para fatos, recuperação.

**E a ordem das técnicas?** Avaliação, prompt, RAG, fine-tuning, destilação: do mais barato e reversível ao mais caro.

**Como você justificaria o custo de um ajuste?** Pela conta de economia por requisição (tokens, modelo menor) contra o custo único e a manutenção, e pelo ganho medido de qualidade ou latência.

**Quando destilar?** Quando a tarefa é estreita, há volume e o custo ou a latência do modelo grande pesam; o professor rotula e o aluno menor aprende.

## Checklist de domínio

- [ ] Você diz qual técnica corrige qual tipo de falha
- [ ] Você recita a ordem avaliação, prompt, RAG, fine-tuning, destilação
- [ ] Você calcula em quantos meses um ajuste se paga
- [ ] Você lista os custos recorrentes de manter um modelo ajustado

## Para ir além

- [OpenAI: otimização de modelos (avaliação, prompt e ajuste fino)](https://developers.openai.com/api/docs/guides/model-optimization)
- [Lewis et al., 2020: Retrieval-Augmented Generation](https://arxiv.org/abs/2005.11401)
- [Hu et al., 2021: LoRA](https://arxiv.org/abs/2106.09685)
- [Hinton et al., 2015: Distilling the Knowledge in a Neural Network](https://arxiv.org/abs/1503.02531)
