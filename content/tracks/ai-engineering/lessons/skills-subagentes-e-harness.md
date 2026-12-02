> **Em uma frase:** um coding agent é um loop de modelo mais um **harness** que decide o que entra no contexto, quais ferramentas existem e o que exige permissão; *skills* e *sub-agentes* são as duas formas de não gastar contexto à toa: a primeira carrega instruções só quando servem, a segunda faz o trabalho barulhento em um contexto separado e devolve só o resumo.

## O problema

Você quer que o agente conheça o processo de release da equipe, o padrão de testes, o jeito de abrir PR, a convenção de migração de banco. Colocar tudo no prompt de sistema resolve no primeiro dia e custa em todo dia seguinte: 15 mil tokens de instruções entram em **cada** chamada ao modelo, a atenção do modelo se dilui, e metade do texto é irrelevante para a tarefa de hoje. O outro lado é a exploração: para responder "onde fica o cálculo de frete?" o agente abre 30 arquivos, e esses 30 arquivos ficam no histórico pelo resto da sessão, sendo reenviados a cada passo.

## Como funciona

### O harness em uma tabela

O "Claude Code", o Codex e ferramentas parecidas têm a mesma anatomia, e conhecê-la ajuda a configurar qualquer uma:

| Peça | O que faz |
|---|---|
| Loop | chama o modelo, executa as tool calls, devolve os resultados (como na aula de agentes) |
| Instruções do projeto | arquivo lido sempre (`CLAUDE.md`, `AGENTS.md`): comandos de build, convenções |
| Ferramentas | ler, buscar, editar arquivo, rodar comando, servidores MCP |
| Permissões | o que roda sem perguntar, o que pede confirmação, o que é negado |
| Gestão de contexto | resumir o histórico quando enche, limpar entre tarefas |

O arquivo de instruções do projeto é o único conteúdo "sempre presente": mantenha-o curto e factual. Tudo que é específico de uma tarefa deve ficar em outro lugar.

### Skills: divulgação progressiva

Uma skill é uma pasta com um `SKILL.md`: frontmatter YAML (`name`, `description`) seguido das instruções em markdown, mais scripts e arquivos de apoio opcionais. O harness mantém no contexto **só o nome e a descrição** de cada skill; o corpo só é lido quando a skill é ativada, porque o modelo (ou a pessoa, com um comando) decidiu que ela serve. Na documentação do Claude Code, a `description` é o que o modelo usa para decidir, e a lista de skills em contexto tem um limite de caracteres por entrada, justamente para limitar o custo.

Isso faz da `description` uma **regra de roteamento**, com os mesmos modos de falha de qualquer roteador: vaga demais ativa a skill errada; específica demais nunca ativa. Escreva o *quando usar* ("Use quando o usuário pedir revisão de pull request ou diff") e, se preciso, o *quando não usar*.

```python
from pwai import count_tokens

SKILLS = {
    "revisar-pr": ("Use quando o usuário pedir revisão de pull request ou diff de código",
                   "Leia o diff inteiro. " + "Cheque testes removidos, segredos, TODO. " * 60),
    "gerar-changelog": ("Gera o changelog a partir dos commits e tags de uma release",
                        "Liste os commits desde a última tag. " + "Agrupe por tipo e escreva em português. " * 80),
    "migrar-banco": ("Use ao criar ou revisar migrações de banco de dados",
                     "Toda migração tem rollback. " + "Nunca renomeie coluna em uma etapa só. " * 70),
}

catalogo = sum(count_tokens(f"- {nome}: {desc}") for nome, (desc, _) in SKILLS.items())
corpos = sum(count_tokens(corpo) for _, corpo in SKILLS.values())
ativada = count_tokens(SKILLS["revisar-pr"][1])
print("sempre no contexto:", catalogo)
print("se tudo fosse prompt:", catalogo + corpos)
print("com uma skill ativada:", catalogo + ativada)
# sempre no contexto: 73
# se tudo fosse prompt: 2678
# com uma skill ativada: 859
```

