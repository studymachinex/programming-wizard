> **Em uma frase:** em produção o RAG falha por motivos que a demonstração não mostra (documento desatualizado, usuário lendo o que não deveria, custo que cresce, qualidade que degrada em silêncio), e cada um se resolve com um controle determinístico fora do modelo: metadados de vigência, permissão por documento antes da busca, orçamento de tokens e avaliação contínua.

## O problema

Na demonstração, o corpus é estático, o usuário é um só e a pergunta é a que o autor ensaiou. Depois do lançamento, a política muda toda semana, há mil usuários com permissões diferentes, o tráfego real faz perguntas que ninguém previu e ninguém percebe quando a qualidade cai. Nenhum desses problemas tem solução de prompt.

## Como funciona

### Permissões: o que o usuário não vê, o modelo não lê

O erro mais grave de um RAG corporativo é vazar documento: o estagiário pergunta e a resposta cita um contrato restrito. "Não revele dados confidenciais" no prompt **não é controle de acesso**. A regra é filtrar os documentos pelo usuário **antes** do top-k e **antes** de qualquer texto chegar ao modelo. Antes do top-k porque, filtrando depois, o top-k é ocupado por documentos proibidos e o resultado encolhe. E documento sem ACL deve ser tratado como proibido (falhar fechado):

```python
from dataclasses import dataclass

from pwai import HashEmbedder, Message, ScriptedModel
from pwai.data import corpus_politicas

ACL = {"POL-035": {"grupos": ["suporte"]}, "POL-030": {"grupos": ["compras"]}}  # o resto é público
docs = [
    {"id": c["id"], "text": f"{c['section']} {c['title']}. {c['text']}", "acl": ACL.get(c["id"], {"publico": True})}
    for c in corpus_politicas()
]
emb = HashEmbedder()
matriz = emb.embed_many([d["text"] for d in docs])


@dataclass(frozen=True)
class Usuario:
    id: str
    grupos: tuple = ()


def pode_ver(usuario, doc):
    acl = doc.get("acl")
    if acl is None:  # sem ACL: falha fechado
        return False
    if usuario.id in acl.get("negados", []):
        return False
    return bool(set(usuario.grupos) & set(acl.get("grupos", []))) or acl.get("publico", False)


def perguntar(modelo, pergunta, usuario, k=2):
    visiveis = [i for i, d in enumerate(docs) if pode_ver(usuario, d)]  # filtra ANTES do top-k
    scores = matriz @ emb.embed(pergunta)
    escolhidos = sorted(visiveis, key=lambda i: -scores[i])[:k]
    contexto = "\n".join(f"[{docs[i]['id']}] {docs[i]['text']}" for i in escolhidos)
    modelo.chat([Message("user", f"{contexto}\n\nPergunta: {pergunta}")])
    return [docs[i]["id"] for i in escolhidos]


pergunta = "Posso reembolsar R$ 800 a um cliente sozinho?"
for usuario in (Usuario("ana", ("suporte",)), Usuario("joao", ("rh",))):
    modelo = ScriptedModel(["ok"])
    print(usuario.id, perguntar(modelo, pergunta, usuario), "| POL-035 no prompt:", "POL-035" in modelo.calls[0].messages[0].content)
# ana ['POL-035', 'POL-001'] | POL-035 no prompt: True
# joao ['POL-001', 'POL-004'] | POL-035 no prompt: False
```

O teste que importa é o segundo: o texto restrito **não aparece em nenhuma mensagem** enviada ao modelo. Em um banco vetorial real isso é um filtro de metadados na consulta; em multi-tenant, o `tenant_id` é um filtro obrigatório, não opcional.

### Frescor e versões

A política antiga costuma ser quase idêntica à nova (muda um número) e pode ganhar na busca. Similaridade não sabe o que está em vigor, mas os metadados sabem: cada chunk leva `vigente_de`, `vigente_ate` e `versao`; o filtro descarta o que não está em vigor na data de referência e, entre versões da mesma política, fica com a mais nova. A data de referência é um **parâmetro**: perguntas históricas ("qual era o prazo em março?") usam outra data, e expressões como "mês passado" são resolvidas com um relógio injetado, nunca com a data do servidor dentro da função.

### Custo e latência

