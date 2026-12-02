# Lote P0: executor Python

Hoje o runner executa Java (`lib/runner/java.ts`, JUnit via `runner/PwTestRunner.java`) e SQL
(`lib/runner/sql.ts`). Este lote adiciona **Python com pytest**, reaproveitando a interface de resultado do Java
para que a tela de testes funcione igual.

## Ambiente Python do projeto

- Script idempotente `scripts/setup-python-runner.mjs` (`npm run runner:python`; entra no `npm run setup`
  depois de `db:sandbox`):
  - acha o Python: `PYTHON` do `.env`, senão `python`, senão `py -3` (Windows). Exige **>= 3.11**; mensagem
    clara se não achar.
  - cria o venv em `.runner/py` (já ignorado? conferir `.gitignore`; `.runner/` deve estar ignorado) e instala
    `runner/python/requirements.txt` com versões **fixas** (as mais recentes estáveis com wheel para a versão
    do Python local; hoje 3.14): `pytest`, `pytest-timeout`, `numpy`, `pandas`, `scipy`, `scikit-learn`,
    `pydantic`.
  - confere com `python -c "import numpy, pandas, scipy, sklearn, pydantic, pytest"` e imprime as versões.
  - grava um carimbo (`.runner/py/.pw-stamp` com hash do requirements) para não reinstalar à toa.
- `.env.example` documenta `PYTHON` (opcional).

## Lib `pwai` (`runner/python/pwai/`)

Pacote pequeno, puro Python (stdlib + numpy), entra no `PYTHONPATH` de toda execução. É a "infraestrutura de
simulação" dos exercícios: eles importam daqui em vez de reimplementar o mesmo modelo falso em cada arquivo.
Tipada, documentada em português, com testes próprios (`runner/python/tests/`, rodados por
`npm run runner:python -- --self-test` ou script equivalente).

| Módulo | Conteúdo |
|---|---|
| `pwai.llm` | `Message(role, content, tool_calls=None, tool_call_id=None)`; `ToolCall(id, name, arguments: dict)`; `ToolSpec(name, description, parameters: dict)` (JSON Schema); `Usage(prompt_tokens, completion_tokens)`; `ChatResponse(message, usage, finish_reason, model)`; protocolo `ChatModel.chat(messages, tools=None, **params) -> ChatResponse` |
| `pwai.fake` | `ScriptedModel(steps, model="fake-1")`: cada passo é um `ChatResponse`, um texto, uma lista de `ToolCall`, uma exceção (levantada) ou um callable `(messages, tools) -> ChatResponse`; registra todas as chamadas em `.calls` (cópia das mensagens); erro claro quando o roteiro acaba. `EchoModel` e `RuleModel(rules)` (regex na última mensagem -> resposta) para exercícios simples. Uso de tokens calculado com `pwai.tokens` |
| `pwai.errors` | `RateLimitError(retry_after)`, `ModelTimeoutError`, `ServerError(status)`, `ContextLengthError`, todas herdando de `ModelError` |
| `pwai.tokens` | `count_tokens(text)` determinístico (regex: palavras, números, pontuação; palavras longas contam 1 token a cada 4 caracteres) e `count_message_tokens(messages)` com overhead fixo por mensagem. Documentar que é **aproximação didática**, não um tokenizador real |
| `pwai.embed` | `HashEmbedder(dim=128)`: bag of words + trigramas de caracteres com hashing estável (não usar `hash()` do Python, que é aleatório por processo; usar `zlib.crc32` ou `hashlib`), normalizado L2, devolve `numpy.ndarray`. Textos parecidos ficam próximos. `cosine(a, b)` |
| `pwai.clock` | `FakeClock(start=0.0)` com `now()`, `sleep(s)` (só avança), `advance(s)` |
| `pwai.data` | Dados pequenos e originais em JSON, carregados por função: `corpus_politicas()` (~40 trechos de políticas internas fictícias de uma empresa, com id, título, seção, texto, data), `faq_suporte()` (~30 perguntas com resposta de referência e ids dos trechos que a sustentam). Os módulos de RAG e avaliação usam esses dados. Outros conjuntos entram nos lotes que precisarem |

Regra: exercícios podem importar `pwai`, mas o **conceito treinado** sempre fica no código do aluno (o
exercício de BM25 não ganha BM25 pronto da lib).

## Formato do exercício Python

`exerciseSchema` ganha a variante `language: "python"`:

```jsonc
{
  "language": "python",
  "slug": "ai-py-dataclass-pedido",
  "starterCode": "from dataclasses import dataclass\n\n...\ndef total(...):\n    raise NotImplementedError(\"implemente\")\n",
  "solutionCode": "...",            // conteúdo de solution.py
  "tests": "from solution import total\n\ndef test_soma_itens():\n    ...", // conteúdo de test_solution.py (pytest)
  "hints": ["..."]
}
```

- Zod: `tests` precisa conter `def test_`. `language` continua com padrão `"java"` quando ausente.
- O código do aluno é **`solution.py`**; os testes importam `from solution import ...`.
- Atividades de aula: `codeActivitySchema` ganha `language: "java" | "python"` (padrão `"java"`); a regra de
  `tests` vira: Java contém `@Test`, Python contém `def test_`. Prisma: `LessonActivity.language String
  @default("java")`; o seed grava o campo. `Exercise.language` já existe.