Cada skill custa algumas dezenas de tokens por chamada só por existir, então 80 skills mal descritas já viram um imposto fixo.

### Sub-agentes: contexto isolado

Um sub-agente é uma instância do modelo com **a própria janela de contexto**, prompt de sistema e conjunto de ferramentas. O agente principal delega uma tarefa em texto, o sub-agente trabalha (lê arquivos, roda buscas) e devolve uma **mensagem final**; nenhuma das leituras intermediárias entra no histórico principal. A documentação do Claude Code descreve exatamente isso: o sub-agente começa com contexto novo, sem ver a conversa nem os arquivos já lidos, e recebe só a mensagem de delegação.

```python
from pwai import count_tokens

arquivos_lidos = [f"def calcula_frete_{i}(peso, cep):\n    return peso * {i} + 0.5\n" * 25 for i in range(30)]
resumo = "O frete é calculado em src/frete/tabela.py:calcula_frete; o cep entra via src/api/pedidos.py."

sem_delegar = sum(count_tokens(a) for a in arquivos_lidos) + count_tokens(resumo)
delegando = count_tokens("Descubra onde fica o cálculo de frete e responda em duas frases.") + count_tokens(resumo)
print(sem_delegar, delegando)
# 17288 56
```

O ganho vem de uma regra de projeto: **o que volta é um resumo escrito para o próximo passo**, não os dados brutos. O custo é que o sub-agente só sabe o que está na mensagem de delegação: se ela diz "corrija o bug", ele não sabe qual.

## Na prática

Use **skill** para procedimento repetível que você quer ver aplicado no contexto da conversa principal (revisão de PR, padrão de commit). Use **sub-agente** para trabalho que produz muito texto intermediário e cujo resultado cabe em um parágrafo (exploração, pesquisa, revisão independente), ou quando você quer restringir ferramentas (um revisor só de leitura). Use o **arquivo de instruções** só para o que vale para todas as tarefas. E use **MCP** quando a capacidade é uma ação ou dado externo, não uma instrução.

**Detalhe de produção.** Skills com descrições parecidas competem: duas que mencionam "revisão" disparam juntas e dobram o contexto, ou a errada vence. Teste a ativação como se testa um classificador: uma lista de pedidos com a skill esperada (e pedidos que **não** devem ativar nenhuma) e rode quando editar uma descrição. O exercício do módulo faz isso com uma regra determinística.

## Armadilhas comuns

- **Instruções do projeto gigantes.** Um arquivo de 8 mil tokens lido em toda chamada custa mais do que parece. Mova o específico para skills.
- **Delegar sem contexto.** O sub-agente não vê a conversa. Inclua o objetivo, os arquivos relevantes e o formato esperado da resposta.
- **Pedir ao sub-agente a transcrição.** Se ele devolve tudo o que leu, você pagou o isolamento e não ganhou nada.
- **Skill como lugar de segredo.** O corpo da skill vai ao modelo e pode ir a logs; credenciais ficam fora.

## Checklist de domínio

- [ ] Você descreve as peças do harness de um coding agent e o que cada uma custa em contexto
- [ ] Você escreve um frontmatter de skill cuja descrição serve de regra de roteamento
- [ ] Você escolhe entre skill, sub-agente, arquivo de instruções e MCP para um caso concreto
- [ ] Você testa a ativação de skills com pedidos que devem e que não devem ativar

## Para ir além

- [Claude Code: skills](https://code.claude.com/docs/en/skills): formato do `SKILL.md`, campos do frontmatter e como a ativação funciona.
- [Claude Code: sub-agentes](https://code.claude.com/docs/en/sub-agents): contexto isolado, ferramentas por sub-agente e boas práticas de delegação.
- [Claude Code: MCP](https://code.claude.com/docs/en/mcp): como conectar servidores MCP a um coding agent.
- [Claude Code: gerenciar custos](https://code.claude.com/docs/en/costs): o que consome tokens em uma sessão.
