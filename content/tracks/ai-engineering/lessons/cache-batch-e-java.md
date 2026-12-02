> **Em uma frase:** a chamada mais barata e mais rápida é a que você não faz, então cache exato, cache semântico (com cuidado) e processamento em lote são as três alavancas de custo; e o que você aprendeu aqui tem equivalente direto no Spring AI e no LangChain4j.

## O problema

Em produção muitas chamadas se repetem: a mesma pergunta frequente do suporte, o mesmo prompt de classificação rodando em milhares de itens, um pipeline reexecutado depois de um deploy. Cada repetição paga tokens e espera segundos. Ao mesmo tempo, nem toda chamada precisa de resposta imediata: relatório noturno, enriquecimento de catálogo e avaliação de regressão podem esperar horas e custar bem menos. Esta aula fecha o módulo com essas alavancas e com a ponte para o ecossistema Java.

## Como funciona

### Cache exato

A chave é um hash de **tudo que influencia a resposta**: nome do modelo, mensagens, ferramentas e parâmetros. Esquecer um item na chave devolve a resposta de outra configuração. Só faça cache de chamadas determinísticas (`temperature=0`): com temperatura alta, repetir a resposta "congela" uma variação que o chamador espera ver mudar.

```python
import hashlib
import json
from dataclasses import asdict

from pwai import Message, ScriptedModel


def chave(modelo: str, mensagens, **params) -> str:
    corpo = {"modelo": modelo, "mensagens": [asdict(m) for m in mensagens], "params": params}
    return hashlib.sha256(json.dumps(corpo, sort_keys=True, ensure_ascii=False).encode()).hexdigest()


cache = {}
modelo = ScriptedModel(["Sete dias corridos.", "não deveria ser lida"])


def perguntar(texto):
    msgs = [Message("user", texto)]
    k = chave("modelo-1", msgs, temperature=0)
    if k not in cache:
        cache[k] = modelo.chat(msgs, temperature=0).message.content
    return cache[k]


print(perguntar("Prazo de reembolso?"), "|", perguntar("Prazo de reembolso?"), "|", len(modelo.calls))
# Sete dias corridos. | Sete dias corridos. | 1
print(chave("modelo-1", [Message("user", "a")], temperature=0, max_tokens=5) == chave("modelo-1", [Message("user", "a")], max_tokens=5, temperature=0))
# True   (a ordem dos parâmetros não muda a chave)
```

Três cuidados: defina um **TTL** (resposta sobre política muda); **não cache erros**; e entregue uma cópia ao chamador, para que mutar a resposta não corrompa o cache. Um detalhe de custo que só aparece com a fatura: o cache do próprio provedor (*prompt caching*) é outra coisa, pois reaproveita o processamento de um **prefixo** idêntico do prompt e reduz o preço desses tokens, mas a chamada continua acontecendo e a resposta continua sendo gerada.

### Cache semântico, e por que é perigoso

O cache semântico compara o **embedding** da pergunta com os das já respondidas e reaproveita a resposta se a similaridade passar de um limiar. Acerta paráfrases, e é exatamente aí que mora o risco: *similar não é igual*. Com os embeddings simulados da `pwai`:

```python
from pwai import HashEmbedder, cosine

emb = HashEmbedder()
base = "Qual o prazo de reembolso de uma compra?"
for outra in [
    "Qual o prazo de reembolso de uma compra online?",
    "Qual o prazo de entrega de uma compra?",
    "Como redefinir minha senha?",
]:
    print(round(cosine(emb.embed(base), emb.embed(outra)), 2), outra)
# 0.94 Qual o prazo de reembolso de uma compra online?
# 0.87 Qual o prazo de entrega de uma compra?
# 0.08 Como redefinir minha senha?
```

