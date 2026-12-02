> **Em uma frase:** para rodar um modelo local você precisa de memória para os pesos e para o KV cache, e a velocidade de geração é limitada principalmente pela **largura de banda** dessa memória; se o modelo não cabe na VRAM, parte dele vai para a RAM e cada token fica várias vezes mais lento.

## O problema

Você baixa um modelo de 14 bilhões de parâmetros, a GPU tem 8 GB e ele "roda"... a 3 tokens por segundo. Outro modelo, menor, voa. Quem não sabe onde o gargalo está tenta trocar de quantização ao acaso. O que decide é a **hierarquia de memória** e uma conta de uma linha.

## Como funciona

| Recurso | Papel | Limita |
|---|---|---|
| **VRAM** (memória da GPU) | Guarda pesos e KV cache perto de milhares de núcleos | Tamanho máximo do modelo e do contexto na GPU |
| **RAM** (memória do sistema) | Segura o que não coube na VRAM | Modelos grandes, porém lentos |
| **CPU** | Calcula as camadas que ficaram na RAM | Velocidade das camadas "descarregadas" |

Na aula sobre latência você viu as duas fases da resposta. O **prefill** (ler o prompt) é limitado por cálculo. O **decode** (gerar um token por vez) é limitado por **banda de memória**: para cada token, o hardware lê os pesos inteiros (mais o KV cache). Isso dá um teto simples:

```
teto de tokens por segundo = banda de memória (GB/s) / bytes lidos por token (GB)
```

`banda` é a velocidade de leitura da memória; `bytes lidos por token` é, aproximadamente, o tamanho dos pesos quantizados somado ao KV cache. Os valores abaixo são de exemplo, não medições de um equipamento específico:

```python
def teto_tps(bytes_por_token_gb, banda_gbs):
    """Teto do decode: cada token precisa ler os pesos (e o KV) uma vez da memória."""
    return banda_gbs / bytes_por_token_gb


# valores de exemplo, não medições: GPU a 200 GB/s, RAM a 40 GB/s
for nome, gb in [("8b q4", 4.5), ("8b q8", 8.5), ("14b q4", 7.9)]:
    print(f"{nome:>6}: {gb:4.1f} GB -> teto {teto_tps(gb, 200):5.1f} tok/s na GPU, {teto_tps(gb, 40):4.1f} tok/s na RAM")
# saída (executada):
#  8b q4:  4.5 GB -> teto  44.4 tok/s na GPU,  8.9 tok/s na RAM
#  8b q8:  8.5 GB -> teto  23.5 tok/s na GPU,  4.7 tok/s na RAM
# 14b q4:  7.9 GB -> teto  25.3 tok/s na GPU,  5.1 tok/s na RAM
```

Duas consequências diretas: quantizar mais **acelera**, porque há menos bytes por token, e o mesmo modelo é muito mais lento na RAM do que na VRAM. O teto não é uma previsão (o servidor perde tempo com outras coisas), mas ordena as opções bem.

### Offload parcial: o tempo soma, a velocidade não

Quando o modelo não cabe, runtimes como o llama.cpp e o Ollama deixam parte das camadas na GPU e o resto na CPU. O tempo por token é a **soma** do tempo de cada região, então a velocidade cai mais do que a fração "descarregada" sugere:

```python
def tps_com_offload(gb_total, fracao_gpu, banda_gpu=200, banda_cpu=40):
    """Cada token lê a parte da GPU na banda da GPU e o resto na banda da RAM."""
    tempo = gb_total * fracao_gpu / banda_gpu + gb_total * (1 - fracao_gpu) / banda_cpu
    return 1 / tempo


for fracao in (1.0, 0.9, 0.75, 0.5, 0.0):
    print(f"{fracao:4.0%} das camadas na GPU -> {tps_com_offload(9.0, fracao):5.1f} tok/s")
# saída (executada): 22.2, 15.9, 11.1, 7.4 e 4.4 tok/s
```

