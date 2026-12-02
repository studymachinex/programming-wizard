> **Em uma frase:** em fine-tuning o dado é o produto: poucos exemplos curados e consistentes ensinam mais que muitos ruidosos, e o que mais invalida um projeto é a contaminação, quando exemplos da avaliação vazam para o treino e a nota do modelo ajustado vira mentira.

## O problema

Você junta 5.000 conversas de suporte, treina e a nota na avaliação sobe de 61% para 94%. Parece ótimo, até alguém notar que 400 casos da avaliação estavam, com pequenas variações, no treino. O modelo decorou. O mesmo dataset, sem esse vazamento, daria um ganho bem menor. Dados ruins também ensinam: respostas inconsistentes para o mesmo pedido, conversas cortadas, ruído de template.

## Como funciona

### O formato de conversa

Serviços de ajuste fino e bibliotecas de treino aceitam, em geral, um arquivo **JSONL** (um JSON por linha) em que cada exemplo é uma conversa:

```text
{"messages": [{"role": "system", "content": "Você é o suporte da loja."},
              {"role": "user", "content": "Qual o prazo de reembolso?"},
              {"role": "assistant", "content": "30 dias corridos a partir do recebimento."}]}
```

(O formato exato varia por ferramenta; confira a documentação da que usar.) Uma conversa válida alterna `user` e `assistant` e **termina no assistente**. Detalhe que custa dias quando esquecido: o treino deve usar o **mesmo chat template** (tokens especiais que marcam os papéis) que a inferência vai usar; a documentação de chat templates do Transformers trata disso. Template diferente no treino e no serving degrada a qualidade sem dar erro.

A perda de treino costuma ser calculada **só sobre os tokens do assistente**: o prompt é contexto, não alvo. Em números (tokenização de brinquedo por palavra):

```python
# Toy: tokens por palavra (não é um tokenizador real). A perda só conta os tokens do assistente.
conversa = [
    ("system", "Você é um assistente de suporte. Responda em uma frase."),
    ("user", "Qual o prazo de reembolso de uma compra online?"),
    ("assistant", "O prazo é de 30 dias corridos a partir do recebimento."),
]
total = treina = 0
for papel, texto in conversa:
    n = len(texto.split())
    total += n
    if papel == "assistant":
        treina += n
print(f"a perda usa {treina} de {total} tokens ({treina / total:.0%}); o resto é só contexto")
# saída (executada): a perda usa 11 de 30 tokens (37%); o resto é só contexto
```

### Qualidade antes de quantidade

O paper LIMA (Zhou et al., 2023) ajustou um modelo de 65 bilhões de parâmetros com apenas 1.000 pares de prompt e resposta curados e defende que a maior parte do conhecimento vem do pré-treino, então um conjunto pequeno e consistente basta para ensinar o **estilo** de resposta. Não generalize o número: o quanto basta depende da tarefa, e você descobre medindo com a sua avaliação. A lição é a direção: curadoria bate volume.

### Os defeitos que você limpa

| Defeito | Efeito | Como tratar |
|---|---|---|
| Formato quebrado | Treino falha ou aprende lixo | Validar papéis, ordem, vazio, tamanho |
| Duplicatas | Decoreba; validação inflada | Normalizar e deduplicar |
| Conflitos (mesmo pedido, respostas diferentes) | Modelo inconsistente | Resolver ou descartar o grupo |
| **Contaminação com a eval** | Nota falsa | Remover do treino o que se parece com a eval |

Comparar texto idêntico não basta: a quase cópia (um "Olá," na frente) escapa. Compare conjuntos de n-gramas de palavras (*shingles*) com a similaridade de **Jaccard** (`|A ∩ B| / |A ∪ B|`: o que os dois conjuntos têm em comum sobre o que têm no total):

```python
def shingles(texto, k=3):
    palavras = texto.lower().replace("?", "").replace(".", "").split()
    return {tuple(palavras[i:i + k]) for i in range(len(palavras) - k + 1)}


def jaccard(a, b):
    return len(a & b) / len(a | b) if a | b else 0.0


eval_prompts = ["Qual é o prazo para pedir reembolso de uma compra online?"]
treino = [
    "Qual é o prazo para pedir reembolso de uma compra online?",           # cópia exata
    "Olá, qual é o prazo para pedir reembolso de uma compra online?",      # quase cópia
    "Como alterar o endereço de entrega de um pedido já feito?",           # independente
]
for t in treino:
    sim = max(jaccard(shingles(t), shingles(e)) for e in eval_prompts)
    print(f"similaridade {sim:.2f} -> {'CONTAMINADO' if sim >= 0.5 else 'ok'}: {t[:48]}")
# saída (executada): 1.00 e 0.90 CONTAMINADO; 0.00 ok
```

O limiar (0,5 aqui) é uma escolha: ajuste olhando exemplos reais do seu dado.

## Na prática

Monte um pipeline repetível: validar, normalizar, deduplicar, resolver conflitos, remover contaminação e **só então** dividir em treino e validação, de forma determinística (por hash do prompt, para que o mesmo prompt nunca caia dos dois lados). Congele a avaliação **antes** de montar o treino e trate-a como intocável. O exercício desta aula implementa esse pipeline. Detalhe de produção: dado vindo de logs de produção traz **PII** e respostas ruins do próprio sistema; passe pela redação de dados pessoais e por revisão humana antes de virar exemplo. E registre a versão do dataset junto da do modelo, para reproduzir o ajuste.

## Armadilhas comuns

- **Dividir treino e validação aleatoriamente com quase duplicatas.** Elas caem dos dois lados e inflam a nota.
- **Treinar com respostas do próprio modelo base sem filtro.** Ensina a repetir os erros dele.
- **Misturar estilos de resposta no mesmo dataset.** O modelo fica inconsistente.
- **Template de treino diferente do de inferência.**
- **Usar a avaliação para escolher exemplos de treino.** Contamina por construção.

## Perguntas de entrevista

**O que é contaminação e como detectar?** Exemplos da avaliação (ou muito parecidos) no treino; detecto por normalização e similaridade de n-gramas, e congelo a avaliação antes.

**Por que qualidade importa mais que volume?** O modelo reproduz o padrão dos exemplos; inconsistência e ruído são aprendidos tão bem quanto o acerto.

**Como dividir treino e validação?** Por hash do prompt, depois de deduplicar, para que não haja vazamento e o resultado seja reproduzível.

## Checklist de domínio

- [ ] Você valida o formato de conversa (papéis, ordem, final no assistente)
- [ ] Você deduplica e resolve conflitos antes de dividir
- [ ] Você detecta quase cópias com shingles e Jaccard
- [ ] Você explica por que o template de treino e o de serving devem coincidir

## Para ir além

- [Zhou et al., 2023: LIMA, Less Is More for Alignment](https://arxiv.org/abs/2305.11206)
- [Hugging Face: templates de chat](https://huggingface.co/docs/transformers/chat_templating)
- [Hugging Face PEFT: documentação](https://huggingface.co/docs/peft/index)
