> **Em uma frase:** um eval vale o que vale o seu conjunto de casos: de onde eles vêm, que resposta de referência carregam, que parte do uso real cobrem, quais armadilhas incluem e como você os versiona sem contaminar com o que o sistema já viu.

## O problema

O dataset é a parte do eval que parece trivial e é onde mais se erra. Três cenas reais: o time gera 500 perguntas com o próprio modelo e todas começam com "Quais são os passos para..."; o eval dá 96% e a produção, que tem gente digitando com erro de português e colando e-mails inteiros, vai mal. Um caso foi copiado duas vezes e pesa o dobro. Uma pergunta do eval também está nos exemplos do prompt (few-shot) e o modelo "acerta" porque já viu a resposta. Em nenhum desses casos o código do eval tem bug; o **conjunto** é que está errado.

## Como funciona

### De onde vêm os casos

| Fonte | Vantagem | Risco |
|---|---|---|
| Logs de produção (anonimizados) | distribuição real, linguagem real | dados pessoais; falta referência |
| Especialistas de domínio | referência confiável, casos difíceis | caro; poucos casos |
| Falhas reportadas | cada uma é um bug que já aconteceu | viés para erros já vistos |
| Geração sintética revisada | volume e variação | homogêneo se ninguém revisa |

A mistura saudável é um núcleo **pequeno e curado** (especialistas e falhas reais) mais um conjunto maior, sintético ou de logs, **amostrado e revisado**. O núcleo é o que você nunca contamina.

### Referência: o que significa "certo"

Há três formas de referência, com custos diferentes: a **resposta ideal** (boa para respostas curtas e fatos), os **trechos-fonte** que deveriam sustentar a resposta (essencial em RAG, permite medir retrieval e fidelidade separadamente) e uma **rubrica** (para respostas abertas). Um caso completo guarda `id`, `pergunta`, `fatia`, a referência e metadados (de onde veio, quem revisou, data).

### Cobertura, adversariais e versão

- **Cobertura:** liste as dimensões do uso (tipo de pergunta, assunto, idioma, dificuldade) e confira quantos casos existem em cada célula. Célula vazia é regressão sem alarme.
- **Adversariais:** perguntas **sem resposta** no corpus (o certo é recusar), ambíguas, com informação desatualizada, com instrução maliciosa embutida, fora do escopo. Costumam ser 10 a 20% do conjunto e são os que o modelo mais erra.
- **Versão:** um dataset muda. Guarde-o em arquivo versionado (JSONL no repositório) e calcule um **hash do conteúdo**, que aparece em todo relatório: "v2 deu 81% no dataset `a41f...`". Sem isso, ninguém sabe se a nota subiu porque o sistema melhorou ou porque os casos mudaram.

```python
import hashlib
import json
import re
import unicodedata


def norm(texto):
    sem_acento = "".join(c for c in unicodedata.normalize("NFKD", texto.lower()) if not unicodedata.combining(c))
    return " ".join(re.sub(r"[^a-z0-9]+", " ", sem_acento).split())


def versao_do_dataset(casos):
    canonico = json.dumps(sorted(casos, key=lambda c: c["id"]), ensure_ascii=False, sort_keys=True)
    return hashlib.sha256(canonico.encode("utf-8")).hexdigest()[:10]


casos = [
    {"id": "c1", "pergunta": "Quantos dias de férias eu tenho?", "fatia": "rh"},
    {"id": "c2", "pergunta": "quantos dias de ferias eu tenho", "fatia": "rh"},
    {"id": "c3", "pergunta": "Qual o teto de hospedagem?", "fatia": "viagem"},
]
exemplos_do_prompt = ["Qual o teto de hospedagem??"]

vistos, duplicados = {}, []
for c in casos:
    chave = norm(c["pergunta"])
    if chave in vistos:
        duplicados.append((vistos[chave], c["id"]))
    vistos.setdefault(chave, c["id"])
vazou = [c["id"] for c in casos if norm(c["pergunta"]) in {norm(t) for t in exemplos_do_prompt}]
print("duplicados:", duplicados, "| vazamento:", vazou, "| versão:", versao_do_dataset(casos))
# duplicados: [('c1', 'c2')] | vazamento: ['c3'] | versão: 5f57eb8c70
```

A normalização (sem acento, sem pontuação, minúsculas) é o que faz "Férias?" e "ferias" colidirem. Sem ela o detector só pega cópia idêntica, que é o caso raro.

## Na prática

Para saber onde faltam casos, cruze o dataset com o conteúdo que o sistema deveria cobrir. Aqui, o FAQ da `pwai` contra as seções das políticas:

```python
from collections import Counter

from pwai.data import corpus_politicas, faq_suporte

secao = {c["id"]: c["section"] for c in corpus_politicas()}
trechos = Counter(c["section"] for c in corpus_politicas())
casos_por_secao = Counter(secao[i] for f in faq_suporte() for i in f["chunk_ids"])
for nome in sorted(trechos):
    if casos_por_secao[nome] / trechos[nome] < 0.5:
        print(f"{nome:14} trechos {trechos[nome]}  casos {casos_por_secao[nome]}  <- pouca cobertura")
# Equipamentos   trechos 3  casos 1  <- pouca cobertura
# Licenças       trechos 4  casos 1  <- pouca cobertura
```

Das 12 seções, duas ficam abaixo de 50% de cobertura: o eval quase não testa o que o assistente diz sobre elas.

**Detalhe de produção:** dataset gerado por LLM herda o estilo do gerador e fica fácil demais, principalmente se o gerador e o sistema avaliado forem o mesmo modelo. Compare uma amostra de 30 perguntas sintéticas com 30 reais dos logs: se você consegue separá-las só pelo "jeito de escrever", o conjunto sintético não representa o uso. Mistura, revisão humana e casos adversariais escritos à mão corrigem isso.

## Armadilhas comuns

- **Vazamento treino/eval.** Few-shot, fine-tuning e caches contaminam. Cheque a interseção por pergunta normalizada.
- **Duplicatas.** Pesam duas vezes na média e podem cair dos dois lados de uma divisão dev/teste.
- **Só casos felizes.** Sem perguntas sem resposta, um sistema que sempre responde algo parece perfeito.
- **Dataset que muda sem versão.** A comparação entre semanas deixa de significar alguma coisa.
- **Referência errada.** Um gabarito errado pune a resposta certa; revise as falhas do eval antes de culpar o modelo.

## Checklist de domínio

- [ ] Você sabe de onde vêm os casos e qual mistura usar entre curados e sintéticos
- [ ] Você sabe os três tipos de referência (resposta, trechos-fonte, rubrica) e quando usar cada um
- [ ] Você consegue cruzar o dataset com o conteúdo para achar buracos de cobertura
- [ ] Você detecta duplicatas e vazamento com normalização e versiona o dataset por hash

## Para ir além

- [OpenAI: guia de evals (construindo um conjunto de avaliação)](https://platform.openai.com/docs/guides/evals)
- [Anthropic: criar avaliações empíricas fortes](https://docs.anthropic.com/en/docs/test-and-evaluate/develop-tests)
- [Hugging Face: documentação da biblioteca Datasets](https://huggingface.co/docs/datasets/index)
