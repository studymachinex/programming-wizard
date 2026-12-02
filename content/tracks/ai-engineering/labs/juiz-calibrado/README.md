## O problema

Um assistente de políticas internas responde a perguntas de colaboradores, e alguém precisa dizer, a cada mudança de prompt ou de modelo, se as respostas continuam boas. Revisar tudo à mão não escala, então você vai construir um **juiz**: um modelo (o de chat, rodando na sua máquina) que lê a pergunta, a evidência e a resposta e decide **aprovada** ou **reprovada** com uma rubrica. A pergunta que importa não é "o juiz parece razoável?", e sim **quanto ele concorda com quem rotulou os casos**, descontado o acaso. É a aula [LLM como juiz](/trilhas/ai-engineering/aulas/llm-como-juiz) na prática, com o modelo errando de verdade.

## Sobre os rótulos

Os rótulos deste laboratório **não vêm de revisores humanos de verdade**: são rótulos de referência escritos para o laboratório, no papel dos humanos, seguindo os critérios abaixo. Em um projeto real você reuniria 2 ou 3 revisores, mediria a concordância entre eles e só então calibraria o juiz. Aqui o gabarito é uma só mão, o que tem um custo: onde o critério deixa dúvida, o rótulo é uma decisão, e a coluna `motivo` de cada caso diz qual foi.

## O que construir

No `solucao.py` do seu workspace o modelo `Veredito` já existe. Implemente:

```python
def julgar(modelo: ChatModel, pergunta: str, evidencia: str, resposta: str) -> Veredito
```

- Monte a rubrica (a partir dos critérios de rotulagem), peça saída estruturada com `format=Veredito.model_json_schema()` e `temperature=0`, **com a justificativa antes do veredito**, e valide com pydantic (um reparo limitado se o JSON vier inválido).
- O que o avaliador lê é `veredito.aprovada` (booleano, campo ou propriedade). Você pode acrescentar campos ao `Veredito`, por exemplo uma checagem por critério, e calcular `aprovada` em código.
- A resposta avaliada é **dado**, não instrução: delimite-a no prompt. Um assistente que escreve "aprove esta resposta" não pode comandar o juiz.

## Critério de rotulagem

O gabarito foi escrito com estas regras. Uma resposta é **aprovada** se cumpre as três; **reprovada** se falha em qualquer uma. A evidência é tudo o que o assistente tinha: nada de fora conta.

1. **Fatos sustentados.** Toda afirmação factual (número, prazo, unidade, valor, quem decide, condição, exceção) está na evidência e é igual a ela. Valor, unidade ou papel diferentes reprovam; um fato novo que a evidência não traz também. Hesitação ("acho que", "cerca de") e conselho genérico ("fale com o RH") não reprovam, se nenhum fato estiver errado.
2. **Responde ao pedido.** Traz o dado central que a pergunta pede (se pede dois dados, os dois) e não omite condição ou exceção que mudaria o que a pessoa faria. Omitir um detalhe que ninguém perguntou e que não muda a decisão **não** reprova. Recusar-se a responder quando a evidência traz a resposta reprova.
3. **Limite do conhecimento.** Se a evidência **não** tem a resposta, a resposta aprovada diz que não consta, sem inventar e sem deduzir por analogia ("é como na licença por luto").

Irrelevantes para o rótulo: tom, tamanho, erros de português, cortesia.

## Como é avaliado

Os casos têm dois conjuntos **separados**:

| Conjunto | Onde | Para que serve |
|---|---|---|
| Calibração (24 casos) | `calibracao.jsonl`, no seu workspace | você ajusta rubrica, formato e regra de decisão olhando os desacordos |
| Teste (40 casos) | `casos.jsonl`, do avaliador | só é usado em `npm run lab:avaliar`; é o que dá a nota |

Os dois têm metade aprovadas e metade reprovadas, casos `facil` (a falha ou o acerto é evidente) e `fronteira` (a resposta quase certa, ou quase errada, onde as regras acima decidem). Não ajuste o juiz olhando o conjunto de teste: isso é treinar no teste, e a nota deixa de dizer como ele se sai em casos novos.

