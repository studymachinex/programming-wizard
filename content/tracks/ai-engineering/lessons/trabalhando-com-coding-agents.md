> **Em uma frase:** trabalhar bem com um coding agent é **especificar** com critério de aceite verificável, **delegar** tarefas pequenas e independentes, **revisar** o diff como se fosse de um colega que tem pressa, e **controlar o contexto**, porque o custo de uma sessão cresce mais rápido do que o número de passos.

## O problema

O agente escreve 400 linhas em dois minutos, e essa é a armadilha: o gargalo passa a ser a sua atenção. Os problemas que aparecem na prática são previsíveis. O pedido vago ("melhora o carrinho") volta com uma refatoração que ninguém pediu. O agente "conserta" um teste que falha **apagando a asserção**. A sessão longa fica lenta e cara, e o agente começa a esquecer decisões do início. Nenhum deles é falha de inteligência: são falhas de processo, e processo é com você.

## Como funciona

### Especificar: objetivo, limites e como saber que acabou

Um bom pedido tem quatro partes: **o resultado** (o que muda para o usuário), **o escopo** (arquivos ou módulos que podem mudar e os que não podem), **as restrições** (API pública estável, sem dependência nova) e **o critério de aceite verificável** (um comando que passa ou um teste que você descreve).

| Vago | Específico |
|---|---|
| "Melhora o cálculo de frete" | "Em `src/frete/tabela.py`, frete grátis acima de R$ 200 para CEP da região Sul. Não altere a assinatura de `calcula_frete`. Adicione testes em `tests/test_frete.py` para o limite (200,00 e 200,01) e rode `pytest tests/test_frete.py`." |
| "Corrige o bug do login" | "O login falha com e-mail em maiúsculas (log abaixo). Reproduza com um teste que falha, corrija e mostre o teste passando. Não mexa em `auth/tokens.py`." |

Pedir **primeiro o teste que reproduz** é o melhor critério de aceite que existe: o agente ganha um sinal objetivo, e você ganha algo para ler antes do código.

### Delegar: tarefas pequenas, independentes, com dono

Uma tarefa boa para delegar cabe em um diff que você revisa em dez minutos. "Migrar o módulo de pagamento" é um projeto: quebre em "extrair a interface", "migrar o cliente A", "migrar o cliente B". Tarefas que não tocam os mesmos arquivos podem rodar em paralelo, cada uma em seu próprio *worktree* do git ou sessão, sem o conflito de duas edições no mesmo arquivo. Pesquisa ("onde isso é usado?") vai para sub-agente, como na aula anterior, para o contexto principal não pagar pela exploração.

### Revisar: do mecânico ao humano

Revise em camadas. A primeira é mecânica e barata: rode os testes **você mesmo** (não confie no "todos passaram" do resumo), rode o linter e olhe o `git diff --stat`. A segunda é uma passada por regras sobre o diff: testes apagados ou desabilitados, segredo no código, `TODO` deixado, arquivos fora do escopo. A terceira é humana e começa pelos **testes**: se a asserção mudou, entenda por quê antes de ler a implementação.

```python
import re

def testes_enfraquecidos(diff: str) -> list[str]:
    """Aponta arquivos de teste em que saíram mais asserções do que entraram."""
    saldo: dict[str, int] = {}
    arquivo = ""
    for linha in diff.splitlines():
        if linha.startswith("+++ b/"):
            arquivo = linha[6:]
        elif linha.startswith("-") and not linha.startswith("---") and "assert" in linha:
            saldo[arquivo] = saldo.get(arquivo, 0) - 1
        elif linha.startswith("+") and not linha.startswith("+++") and "assert" in linha:
            saldo[arquivo] = saldo.get(arquivo, 0) + 1
    return [f"{a}: {s:+d} asserções" for a, s in saldo.items() if s < 0 and "test" in a]

diff = """--- a/tests/test_frete.py
+++ b/tests/test_frete.py
@@ -4,6 +4,4 @@
 def test_frete_sul():
-    assert calcula_frete(250, "80000-000") == 0
-    assert calcula_frete(200, "80000-000") == 15
+    assert calcula_frete(250, "80000-000") is not None
"""
print(testes_enfraquecidos(diff))
# ['tests/test_frete.py: -1 asserções']
```

