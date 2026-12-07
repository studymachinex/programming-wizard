## O problema

Uma API que chama o modelo e devolve o texto funciona na demonstração e quebra no primeiro dia de uso real. O Ollama demora, devolve 500, cai no meio de uma resposta, ou duas pessoas perguntam ao mesmo tempo para uma GPU que só atende uma. Nenhuma dessas falhas aparece no caminho feliz, e todas viram "o assistente travou" se a API não tiver sido escrita para elas. Neste laboratório você escreve, **só com a biblioteca padrão**, uma API de perguntas e respostas sobre as 42 políticas internas fictícias (`pwai.data.corpus_politicas()`) que chama o Ollama **e está pronta para operar**: contrato claro, vivo diferente de pronto, prazo e repetição com critério, recusa rápida quando está cheia, trace sem dado pessoal, custo por requisição e uma imagem Docker que não carrega segredo nem roda como root.

O conceito é a **operação**, não o framework: com FastAPI as rotas ficariam mais curtas (veja o fim do enunciado), mas cada decisão abaixo continuaria sendo sua. São as aulas [Confiabilidade: retries, timeouts, fallback e idempotência](/trilhas/ai-engineering/aulas/confiabilidade-retries-fallback), [Streaming na prática](/trilhas/ai-engineering/aulas/streaming-na-pratica), [Observabilidade de LLM](/trilhas/ai-engineering/aulas/observabilidade-de-llm), [Custo e latência](/trilhas/ai-engineering/aulas/custo-e-latencia), [Dados sensíveis](/trilhas/ai-engineering/aulas/dados-sensiveis-e-tenants) e [Arquitetura de referência e operação](/trilhas/ai-engineering/aulas/arquitetura-e-operacao), mais [Lançar com segurança](/trilhas/ai-engineering/aulas/lancar-com-seguranca) para o que vem depois do primeiro deploy.

## O que construir

No workspace há três coisas para você completar: `solucao.py` (a API), `Dockerfile` e `compose.yaml`. O `apoio.py` (recuperação lexical dos trechos e o prompt) e a pasta `dados/` já vêm prontos: a recuperação não é o assunto aqui. O esqueleto sobe, responde `/vivo` e recusa o resto com 501. O `Config` também já lê o ambiente.

### Configuração (só por variáveis de ambiente)

| Variável | Padrão | Para que serve |
|---|---|---|
| `HOST`, `PORT` | `127.0.0.1`, `8000` | onde escutar (no container, `HOST=0.0.0.0`) |
| `OLLAMA_URL`, `OLLAMA_MODEL` | `http://localhost:11434`, o modelo padrão | de onde vem a resposta |
| `TIMEOUT_MODELO_S` | `60` | prazo **total** da chamada ao modelo, tentativas incluídas |
| `MAX_TENTATIVAS` | `2` | tentativas **no total** (`1` = nunca repete); `ESPERA_RETRY_S` é a base do backoff |
| `MAX_CONCORRENCIA` | `1` | perguntas ao modelo ao mesmo tempo |
| `MAX_PERGUNTA_CHARS`, `MAX_CORPO_BYTES` | `500`, `16384` | limites de entrada |
| `TRACE_ARQUIVO`, `TRACE_SAL` | `traces/trace.jsonl`, sorteado | onde gravar o trace e a chave do hash |
| `PRECO_ENTRADA_USD_MILHAO`, `PRECO_SAIDA_USD_MILHAO` | `0`, `0` | preço em US$ por milhão de tokens |
| `PRAZO_ENCERRAMENTO_S` | `20` | quanto esperar as requisições em andamento ao encerrar |

### Contrato HTTP

Toda resposta, de sucesso ou de erro, leva o cabeçalho `X-Request-Id`. Erro tem sempre a forma `{"id": "...", "erro": {"codigo": "...", "mensagem": "..."}}`.

