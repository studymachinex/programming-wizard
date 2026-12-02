> **Em uma frase:** um PDF é um conjunto de instruções de desenho, não um texto; antes do modelo ler, você decide de onde vem o texto (camada de texto ou OCR), recupera a estrutura que o layout carrega (linhas, colunas, seções, páginas) e usa validadores para pegar o que o OCR errou.

## O problema

Você manda um PDF de proposta comercial para extração e o modelo devolve um item com o preço da coluna vizinha. O texto extraído tinha tudo, mas na ordem em que o PDF desenhou os caracteres, não na ordem de leitura. Em outro arquivo, o texto veio vazio: era um scan, só uma imagem por página. Em um terceiro, o cabeçalho "Proposta 2026 - Confidencial" aparece em todos os chunks e a busca devolve o cabeçalho como resultado mais relevante.

A causa é a mesma: o PDF guarda **onde** cada trecho é desenhado, e quase nada sobre o que ele **significa**. Parte do trabalho de engenharia de documentos é reconstruir esse significado antes de gastar tokens.

## Como funciona

### De onde vem o texto

| Origem | Como reconhecer | Custo e risco |
|---|---|---|
| Camada de texto | a extração devolve centenas de caracteres por página | quase grátis; ordem de leitura pode vir trocada |
| Scan sem texto | extração vazia ou quase vazia | OCR: barato, mas erra caracteres parecidos |
| Imagem com significado | gráfico, carimbo, tabela desenhada | modelo multimodal: caro (próxima aula) |

Decida **por página**, não por arquivo: um contrato digital costuma ter um anexo escaneado no final. Bibliotecas como pdfplumber e PyMuPDF dão, além do texto, os **blocos com coordenadas** (`x0, y0, x1, y1`) de cada palavra ou linha. Essas caixas são o que sobra de estrutura.

### Recuperar linhas e colunas pelas coordenadas

Uma tabela sem as bordas desenhadas vira, no texto corrido, uma sopa de células. As coordenadas resolvem: células da mesma linha têm centros verticais parecidos (com tolerância, porque o OCR treme alguns pixels), e a coluna é a faixa horizontal definida pelo cabeçalho.

```python
# (texto, x0, y0, x1, y1): o OCR devolve os blocos fora de ordem e com y levemente diferente por célula
blocos = [
    ("21,00", 250, 31, 310, 41), ("Cabo", 10, 30, 100, 40), ("Total", 240, 10, 310, 20),
    ("Item", 10, 10, 100, 20), ("10,50", 170, 28, 230, 38), ("Qtd", 110, 10, 150, 20),
    ("2", 115, 32, 145, 42), ("Preço", 160, 10, 230, 20),
]


def em_linhas(blocos, tolerancia=5):
    """Agrupa pelo centro vertical e ordena cada linha da esquerda para a direita."""
    linhas = []
    for b in sorted(blocos, key=lambda b: (b[2] + b[4]) / 2):
        centro = (b[2] + b[4]) / 2
        if linhas and abs(centro - linhas[-1]["centro"]) <= tolerancia:
            linhas[-1]["blocos"].append(b)
        else:
            linhas.append({"centro": centro, "blocos": [b]})
    return [[b[0] for b in sorted(l["blocos"], key=lambda b: b[1])] for l in linhas]


print(" ".join(b[0] for b in blocos))
# 21,00 Cabo Total Item 10,50 Qtd 2 Preço   <- a ordem em que o OCR entregou
for linha in em_linhas(blocos):
    print(linha)
# ['Item', 'Qtd', 'Preço', 'Total']
# ['Cabo', '2', '10,50', '21,00']
```

Esta versão é a mais curta possível. Os casos difíceis são **células mescladas** (um bloco cobre duas colunas), **células vazias** e **colunas levemente desalinhadas**: decida pela sobreposição horizontal com as colunas do cabeçalho, não pelo `x0` exato.

### Seções, páginas e cabeçalhos repetidos

