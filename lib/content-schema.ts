import { z } from "zod";
import { PATTERN_SLUGS } from "./patterns";

export const quizQuestionSchema = z.object({
  question: z.string().min(5),
  options: z.array(z.string().min(1)).min(2).max(6),
  answer: z.number().int().min(0),
  explanation: z.string().min(5),
});

export const lessonMetaSchema = z.object({
  slug: z
    .string()
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "slug deve ser kebab-case"),
  title: z.string().min(4),
  summary: z.string().min(20),
  minutes: z.number().int().min(5).max(180),
  file: z.string().min(3),
  takeaways: z.array(z.string().min(8)).min(2).max(6),
  quiz: z.array(quizQuestionSchema).min(2).max(5).optional(),
});

export const moduleSchema = z.object({
  slug: z
    .string()
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "slug do módulo deve ser kebab-case"),
  title: z.string().min(3),
  description: z.string().min(20),
  estimatedHours: z.number().int().min(1).max(40).default(4),
  lessons: z.array(lessonMetaSchema).min(1),
  exercises: z.array(z.string()).default([]),
});

export const trackSchema = z.object({
  slug: z
    .string()
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "slug da trilha deve ser kebab-case"),
  title: z.string().min(3),
  subtitle: z.string().min(10),
  description: z.string().min(40),
  level: z.enum(["fundamento", "intermediario", "avancado", "especialista"]),
  icon: z.string().default("sparkles"),
  accent: z.string().default("arcane"),
  estimatedHours: z.number().int().min(1).max(200),
  isCore: z.boolean().default(false),
  outcomes: z.array(z.string().min(10)).min(3).max(10),
  /** Linguagem dos blocos de código das aulas (validate-content exige ```java ou ```python). */
  language: z.enum(["java", "python"]).default("java"),
  /** true: a página da trilha mostra o painel "Configurar ambiente" (docs/specs/ai-engineering/ambiente.md). */
  ambiente: z.boolean().optional(),
  modules: z.array(moduleSchema).min(1),
});

/** Como o executor de SQL decide se o aluno acertou (ver docs/specs/pratica/sql.md). */
export const sqlCheckSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("result"), ordered: z.boolean().default(false) }),
  z.object({ mode: z.literal("state"), query: z.string().min(6) }),
  z.object({
    mode: z.literal("plan"),
    query: z.string().min(6),
    mustUse: z.array(z.string().min(1)).default([]),
    mustNotUse: z.array(z.string().min(1)).default([]),
  }),
]);

const exerciseBase = z.object({
  slug: z
    .string()
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "slug do exercício deve ser kebab-case"),
  title: z.string().min(4),
  difficulty: z.enum(["facil", "medio", "dificil", "especialista"]),
  tags: z.array(z.string()).min(1).max(8),
  estimatedMinutes: z.number().int().min(5).max(480),
  statement: z.string().min(80),
  starterCode: z.string().min(10),
  solutionCode: z.string().min(10),
  hints: z.array(z.string().min(5)).min(1).max(5),
  externalUrl: z.string().url().nullable().optional(),
});

const javaExerciseSchema = exerciseBase.extend({
  language: z.literal("java").default("java"),
  tests: z.string().min(10),
});

const pythonExerciseSchema = exerciseBase.extend({
  language: z.literal("python"),
  /** Conteúdo de test_solution.py (pytest); o código do aluno é o solution.py. */
  tests: z.string().includes("def test_"),
});

const sqlExerciseSchema = exerciseBase.extend({
  language: z.literal("sql"),
  setupSql: z.string().min(10),
  check: sqlCheckSchema,
  tests: z.literal("").default(""),
});

export const exerciseSchema = z.preprocess(
  (raw) => (raw && typeof raw === "object" && !("language" in raw) ? { ...raw, language: "java" } : raw),
  z.discriminatedUnion("language", [javaExerciseSchema, sqlExerciseSchema, pythonExerciseSchema]),
);

/**
 * Atividades do fim da aula (content/tracks/<trilha>/activities/<aula>.json).
 * "code": exercício validado pelos testes no runner da plataforma.
 * "reflection": algo que o aluno faz sozinho (explicar, comparar) e marca como feito.
 */
const activitySlug = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "slug da atividade deve ser kebab-case");

