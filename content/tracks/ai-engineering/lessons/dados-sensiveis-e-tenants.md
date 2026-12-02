> **Em uma frase:** dado pessoal e segredo vazam por quatro portas num app com LLM (o prompt, a resposta, o log e o cache), e a defesa é minimizar o que entra, redigir o que não precisa ir, validar o que parece dado sensível (para não acusar tudo) e particionar por tenant tudo que é compartilhado.

## O problema

Cada texto que seu app manda a um provedor de modelo é uma transferência de dados. Cada log guarda esse texto por semanas. Cada cache devolve respostas a quem fizer uma pergunta parecida. Se o cliente colou o CPF dele no chat, o CPF passou pelos quatro lugares, e qualquer um deles é um vazamento em potencial: o provedor (conforme contrato e retenção), a ferramenta de logs (com muito mais leitores que o banco de produção), a revisão humana de amostras e o cache da empresa vizinha.

Na LGPD, a ideia que importa aqui é a **minimização**: coletar e transmitir só o necessário para a finalidade. Para quem desenha o sistema, isso vira uma pergunta prática: o modelo precisa mesmo do CPF para responder, ou só precisa saber que existe um?

## Como funciona

### Redigir antes de enviar, reidentificar depois

A técnica é trocar o dado por um token (`[CPF_1]`), enviar o texto redigido, guardar o mapa token-valor só no seu lado e devolver o original quando a resposta volta. O modelo continua raciocinando ("o cliente com [CPF_1] pediu...") sem ver o dado.

O difícil é **não destruir texto legítimo**. Um regex de 11 dígitos acha CPF em todo número de pedido. A diferença está na validação: o CPF tem dois dígitos verificadores e o cartão obedece à soma de Luhn.

```python
import re


def cpf_valido(valor):
    d = re.sub(r"\D", "", valor)
    if len(d) != 11 or len(set(d)) == 1:
        return False
    nums = [int(c) for c in d]
    for n in (9, 10):
        soma = sum(nums[i] * (n + 1 - i) for i in range(n))
        if (soma * 10 % 11) % 10 != nums[n]:
            return False
    return True


def luhn_valido(valor):
    d = re.sub(r"[ -]", "", valor)
    total = 0
    for i, c in enumerate(reversed(d)):
        n = int(c) * (2 if i % 2 else 1)
        total += n - 9 if n > 9 else n
    return total % 10 == 0


for v in ["529.982.247-25", "12345678901", "111.111.111-11"]:
    print(v, cpf_valido(v))
for v in ["4111 1111 1111 1111", "4111 1111 1111 1112"]:
    print(v, luhn_valido(v))
# 529.982.247-25 True
# 12345678901 False
# 111.111.111-11 False
# 4111 1111 1111 1111 True
# 4111 1111 1111 1112 False
```

Os números acima são sintéticos, de teste. Repare no `111.111.111-11`: passa na aritmética, mas não é CPF. Cada regra de validação elimina uma classe de falso positivo, e falso positivo importa: se o alerta de PII dispara em todo número de pedido, a equipe aprende a ignorá-lo.

Nome de pessoa, endereço e "o gerente da filial de Campinas" **não** seguem formato. Regex não os pega; para eles você precisa de um modelo de reconhecimento de entidades, com taxa de erro própria. Seja claro com quem usa o sistema: a redação reduz o risco, não o zera.

### Segredos em prompt e log

Chave de API, token e senha seguem outra lógica: têm prefixos conhecidos (`AKIA`, `ghp_`), formatos (JWT) ou aparecem como `senha=...`. A varredura roda **antes** do envio ao modelo e **antes** de gravar o log, e mascara o valor deixando o nome do campo, para quem depurar saber que existia um segredo ali. O mesmo cuidado vale para o que o modelo **devolve**: ele pode repetir o segredo que viu no contexto.

### Tenants: o isolamento é estrutural

Em SaaS, o vazamento mais caro é entre clientes. Duas fontes aparecem sempre: o cache e o retrieval. A chave de cache precisa **conter o tenant de forma que não colida**:

```python
def chave_ingenua(tenant, pergunta):
    return f"{tenant}:{pergunta}"


def chave_segura(tenant, pergunta):
    return (tenant, pergunta)


a = ("acme", "x:y")
b = ("acme:x", "y")
print(chave_ingenua(*a) == chave_ingenua(*b))
print(chave_segura(*a) == chave_segura(*b))
# True
# False
```

Duas consultas de tenants diferentes geraram a mesma chave, e uma serviu a resposta da outra. O mesmo vale para o filtro no retrieval: filtre por tenant **antes** do top-k, na consulta ao índice, e nunca só no prompt ("use apenas dados desta empresa").

## Na prática

Um detalhe de quem opera: **o log é onde o dado vive mais tempo**. O prompt completo, com a pergunta do cliente e o contexto recuperado, vai para uma ferramenta de observabilidade com retenção longa e acesso amplo. Redija no ponto em que o log é escrito, não depois. E a amostra enviada para revisão humana (aula de avaliação) tem o mesmo problema: quem revisa vê o que o cliente digitou.

Decisões que merecem estar escritas: o que é enviado ao provedor, qual a retenção contratada (existem contratos sem retenção para uso via API), o que é logado, por quanto tempo, e quem acessa. Embeddings também são dado: há pesquisa mostrando que é possível reconstruir parte do texto original a partir do vetor, então um índice de documentos sensíveis merece o mesmo controle de acesso que o documento.

## Armadilhas comuns

- **Regex sem validação.** Cria falso positivo em escala e destrói o texto que o modelo precisava.
- **Redigir só a entrada.** O modelo pode devolver dado que viu no contexto; passe a saída pelo mesmo filtro.
- **Tenant opcional.** Função de cache ou busca que aceita `tenant=None` cedo ou tarde recebe `None` num caminho esquecido. Falhe fechado: sem tenant, erro.
- **Reidentificar às cegas.** Substitua só tokens que existem no mapa; o modelo pode inventar `[CPF_9]`.

## Checklist de domínio

- [ ] Você lista as quatro portas de vazamento de dado num app com LLM
- [ ] Você valida CPF e cartão em vez de casar só pelo formato
- [ ] Você explica por que filtro de tenant é aplicado antes do top-k e por que a chave de cache não é uma concatenação
- [ ] Você sabe o que a redação por regex **não** cobre

## Para ir além

- [OWASP GenAI, "Sensitive Information Disclosure"](https://genai.owasp.org/llmrisk/llm022025-sensitive-information-disclosure/): o risco, com cenários e mitigação.
- [OpenAI, guia "Your data" da plataforma](https://platform.openai.com/docs/guides/your-data): exemplo de como um provedor descreve retenção e uso de dados da API.
- [Python, módulo `re`](https://docs.python.org/3/library/re.html): lookarounds e limites, a base para regex de PII sem falso positivo por vizinhança.