O custo por pergunta é aproximadamente `tokens_do_contexto + tokens_da_pergunta + tokens_da_resposta`, mais as chamadas auxiliares (reescrita, reranker). As alavancas: menos chunks e menores, cache exato e semântico para perguntas repetidas (com limiar alto e escopo por tenant), cache de prompt para o prefixo fixo e um modelo menor para as etapas auxiliares. Mantenha embeddings reaproveitáveis: com id derivado do conteúdo, editar um parágrafo custa um embedding, não o documento todo.

### Avaliação contínua

Sem medir, "melhoramos o RAG" é opinião. O mínimo é um conjunto de perguntas com os chunks esperados (aqui, o `faq_suporte`) e duas métricas de retrieval: **recall@k** (o trecho esperado apareceu no top-k?) e **MRR** (média de `1 / posição` do primeiro acerto):

```python
import numpy as np

from pwai import HashEmbedder
from pwai.data import corpus_politicas, faq_suporte

textos = {c["id"]: f"{c['section']} {c['title']}. {c['text']}" for c in corpus_politicas()}
ids = list(textos)
emb = HashEmbedder()
matriz = emb.embed_many(list(textos.values()))


def buscar(consulta, k=10):
    return [ids[i] for i in np.argsort(-(matriz @ emb.embed(consulta)), kind="stable")[:k]]


faq = faq_suporte()
primeira = []  # posição do primeiro trecho esperado no ranking (None se não apareceu)
for f in faq:
    ranking = buscar(f["question"])
    posicoes = [ranking.index(g) + 1 for g in f["chunk_ids"] if g in ranking]
    primeira.append(min(posicoes) if posicoes else None)

for k in (1, 3, 5):
    print(f"recall@{k} = {sum(p is not None and p <= k for p in primeira) / len(faq):.2f}")
print(f"MRR = {sum(1 / p for p in primeira if p) / len(faq):.2f}")
# recall@1 = 0.70
# recall@3 = 0.83
# recall@5 = 0.90
# MRR = 0.78
```

Esse é o número que se roda a cada mudança de chunking, modelo ou prompt, no CI. Quando a resposta final está errada, separe a camada: o trecho certo nunca foi recuperado (problema de retrieval), foi recuperado mas cortado antes do prompt (montagem) ou estava lá e o modelo errou (geração). Cada uma tem dono e conserto diferentes.

## Na prática

Em produção, amostre uma fração das perguntas reais para revisão humana e transforme as falhas em casos novos do conjunto de avaliação: o conjunto cresce com o uso. Registre, por pergunta, o que foi recuperado, o que entrou no prompt, o que foi citado e o `status`; sem isso, depurar um "o RAG respondeu errado" vira adivinhação.

**O que só quem pôs em produção sabe:** a qualidade degrada sem nenhum deploy. O corpus muda, o extrator de PDF é atualizado e o recall cai uns pontos sem alarme algum. Rode a avaliação em agenda (diária), com alerta de queda, e não só na entrega. Outro clássico: o índice e a permissão desincronizam. Alguém sai do grupo, o documento muda de dono, e o cache do índice ainda guarda a ACL antiga; trate a ACL como dado com prazo de validade curto, ou consulte a fonte da verdade na hora.

## Armadilhas comuns

- **Permissão no prompt.** Pedir ao modelo que "não mostre" não impede o vazamento: filtre os documentos.
- **Filtrar depois do top-k.** O resultado encolhe justamente quando o filtro é mais seletivo.
- **Cache semântico sem escopo.** A resposta de um cliente pode ser servida a outro.
- **Só medir a resposta final.** Sem separar retrieval de geração, você não sabe o que consertar.
- **Medir só no lançamento.** O corpus muda e a qualidade cai sem aviso.

## Checklist de domínio

- [ ] Você filtra por permissão antes do top-k e prova que o texto proibido não chega ao prompt
- [ ] Você escolhe a versão em vigor por metadados, com a data de referência como parâmetro
- [ ] Você calcula recall@k e MRR de um conjunto de avaliação e os roda a cada mudança
- [ ] Você classifica uma falha como retrieval, montagem ou geração

## Para ir além

- [OWASP Top 10 para aplicações com LLM (inclui vazamento de informação sensível)](https://genai.owasp.org/llm-top-10/)
- [Es et al., RAGAS: Automated Evaluation of Retrieval Augmented Generation](https://arxiv.org/abs/2309.15217)
- [pgvector: filtros e índices em PostgreSQL](https://github.com/pgvector/pgvector)