| Rota | Faz | Respostas |
|---|---|---|
| `POST /perguntar` | `{"pergunta": "...", "stream": false}` | `200` `{id, resposta, trechos, modelo, prompt_versao, degradado: false, uso: {tokens_entrada, tokens_saida, custo_usd}}`; `400` JSON inválido ou que não é objeto; `422` campo ausente, em branco ou de tipo errado; `413` pergunta acima do limite ou corpo declarado acima do limite; `429` cheia (com `Retry-After`); `502`/`503`/`504` falha do modelo; `503` encerrando |
| `POST /perguntar` com `"stream": true` | NDJSON (`application/x-ndjson`), um objeto JSON por linha | `{"delta": "texto"}` por pedaço e, no fim, `{"fim": true, id, trechos, modelo, prompt_versao, degradado, uso}`. Se o modelo cai depois de pedaços já enviados: última linha `{"erro": {...}}`, nunca um `fim` |
| `GET /vivo` | o processo responde | `200` `{"status": "vivo"}`; **nunca** consulta o modelo |
| `GET /pronto` | pode receber perguntas | `200` `{"pronto": true}`; `503` `{"pronto": false, "motivo": "..."}` se o Ollama não responde, se o modelo configurado não está baixado ou se o processo está encerrando |
| `GET /metricas` | contadores em JSON | `requisicoes_total`, `por_status`, `em_andamento`, `recusadas_total`, `erros_modelo_total`, `tentativas_extras_total`, `latencia_ms` (`p50`, `p95`), `tokens_entrada_total`, `tokens_saida_total`, `custo_usd_total` (contam só `POST /perguntar`) |

**Leia o corpo antes de recusar.** Se a API responde `429`, `405` ou `503` e fecha a conexão com bytes do pedido ainda por ler, o sistema operacional corta a conexão e o cliente às vezes perde a resposta que você já escreveu. É uma falha intermitente, que some quando você vai depurar. Leia o corpo primeiro, desde que ele caiba em `MAX_CORPO_BYTES`; acima disso, recuse pelo `Content-Length`, sem ler.

Rota inexistente dá `404` e método errado dá `405` com `Allow`. O `id` de entrada só vale se for simples (`[A-Za-z0-9._-]`, até 64 caracteres); senão a API gera um. Um id longo ou cheio de caracteres estranhos, gravado sem filtro, vira lixo (ou uma linha forjada) no log de quem lê o seu trace.

### O que cada peça precisa fazer

1. **Vivo e pronto são perguntas diferentes.** Vivo é "o processo responde" e decide se reinicia. Pronto é "consigo atender agora" e decide se manda tráfego: o Ollama responde **e** o modelo está baixado (`/api/tags`). A sonda tem prazo curto, porque um `/pronto` que fica pendurado esperando o Ollama é pior que um `503`.
2. **Degradação explícita.** Com o Ollama fora do ar o processo continua vivo, deixa de ficar pronto e `/perguntar` responde rápido com um **erro claro** (`502`/`503`/`504` com `erro.codigo`) **ou** com uma **resposta alternativa sinalizada** (`200` com `degradado: true`). Os dois valem; o que não vale é travar ou devolver `200` como se estivesse tudo bem. A mensagem é para o cliente: não leva o texto de erro do Ollama, o endereço dele nem uma pilha (isso vai para o trace).
3. **Prazo, repetição e o que é seguro repetir.** O prazo vale para a chamada inteira, não por leitura de socket. Repita só o que é seguro e útil: falha de conexão e `5xx` do servidor de modelos, **antes** de qualquer pedaço ter saído para o cliente. Não repita `4xx` (dá o mesmo erro), nem timeout (o modelo pode continuar ocupando a GPU), nem um stream que já entregou texto (duplicaria). Use backoff com jitter e respeite `MAX_TENTATIVAS` exatamente.
4. **Concorrência.** A GPU é uma só: ao chegar em `MAX_CONCORRENCIA` a API **recusa na hora** com `429` e `Retry-After`, em vez de enfileirar em silêncio (fila escondida vira timeout). `/vivo`, `/pronto` e `/metricas` continuam respondendo com a API cheia. A vaga volta **sempre**: depois de erro do modelo, de timeout e de cliente que desistiu no meio do stream.
5. **Encerramento limpo.** No `SIGTERM` (no Windows, `Ctrl+Break`, que chega como `SIGBREAK`): `/pronto` passa a `503`, perguntas novas são recusadas com `503`, as que estão em andamento terminam (até `PRAZO_ENCERRAMENTO_S`) e o processo sai com código `0`.
6. **Trace por requisição**, uma linha JSON em `TRACE_ARQUIVO` para cada `POST /perguntar`, inclusive as recusadas e as que falharam: `ts`, `id`, `rota`, `status`, `latencia_ms`, `stream`, `modelo`, `prompt_versao`, `tokens_entrada`, `tokens_saida`, `custo_usd`, `tentativas`, `erro` (código ou `null`), `etapas` (lista de `{"nome", "ms"}` com pelo menos `recuperacao` e `modelo`) e, se quiser, `pergunta_chars` e um hash **com chave** da pergunta. **Nunca** o texto da pergunta nem da resposta, nem CPF, e-mail ou telefone, nem no trace nem na saída do processo. Um stream cortado no meio tem `status` 200 e `erro` preenchido (e, se você escolher a resposta alternativa em vez do erro, o trace tem `erro` com o código ou `degradado: true`).
7. **Custo estimado** por requisição: `(tokens_entrada × preço_entrada + tokens_saida × preço_saída) / 1.000.000`, com os tokens que o Ollama informa (`prompt_eval_count` e `eval_count`) e o preço vindo do ambiente. Vai em `uso.custo_usd`, no trace e somado em `/metricas`. Uma falha sem tokens custa `0`. O modelo é local, então o preço é uma **estimativa para comparar** com a API paga que você usaria no lugar.

