> **Em uma frase:** agente que executa ações se projeta pelo que ele pode fazer sozinho, pelo que pede aprovação e por como desfazer (idempotência, auditoria, compensação), e um caso de previsão se projeta pelo baseline que ele precisa vencer em backtest.

## O problema

Duas famílias de caso aparecem na rodada e pedem raciocínios diferentes. No **agente de ações**, o risco está no efeito colateral: o modelo erra e algo irreversível acontece. Na **previsão ou score**, o risco está em medir errado: um número que parece bom em dados que não representam o futuro. A mesma disciplina vale para as duas: métrica, eval antes, limite de autonomia, lançamento gradual.

**Caso A (fictício).** Um agente que atende pedidos de reembolso de uma loja: lê o pedido, aplica a política e executa o reembolso. **Hipóteses do caso:** 3 mil pedidos por dia, valor médio de 60, 70% abaixo de 50.

**Caso B (fictício).** Um score de previsão de demanda semanal por produto para decidir reposição.

## Como funciona

**Caso A: o agente de ações.**

*Esclarecimento:* que ações existem, quais têm efeito financeiro, qual o valor máximo, quem responde por um erro? *Métrica:* tempo até o reembolso e custo por pedido (negócio); decisões corretas contra a política, ações indevidas (meta zero) e taxa de escalonamento (qualidade).

*Eval antes da arquitetura.* Avalie o **resultado e o caminho**: o conjunto tem pedidos que devem ser reembolsados, negados, escalados e armadilhas (cliente pedindo valor maior, texto no pedido tentando mudar a política). Rode cada caso várias vezes (agentes variam) e meça: decisão final correta, ação indevida, número de chamadas de ferramenta.

*Arquitetura.* O modelo **propõe**; o código **decide se executa**. Camadas de autonomia por risco:

| Ação | Nível | Controle |
|---|---|---|
| consultar pedido | autônomo | leitura, log |
| reembolso até 50 | autônomo | limite diário, idempotência, auditoria |
| reembolso acima de 50 | aprovação humana | fila com resumo e evidências |
| alterar política ou dados cadastrais | bloqueado | o modelo nunca executa |

```python
# Agente de reembolso: o que pode agir sozinho, o que pede aprovação, o que o modelo nunca executa.
def exige_aprovacao(acao, valor):
    if acao == "consultar_pedido":
        return "autonomo"
    if acao == "reembolsar":
        return "autonomo" if valor <= 50 else "humano"
    return "bloqueado"


LEDGER = {}      # chave de idempotência -> resultado


def executar(chave, acao, valor, saldo):
    if chave in LEDGER:                          # a mesma chave nunca executa duas vezes
        return LEDGER[chave], saldo
    saldo_novo = saldo - valor if acao == "reembolsar" else saldo
    LEDGER[chave] = f"{acao} {valor:.2f}"
    return LEDGER[chave], saldo_novo


def compensar(chave, valor, saldo):
    """Rollback de negócio: não apaga o registro, cria o lançamento inverso."""
    LEDGER[chave + ":estorno"] = f"estorno {valor:.2f}"
    return saldo + valor


saldo = 1000.0
for chave, acao, valor in [("r1", "reembolsar", 30.0), ("r1", "reembolsar", 30.0), ("r2", "reembolsar", 80.0)]:
    nivel = exige_aprovacao(acao, valor)
    if nivel == "autonomo":
        resultado, saldo = executar(chave, acao, valor, saldo)
        print(chave, nivel, resultado, "saldo", saldo)
    else:
        print(chave, nivel, "-> fila de aprovação")
saldo = compensar("r1", 30.0, saldo)
print("depois do estorno:", saldo, sorted(LEDGER))

# r1 autonomo reembolsar 30.00 saldo 970.0
# r1 autonomo reembolsar 30.00 saldo 970.0
# r2 humano -> fila de aprovação
# depois do estorno: 1000.0 ['r1', 'r1:estorno']
```

A mesma chave de idempotência não executa duas vezes (o retry do agente não reembolsa em dobro) e o **rollback de negócio** é um lançamento inverso, não apagar o histórico. A auditoria registra quem aprovou, o que o modelo viu e a decisão.

**Caso B: previsão ou score.**

*Esclarecimento:* qual decisão usa o número (quanto repor)? Qual o custo de faltar contra o de sobrar? Qual o baseline atual (a média das últimas semanas, o ingênuo sazonal)? *Eval:* backtest com origem móvel (nunca embaralhar o tempo), erro contra o baseline por janela e por fatia (produto novo, promoção).

