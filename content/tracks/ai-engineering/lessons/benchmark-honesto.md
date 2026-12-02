> **Em uma frase:** um benchmark honesto de modelo local descarta o aquecimento, repete a medição, resume com mediana e percentil, mostra a incerteza com um intervalo e **mede a qualidade na mesma tarefa**, porque "o Q4 é mais rápido" só vale se você sabe quanto ele custou em acerto.

## O problema

Alguém posta "Q4 gera 52 tokens por segundo, Q8 gera 31, use Q4". Foi uma execução, na primeira chamada, com o navegador aberto, e ninguém mediu se o Q4 errou mais. Em entrevista (e em produção) a pergunta é sempre a mesma: **como você sabe?** Esta aula é o protocolo que responde.

## Como funciona

### O que medir

| Métrica | O que é | Onde sai no Ollama |
|---|---|---|
| **TTFT** | Tempo até o primeiro token | Medido no cliente (primeiro pedaço do stream) |
| **Prefill** (tok/s) | Velocidade de ler o prompt | `prompt_eval_count / prompt_eval_duration` |
| **Decode** (tok/s) | Velocidade de gerar | `eval_count / eval_duration` |
| **Carga** | Tempo para pôr o modelo na memória | `load_duration` (nanossegundos) |

Para comparar variantes, **controle** o que não é o objeto do teste: mesmo prompt, mesma `seed`, `temperature` 0, o mesmo tamanho de saída (limite com `num_predict`) e o mesmo contexto. O tamanho do contexto muda a velocidade (o KV cache cresce), então reporte-o junto. Confira com `ollama ps` que as duas variantes ficaram inteiras na GPU: uma delas com offload parcial invalida a comparação.

### Os três ruídos

1. **Aquecimento.** A primeira chamada paga o carregamento (`load_duration`) e preenche caches. O modelo também é descarregado após o tempo ocioso de `keep_alive` e recarregado depois: rodadas com `load_duration` alto no meio da série não representam o regime.
2. **Variância.** Térmica (um notebook reduz o clock quando esquenta), outros processos, estado dos caches. Resuma com **mediana** (robusta a uma rodada ruim) e **p95** para a cauda.
3. **Incerteza.** Com poucas rodadas, a diferença pode ser acaso. Um **intervalo de confiança por bootstrap** (reamostrar as rodadas com reposição e olhar a faixa central das medianas) mostra a incerteza sem supor uma distribuição. Dados simulados, só para ilustrar:

```python
import numpy as np

rng = np.random.default_rng(7)
# Dados SIMULADOS (não são medições): 1 rodada fria + 11 no regime, ~40 tok/s com ruído
tps = np.concatenate([[9.0], rng.normal(40, 2.5, 11)])

regime = tps[1:]                       # descarta o aquecimento
mediana = np.median(regime)
boot = [np.median(rng.choice(regime, size=len(regime))) for _ in range(2000)]
lo, hi = np.percentile(boot, [2.5, 97.5])

print(f"média de tudo:  {tps.mean():.1f} tok/s  (puxada pela rodada fria)")
print(f"mediana útil:   {mediana:.1f} tok/s, IC 95% [{lo:.1f}, {hi:.1f}]")
# saída (executada): média de tudo 37.1; mediana útil 39.3, IC 95% [38.4, 40.7]
```

### Qualidade: o outro eixo

Velocidade sem qualidade é meia resposta. Rode as **duas variantes nos mesmos casos** da sua tarefa (a mesma suíte de avaliação da trilha) e compare de forma **pareada**. Para a acurácia de cada uma use o intervalo de Wilson, em que `p` é a proporção de acertos, `n` o número de casos e `z` = 1,96 para 95%: centro = `(p + z²/2n) / (1 + z²/n)` e meia-largura = `z * raiz(p(1-p)/n + z²/4n²) / (1 + z²/n)`. Para a diferença, o teste de sinal exato olha só os casos em que **um acertou e o outro errou**:

