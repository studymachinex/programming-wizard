> **Em uma frase:** a etapa de geração do RAG é uma montagem disciplinada (o que entra no prompt, em que ordem, com que identificador), seguida de uma verificação (toda citação existe e o trecho citado está de fato no chunk), com "não sei" como resposta legítima quando a evidência não basta.

## O problema

Recuperar o trecho certo é metade do trabalho. A outra metade é fazer o modelo **usar** o trecho sem inventar. Os modos de falha são conhecidos: o contexto estoura o orçamento e algo é cortado no meio; o modelo mistura o que leu com o que "sabe" do treino; cita `[POL-014]` sem que `POL-014` tenha sido enviado; ou responde com segurança a uma pergunta que o corpus nunca cobriu. Citação falsa é pior que citação ausente: ela dá ao usuário uma confiança que o sistema não merece.

## Como funciona

### Montar o contexto

Cada trecho vai com o seu **identificador** (`[POL-035] texto...`), para que a resposta possa apontar a fonte. O orçamento de tokens do contexto é fixo; trecho que não cabe é **pulado inteiro** (nunca cortado ao meio), e os seguintes, mais curtos, ainda podem entrar:

```python
import re

import numpy as np

from pwai import HashEmbedder, count_tokens
from pwai.data import corpus_politicas

corpus = {c["id"]: c["text"] for c in corpus_politicas()}
ids = list(corpus)
emb = HashEmbedder()
matriz = emb.embed_many([f"{c['section']} {c['title']}. {t}" for c, t in zip(corpus_politicas(), corpus.values())])


def recuperar(pergunta, k=4):
    scores = matriz @ emb.embed(pergunta)
    return [(ids[i], float(scores[i])) for i in np.argsort(-scores, kind="stable")[:k]]


def montar_contexto(candidatos, orcamento):
    blocos, usados, resta = [], [], orcamento
    for doc_id, _ in candidatos:
        bloco = f"[{doc_id}] {corpus[doc_id]}"
        custo = count_tokens(bloco)
        if custo <= resta:
            blocos.append(bloco)
            usados.append(doc_id)
            resta -= custo
    return "\n\n".join(blocos), usados


candidatos = recuperar("Posso reembolsar R$ 800 a um cliente sozinho?")
print([(d, round(s, 2)) for d, s in candidatos])
# [('POL-035', 0.32), ('POL-001', 0.29), ('POL-004', 0.27), ('POL-039', 0.24)]
for orcamento in (30, 70, 100, 400):
    contexto, usados = montar_contexto(candidatos, orcamento)
    print(orcamento, usados, count_tokens(contexto))
# 30 [] 0
# 70 ['POL-035'] 48
# 100 ['POL-035', 'POL-039'] 93
# 400 ['POL-035', 'POL-001', 'POL-004', 'POL-039'] 205
```

Com 100 tokens, `POL-001` (o 2º colocado) não coube e `POL-039` (4º, mais curto) entrou: pular e continuar usa melhor o orçamento, mas lembre que **o 2º melhor trecho ficou de fora**. Com 30 tokens, nada entra, e o certo é nem chamar o modelo. Outro cuidado é a **ordem**: modelos usam melhor o começo e o fim do contexto do que o meio, então, com muitos trechos, coloque o mais relevante primeiro e o segundo no fim (`[1, 3, 5, 4, 2]`).

### Instruir e exigir citação

O prompt de sistema diz três coisas: responder só com o contexto, citar a fonte em um formato **verificável** e responder uma palavra fixa quando não houver base. Pedir só o id (`[POL-035]`) é fraco, porque o modelo pode citar o id certo para uma frase que não está lá. Pedir também o **trecho literal** torna a citação checável por código:

### Verificar depois de gerar

