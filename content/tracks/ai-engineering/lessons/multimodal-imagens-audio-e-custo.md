> **Em uma frase:** imagem e áudio entram no modelo como tokens e como custo, então a pergunta certa não é "o modelo entende?" e sim "esta página, ou este minuto de áudio, precisa mesmo de um modelo multimodal, ou o texto e o OCR resolvem por uma fração do preço?".

## O problema

A demonstração é irresistível: você joga uma foto de recibo, um gráfico ou uma gravação de reunião no modelo e ele responde. Aí vêm 100 mil páginas por mês, e a fatura mostra o que a demonstração escondia: imagem custa muito mais que texto, a latência sobe, e a maior parte dessas páginas tinha texto perfeitamente extraível.

Multimodal é uma ferramenta de **exceção bem escolhida**. A engenharia está em saber quando ela paga a diferença.

## Como funciona

### Imagem vira tokens por área

O modelo não "vê" um arquivo: a imagem é cortada em trechos e cada trecho vira tokens, de modo que o custo cresce com a **área em pixels**, com um teto por lado: acima dele, o provedor redimensiona. Os números exatos mudam por provedor e por modelo (a documentação traz a tabela e o teto do lado maior), então use uma estimativa de ordem de grandeza e confira a tabela real antes de orçar.

```python
import math

PIXELS_POR_TOKEN = 750        # regra de bolso: o custo cresce com a área; confira a tabela do provedor
LADO_MAXIMO = 1568            # provedores redimensionam imagens maiores que um teto por lado


def tokens_de_imagem(largura, altura, lado_maximo=LADO_MAXIMO):
    escala = min(1.0, lado_maximo / max(largura, altura))
    w, h = int(largura * escala), int(altura * escala)
    return math.ceil(w * h / PIXELS_POR_TOKEN)


print(tokens_de_imagem(1000, 1000))     # 1334
print(tokens_de_imagem(2480, 3508))     # página A4 a 300 dpi, reduzida pelo teto: 2317
print(tokens_de_imagem(620, 877))       # a mesma página a 75 dpi: 725
```

Duas consequências práticas. Primeiro, mandar uma imagem enorme não melhora o que o modelo enxerga acima do teto: você só paga banda e latência a mais. Segundo, **reduzir demais** destrói o que importa (letra pequena em tabela); o ponto certo é o menor tamanho em que o texto continua legível, e isso se mede no seu conjunto de documentos.

### PDF para modelo: texto mais imagem

Alguns provedores aceitam o PDF inteiro e, por trás, processam cada página como imagem **e** como texto extraído. Isso é conveniente e útil para páginas com gráficos, mas você paga os tokens de imagem de todas as páginas, inclusive as que eram só texto. Dividir o arquivo e mandar como imagem só as páginas que precisam é uma otimização de custo direta.

### Áudio e fala

Há dois caminhos. No primeiro, **transcrever** (fala para texto) e trabalhar sobre o texto: barato, auditável (você guarda a transcrição e os tempos), serve a busca, resumo e extração. No segundo, mandar o áudio para um modelo que o entende diretamente: útil quando importa o **jeito** de falar (tom, hesitação) ou em conversas em tempo real, mas mais caro e mais difícil de depurar.

Para a maioria dos casos de negócio (reunião, ligação de suporte, ditado), o padrão é transcrever com carimbos de tempo, e depois aplicar tudo o que você já sabe sobre texto: chunking por trecho, extração, resumo com checklist. Os carimbos de tempo cumprem o papel que a página cumpre num PDF: é por eles que se cita "aos 12 minutos".

### Quando vale

| Entrada | Caminho padrão | Multimodal vale quando |
|---|---|---|
| Página com camada de texto | extração direta | o significado está no gráfico ou no layout |
| Scan limpo | OCR | tabela complexa, carimbo, manuscrito |
| Foto de objeto, tela, dano | modelo com visão | quase sempre: não há texto para extrair |
| Reunião gravada | transcrição, depois texto | o tom ou a emoção fazem parte do requisito |
| Atendimento por voz ao vivo | fala em tempo real | sempre, mas com limite de latência explícito |

