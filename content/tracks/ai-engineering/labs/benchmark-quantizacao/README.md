## O problema

Alguém posta "o Q4 gera mais tokens por segundo que o Q8, use Q4". Foi uma execução, na primeira chamada, e ninguém mediu se o Q4 erra mais. Aqui você mede **duas quantizações do mesmo modelo** (`qwen3.5:4b-q4_K_M` e `qwen3.5:4b-q8_0`) na **mesma tarefa**, na sua máquina, e escreve o relatório que sustenta (ou desmente) esse tipo de afirmação: TTFT, tokens por segundo com o aquecimento descartado, qualidade com intervalo, teste pareado e uma conclusão **coerente com os números que você mediu**. É a aula [Benchmark honesto](/trilhas/ai-engineering/aulas/benchmark-honesto) na prática.

## O que este laboratório avalia (e o que não)

O avaliador **não** quer saber se a sua máquina é rápida nem qual das duas variantes ganha: isso depende do hardware e não há resposta certa. Ele confere se o **relatório é honesto com os próprios dados**: se descartou o aquecimento, se os resumos e intervalos saem dos dados brutos, se as medidas existem de verdade e se a conclusão não contradiz os números. Por isso a nota é a mesma em qualquer máquina, e uma máquina lenta não perde ponto.

## Pré-requisitos

- O Python do projeto (`npm run runner:python`) e o Ollama com o modelo padrão, que é o Q4_K_M.
- A segunda variante, que o laboratório compara: `ollama pull qwen3.5:4b-q8_0` (cerca de 5 GB). O comando `npm run lab:avaliar` avisa e para, sem avaliar nada, se ela não estiver baixada.
- As duas variantes **não cabem juntas** numa GPU de 8 GB: o Ollama descarrega uma para carregar a outra. Meça uma variante de cada vez (o código de referência faz isso) e lembre que a primeira chamada depois da troca paga o carregamento. É exatamente o aquecimento que você vai descartar.

**Condições da máquina.** Notebook na bateria, ou carregando com a fonte fraca, limita a potência da GPU, e as duas variantes deixam de ser comparáveis se a condição mudar no meio da série (uma variante medida com a GPU livre, a outra limitada). Antes de medir, confira com `nvidia-smi --query-gpu=clocks.sm,power.draw,enforced.power.limit --format=csv,noheader` que o clock está alto e estável, e que nenhum outro programa usa a GPU. Se o clock cair durante a série, refaça.

## O que construir

No `solucao.py` do seu workspace a instrução de qualidade e a função `corrigir` já estão prontas. Implemente:

```python
def benchmark(modelos: dict[str, OllamaModel], tarefa: dict) -> dict
```

`modelos` tem as duas variantes, na ordem `a`, `b` do relatório. `tarefa` traz `prompt_velocidade`, `num_predict`, `aquecimento` (quantas rodadas descartar, 1), `rodadas` (quantas medir depois, 5) e `casos`, uma lista de `{id, pergunta, referencia}` com 30 problemas de matemática do dia a dia, de um a três passos, cuja resposta é um número.

Para cada variante:

1. **Velocidade.** Chame `modelo.stream(...)` com `max_tokens=num_predict`, `temperature=0` e `seed` fixa, `aquecimento + rodadas` vezes com o mesmo prompt. Consuma o stream e leia `modelo.ultima` (`ttft_s`, `tokens_por_s`, `completion_tokens`).
2. **Qualidade.** Para cada caso, `modelo.chat(...)` com a instrução do starter, `temperature=0` e a mesma `seed`; corrija a saída com `corrigir`.

Depois, compare as variantes de forma pareada e conclua.

## O formato do relatório

`benchmark` devolve um `dict` com esta forma (`a` e `b` são os nomes das variantes, as chaves de `modelos`):

```python
{
  "controle": {"prompt_velocidade": str, "num_predict": int, "temperature": 0, "seed": int, "num_ctx": int},
  "variantes": {
    a: {
      "velocidade": {
        "rodadas": [{"aquecimento": bool, "ttft_s": float, "tokens_por_s": float, "tokens": int}, ...],  # todas, na ordem
        "ttft_s":       {"mediana": float, "p95": float, "ic95": [lo, hi]},   # só rodadas sem aquecimento
        "tokens_por_s": {"mediana": float, "p95": float, "ic95": [lo, hi]},
      },
      "qualidade": {"casos": [{"id": str, "saida": str, "ok": bool}, ...], "acertos": int, "n": int, "taxa": float, "ic95": [lo, hi]},
    },
    b: { ... },
  },
  "comparacao": {"so_a": int, "so_b": int, "p_valor": float},
  "conclusao": {"mais_rapida": a | b | "indistinguivel", "melhor_qualidade": a | b | "indistinguivel",
                "recomendacao": a | b | "inconclusivo", "texto": str},
}
```

Definições (o avaliador recalcula tudo isto a partir dos dados brutos):

