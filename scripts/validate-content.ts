import { promises as fs } from "node:fs";
import path from "node:path";
import {
  activitiesFileSchema,
  exerciseSchema,
  labCaseSchema,
  labSchema,
  problemsFileSchema,
  projectsFileSchema,
  trackSchema,
} from "../lib/content-schema";

const CONTENT_DIR = path.join(process.cwd(), "content");
const TRACKS_DIR = path.join(CONTENT_DIR, "tracks");
const PROBLEMS_DIR = path.join(CONTENT_DIR, "problems");

let errors = 0;
let warnings = 0;

function fail(msg: string) {
  errors += 1;
  console.error(`❌ ${msg}`);
}
function warn(msg: string) {
  warnings += 1;
  console.warn(`⚠️  ${msg}`);
}

async function readJson(file: string) {
  return JSON.parse(await fs.readFile(file, "utf8"));
}

const LAB_FILES = ["lab.json", "README.md", "starter/solucao.py", "solucao/solucao.py", "casos.jsonl", "avaliar.py"];

async function validateLabs(track: string, base: string, moduleSlugs: Set<string>, labSlugs: Set<string>) {
  const labsDir = path.join(base, "labs");
  let entries;
  try {
    entries = (await fs.readdir(labsDir, { withFileTypes: true })).filter((d) => d.isDirectory());
  } catch {
    return;
  }
  for (const entry of entries) {
    const where = `${track}/labs/${entry.name}`;
    const root = path.join(labsDir, entry.name);
    for (const file of LAB_FILES) {
      try {
        await fs.access(path.join(root, file));
      } catch {
        fail(`${where}: arquivo ausente ${file}`);
      }
    }
    let lab;
    try {
      lab = labSchema.parse(await readJson(path.join(root, "lab.json")));
    } catch (e) {
      fail(`${where}: lab.json inválido — ${(e as Error).message}`);
      continue;
    }
    if (lab.slug !== entry.name) fail(`${where}: slug do lab.json é "${lab.slug}"`);
    if (labSlugs.has(lab.slug)) fail(`laboratório duplicado global: ${lab.slug}`);
    labSlugs.add(lab.slug);
    if (!moduleSlugs.has(lab.moduleSlug)) fail(`${where}: moduleSlug "${lab.moduleSlug}" não existe na trilha`);

    try {
      const lines = (await fs.readFile(path.join(root, "casos.jsonl"), "utf8")).split(/\r?\n/).filter((l) => l.trim());
      const ids = new Set<string>();
      lines.forEach((line, i) => {
        try {
          const c = labCaseSchema.parse(JSON.parse(line));
          if (ids.has(c.id)) fail(`${where}: caso repetido "${c.id}" (linha ${i + 1})`);
          ids.add(c.id);
        } catch (e) {
          fail(`${where}: casos.jsonl linha ${i + 1} inválida — ${(e as Error).message}`);
        }
      });
      if (lines.length < 20) warn(`${where}: só ${lines.length} casos (intervalo de confiança muito largo)`);
    } catch {
      /* ausência já foi reportada acima */
    }
  }
}

