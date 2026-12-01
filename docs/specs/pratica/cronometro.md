# Lote B: cronômetro opcional

O cronômetro é **opcional**: nada muda para quem não clicar nele. Ele mede quanto tempo cada tentativa levou,
compara com uma meta pela dificuldade e guarda o histórico.

## Metas padrão

| Dificuldade | Meta |
|---|---|
| fácil | 15 min |
| médio | 25 min |
| difícil | 40 min |
| especialista | 60 min |
| atividade de código (sem dificuldade) | 20 min |

As metas são editáveis em `/configuracoes` (seção "Cronômetro"), salvas no perfil.

## Modelo (Prisma)

```prisma
model PracticeAttempt {
  id          String   @id @default(cuid())
  profileId   String
  targetType  String   // "problem" | "exercise" | "activity"
  targetId    String   // id de ExternalProblem, Exercise ou LessonActivity
  difficulty  String   // dificuldade no momento da tentativa ("atividade" para atividades)
  durationSec Int      // tempo ativo, sem as pausas
  targetSec   Int      // meta vigente no momento
  solved      Boolean  // terminou resolvido (true) ou desistiu (false)
  startedAt   DateTime
  finishedAt  DateTime @default(now())

  profile Profile @relation(fields: [profileId], references: [id], onDelete: Cascade)

  @@index([profileId, targetType, targetId])
  @@index([profileId, finishedAt])
}
```

E em `Profile`: `timerTargets Json?` (objeto `{ facil, medio, dificil, especialista, atividade }` em minutos;
ausente = padrão). Um helper `lib/timer.ts` exporta `DEFAULT_TARGETS`, `targetSecFor(difficulty, targets)` e
`formatDuration(sec)` (`mm:ss`, ou `h:mm:ss` acima de 1 h).

`resetProgress` (já existe em `app/actions.ts`) também apaga as tentativas.

## Estado no navegador

Um cronômetro em andamento vive no `localStorage` (chave `pw:timer:v1`), para sobreviver a recarregar a página
e a trocar de aba (o problema externo abre no LeetCode, em outra aba):

```ts
type RunningTimer = {
  targetType: "problem" | "exercise" | "activity";
  targetId: string;
  title: string;          // para o dock
  href: string;           // onde voltar (página do exercício, aula, ou /desafios)
  difficulty: string;
  targetSec: number;
  startedAt: number;      // epoch ms do primeiro início
  accumulatedMs: number;  // tempo ativo antes da pausa atual
  resumedAt: number | null; // epoch ms do último retomar; null = pausado
};
```

**Um cronômetro por vez.** Iniciar outro com um já ativo pergunta (em linha, sem `confirm()` do navegador):
"Já há um cronômetro em *X*. Descartar e começar este?". Todo acesso ao `localStorage` fica em `try/catch`;
sem storage, o cronômetro funciona só enquanto a página estiver aberta.

Um hook `useRunningTimer()` (`lib/use-running-timer.ts`) lê, escreve e assina mudanças (evento `storage` +
evento custom na mesma aba) e devolve `elapsedMs` atualizado a cada segundo enquanto roda.

## Componentes

### `PracticeTimer` (inline)

Fica no cabeçalho do exercício (`components/exercise-workspace.tsx`), da atividade de código
(`components/lesson-activity-client.tsx`) e na página/linha do problema onde houver espaço. Estados:

- **parado**: botão discreto "⏱ Cronometrar · meta 25 min".
- **rodando**: `12:34 / 25:00`, barra fina de progresso; muda para âmbar a partir de 80% da meta e vermelho
  acima dela (continua contando, sem alarme sonoro). Botões: pausar, descartar (sem gravar) e, para problema
  externo, "Resolvi" e "Desisti".
- **pausado**: tempo congelado, botões retomar e descartar.
- **concluído**: linha de resultado por alguns segundos: "Resolvido em 18:32 · meta 25:00 ✓" (verde) ou
  "Resolvido em 31:05 · 6 min acima da meta" (âmbar).

Acessível: botões com `aria-label`, o tempo em `aria-live="off"` (não anunciar todo segundo), resultado final
em `aria-live="polite"`.

### `TimerDock` (flutuante)

No `app-shell`, canto inferior direito, aparece só quando há cronômetro ativo e a página atual **não** é a do
próprio alvo: título encurtado, tempo, pausar/retomar e link para voltar (`href`). Para problema externo, o dock
também tem "Resolvi" e "Desisti". Em telas estreitas vira uma pílula compacta acima da navegação inferior.
Não cobre o botão de executar do editor.

## Fluxos

- **Problema externo**: "Cronometrar" inicia o cronômetro **e** abre o link do problema em nova aba.
  "Resolvi" grava a tentativa (`solved: true`) **e** marca o problema como resolvido (mesma lógica de
  `setProblemSolved`). "Desisti" grava `solved: false` e não marca nada.
- **Exercício e atividade de código**: o cronômetro começa pelo botão. Quando uma execução no runner passa
  todos os testes com o cronômetro deste alvo rodando, o cliente encerra e grava a tentativa como resolvida
  automaticamente. Descartar não grava nada. Se a pessoa sair sem terminar, o dock continua mostrando.
- Tentativas com menos de 30 s não são gravadas (clique sem querer).

## Ação de servidor

`recordAttempt({ targetType, targetId, durationSec, startedAt, solved })` em `app/actions.ts`:

- valida o alvo no banco e lê a dificuldade **do banco** (não confia no cliente);
- calcula `targetSec` com as metas do perfil;
- grava a tentativa; se `targetType === "problem"` e `solved`, marca o problema como resolvido;
- registra minutos de estudo como `logStudyTime` já faz (arredondando para minutos, mínimo 1);
- invalida os caches afetados e devolve `{ durationSec, targetSec, withinTarget, bestSec }`.

## Onde o tempo aparece

- **Linha do problema** (página `/desafios`, lista de problemas da trilha): melhor tempo resolvido, como
  `18:32`, e um selo âmbar "acima da meta" quando a **última** tentativa resolvida passou da meta.
- **Exercício e atividade**: abaixo do editor, "Melhor tempo 18:32 · 3 tentativas cronometradas".
- **`/desafios`**: novo filtro `tempo` com as opções "acima da meta" (última tentativa resolvida acima),
  "nunca cronometrados" e "dentro da meta". Mantém os filtros e a paginação existentes.
- **`/progresso`**: um bloco "Cronômetro" com tentativas nos últimos 30 dias, % dentro da meta por
  dificuldade e mediana de tempo por dificuldade. Seguir o padrão visual dos blocos que já existem; para
  gráfico, consultar a skill `dataviz`.

## Critérios de aceite

1. Iniciar, pausar, retomar, recarregar a página e voltar mantém o tempo certo (sem contar a pausa).
2. Problema externo: "Cronometrar" abre o link e mostra o dock nas outras páginas; "Resolvi" grava e marca.
3. Exercício: passar nos testes com o cronômetro rodando grava automaticamente e mostra o resultado.
4. Metas mudadas em `/configuracoes` valem para tentativas novas.
5. Filtro "acima da meta" em `/desafios` lista exatamente os problemas cuja última tentativa resolvida
   passou da meta.
6. Em 390 px o dock não cobre conteúdo essencial e o cronômetro inline não quebra o cabeçalho.
7. `npm run typecheck` verde; `npx prisma db push` aplicado; nenhuma página com erro no servidor de dev.