Para citar ("cláusula 4.2, página 7") o chunk precisa carregar a seção e a página de onde veio. Cabeçalho e rodapé repetidos entram como ruído em todos os chunks; detecte as linhas que se repetem nas primeiras e últimas posições de várias páginas (trocando os dígitos, para `Página 3 de 10` e `Página 4 de 10` contarem como a mesma linha) e remova-as antes de dividir.

### Validadores pegam o que o OCR erra

OCR confunde `O` com `0`, `l` com `1`, `S` com `5`. Quando o campo tem uma regra (CNPJ, CPF, soma de itens), a regra vira detector e até corretor:

```python
def cnpj_valido(texto):
    d = [int(c) for c in texto if c.isdigit()]
    if len(d) != 14 or len(set(d)) == 1:
        return False

    def digito(nums, pesos):
        resto = sum(n * p for n, p in zip(nums, pesos)) % 11
        return 0 if resto < 2 else 11 - resto

    p1 = [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]
    return digito(d[:12], p1) == d[12] and digito(d[:13], [6] + p1) == d[13]


CONFUSOES = str.maketrans("OoIl|SB", "0011158")   # letras que o OCR troca por dígitos


def reparar_cnpj(texto):
    """Devolve o CNPJ válido, tentando desfazer as confusões típicas do OCR; None se não houver."""
    for candidato in (texto, texto.translate(CONFUSOES)):
        if cnpj_valido(candidato):
            return candidato
    return None


print(reparar_cnpj("11.222.333/0001-81"))   # 11.222.333/0001-81
print(reparar_cnpj("11.222.333/OOO1-81"))   # 11.222.333/0001-81  (O virou 0)
print(reparar_cnpj("11.222.833/0001-81"))   # None: um dígito errado de verdade, vai para revisão
```

Os dígitos verificadores tornam improvável que uma troca errada passe despercebida: só cerca de uma em cada cem combinações aleatórias de dígitos cai num CNPJ válido.

## Na prática

O pipeline que funciona: **classificar a página** (texto, scan, imagem relevante), **extrair com coordenadas**, **reconstruir estrutura** (tabelas, seções), **limpar repetições**, e só então montar o contexto para o modelo. Para tabelas, é comum entregar ao modelo a tabela reconstruída em Markdown ou CSV em vez do texto cru: o ganho de acerto em valores numéricos costuma ser maior que o de trocar de modelo.

Guarde sempre o par (documento, página, caixa) junto do dado extraído. É o que permite a interface mostrar o trecho original ao revisor, e é o que transforma "o modelo disse" em "está na página 7".

## Armadilhas comuns

- **Tratar o arquivo como um todo.** Misturas de texto digital e scan são comuns; decida por página.
- **Confiar na ordem do texto extraído.** Colunas e rodapés saem intercalados; use as coordenadas.
- **Cabeçalho repetido no índice.** Remova antes de fazer chunking, ou a busca premia o ruído.
- **Detalhe de produção:** a qualidade do OCR depende da resolução do scan (em geral, 300 dpi é um ponto de partida seguro). Fax e foto de celular derrubam a taxa de acerto, sobretudo em números, e o único alarme que você tem é o validador; sem regra de negócio, o erro passa.
- **Descartar a posição.** Sem página e caixa guardadas, a revisão humana fica lenta e a citação impossível.

## Checklist de domínio

- [ ] Você distingue camada de texto, scan e imagem com significado, e decide por página
- [ ] Você agrupa blocos com coordenadas em linhas e colunas, com tolerância
- [ ] Você remove cabeçalho e rodapé repetidos antes de dividir em chunks
- [ ] Você usa uma regra (dígito verificador, soma) para detectar erro de OCR

## Para ir além

- [pdfplumber: extração de texto e tabelas com coordenadas](https://github.com/jsvine/pdfplumber)
- [PyMuPDF: documentação](https://pymupdf.readthedocs.io/en/latest/)
- [pypdf: documentação](https://pypdf.readthedocs.io/en/stable/)
- [Tesseract: documentação (qualidade da imagem e configuração)](https://tesseract-ocr.github.io/tessdoc/)