async function main() {
  const dirs = (await fs.readdir(TRACKS_DIR, { withFileTypes: true }))
    .filter((d) => d.isDirectory())
    .map((d) => d.name);

  const exerciseSlugs = new Set<string>();
  const activitySlugs = new Set<string>();
  let totalActivities = 0;
  const problemSlugs = new Map<string, string>();
  let totalLessons = 0;
  let totalExercises = 0;
  let totalProblems = 0;
  let totalWords = 0;
  const labSlugs = new Set<string>();
  const lessonsByTrack = new Map<string, Set<string>>();
  const lessonRefs: { where: string; track: string; lesson: string }[] = [];

  for (const dir of dirs) {
    const base = path.join(TRACKS_DIR, dir);
    const manifestPath = path.join(base, "track.json");
    let manifest;
    try {
      manifest = trackSchema.parse(await readJson(manifestPath));
    } catch (e) {
      fail(`${dir}: manifesto inválido — ${(e as Error).message}`);
      continue;
    }
    if (manifest.slug !== dir) fail(`${dir}: slug do manifesto é "${manifest.slug}"`);

    const moduleSlugs = new Set<string>();
    const lessonSlugs = new Set<string>();

    for (const mod of manifest.modules) {
      if (moduleSlugs.has(mod.slug)) fail(`${dir}: módulo duplicado "${mod.slug}"`);
      moduleSlugs.add(mod.slug);
      if (!mod.exercises.length) warn(`${dir}/${mod.slug}: sem exercício local`);

      for (const lesson of mod.lessons) {
        if (lessonSlugs.has(lesson.slug)) fail(`${dir}: aula duplicada "${lesson.slug}"`);
        lessonSlugs.add(lesson.slug);
        lessonsByTrack.set(dir, (lessonsByTrack.get(dir) ?? new Set<string>()).add(lesson.slug));
        if (!lesson.file.startsWith("lessons/")) warn(`${dir}/${lesson.slug}: file fora de lessons/`);
        try {
          const content = await fs.readFile(path.join(base, lesson.file), "utf8");
          const words = content.trim().split(/\s+/).length;
          totalWords += words;
          if (words < 550) warn(`${dir}/${lesson.slug}: apenas ${words} palavras`);
          if (/^# /m.test(content.replace(/```[\s\S]*?```/g, ""))) warn(`${dir}/${lesson.slug}: contém H1 no markdown`);
          const fence = manifest.language === "python" ? "python" : "java";
          if (!new RegExp("```" + fence).test(content)) warn(`${dir}/${lesson.slug}: sem bloco ${fence === "python" ? "Python" : "Java"}`);
          if (manifest.language === "python" && /```java/.test(content)) warn(`${dir}/${lesson.slug}: bloco Java em aula da trilha Python`);
          if (manifest.language === "python" && (content.match(/```python/g) ?? []).length < 2) warn(`${dir}/${lesson.slug}: menos de 2 blocos Python`);
        } catch {
          fail(`${dir}: aula ausente ${lesson.file}`);
        }
        try {
          const activities = activitiesFileSchema.parse(await readJson(path.join(base, "activities", `${lesson.slug}.json`)));
          for (const a of activities) {
            if (activitySlugs.has(a.slug)) fail(`atividade duplicada global: ${a.slug}`);
            activitySlugs.add(a.slug);
            totalActivities += 1;
          }
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== "ENOENT") fail(`${dir}/${lesson.slug}: atividades inválidas — ${(e as Error).message}`);
        }
        for (const [qi, q] of (lesson.quiz ?? []).entries()) {
          if (q.answer < 0 || q.answer >= q.options.length) {
            fail(`${dir}/${lesson.slug}: quiz ${qi} com answer fora do intervalo`);
          }
        }
      }

      for (const ex of mod.exercises) {
        try {
          const parsed = exerciseSchema.parse(await readJson(path.join(base, ex)));
          totalExercises += 1;
          if (exerciseSlugs.has(parsed.slug)) fail(`exercício duplicado global: ${parsed.slug}`);
          exerciseSlugs.add(parsed.slug);
          if (parsed.language === "python" && !parsed.tests.includes("def test_")) warn(`${ex}: testes sem def test_`);
          if (parsed.language === "java") {
            if (!parsed.tests.includes("@Test")) warn(`${ex}: testes sem @Test`);
            if (!parsed.statement.includes("## Restri")) warn(`${ex}: enunciado sem seção de restrições`);
          }
        } catch (e) {
          fail(`${dir}: exercício inválido ${ex} — ${(e as Error).message}`);
        }
      }
      totalLessons += mod.lessons.length;
    }

    await validateLabs(dir, base, moduleSlugs, labSlugs);

    const problemsPath = path.join(PROBLEMS_DIR, `${dir}.json`);
    try {
      const problems = problemsFileSchema.parse(await readJson(problemsPath));
      totalProblems += problems.length;
      for (const p of problems) {
        if (problemSlugs.has(p.slug)) {
          fail(`problema duplicado global: ${p.slug} (${dir} e ${problemSlugs.get(p.slug)})`);
        }
        problemSlugs.set(p.slug, dir);
        if (p.moduleSlug && !moduleSlugs.has(p.moduleSlug)) fail(`${dir}/${p.slug}: moduleSlug "${p.moduleSlug}" não existe na trilha`);
        if (p.lessonTrack && !p.lessonSlug) fail(`${dir}/${p.slug}: lessonTrack sem lessonSlug`);
        if (p.lessonSlug) lessonRefs.push({ where: `${dir}/${p.slug}`, track: p.lessonTrack ?? dir, lesson: p.lessonSlug });
        if (p.platform === "LeetCode" && !p.url.includes("leetcode.com/problems/")) {
          warn(`${dir}/${p.slug}: URL de LeetCode suspeita`);
        }
        if (p.platform === "Beecrowd" && !p.url.includes("beecrowd.com")) {
          warn(`${dir}/${p.slug}: URL de Beecrowd suspeita`);
        }
      }
    } catch (e) {
      fail(`${dir}: arquivo de problemas ausente/inválido (${(e as Error).message})`);
    }
  }

  // Depois do laço: a aula pode ser de uma trilha lida depois da do problema.
  for (const ref of lessonRefs) {
    if (!lessonsByTrack.get(ref.track)?.has(ref.lesson)) fail(`${ref.where}: aula "${ref.track}/${ref.lesson}" não existe`);
  }

  try {
    const projects = projectsFileSchema.parse(await readJson(path.join(CONTENT_DIR, "projects.json")));
    console.log(`\n📦 Projetos: ${projects.length}`);
  } catch {
    warn("content/projects.json ausente ou inválido");
  }

  console.log(
    `\n📚 ${dirs.length} trilhas · ${totalLessons} aulas · ${totalExercises} exercícios · ${totalActivities} atividades · ${totalProblems} problemas · ${labSlugs.size} laboratórios · ~${Math.round(
      totalWords / 1000
    )}k palavras`
  );
  console.log(errors ? `\n💥 ${errors} erro(s), ${warnings} aviso(s)` : `\n✅ Conteúdo válido (${warnings} aviso(s))`);
  if (errors) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
