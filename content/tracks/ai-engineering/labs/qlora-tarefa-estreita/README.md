> **Laboratório opcional.** Ele exige uma GPU NVIDIA com 6 GB de memória ou mais e um ambiente de treino de cerca de 4 GB. Quem não tem GPU conclui o módulo e a trilha normalmente: nenhum progresso, nota ou conclusão depende deste laboratório. As aulas de fine-tuning já ensinam tudo o que ele pratica.

## O problema

O time de TI de uma empresa recebe chamados escritos de qualquer jeito e precisa classificá-los numa **taxonomia interna**: um código de 15 possíveis, uma prioridade de P1 a P4 e a fila que atende. As regras são da casa (quem vence quando o chamado traz dois problemas, quando a prioridade sobe, que fila atende cada região) e ninguém as conhece fora dela. Todos os chamados, nomes de sistema e cidades deste laboratório são inventados.

Um modelo de linguagem pequeno, com um prompt bom e as regras escritas, **erra muito** nessa tarefa. Neste laboratório você ajusta o modelo com QLoRA, exporta para o Ollama e mede, com números, quanto o ajuste ganha do **mesmo** modelo com o **melhor prompt** que dá para escrever e o que ele estraga no resto. A decisão sai de uma regra escrita antes de ver os resultados, e "não promover" é uma resposta tão boa quanto "promover".

É a prática das quatro aulas do módulo: [Quando ajustar o modelo](/trilhas/ai-engineering/aulas/quando-ajustar-o-modelo), [Dados para fine-tuning](/trilhas/ai-engineering/aulas/dados-para-fine-tuning), [LoRA e QLoRA por dentro](/trilhas/ai-engineering/aulas/lora-e-qlora-por-dentro) e [Destilação e avaliação do ajustado](/trilhas/ai-engineering/aulas/destilacao-e-avaliacao-do-ajustado).

## O que você precisa

- GPU NVIDIA com 6 GB ou mais e driver recente (o treino usa CUDA 13). A referência foi medida numa **GPU de 8 GB** (RTX 2000 Ada de notebook, limitada a 35 W).
- O ambiente de treino: no painel "Configurar ambiente" da trilha, o passo **Ambiente de treino**, ou `npm run ambiente -- instalar treino`. Ele cria o venv `.runner/treino` (torch com CUDA, Transformers, PEFT, bitsandbytes, `gguf`), cerca de 4 GB em disco.
- O Ollama e o Python do projeto (os passos essenciais do mesmo painel).
- Espaço: o modelo base (1,5 GB), o GGUF dele (1,2 GB), o conversor do llama.cpp (poucos MB) e, por treino, o adaptador (40 MB) e o GGUF exportado (1,2 GB). O Ollama guarda a própria cópia dos dois GGUFs (mais 2,4 GB): quando terminar, `ollama rm pw-chamados-base pw-chamados-ajustado` libera esse espaço, e "Remover do disco" no painel apaga o ambiente de treino e o cache. Tudo fica no projeto, em `.runner/treino-cache` e no seu workspace; nada vai para o cache global do usuário.

