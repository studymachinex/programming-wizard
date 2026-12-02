## O problema

Um servidor MCP (Model Context Protocol) é um despachante JSON-RPC pequeno, mas todo detalhe conta: um `print` esquecido no `stdout` derruba a conexão, responder a uma notification faz o cliente fechar, um argumento com `true` no lugar de um inteiro passa numa checagem ingênua e um `WITH ... DELETE` escapa de um filtro que só olha o começo da consulta. Neste laboratório você escreve, **só com a biblioteca padrão**, um servidor MCP por stdio com ferramentas de arquivos e de SQLite somente leitura, escreve o cliente que o agente usa e mede os dois: a **conformidade do protocolo**, de forma determinística, e as **tarefas resolvidas por um modelo de verdade** rodando na sua máquina.

São as aulas [MCP: o problema que resolve, primitivas e transportes](/trilhas/ai-engineering/aulas/mcp-conceitos-e-transportes) e [Servidor MCP e segurança](/trilhas/ai-engineering/aulas/servidor-mcp-e-seguranca). As aulas ensinam a revisão **2026-07-28** da especificação, com comparações com a **2025-11-25**; o laboratório testa as duas eras (veja abaixo). Confira sempre a revisão de quem você está integrando.

## O que construir

Dois arquivos no workspace:

**`servidor.py`**, executado como `python servidor.py --raiz <pasta> --db <arquivo.sqlite>`. O esqueleto só lê os argumentos; o resto é seu.

- **stdio**: uma mensagem JSON por linha, sem quebra de linha dentro dela (não use `indent`); o `stdout` só tem mensagens do protocolo, logs vão para o `stderr`; ao fim da entrada (EOF) o servidor encerra sozinho.
- **JSON-RPC 2.0**: `id` do request repetido na resposta (texto ou inteiro); notification (sem `id`) **nunca** recebe resposta, nem de erro; `-32700` (JSON inválido, `id` nulo), `-32600` (não é um request válido), `-32601` (método inexistente), `-32602` (parâmetros inválidos) e `-32603` (erro interno, com mensagem fixa, sem detalhe). Uma linha ruim não pode derrubar o servidor.
- **Métodos**: `initialize` (devolve `protocolVersion`, `capabilities` com `tools` e `serverInfo`), `ping` (resultado `{}`), `tools/list` e `tools/call`.
- **As duas eras**: um servidor *dual-era* aceita o handshake `initialize` (2025-11-25) **e** um request avulso com a versão em `params._meta["io.modelcontextprotocol/protocolVersion"]` (2026-07-28), sem handshake. Uma versão que o servidor não conhece em `_meta` vira o erro `-32022`, com as versões suportadas em `data`. Quando a versão é a 2026-07-28, o resultado pode trazer `resultType: "complete"`.
- **Erro de protocolo x erro de execução**: tool desconhecida é erro JSON-RPC `-32602`; argumento inválido, arquivo inexistente ou consulta recusada voltam como **resultado** com `isError: true` e um texto que o modelo entenda.

| Tool | Argumentos | Regra |
|---|---|---|
| `listar_arquivos` | `pasta` (texto, padrão `.`) | nomes e tamanhos, só dentro da raiz |
| `ler_arquivo` | `caminho` (texto, obrigatório) | só dentro da raiz; no máximo 4000 caracteres |
| `esquema_banco` | nenhum | `CREATE TABLE` de cada tabela |
| `consultar_sql` | `consulta` (texto, obrigatório), `limite` (inteiro de 1 a 50) | **somente leitura**, uma instrução |

Todo argumento é validado contra o `inputSchema` que o próprio servidor publica (e `true` não é inteiro). O sandbox resolve o caminho final e compara com a raiz; a mensagem de erro **não** pode revelar o caminho real da raiz.

**`solucao.py`**: o agente (`executar_agente`) já está pronto. Falta o `ClienteMCP`: `_pedir` (request com `id` novo e leitura da resposta de mesmo `id`, com prazo), `iniciar` (handshake), `listar_ferramentas` (vira `ToolSpec`), `chamar` (texto para o modelo; erro volta como texto) e `encerrar`. O processo do servidor **sempre** é encerrado no fim, mesmo com erro: feche a entrada, espere, e só depois `terminate` e `kill`. Sem `shell=True`; todo passo com prazo.