## Executor (`lib/runner/python.ts`)

```ts
runPythonTests({ code, tests }): Promise<RunResult>   // mesmo RunResult do Java
```

- Mover os tipos `RunResult`, `TestResult`, `Diagnostic` para `lib/runner/types.ts` (java.ts reexporta).
- Por execução: diretório temporário com `solution.py`, `test_solution.py` e `conftest.py` (copiado de
  `runner/python/pw_conftest.py`). `PYTHONPATH` = diretório temporário + `runner/python`. Executável =
  `.runner/py/Scripts/python.exe` (Windows) ou `.runner/py/bin/python`. Se o venv não existir: `status:
  "error"` com "Rode `npm run runner:python` para preparar o Python.".
- **Erro de sintaxe** vira `compile_error`: antes do pytest, `python -m py_compile solution.py` (e dos testes);
  extrair linha e mensagem do `SyntaxError`/`IndentationError` para `Diagnostic { file: "solution", line }`
  (o editor já mostra diagnósticos).
- pytest: `python -m pytest -q -p no:cacheprovider --timeout=6 --timeout-method=thread test_solution.py`,
  com timeout de processo de 45 s e `MAX_PARALLEL = 2` (fila compartilhada com o Java, ou fila própria de 2).
- O `pw_conftest.py`:
  - **bloqueia rede** (monkeypatch de `socket.socket.connect`, `socket.create_connection` e
    `socket.getaddrinfo` levantando `RuntimeError("rede desligada nos exercícios")`);
  - fixa `random.seed(0)` e `numpy.random.seed(0)` antes de cada teste;
  - grava um JSON de resultados (hook `pytest_runtest_logreport` + `pytest_collectreport`) com, por teste:
    nome, **display** (primeira linha da docstring, senão o nome sem `test_` e com `_` -> espaço),
    status (`passed|failed|error|timeout`), ms, mensagem curta (a linha `E ...` do assert reescrito do pytest
    e a comparação), saída capturada (stdout, cortada em 4 KB);
  - erro de coleta (ex.: `ImportError` porque o aluno apagou uma função) vira `status: "error"` com mensagem
    em português apontando a linha do `solution.py` quando houver.
- Saída com mais de 2 MB é cortada, como no Java. `windowsHide: true`.
- Mensagem de falha legível: para `assert a == b`, mostrar "esperado X, obtido Y" a partir da introspecção do
  pytest (o `longrepr` já traz; extrair as linhas `E`).

`app/api/run/route.ts`: escolhe `runPythonTests` quando `exercise.language === "python"` ou
`activity.language === "python"`. `scripts/check-exercises.ts`: ramo Python (solução passa; starter não pode
ter `compile_error` e não pode passar).

## Interface

- `@codemirror/lang-python` no `components/code-editor.tsx`: `language` aceita `"python"`, indentação de 4
  espaços, `aria-label` "Editor de código Python", sem o autocomplete de Java (pode ter um conjunto pequeno de
  palavras: `def`, `return`, `import`, `from`, `class`, `dataclass`, `self`, `None`, `True`, `False`, nomes da
  `pwai`).
- `components/code-runner.tsx` e páginas de exercício/atividade repassam `language` (hoje `"java" | "sql"`).
  Rótulos que dizem "JUnit", "Java" ou "compilar" passam a depender da linguagem ("pytest", "Python",
  "verificar sintaxe").
- O cronômetro (lote B da prática) funciona sem mudança.
- `validate-content.ts`: aula da trilha `ai-engineering` exige bloco ```python (não ```java); a regra de Java
  continua para as demais trilhas. Generalizar com um mapa `trilha -> linguagem das aulas` ou um campo opcional
  `lessonLanguage` no `track.json` (preferível: campo `language: "java" | "python"` no `trackSchema`, padrão
  `"java"`).
- `trackSchema.modules` passa a `.min(1)`.

## Conteúdo do P0

- `track.json` da trilha (metadados da README) com o **módulo 1 `python-para-java`** contendo as aulas 1–3 e
  os 10 primeiros exercícios (ver modulos.md). Os demais módulos entram nos lotes seguintes.
- Pelo menos 2 exercícios do P0 usam `pwai` (um com `ScriptedModel`, um com `HashEmbedder` ou `count_tokens`)
  para provar a lib ponta a ponta. Esses podem ficar no módulo 1 como "aquecimento" ou já no módulo 5, à
  escolha do implementador, desde que o `track.json` continue válido.

## Critérios de aceite do P0

1. `npm run runner:python` cria o venv do zero e é no-op na segunda vez; self-test da `pwai` verde.
2. `npx tsx scripts/check-exercises.ts ai-` verde; `check-exercises` sem filtro continua verde para Java e SQL
   (rodar ao menos uma amostra Java e uma SQL).
3. Erro de sintaxe aparece como diagnóstico na linha certa do editor; `ImportError` vira mensagem legível;
   teste que faz `while True: pass` termina por timeout sem travar o servidor; teste que tenta abrir socket
   falha com a mensagem de rede desligada.
4. Na interface (revisor confere com captura): editor com realce Python, lista de testes com nomes em
   português, falha mostrando esperado/obtido, cronômetro funcionando.
5. `npm run typecheck`, `npm run validate:content`, `npm run seed` verdes; `/trilhas/ai-engineering` e um
   `/exercicios/<slug>` Python respondem 200.
