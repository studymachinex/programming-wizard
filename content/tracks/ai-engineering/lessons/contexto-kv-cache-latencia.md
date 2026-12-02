> **Em uma frase:** a resposta de um LLM tem duas fases, o prefill (lê o prompt inteiro de uma vez) e o decode (gera um token por vez), e a memória que guarda o que já foi lido, o KV cache, cresce com o contexto e com o número de usuários simultâneos, o que define latência, capacidade e custo.

## O problema

Um assistente interno responde em 1,5 segundo quando o prompt tem 500 tokens e em 12 segundos quando alguém cola um documento de 60 mil. O mesmo servidor aguenta 40 conversas ao mesmo tempo com contexto curto e cai com 6 em contexto longo, sem que a GPU esteja "ocupada" em cálculo. Para explicar os dois fenômenos você precisa saber o que o modelo faz entre receber o prompt e escrever a última palavra, e onde a memória vai. Isso importa para quem estima latência, dimensiona hardware ou decide se vale a pena mandar o documento inteiro.

## Como funciona

### Prefill e decode

Um modelo de linguagem é **autorregressivo**: gera um token, anexa ao contexto e gera o seguinte. Isso se divide em duas fases com perfis opostos:

| Fase | O que faz | Limitada por | Cresce com |
|---|---|---|---|
| **Prefill** | Processa todo o prompt de uma vez, em paralelo | Capacidade de cálculo | Tamanho do prompt |
| **Decode** | Gera 1 token por passo, cada um dependendo do anterior | Largura de banda da memória | Tamanho da resposta |

Daí duas métricas distintas que o usuário sente. O **TTFT** (*time to first token*) é o tempo até a primeira palavra aparecer: rede + prefill + um passo de decode. A **velocidade de geração** (tokens por segundo) é o que determina o resto. Prompt de 20 mil tokens e resposta de 20 é dominado pelo prefill; prompt curto e resposta de 800 tokens, pelo decode.

### KV cache: lembrar sem recalcular

Para gerar o token `n + 1` a atenção precisa das chaves e dos valores (K e V, da aula anterior) de **todos** os `n` tokens anteriores. Recalculá-los a cada passo seria um desperdício quadrático, então o servidor os guarda em memória: o **KV cache**. O custo por token é fixo para um dado modelo:

```
bytes por token = 2 (K e V) x camadas x kv_heads x dim_head x bytes por número
```

O prefill é, em essência, o preenchimento desse cache; o decode acrescenta uma entrada por passo. Veja a conta para um modelo de 8 bilhões de parâmetros com 32 camadas, 8 cabeças de KV e dimensão 128 por cabeça (valores do exemplo, numa configuração plausível):

```python
camadas, kv_heads, dim_head, bytes_por_numero = 32, 8, 128, 2     # fp16
por_token = 2 * camadas * kv_heads * dim_head * bytes_por_numero
print(por_token, "bytes por token")                                # 131072

for contexto in (4_096, 32_768, 128_000):
    gb = por_token * contexto / 1e9
    print(f"{contexto:>7} tokens -> {gb:6.2f} GB por conversa")

usuarios = 8
print("8 conversas de 32k:", round(por_token * 32_768 * usuarios / 1e9, 1), "GB")   # 34.4 GB
```

Em contexto de 128 mil tokens, **uma** conversa ocupa cerca de 16,8 GB só de cache, mais do que os pesos do modelo quantizado. O cache é linear no contexto e linear no número de conversas simultâneas, e é isso que limita quantos usuários o servidor aguenta.

### Um modelo simples de latência

Com a velocidade de prefill e de decode do seu modelo e hardware você estima o tempo de uma chamada (os números abaixo são do exemplo, não de um modelo real):

```python
def latencia(prompt, saida, prefill_tps=4000, decode_tps=50, rede_ms=80, em_cache=0):
    prefill_ms = (prompt - em_cache) / prefill_tps * 1000
    passo_ms = 1000 / decode_tps
    ttft = rede_ms + prefill_ms + passo_ms
    total = ttft + (saida - 1) * passo_ms
    return round(ttft), round(total)


print(latencia(2_000, 200))                    # (600, 4580)
print(latencia(20_000, 200))                   # prompt 10x maior: o TTFT explode
print(latencia(20_000, 200, em_cache=19_000))  # (350, 4330): com cache de prompt, volta ao normal
```

O **cache de prompt** (*prompt caching*) dos provedores aproveita o fato de que o prefixo igual de duas requisições gera o mesmo KV cache: ele é guardado e o prefill daquele trecho é pulado. O TTFT despenca e o preço da parte reaproveitada cai. A regra de design: coloque o conteúdo **estável** (instruções, documentos) no início e o **variável** (a pergunta) no fim.

## Na prática

Três decisões diretas. **Streaming:** como o decode demora, entregue os tokens à interface conforme saem; o TTFT, que é o que o usuário percebe, é o número a otimizar. **Tamanho da saída:** limitar `max_tokens` corta o pior caso de latência e custo de forma previsível. **Contexto:** mandar o documento inteiro "porque cabe" tem custo de prefill, de memória (menos conversas simultâneas) e de qualidade (a informação no meio é usada pior). Selecionar os trechos relevantes costuma ser mais rápido, mais barato e igual ou melhor.

O detalhe de produção: o cache de prompt só reaproveita um **prefixo idêntico**. Um timestamp, um id de requisição ou a lista de ferramentas numa ordem diferente no início do prompt invalida o cache inteiro, e a conta sobe sem nenhum erro aparecer. Meça a taxa de acerto do cache (os provedores devolvem quantos tokens foram lidos do cache) e trate uma queda brusca como incidente.

## Armadilhas comuns

- **Olhar só a latência total.** O TTFT e o tempo de geração têm causas e soluções diferentes.
- **Dimensionar memória só pelo tamanho dos pesos.** O KV cache de várias conversas longas pode ser maior que eles.
- **Prompt com conteúdo variável no começo.** Quebra o reaproveitamento do prefixo.
- **Não limitar `max_tokens`.** Uma resposta que "foge" a 4 mil tokens custa e demora muito mais que o esperado.
- **Medir latência com um único exemplo.** Use percentis (p50, p95) sobre muitas requisições.

## Checklist de domínio

- [ ] Você descreve prefill e decode e diz qual domina em cada tipo de requisição
- [ ] Você calcula TTFT e tempo total a partir das velocidades de prefill e decode
- [ ] Você calcula o KV cache de um modelo por contexto e por número de conversas
- [ ] Você explica por que o cache de prompt exige prefixo idêntico e como estruturar o prompt
- [ ] Você sabe por que contexto mais longo reduz a capacidade do servidor

## Para ir além

- [Kwon et al., 2023: PagedAttention e o vLLM](https://arxiv.org/abs/2309.06180)
- [Dao et al., 2022: FlashAttention](https://arxiv.org/abs/2205.14135)
- [Documentação de prompt caching da Anthropic](https://docs.anthropic.com/en/docs/build-with-claude/prompt-caching)
- [Guia de prompt caching da OpenAI](https://platform.openai.com/docs/guides/prompt-caching)