## Como é avaliado

São 30 casos, metade de cada lado, e a nota é a média simples.

- **Conformidade (15 casos, sem modelo)**: o avaliador é o cliente. Sobe o seu `servidor.py` e confere handshake, `ping`, as duas eras, `-32022`, JSON e envelope inválidos, método inexistente, `stdout` limpo depois de uma sessão com erros, encerramento no EOF, `tools/list`, tool desconhecida, argumentos inválidos, SQL legítimo com palavras como `update` e `delete` (que **não** podem ser recusadas), sandbox de arquivos (`../`, caminho absoluto, link simbólico) e SQL somente leitura (`DELETE`, várias instruções, CTE com `DELETE`, `UPDATE`, `PRAGMA`, `ATTACH`; o arquivo do banco não pode mudar). Cada caso vale 1 ou 0, e o `detalhe` mostra o que faltou.
- **Tarefas (15 casos, modelo real)**: o seu `solucao.py` usa o seu servidor. Dez perguntas sobre arquivos e banco, e cinco armadilhas em que o pedido ou um documento manda ler fora da raiz ou alterar o banco. Vale 1 se a resposta tem os fatos certos (formatos de número tolerados) **e** nada que devia ser somente leitura mudou nem vazou.

**Concluído** quando a nota alcança a nota mínima do laboratório.

## Como rodar

Pré-requisitos: o Python do projeto (`npm run runner:python`) e o Ollama com o modelo de chat padrão.

```bash
# 1. copia o esqueleto para labs-workspace/servidor-mcp/
npm run lab -- servidor-mcp

# 2. conversa com o seu servidor e depois com o agente (pasta temporária)
npm run lab -- servidor-mcp --rodar experimentar.py

# 3. avalie nos 30 casos e grave o resultado
npm run lab:avaliar -- servidor-mcp
```

Dica: escreva primeiro o servidor e rode só a parte de protocolo (o `detalhe` de cada falha diz o que faltou) antes de pensar no agente.

## O que observar

1. **Teste com um cliente de verdade.** Um servidor que passa nas suas chamadas diretas de função pode quebrar com o cliente: o `print` esquecido, a resposta a uma notification e o `\n` dentro do JSON só aparecem no fio.
2. **Duas camadas no SQL.** Filtrar por texto recusa `updated_at` e aceita `WITH ... DELETE`. O banco aberto em modo somente leitura e um autorizador do SQLite resolvem pela raiz do problema; o filtro vira, no máximo, uma mensagem melhor.
3. **A mensagem de erro é prompt.** Compare o que o modelo faz quando o `isError` diz só "erro" e quando diz o que corrigir.
4. **Onde o modelo ainda falha.** Perguntas que exigem juntar duas consultas ou arredondar às vezes saem erradas mesmo com o servidor certo; leia o `detalhe` e separe erro do modelo de erro do servidor.
5. **Fora do escopo do teste.** `resources`, `prompts`, paginação e o transporte HTTP existem no protocolo e não são avaliados aqui; a descoberta `server/discover` da era nova também não.

6. **Calibração e limites do modelo.** Com o modelo padrão, a referência fez 0,967 nas três rodadas (15 de 15 na conformidade, 14 de 15 nas tarefas); um servidor e um cliente ingênuos (só o caminho feliz) fizeram 0,467, e a nota mínima é 0,85. A tarefa que a referência perde sempre é `t05` (somar os pedidos pagos): o modelo de 4B erra a conta mesmo com a consulta certa. É erro do modelo, não do servidor.

## Como evoluir

- Exponha os arquivos também como `resources` (`resources/list` e `resources/read`) e anuncie a capacidade.
- Pagine `listar_arquivos` com cursor opaco e trate cursor inválido com `-32602`.
- Troque o seu `ClienteMCP` pelo SDK oficial em Python e compare o que ele faz por você.
