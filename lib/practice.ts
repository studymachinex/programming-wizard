import { prisma } from "@/lib/prisma";
import { PROFILE_ID } from "@/lib/data";
import { resolveTargets, type TargetType, type TimerTargets } from "@/lib/timer";

export type AttemptStats = {
  count: number;
  bestSec: number | null;
  /** Última tentativa resolvida, para o selo "acima da meta". */
  lastSolved: { durationSec: number; targetSec: number } | null;
};

export async function getTimerTargets(): Promise<TimerTargets> {
  const profile = await prisma.profile.findUnique({ where: { id: PROFILE_ID }, select: { timerTargets: true } });
  return resolveTargets(profile?.timerTargets);
}

/** Estatísticas de tentativas por alvo (sem cache: a tabela é pequena e muda a cada tentativa). */
export async function getAttemptStats(targetType: TargetType, ids?: string[]): Promise<Map<string, AttemptStats>> {
  const rows = await prisma.practiceAttempt.findMany({
    where: { profileId: PROFILE_ID, targetType, ...(ids ? { targetId: { in: ids } } : {}) },
    orderBy: { finishedAt: "asc" },
    select: { targetId: true, durationSec: true, targetSec: true, solved: true },
  });
  const map = new Map<string, AttemptStats>();
  for (const row of rows) {
    const cur = map.get(row.targetId) ?? { count: 0, bestSec: null, lastSolved: null };
    cur.count += 1;
    if (row.solved) {
      cur.bestSec = cur.bestSec === null ? row.durationSec : Math.min(cur.bestSec, row.durationSec);
      cur.lastSolved = { durationSec: row.durationSec, targetSec: row.targetSec };
    }
    map.set(row.targetId, cur);
  }
  return map;
}

export const EMPTY_STATS: AttemptStats = { count: 0, bestSec: null, lastSolved: null };

export type TimerSummaryRow = { key: string; count: number; withinPct: number; medianSec: number };

function median(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

/** Tentativas dos últimos 30 dias: total, % dentro da meta e mediana de tempo por dificuldade (só resolvidas). */
export async function getTimerSummary(days = 30) {
  const since = new Date(Date.now() - days * 24 * 3600 * 1000);
  const rows = await prisma.practiceAttempt.findMany({
    where: { profileId: PROFILE_ID, finishedAt: { gte: since } },
    select: { difficulty: true, durationSec: true, targetSec: true, solved: true },
  });
  const by = new Map<string, { durations: number[]; within: number }>();
  for (const r of rows) {
    if (!r.solved) continue;
    const cur = by.get(r.difficulty) ?? { durations: [], within: 0 };
    cur.durations.push(r.durationSec);
    if (r.durationSec <= r.targetSec) cur.within += 1;
    by.set(r.difficulty, cur);
  }
  const order = ["facil", "medio", "dificil", "especialista", "atividade"];
  const perDifficulty: TimerSummaryRow[] = order
    .filter((key) => by.has(key))
    .map((key) => {
      const v = by.get(key)!;
      return { key, count: v.durations.length, withinPct: Math.round((v.within / v.durations.length) * 100), medianSec: median(v.durations) };
    });
  return {
    attempts: rows.length,
    solved: rows.filter((r) => r.solved).length,
    perDifficulty,
  };
}