## Na prática

Um modelo de custo ajuda a decidir antes de construir. Os preços abaixo são **ilustrativos**; troque pelos da tabela do provedor que você usa.

```python
# Preços ILUSTRATIVOS em centavos de real por unidade; troque pelos da tabela do provedor que você usa.
PRECO = {
    "texto_por_pagina": 0,          # camada de texto: só CPU
    "ocr_por_pagina": 0.2,
    "multimodal_por_pagina": 1.5,   # tokens de imagem + texto de saída, em média
    "transcricao_por_minuto": 0.6,
}


def custo_mensal(paginas, minutos_audio, fracao_ocr, fracao_multimodal):
    n_mm = paginas * fracao_multimodal
    n_ocr = paginas * fracao_ocr
    n_txt = paginas - n_mm - n_ocr
    return {
        "texto": n_txt * PRECO["texto_por_pagina"],
        "ocr": n_ocr * PRECO["ocr_por_pagina"],
        "multimodal": n_mm * PRECO["multimodal_por_pagina"],
        "audio": minutos_audio * PRECO["transcricao_por_minuto"],
    }


tudo_multimodal = custo_mensal(100_000, 2_000, 0, 1.0)
roteado = custo_mensal(100_000, 2_000, 0.15, 0.05)
for nome, c in (("tudo multimodal", tudo_multimodal), ("roteado", roteado)):
    total = sum(c.values()) / 100
    print(f"{nome:16} R$ {total:>9,.2f}  {c}")
# tudo multimodal  R$  1,512.00  {'texto': 0.0, 'ocr': 0.0, 'multimodal': 150000.0, 'audio': 1200.0}
# roteado          R$    117.00  {'texto': 0.0, 'ocr': 3000.0, 'multimodal': 7500.0, 'audio': 1200.0}
```

Com esses números fictícios, o roteamento por página reduz a fatura em mais de 90%. O que importa é a estrutura da conta: o custo é dominado pela **fração** de páginas que vão para o modelo mais caro, e é essa fração que a engenharia controla. Quando o orçamento aperta, rebaixe primeiro as páginas multimodais menos importantes para OCR em vez de falhar o lote.

Meça também a **qualidade por rota**: um conjunto de avaliação com páginas de cada tipo diz se o OCR basta para scans limpos e onde só o modelo com visão acerta. Sem isso, a decisão vira opinião.

## Armadilhas comuns

- **Mandar tudo para o modelo com visão "para garantir".** Custo e latência sobem e, para páginas de texto simples, a qualidade não melhora.
- **Imagem gigante sem redimensionar.** Banda, latência e risco de limite de requisição, sem ganho acima do teto do provedor.
- **Transcrição sem vocabulário.** Nomes próprios, siglas e números saem errados; passe um glossário ou dicas de contexto quando o provedor permitir e valide números como em qualquer extração.
- **Detalhe de produção:** imagens e voz carregam dado pessoal (rosto, documento, a voz em si). A política de retenção e de envio a terceiros precisa cobrir esses arquivos, não só o texto; e o áudio original costuma ser guardado por menos tempo que a transcrição.

## Checklist de domínio

- [ ] Você estima o custo de uma imagem pela área e conhece o efeito do teto por lado
- [ ] Você escolhe entre texto direto, OCR e modelo com visão por página
- [ ] Você decide entre transcrever o áudio e usar um modelo de áudio, e guarda os tempos
- [ ] Você monta uma conta de custo com preços do provedor e a fração por rota

## Para ir além

- [Visão na documentação da Anthropic](https://platform.claude.com/docs/en/build-with-claude/vision)
- [Imagens e visão na documentação da OpenAI](https://developers.openai.com/api/docs/guides/images-vision)
- [Fala para texto na documentação da OpenAI](https://developers.openai.com/api/docs/guides/speech-to-text)
- [Whisper: reconhecimento de fala robusto por supervisão em larga escala (arXiv)](https://arxiv.org/abs/2212.04356)
