> **Em uma frase:** o Ollama roda modelos locais atrás de um servidor HTTP com duas APIs, a nativa (completa, com métricas de tempo) e uma compatível com a da OpenAI (para trocar de provedor mudando a URL), e o que você configura no servidor (contexto, `keep_alive`, fila) pesa tanto quanto o código do cliente.

## O problema

Você tem um app que fala com um provedor de API e quer testar um modelo local sem reescrever o cliente. Ou quer medir a velocidade de um modelo e não sabe onde o servidor informa os tempos. Ou o contexto do modelo "esquece" o início da conversa e você não sabe que o servidor cortou o prompt. Tudo isso se resolve conhecendo os dois endpoints e as poucas configurações que importam.

## Como funciona

O servidor escuta em `127.0.0.1:11434` por padrão (variável `OLLAMA_HOST` muda isso). A documentação oficial descreve duas formas de falar com ele:

| | API nativa (`/api/chat`) | Compatível com OpenAI (`/v1/chat/completions`) |
|---|---|---|
| Stream | NDJSON: um JSON por linha | SSE: linhas `data: ...` |
| Opções (`num_ctx`, `seed`) | Campo `options` | Só campos do padrão OpenAI |
| Métricas de tempo | Sim, na última linha | Formato OpenAI: `usage` com contagem de tokens |

Na API nativa, a linha final (`"done": true`) traz `prompt_eval_count`, `eval_count` e as durações `total_duration`, `load_duration`, `prompt_eval_duration` e `eval_duration`, **todas em nanossegundos**. A velocidade de geração é `eval_count / (eval_duration / 1e9)`. O código abaixo sobe um servidor falso em loopback com uma resposta gravada de exemplo (valores inventados, formato conforme a documentação) e lê o stream:

```python
import json
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.request import Request, urlopen

LINHAS = [  # resposta gravada de exemplo (valores inventados)
    {"model": "demo", "message": {"role": "assistant", "content": "Olá"}, "done": False},
    {"model": "demo", "message": {"role": "assistant", "content": ", mundo"}, "done": False},
    {"model": "demo", "message": {"role": "assistant", "content": ""}, "done": True, "done_reason": "stop",
     "total_duration": 2_600_000_000, "load_duration": 400_000_000,
     "prompt_eval_count": 26, "prompt_eval_duration": 120_000_000,
     "eval_count": 40, "eval_duration": 2_000_000_000},
]
COMPAT = {"model": "demo", "usage": {"prompt_tokens": 26, "completion_tokens": 40},
          "choices": [{"message": {"role": "assistant", "content": "Olá, mundo"}, "finish_reason": "stop"}]}


class Falso(BaseHTTPRequestHandler):
    def do_POST(self):
        self.rfile.read(int(self.headers["Content-Length"]))
        self.send_response(200)
        self.end_headers()
        if self.path == "/api/chat":
            for linha in LINHAS:
                self.wfile.write((json.dumps(linha) + "\n").encode())
        else:
            self.wfile.write(json.dumps(COMPAT).encode())

    def log_message(self, *args):
        pass


servidor = HTTPServer(("127.0.0.1", 0), Falso)
threading.Thread(target=servidor.serve_forever, daemon=True).start()
base = f"http://127.0.0.1:{servidor.server_port}"


def post(caminho, corpo):
    return urlopen(Request(base + caminho, json.dumps(corpo).encode(), {"Content-Type": "application/json"}))


corpo = {"model": "demo", "stream": True, "messages": [{"role": "user", "content": "oi"}],
         "options": {"num_ctx": 4096, "temperature": 0, "seed": 7}}
texto, final = "", {}
for linha in post("/api/chat", corpo):
    obj = json.loads(linha)
    texto += obj["message"]["content"]
    if obj["done"]:
        final = obj

print(texto)
print("tokens/s do decode:", final["eval_count"] / (final["eval_duration"] / 1e9))
print("tokens/s do prefill:", round(final["prompt_eval_count"] / (final["prompt_eval_duration"] / 1e9), 1))
print("carregar o modelo levou", final["load_duration"] / 1e9, "s")
# saída (executada): Olá, mundo / 20.0 / 216.7 / 0.4
```

