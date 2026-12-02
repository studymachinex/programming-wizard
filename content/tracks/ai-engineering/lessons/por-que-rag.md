> **Em uma frase:** RAG (Retrieval-Augmented Generation) é buscar, no momento da pergunta, os trechos de texto que sustentam a resposta e entregá-los ao modelo junto com a pergunta; ele resolve conhecimento que muda, que é privado ou que precisa de fonte, e não é a resposta certa para tudo.

## O problema

Um modelo de linguagem só sabe o que viu no treino, que acabou em uma data e nunca incluiu os seus documentos. Pergunte "quantos dias de férias posso vender?" sobre a política interna da sua empresa e ele responde com a política média da internet, com a mesma confiança de quem sabe. Há quatro caminhos para fechar essa lacuna, e escolher o errado custa meses: **busca simples**, **contexto longo**, **fine-tuning** e **RAG**.

## Como funciona

RAG tem duas fases. Offline, os documentos são quebrados em trechos (chunks) e indexados. Online, a pergunta recupera os trechos mais relevantes, que viram parte do prompt:

```python
import numpy as np
from pwai import HashEmbedder, Message, ScriptedModel
from pwai.data import corpus_politicas

corpus = corpus_politicas()
emb = HashEmbedder()
matriz = emb.embed_many([f"{c['section']} {c['title']}. {c['text']}" for c in corpus])


def recuperar(pergunta, k=2):
    scores = matriz @ emb.embed(pergunta)
    return [corpus[i] for i in np.argsort(-scores, kind="stable")[:k]]


def responder(modelo, pergunta):
    trechos = recuperar(pergunta)
    contexto = "\n".join(f"[{t['id']}] {t['text']}" for t in trechos)
    prompt = f"Responda só com o contexto.\n\n{contexto}\n\nPergunta: {pergunta}"
    return modelo.chat([Message("user", prompt)]).message.content, [t["id"] for t in trechos]


modelo = ScriptedModel(["O vale-refeição é de R$ 45 por dia útil. [POL-040]"])
resposta, usados = responder(modelo, "Quanto é o vale-refeição?")
print(resposta)   # O vale-refeição é de R$ 45 por dia útil. [POL-040]
print(usados)     # ['POL-040', 'POL-036']
```

Nada aqui é mágico: um índice, um top-k e uma montagem de prompt. O resto da trilha é tornar cada uma dessas três partes confiável. (O `HashEmbedder` da `pwai` não é semântico; ele só aproxima textos que compartilham palavras. Serve para o mecanismo, não para a qualidade.)

### Quando cada caminho vence

| Caminho | Resolve bem | Falha em |
|---|---|---|
| Busca simples (a lista de resultados vai para o usuário) | o usuário só precisa **achar** o documento | pergunta que exige juntar ou resumir trechos |
| Contexto longo (cola o corpus no prompt) | corpus pequeno e estável, poucas perguntas | custo e latência por pergunta; atenção diluída em contextos enormes |
| Fine-tuning | **estilo, formato, tarefa** que o modelo erra de forma consistente | fatos que mudam; não dá citação nem controle de acesso |
| RAG | conhecimento que muda, é privado, grande ou precisa de **fonte** | pergunta que precisa de raciocínio sobre o corpus inteiro |

Os números decidem. Com o corpus de políticas do exercício (42 trechos), colar tudo custa o corpus inteiro a cada pergunta; recuperar três trechos custa uma fração:

```python
from pwai import count_tokens
from pwai.data import corpus_politicas

corpus = corpus_politicas()
total = sum(count_tokens(c["text"]) for c in corpus)
media = total / len(corpus)
print(f"corpus: {len(corpus)} trechos, {total} tokens")           # corpus: 42 trechos, 1856 tokens
print(f"contexto longo: {total} tokens por pergunta")             # contexto longo: 1856 tokens por pergunta
print(f"RAG com k=3:    {round(3 * media)} tokens por pergunta")  # RAG com k=3:    133 tokens por pergunta

corpus_real, perguntas_dia, preco_milhao = 2_000_000, 10_000, 3.0  # preço fictício, em US$
longo = corpus_real * perguntas_dia / 1_000_000 * preco_milhao
rag = 3 * 120 * perguntas_dia / 1_000_000 * preco_milhao
print(f"contexto longo: US$ {longo:,.0f}/dia | RAG: US$ {rag:,.2f}/dia")
# contexto longo: US$ 60,000/dia | RAG: US$ 10.80/dia
```

Em um corpus de 1.856 tokens o contexto longo é uma escolha razoável (com cache de prompt, melhor ainda). Em 2 milhões de tokens e 10 mil perguntas por dia, é inviável antes mesmo de discutir qualidade. Em contexto longo, a **posição** também importa: modelos tendem a usar pior a informação no meio do contexto do que no começo e no fim.

## Na prática

A pergunta de escolha é "o que está faltando para o modelo acertar?":

- falta **conhecimento** (fatos novos, privados, mutáveis): RAG;
- falta **comportamento** (tom, formato fixo, classificação consistente): prompt melhor e, se não bastar, fine-tuning;
- falta **achar o documento**: busca simples, sem LLM, que é mais barata e não alucina;
- o corpus **cabe** no contexto e muda pouco: comece por ele, com cache de prompt.

Os caminhos combinam: um sistema comum faz fine-tuning leve para o formato da resposta e RAG para os fatos. Fine-tuning para "ensinar" fatos costuma perder para RAG, e vem sem citação, sem atualização barata e sem controle de acesso por documento.

Para o dev vindo de Java, o RAG é um `Repository` de leitura com ranking, seguido de um `Service` que monta o prompt. A parte difícil é a mesma de qualquer busca: **qualidade do índice** e **medição**.

**O que só quem pôs em produção sabe:** a maior parte dos "RAG ruins" é falha de retrieval, não do modelo. Se o trecho certo não chegou ao prompt, nenhum prompt conserta. Por isso o primeiro número que se mede é o **recall da busca** (o trecho que sustenta a resposta apareceu no top-k?), antes de olhar a resposta final.

## Armadilhas comuns

- **RAG para tudo.** Se o usuário só quer achar a página, devolva a página.
- **Fine-tuning para injetar fatos.** O modelo decora de forma imprecisa e você não consegue atualizar sem retreinar.
- **Medir só a resposta final.** Sem separar retrieval de geração, você não sabe o que consertar.
- **Ignorar o custo do contexto.** Cada trecho extra é token pago em toda pergunta.
- **Assumir que a recuperação sempre acha algo bom.** O top-k sempre devolve alguma coisa, mesmo quando a pergunta está fora do corpus.

## Checklist de domínio

- [ ] Você explica as duas fases do RAG e o que cada uma produz
- [ ] Você escolhe entre busca simples, contexto longo, fine-tuning e RAG com critérios mensuráveis
- [ ] Você estima o custo por pergunta de contexto longo versus RAG
- [ ] Você sabe por que o primeiro indicador de um RAG é o recall da busca

## Para ir além

- [Lewis et al., Retrieval-Augmented Generation for Knowledge-Intensive NLP Tasks (o artigo do RAG)](https://arxiv.org/abs/2005.11401)
- [Liu et al., Lost in the Middle: How Language Models Use Long Contexts](https://arxiv.org/abs/2307.03172)
- [Ovadia et al., Fine-Tuning or Retrieval? Comparing Knowledge Injection in LLMs](https://arxiv.org/abs/2312.05934)
- [Guia de retrieval da OpenAI](https://platform.openai.com/docs/guides/retrieval)