export const codeActivitySchema = z.object({
  slug: activitySlug,
  kind: z.literal("code"),
  language: z.enum(["java", "python"]).default("java"),
  title: z.string().min(6),
  statement: z.string().min(60),
  starterCode: z.string().min(10),
  solutionCode: z.string().min(10),
  tests: z.string(),
  hints: z.array(z.string().min(5)).min(1).max(5),
});

export const reflectionActivitySchema = z.object({
  slug: activitySlug,
  kind: z.literal("reflection"),
  title: z.string().min(10),
});

export const activitySchema = z.discriminatedUnion("kind", [codeActivitySchema, reflectionActivitySchema]).superRefine((a, ctx) => {
  if (a.kind !== "code") return;
  const marker = a.language === "python" ? "def test_" : "@Test";
  if (!a.tests.includes(marker)) ctx.addIssue({ code: "custom", path: ["tests"], message: `tests precisa conter ${marker}` });
});
export const activitiesFileSchema = z.array(activitySchema).min(1);

/** Laboratório com modelo local (content/tracks/<trilha>/labs/<slug>/lab.json). Ver docs/specs/ai-engineering/laboratorios.md. */
export const labSchema = z.object({
  slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "slug do laboratório deve ser kebab-case"),
  title: z.string().min(4),
  summary: z.string().min(40),
  moduleSlug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  order: z.number().int().min(1),
  estimatedMinutes: z.number().int().min(10).max(600),
  metrica: z.string().min(10),
  notaMinima: z.number().gt(0).lte(1),
  /** false até a calibração com o modelo real (lote L5): a página avisa que a nota mínima é provisória. */
  calibrado: z.boolean(),
  requer: z.array(z.enum(["chat", "tools", "embeddings", "docker", "gpu"])).min(1),
  /** Modelos extras, além do padrão de chat, que o laboratório usa (nomes do Ollama): `lab.mjs` avisa se algum não foi baixado. */
  modelos: z.array(z.string().min(3)).max(4).optional(),
  /** Arquivos do workspace que rodam no venv de treino (`npm run lab -- <slug> --rodar arq.py`), em vez do venv dos exercícios. */
  scriptsTreino: z.array(z.string().regex(/^[A-Za-z0-9_]+\.py$/)).max(8).optional(),
  takeaways: z.array(z.string().min(8)).min(2).max(5),
});

/** Uma linha de casos.jsonl. */
export const labCaseSchema = z.object({
  id: z.string().min(1),
  fatia: z.string().min(1),
  entrada: z.record(z.string(), z.unknown()),
  referencia: z.unknown().optional(),
});

export const problemSchema = z.object({
  slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  title: z.string().min(3),
  platform: z.enum(["LeetCode", "HackerRank", "Beecrowd", "Codeforces", "Outro"]),
  url: z.string().url(),
  difficulty: z.enum(["facil", "medio", "dificil"]),
  level: z.number().int().min(1).max(5),
  topic: z.string().min(3),
  moduleSlug: z.string().optional(),
  /** Aula depois da qual o problema aparece em "Pratique agora". */
  lessonSlug: z.string().optional(),
  /** Trilha dessa aula, quando não é a do próprio problema (ex.: problema de algoritmos-avancados na aula de two pointers de estruturas-dados). */
  lessonTrack: z.string().optional(),
  pattern: z.enum(PATTERN_SLUGS).optional(),
  description: z.string().optional(),
});

export const problemsFileSchema = z.array(problemSchema);

export const projectSchema = z.object({
  slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  title: z.string().min(4),
  description: z.string().min(80),
  level: z.enum(["intermediario", "avancado", "especialista"]),
  estimatedHours: z.number().int().min(4).max(200),
  stack: z.array(z.string()).min(2),
  requirements: z.array(z.string().min(15)).min(5),
  stretchGoals: z.array(z.string().min(10)).default([]),
  trackSlug: z.string().optional(),
});

export const projectsFileSchema = z.array(projectSchema);

export type TrackManifest = z.infer<typeof trackSchema>;
export type ModuleManifest = z.infer<typeof moduleSchema>;
export type LessonMeta = z.infer<typeof lessonMetaSchema>;
export type ExerciseManifest = z.infer<typeof exerciseSchema>;
export type SqlCheck = z.infer<typeof sqlCheckSchema>;
export type LabManifest = z.infer<typeof labSchema>;
export type ProblemManifest = z.infer<typeof problemSchema>;
export type ProjectManifest = z.infer<typeof projectSchema>;
export type ActivityManifest = z.infer<typeof activitySchema>;
