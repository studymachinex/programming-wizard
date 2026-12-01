"use client";

import { AlertTriangle, CheckCircle2, Eye, Loader2, XCircle } from "lucide-react";
import type { SqlRunResult, SqlTable } from "@/lib/runner/sql";
import { cn } from "@/lib/utils";

const MODE_LABEL = {
  result: "resultado da consulta",
  state: "estado das tabelas depois do seu código",
  plan: "resultado da consulta de verificação",
} as const;

function ResultTable({ table, caption }: { table: SqlTable; caption: string }) {
  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between font-mono text-[9.5px] uppercase tracking-wider text-zinc-600">
        <span>{caption}</span>
        <span>
          {table.total} {table.total === 1 ? "linha" : "linhas"}
          {table.truncated && ` · mostrando ${table.rows.length}`}
        </span>
      </div>
      <div className="max-h-72 overflow-auto rounded-lg border border-white/[0.07] bg-black/30">
        <table className="w-full border-collapse font-mono text-[11.5px]">
          <thead className="sticky top-0 bg-[#141021]">
            <tr>
              {table.columns.map((column, i) => (
                <th key={i} className="whitespace-nowrap border-b border-white/[0.07] px-3 py-1.5 text-left font-medium text-arcane-200">
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {table.rows.length === 0 && (
              <tr>
                <td colSpan={Math.max(1, table.columns.length)} className="px-3 py-3 text-center text-zinc-500">
                  nenhuma linha
                </td>
              </tr>
            )}
            {table.rows.map((row, r) => (
              <tr key={r} className="border-b border-white/[0.04] last:border-0">
                {row.map((cell, c) => (
                  <td key={c} className={cn("max-w-[24rem] truncate whitespace-nowrap px-3 py-1.5", cell === null ? "italic text-zinc-600" : "text-zinc-300")} title={cell ?? "NULL"}>
                    {cell === null ? "NULL" : cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function SqlResultPanel({
  result,
  loadingExpected,
  onShowExpected,
}: {
  result: SqlRunResult;
  loadingExpected: boolean;
  onShowExpected: () => void;
}) {
  if (result.status === "error") {
    return (
      <div className="px-4 py-3">
        <p className="flex items-center gap-2 text-[13px] font-medium text-amber-300">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          {result.message}
          {result.line && <span className="font-mono text-[11px] font-normal text-zinc-500">linha {result.line}</span>}
        </p>
        {result.detail && (
          <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap rounded-lg border border-white/[0.06] bg-black/30 p-3 font-mono text-[11.5px] leading-relaxed text-zinc-300">{result.detail}</pre>
        )}
        {result.hint && <p className="mt-2 text-[12px] text-zinc-400">Dica do PostgreSQL: {result.hint}</p>}
      </div>
    );
  }

  const passed = result.status === "passed";
  return (
    <div>
      <div className={cn("flex items-center gap-2 px-4 py-2.5 text-[13px] font-medium", passed ? "text-emerald-300" : "text-rose-300")}>
        {passed ? <CheckCircle2 className="h-4 w-4" /> : <XCircle className="h-4 w-4" />}
        {passed ? "Resultado correto" : "O resultado não bate com o esperado"}
        {passed && <span className="font-normal text-zinc-400">— tudo certo!</span>}
      </div>

      {(result.diff.length > 0 || (result.plan?.problems.length ?? 0) > 0) && (
        <ul className="space-y-1 px-4 pb-2 text-[12.5px] text-zinc-300">
          {[...result.diff, ...(result.plan?.problems ?? [])].map((line, i) => (
            <li key={i} className="flex gap-2">
              <span className="text-rose-400">•</span>
              <span>{line}</span>
            </li>
          ))}
        </ul>
      )}

      <div className="space-y-4 px-4 pb-4">
        <ResultTable table={result.student} caption={MODE_LABEL[result.mode]} />

        {result.plan && (
          <div>
            <div className="mb-1.5 font-mono text-[9.5px] uppercase tracking-wider text-zinc-600">plano de execução</div>
            <pre className="max-h-40 overflow-auto rounded-lg border border-white/[0.07] bg-black/30 p-3 font-mono text-[11.5px] leading-relaxed text-zinc-300">{result.plan.nodes.join("\n")}</pre>
          </div>
        )}

        {!passed && !result.expected && (
          <button
            onClick={onShowExpected}
            disabled={loadingExpected}
            className="inline-flex items-center gap-2 rounded-lg border border-white/10 px-3 py-1.5 text-[11.5px] text-zinc-300 hover:border-arcane-400/25 hover:text-white disabled:opacity-60"
          >
            {loadingExpected ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Eye className="h-3.5 w-3.5" />}
            Mostrar o resultado esperado
          </button>
        )}
        {result.expected && <ResultTable table={result.expected} caption="resultado esperado" />}
      </div>
    </div>
  );
}
