> **Em uma frase:** no Q&A sobre documentos internos o difícil não é o modelo, é o que o usuário pode ver (permissão antes da busca), o que ainda vale (frescor e versões) e o que sustenta cada afirmação (citação verificada).

## O problema

**Caso (fictício).** Uma empresa de médio porte tem 400 mil documentos (políticas, contratos-modelo, manuais, atas) em vários sistemas e quer perguntar a eles em linguagem natural. Alguns documentos são do RH, outros do jurídico, e a regra de acesso já existe nas ferramentas de origem.

**Esclarecimento.** Quem pergunta e quais grupos existem? As permissões mudam com que frequência? Quantos documentos mudam por dia? Existem versões (política vigente contra revogada)? A resposta precisa citar a fonte? Qual a consequência de uma resposta errada (decisão de contrato, orientação a funcionário)? Como as pessoas pesquisam hoje e com que resultado (baseline)?

**Hipóteses do caso:** 12 trechos por documento, 2% dos documentos mudam por dia, 5 mil usuários, 8 mil perguntas por dia.

## Como funciona

**Métricas.** Negócio: tempo para achar a resposta e perguntas resolvidas sem abrir chamado. Qualidade: recall@k do retrieval, fidelidade (a afirmação está no trecho citado), taxa de recusa correta quando a resposta não existe e **vazamento zero** (nenhum trecho fora da permissão chega ao modelo).

**Plano de eval antes da arquitetura.** Fatias: política vigente, documento recém-alterado, pergunta sem resposta nos documentos, tema restrito (o usuário de teste não pode ver), pergunta ambígua entre versões. Os casos de permissão são **bloqueantes**: um vazamento reprova o lançamento, sem margem.

**Arquitetura.**

| Componente | Responsabilidade |
|---|---|
| Conectores + ingestão | extrai texto, metadados, ACL e versão de cada fonte |
| Índice híbrido | vetorial e lexical, com ACL e vigência como campos filtráveis |
| Resolvedor de permissão | traduz o usuário em grupos (do provedor de identidade) em cada consulta |
| Recuperação | filtro de permissão e vigência **antes** do ranking, depois rerank |
| Geração | responde só com o contexto recuperado, com citação por trecho |
| Verificador | cada citação existe e sustenta a frase? senão, recusa |

**Permissão antes da busca, não depois.** Filtrar o top-k depois de buscar parece equivalente e não é: o usuário pode ficar sem resposta mesmo com documentos permitidos, e um erro na etapa seguinte vaza conteúdo restrito para o modelo.

```python
# Dois jeitos de aplicar permissão numa busca com top-k = 3.
# Documentos em ordem de relevância para a pergunta; 'rh' é restrito ao grupo rh.
docs = [
    ("D1", "rh"), ("D2", "rh"), ("D3", "rh"), ("D4", "geral"), ("D5", "geral"), ("D6", "geral"),
]  # (id, grupo com acesso), já ordenados por relevância
usuario = {"geral"}
K = 3


def depois_da_busca(docs, grupos, k):
    top = docs[:k]                               # busca primeiro, filtra depois
    return [d for d, g in top if g in grupos]


def antes_da_busca(docs, grupos, k):
    visiveis = [(d, g) for d, g in docs if g in grupos]   # filtra no índice, busca depois
    return [d for d, _ in visiveis[:k]]


print("filtro depois :", depois_da_busca(docs, usuario, K))
print("filtro antes  :", antes_da_busca(docs, usuario, K))
# Filtrar depois entrega lista vazia mesmo havendo 3 documentos permitidos.

# filtro depois : []
# filtro antes  : ['D4', 'D5', 'D6']
```

**Frescor.** Reindexar tudo a cada mudança não escala; a reindexação é incremental, guiada por evento do sistema de origem, e a versão antiga sai do índice (ou ganha vigência) para que a política revogada não seja citada.