```python
CITACAO = re.compile(r'\[(\S+)\s+"([^"]+)"\]')


def norm(t):
    return re.sub(r"\s+", " ", t).strip().lower()


def validar(resposta, contexto):
    problemas = []
    for n, linha in enumerate(resposta.split("\n"), start=1):
        if not linha.strip() or linha.strip() == "NAO_SEI":
            continue
        citacoes = CITACAO.findall(linha)
        if not citacoes:
            problemas.append((n, "sem_citacao"))
        for doc_id, trecho in citacoes:
            if doc_id not in contexto:
                problemas.append((n, "id_inexistente", doc_id))
            elif norm(trecho) not in norm(contexto[doc_id]):
                problemas.append((n, "trecho_ausente", trecho))
    return problemas


chunk = {"POL-035": corpus["POL-035"]}
boa = 'Até R$ 500 o atendimento decide sozinho. [POL-035 "até R$ 500 podem ser concedidos pelo próprio atendimento"]'
ruim = (
    'Até R$ 1.000 o atendimento decide sozinho. [POL-035 "até R$ 1.000 podem ser concedidos"]\n'
    "O coordenador aprova o restante.\n"
    'Vale também para parceiros. [POL-999 "parceiros"]'
)
print(validar(boa, chunk))   # []
for p in validar(ruim, chunk):
    print(p)
# (1, 'trecho_ausente', 'até R$ 1.000 podem ser concedidos')
# (2, 'sem_citacao')
# (3, 'id_inexistente', 'POL-999')
```

A linha 1 é o caso perigoso: o id é real, a frase é plausível e o valor está errado (R$ 1.000 em vez de R$ 500); só a verificação do trecho literal pega. O que fazer com a falha é decisão de produto: descartar a linha, regenerar uma vez com os problemas no prompt (como no reparo de saída estruturada) ou entregar "não sei" e registrar.

### "Não sei" como resposta de primeira classe

Se a melhor evidência recuperada tem similaridade baixa, **nem chame o modelo**: devolva `NAO_SEI`. É mais barato e mais seguro que pedir ao modelo que se recuse. O limiar de similaridade não se chuta; calibra-se com perguntas rotuladas, escolhendo o menor limiar que ainda garante a precisão que o produto exige. E a recusa tem de ser um valor que o código reconhece (`NAO_SEI`), não uma frase livre.

## Na prática

O pipeline completo é: recuperar, decidir se há evidência, montar o contexto no orçamento, gerar **uma** vez, verificar as citações e só então entregar, com um `status` (`ok`, `sem_evidencia`, `citacao_invalida`, `modelo_recusou`) que o produto usa para decidir o que mostrar. Muitos provedores já oferecem recursos de citação nativos; mesmo assim, a verificação do seu lado é o que torna o sistema portável e testável.

**O que só quem pôs em produção sabe:** a verificação por substring falha quando o modelo **parafraseia** o trecho em vez de copiar. Por isso o formato pede o trecho *literal* e a comparação normaliza espaços e caixa. Para o que a citação literal não cobre (a frase "o prazo é maior que antes" não está em nenhum chunk), a checagem é uma avaliação de fidelidade (módulo 12), não uma regra.

## Armadilhas comuns

- **Cortar trecho no meio** para caber no orçamento. Pule o trecho inteiro.
- **Citar só o id.** O id certo com a frase errada passa despercebido.
- **Verificar contra o corpus inteiro**, e não contra o que foi **enviado**: o chunk precisa ter estado no prompt.
- **Deixar o modelo decidir sozinho se há evidência.** Calibre um limiar e decida antes.
- **Recusa em texto livre.** Use um marcador fixo para o código reconhecer.

## Checklist de domínio

- [ ] Você monta contexto com ids, orçamento e trecho inteiro ou nada
- [ ] Você exige citação com trecho literal e a verifica por código
- [ ] Você distingue id inexistente, trecho ausente e linha sem citação
- [ ] Você devolve "não sei" antes de chamar o modelo quando a evidência é fraca

## Para ir além

- [Anthropic: recurso de citações na API](https://docs.anthropic.com/en/docs/build-with-claude/citations)
- [Liu et al., Lost in the Middle: How Language Models Use Long Contexts](https://arxiv.org/abs/2307.03172)
- [Es et al., RAGAS: Automated Evaluation of Retrieval Augmented Generation](https://arxiv.org/abs/2309.15217)
