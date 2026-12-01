import { formatDuration } from "@/lib/timer";

/** "Melhor tempo 18:32 · 3 tentativas cronometradas" (vazio quando não há tentativas). */
export function AttemptSummary({ count, bestSec }: { count: number; bestSec: number | null }) {
  if (count === 0) return null;
  return (
    <p className="font-mono text-[10.5px] text-zinc-500">
      {bestSec !== null ? (
        <>
          Melhor tempo <span className="text-zinc-300">{formatDuration(bestSec)}</span> ·{" "}
        </>
      ) : null}
      {count} {count === 1 ? "tentativa cronometrada" : "tentativas cronometradas"}
    </p>
  );
}

/** Selo da linha do problema: melhor tempo e, se a última resolvida passou da meta, "acima da meta". */
export function ProblemTimeBadge({
  bestSec,
  lastOver,
}: {
  bestSec: number | null;
  lastOver: boolean;
}) {
  if (bestSec === null) return null;
  return (
    <span className="flex shrink-0 items-center gap-1.5">
      <span className="font-mono text-[10px] text-zinc-400" title="Melhor tempo resolvido">
        {formatDuration(bestSec)}
      </span>
      {lastOver && (
        <span className="rounded border border-amber-400/25 bg-amber-400/[0.08] px-1.5 py-0.5 font-mono text-[8px] uppercase tracking-wider text-amber-300" title="A última tentativa resolvida passou da meta">
          acima da meta
        </span>
      )}
    </span>
  );
}