```python
import math

docs_total = 400_000
trechos_por_doc = 12
mudam_por_dia = 0.02          # hipótese: 2% dos documentos mudam por dia
tokens_por_trecho = 350
preco_embed = 0.10            # US$ por 1M de tokens (valor do exercício)

trechos = docs_total * trechos_por_doc
reindex_dia = docs_total * mudam_por_dia * trechos_por_doc
print(f"índice: {trechos:,} trechos; reindexação diária: {reindex_dia:,.0f} trechos")
custo_full = trechos * tokens_por_trecho / 1e6 * preco_embed
custo_inc = reindex_dia * tokens_por_trecho / 1e6 * preco_embed
print(f"reindexar tudo: US$ {custo_full:.2f}; só o que mudou: US$ {custo_inc:.2f} por dia")

# tamanho da eval por fatia (meta de 85% de acerto, margem de ±7 pontos)
z, p, m = 1.96, 0.85, 0.07
n = math.ceil(z**2 * p * (1 - p) / m**2)
fatias = ["política vigente", "documento recém-alterado", "pergunta sem resposta nos documentos", "tema restrito"]
print(f"{n} casos por fatia x {len(fatias)} fatias = {n * len(fatias)} casos")

# índice: 4,800,000 trechos; reindexação diária: 96,000 trechos
# reindexar tudo: US$ 168.00; só o que mudou: US$ 3.36 por dia
# 100 casos por fatia x 4 fatias = 400 casos
```

A reindexação incremental custa poucos dólares por dia contra centenas na completa (o preço de embedding é valor do exercício). Mais importante que o dinheiro: a latência entre uma mudança de permissão e a sua aplicação no índice é um risco de segurança e deve ter SLO próprio.

## Na prática

**Citações.** O modelo recebe trechos com identificadores e deve citá-los; o verificador em código confere que o identificador existe e que a frase é sustentada (checagem lexical ou de implicação). Sem fonte confirmada, a resposta é "não encontrei nos documentos a que você tem acesso", que é diferente de "não existe".

**Riscos.** Instrução escondida em um documento (injeção indireta), vazamento por permissão desatualizada, resposta com política revogada, resumo que mistura versões, log com conteúdo restrito. Camadas: ACL no índice, dado delimitado como dado, verificador, auditoria de acesso e teste de permissão em cada release.

**Lançamento.** Piloto com um grupo, equipe revisando respostas amostradas, comparação com a busca atual, expansão por departamento depois do gate de permissão.

**Aprofundamento:**

| Pergunta | Resposta fraca | Resposta forte |
|---|---|---|
| "Como garante que ninguém vê o que não deve?" | "O modelo é instruído a não revelar." | "O filtro roda no índice antes do ranking, com os grupos do usuário na consulta; teste automático com usuários de grupos distintos bloqueia o release." |
| "A política mudou ontem e ele citou a antiga." | "Reindexamos de noite." | "Evento do sistema de origem dispara reindexação incremental, versão antiga sai ou tem vigência, e há uma fatia de eval de documento recém-alterado." |
| "Como mede a qualidade?" | "Perguntamos aos usuários se gostaram." | "Recall@k e fidelidade por fatia em conjunto rotulado, recusa correta, e amostra semanal de produção revisada por pessoas." |

**Os 60 minutos:** 8 esclarecer (permissão e frescor primeiro), 10 métrica e eval, 10 arquitetura, 17 aprofundar (permissão, frescor, citação), 10 capacidade e riscos, 5 fechamento.

**Detalhe de produção:** o grupo "todos os funcionários" costuma ter milhares de documentos; a ACL por documento vira um filtro enorme. O que se faz é indexar o conjunto de grupos permitidos como campo do trecho e consultar com os grupos do usuário, não com uma lista de documentos.

## Armadilhas comuns

- **Permissão na interface ou no prompt.** Quem não vê, o modelo não deve ler.
- **ACL copiada uma vez.** Permissão muda; trate a defasagem como risco medido.
- **Citação decorativa.** Sem verificação, o modelo cita um trecho que não diz aquilo.
- **Eval sem "sem resposta".** A fatia onde o certo é recusar é a que mais revela alucinação.

## Checklist de domínio

- [ ] Você explica por que o filtro de permissão vem antes da busca e não depois
- [ ] Você projeta reindexação incremental e vigência de versão
- [ ] Você descreve o verificador de citações e a recusa quando não há fonte
- [ ] Você inclui fatias bloqueantes de permissão no plano de eval
- [ ] Você estima custo de indexação com premissas declaradas

## Para ir além

- [OWASP Top 10 para aplicações com LLM](https://owasp.org/www-project-top-10-for-large-language-model-applications/)
- [Retrieval-Augmented Generation (Lewis et al.)](https://arxiv.org/abs/2005.11401)
- [Lost in the Middle (Liu et al.)](https://arxiv.org/abs/2307.03172)
