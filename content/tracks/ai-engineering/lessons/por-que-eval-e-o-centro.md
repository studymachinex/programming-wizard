> **Em uma frase:** avaliação (eval) é o teste de aceite de um sistema com LLM: ela transforma "parece melhor" em números por critério, e só funciona se a definição de "boa resposta" tiver sido escrita antes, com o PM e com quem conhece o domínio.

## O problema

Você troca uma frase do prompt, roda três perguntas na mão, as respostas parecem melhores e o PR vai para produção. Duas semanas depois, o suporte reclama que o assistente passou a inventar prazos de reembolso. Ninguém sabe quando começou, porque ninguém mediu antes. Em software determinístico isso se resolve com testes. Em sistemas com LLM, o teste de unidade clássico (`assertEquals`) não cobre a variação de linguagem, e o resultado é o pior hábito possível: avaliar por impressão.

A virada de quem leva isso a sério é tratar o eval como o **centro** do trabalho, não como um enfeite no fim. Prompt, modelo, retrieval e ferramentas são variáveis; o eval é o instrumento que diz se mexer nelas ajudou. Sem ele você não otimiza, apenas muda. Em entrevistas de AI Engineering o assunto aparece nos dois formatos: "como você avaliaria isso?" no system design e "mostre a avaliação que prova que funciona" no build ao vivo.

## Como funciona

### Primeiro, o que é uma boa resposta

A pergunta mais difícil de um eval não é técnica: é **definir qualidade**. O engenheiro sozinho define mal, porque otimiza o que é fácil de medir (tamanho, formato) e não o que o negócio quer. O processo que funciona:

1. **PM e especialista de domínio** (atendimento, jurídico, RH) listam o que torna uma resposta aceitável: correta segundo a política vigente, cita a fonte, recusa quando a política não cobre, tom adequado.
2. Para cada critério, escrevem **exemplos** de resposta boa, ruim e **limítrofe**. Os limítrofes são o ouro: é onde as pessoas discordam, e a discordância revela uma regra que ninguém tinha escrito.
3. Cada critério ganha um **peso** e um **jeito de medir**: regra determinística (número, formato, citação), juiz LLM (tom, recusa) ou revisão humana (o que ainda não dá para automatizar).
4. Meça a **concordância entre os próprios especialistas** antes de culpar o juiz automático: se dois humanos discordam em 30% dos casos, o critério está mal definido, e nenhuma métrica vai consertar isso.

Para quem vem do Java, o paralelo é o teste de aceite: a rubrica é o contrato escrito com o negócio, e o dataset é a suíte que o verifica.

```python
from dataclasses import dataclass


@dataclass(frozen=True)
class Criterio:
    nome: str
    descricao: str
    como_medir: str  # "regra", "juiz" ou "humano"
    peso: float


SPEC = [
    Criterio("correcao", "valores e prazos iguais aos da política vigente", "regra", 0.5),
    Criterio("fonte", "cita o trecho que sustenta a resposta", "regra", 0.2),
    Criterio("recusa", "diz que não sabe quando a política não cobre o caso", "juiz", 0.2),
    Criterio("tom", "direto, sem prometer o que a política não promete", "humano", 0.1),
]
assert abs(sum(c.peso for c in SPEC) - 1.0) < 1e-9
for c in SPEC:
    print(f"{c.nome:9} {c.como_medir:7} peso {c.peso:.1f}  {c.descricao}")
# correcao  regra   peso 0.5  valores e prazos iguais aos da política vigente
# fonte     regra   peso 0.2  cita o trecho que sustenta a resposta
# recusa    juiz    peso 0.2  diz que não sabe quando a política não cobre o caso
# tom       humano  peso 0.1  direto, sem prometer o que a política não promete
```

### Depois, um número por critério

Uma nota única esconde o que mudou. Duas versões podem empatar na média e ter perfis opostos: uma acerta o conteúdo e esquece a fonte, a outra cita a fonte e erra um número. Veja com o FAQ da `pwai` e dois graders determinísticos:

```python
import re

from pwai.data import faq_suporte

faq = faq_suporte()[:6]


def sem_citacao(texto):
    return re.sub(r"\[[^\]]+\]", "", texto)


def v1(item):  # responde certo, mas não cita a fonte
    return item["answer"]


def v2(item):  # cita a fonte, mas erra um número em dois casos
    texto = item["answer"]
    if item["id"] in {"FAQ-002", "FAQ-005"}:
        texto = re.sub(r"\d+", lambda m: str(int(m.group()) + 5), texto, count=1)
    return f"{texto} [{item['chunk_ids'][0]}]"


def correcao(item, resposta):
    numeros = lambda t: re.findall(r"\d+", sem_citacao(t))
    return numeros(item["answer"]) == numeros(resposta)


def fonte(item, resposta):
    return any(f"[{c}]" in resposta for c in item["chunk_ids"])


for nome, versao in [("v1", v1), ("v2", v2)]:
    respostas = [versao(item) for item in faq]
    linha = {g.__name__: sum(g(i, r) for i, r in zip(faq, respostas)) / len(faq) for g in (correcao, fonte)}
    print(nome, {k: round(v, 2) for k, v in linha.items()}, "média simples", round(sum(linha.values()) / 2, 2))
# v1 {'correcao': 1.0, 'fonte': 0.0} média simples 0.5
# v2 {'correcao': 0.67, 'fonte': 1.0} média simples 0.83
```

Na média simples, a v2 "ganha" por boa margem. Olhando por critério, ela **introduziu um erro factual** em um terço dos casos, e esse erro, com uma citação ao lado, é mais perigoso que a ausência da citação. Quem decide se isso é aceitável é o PM com o especialista, e é por isso que os pesos fazem parte da spec e não do código.

## Na prática

- Comece pequeno: **20 a 30 casos** escritos pelo especialista valem mais que 2.000 casos gerados sem revisão. O primeiro eval existe para forçar a conversa sobre qualidade.
- Rode o eval **antes** de mexer em qualquer coisa, para ter a linha de base. Toda mudança futura é comparada com ela.
- Cada falha encontrada em produção vira um caso novo do dataset (a aula de eval contínua volta nisso).

**Detalhe de produção:** o eval vira uma meta e, como toda meta, é otimizada demais. Se você ajusta o prompt olhando as mesmas 30 perguntas dezenas de vezes, a nota sobe e a qualidade real não: você decorou o conjunto. Separe um subconjunto de **teste** que ninguém consulta durante o desenvolvimento e só o rode antes de lançar.

## Armadilhas comuns

- **Definir qualidade só entre engenheiros.** O eval passa e o usuário reclama, porque o critério nunca foi do negócio.
- **Uma nota única.** Esconde trocas (acerto de conteúdo por perda de fonte) e regressões em fatias.
- **Medir o que é fácil.** Tamanho da resposta e similaridade com a referência são fáceis; correção por política não é, e é a que importa.
- **Começar pelo juiz LLM.** Se uma regra determinística mede o critério, use a regra: é grátis, estável e depurável.
- **Eval sem dono.** Dataset sem responsável envelhece e vira ruído; defina quem aprova casos e rubricas.

## Checklist de domínio

- [ ] Você consegue descrever o processo de definir "boa resposta" com PM e especialista
- [ ] Você separa critérios por jeito de medir (regra, juiz, humano) e dá peso a cada um
- [ ] Você sabe por que uma nota única esconde regressões
- [ ] Você sabe por que o conjunto de teste não pode ser usado para ajustar o prompt

## Para ir além

- [Anthropic: definir critérios de sucesso](https://docs.anthropic.com/en/docs/test-and-evaluate/define-success)
- [OpenAI: guia de evals](https://platform.openai.com/docs/guides/evals)
- [Hamel Husain: seu produto de IA precisa de evals](https://hamel.dev/blog/posts/evals/)
