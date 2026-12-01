"use client";

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { TargetType } from "@/lib/timer";

export const TIMER_STORAGE_KEY = "pw:timer:v1";
const TIMER_EVENT = "pw:timer-change";

export type RunningTimer = {
  targetType: TargetType;
  targetId: string;
  title: string;
  href: string;
  difficulty: string;
  targetSec: number;
  startedAt: number;
  accumulatedMs: number;
  resumedAt: number | null;
};

// Fallback em memória quando o localStorage não está disponível.
let memory: string | null = null;

function readRaw(): string | null {
  try {
    return window.localStorage.getItem(TIMER_STORAGE_KEY);
  } catch {
    return memory;
  }
}

function writeRaw(value: string | null) {
  memory = value;
  try {
    if (value === null) window.localStorage.removeItem(TIMER_STORAGE_KEY);
    else window.localStorage.setItem(TIMER_STORAGE_KEY, value);
  } catch {
    /* sem storage: vale só enquanto a página estiver aberta */
  }
  window.dispatchEvent(new Event(TIMER_EVENT));
}

function parse(raw: string | null): RunningTimer | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<RunningTimer>;
    if (
      v && typeof v.targetId === "string" && typeof v.targetType === "string" &&
      typeof v.startedAt === "number" && typeof v.accumulatedMs === "number" && typeof v.targetSec === "number"
    ) {
      return {
        targetType: v.targetType as TargetType,
        targetId: v.targetId,
        title: String(v.title ?? ""),
        href: String(v.href ?? "/"),
        difficulty: String(v.difficulty ?? ""),
        targetSec: v.targetSec,
        startedAt: v.startedAt,
        accumulatedMs: v.accumulatedMs,
        resumedAt: typeof v.resumedAt === "number" ? v.resumedAt : null,
      };
    }
  } catch {
    /* ignore */
  }
  return null;
}

function subscribe(cb: () => void) {
  window.addEventListener("storage", cb);
  window.addEventListener(TIMER_EVENT, cb);
  return () => {
    window.removeEventListener("storage", cb);
    window.removeEventListener(TIMER_EVENT, cb);
  };
}

export function elapsedOf(timer: RunningTimer, now: number): number {
  return timer.accumulatedMs + (timer.resumedAt ? Math.max(0, now - timer.resumedAt) : 0);
}

/**
 * Cronômetro em andamento (um por vez), persistido em localStorage e sincronizado entre abas.
 * `elapsedMs` é atualizado a cada segundo enquanto roda.
 */
export function useRunningTimer() {
  const raw = useSyncExternalStore(subscribe, readRaw, () => null);
  const timer = useMemo(() => parse(raw), [raw]);
  const [now, setNow] = useState(() => Date.now());

  const running = Boolean(timer?.resumedAt);
  useEffect(() => {
    setNow(Date.now());
    if (!running) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [running, raw]);

  const start = useCallback((input: Omit<RunningTimer, "startedAt" | "accumulatedMs" | "resumedAt">) => {
    const t = Date.now();
    writeRaw(JSON.stringify({ ...input, startedAt: t, accumulatedMs: 0, resumedAt: t } satisfies RunningTimer));
  }, []);

  const pause = useCallback(() => {
    const cur = parse(readRaw());
    if (!cur || !cur.resumedAt) return;
    writeRaw(JSON.stringify({ ...cur, accumulatedMs: elapsedOf(cur, Date.now()), resumedAt: null }));
  }, []);

  const resume = useCallback(() => {
    const cur = parse(readRaw());
    if (!cur || cur.resumedAt) return;
    writeRaw(JSON.stringify({ ...cur, resumedAt: Date.now() }));
  }, []);

  const discard = useCallback(() => writeRaw(null), []);

  /** Lê o estado atual direto do storage (para encerrar sem depender de render). */
  const snapshot = useCallback(() => {
    const cur = parse(readRaw());
    return cur ? { timer: cur, elapsedMs: elapsedOf(cur, Date.now()) } : null;
  }, []);

  return {
    timer,
    elapsedMs: timer ? elapsedOf(timer, now) : 0,
    isRunning: running,
    start,
    pause,
    resume,
    discard,
    snapshot,
  };
}

/* ---------- Alvos com cronômetro inline visível (o dock some quando o alvo está na tela) ---------- */

const mounted = new Map<string, number>();
const mountedListeners = new Set<() => void>();
let mountedVersion = 0;

function emitMounted() {
  mountedVersion += 1;
  mountedListeners.forEach((l) => l());
}

export function registerInlineTimer(key: string) {
  mounted.set(key, (mounted.get(key) ?? 0) + 1);
  emitMounted();
  return () => {
    const n = (mounted.get(key) ?? 1) - 1;
    if (n <= 0) mounted.delete(key);
    else mounted.set(key, n);
    emitMounted();
  };
}

export function useInlineTimerMounted(key: string | null) {
  useSyncExternalStore(
    (cb) => {
      mountedListeners.add(cb);
      return () => mountedListeners.delete(cb);
    },
    () => mountedVersion,
    () => 0,
  );
  return key ? mounted.has(key) : false;
}

export const timerKey = (targetType: string, targetId: string) => `${targetType}:${targetId}`;

/* ---------- Evento "passou nos testes" (runner -> cronômetro do mesmo alvo) ---------- */

const PASSED_EVENT = "pw:timer-passed";

export function notifyTestsPassed(targetType: TargetType, targetId: string) {
  window.dispatchEvent(new CustomEvent(PASSED_EVENT, { detail: { targetType, targetId } }));
}

export function onTestsPassed(handler: (d: { targetType: string; targetId: string }) => void) {
  const listener = (e: Event) => handler((e as CustomEvent).detail);
  window.addEventListener(PASSED_EVENT, listener);
  return () => window.removeEventListener(PASSED_EVENT, listener);
}
