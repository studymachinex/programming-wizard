import { ExternalLink } from "lucide-react";
import { ProblemToggle } from "@/components/problem-toggle";
import { PracticeTimer } from "@/components/practice-timer";
import { ProblemTimeBadge } from "@/components/attempt-summary";
import { EMPTY_STATS, type AttemptStats } from "@/lib/practice";
import { targetSecFor, type TimerTargets } from "@/lib/timer";

export type ProblemRowData = {
  id: string;
  title: string;
  platform: string;
  url: string;
  difficulty: string;
  topic: string;
  description?: string | null;
  progress: { status: string }[];
};

/** Linha de um problema externo: marcar como resolvido, link, cronômetro e melhor tempo. */
export function ProblemRow({
  problem,
  stats = EMPTY_STATS,
  timerTargets,
  href,
  detail,
  showDescription = false,
}: {
  problem: ProblemRowData;
  stats?: AttemptStats;
  timerTargets: TimerTargets;
  /** Para onde o cronômetro volta. */
  href: string;
  /** Texto da segunda linha; o padrão é "plataforma · tópico". */
  detail?: string;
  /** Mostra a orientação do problema (o que fazer e o que observar) abaixo do título. */
  showDescription?: boolean;
}) {
  const solved = problem.progress[0]?.status === "solved";
  const last = stats.lastSolved;
  return (
    <div className={`flex gap-2 px-4 py-2.5 ${showDescription ? "items-start" : "items-center"}`}>
      <ProblemToggle problemId={problem.id} solved={solved} compact />
      <div className="min-w-0 flex-1">
        <a href={problem.url} target="_blank" rel="noopener noreferrer" className="group block">
          <p className="truncate text-[11.5px] text-zinc-300 group-hover:text-white">{problem.title}</p>
          <p className="mt-0.5 font-mono text-[8.5px] uppercase tracking-wider text-zinc-600">
            {detail ?? `${problem.platform} · ${problem.topic}`}
          </p>
        </a>
        {showDescription && problem.description ? (
          <p className="mt-1 max-w-2xl text-[11.5px] leading-relaxed text-zinc-500">{problem.description}</p>
        ) : null}
        <PracticeTimer
          className="mt-1.5"
          compact
          targetType="problem"
          targetId={problem.id}
          title={problem.title}
          difficulty={problem.difficulty}
          targetSec={targetSecFor(problem.difficulty, timerTargets)}
          href={href}
          problemUrl={problem.url}
        />
      </div>
      <ProblemTimeBadge bestSec={stats.bestSec} lastOver={Boolean(last && last.durationSec > last.targetSec)} />
      <ExternalLink className="h-3 w-3 shrink-0 text-zinc-700" />
    </div>
  );
}
