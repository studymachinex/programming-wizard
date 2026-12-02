> **Em uma frase:** o chunk é a unidade que o RAG indexa, recupera e cita; quebrar o documento em pedaços que fazem sentido sozinhos, com metadados e um identificador estável, vale mais do que qualquer ajuste de modelo que venha depois.

## O problema

A busca devolve **chunks**, não documentos. Se o chunk corta a frase no meio, a evidência chega quebrada ao modelo. Se é grande demais, o vetor vira uma média de assuntos e nenhuma pergunta casa bem com ele; se é pequeno demais, o trecho perde o contexto ("o limite é R$ 650" de quê?). Antes de procurar um embedding melhor, olhe os seus chunks: é o ajuste de maior retorno em quase todo RAG.

## Como funciona

### O jeito ingênuo e o que ele quebra

Fatiar de N em N caracteres é uma linha de código, e produz isto:

```python
from pwai.data import corpus_politicas

texto = next(c["text"] for c in corpus_politicas() if c["id"] == "POL-008")
for i in range(0, len(texto), 70):
    print(repr(texto[i : i + 70]))
# 'Despesas a reembolsar devem ser lançadas no sistema financeiro em até '
# '30 dias corridos após a data do gasto. Pedidos fora desse prazo só são'
# ' aceitos com justificativa da gestão.'
```

O prazo de 30 dias ficou na segunda fatia, separado de "lançadas no sistema financeiro em até", e a justificativa foi partida em duas. Uma busca por "prazo para lançar reembolso" pode recuperar só a primeira fatia e o modelo responde sem o número.

### Respeitar fronteiras e sobrepor

A regra básica é agrupar **frases inteiras** até um limite de tokens e repetir as últimas frases do chunk anterior no começo do seguinte (sobreposição, ou *overlap*), para que uma informação na fronteira apareça inteira em pelo menos um chunk:

```python
import re
from pwai import count_tokens

texto = (
    "Despesas a reembolsar devem ser lançadas no sistema financeiro em até 30 dias corridos após a data do gasto. "
    "Pedidos fora desse prazo só são aceitos com justificativa da gestão. "
    "Todo reembolso exige nota fiscal ou recibo legível com CNPJ e data."
)


def chunk_frases(texto, max_tokens, sobreposicao=0):
    frases = re.split(r"(?<=[.!?])\s+", texto.strip())
    chunks, atual, tam = [], [], 0
    for frase in frases:
        t = count_tokens(frase)
        if atual and tam + t > max_tokens:
            chunks.append(" ".join(atual))
            ficam, k = [], 0
            for anterior in reversed(atual):
                n = count_tokens(anterior)
                if k + n > sobreposicao:
                    break
                ficam.insert(0, anterior)
                k += n
            atual, tam = (ficam, k) if k + t <= max_tokens else ([], 0)
        atual.append(frase)
        tam += t
    chunks.append(" ".join(atual))
    return chunks


for c in chunk_frases(texto, max_tokens=52, sobreposicao=20):
    print(count_tokens(c), "|", c)
# 50 | Despesas a reembolsar ... após a data do gasto. Pedidos fora desse prazo só são aceitos com justificativa da gestão.
# 39 | Pedidos fora desse prazo só são aceitos com justificativa da gestão. Todo reembolso exige nota fiscal ou recibo legível com CNPJ e data.
```

A frase do meio aparece nos dois chunks. O custo da sobreposição é indexar mais texto; um valor de 10% a 20% do tamanho do chunk costuma bastar.

### Chunking por estrutura e metadados

Documentos reais têm títulos, listas e tabelas. Cortar **nas fronteiras de título** e herdar o caminho (`Viagens > Hospedagem`) dá ao chunk o contexto que ele perderia sozinho. Esse caminho vira metadado (para filtrar, para citar) e pode ser prefixado ao texto antes de gerar o embedding. Cuidado com um falso positivo clássico: `# instale as dependências` dentro de um bloco de código **não** é título.

Todo chunk precisa de metadados mínimos: id do documento, caminho de títulos, data, versão e permissões. Acrescentar permissões e data só depois, quando o índice já tem 5 milhões de chunks, significa reindexar tudo.

### Atualização incremental por hash

O corpus muda. Reindexar tudo a cada edição custa embeddings e tempo; esquecer de apagar os chunks velhos deixa **duas versões** da política vivas no índice. A saída é derivar o id do chunk do **conteúdo**:

```python
import hashlib


def chunk_id(doc_id, texto):
    return f"{doc_id}:{hashlib.sha1(texto.encode('utf-8')).hexdigest()[:8]}"


v1 = ["Prazo de 30 dias.", "Pagamento na folha seguinte.", "Guarde a nota fiscal."]
v2 = ["Prazo de 45 dias.", "Pagamento na folha seguinte.", "Guarde a nota fiscal."]
ids1 = {chunk_id("reemb", t) for t in v1}
ids2 = {chunk_id("reemb", t) for t in v2}
print("novos (embutir):", len(ids2 - ids1))      # 1
print("removidos (apagar):", len(ids1 - ids2))   # 1
print("mantidos:", len(ids1 & ids2))             # 2
```

Editar um parágrafo de três custa **um** embedding. A mesma ideia detecta quase-duplicatas: comparar conjuntos de *shingles* (janelas de 3 palavras) pela similaridade de Jaccard acha o texto copiado em três páginas, que de outro modo ocuparia o top-5 inteiro.

## Na prática

Comece por **frases ou parágrafos** com 150 a 400 tokens e sobreposição pequena, e ajuste olhando erros reais, não por intuição. Chunks por estrutura valem a pena quando o documento tem estrutura confiável (wiki, markdown, HTML). PDF exige antes uma extração decente: tabelas viram texto embaralhado se você ignorar o layout.

**O que só quem pôs em produção sabe:** o tamanho do chunk que melhora o recall em um conjunto de perguntas pode piorar em outro; sem um conjunto de avaliação (lição de avaliação, módulo 12) você troca de parâmetro às cegas. Guarde o texto original **e** o chunk com a posição (offsets): quando o usuário clica na citação, ele quer ver o parágrafo no documento, não o fragmento.

## Armadilhas comuns

- **Cortar por caracteres.** Frases quebradas e números separados da unidade.
- **Sobreposição enorme.** Metade do índice vira repetição e o top-k enche de chunks quase iguais.
- **Ignorar blocos de código e tabelas** ao detectar títulos ou separar parágrafos.
- **Sem id estável.** Reindexar do zero a cada mudança e nunca saber o que foi removido.
- **Metadados tardios.** Permissão e data entram depois e obrigam a reindexar tudo.

## Checklist de domínio

- [ ] Você implementa chunking por frases com limite de tokens e sobreposição
- [ ] Você herda o caminho de títulos como metadado sem confundir código com título
- [ ] Você gera ids por conteúdo e calcula o que embutir e o que apagar numa atualização
- [ ] Você detecta quase-duplicatas com shingles e Jaccard

## Para ir além

- [Anthropic, Introducing Contextual Retrieval (contexto prefixado em cada chunk)](https://www.anthropic.com/news/contextual-retrieval)
- [Guia de retrieval da OpenAI (chunking e embeddings)](https://platform.openai.com/docs/guides/retrieval)
- [Python: o módulo hashlib](https://docs.python.org/3/library/hashlib.html)
