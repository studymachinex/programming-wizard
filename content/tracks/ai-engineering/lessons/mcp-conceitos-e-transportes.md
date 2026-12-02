> **Em uma frase:** o MCP (Model Context Protocol) é um protocolo aberto, em cima de JSON-RPC 2.0, para que qualquer aplicação com modelo (o *host*) use ferramentas, dados e prompts de qualquer servidor sem integração sob medida; quem escreve o servidor uma vez atende todos os clientes.

## O problema

Antes de um padrão, cada integração era um par: o assistente A fala com o GitHub de um jeito, o assistente B de outro, e cada novo sistema multiplica o trabalho (N aplicações vezes M sistemas). É o problema que o JDBC resolveu para bancos de dados em Java: você escreve contra uma interface, e o driver de cada banco faz o resto. O MCP faz isso para "o que o modelo pode usar": o servidor de arquivos, o de tickets e o de banco são escritos uma vez e funcionam no Claude Code, em editores e no agente que você mesmo construir. A conta cai de N×M para N+M.

> Versão da especificação usada nesta aula: **2026-07-28** (a mais recente publicada quando o módulo foi escrito), com comparações com a **2025-11-25**, que ainda é a que muitos servidores e SDKs falam. Confira sempre a revisão de quem você está integrando.

## Como funciona

### Três papéis e três primitivas

O **host** é a aplicação que o usuário vê (um editor, um agente). Dentro dele, um **cliente** MCP mantém a comunicação com um **servidor**. O servidor expõe três tipos de coisa, e a diferença é *quem decide usar*:

| Primitiva | O que é | Quem controla |
|---|---|---|
| **Tools** | funções que o modelo pode chamar (`ler_arquivo`, `criar_ticket`) | o modelo |
| **Resources** | dados identificados por URI (`file:///docs/guia.md`) | a aplicação |
| **Prompts** | modelos de mensagem com parâmetros | o usuário |

Tools são o que a aula de tool calling já mostrou; o MCP padroniza como elas são **descobertas** (`tools/list`) e **chamadas** (`tools/call`). Resources servem para dar contexto sem gastar uma chamada de ferramenta, e listas grandes são paginadas por cursor. Do lado do cliente existem recursos como *elicitation* (o servidor pede uma informação ao usuário); *sampling* e *roots* aparecem como obsoletos na revisão 2026-07-28.

### Transportes

O protocolo é o mesmo; o que muda é como as mensagens trafegam.

- **stdio**: o cliente inicia o servidor como processo filho e troca mensagens pela entrada e saída padrão. Uma mensagem por linha, **sem quebras de linha dentro dela**. Tudo que o servidor escreve no `stdout` precisa ser uma mensagem MCP válida; logs vão para o `stderr`.
- **Streamable HTTP**: cada mensagem é um `POST` para um único endpoint; é o transporte de servidores remotos, onde entram autenticação e autorização.

### Duas eras do protocolo

A revisão 2026-07-28 mudou o começo da conversa. Nas revisões até 2025-11-25 o cliente abre com `initialize` (versão, capacidades, identidade), o servidor responde, e o cliente confirma com `notifications/initialized`. Na 2026-07-28 **não há handshake**: cada request carrega versão e capacidades em `_meta`, e o servidor aceita ou rejeita cada um (`UnsupportedProtocolVersion`, código -32022, com a lista de versões suportadas em `data`). O resultado também ganhou o campo `resultType` (`"complete"`, e quem não o envia é tratado como completo). Um servidor pode ser *dual-era* e falar as duas.

```python
import json

def linha(msg: dict) -> str:
    """Uma mensagem stdio: JSON compacto, uma linha, terminada em \\n."""
    return json.dumps(msg, ensure_ascii=False, separators=(",", ":")) + "\n"

# era 2025-11-25: handshake explícito
legado = {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {
    "protocolVersion": "2025-11-25", "capabilities": {}, "clientInfo": {"name": "demo", "version": "1.0"}}}

# era 2026-07-28: versão e capacidades viajam em cada request
moderno = {"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {"_meta": {
    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
    "io.modelcontextprotocol/clientCapabilities": {}}}}

for nome, msg in [("legado", legado), ("moderno", moderno)]:
    texto = linha(msg)
    print(nome, len(texto), texto.count("\n"))
# legado 152 1
# moderno 171 1
```

O segundo ponto de atenção é o canal: o `stdout` é do protocolo.

```python
import json

def ler_stdout(linhas: list[str]) -> tuple[list[dict], list[str]]:
    """Separa mensagens válidas do lixo que o servidor escreveu no canal errado."""
    mensagens, lixo = [], []
    for l in linhas:
        try:
            obj = json.loads(l)
        except ValueError:
            obj = None
        if isinstance(obj, dict) and obj.get("jsonrpc") == "2.0":
            mensagens.append(obj)
        else:
            lixo.append(l.rstrip("\n"))
    return mensagens, lixo

saida = ['{"jsonrpc":"2.0","id":1,"result":{}}\n', "DEBUG: carregando índice...\n", '{"jsonrpc":"2.0","id":2,"result":{}}\n']
ok, ruim = ler_stdout(saida)
print(len(ok), ruim)
# 2 ['DEBUG: carregando índice...']
```

## Na prática

Escolha stdio para ferramentas locais (arquivos, git, banco de desenvolvimento): zero rede, o ciclo de vida do servidor é o do cliente. Escolha HTTP quando o servidor é compartilhado ou fica perto dos dados. Não crie um servidor MCP para o que é só uma função do seu próprio código: se só o seu agente vai usar, uma tool local é mais simples. O MCP compensa quando **mais de um cliente** vai consumir, ou quando outra equipe mantém o servidor.

**Detalhe de produção.** O erro mais comum em um servidor stdio novo é um `print()` esquecido: o cliente tenta decodificar a linha de debug como JSON-RPC e a conexão "morre" sem mensagem útil. Em qualquer servidor stdio, redirecione logs para `stderr` desde o primeiro dia e teste o servidor com um cliente real, não só com chamadas diretas de função.

## Armadilhas comuns

- **Misturar eras.** Código que espera `initialize` falha contra um servidor só 2026-07-28, e o contrário também. Detecte a era (o `server/discover` ou um request moderno) e guarde o resultado.
- **Mensagem com quebra de linha dentro.** `json.dumps` já escapa `\n` dentro de strings; o erro vem de formatar o JSON com `indent`.
- **Tratar toda tool de servidor externo como confiável.** Descrição e anotações vêm de terceiros; a próxima aula volta a isso.
- **Expor tudo.** Um servidor com 60 tools ocupa contexto em cada chamada ao modelo. Exponha o que a tarefa precisa.

## Checklist de domínio

- [ ] Você explica a diferença entre tools, resources e prompts pelo critério de quem controla
- [ ] Você descreve as regras de framing do stdio e por que `print` no `stdout` quebra um servidor
- [ ] Você sabe dizer o que mudou entre a 2025-11-25 e a 2026-07-28 no início da conversa
- [ ] Você decide quando MCP compensa e quando uma tool local basta

## Para ir além

- [Especificação do MCP, revisão 2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28): visão geral, versionamento e transportes.
- [MCP, revisão 2025-11-25: ciclo de vida](https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle): o handshake `initialize` clássico.
- [SDK oficial do MCP para Python](https://github.com/modelcontextprotocol/python-sdk): servidores e clientes em poucas linhas.
- [Especificação JSON-RPC 2.0](https://www.jsonrpc.org/specification): a base de tudo, curta e vale a leitura inteira.
