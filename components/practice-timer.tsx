"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import Link from "next/link";
import { Check, Pause, Play, Timer, Trash2, X } from "lucide-react";
import { recordAttempt, setProblemSolved } from "@/app/actions";
import {
  onTestsPassed,
  registerInlineTimer,
  timerKey,
  useInlineTimerMounted,
  useRunningTimer,
} from "@/lib/use-running-timer";
import { MIN_ATTEMPT_SEC, describeResult, formatDuration, type TargetType } from "@/lib/timer";
import { cn } from "@/lib/utils";

export type TimerResult = { text: string; within: boolean; note?: boolean };

/** Encerra o cronômetro em andamento e grava a tentativa (se tiver 30 s ou mais). */
export function useFinishAttempt() {
  const { snapshot, discard } = useRunningTimer();
  const [result, setResult] = useState<TimerResult | null>(null);
  const [busy, setBusy] = useState(false);
  const clearRef = useRef<number | null>(null);

  const show = useCallback((r: TimerResult) => {
    setResult(r);
    if (clearRef.current) window.clearTimeout(clearRef.current);
    clearRef.current = window.setTimeout(() => setResult(null), 9000);
  }, []);

  useEffect(() => () => { if (clearRef.current) window.clearTimeout(clearRef.current); }, []);

  const finish = useCallback(
    async (solved: boolean, expected?: { targetType: string; targetId: string }) => {
      const snap = snapshot();
      if (!snap) return;
      const { timer, elapsedMs } = snap;
      if (expected && (timer.targetType !== expected.targetType || timer.targetId !== expected.targetId)) return;
      const durationSec = Math.round(elapsedMs / 1000);
      discard();
      setBusy(true);
      try {
        if (durationSec < MIN_ATTEMPT_SEC) {
          if (timer.targetType === "problem" && solved) await setProblemSolved(timer.targetId, true);
          show({ text: `Menos de ${MIN_ATTEMPT_SEC} s: tentativa não gravada`, within: true, note: true });
          return;
        }
        const res = await recordAttempt({
          targetType: timer.targetType,
          targetId: timer.targetId,
          durationSec,
          startedAt: timer.startedAt,
          solved,
        });
        if (res.ok && res.recorded) {
          show({ ...describeResult({ durationSec: res.durationSec, targetSec: res.targetSec, solved }), note: !solved });
        } else {
          show({ text: "Não consegui gravar a tentativa", within: false, note: true });
        }
      } catch {
        show({ text: "Não consegui gravar a tentativa", within: false, note: true });
      } finally {
        setBusy(false);
      }
    },
    [snapshot, discard, show],
  );

  return { finish, result, busy, dismissResult: () => setResult(null) };
}

function barTone(ratio: number) {
  if (ratio > 1) return { text: "text-rose-300", bar: "bg-rose-400" };
  if (ratio >= 0.8) return { text: "text-amber-300", bar: "bg-amber-400" };
  return { text: "text-zinc-100", bar: "bg-arcane-400" };
}

/**
 * Cronômetro opcional de um alvo. Parado: botão discreto. Rodando: tempo, meta e controles.
 * Em problema externo (`problemUrl`), iniciar também abre o link e há "Resolvi"/"Desisti";
 * em exercício/atividade, passar nos testes encerra sozinho.
 */