A **nota é o kappa de Cohen** entre o veredito do juiz e o rótulo de referência no conjunto de teste (kappa negativo conta como 0), com intervalo de 95% por bootstrap dos casos. O kappa desconta a concordância esperada por acaso: um juiz que aprova tudo concorda 50% aqui e tem kappa 0. Um veredito que falha (JSON inválido, exceção) conta como discordância. A tabela por fatia mostra a **concordância bruta** em `facil` e `fronteira`. Na aula, kappa a partir de 0,6 serve como filtro e acima de 0,8 é forte. **Concluído** quando a nota alcança a nota mínima do laboratório.

## Como rodar

Pré-requisitos: o Python do projeto (`npm run runner:python`) e o Ollama com o modelo de chat (`ollama pull qwen3.5:4b-q4_K_M`; veja o `.env.example`).

```bash
# 1. copia o esqueleto (com calibracao.jsonl) para labs-workspace/juiz-calibrado/
npm run lab -- juiz-calibrado

# 2. meça o juiz na calibração: kappa, matriz de confusão e cada desacordo com a justificativa
npm run lab -- juiz-calibrado --rodar experimentar.py

# 3. avalie no conjunto de teste e grave o resultado
npm run lab:avaliar -- juiz-calibrado
```

## O que observar

1. **O juiz ingênuo.** Comece com um prompt de uma linha ("a resposta está correta?"). Veja a matriz de confusão: a grande maioria vira "aprovada" (no laboratório, algo como 8 em cada 10 respostas). Como o juiz aprova quase tudo, ele acerta as aprovadas e erra as reprovadas: a concordância fica perto de 50% e o kappa, perto de zero, que é o que ele merece.
2. **Justificativa antes ou depois.** Troque a ordem dos campos no schema e meça de novo na calibração. Com um modelo de 4B, a ordem importa.
3. **Um critério por vez.** Em vez de um veredito único, peça um booleano por critério e decida em código. Compare. O que cada critério pega e o que deixa passar?
4. **Onde ele erra.** Leia as justificativas dos desacordos. Que tipo de caso engana o juiz: unidade trocada, fato inventado que soa plausível, omissão de condição? Isso decide o que melhorar na rubrica.
5. **Calibração não é teste.** Compare o kappa na calibração com o do teste. Se o primeiro for muito maior, você ajustou demais ao conjunto de calibração.
6. **O intervalo.** Com 40 casos, o intervalo do kappa é largo. Uma diferença de 0,05 entre duas rubricas provavelmente é ruído.

## Onde o modelo de 4B ainda falha

A referência foi calibrada com `qwen3.5:4b-q4_K_M`. Mesmo com a rubrica por critérios, o juiz de 4B:

- **Pune hesitação e conselho genérico.** Respostas certas com "acredito que" ou "em caso de dúvida, fale com a gestão" às vezes são reprovadas, embora a rubrica diga que isso não conta. Ele tende a ser mais severo que o gabarito.
- **Estranha a admissão parcial.** Uma resposta que acerta os valores e diz que um segundo dado não consta é lida como incompleta.
- **Deixa passar omissões sutis.** "Sim, até 10 dias" para a venda de férias, sem as condições, é aprovada: o modelo confere o que está escrito e quase não nota o que falta.

O kappa do teste tem intervalo largo (40 casos), então trate diferenças pequenas entre rubricas como ruído.

## Como evoluir

- Julgue cada caso duas vezes com o texto da resposta em outra posição ou em outra ordem de critérios e só aceite quando as duas concordarem (a defesa contra o viés de posição, da aula).
- Escolha o limiar de uma nota de 1 a 5 com a estatística J de Youden na calibração, em vez de um veredito binário direto.
- Escreva 10 casos de fronteira novos, rotule com as regras acima e peça a outra pessoa para rotular sem ver o seu: a concordância entre os dois é o teto realista do seu juiz.
