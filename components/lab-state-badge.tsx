import { AlertTriangle, CheckCircle2, Circle, PlayCircle } from "lucide-react";
import { cn } from "@/lib/utils";
import { LAB_STATE_LABEL, labPercent, type LabResult, type LabState } from "@/lib/labs";

const STYLE: Record<LabState, string> = {
  nao_iniciado: "border-white/[0.08] bg-white/[0.02] text-zinc-500",
  em_andamento: "border-arcane-400/25 bg-arcane-400/[0.07] text-arcane-200",
  abaixo_do_minimo: "border-amber-400/25 bg-amber-400/[0.07] text-amber-200",
  concluido: "border-emerald-400/20 bg-emerald-400/[0.07] text-emerald-300",
};

const ICON: Record<LabState, typeof Circle> = {
  nao_iniciado: Circle,
  em_andamento: PlayCircle,
  abaixo_do_minimo: AlertTriangle,
  concluido: CheckCircle2,
};

/** Estado de um laboratório: "não iniciado", "nota 62%" (abaixo do mínimo) ou "concluído · 81%". */
export function LabStateBadge({ state, result }: { state: LabState; result: LabResult | null }) {
  const Icon = ICON[state];
  const text =
    state === "abaixo_do_minimo" && result
      ? `nota ${labPercent(result.nota)}`
      : state === "concluido" && result
        ? `concluído · ${labPercent(result.nota)}`
        : LAB_STATE_LABEL[state];
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 font-mono text-[9.5px] uppercase tracking-wider",
        STYLE[state],
      )}
    >
      <Icon className="h-3 w-3" /> {text}
    </span>
  );
}