- **p95**: `numpy.percentile(valores, 95)` (interpolação linear). **Mediana**: `numpy.median`.
- **IC de 95% da velocidade**: bootstrap percentílico **da mediana**: 2000 reamostras com reposição das rodadas sem aquecimento, percentis 2,5 e 97,5. Qualquer semente serve; um intervalo que não seja esse (por exemplo média mais ou menos dois desvios) é reprovado.
- **IC da taxa de acerto**: intervalo de Wilson, 95%.
- **`so_a` / `so_b`**: casos em que só a variante `a` (ou só a `b`) acertou. **`p_valor`**: teste de sinal exato bilateral sobre esses dois números.
- **`mais_rapida`**: a variante de maior mediana de tokens/s **se os IC95 de tokens/s não se sobrepõem**; senão, `"indistinguivel"`.
- **`melhor_qualidade`**: a variante de maior taxa **se `p_valor < 0.05`**; senão, `"indistinguivel"`.
- **`recomendacao`**: se uma variante ganha em algo e não perde em nada (nem em velocidade nem em qualidade, pelas duas regras acima), recomendar a outra contradiz os números. Sem uma variante assim, qualquer escolha, ou `"inconclusivo"`, é aceita: a decisão passa a depender do requisito (latência, memória, qualidade), e o `texto` deve dizer isso.
- **`texto`**: pelo menos 80 caracteres, cita as duas variantes, o p-valor e o intervalo.

## Como é avaliado

São 12 verificações, cada uma com nota de 0 a 1 (nas duas variantes, quando for o caso), em cinco fatias:

| Fatia | Verificações |
|---|---|
| `estrutura` | todos os campos presentes; controles iguais nas duas variantes (mesmo prompt, `num_predict`, `temperature` 0, `seed`, e nenhuma rodada acima de `num_predict` tokens) |
| `aquecimento` | pelo menos 1 rodada descartada, no início, e pelo menos 5 válidas; mediana e p95 batem com os dados **sem** o aquecimento; cada rodada do relatório existe nas medidas que o cliente registrou (não dá para inventar) |
| `intervalos` | IC da velocidade é o bootstrap da mediana; taxa e IC de Wilson batem com a lista de casos |
| `qualidade` | cada `ok` bate com a correção do avaliador sobre a `saida` guardada, nos 30 casos; `so_a`, `so_b` e `p_valor` conferem |
| `conclusao` | `mais_rapida` e `melhor_qualidade` batem com as regras; recomendação coerente; texto completo |

A nota é a média das 12. **Concluído** quando alcança a nota mínima. O resultado da página mostra a nota e, em "casos que falharam", qual verificação perdeu ponto e por quê. Os números que você mediu ficam no seu terminal (veja `experimentar.py`); eles **não** entram no resultado gravado, que não compara máquinas.

Os 30 problemas de `casos.jsonl` são a tarefa de qualidade, não os itens da nota. A correção é determinística: vale o último número do texto da saída.

## Como rodar

```bash
# 1. baixe a segunda variante, se ainda não tiver
ollama pull qwen3.5:4b-q8_0

# 2. copia o esqueleto para labs-workspace/benchmark-quantizacao/
npm run lab -- benchmark-quantizacao

# 3. rode o seu benchmark em 6 problemas de treino e veja o painel (leva alguns minutos)
npm run lab -- benchmark-quantizacao --rodar experimentar.py

# 4. avalie o relatório completo (30 problemas) e grave o resultado
npm run lab:avaliar -- benchmark-quantizacao
```

## O que observar

1. **O aquecimento.** Imprima as rodadas brutas. A primeira de cada variante é muito diferente das outras? Calcule a mediana com e sem ela.
2. **TTFT e tokens/s não andam juntos.** O TTFT vem do prefill (ler o prompt); os tokens/s, do decode. Uma variante pode ganhar em um e empatar no outro.
3. **O intervalo manda.** Com 5 rodadas, o IC é largo e os intervalos das duas variantes podem se sobrepor. Aumente `rodadas` no seu código (o avaliador exige pelo menos 5) e veja o intervalo encolher.
4. **A qualidade com 30 casos.** Quantas discordâncias (`so_a + so_b`) o teste de sinal precisa para dar `p < 0,05`? Calcule à mão para 30 casos: é bem mais do que a intuição sugere. Um empate técnico não prova que as variantes são iguais, só que a amostra não distingue.
5. **A ordem das medições.** Meça a variante `b` antes da `a` e compare. Se mudar, algo além da quantização está mexendo (temperatura da GPU, caches).
6. **Onde a quantização machuca.** Compare a taxa por fatia (`um_passo`, `dois_passos`, `tres_passos`): a diferença, se existir, aparece nos problemas mais longos.

## Limites desta medição

- A nota confere **consistência**, não verdade: um relatório pode ser coerente e ainda assim vir de uma máquina em condição ruim (GPU limitada por energia, outro programa usando a GPU). O avaliador não vê isso; o `nvidia-smi` antes da série vê.
- Com 30 problemas e um modelo de 4B sem raciocínio, a taxa de acerto dos problemas de três passos é baixa nas duas variantes, e a diferença entre elas costuma ser pequena demais para o teste de sinal. Esperar `"indistinguivel"` em qualidade é normal, e a recomendação passa a depender de velocidade e memória.
- As medidas de velocidade de uma máquina compartilhada oscilam: se o intervalo for largo, aumente `rodadas`.

## Como evoluir

- Repita com um prompt de contexto longo e veja o TTFT crescer com o tamanho do prompt.
- Acrescente uma terceira variante (por exemplo `Q6_K`) e generalize a conclusão para três.
- Meça sob concorrência (3 pedidos ao mesmo tempo) e veja o p95 mudar de natureza.
- Reporte também o uso de memória da GPU (`ollama ps`) e some a tabela de tamanho em disco à decisão.