**O modelo base** é o [`Qwen/Qwen3-0.6B`](https://huggingface.co/Qwen/Qwen3-0.6B), do repositório oficial no Hugging Face, **licença Apache 2.0**, 0,6 bilhão de parâmetros (cerca de 1,5 GB em bf16), na revisão fixa `c1899de289a0`. O arquivo `baixar_modelo.py` baixa só pesos, tokenizador e configurações; nenhuma conta ou token é necessário e nada é enviado ao Hugging Face. Nenhum código remoto é executado (nem `trust_remote_code`, nem os "kernels" que o Transformers poderia baixar do Hub: `USE_HUB_KERNELS=0`).

## Os dados

`tarefa.py` (pronto) tem a taxonomia, as regras, o gerador e os prompts. Os chamados são gerados por um script **determinístico** (mesma semente, mesmos chamados) com muita variação: 4 tipos (incidente simples, dois problemas no mesmo chamado, solicitação e segurança), 15 códigos, 3 escopos, 3 níveis de bloqueio, 6 cidades e home office, saudações, despedidas, erros de digitação.

A saída esperada é **uma linha**: `CODIGO | PRIORIDADE | FILA`, por exemplo `RED-01 | P2 | N2`.

As regras, que o gerador aplica para rotular e que o prompt do base repete por extenso:

- **Código**: 15 códigos em 5 grupos (ACE, RED, EQP, SFT, SEG). Se o chamado traz dois problemas, vale o do grupo que vem primeiro em **SEG, ACE, RED, SFT, EQP**.
- **Prioridade**: do escopo (individual, equipe, unidade) e do bloqueio (total, parcial, nenhum), por uma tabela. Exceções: solicitações (ACE-03 e SFT-01) são sempre P4; códigos SEG sobem um nível.
- **Fila**: P1 vai para o `PLANTAO`; SEG para o `SOC`; EQP para `CAMPO-<região>`; os demais, `N2` em P2 e `N1-<região>` em P3 e P4. A região vem da cidade (home office conta como SP).

**O teste é de outro mundo.** Os 120 chamados do `casos.jsonl` usam **redações que o treino nunca vê** (frases de sintoma, escopo, bloqueio, saudação e despedida reservadas) e **combinações de problema, escopo e bloqueio que o treino nunca vê** (25% das combinações são reservadas, e cerca de 46% do teste vem delas). Um teste automatizado (`teste_dados.py`, rodado pelo `npm run lab:selftest`) prova que nenhum chamado de teste é cópia ou quase cópia (Jaccard de shingles de 3 palavras, limiar 0,5) de um exemplo que o treino possa ver, nem do `pool.jsonl` inteiro. Como o aluno poderia abrir o `casos.jsonl`, a regra de ouro é a da aula: **não escolha nada olhando o teste**; use a validação.

## O que você escreve (`solucao.py`)

O `starter/` traz o encanamento pronto e explicado (`tarefa.py`, `apoio_treino.py`, `treinar.py`, `exportar.py`, `comparar.py`). Você escreve:

1. `dividir(exemplos, semente, frac_validacao)` e `contaminados(treino, validacao, limiar)`: a divisão em treino e validação **sem vazamento**. O `pool.jsonl` tem cerca de 25% de quase cópias (o mesmo chamado com outra saudação ou outra caixa) que **não vêm marcadas**: um sorteio simples deixa a cópia de um lado e a original do outro, e a validação mente. A divisão tem de ser determinística e não depender da ordem dos exemplos.
2. `montar_exemplo(ids_prompt, ids_resposta, id_fim)`: o exemplo de treino com **máscara de rótulos**. A perda só conta a resposta e o fim de turno; o prompt vale `-100`. O `treinar.py` mostra no terminal quais tokens têm perda, para você conferir.
3. `config_quantizacao()` e `config_lora()`: a base em 4 bits (NF4, dupla quantização, bfloat16) e os adaptadores (posto, alpha, dropout, camadas).
4. `treinar(...)`: o laço (ou um `Trainer`) com acumulação de gradiente, agenda de taxa, perda de validação periódica e **checkpoint com retomada** (`--retomar`). O `apoio_treino.py` traz `lote`, `perda_soma` (que calcula os logits só onde há rótulo), `perda_de_validacao`, `salvar_checkpoint` e `carregar_checkpoint`.
5. `comparar(gabarito, saidas_base, saidas_ajustado)`: a comparação **pareada** nos mesmos casos: acerto de cada modelo com intervalo de Wilson, os casos em que só um acertou e o p-valor do teste de sinal exato.
6. `concluir(comparacao, regressao)`: a decisão, pela regra abaixo, e o texto com os números.

Não importe `torch` no topo do `solucao.py`: o avaliador importa o módulo num ambiente sem GPU para testar as funções puras.

### A regra de decisão (escrita antes de ver os números)

1. Se mais de 20% das perguntas gerais que o base acertava o ajustado passou a errar, **não promover**.
2. Senão, ganho de pelo menos 10 pontos de acerto com p < 0,05: **promover**.
3. Perda de pelo menos 10 pontos com p < 0,05: **não promover**.
4. Em qualquer outro caso, **inconclusivo**.

## Como rodar

```bash
# 1. cria o workspace
npm run lab -- qlora-tarefa-estreita

# 2. o modelo base (uma vez, ~1,5 GB, em .runner/treino-cache)
npm run lab -- qlora-tarefa-estreita --rodar baixar_modelo.py

# 3. leia os dados que o modelo vai aprender
npm run lab -- qlora-tarefa-estreita --rodar gerar_dados.py

# 4. treina (minutos): confira que os tokens com perda são só a resposta
npm run lab -- qlora-tarefa-estreita --rodar treinar.py

# 5. exporta: merge -> GGUF -> ollama create (modelos pw-chamados-base e pw-chamados-ajustado)
npm run lab -- qlora-tarefa-estreita --rodar exportar.py

# 6. compara na VALIDAÇÃO (use para decidir hiperparâmetros e para depurar)
npm run lab -- qlora-tarefa-estreita --rodar comparar.py

# 7. avalia no TESTE e grava o resultado
npm run lab:avaliar -- qlora-tarefa-estreita
```

`treinar.py` aceita `--semente N`, `--max-exemplos N` (curva de aprendizado) e `--retomar`. Se o ambiente de treino não estiver instalado, o comando diz onde instalar. Para evitar alguém avaliar o modelo errado, o avaliador confere o manifesto: o adaptador do treino é o mesmo da exportação, os digests dos modelos no Ollama são os do momento da exportação e base e ajustado são o mesmo Qwen3 0,6B. Não é à prova de má-fé (o laboratório é seu), é à prova de engano.

## Os dois prompts (o que é comparado)

A comparação é justa: os dois modelos passam pelo **mesmo** caminho de exportação (merge, GGUF f16, mesmo Modelfile), `temperature` 0, sem raciocínio. O que muda é o modelo e o prompt.

- **Base, com um prompt bom** (`tarefa.PROMPT_BASE`, cerca de 1.150 tokens com o template de chat): o formato, a lista dos 15 códigos com a descrição de cada um, a ordem de desempate, a tabela de prioridade com as exceções, as regras de fila e a região por cidade, mais 4 exemplos completos como turnos de conversa. A resposta do base é lida por uma expressão regular tolerante: texto em volta não é punido.
- **Ajustado, com o prompt curto** (`tarefa.PROMPT_CURTO`, cerca de 45 tokens com o template de chat): "Faça a triagem do chamado de TI. Responda só com: CODIGO | PRIORIDADE | FILA." O resto o modelo aprendeu.

Se o base com o prompt bom chegasse perto do ajustado, a tarefa não justificaria fine-tuning e o certo seria **mudar a tarefa**. Foi o que a calibração checou (veja abaixo).

## Como é avaliado

26 verificações em 8 fatias; a nota é a média (o intervalo é de Wilson quando todas as verificações dão 0 ou 1, e de bootstrap quando há nota parcial). Concluído quando a nota alcança **85%**.

| Fatia | O que confere |
|---|---|
| `dados` (8) | Chama as **suas** funções, sem GPU: divisão sem vazamento num conjunto com cópias exatas e quase cópias, partição e proporção, determinismo, detecção de contaminação, máscara do prompt, alvo (resposta e fim de turno), configuração da quantização e do LoRA |
| `treino` (5) | O manifesto do treino (modelo e revisão fixados, 4 bits NF4, menos de 5% dos parâmetros treinados), a perda de treino caiu pela metade e a de validação melhorou, os dados usados não vazam (nem contra o teste), a exportação é rastreável, pico de memória (meta de 6 GB, limite de 7,3 GB) |
| `ganho` (5) | O ajustado nos 120 chamados do teste: acerto, ganho sobre o base com o melhor prompt, significância pelo teste de sinal pareado, intervalos de 95% separados, ganho em cada tipo de chamado |
| `formato` (1) | Fração das respostas com exatamente `CODIGO \| Pn \| FILA` |
| `custo` (1) | O ajustado usa no máximo 25% dos tokens de prompt do base |
| `regressao` (1) | 12 perguntas gerais, sem o prompt da tarefa: o ajuste não destruiu o modelo? |
| `comparacao` (2) | A **sua** `comparar` contra o recálculo do avaliador |
| `conclusao` (3) | A **sua** `concluir` pela regra, nos números reais e em casos conhecidos, e o texto com os números |

Não dá para passar sem treinar: sem treino não há manifesto, e sem ganho verdadeiro sobre o base as verificações de ganho, de intervalo e de significância perdem ponto.

**O que a fatia `regressao` mede e o que não mede.** São 12 perguntas gerais fáceis. Elas denunciam um estrago grande (o modelo que passou a responder tudo em formato de triagem), mas com 12 perguntas o intervalo é enorme e um pequeno recuo em raciocínio ou em recusas passa despercebido. Num projeto de verdade, essa fatia seria um conjunto grande e representativo das capacidades que você não pode perder.

## Calibração e medidas (02/12/2026)

Máquina de referência: a "GPU de 8 GB" (RTX 2000 Ada de notebook, 8 GB, limite de energia de 35 a 40 W), com o Ollama 0.40.19. Três treinos completos da solução de referência, com sementes 1, 2 e 3 (a semente muda a divisão treino/validação e a ordem dos lotes), cada um exportado e avaliado com o `avaliar.py` final. Os hiperparâmetros (4 épocas, lote 16, taxa 3e-4, LoRA r=16) foram escolhidos olhando só a **validação**; o teste foi medido depois, e as constantes da régua (abaixo) foram ajustadas aos resultados das três sementes, não a uma delas.

| Execução | Acerto no teste (rótulo inteiro, 120 chamados) | Código / prioridade / fila | Regressão (12 perguntas gerais) | Nota |
|---|---|---|---|---|
| Referência, semente 1 | 68,3% (82) | 88% / 74% / 83% | 6 pioraram | 96,2% |
| Referência, semente 2 | 71,7% (86) | 87% / 79% / 88% | 7 pioraram | 96,2% |
| Referência, semente 3 | 64,2% (77) | 84% / 73% / 78% | 4 pioraram | 96,1% |
| Versão ingênua (48 exemplos, sem máscara, sorteio simples, sem checar vazamento) | 0% | 0% | sem piora (a fatia deu 1,0) | 55,0% |
| Base, com o melhor prompt | 2,5% (3) | 18% / 32% / 28% | | |
| Base, com o prompt de uma linha | 0% | 0% / 0% / 0% | | |

**Por que o rótulo inteiro do base é tão baixo.** Não é defeito de comparação: as saídas do base têm o formato certo (`SFT-01 | P4 | N1-NE`), o prompt chega inteiro (o Ollama contou 1.184 a 1.230 tokens de prompt, com `num_ctx` 8192) e o mesmo caminho de exportação e Modelfile é usado nos dois modelos. O que acontece é que um modelo de 0,6B não aplica as regras: chuta o código mais comum (`ACE-01`), erra a prioridade e põe a região da fila errada (`N1-SUL` para uma cidade do Nordeste). Como o rótulo só conta se os três campos acertam, a taxa cai para perto do zero. Já o ajustado tem 84 a 88% no código e 73 a 79% na prioridade, e é a prioridade (a tabela de escopo e bloqueio, com a exceção de SEG) que mais pesa nos erros que sobram.

**O que sobra de erro no ajustado** (semente 1): incidentes 34 de 56, dois problemas 22 de 28, segurança 12 de 20, solicitações 14 de 16. A validação (mesma distribuição do treino) chega a 94%; o teste, com redações e combinações novas, a 64 a 72%. Essa diferença é de propósito: é o que a divisão por conteúdo e o teste "de outro mundo" medem, e é o que um vazamento esconderia.

**A regressão.** Nas três sementes o ajustado piorou em 4 a 7 das 12 perguntas gerais (sem o prompt da tarefa, ele responde em formato de triagem ou erra). Esse resultado é real e a fatia `regressao` dá zero para ele, o que custa 1 ponto em 26 (a nota máxima da referência é 96%). Isso não é defeito do laboratório: um ajuste estreito, sem exemplos de ensaio, esquece o resto. Quem quiser a nota cheia pode tentar misturar respostas gerais no treino ou baixar a taxa, e então repetir a medida. Por isso, pela regra de decisão escrita acima, a referência conclui **não promover**, mesmo com um ganho enorme na tarefa: é o item 1 da regra funcionando, e é essa a resposta que o avaliador espera para esses números. Na prática, "não promover" aqui quer dizer não trocar um modelo geral por este. O ajustado ainda serve se ficar só atrás de uma rota que sabe que a mensagem é um chamado para triar.

**Tempo e memória medidos** (referência, 1.551 a 1.605 exemplos de treino, 384 a 400 passos): treino de 8,2 a 9,1 minutos nas três sementes (o clock da GPU variou de cerca de 1.455 a 1.770 MHz e a potência ficou em 10 a 18 W, abaixo do limite de 35 a 40 W: o treino é limitado por lançamento de kernels, não por cálculo, e o tempo muda de máquina para máquina); pico de **2,4 a 2,5 GB reservados** (1,8 GB alocados); 10,1 milhões de parâmetros treinados de 385,9 milhões (2,6%); exportação (merge, GGUF e `ollama create`) de cerca de 1 a 1,5 minuto; avaliação de 647 a 654 segundos. O `comparar.py` passa a validação inteira pelos dois modelos e é o passo mais demorado: numa conferência posterior, com a semente padrão e o computador em uso, ele levou 25 minutos, o treino 27 e a nota foi 96,2%. A versão ingênua, sem máscara, reservou 13,2 GB: passou do 8 GB da placa e só rodou porque o driver usou memória do sistema, bem mais devagar.

**A régua.** `ACERTO_ZERO` e `ACERTO_CHEIO` (nota 0 em 30% de acerto no teste, nota cheia a partir de 65%) e `GANHO_CHEIO` (+35 pontos sobre o base) foram definidas **depois** de ver as três sementes (64 a 72%) e o base (2,5%); a primeira versão da régua (50% e 85%) dava 40 a 62% de nota, nessa verificação, para a referência. Com a régua final, as três sementes e a ingênua foram **reavaliadas** (sem retreinar). A nota mínima é **85%**: a referência tira de 96,1 a 96,2% nas três sementes (cerca de 11 pontos de folga para baixo; o único caso que perde ponto é a regressão, e a semente 3 perde mais um pouco no acerto, 64,2% contra 65% da nota cheia) e a versão ingênua tira 55% (30 pontos abaixo do mínimo). Quem não treina ou treina com vazamento fica abaixo; quem treina direito passa mesmo sem resolver a regressão.

## O que observar

1. **A máscara.** Treine uma vez sem ela (rótulos iguais aos ids) e compare a perda e as respostas: o modelo gasta capacidade aprendendo a repetir o prompt.
2. **O vazamento.** Troque `dividir` por um sorteio simples e veja a perda de validação ficar bonita demais; depois rode `contaminados` e conte as quase cópias.
3. **A curva de aprendizado.** `--max-exemplos 50`, `200`, `500`, `todos`: quantos exemplos a tarefa pede? Olhe a perda de validação e a de treino separadas.
4. **O que sobra de erro.** Leia os erros do ajustado no `comparar.py`: são de código, de prioridade ou de fila? As regras que exigem combinar duas informações (a exceção de SEG, a fila por região) costumam ser as últimas a serem aprendidas.
5. **O preço do prompt.** Compare os tokens de prompt por chamado do base e do ajustado: é o argumento de custo da aula "Quando ajustar o modelo".
6. **O merge.** O adaptador foi treinado sobre a base em 4 bits e é somado à base em bf16. Essa diferença existe; a avaliação final mede o resultado real, já exportado.

## Como evoluir

- Troque a taxonomia por uma sua e meça de novo se o base com um bom prompt ainda erra: sem esse erro, não há o que ajustar.
- Reserve uma fatia protegida (por exemplo, perguntas gerais do seu domínio, em maior número) e transforme a regressão numa verificação de verdade.
- Treine com o posto 4 e com o 64 e compare na validação.
- Exporte também quantizado (o conversor do llama.cpp aceita `q8_0`) e meça o efeito, como no laboratório de benchmark de quantizações.
