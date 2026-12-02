> **Em uma frase:** LoRA congela o modelo e treina duas matrizes pequenas cuja multiplicação aproxima a atualização completa, e QLoRA faz o mesmo sobre uma base guardada em 4 bits, trocando um ajuste que pedia um cluster por um que cabe numa GPU de consumo.

## O problema

Ajustar todos os pesos de um modelo de 8 bilhões de parâmetros com o otimizador Adam exige, na contabilidade comum de precisão mista, cerca de **16 bytes por parâmetro** (2 do peso, 2 do gradiente e 12 dos estados do otimizador e da cópia em 32 bits, conforme a análise do paper ZeRO): mais de 120 GB. Não cabe em lugar nenhum perto de você. LoRA e QLoRA existem para esse gargalo.

## Como funciona

### LoRA: baixo posto

Uma camada linear aplica `y = W x`, com `W` de formato `d_out x d_in`. O ajuste completo aprende uma atualização `ΔW` do mesmo tamanho. A hipótese do LoRA (Hu et al., 2021) é que a atualização útil tem **posto baixo**: ela cabe no produto de duas matrizes finas. Congela-se `W` e treina-se

```
y = W x + (alpha / r) * B (A x)
```

onde `A` tem formato `r x d_in`, `B` tem `d_out x r`, `r` é o **rank** (pequeno: 8, 16, 64) e `alpha / r` é um fator de escala fixo. `B` começa em zero, então o modelo ajustado **começa idêntico ao base**. Por matriz, os parâmetros treináveis caem de `d_in * d_out` para `r * (d_in + d_out)`. O paper relata, no GPT-3 de 175 bilhões de parâmetros, redução de 10.000 vezes nos parâmetros treináveis e de 3 vezes na memória de GPU em relação ao ajuste completo com Adam.

```python
camadas, hidden, kv, ffn = 32, 4096, 1024, 14336          # arquitetura de exemplo (~8 bilhões de parâmetros)
r = 16
por_camada = (
    r * (hidden + hidden)      # q_proj
    + r * (hidden + kv)        # k_proj
    + r * (hidden + kv)        # v_proj
    + r * (hidden + hidden)    # o_proj
    + 3 * r * (hidden + ffn)   # gate, up e down
)
lora = camadas * por_camada
base = 8_029_995_008
print(f"LoRA r={r} em todos os módulos lineares: {lora:,} parâmetros ({lora / base:.2%} da base)")

# Ajuste completo com Adam em precisão mista: 2 (peso) + 2 (gradiente) + 12 (estados e cópia fp32) = 16 bytes/parâmetro
print(f"ajuste completo: {base * 16 / 1e9:.0f} GB de estado | QLoRA: pesos 4-bit {base * 4.5 / 8 / 1e9:.1f} GB "
      f"+ adaptadores/gradiente/Adam {lora * (2 + 2 + 8) / 1e9:.2f} GB")
# saída (executada): 41.943.040 parâmetros (0,52% da base); 128 GB contra 4,5 GB + 0,50 GB
```

No PEFT (a biblioteca da Hugging Face), os controles são `r`, `lora_alpha` (a escala é `lora_alpha / r`), `target_modules` (quais camadas ganham adaptador; `"all-linear"` adapta todas as lineares, como no QLoRA) e `lora_dropout`. Os padrões documentados são `r=8` e `lora_alpha=8`; não os trate como receita, e ajuste olhando a avaliação.

Na hora de servir, o adaptador pode ser **fundido** nos pesos: o custo de inferência volta ao do modelo base. A equivalência é exata:

```python
import numpy as np

rng = np.random.default_rng(0)
d_out, d_in, r, escala = 6, 8, 2, 2.0
W = rng.normal(size=(d_out, d_in))
A = rng.normal(size=(r, d_in))
B = rng.normal(size=(d_out, r))
x = rng.normal(size=d_in)

separado = W @ x + escala * (B @ (A @ x))      # base + caminho do adaptador (treino)
fundido = (W + escala * (B @ A)) @ x           # adaptador fundido nos pesos (serving)
print("iguais depois de fundir:", np.allclose(separado, fundido))
print("posto de B@A:", np.linalg.matrix_rank(B @ A), "| parâmetros:", A.size + B.size, "contra", W.size)
# saída (executada): True; posto 2; 28 parâmetros contra 48
```

### QLoRA: a base em 4 bits

O QLoRA (Dettmers et al., 2023) treina os adaptadores LoRA sobre uma base **congelada e quantizada em 4 bits**, com três ideias: um tipo de dado de 4 bits (NormalFloat), a quantização das próprias constantes de quantização (*double quantization*) e otimizadores paginados para absorver picos de memória. O resumo do paper: ajustar um modelo de 65 bilhões de parâmetros numa única GPU de 48 GB sem perder o desempenho do ajuste em 16 bits. Os gradientes atravessam a base quantizada até os adaptadores, que ficam em precisão maior.

## Na prática

Para estimar se o treino cabe, some pesos 4-bit, adaptadores, gradientes, estados do otimizador, **ativações** (crescem com batch e contexto; *gradient checkpointing* troca memória por recálculo) e os **logits** (batch x contexto x vocabulário, em 32 bits, que com vocabulário grande pesam muito). O exercício de memória desta aula faz essa conta. O detalhe de quem treinou de verdade: a memória que estoura raramente é a dos pesos, e sim a de ativações e logits com batch e contexto grandes, então o primeiro ajuste é reduzir o batch e compensar com acumulação de gradiente. Para servir no Ollama, a documentação de importação aceita um modelo em GGUF ou Safetensors via `FROM` e avisa que não quantiza GGUF na importação: quantize antes. O laboratório `qlora-tarefa-estreita`, no fim do módulo, percorre o ciclo (opcional, pede GPU).

## Armadilhas comuns

- **Subir o rank achando que "mais é melhor".** Mais parâmetros, mais risco de overfitting; avalie.
- **Adaptar só `q` e `v` por hábito.** Vale comparar com todas as lineares.
- **Esquecer que o adaptador pertence a uma base específica.** Trocar a versão da base invalida o adaptador.
- **Estimar memória só pelos pesos.**
- **Quantizar a base e não reavaliar:** o modelo ajustado é outro modelo.

## Perguntas de entrevista

**Por que LoRA treina menos parâmetros?** Substitui a atualização `ΔW` por `B A` com `r` pequeno: `r * (d_in + d_out)` em vez de `d_in * d_out`.

**Por que `B` começa em zero?** Para o modelo ajustado começar idêntico ao base, enquanto `A` aleatória garante gradiente não nulo.

**O que o QLoRA adiciona?** A base em 4 bits (NF4), quantização das constantes e otimizadores paginados.

**LoRA aumenta a latência de inferência?** Não, se o adaptador for fundido nos pesos.

## Checklist de domínio

- [ ] Você escreve `y = Wx + (alpha/r) B A x` e explica cada símbolo
- [ ] Você conta os parâmetros treináveis por módulo, camada e rank
- [ ] Você explica as três ideias do QLoRA
- [ ] Você estima a memória de treino, incluindo ativações e logits

## Para ir além

- [Hu et al., 2021: LoRA](https://arxiv.org/abs/2106.09685)
- [Dettmers et al., 2023: QLoRA](https://arxiv.org/abs/2305.14314)
- [Hugging Face PEFT: LoraConfig](https://huggingface.co/docs/peft/main/en/package_reference/lora)
- [Rajbhandari et al., 2019: ZeRO (contabilidade de memória do treino)](https://arxiv.org/abs/1910.02054)
