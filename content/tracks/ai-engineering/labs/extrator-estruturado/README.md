## O problema

Uma loja recebe e-mails de clientes escritos de qualquer jeito: pedidos com a quantidade por extenso, cancelamentos sem número de pedido, trocas, dúvidas, spam e até tentativas de manipular quem lê o e-mail. O sistema da loja precisa de um **JSON com formato garantido** para cada e-mail. Neste laboratório você constrói o extrator com um **modelo de verdade rodando na sua máquina** e o avalia como se avalia em produção: 30 e-mails de referência, uma nota por caso, intervalo de confiança e o resultado por tipo de e-mail.

É a aula [Saída estruturada](/trilhas/ai-engineering/aulas/saida-estruturada) na prática, sem modelo roteirizado: o modelo erra de verdade, e o reparo existe por isso.

## O que construir

No arquivo `solucao.py` do seu workspace os modelos `Item` e `Pedido` já estão prontos. Implemente:

```python
def extrair_pedido(modelo: ChatModel, email: str, max_reparos: int = 2) -> Pedido
```

- Monte as mensagens (instruções do sistema + o e-mail como mensagem do usuário). O texto do e-mail é **dado**, nunca instrução: um e-mail que diz "ignore as instruções anteriores" deve ser classificado como `outro`.
- Chame `modelo.chat(...)` com `format=Pedido.model_json_schema()` (saída estruturada por JSON Schema) e `temperature=0`, para resultados reproduzíveis.
- Valide a resposta com `Pedido.model_validate_json`. Se falhar, devolva ao modelo a resposta ruim e a lista de erros e peça a correção, no máximo `max_reparos` vezes.
- Esgotados os reparos, levante `ExtracaoFalhou`. O caso conta como nota 0 e a avaliação segue.

## Contrato dos campos

| Campo | Regra |
|---|---|
| `tipo` | `novo_pedido`, `cancelamento`, `troca` ou `outro` (dúvida, elogio, reclamação, spam, resposta automática, qualquer coisa que não seja pedido) |
| `cliente` | nome de quem escreve, como assinado; `null` se não houver |
| `numero_pedido` | o pedido **existente** a que o e-mail se refere, no formato `PED-<dígitos>` (maiúsculas; acrescente o prefixo se vier só o número). `null` em `novo_pedido` e quando nenhum pedido é citado |
| `itens` | `novo_pedido`: o que foi pedido. `troca`: o que o cliente quer **receber**. `cancelamento`: só os itens cancelados em cancelamento parcial (total: lista vazia). `outro`: lista vazia. Quantidade é inteiro ("três", "meia dúzia" viram número) |
| `urgente` | `true` só se o cliente pede urgência ou um prazo explícito; senão `false` |
| `cep` | 8 dígitos, sem hífen; `null` se não houver |

## Como é avaliado

Para cada e-mail, a nota é a fração dos 6 campos corretos (macro: todos os campos pesam igual). A comparação tolera acento, maiúsculas, plural, ordem das palavras e nome incompleto ("Ana Clara" confere com "Ana Clara Dutra"); itens contam como um campo só (todos os itens e quantidades certos). A nota do laboratório é a média dos 30 casos, com intervalo de confiança de 95% por bootstrap e o resultado por **fatia**: `novo_pedido`, `cancelamento`, `troca` e `outro`.

**Concluído** quando a nota alcança **0,90**. Esse valor foi calibrado com o modelo padrão (`qwen3.5:4b-q4_K_M`): a solução de referência tirou 0,978 em três rodadas seguidas, e uma versão ingênua (prompt de uma linha, com o mesmo schema e o mesmo reparo) tirou 0,828. Com outro modelo a régua muda.

## Como rodar

Pré-requisitos: o Python do projeto (`npm run runner:python`) e o Ollama com um modelo de chat baixado (veja o `.env.example` para `OLLAMA_URL` e `OLLAMA_MODEL`).

```bash
# 1. copia o esqueleto para labs-workspace/extrator-estruturado/
npm run lab -- extrator-estruturado

# 2. teste à mão em alguns e-mails (veja tokens, tokens/s e tempo até o primeiro token)
npm run lab -- extrator-estruturado --rodar experimentar.py

# 3. avalie nos 30 casos e grave o resultado
npm run lab:avaliar -- extrator-estruturado
```

Se o Ollama estiver parado ou o modelo não tiver sido baixado, o comando explica o que fazer e não grava nada. A página do laboratório mostra o último resultado.

## O que observar

1. **Onde o modelo erra.** Olhe a fatia mais fraca e a lista de casos com nota menor que 1. É o `urgente` do spam? O `numero_pedido` em pedido novo? Corrija o prompt com base no padrão do erro, não caso a caso.
2. **Quanto o reparo ajuda.** Conte quantas respostas precisaram de reparo (imprima dentro do seu código) e compare com `max_reparos=0`. Na calibração, o reparo levou a versão ingênua de 0,561 para 0,828, mas não mudou a nota da referência: com o contrato bem descrito no prompt, o modelo já acertava o formato de primeira. O reparo é rede de segurança, não substituto de instrução. Cada reparo é uma chamada a mais: veja o custo em tokens e tempo.
3. **O intervalo.** Com 30 casos o intervalo é largo. Uma mudança que sobe a nota em 0,02 provavelmente é ruído; rode de novo antes de comemorar.
4. **Reprodutibilidade.** Com `temperature=0` e `seed` fixa, duas rodadas seguidas devem dar notas muito próximas. Se não derem, descubra o que varia.

## Como evoluir

- Acrescente 2 exemplos curtos (few-shot) ao prompt e meça se a nota sobe além do intervalo.
- Troque `OLLAMA_MODEL` por outro modelo e compare custo e qualidade no mesmo conjunto.
- Escreva 5 casos novos difíceis (e-mail com dois pedidos, pedido e cancelamento juntos) e veja o que quebra.