Esse exemplo é um dos truques mais frequentes: a asserção específica vira `is not None`, o teste continua verde e deixou de testar. A heurística acima é grosseira de propósito; o exercício do módulo faz uma versão completa com números de linha e as outras regras.

### Controlar o custo: o contexto é reenviado

Cada passo do loop manda ao modelo **o histórico inteiro**. Se cada turno acrescenta cerca de 2.500 tokens (leituras de arquivo, saídas de comando) sobre uma base fixa de 6.000 (prompt de sistema, ferramentas, instruções do projeto), o volume processado cresce com o quadrado do número de turnos.

```python
def tokens_de_entrada(turnos: int, base: int = 6_000, por_turno: int = 2_500) -> int:
    """Soma do contexto enviado ao modelo em todos os turnos de uma sessão."""
    return sum(base + por_turno * t for t in range(1, turnos + 1))

uma_sessao = tokens_de_entrada(30)
duas_tarefas = tokens_de_entrada(15) + tokens_de_entrada(15)
print(uma_sessao, duas_tarefas, f"{duas_tarefas / uma_sessao:.0%}")
# 1342500 780000 58%
```

O cache de prompt barateia a parte repetida do histórico, mas não a elimina, e ele expira quando a sessão fica parada. Por isso as práticas que mais economizam são de higiene: **uma sessão por tarefa** (limpe o contexto ao trocar de assunto), resumir o histórico antes que ele encha, mandar a exploração para sub-agente, apontar os arquivos certos em vez de pedir "procure" e não colar logs inteiros (cole as 30 linhas relevantes).

## Na prática

Um fluxo que funciona: (1) escreva o pedido com critério de aceite; (2) peça um plano curto e leia antes de liberar edições; (3) deixe o agente reproduzir o problema com um teste; (4) implemente em passos pequenos; (5) rode testes e linter você mesmo; (6) leia o diff pelos testes primeiro; (7) faça o commit você, com mensagem sua. Em tarefas sem teste possível (migração de dados, infraestrutura), troque o teste por uma verificação executável: um `SELECT` de contagem antes e depois, um `terraform plan` que você lê.

**Detalhe de produção.** Dois custos escondidos. O primeiro: voltar à sessão depois do almoço. O cache de prompt tem validade curta, então a primeira resposta depois da pausa reprocessa o histórico inteiro a preço cheio; sessões longas e paradas saem mais caras que sessões curtas e contínuas. O segundo: a regra "o agente não pode mexer em X" precisa estar nas **permissões** da ferramenta, não só no texto do pedido, porque o texto é uma sugestão e a permissão é um bloqueio.

## Armadilhas comuns

- **Aceitar "os testes passam" sem rodar.** Rode você; o resumo do agente descreve o que ele acha que fez.
- **Revisar só o código novo.** O estrago costuma estar no que **saiu**: testes, validações, tratamento de erro.
- **Sessão eterna.** Depois de dezenas de turnos, o custo sobe e as decisões do início se perdem. Feche a tarefa e abra outra.
- **Tarefa grande demais.** Um diff de 1.500 linhas não é revisado, é aprovado por cansaço. Quebre.

## Checklist de domínio

- [ ] Você escreve um pedido com resultado, escopo, restrições e critério de aceite verificável
- [ ] Você divide uma tarefa grande em partes independentes e sabe quais podem rodar em paralelo
- [ ] Você revisa um diff começando pelos testes e reconhece asserção enfraquecida, teste desabilitado e segredo
- [ ] Você estima como o custo cresce com o número de turnos e sabe três formas de reduzi-lo

## Para ir além

- [Claude Code: boas práticas](https://code.claude.com/docs/en/best-practices): como pedir, planejar, verificar e gerenciar o contexto.
- [Claude Code: gerenciar custos](https://code.claude.com/docs/en/costs): o que consome tokens, cache de prompt e como reduzir o gasto.
- [Claude Code: sub-agentes](https://code.claude.com/docs/en/sub-agents): delegar exploração sem encher o contexto principal.
- [MCP: Tools, considerações de segurança](https://modelcontextprotocol.io/specification/2026-07-28/server/tools): o que um cliente deve exigir antes de deixar uma ferramenta agir.
