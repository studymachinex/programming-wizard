## O problema

Uma empresa fictícia tem 42 trechos de políticas internas (férias, reembolso, viagens, segurança, compras, suporte, benefícios) e quer um assistente que responda perguntas dos colaboradores **só com o que está escrito**, dizendo de onde tirou cada informação e admitindo quando a política não cobre o assunto. Neste laboratório você constrói esse RAG com um **modelo de verdade rodando na sua máquina**: busca lexical (BM25), embeddings reais, fusão das duas listas e uma resposta que cita os ids dos trechos. Depois mede tudo como se mede em produção: 41 perguntas, uma nota por pergunta, intervalo de confiança e o resultado por tipo de pergunta.

É a prática das aulas [Busca vetorial e híbrida](/trilhas/ai-engineering/aulas/busca-vetorial-e-hibrida), [Busca lexical e BM25](/trilhas/ai-engineering/aulas/busca-lexical-bm25) e [Gerar com evidência](/trilhas/ai-engineering/aulas/gerar-com-evidencia), sem o modelo roteirizado: aqui o embedding erra a paráfrase, o BM25 erra o sinônimo e o modelo de chat tenta responder o que não deveria.

## O que construir

No `solucao.py` do seu workspace o modelo `Resposta` já está pronto. Implemente a classe `Rag`:

```python
class Rag:
    def __init__(self, corpus: list[dict], embedder) -> None
    def buscar(self, pergunta: str, k: int = 5) -> list[str]
    def responder(self, modelo: ChatModel, pergunta: str) -> Resposta
```

- `corpus` é o resultado de `pwai.data.corpus_politicas()` (campos `id`, `title`, `section`, `text`, `date`). `embedder.embed(list[str])` devolve uma matriz `numpy` `(n, dim)` com os embeddings do modelo configurado (`embeddinggemma` por padrão).
- No `__init__`, monte os dois índices: o lexical (BM25 próprio, com a biblioteca padrão) e o vetorial (embeddings dos 42 trechos, calculados **uma vez**).
- `buscar` devolve os ids dos `k` melhores trechos, do melhor para o pior, fundindo a lista lexical e a vetorial por posição (RRF). Não some scores de escalas diferentes.
- `responder` usa `buscar`, monta um contexto em que cada trecho aparece com o seu id, chama `modelo.chat(...)` com `format=Resposta.model_json_schema()` e `temperature=0`, e devolve uma `Resposta`:

| Campo | Regra |
|---|---|
| `sabe` | `true` só se os trechos trazem o que a pergunta pede. Assunto que a política não cobre, ainda que parecido com um que ela cobre, é `false` |
| `resposta` | texto curto com os dados dos trechos (números, prazos, condições). Com `sabe=false`, diz que não encontrou |
| `citacoes` | ids dos trechos que sustentam a resposta; vazia quando `sabe=false` |

Uma resposta com `sabe=true` cuja citação não existe, ou que não cita nada, **não pode chegar ao usuário**: verifique depois de gerar e trate (um reparo limitado, ou "não sei").

## Como é avaliado

São 41 perguntas em `casos.jsonl`, em seis fatias: `direta` (as palavras da pergunta estão no trecho), `parafrase` (quase nenhuma palavra em comum), `termo_exato` (sigla, valor ou id que a busca por significado confunde), `multi_trecho` (a resposta precisa de dois trechos), `sem_resposta` (assunto fora do corpus) e `quase_resposta` (assunto parecido com um que o corpus cobre, mas sem a informação pedida).

**Perguntas com resposta**: a nota é a média de três componentes, todos **determinísticos** (não há juiz LLM):

| Componente | Como é calculado |
|---|---|
| recuperação (recall@5) | fração dos trechos de referência que aparecem nos 5 primeiros de `buscar` |
| resposta | fração dos fatos-chave esperados (número, prazo, quem aprova) que aparecem no texto da resposta, ignorando acento, caixa e pontos de milhar |
| sustentação | `0` se alguma citação não existe no corpus ou se não há citação; senão, a fração dos fatos-chave que aparecem **no texto dos trechos citados**. Resposta certa citando o trecho errado perde ponto |

**Perguntas sem resposta**: `1` se `sabe=false`, `0` se o sistema respondeu.

