"use client";

import { useState, useTransition } from "react";
import { Check, Loader2, RotateCcw, Save, Timer } from "lucide-react";
import { saveTimerTargets } from "@/app/actions";
import { DEFAULT_TARGETS, TIMER_KEYS, TIMER_KEY_LABELS, type TimerTargets } from "@/lib/timer";

export function TimerTargetsForm({ initial }: { initial: TimerTargets }) {
  const [values, setValues] = useState<Record<string, string>>(
    () => Object.fromEntries(TIMER_KEYS.map((k) => [k, String(initial[k])])),
  );
  const [saved, setSaved] = useState(false);
  const [pending, startTransition] = useTransition();

  function save() {
    setSaved(false);
    startTransition(async () => {
      const res = await saveTimerTargets(Object.fromEntries(TIMER_KEYS.map((k) => [k, Number(values[k])])));
      setValues(Object.fromEntries(TIMER_KEYS.map((k) => [k, String(res.targets[k])])));
      setSaved(true);
      setTimeout(() => setSaved(false), 2500);
    });
  }

  return (
    <div className="panel p-6">
      <div className="mb-5 flex items-center justify-between border-b border-white/[0.06] pb-4">
        <div className="flex items-center gap-2">
          <Timer className="h-4 w-4 text-arcane-300" />
          <h2 className="text-[14px] font-semibold text-white">Cronômetro</h2>
        </div>
        {saved && (
          <span className="flex items-center gap-1 font-mono text-[9px] text-emerald-400">
            <Check className="h-3 w-3" /> salvo
          </span>
        )}
      </div>
      <p className="mb-4 text-[11.5px] leading-relaxed text-zinc-500">
        O cronômetro é opcional. Estas são as metas, em minutos, usadas para comparar cada tentativa. Mudar as metas
        vale para tentativas novas; as antigas mantêm a meta da época.
      </p>
      <div className="grid gap-4 sm:grid-cols-3">
        {TIMER_KEYS.map((key) => (
          <label key={key} className="block">
            <span className="font-mono text-[9px] uppercase tracking-wider text-zinc-600">{TIMER_KEY_LABELS[key]}</span>
            <input
              type="number"
              min={1}
              max={600}
              step={1}
              value={values[key]}
              onChange={(e) => setValues((v) => ({ ...v, [key]: e.target.value }))}
              className="mt-1.5 w-full rounded-lg border border-white/[0.08] bg-white/[0.02] px-3 py-2 text-[12px] text-zinc-200 outline-none transition-colors focus:border-arcane-400/30"
            />
          </label>
        ))}
      </div>
      <div className="mt-5 flex flex-wrap items-center gap-3">
        <button onClick={save} disabled={pending} className="btn-primary py-2 text-[12px]">
          {pending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
          Salvar metas
        </button>
        <button
          onClick={() => setValues(Object.fromEntries(TIMER_KEYS.map((k) => [k, String(DEFAULT_TARGETS[k])])))}
          className="inline-flex items-center gap-1.5 text-[11.5px] text-zinc-500 hover:text-zinc-200"
        >
          <RotateCcw className="h-3 w-3" /> Restaurar padrão
        </button>
      </div>
    </div>
  );
}
