> **Em uma frase:** em produção a qualidade degrada sem que nada seja implantado, então você mede a entrada (drift), julga uma amostra das respostas e usa estatística para alarmar queda real sem acordar o time por ruído.

## O problema

Em backend tradicional, "está no ar" e "está respondendo 200" são bons proxies de "está funcionando". Em um sistema com LLM, o serviço pode estar 100% disponível, com latência ótima, e responder errado para um terço dos usuários. Nenhum alarme de infraestrutura enxerga isso. E a degradação costuma vir sem deploy: o uso muda (uma campanha traz outro tipo de pergunta), os documentos mudam, o provedor atualiza o modelo.

Três perguntas separadas: **a entrada mudou?** (drift de entrada), **as respostas pioraram?** (avaliação online) e **o usuário está dizendo isso?** (feedback). Cada uma tem uma ferramenta.

## Como funciona

### Drift de entrada

Compare a distribuição de uma variável da entrada hoje com a de uma janela de referência. As variáveis baratas são o **tamanho** da mensagem (em tokens), o **tópico** (uma classificação simples), o idioma e a taxa de anexos. A métrica clássica é o PSI (*population stability index*): abaixo de 0,1, estável; entre 0,1 e 0,25, atenção; acima, drift.

A armadilha é acompanhar só a média. No exemplo, a média de tamanho é idêntica nos dois períodos, e a distribuição é outra: dois terços das mensagens ficaram curtos e um terço ficou longo.

```python
import math


def psi(base, atual, eps=1e-4):
    tb, ta = sum(base.values()), sum(atual.values())
    total = 0.0
    for k in set(base) | set(atual):
        pb, pa = max(base.get(k, 0) / tb, eps), max(atual.get(k, 0) / ta, eps)
        total += (pa - pb) * math.log(pa / pb)
    return total


# tamanho das mensagens (em tokens), em 4 faixas: média idêntica, formato diferente
base = {"<=20": 5, "<=60": 90, "<=120": 5}
atual = {"<=20": 65, "<=60": 0, "<=120": 35}
media = lambda d, c: sum(c[k] * d[k] for k in d) / sum(d.values())
centros = {"<=20": 10, "<=60": 40, "<=120": 100}
print("média base:", media(base, centros), "média atual:", round(media(atual, centros), 1))
print("PSI:", round(psi(base, atual), 2))
print("PSI de tráfego estável:", round(psi(base, {"<=20": 6, "<=60": 88, "<=120": 6}), 3))
# média base: 41.5 média atual: 41.5
# PSI: 10.32
# PSI de tráfego estável: 0.004
```

Drift de entrada não prova que a qualidade caiu. Ele diz **onde olhar**: se o tópico novo é 20% do tráfego, vá ler as respostas dele.

### Avaliação online com amostra

Julgar todas as respostas custa tanto quanto gerá-las. Amostre uma fração por hash do id (determinístico: o mesmo trace sempre cai do mesmo lado), julgue só essa fração, com um juiz LLM calibrado ou um revisor humano, e acompanhe a taxa de aprovação numa janela deslizante.

O difícil é o alarme. Com 10 respostas julgadas, 8 aprovadas contra uma base de 90% é ruído. Com 400 julgadas e 85%, é incidente. Alarmar quando "a taxa é menor que a base" dispara toda hora; alarmar quando o **intervalo de confiança inteiro** fica abaixo da base dispara quando a queda não cabe no acaso. O intervalo de Wilson é a escolha segura para proporções, porque se comporta bem com amostras pequenas e perto de 0 ou 1.

```python
import math


def wilson(s, n, z=1.96):
    p, d = s / n, 1 + z * z / n
    centro = (p + z * z / (2 * n)) / d
    meia = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d
    return centro - meia, centro + meia


BASE = 0.90
for aprovadas, n in [(8, 10), (85, 100), (340, 400), (300, 400)]:
    inf, sup = wilson(aprovadas, n)
    print(f"{aprovadas}/{n} = {aprovadas / n:.2f}  IC=({inf:.3f}, {sup:.3f})  alarme={sup < BASE}")
# 8/10 = 0.80  IC=(0.490, 0.943)  alarme=False
# 85/100 = 0.85  IC=(0.767, 0.907)  alarme=False
# 340/400 = 0.85  IC=(0.812, 0.882)  alarme=True
# 300/400 = 0.75  IC=(0.705, 0.790)  alarme=True
```

Os dois primeiros casos (8/10 e 85/100) têm taxa abaixo de 0,90, e o alarme ingênuo dispararia. Só com 400 amostras o intervalo se estreita o bastante para afirmar que 85% é abaixo de 90%. O preço é latência de detecção: com 10% de amostragem e 400 julgamentos por janela, você precisa de 4.000 requisições. Dimensione a amostra pelo tráfego e pela queda que você quer detectar.

### Feedback do usuário

O polegar para baixo é o rótulo mais barato que existe e é viesado: poucos usuários votam, e votam mais quando irritados. Use como **sinal para priorizar leitura** e como **fonte de casos de eval**, não como métrica de qualidade absoluta. Cada voto negativo confirmado vira um caso do conjunto de avaliação, com o id da conversa e o motivo, deduplicado e revisado por uma pessoa.

## Na prática

Monte três painéis: entrada (PSI de tamanho e de tópico), qualidade (taxa de aprovação com intervalo) e feedback (votos negativos por tópico e por versão do prompt). Cada alarme tem um dono e um passo seguinte escrito: "PSI de tópico acima de 0,25: leia 20 conversas do tópico novo e abra caso no eval".

**Detalhe de produção:** o juiz LLM também muda. Se você atualiza o modelo que julga, a taxa de aprovação pode saltar ou cair sem que o sistema tenha mudado. Fixe a versão do juiz, guarde-a junto de cada julgamento e recalibre contra uma amostra humana a cada troca. Uma queda de 5 pontos que coincide com a troca do juiz não é regressão do produto.

## Armadilhas comuns

- **Média no lugar de distribuição.** A mesma média pode esconder uma mudança total de formato.
- **Alarme sem tamanho mínimo de amostra.** Ruído vira incidente e o time passa a ignorar o alarme.
- **Juiz e sistema avaliado do mesmo modelo.** O juiz tende a preferir o próprio estilo.
- **Tratar o polegar como nota.** É um sinal viesado; leia os negativos, não calcule a média.
- **Referência de drift desatualizada.** Uma janela de seis meses atrás compara com um produto que não existe mais.

## Checklist de domínio

- [ ] Você calcula PSI de tamanho e de tópico e explica por que a média não basta
- [ ] Você amostra por hash e julga só a fração amostrada
- [ ] Você alarma com intervalo de confiança, não com comparação direta de taxas
- [ ] Você transforma feedback negativo em caso de eval revisado

## Para ir além

- [OpenTelemetry: convenções semânticas para IA generativa](https://opentelemetry.io/docs/specs/semconv/gen-ai/)
- [Google SRE Book: monitoramento de sistemas distribuídos](https://sre.google/sre-book/monitoring-distributed-systems/)
- [Anthropic: Building effective agents](https://www.anthropic.com/engineering/building-effective-agents)
