import fs from "node:fs";
import path from "node:path";
import { labSchema, type LabManifest } from "./content-schema";

const ROOT = process.cwd();
const TRACKS_DIR = path.join(ROOT, "content", "tracks");
const WORKSPACE_DIR = path.join(ROOT, "labs-workspace");
const RESULTS_DIR = path.join(WORKSPACE_DIR, ".resultados");
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export type LabSliceResult = { n: number; nota: number; ic95: [number, number] };

/** JSON gravado por `npm run lab:avaliar` (resultados do servidor falso nunca são gravados nem lidos). */
export type LabResult = {
  lab: string;
  modelo: string;
  em: string;
  n: number;
  nota: number;
  ic95: [number, number];
  metodo_ic: string;
  por_fatia: Record<string, LabSliceResult>;
  latencia: { p50_s: number; p95_s: number };
  tokens: { prompt: number; saida: number };
  falhas: Array<{ id: string; fatia: string; nota: number; detalhe: string }>;
};

export type LabState = "nao_iniciado" | "em_andamento" | "abaixo_do_minimo" | "concluido";

export type LabSummary = LabManifest & {
  trackSlug: string;
  state: LabState;
  result: LabResult | null;
};

export type LabDetail = LabSummary & {
  readme: string;
  solution: Array<{ file: string; code: string }>;
};

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch {
    return null;
  }
}

function isRange(v: unknown): v is [number, number] {
  return Array.isArray(v) && v.length === 2 && v.every((x) => typeof x === "number");
}

export function getLabResult(slug: string): LabResult | null {
  if (!SLUG.test(slug)) return null;
  const r = readJson<Partial<LabResult> & { servidor_falso?: boolean }>(path.join(RESULTS_DIR, `${slug}.json`));
  if (!r || r.servidor_falso || typeof r.nota !== "number" || !isRange(r.ic95) || typeof r.n !== "number") return null;
  return {
    lab: r.lab ?? slug,
    modelo: r.modelo ?? "",
    em: r.em ?? "",
    n: r.n,
    nota: r.nota,
    ic95: r.ic95,
    metodo_ic: r.metodo_ic ?? "",
    por_fatia: r.por_fatia ?? {},
    latencia: r.latencia ?? { p50_s: 0, p95_s: 0 },
    tokens: r.tokens ?? { prompt: 0, saida: 0 },
    falhas: Array.isArray(r.falhas) ? r.falhas : [],
  };
}

export function labState(lab: Pick<LabManifest, "slug" | "notaMinima">, result: LabResult | null): LabState {
  if (result) return result.nota >= lab.notaMinima ? "concluido" : "abaixo_do_minimo";
  return fs.existsSync(path.join(WORKSPACE_DIR, lab.slug)) ? "em_andamento" : "nao_iniciado";
}

function summarize(trackSlug: string, manifest: LabManifest): LabSummary {
  const result = getLabResult(manifest.slug);
  return { ...manifest, trackSlug, result, state: labState(manifest, result) };
}

function readManifest(trackSlug: string, slug: string): LabManifest | null {
  const parsed = labSchema.safeParse(readJson(path.join(TRACKS_DIR, trackSlug, "labs", slug, "lab.json")));
  return parsed.success && parsed.data.slug === slug ? parsed.data : null;
}

function labSlugs(trackSlug: string): string[] {
  try {
    return fs
      .readdirSync(path.join(TRACKS_DIR, trackSlug, "labs"), { withFileTypes: true })
      .filter((d) => d.isDirectory() && SLUG.test(d.name))
      .map((d) => d.name);
  } catch {
    return [];
  }
}

export function getLabsForTrack(trackSlug: string): LabSummary[] {
  if (!SLUG.test(trackSlug)) return [];
  return labSlugs(trackSlug)
    .map((slug) => readManifest(trackSlug, slug))
    .filter((m): m is LabManifest => m !== null)
    .sort((a, b) => a.order - b.order || a.slug.localeCompare(b.slug))
    .map((m) => summarize(trackSlug, m));
}

export function getLabsForModule(trackSlug: string, moduleSlug: string): LabSummary[] {
  return getLabsForTrack(trackSlug).filter((l) => l.moduleSlug === moduleSlug);
}

/** O slug vira caminho só depois do regex e de existir na lista de laboratórios da trilha. */
export function getLab(trackSlug: string, slug: string): LabDetail | null {
  if (!SLUG.test(trackSlug) || !SLUG.test(slug) || !labSlugs(trackSlug).includes(slug)) return null;
  const manifest = readManifest(trackSlug, slug);
  if (!manifest) return null;
  const dir = path.join(TRACKS_DIR, trackSlug, "labs", slug);
  const read = (file: string) => {
    try {
      return fs.readFileSync(path.join(dir, file), "utf8");
    } catch {
      return null;
    }
  };
  const solutionDir = path.join(dir, "solucao");
  const solution = fs
    .readdirSync(solutionDir)
    // Arquivos de código da referência; o laboratório de produção também entrega o Dockerfile e o compose.
    .filter((f) => f.endsWith(".py") || f === "Dockerfile" || f.endsWith(".yaml"))
    .sort()
    .map((file) => ({ file, code: read(`solucao/${file}`) ?? "" }));
  return { ...summarize(trackSlug, manifest), readme: read("README.md") ?? "", solution };
}

export const LAB_STATE_LABEL: Record<LabState, string> = {
  nao_iniciado: "não iniciado",
  em_andamento: "em andamento",
  abaixo_do_minimo: "abaixo do mínimo",
  concluido: "concluído",
};

export function labPercent(value: number): string {
  return `${Math.round(value * 100)}%`;
}
