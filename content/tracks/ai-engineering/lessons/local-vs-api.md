> **Em uma frase:** modelo local e API não competem, se dividem o trabalho: o local ganha em privacidade, custo com volume alto e independência de rede; a API ganha em qualidade de ponta, disponibilidade e ausência de operação; e o desenho maduro **roteia** cada pedido pelo que ele exige.

## O problema

"Vamos rodar tudo local, é grátis" e "vamos usar só a API, é mais simples" são as duas frases mais perigosas do projeto. A primeira esquece o equipamento, a energia e o seu tempo; a segunda esquece que dado de cliente sai da sua infraestrutura a cada chamada. A decisão certa vem de cinco eixos medidos, não de preferência.

## Como funciona

| Eixo | Local | API |
|---|---|---|
| **Privacidade** | O dado não sai da máquina | O dado vai ao provedor: leia os termos de retenção e de uso para treino |
| **Custo** | Fixo alto, variável baixo | Só variável, por token |
| **Latência** | Sem rede; mas decode mais lento e fila de 1 GPU | Rede incluída; capacidade elástica |
| **Qualidade** | Limitada pelo que cabe no hardware | Acesso a modelos de ponta |

Mais dois eixos que aparecem depois do piloto: **disponibilidade** (quem atualiza, monitora e repõe a GPU quando falha?) e **controle** (versão do modelo fixa, sem descontinuação surpresa, contra a facilidade de trocar por um modelo melhor com uma linha).

### Custo: o fixo é diluído pelo volume

Custo local = fixo (equipamento rateado por mês, máquina ligada) + variável (energia extra enquanto gera). Quanto mais tokens você produz, menor o custo **por token**. Valores hipotéticos, para ver a forma da curva:

```python
def custo_por_1m(fixo_mes, variavel_por_1m, milhoes_de_tokens_mes):
    """Custo efetivo do local por 1 milhão de tokens: o fixo é diluído pelo volume."""
    return fixo_mes / milhoes_de_tokens_mes + variavel_por_1m


# Valores HIPOTÉTICOS: R$ 340/mês de custo fixo (equipamento + máquina ligada), R$ 0,80 por 1M de energia extra,
# e uma API a R$ 21 por 1M de tokens de saída (já contando a entrada proporcional)
API = 21.0
for volume in (1, 5, 15, 30):
    local = custo_por_1m(340, 0.80, volume)
    print(f"{volume:>2} M tokens/mês: local R$ {local:6.2f} por 1M | API R$ {API:5.2f} -> {'local' if local < API else 'API'} ganha")
print("equilíbrio:", round(340 / (API - 0.80), 1), "M tokens/mês")
# saída (executada): API ganha com 1, 5 e 15 M; local ganha com 30 M (R$ 12,13 por 1M); equilíbrio em 16,8 M
```

O ponto de equilíbrio é `fixo / (preço da API - custo variável local)`: o fixo, dividido pelo que você economiza em cada milhão de tokens. Abaixo dele a API é mais barata; acima, o local, **até o teto de capacidade** da máquina (as horas do mês limitam os tokens). A conta com o seu hardware e os preços do dia é o exercício de custo desta aula; não decore números de ninguém, porque preço de API e de energia mudam.

### Roteamento: a resposta de produção

O desenho que sobrevive é híbrido. A regra de privacidade vem **antes** de qualquer outra, e nunca é "melhor esforço":

```python
def destino(sensivel, local_ok, qualidade_alta):
    if sensivel:                                   # a regra de privacidade vem primeiro
        return "local" if local_ok else "bloqueado"
    if qualidade_alta:                             # tarefa difícil: modelo remoto mais capaz
        return "api"
    return "local" if local_ok else "api"          # tarefa simples: o barato primeiro, com fallback


print(destino(True, False, True), destino(False, False, False), destino(False, True, True))
# saída (executada): bloqueado api api
```

Dado sensível com o local fora do ar **falha** (ou entra em fila para depois); ele não "cai" para a API. Tarefa simples vai ao local e usa a API como fallback quando ele cai. Tarefa difícil vai direto à API.

## Na prática

Comece pelos dados: classifique o que o app manipula (público, interno, pessoal, segredo) e decida por nível o que pode sair. Isso é decisão de conformidade (LGPD, contratos) além de técnica: leve ao jurídico, não decida sozinho. Depois meça no **seu** caso: a qualidade do modelo local numa suíte de avaliação, o custo por mês com o volume esperado e a latência sob a carga real. O detalhe que só aparece em operação: a máquina ociosa à noite custa o mesmo, e o seu tempo de operação (atualizar o servidor, repor modelos, investigar um travamento) é o maior custo escondido do local. Em Java, a troca entre as duas pontas costuma ser configuração do cliente (Spring AI e LangChain4j têm integração com Ollama e com provedores compatíveis).

## Armadilhas comuns

- **Comparar o custo variável local com o preço da API** e esquecer o fixo e a operação.
- **Fallback que vaza.** O "cai para a API" não pode valer para dado sensível.
- **Presumir que o modelo local basta** sem avaliação na sua tarefa.
- **Dimensionar pelo uso médio.** O pico define a fila e o p95.
- **Número de preço escrito no código.** Preços e modelos mudam; configure.

## Perguntas de entrevista

**Quando você recomendaria modelo local em vez de API?** Quando o dado não pode sair, o volume é alto e estável (o fixo se dilui) ou a rede é um problema, e a qualidade do modelo local passa na avaliação.

**Como você decidiria o custo?** Fixo mais variável contra preço por token, achando o ponto de equilíbrio e o teto de capacidade; somo a operação.

**O que é um desenho híbrido?** Roteamento por sensibilidade, dificuldade e disponibilidade, com a regra de privacidade em primeiro lugar.

**O que você faz com dado sensível quando o local cai?** Falha ou enfileira; nunca envia ao remoto.

## Checklist de domínio

- [ ] Você compara local e API nos seis eixos, com medições
- [ ] Você calcula o ponto de equilíbrio e o teto de capacidade
- [ ] Você desenha o roteamento com a privacidade em primeiro lugar
- [ ] Você lista os custos escondidos do local

## Para ir além

- [Ollama: compatibilidade com a API da OpenAI (trocar de provedor pela URL)](https://docs.ollama.com/api/openai-compatibility)
- [Spring AI: chat com Ollama](https://docs.spring.io/spring-ai/reference/api/chat/ollama-chat.html)
- [Ollama: perguntas frequentes](https://docs.ollama.com/faq)