A pergunta sobre **entrega** tem 0,87 de similaridade com a sobre **reembolso**. Com limiar 0,8 ela receberia a resposta de reembolso, com a mesma confiança de uma resposta certa. Os embeddings reais são melhores que esse simulado, mas o fenômeno é o mesmo: perguntas que diferem num número, numa negação ou num nome próprio ficam coladas. Controles de produção: limiar alto calibrado com perguntas reais; guarda extra (os números e entidades das duas perguntas precisam coincidir); **escopo** por cliente ou tenant, para a resposta de um nunca vazar para outro; e medição do falso acerto num conjunto rotulado antes de ligar em produção. No exercício você implementa os três controles.

### Batch: troque latência por custo

APIs de lote (existem nos principais provedores) aceitam milhares de requisições de uma vez, processam em horas e cobram menos, na casa de metade do preço (confira a tabela vigente). O padrão é sempre o mesmo: cada item recebe um **`custom_id`**, você envia o lote, e depois cruza os resultados pelo id, porque a ordem de retorno não é garantida e itens individuais podem falhar.

```python
from pwai import Message, ScriptedModel

itens = {"t1": "Pedido não chegou", "t2": "Cobrança duplicada", "t3": "App fecha ao abrir"}
modelo = ScriptedModel(["logistica", "cobranca", "bug"])

resultados, falhas = {}, {}
for custom_id, texto in itens.items():            # num provedor real: um único envio de lote
    try:
        resultados[custom_id] = modelo.chat([Message("user", texto)], temperature=0).message.content
    except Exception as erro:                       # item que falha não derruba o lote
        falhas[custom_id] = str(erro)
print(resultados, falhas)
# {'t1': 'logistica', 't2': 'cobranca', 't3': 'bug'} {}
```

Reprocesse só os ids que falharam, em um novo lote. Use batch para o que pode esperar; chat interativo continua na API normal.

## Na prática: o mesmo em Java

Se você vem de Spring ou de bibliotecas Java, o mapa é este. Os nomes mudam entre versões dos projetos, então confirme na documentação da versão que você usa.

| Conceito | Python (esta trilha) | Spring AI | LangChain4j |
|---|---|---|---|
| Chamada com papéis | `Message` + `modelo.chat()` | `ChatClient` com `.prompt().system().user().call()` | `ChatModel` ou interface de AI Service |
| Saída estruturada | pydantic + `model_validate_json` | `.entity(Classe.class)` | método de AI Service que devolve um POJO |
| Streaming | iterador de deltas | `.stream().content()` (`Flux`) | modelo de streaming e `TokenStream` |
| Histórico | lista que você reenvia | `ChatMemory` com advisor | `ChatMemory` (janela de mensagens) |
| Retry e timeout | sua função ou decorator | configuração de retry do starter | opções do builder do modelo |

Cache, fallback entre modelos e circuit breaker **não** vêm prontos como conceito de produto nessas bibliotecas: você os põe em volta, com Spring Cache, Resilience4j e o que já usa. A lição é portável: o que muda é a sintaxe; o contrato de uma chamada, o custo por token e os modos de falha são os mesmos.

## Armadilhas comuns

- **Chave de cache incompleta.** Falta parâmetro ou nome de modelo e vem resposta de outra configuração.
- **Limiar semântico escolhido no olho.** Calibre com pares reais de perguntas parecidas mas diferentes.
- **Cache sem escopo.** Resposta com dados de um cliente servida a outro é vazamento de dados.
- **Batch sem `custom_id`.** Você não consegue cruzar nem reprocessar os itens com falha.
- **Cachear o que depende do momento.** Preço, estoque, data: TTL curto ou nenhum.

## Checklist de domínio

- [ ] Você monta uma chave de cache exato e justifica cada componente
- [ ] Você explica o falso acerto do cache semântico e três controles contra ele
- [ ] Você sabe quando usar batch e como reprocessar falhas
- [ ] Você mapeia chamada, saída estruturada, streaming e memória para o equivalente em Java

## Para ir além

- [Spring AI: documentação de referência](https://docs.spring.io/spring-ai/reference/)
- [LangChain4j: documentação](https://docs.langchain4j.dev/)
- [Anthropic: processamento em lote de mensagens](https://docs.anthropic.com/en/docs/build-with-claude/batch-processing)
- [OpenAI: Batch API](https://platform.openai.com/docs/guides/batch)