A API compatível aceita `model`, `messages`, `temperature`, `top_p`, `max_tokens`, `seed`, `stop`, `response_format`, `tools` e `stream`, entre outros; a documentação lista como **não suportados** `tool_choice`, `logit_bias`, `n` e `user`. Mesmo servidor, outro caminho e outro formato:

```python
corpo = {"model": "demo", "messages": [{"role": "user", "content": "oi"}], "temperature": 0, "seed": 7}
resposta = json.load(post("/v1/chat/completions", corpo))
print(resposta["choices"][0]["message"]["content"], "|", resposta["usage"])
servidor.shutdown()
# saída (executada): Olá, mundo | {'prompt_tokens': 26, 'completion_tokens': 40}
```

## Na prática

**Contexto.** A API compatível não tem parâmetro de tamanho de contexto. Os caminhos documentados: `OLLAMA_CONTEXT_LENGTH` ao iniciar o servidor, `num_ctx` em `options` na API nativa, ou um **Modelfile** com `PARAMETER num_ctx` e `ollama create`:

```text
FROM llama3.2
PARAMETER num_ctx 8192
PARAMETER temperature 0.2
SYSTEM """Você responde em português, de forma concisa."""
```

(Nome de modelo e valores são exemplos; o formato vem da documentação do Modelfile.) Esse é o detalhe de produção: se o prompt passa do contexto configurado, o histórico é cortado e a qualidade cai **sem erro**. Registre `prompt_eval_count` em log e compare com o `num_ctx`.

| Variável | Efeito (padrão segundo a documentação) |
|---|---|
| `OLLAMA_KEEP_ALIVE` | Quanto tempo o modelo fica carregado ocioso (5 minutos) |
| `OLLAMA_NUM_PARALLEL` | Pedidos simultâneos por modelo (1 se não definida, na maioria dos backends) |
| `OLLAMA_MAX_QUEUE` | Pedidos esperando (512); passando disso, resposta `503` |
| `OLLAMA_KV_CACHE_TYPE` | Quantização do KV cache (`f16`; `q8_0` usa cerca da metade da memória) |

Fixe o nome **e a versão** do modelo em produção: trocar a variante muda o comportamento sem aviso. Em Java, equivale a apontar o cliente (Spring AI, LangChain4j) para a URL base do servidor compatível.

## Armadilhas comuns

- **Medir tempo com a primeira chamada.** Ela inclui `load_duration`; descarte-a (próxima aula).
- **Confiar no contexto padrão.** Defina e verifique.
- **Passar `logit_bias` ou `tool_choice` e achar que funcionou.** Falhe cedo no cliente, como no exercício.
- **Ignorar o `503`.** Fila cheia pede retry com backoff, não erro fatal.

## Perguntas de entrevista

**Como trocar o provedor remoto pelo Ollama sem mudar o código?** Aponto a URL base do cliente para `/v1` do servidor local e uso um modelo local, atento aos campos que a compatibilidade não cobre.

**Como medir os tokens por segundo?** Pela linha final da API nativa: `eval_count / (eval_duration / 1e9)`, com a duração em nanossegundos.

## Checklist de domínio

- [ ] Você distingue NDJSON (nativa) de SSE (compatível)
- [ ] Você calcula tokens/s e tempo de carga a partir dos campos finais
- [ ] Você define o contexto por Modelfile, `num_ctx` ou variável de ambiente
- [ ] Você sabe o que `OLLAMA_MAX_QUEUE` e `keep_alive` mudam

## Para ir além

- [Ollama: compatibilidade com a API da OpenAI](https://docs.ollama.com/api/openai-compatibility)
- [Ollama: referência do Modelfile](https://docs.ollama.com/modelfile)
- [Ollama: API de chat (campos e métricas)](https://docs.ollama.com/api/chat)
- [Ollama: perguntas frequentes (variáveis de ambiente)](https://docs.ollama.com/faq)
