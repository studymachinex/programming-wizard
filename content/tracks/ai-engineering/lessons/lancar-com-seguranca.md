> **Em uma frase:** mudar prompt ou modelo em produção é um deploy como outro qualquer, e se lança com versão fixa e reproduzível, shadow (sem risco), canary (risco pequeno, com regra de decisão) ou A/B (com alocação estável e estatística), sempre com rollback pronto.

## O problema

Em Java você não troca a versão de uma biblioteca crítica em todos os servidores ao mesmo tempo, na sexta à tarde, sem plano de volta. Com prompt e modelo é tentador fazer exatamente isso: é "só texto", a mudança parece pequena, e o eval offline passou. Mas o eval offline é uma amostra do que você imaginou; o tráfego real tem entradas que você não imaginou, e o comportamento de um LLM a uma mudança pequena de prompt não é linear.

O resultado típico é o postmortem sem resposta: "a qualidade caiu na quinta; o prompt mudou na terça, o modelo foi atualizado pelo provedor na quarta, o índice foi reconstruído na quarta à noite". Sem versões identificáveis, sem comparação, ninguém sabe qual foi.

## Como funciona

### Versione tudo que muda o comportamento

O comportamento de uma chamada é função de **prompt, modelo e parâmetros** (e, num sistema com RAG, do índice). Trate a combinação como um valor com hash canônico, grave o hash em todo trace e em toda linha de eval, e fixe o modelo por **snapshot** (um identificador datado), nunca por alias móvel como `-latest`: o alias muda de significado sem nenhum commit seu. Normalize antes de calcular o hash (quebra de linha, espaços no fim, `0` contra `0.0`), ou o mesmo prompt vira duas versões.

### Quatro formas de lançar, em ordem de risco

| Forma | Usuário vê | Risco | Responde |
|---|---|---|---|
| Shadow | resposta antiga | nenhum | divergem muito? custa mais? falha? |
| Canary | candidato, em 1% a 25% | pequeno | métricas técnicas e de qualidade pioram? |
| A/B | cada braço, estável por usuário | controlado | qual é melhor, com significância? |
| Rollout total | candidato | total | só depois das anteriores |

O **shadow** duplica a requisição e manda a cópia ao candidato, descartando a resposta dele. Exige isolamento: falha ou mutação do candidato não pode tocar o usuário. O **canary** manda uma fatia real e compara com o modelo atual no mesmo período. O **A/B** mede qual versão é melhor, e por isso a alocação precisa ser **estável por usuário**: a mesma pessoa vê o mesmo braço em qualquer servidor, na segunda e na terça. A forma de fazer isso sem estado é um hash do par (experimento, usuário).

```python
import hashlib
from collections import Counter


def braco(usuario, experimento, pct_variante):
    h = int(hashlib.sha256(f"{experimento}:{usuario}".encode()).hexdigest()[:8], 16) % 10_000
    return "variante" if h < pct_variante * 100 else "controle"


usuarios = [f"u{i}" for i in range(20_000)]
print(Counter(braco(u, "prompt-v2", 10) for u in usuarios))
print("estável:", all(braco(u, "prompt-v2", 10) == braco(u, "prompt-v2", 10) for u in usuarios[:1000]))
# sem o nome do experimento no hash, os mesmos 10% seriam variante em todo teste
ambos = sum(braco(u, "prompt-v2", 10) == "variante" and braco(u, "modelo-b", 10) == "variante" for u in usuarios)
print("variante nos dois experimentos:", ambos, "(esperado ~", len(usuarios) // 100, ")")
# Counter({'controle': 17953, 'variante': 2047})
# estável: True
# variante nos dois experimentos: 211 (esperado ~ 200 )
```

O nome do experimento entra no hash para os testes serem independentes: o resultado mostra 211 usuários nos dois experimentos, contra os cerca de 200 esperados. Sem o sal, os mesmos 10% dos usuários seriam variante em todo experimento, e os efeitos se misturariam.

### A regra de decisão do canary

O ponto de engenharia é decidir **antes** de lançar o que significa "bom o bastante". A regra tem duas assimetrias. **Rollback** exige evidência de que o candidato está pior (o intervalo de confiança inteiro abaixo da base) e pode ocorrer cedo, porque o dano é grande. **Promoção** exige amostra grande e evidência de que ele **não** está pior.

```python
import math


def wilson(s, n, z=1.96):
    p, d = s / n, 1 + z * z / n
    c = (p + z * z / (2 * n)) / d
    m = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d
    return c - m, c + m


def decidir(base_taxa, acertos, n, min_n=1000, margem=0.02):
    inf, sup = wilson(acertos, n)
    if n >= 50 and sup < base_taxa - margem:
        return "rollback"
    if n >= min_n and inf >= base_taxa - margem:
        return "promover"
    return "continuar"


for acertos, n in [(40, 40), (36, 60), (270, 300), (1800, 2000)]:
    print(f"{acertos}/{n}:", decidir(0.90, acertos, n))
# 40/40: continuar
# 36/60: rollback
# 270/300: continuar
# 1800/2000: promover
```

40 acertos em 40 parecem perfeitos e não provam nada; 36 em 60 já é motivo de rollback; 270 em 300, com a mesma taxa da base, ainda deixa o intervalo largo demais para promover. Só 1.800 em 2.000 promove. Sem essa regra, a decisão vira "parece bom" com 40 amostras.

## Na prática

Um lançamento de prompt em estágios: eval offline (gate no CI) -> shadow por um dia, olhando divergência e tokens extras -> canary de 1% e 5% com a regra acima -> A/B quando a pergunta é "qual é melhor" e não "é seguro". Para cada estágio, escreva critérios de avanço e de volta **antes** de começar. Rollback tem de ser uma troca de configuração (apontar para o hash anterior), não um novo deploy.

**Detalhe de produção:** olhar o A/B todo dia e parar quando o p-valor cruza 0,05 inflaciona os falsos positivos: com checagens repetidas, quase todo experimento "ganha" em algum dia. Defina o tamanho de amostra antes, ou use um método sequencial desenhado para isso. Fixe também a **fonte de variação** que não é sua: provedores atualizam modelos sem aviso, e dois braços medidos em semanas diferentes não são comparáveis.

## Armadilhas comuns

- **Alias de modelo em produção.** O comportamento muda sem commit; fixe o snapshot.
- **Alocação sorteada a cada requisição.** O usuário vê os dois braços e a métrica mistura tudo.
- **Canary promovido por amostra pequena.** "Não deu erro" com 40 requisições não é evidência.
- **Candidato que escreve em sistemas externos no shadow.** Ferramentas com efeito colateral precisam ser simuladas no shadow.
- **Rollback que exige deploy.** Quando o incidente chega, o tempo de reverter é o que importa.

## Checklist de domínio

- [ ] Você versiona prompt, modelo e parâmetros com hash canônico e snapshot de modelo fixo
- [ ] Você distingue shadow, canary e A/B e escolhe pelo risco e pela pergunta
- [ ] Você aloca usuários de forma estável e independente entre experimentos
- [ ] Você escreve critérios de promoção e rollback antes de lançar

## Para ir além

- [Google SRE Workbook: canarying releases](https://sre.google/workbook/canarying-releases/)
- [Evan Miller: How not to run an A/B test](https://www.evanmiller.org/how-not-to-run-an-ab-test.html)
- [OpenTelemetry: convenções semânticas para IA generativa](https://opentelemetry.io/docs/specs/semconv/gen-ai/)