export function PracticeTimer({
  targetType,
  targetId,
  title,
  difficulty,
  targetSec,
  href,
  problemUrl,
  compact = false,
  className,
}: {
  targetType: TargetType;
  targetId: string;
  title: string;
  difficulty: string;
  targetSec: number;
  href?: string;
  problemUrl?: string;
  compact?: boolean;
  className?: string;
}) {
  const pathname = usePathname();
  const { timer, elapsedMs, isRunning, start, pause, resume, discard } = useRunningTimer();
  const { finish, result, busy } = useFinishAttempt();
  const [confirming, setConfirming] = useState(false);

  const mine = Boolean(timer && timer.targetType === targetType && timer.targetId === targetId);
  const elsewhere = Boolean(timer) && !mine;

  // Quando este cronômetro está na tela, o dock flutuante se esconde.
  useEffect(() => (mine ? registerInlineTimer(timerKey(targetType, targetId)) : undefined), [mine, targetType, targetId]);

  // Exercício/atividade: passou em todos os testes -> encerra como resolvido.
  useEffect(() => {
    if (targetType === "problem") return;
    return onTestsPassed((d) => {
      if (d.targetType === targetType && d.targetId === targetId) void finish(true, { targetType, targetId });
    });
  }, [targetType, targetId, finish]);

  function begin() {
    start({ targetType, targetId, title, href: href ?? pathname ?? "/", difficulty, targetSec });
    setConfirming(false);
    if (problemUrl) window.open(problemUrl, "_blank", "noopener,noreferrer");
  }

  const ratio = targetSec > 0 ? elapsedMs / (targetSec * 1000) : 0;
  const tone = barTone(ratio);
  const resultLine = result && (
    <p
      aria-live="polite"
      className={cn(
        "font-mono text-[10.5px]",
        result.note ? "text-zinc-400" : result.within ? "text-emerald-300" : "text-amber-300",
      )}
    >
      {result.within && !result.note && <Check className="mr-1 inline h-3 w-3" />}
      {result.text}
      {result.within && !result.note && " ✓"}
    </p>
  );

  if (!mine) {
    if (confirming && timer) {
      return (
        <div className={cn("flex flex-wrap items-center gap-2 rounded-lg border border-amber-400/20 bg-amber-400/[0.05] px-2.5 py-1.5 text-[11px] text-amber-100", className)}>
          <span>
            Já há um cronômetro em <em className="not-italic font-medium">{timer.title}</em>. Descartar e começar este?
          </span>
          <button onClick={begin} className="rounded border border-amber-400/30 px-2 py-0.5 text-amber-200 hover:bg-amber-400/10">Descartar e começar</button>
          <button onClick={() => setConfirming(false)} className="text-zinc-400 hover:text-zinc-200">Cancelar</button>
        </div>
      );
    }
    return (
      <div className={cn("flex flex-wrap items-center gap-x-3 gap-y-1", className)}>
        <button
          onClick={() => (elsewhere ? setConfirming(true) : begin())}
          disabled={busy}
          aria-label={`Cronometrar ${title}. Meta ${formatDuration(targetSec)}`}
          className={cn(
            "inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.02] font-mono uppercase tracking-wider text-zinc-500 transition-colors hover:border-arcane-400/25 hover:text-arcane-200 disabled:opacity-50",
            compact ? "px-2 py-1 text-[9px]" : "px-2.5 py-1.5 text-[10px]",
          )}
        >
          <Timer className="h-3 w-3" /> Cronometrar
          <span className="normal-case tracking-normal text-zinc-600">· meta {Math.round(targetSec / 60)} min</span>
        </button>
        {resultLine}
      </div>
    );
  }

  return (
    <div className={cn("w-full max-w-[22rem] rounded-xl border border-white/[0.09] bg-white/[0.025] px-3 py-2", className)}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
        <Timer className={cn("h-3.5 w-3.5 shrink-0", isRunning ? tone.text : "text-zinc-500")} />
        <span aria-live="off" className={cn("font-mono text-[13px] font-medium tabular-nums", isRunning ? tone.text : "text-zinc-400")}>
          {formatDuration(elapsedMs / 1000)}
          <span className="text-zinc-600"> / {formatDuration(targetSec)}</span>
        </span>
        {!isRunning && <span className="font-mono text-[9px] uppercase tracking-wider text-zinc-600">pausado</span>}
        <div className="ml-auto flex items-center gap-1">
          {targetType === "problem" && (
            <>
              <button onClick={() => finish(true)} disabled={busy} aria-label="Resolvi: gravar e marcar como resolvido" className="rounded-md border border-emerald-400/25 bg-emerald-400/10 px-2 py-1 text-[10.5px] text-emerald-300 hover:bg-emerald-400/15 disabled:opacity-50">
                Resolvi
              </button>
              <button onClick={() => finish(false)} disabled={busy} aria-label="Desisti: gravar sem marcar como resolvido" className="rounded-md border border-white/10 px-2 py-1 text-[10.5px] text-zinc-400 hover:text-zinc-200 disabled:opacity-50">
                Desisti
              </button>
            </>
          )}
          <button onClick={isRunning ? pause : resume} aria-label={isRunning ? "Pausar cronômetro" : "Retomar cronômetro"} className="grid h-6 w-6 place-items-center rounded-md border border-white/10 text-zinc-400 hover:text-white">
            {isRunning ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
          </button>
          <button onClick={discard} aria-label="Descartar cronômetro sem gravar" className="grid h-6 w-6 place-items-center rounded-md border border-white/10 text-zinc-500 hover:text-rose-300">
            <Trash2 className="h-3 w-3" />
          </button>
        </div>
      </div>
      <div className="mt-2 h-[3px] overflow-hidden rounded-full bg-white/[0.07]" role="presentation">
        <div className={cn("h-full rounded-full transition-[width]", tone.bar)} style={{ width: `${Math.min(100, ratio * 100)}%` }} />
      </div>
    </div>
  );
}

/** Dock flutuante: aparece quando há cronômetro ativo e o alvo não está na tela. */
export function TimerDock() {
  const { timer, elapsedMs, isRunning, pause, resume, discard } = useRunningTimer();
  const pathname = usePathname();
  const { finish, result, busy, dismissResult } = useFinishAttempt();
  const inline = useInlineTimerMounted(timer ? timerKey(timer.targetType, timer.targetId) : null);

  const hidden = !timer || inline;

  if (hidden && !result) return null;

  if (hidden && result) {
    return (
      <div className="fixed bottom-3 right-3 z-40 max-w-[calc(100vw-1.5rem)] rounded-xl border border-white/[0.1] bg-ink-900/95 px-3 py-2 shadow-card backdrop-blur-xl sm:bottom-4 sm:right-4">
        <div className="flex items-center gap-2">
          <span className={cn("font-mono text-[11px]", result.note ? "text-zinc-300" : result.within ? "text-emerald-300" : "text-amber-300")} aria-live="polite">
            {result.text}
          </span>
          <button onClick={dismissResult} aria-label="Fechar" className="text-zinc-500 hover:text-zinc-200"><X className="h-3 w-3" /></button>
        </div>
      </div>
    );
  }
  if (!timer) return null;

  const ratio = timer.targetSec > 0 ? elapsedMs / (timer.targetSec * 1000) : 0;
  const tone = barTone(ratio);
  const short = timer.title.length > 28 ? `${timer.title.slice(0, 27)}…` : timer.title;
  const here = (pathname ?? "") === timer.href.split(/[?#]/)[0];

  return (
    <div
      role="region"
      aria-label="Cronômetro em andamento"
      className="fixed bottom-3 right-3 z-40 max-w-[calc(100vw-1.5rem)] overflow-hidden rounded-2xl border border-white/[0.1] bg-ink-900/95 shadow-card backdrop-blur-xl sm:bottom-4 sm:right-4 sm:w-[19rem]"
    >
      <div className="flex items-center gap-2 px-3 py-2">
        <Timer className={cn("h-3.5 w-3.5 shrink-0", isRunning ? tone.text : "text-zinc-500")} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-[11px] text-zinc-300 max-sm:hidden">{short}</p>
          <p aria-live="off" className={cn("font-mono text-[12.5px] font-medium tabular-nums", isRunning ? tone.text : "text-zinc-400")}>
            {formatDuration(elapsedMs / 1000)}
            <span className="text-zinc-600"> / {formatDuration(timer.targetSec)}</span>
            {!isRunning && <span className="ml-1.5 text-[9px] uppercase tracking-wider text-zinc-600">pausado</span>}
          </p>
        </div>
        <button onClick={isRunning ? pause : resume} aria-label={isRunning ? "Pausar cronômetro" : "Retomar cronômetro"} className="grid h-7 w-7 shrink-0 place-items-center rounded-md border border-white/10 text-zinc-400 hover:text-white">
          {isRunning ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
        </button>
        {!here && (
          <Link href={timer.href} className="shrink-0 rounded-md border border-arcane-400/25 px-2 py-1 text-[10.5px] text-arcane-200 hover:bg-arcane-500/10">
            Voltar
          </Link>
        )}
        <button onClick={discard} aria-label="Descartar cronômetro sem gravar" className="grid h-7 w-7 shrink-0 place-items-center rounded-md border border-white/10 text-zinc-500 hover:text-rose-300">
          <Trash2 className="h-3 w-3" />
        </button>
      </div>
      {timer.targetType === "problem" && (
        <div className="flex gap-1.5 border-t border-white/[0.06] px-3 py-1.5">
          <button onClick={() => finish(true)} disabled={busy} className="rounded-md border border-emerald-400/25 bg-emerald-400/10 px-2 py-1 text-[10.5px] text-emerald-300 hover:bg-emerald-400/15 disabled:opacity-50">Resolvi</button>
          <button onClick={() => finish(false)} disabled={busy} className="rounded-md border border-white/10 px-2 py-1 text-[10.5px] text-zinc-400 hover:text-zinc-200 disabled:opacity-50">Desisti</button>
        </div>
      )}
      <div className="h-[3px] bg-white/[0.07]">
        <div className={cn("h-full transition-[width]", tone.bar)} style={{ width: `${Math.min(100, ratio * 100)}%` }} />
      </div>
    </div>
  );
}
