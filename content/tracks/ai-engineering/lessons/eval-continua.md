> **Em uma frase:** eval contínua leva a avaliação para o ciclo de vida do software: um gate no CI que barra regressões globais e por fatia, uma avaliação de trajetória para agentes e uma amostragem estratificada de produção que realimenta o dataset.

## O problema

Um eval que alguém roda "de vez em quando" vira um relatório de arqueologia: quando a nota cai, já há dez mudanças misturadas. O sistema com LLM tem mais fontes de regressão que um serviço comum: o prompt, o modelo (que o provedor atualiza), o retrieval, as ferramentas, o corpus que muda toda semana. Em produção, soma-se uma pior: a qualidade pode **degradar sem nenhuma mudança sua**, porque o uso muda (novos tipos de pergunta, novos documentos). A resposta é a mesma do backend: testes automáticos a cada mudança e monitoramento depois do deploy.

## Como funciona

### Regressão no CI

O gate roda o eval na versão candidata, compara com a **base** (a que está em produção) e bloqueia o merge se a qualidade cair além de uma margem. O desenho ingênuo olha só a acurácia global, e o global esconde o pior caso: uma fatia pequena que despenca. O gate certo compara **os mesmos casos**, no global e **por fatia**, cada um com a sua margem, e trata como erro comparar conjuntos diferentes.

```python
def media(ids, r):
    return sum(r[i] for i in ids) / len(ids)


def gate(base, cand, fatias, margem_global=0.01, margem_fatia=0.05):
    ids, motivos = sorted(base), []
    if round(media(ids, base) - media(ids, cand), 9) > margem_global:
        motivos.append("global")
    for nome in sorted(set(fatias.values())):
        ids_f = [i for i in ids if fatias[i] == nome]
        if round(media(ids_f, base) - media(ids_f, cand), 9) > margem_fatia:
            motivos.append(f"fatia:{nome}")
    return motivos


# 360 casos em pt e 40 em en; o candidato melhora pt (+4 acertos) e piora en (-8)
fatias = {f"pt{i}": "pt" for i in range(360)} | {f"en{i}": "en" for i in range(40)}
base = {i: int(int(i[2:]) < (324 if i.startswith("pt") else 36)) for i in fatias}
cand = {i: int(int(i[2:]) < (328 if i.startswith("pt") else 28)) for i in fatias}
print(round(media(sorted(base), base), 3), "->", round(media(sorted(cand), cand), 3), gate(base, cand, fatias))
# 0.9 -> 0.89 ['fatia:en']
```

O global caiu exatamente 1 ponto, dentro da margem, e o gate global passaria. O inglês caiu 20 pontos. Dois cuidados de implementação aparecem aqui: o arredondamento antes de comparar (sem ele, `0.80 - 0.75` dá `0.05000000000000004` e reprova por ruído) e o que fazer com fatias minúsculas (com 4 casos, uma queda não prova nada; trate como aviso, não como falha).

Custo também é projeto. O eval completo com juiz LLM pode custar tanto quanto o tráfego de um dia. Use **camadas**: no pull request, as checagens determinísticas e um subconjunto representativo; a cada noite ou a cada mudança de prompt ou modelo, o conjunto completo com o juiz; antes de lançar, o conjunto de teste. E o gate precisa ser confiável: meça o ruído rodando a base duas vezes, ou o time aprende a re-executar até ficar verde.

### Avaliar agentes: o resultado e o caminho

Um agente pode acertar a resposta final pelo caminho errado: reembolsou sem consultar o pedido, ou chamou a mesma busca onze vezes. Além do resultado, avalie a **trajetória**: as ferramentas esperadas foram chamadas, na ordem, com os argumentos certos, e quantos passos sobraram.

```python
from pwai import ToolCall

esperada = ["consultar_pedido", "reembolsar"]
real = [ToolCall(str(i), "consultar_pedido", {"pedido": "A1"}) for i in range(4)] + [ToolCall("9", "reembolsar", {})]

proximo = iter(c.name for c in real)
na_ordem = all(nome in proximo for nome in esperada)           # esperadas aparecem como subsequência
repeticoes = sum((a.name, a.arguments) == (b.name, b.arguments) for a, b in zip(real, real[1:]))
print(na_ordem, "extras:", len(real) - len(esperada), "repetições:", repeticoes, "eficiência:", round(len(esperada) / len(real), 2))
# True extras: 3 repetições: 3 eficiência: 0.4
```

A resposta final estaria certa e o agente, em laço. Separe os modos de falha (ferramenta faltando, fora de ordem, argumento errado, passos extras), porque cada um aponta para uma correção diferente: descrição da ferramenta, plano, limite do harness.

### Monitorar produção

O tráfego real é o dataset que você não tem. Duas peças: **graders baratos online** (formato, citação válida, latência, custo por conversa, taxa de abstenção, taxa de escalonamento) com alarme, e uma **amostra para revisão humana**. Uma amostra aleatória quase nunca pega o raro, então estratifique: em 1.000 conversas (900 em português, 80 em inglês, 20 com erro de ferramenta), 50 revisões com mínimo de 5 por estrato ficam em 37, 8 e 5. Esse arranjo super-representa os estratos raros, e a média das notas dos revisores seria **enganosa** (13,7% de falha contra 7,7% reais, num exemplo com taxas por estrato de 5%, 25% e 60%). Para estimar o tráfego inteiro, pese cada registro por `tamanho do estrato / tamanho da amostra`.

## Na prática

Feche o ciclo: toda falha confirmada em produção vira um **caso novo** no dataset (com o id da conversa e o motivo), e o dataset é versionado. Assim cada incidente vira um teste de regressão, como um bug corrigido ganha um teste unitário. Guarde, por execução, o hash do dataset, a versão do prompt e do modelo, e o resultado por caso: sem isso você não reproduz uma queda de nota duas semanas depois.

**Detalhe de produção:** a degradação silenciosa mais comum não é do modelo, é do **corpus**: um documento é atualizado, os embeddings antigos continuam no índice e o retriever devolve a versão velha. Nenhum prompt mudou e o eval do CI está verde, porque roda num corpus congelado. Monitore a idade dos trechos citados e rode um eval periódico (semanal) sobre o corpus **vivo**.

## Armadilhas comuns

- **Gate só global.** Uma fatia pequena pode quebrar sem alarme.
- **Margem menor que o ruído.** O gate fica instável e o time o ignora.
- **Eval só no CI.** A produção muda sem commit.
- **Média simples de uma amostra estratificada.** Pese pelo tamanho do estrato.
- **Falha de produção que não vira caso.** O mesmo erro volta na próxima versão.

## Checklist de domínio

- [ ] Você monta um gate de CI com margem global e por fatia sobre os mesmos casos
- [ ] Você avalia a trajetória de um agente (ferramentas, ordem, argumentos, passos extras)
- [ ] Você estratifica a amostra de produção e pesa a estimativa
- [ ] Você transforma falhas de produção em casos do dataset versionado

## Para ir além

- [OpenTelemetry: convenções semânticas para IA generativa](https://opentelemetry.io/docs/specs/semconv/gen-ai/)
- [Anthropic: Building effective agents](https://www.anthropic.com/engineering/building-effective-agents)
- [OpenAI: guia de evals](https://platform.openai.com/docs/guides/evals)