```python
# Caso de previsão: o modelo só vai a produção se vencer o baseline em quase todas as janelas do backtest.
import numpy as np

real = np.array([120, 135, 128, 150, 160, 142, 155, 170, 165, 180, 175, 190], dtype=float)
ingenuo = np.r_[real[0], real[:-1]]                       # baseline: repete o valor anterior
modelo = np.array([118, 130, 131, 146, 158, 147, 150, 168, 169, 176, 178, 186], dtype=float)


def mae(a, b):
    return float(np.mean(np.abs(a - b)))


erro_modelo, erro_base = mae(real, modelo), mae(real, ingenuo)
vitorias = int(np.sum(np.abs(real - modelo) < np.abs(real - ingenuo)))
print(f"MAE modelo {erro_modelo:.2f} | baseline {erro_base:.2f} | razão {erro_modelo / erro_base:.2f}")
print(f"modelo melhor em {vitorias} de {len(real)} janelas")
print("lança:", erro_modelo / erro_base < 0.8 and vitorias >= 8)

# MAE modelo 3.58 | baseline 11.67 | razão 0.31
# modelo melhor em 11 de 12 janelas
# lança: True
```

Os dados são uma série fictícia e o critério (razão de erro abaixo de 0,8 e vitória em 8 de 12 janelas) é uma **hipótese do caso**: o importante é fixar o critério **antes** de ver o resultado. Em produção, o monitor compara previsão e realizado toda semana e dispara retreino ou volta ao baseline.

## Na prática

**Riscos do agente.** Injeção por texto do pedido, loop de ações, ação duplicada por retry, abuso do limite (muitos reembolsos pequenos), ação com efeito sem rastro. Guardrails: privilégio mínimo por ferramenta, limites por cliente e por dia, orçamento de passos do harness, alerta em padrão anômalo.

**Lançamento.** Modo sombra (o agente propõe, o humano executa, e você compara), depois autonomia só na faixa de menor valor, depois ampliar por faixa com gate por fatia. Botão de desligar a autonomia por configuração, sem deploy.

**Aprofundamento:**

| Pergunta | Resposta fraca | Resposta forte |
|---|---|---|
| "O agente reembolsou duas vezes." | "Ajusto o prompt para não repetir." | "Chave de idempotência por pedido e ação, o ledger recusa a segunda; estorno é lançamento inverso, e há teste de retry." |
| "Como decide o que exige aprovação?" | "O modelo avalia o risco." | "Regra em código por valor e tipo de ação, calibrada com o custo do erro contra o custo da revisão; o modelo não decide o próprio nível." |
| "O modelo de previsão tem 12% de erro. É bom?" | "É menos que 15%." | "Contra qual baseline, em quais janelas e fatias, e quanto custa o erro para a decisão de reposição?" |

**Os 60 minutos:** 8 esclarecer, 10 métrica e eval (caminho e resultado), 10 arquitetura e níveis de autonomia, 17 aprofundar (falhas, aprovação, rollback), 10 riscos e lançamento, 5 fechamento. Se o entrevistador trouxer o caso B, troque o aprofundamento por backtest, baseline e monitoramento.

**Detalhe de produção:** a fila de aprovação tem custo e capacidade. Se 30% dos pedidos vão para humano e cada revisão leva 2 minutos, são 30 horas de trabalho por dia para 3 mil pedidos; o limite de valor é uma decisão de negócio, não de modelo.

## Armadilhas comuns

- **Autonomia por confiança do modelo.** A confiança declarada não é calibrada; use regra em código.
- **Eval só do resultado.** O agente pode acertar pelo caminho errado; meça passos e ações.
- **Rollback que apaga.** Auditoria exige lançamento inverso, não remoção.
- **Previsão sem baseline.** Um erro de 12% só é bom ou ruim contra algo.

## Checklist de domínio

- [ ] Você separa ações em autônomas, com aprovação e bloqueadas por regra
- [ ] Você explica idempotência, auditoria e compensação
- [ ] Você avalia agente por resultado e caminho, com repetições
- [ ] Você fixa critério de lançamento de um modelo de previsão contra o baseline
- [ ] Você estima a capacidade da fila de aprovação humana

## Para ir além

- [Anthropic: Building effective agents](https://www.anthropic.com/engineering/building-effective-agents)
- [OWASP Top 10 para aplicações com LLM](https://owasp.org/www-project-top-10-for-large-language-model-applications/)
- [NIST: AI Risk Management Framework](https://www.nist.gov/itl/ai-risk-management-framework)
