> **Em uma frase:** destilar é treinar um modelo pequeno com as respostas de um grande, e avaliar o modelo ajustado (destilado ou não) exige compará-lo ao base e ao melhor prompt **nos mesmos casos, por fatia**, porque o ganho na tarefa costuma vir com regressões escondidas fora dela.

## O problema

O classificador de tickets roda num modelo grande e caro, e o volume cresceu. Você treina um modelo pequeno com as respostas do grande e a acurácia média fica quase igual. No mês seguinte, o suporte reclama: o modelo novo erra pedidos de cancelamento urgentes, uma fatia pequena que a média escondeu. Sem avaliação por fatia, a destilação "funcionou" e o produto piorou.

## Como funciona

### Destilação

Há duas formas. Na primeira, **dados sintéticos rotulados pelo professor**: o modelo grande responde a milhares de entradas, você filtra e treina o aluno nessas respostas (como no exercício desta aula, com filtro por confiança). Na segunda, a **destilação com rótulos suaves** (Hinton et al., 2015): o aluno aprende a distribuição de probabilidades do professor, não só a classe vencedora. A distribuição carrega informação extra (quais classes o professor considera parecidas), e a **temperatura** `T` suaviza a distribuição: `softmax(logits / T)`, em que `T > 1` revela os valores pequenos.

```python
import numpy as np


def softmax(logits, T=1.0):
    z = np.asarray(logits) / T
    z = z - z.max()
    e = np.exp(z)
    return e / e.sum()


# logits do professor para 3 classes (exemplo): "reclamação" e "dúvida" são parecidas entre si
professor = [4.0, 3.2, -1.0]
print("T=1:", np.round(softmax(professor), 3))
print("T=4:", np.round(softmax(professor, T=4), 3))


def kl(p, q):
    return float(np.sum(p * np.log(p / q)))


p = softmax(professor, T=4)
for nome, aluno in [("aluno que copia o professor", [4.0, 3.2, -1.0]), ("aluno que só acerta a classe 0", [4.0, 0.0, 0.0])]:
    print(f"{nome}: KL = {kl(p, softmax(aluno, T=4)):.3f}")
# saída (executada): T=1 [0.687 0.309 0.005]; T=4 [0.475 0.389 0.136]; KL 0.000 e 0.084
```

A divergência KL, `soma(p * log(p / q))`, mede quão longe a distribuição do aluno `q` está da do professor `p`: zero quando coincidem. Só há logits quando você controla o professor; com API de terceiros, o caminho é o dado sintético. Dois cuidados: o aluno **herda o teto e os erros confiantes** do professor, e os termos de uso de um provedor podem restringir usar as respostas dele para treinar outro modelo: leia-os antes.

### Avaliar o ajustado

A comparação honesta usa os **mesmos casos** e três referências, não duas: o modelo base com o prompt simples, o base com o **melhor prompt** (o que o ajuste precisa vencer de fato) e o ajustado. Reporte por **fatia** e proteja as capacidades que você não pode perder. O teste de sinal exato olha os casos em que só um dos dois acertou. Dados hipotéticos:

```python
import math


def sinal_exato(so_a, so_b):
    m, k = so_a + so_b, min(so_a, so_b)
    return min(1.0, 2 * sum(math.comb(m, i) for i in range(k + 1)) / 2**m)


# HIPOTÉTICO: (n, só o base acertou, só o ajustado acertou) por fatia
fatias = {"extração do pedido": (200, 4, 40), "conversa geral": (200, 22, 3), "recusa de pedidos perigosos": (100, 6, 1)}
tb = tf = 0
for nome, (n, so_base, so_aj) in fatias.items():
    print(f"{nome:<28} delta {100 * (so_aj - so_base) / n:+5.1f} pontos  p={sinal_exato(so_base, so_aj):.4f}")
    tb += so_base
    tf += so_aj
total = sum(n for n, *_ in fatias.values())
print(f"{'global':<28} delta {100 * (tf - tb) / total:+5.1f} pontos  p={sinal_exato(tb, tf):.4f}")
# saída (executada): +18,0 (p<0,0001); -9,5 (p=0,0002); -5,0 (p=0,125); global +2,4 (p=0,21)
```

A leitura: ganho enorme na extração, **queda de 9,5 pontos e significativa** na conversa geral, queda de 5 em recusas (com 100 casos, ainda inconclusiva) e média global quase neutra. Decisão: não promover sem corrigir. Escreva a regra de promoção **antes** de ver os números: ganho significativo no alvo, nenhuma fatia protegida caindo além da margem, fatia pequena = inconclusivo.

## Na prática

Mitigações quando há regressão: misturar exemplos da capacidade protegida no treino (*replay*), reduzir o rank ou a taxa de aprendizado e parar mais cedo. Depois de promover, a avaliação continua: monitore em produção e reavalie quando o modelo base mudar. O detalhe de produção: o modelo ajustado fica **acoplado** ao seu dataset, ao seu template e à versão da base; registre os três e mantenha o modelo anterior pronto para rollback.

## Armadilhas comuns

- **Comparar o ajustado só com o prompt ingênuo.** O adversário justo é o melhor prompt.
- **Olhar a média.** O Simpson aparece aqui: média neutra, fatia crítica em queda.
- **Aceitar fatia pequena como "sem regressão".** Sem amostra, não há conclusão.
- **Avaliar com casos do treino.**
- **Esquecer o teto do professor.**

## Perguntas de entrevista

**Como você avalia um modelo ajustado?** Mesmos casos, base com o melhor prompt contra ajustado, teste pareado, por fatia, com fatias protegidas e regra de promoção definida antes.

**O que é a temperatura na destilação?** Suaviza as probabilidades do professor para o aluno aprender a relação entre classes, além da classe vencedora.

**Quais os riscos de destilar de um modelo de API?** Herdar erros e viés, teto de qualidade e restrições dos termos de uso.

**O que é esquecimento catastrófico?** Perder capacidades fora da tarefa ao ajustar; detecto com fatias protegidas.

## Checklist de domínio

- [ ] Você distingue dados sintéticos do professor de rótulos suaves com temperatura
- [ ] Você compara ajustado contra o base com o melhor prompt
- [ ] Você reporta por fatia e define fatias protegidas
- [ ] Você escreve a regra de promoção antes dos números

## Para ir além

- [Hinton et al., 2015: Distilling the Knowledge in a Neural Network](https://arxiv.org/abs/1503.02531)
- [Hu et al., 2021: LoRA](https://arxiv.org/abs/2106.09685)
- [Hugging Face PEFT: documentação](https://huggingface.co/docs/peft/index)