A nota do laboratório é a média das 41, com intervalo de confiança de 95% por bootstrap e o resultado por fatia. **Concluído** quando a nota alcança a nota mínima do laboratório (calibrada com o modelo padrão).

Limites da métrica, para você não se enganar: ela confere os fatos-chave, não a redação; uma resposta com os fatos certos e uma frase inventada a mais passa. E não vê se os dois números estão **no lugar certo** (R$ 100 e R$ 180 trocados passam). É por isso que os fatos esperados são poucos e específicos, e que a revisão dos casos que falharam, a olho, continua sendo parte do trabalho.

## Como rodar

Pré-requisitos: o Python do projeto (`npm run runner:python`) e o Ollama com um modelo de chat e o de embeddings baixados (`ollama pull qwen3.5:4b-q4_K_M` e `ollama pull embeddinggemma`; veja o `.env.example`).

```bash
# 1. copia o esqueleto para labs-workspace/rag-politicas/
npm run lab -- rag-politicas

# 2. teste à mão nas 12 perguntas de ajuste (ajuste.jsonl, que não são as do avaliador)
npm run lab -- rag-politicas --rodar experimentar.py

# 3. avalie nas 41 perguntas e grave o resultado
npm run lab:avaliar -- rag-politicas
```

Se o Ollama estiver parado ou faltar um modelo, o comando explica o que fazer e não grava nada.

## O que observar

1. **Cada busca sozinha.** Calcule o recall@5 só com BM25 e só com embeddings, por fatia. Você deve ver o lexical perder a `parafrase` e o vetorial perder parte do `termo_exato`; a fusão é o que cobre os dois. Se na sua máquina não for assim, descubra por quê.
2. **O formato do embedding.** O `embeddinggemma` foi treinado com prefixos de tarefa (`task: search result | query: ...` para a pergunta e `title: ... | text: ...` para o documento). Compare o recall com e sem eles.
3. **O que entra no índice lexical.** O id do trecho (`POL-021`) está no texto indexado? Sem isso, "o que diz a POL-021?" não acha nada.
4. **A fatia `quase_resposta`.** É onde o modelo de chat mais erra: o contexto traz um trecho do mesmo tema e o modelo completa com o que "parece" a resposta. Teste instruções diferentes, e teste o que muda se você passar menos trechos.
5. **Recusar demais.** Perguntas boas recusadas custam tanto quanto perguntas ruins respondidas. Olhe `sabe=false` nas perguntas com resposta.
6. **O intervalo.** Com 41 perguntas, mudança de 0,02 na nota é ruído. Rode de novo antes de comemorar.

## Onde o modelo de 4B ainda falha

A referência foi calibrada com `qwen3.5:4b-q4_K_M` e `embeddinggemma`. Mesmo com a busca certa, o modelo de chat tem limites que você vai ver nos seus resultados:

- **Perguntas quase respondidas.** Quando o contexto traz um trecho do mesmo tema (a diária de hospedagem, a aprovação de reembolso), ele às vezes completa a resposta com o que parece certo em vez de dizer que não consta. É o erro mais caro, porque vem com citação de um trecho real.
- **Recusa em excesso na paráfrase.** Em parte das perguntas escritas com outras palavras, o trecho certo chega ao contexto e o modelo ainda assim responde `sabe=false`.
- **Resposta incompleta.** Ele acerta o essencial e omite o segundo dado ("é anônimo" sem dizer "24 horas"), o que a métrica de fatos-chave pega.
- **Paráfrase fraca na busca lexical.** O BM25 quase não acha o trecho quando a pergunta não divide palavras com ele; quem salva é o vetorial. Já o vetorial, sozinho, perde parte do `termo_exato`.

Nada disso é defeito do avaliador: são os limites do modelo pequeno, e a nota mínima do laboratório deixa folga para eles.

## Como evoluir

- Calibre um **limiar de similaridade** (com as perguntas de ajuste ampliadas por você) abaixo do qual `responder` devolve "não sei" sem chamar o modelo, e meça o que ele pega e o que ele atrapalha.
- Acrescente um reranker simples (o próprio modelo de chat dando uma nota de 0 a 3 por trecho candidato) e compare custo e qualidade.
- Exija na citação o trecho literal (`[POL-035 "até R$ 500..."]`) e verifique por substring, como na aula.
- Escreva 10 perguntas novas, difíceis para o seu sistema, e acrescente ao `ajuste.jsonl`.