Mandar só 10% das camadas para a CPU já tira cerca de 28% da velocidade (22,2 para 15,9). O que importa é a proporção: o pedaço lento domina o tempo.

## Na prática

Decida nesta ordem. Primeiro, **os pesos cabem?** Pesos em GB = parâmetros (em bilhões) x bits efetivos / 8. Segundo, **o contexto cabe?** O KV cache cresce com o contexto e com o número de conversas simultâneas:

```python
def cabe(params_b, bits, kv_bytes_por_token, contexto, vram_gb, reserva_gb=1.0):
    pesos = params_b * bits / 8
    kv = kv_bytes_por_token * contexto / 1e9
    return pesos, kv, pesos + kv + reserva_gb <= vram_gb


# 8b em q4 (4,5 bits efetivos) com 131072 bytes de KV por token (exemplo)
for contexto in (4_096, 32_768, 131_072):
    pesos, kv, ok = cabe(8, 4.5, 131_072, contexto, vram_gb=8)
    print(f"contexto {contexto:>7}: pesos {pesos:.1f} GB + KV {kv:5.1f} GB -> {'cabe' if ok else 'NÃO cabe'} em 8 GB")
# saída (executada): cabe com 4.096; NÃO cabe com 32.768 (KV de 4,3 GB) nem com 131.072 (17,2 GB)
```

Terceiro, **a velocidade serve?** Use o teto acima como filtro e meça depois (próxima aula). Para conferir se o modelo ficou todo na GPU, `ollama ps` mostra na coluna `PROCESSOR` algo como `100% GPU`, ou uma divisão do tipo `48%/52% CPU/GPU` quando houve offload (a documentação do Ollama descreve essa coluna).

O detalhe que só aparece em uso real: **o contexto padrão do servidor é uma decisão que muda a conta**. A documentação atual do Ollama diz que o padrão depende da VRAM (4k de contexto abaixo de 24 GiB), enquanto a página do Modelfile ainda cita 2048 como padrão de `num_ctx`. Não confie em nenhum dos dois: defina o contexto explicitamente e confira o resultado com `ollama ps`. O laboratório `benchmark-quantizacao`, no fim do módulo, mede tudo isso no seu hardware.

## Armadilhas comuns

- **Olhar só o tamanho do arquivo do modelo.** O KV cache de um contexto longo pode passar os pesos.
- **Aceitar offload sem medir.** "Roda" não é "serve": a conta do offload parcial mostra a queda.
- **Comparar tokens por segundo entre máquinas.** Banda de memória, quantização e contexto mudam o número.
- **Esquecer a reserva.** Sistema gráfico, driver e fragmentação consomem VRAM além do modelo.

## Perguntas de entrevista

**Por que o decode é limitado por banda de memória e não por cálculo?** Cada token novo precisa ler todos os pesos (e o KV) para fazer poucas operações por byte lido; a GPU espera a memória.

**Um modelo de 8b em 4 bits cabe numa GPU de 8 GB?** Os pesos sim (cerca de 4,5 GB); a resposta final depende do contexto, do KV cache e da reserva. Mostro a conta.

**O que acontece se 25% das camadas ficam na CPU?** Roda, mas o tempo por token soma a parte lenta; a velocidade cai bem mais que 25%.

## Checklist de domínio

- [ ] Você estima pesos por parâmetros e bits efetivos
- [ ] Você calcula o KV cache para um contexto e conclui se cabe
- [ ] Você explica o teto de tokens por segundo pela banda de memória
- [ ] Você prevê o efeito do offload parcial e confere com `ollama ps`

## Para ir além

- [Ollama: perguntas frequentes (contexto, variáveis de ambiente, coluna PROCESSOR)](https://docs.ollama.com/faq)
- [Ollama: tamanho do contexto](https://docs.ollama.com/context-length)
- [llama.cpp: repositório do runtime de referência para modelos quantizados em GGUF](https://github.com/ggml-org/llama.cpp)
- [Dettmers et al., 2022: LLM.int8()](https://arxiv.org/abs/2208.07339)