### Empacotar: `Dockerfile` e `compose.yaml`

- **Dockerfile**: imagem base com **versão fixa** (nunca `latest`); copie só `solucao.py`, `apoio.py` e `dados/`; `USER` sem privilégio; `CMD` na **forma de lista** (`["python", "solucao.py"]`): na forma de texto o Docker roda `sh -c` e o sinal de encerramento nunca chega ao Python; nenhum `ENV` ou `ARG` com segredo.
- **compose.yaml**: serviço `api` com `healthcheck` explícito (`/vivo` ou `/pronto`, com `interval`, `timeout` e `retries`; a imagem `python:slim` não tem `curl`, então use o próprio Python); limites de memória e de CPU; configuração por variáveis de ambiente (com `HOST=0.0.0.0` dentro do container); a porta publicada **só no loopback** (`127.0.0.1:8000:8000`); e nenhum segredo literal no arquivo.
- **O Ollama: no host ou como serviço opcional?** Rode **no host** por padrão: ele usa a GPU direto, os modelos baixados já estão lá (são vários GB) e um container novo exigiria o runtime de GPU configurado no Docker. Por isso a API chama `http://host.docker.internal:11434` (o Docker Desktop e o Rancher Desktop já criam esse nome; para o Linux, veja "Se `/pronto` disser que o servidor de modelos não responde"). Mas o compose também define o serviço `ollama` atrás de um **profile** (`--profile ollama`), com healthcheck, e a API declara `depends_on: ollama: condition: service_healthy` com `required: false`: sem o profile a dependência é ignorada, com o profile a API espera o Ollama ficar saudável. É a diferença entre "subiu" e "está pronto" que você acabou de implementar em `/pronto`, agora no orquestrador.

## Como é avaliado

São 46 casos de uma verificação cada (1 ou 0, o `detalhe` diz o que faltou), em sete fatias.

O avaliador sobe o **seu `solucao.py` como processo local**, em porta livre de loopback, só com variáveis de ambiente, e o testa por fora, por HTTP. Para as falhas, ele aponta a API para um servidor no formato do Ollama que **ele controla por eventos**: bloqueia até ser liberado, devolve 500, fecha a conexão no meio, segura o resto de um stream, ou simplesmente não existe (porta fechada). Nada depende da velocidade da sua máquina: as condições de corrida são provocadas por eventos (por exemplo, "só depois que o modelo recebeu a chamada eu mando a segunda pergunta"), e as esperas são por estado, com prazos folgados só para não esperar para sempre. Os processos e as pastas temporárias são limpos no fim, inclusive os filhos no Windows.

