/** Helpers puros do cronômetro de prática (usáveis no servidor e no navegador). */

export const TIMER_KEYS = ["facil", "medio", "dificil", "especialista", "atividade"] as const;
export type TimerKey = (typeof TIMER_KEYS)[number];
export type TimerTargets = Record<TimerKey, number>;

/** Metas padrão em minutos. */
export const DEFAULT_TARGETS: TimerTargets = {
  facil: 15,
  medio: 25,
  dificil: 40,
  especialista: 60,
  atividade: 20,
};

export const TIMER_KEY_LABELS: Record<TimerKey, string> = {
  facil: "Fácil",
  medio: "Médio",
  dificil: "Difícil",
  especialista: "Especialista",
  atividade: "Atividade de código",
};

export type TargetType = "problem" | "exercise" | "activity";

export const MIN_ATTEMPT_SEC = 30;

/** Mescla o JSON salvo no perfil com os padrões, descartando valores inválidos. */
export function resolveTargets(raw: unknown): TimerTargets {
  const out = { ...DEFAULT_TARGETS };
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    for (const key of TIMER_KEYS) {
      const value = (raw as Record<string, unknown>)[key];
      if (typeof value === "number" && Number.isFinite(value) && value >= 1 && value <= 600) out[key] = Math.round(value);
    }
  }
  return out;
}

/** Meta em segundos para uma dificuldade ("atividade" ou desconhecida usa a meta de atividade). */
export function targetSecFor(difficulty: string, targets: Partial<TimerTargets> = DEFAULT_TARGETS): number {
  const merged = { ...DEFAULT_TARGETS, ...targets };
  const key = (TIMER_KEYS as readonly string[]).includes(difficulty) ? (difficulty as TimerKey) : "atividade";
  return merged[key] * 60;
}

/** `mm:ss`, ou `h:mm:ss` acima de 1 h. */
export function formatDuration(sec: number): string {
  const total = Math.max(0, Math.floor(sec));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, "0");
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${ss}`;
  return `${String(m).padStart(2, "0")}:${ss}`;
}

/** Texto do resultado: "Resolvido em 18:32 · meta 25:00" etc. */
export function describeResult(r: { durationSec: number; targetSec: number; solved: boolean }): { text: string; within: boolean } {
  const within = r.durationSec <= r.targetSec;
  const verb = r.solved ? "Resolvido" : "Encerrado";
  if (within) return { text: `${verb} em ${formatDuration(r.durationSec)} · meta ${formatDuration(r.targetSec)}`, within };
  const over = Math.max(1, Math.round((r.durationSec - r.targetSec) / 60));
  return { text: `${verb} em ${formatDuration(r.durationSec)} · ${over} min acima da meta`, within };
}