```python
import math


def wilson(acertos, n, z=1.96):
    p = acertos / n
    centro = (p + z * z / (2 * n)) / (1 + z * z / n)
    meia = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / (1 + z * z / n)
    return centro - meia, centro + meia


def sinal_exato(so_a, so_b):
    m, k = so_a + so_b, min(so_a, so_b)
    return min(1.0, 2 * sum(math.comb(m, i) for i in range(k + 1)) / 2**m)


# Mesmos 100 casos nas duas variantes (contagens HIPOTÉTICAS)
ambos, so_q8, so_q4, nenhum = 78, 6, 3, 13
n = ambos + so_q8 + so_q4 + nenhum
q8, q4 = ambos + so_q8, ambos + so_q4
print(f"Q8: {q8}% IC {wilson(q8, n)[0]:.2f}-{wilson(q8, n)[1]:.2f}")
print(f"Q4: {q4}% IC {wilson(q4, n)[0]:.2f}-{wilson(q4, n)[1]:.2f}")
print(f"p-valor pareado (teste de sinal): {sinal_exato(so_q8, so_q4):.2f}")
# saída (executada): Q8 84% IC 0.76-0.90; Q4 81% IC 0.72-0.87; p-valor 0.51
```

Três pontos de diferença em 100 casos **não são distinguíveis do acaso** (`p` = 0,51). A conclusão honesta não é "Q4 é igual" e sim "com esta amostra não dá para afirmar; aumente os casos ou olhe as fatias onde a quantização machuca (código, JSON, contexto longo)".

## Na prática

Um relatório defensável traz: hardware e versão do servidor, modelo e quantização, contexto e `num_predict`, número de rodadas e quantas foram descartadas, mediana e p95 com IC, e a qualidade com IC. O detalhe de produção: **sob concorrência a latência muda de natureza**. O p95 de um pedido isolado não diz nada sobre o p95 com 4 usuários na fila (a fila do servidor é onde o tempo se perde), então meça também com a carga que você espera. O laboratório `benchmark-quantizacao`, no fim do módulo, é exatamente esse relatório com o seu hardware.

## Armadilhas comuns

- **Média com a rodada fria.** O exemplo acima mostra 37,1 contra 39,3.
- **Um número sem intervalo.** "52 contra 31" com 3 rodadas pode ser ruído.
- **Comparar com saídas de tamanhos diferentes.** Um modelo que responde mais curto parece mais rápido em tempo total.
- **Medir velocidade e ignorar qualidade** (ou o inverso).
- **Rodar com o notebook esquentando.** Cheque se o tok/s cai ao longo da série.

## Perguntas de entrevista

**Como você faria um benchmark confiável de dois modelos locais?** Mesmo prompt, seed, contexto e tamanho de saída; descartar aquecimento e recargas; várias rodadas; mediana, p95 e IC; qualidade nos mesmos casos com teste pareado.

**Por que mediana e não média?** Uma rodada ruim (fria, térmica) puxa a média; a mediana resiste.

**Q4 é "melhor" que Q8?** Mais rápido e menor, sim; "melhor" depende da perda de qualidade na tarefa, medida com intervalo.

**Por que o TTFT é separado do tok/s?** TTFT depende do prefill (tamanho do prompt); tok/s, do decode. O usuário sente os dois de modo diferente.

**O que muda sob concorrência?** O tempo de fila entra na latência; meça com a carga esperada.

## Checklist de domínio

- [ ] Você calcula prefill, decode e carga a partir dos campos do Ollama
- [ ] Você descarta aquecimento e recargas antes de resumir
- [ ] Você reporta mediana, p95 e um intervalo, não um número solto
- [ ] Você compara qualidade de forma pareada e interpreta o p-valor

## Para ir além

- [Ollama: API de chat (campos de duração e contagem)](https://docs.ollama.com/api/chat)
- [Ollama: perguntas frequentes (keep_alive, coluna PROCESSOR)](https://docs.ollama.com/faq)
- [Dettmers et al., 2022: LLM.int8()](https://arxiv.org/abs/2208.07339)
- [Dettmers et al., 2023: QLoRA](https://arxiv.org/abs/2305.14314)