| Fatia | Casos | O que verifica |
|---|---|---|
| `contrato` | 8 | resposta de sucesso completa, JSON inválido (400), campos inválidos (422), limite de tamanho (413) e corpo declarado enorme sem esperá-lo, 404/405, **streaming de verdade** (o primeiro pedaço chega antes de o modelo terminar) e `/metricas` |
| `saude` | 4 | `/vivo` sem tocar no modelo, `/pronto` 200, `/pronto` 503 com o modelo ausente e `/pronto` que não trava com o Ollama pendurado |
| `degradacao` | 9 | Ollama que cai com a API em pé e que volta sem reinício, timeout que devolve a vaga, repetição de falha passageira, repetição **limitada** (`MAX_TENTATIVAS` exato), nada de repetir `4xx` nem stream já iniciado, stream cortado no meio e erro sem vazamento |
| `concorrencia` | 5 | recusa rápida com `429` e `Retry-After`, `/vivo` e `/metricas` com a API cheia, limite configurável, vaga devolvida (erro, validação, cliente que some) e encerramento limpo |
| `trace` | 7 | id propagado, gerado e único, id hostil trocado, campos do trace, trace também das falhas, **nenhum dado pessoal em claro** (CPF, e-mail, telefone, nome, texto da pergunta e da resposta, no trace e na saída do processo) e custo com preço configurável |
| `empacotamento` | 8 | Dockerfile (base fixa, cópias, `CMD` em lista, `USER`), segredos, healthcheck, dependência por saúde, limites, configuração por ambiente e porta no loopback |
| `qualidade` | 5 | **modelo real**: a resposta, por trás da sua API, traz os fatos-chave e o trecho de origem (um dos casos é em stream) |

**`empacotamento` não sobe container nem faz build.** Se o Docker estiver instalado, o avaliador roda `docker compose config --format json`, que só lê e normaliza a configuração, e lê o `Dockerfile` como texto. Sem Docker, o `compose.yaml` é lido por um leitor de YAML simplificado (suficiente para o subconjunto que um compose usa), com um aviso no terminal: você **não é reprovado por não ter Docker**, só a leitura é menos rigorosa. O que só aparece subindo de verdade está no passo 4 abaixo, fora da nota.

**Concluído** quando a nota alcança a nota mínima do laboratório.

## Como rodar

Pré-requisitos: o Python do projeto (`npm run runner:python`) e o Ollama com o modelo de chat padrão. O Docker só é necessário para o passo 4.

```bash
# 1. copia o esqueleto para labs-workspace/app-em-producao/
npm run lab -- app-em-producao

# 2. sobe a sua API e conversa com ela (modelo real, depois "Ollama fora do ar")
npm run lab -- app-em-producao --rodar experimentar.py

# 3. avalie nos 46 casos e grave o resultado (leva alguns minutos)
npm run lab:avaliar -- app-em-producao
```

**4. Suba de verdade (opcional, fora da nota).** Na pasta do workspace:

```bash
docker compose up --build            # Ollama no host
docker compose ps                    # a coluna STATUS mostra (healthy) quando o healthcheck passa
curl http://127.0.0.1:8000/pronto
curl -X POST http://127.0.0.1:8000/perguntar -H "Content-Type: application/json" -d '{"pergunta": "Quanto é o vale-refeição?"}'
docker compose stop                  # o tempo até parar mostra se o SIGTERM chegou ao Python
```

No Windows, use `curl.exe` (no PowerShell, `curl` é outro comando) e mande o corpo por arquivo: um acento passado direto no `-d` chega à API em outra codificação e volta como `json_invalido`. Grave o JSON num arquivo UTF-8 e troque o `-d '...'` por `--data-binary @pergunta.json`.

O que observar: o container fica `healthy` mesmo com o Ollama parado (o healthcheck da API é `/vivo`) e `/pronto` mostra `503`; `docker compose exec api id` mostra um usuário sem privilégio; o trace fica no volume `traces`; `docker compose stop` termina em segundos e não em 30 (se demorar o prazo todo, o seu `CMD` está engolindo o sinal). Com o Ollama dentro do compose: `OLLAMA_URL=http://ollama:11434 docker compose --profile ollama up --build`. O volume do serviço começa vazio, então `/pronto` responde `503` dizendo que o modelo não está baixado até você rodar `docker compose exec ollama ollama pull qwen3.5:4b-q4_K_M`. Sem GPU configurada no Docker ele roda na CPU: a primeira pergunta demora mais, enquanto o modelo carrega. A imagem `ollama/ollama` ocupa cerca de 8,5 GB, além dos modelos.

**Se `/pronto` disser que o servidor de modelos não responde** com o Ollama ligado no host, o container não está chegando até ele:

- **Docker Desktop ou Rancher Desktop:** não use `extra_hosts` com `host-gateway`. O nome `host.docker.internal` já aponta para a sua máquina; no Rancher Desktop, a linha o troca pelo endereço da rede interna do Docker, onde não há Ollama.
- **Linux com o Docker Engine:** o nome não existe, então acrescente `extra_hosts: ["host.docker.internal:host-gateway"]`. Isso não basta: por padrão o Ollama só escuta em `127.0.0.1`, e o container chega pela rede do Docker. Faça-o escutar nesse endereço (`OLLAMA_HOST=172.17.0.1`, o padrão da rede `docker0`; confira com `ip addr show docker0`). Evite `0.0.0.0`: o Ollama não tem senha, e a rede inteira passaria a usar o seu modelo.

## O que observar

1. **Vivo não é pronto.** Reiniciar um processo porque o Ollama caiu não conserta o Ollama e derruba as requisições em andamento. Cada pergunta, um sinal: `/vivo` para reiniciar, `/pronto` para rotear.
2. **A recusa rápida é um recurso.** Compare uma API que enfileira (o segundo usuário espera o primeiro, e o terceiro, e o quarto, até estourar o timeout de todos) com uma que devolve `429` e `Retry-After`: quem recebe a recusa decide; quem fica na fila não decide nada.
3. **Repetir é decidir.** Cada tentativa extra num modelo que já está sobrecarregado é mais carga. Por isso o limite exato, o backoff com jitter e a lista do que não se repete. Um stream que já entregou texto e é repetido entrega o começo duas vezes.
4. **O erro é interface.** A mensagem do cliente diz o que aconteceu e o que fazer; o detalhe (texto do Ollama, endereço, pilha) vai para o trace. O avaliador procura o endereço do servidor de modelos na sua resposta de erro.
5. **Um hash não anonimiza sozinho.** O hash de uma pergunta curta, sem chave, é descoberto testando candidatos. Com chave (HMAC) e sal fora do código ele serve para achar repetições sem expor o conteúdo. E é preciso olhar também o que o processo imprime: um `print` de depuração esquecido vaza tanto quanto o trace.
6. **Um relógio não é um teste.** Para testar a concorrência sem `sleep`, o avaliador segura a primeira pergunta num evento e só depois manda a segunda. Faça o mesmo nos seus testes.
7. **Calibração e limites do modelo.** Com o modelo padrão, a referência fez 1,000 nas três rodadas (46 de 46: as cinco perguntas ao modelo real trouxeram os fatos e o trecho certo nas três); uma API ingênua, que só chama o modelo e devolve o texto, fez 0,109 (5 de 46: as perguntas ao modelo e o `/vivo`). A nota mínima é 0,85. Como a referência não perdeu nenhum caso, não há erro de modelo a separar do seu: se um caso de `qualidade` falhar com a sua API, leia o `detalhe` (o fato que faltou e o que o modelo respondeu) e confira se o prompt e os trechos chegaram como você esperava. Como tudo o mais é determinístico, uma falha nas outras fatias é sempre da API.

## Como evoluir

- Troque o servidor por **FastAPI** (com `uvicorn`): as rotas, a validação (pydantic) e o `X-Request-Id` viram middleware e modelos declarativos. O que não muda: o prazo total, a lista do que se repete, o semáforo com recusa rápida, o trace sem dado pessoal e o encerramento limpo, que o servidor ASGI faz de um jeito diferente e você ainda precisa testar.
- Exponha `/metricas` no formato de texto do **Prometheus** (contadores e histograma de latência) e desenhe o alerta de `erros_modelo_total` e de `p95`.
- Troque o JSONL por spans **OpenTelemetry** (um span por etapa, com os atributos `gen_ai.*` da aula de observabilidade) e envie para um coletor.
- Implemente a **resposta alternativa**: com o modelo fora, devolver os trechos recuperados com `degradado: true` (a recuperação é local e não precisa do modelo) e contar isso em `/metricas`.
- Coloque um **disjuntor** na frente do Ollama: depois de N falhas seguidas, deixe de chamar por um tempo e responda a degradação na hora, em vez de gastar o prazo de cada pergunta descobrindo que ele continua fora.
