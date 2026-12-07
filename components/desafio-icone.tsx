import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * Pictogramas próprios de cada desafio "construa do zero" (desenhos originais, não logos das ferramentas).
 * viewBox 32x32, traço em currentColor; a cor vem de ICONES[slug].cor.
 */
const ICONES: Record<string, { cor: string; desenho: ReactNode }> = {
  git: {
    cor: "#f97350",
    desenho: (
      <>
        <path d="M10 6v20M10 19c0-4 12-2 12-8" />
        <circle cx="10" cy="6" r="2.6" fill="currentColor" fillOpacity={0.25} />
        <circle cx="10" cy="26" r="2.6" fill="currentColor" fillOpacity={0.25} />
        <circle cx="22" cy="9" r="2.6" fill="currentColor" />
      </>
    ),
  },
  "dns-server": {
    cor: "#38bdf8",
    desenho: (
      <>
        <circle cx="16" cy="16" r="11" fill="currentColor" fillOpacity={0.12} />
        <ellipse cx="16" cy="16" rx="4.5" ry="11" />
        <path d="M5 16h22M7 10h18M7 22h18" />
      </>
    ),
  },
  tokenizer: {
    cor: "#fbbf24",
    desenho: (
      <>
        <rect x="4" y="8" width="9" height="6" rx="1.5" fill="currentColor" fillOpacity={0.25} />
        <rect x="15" y="8" width="13" height="6" rx="1.5" />
        <rect x="4" y="18" width="13" height="6" rx="1.5" />
        <rect x="19" y="18" width="9" height="6" rx="1.5" fill="currentColor" fillOpacity={0.25} />
      </>
    ),
  },
  sqlite: {
    cor: "#60a5fa",
    desenho: (
      <>
        <ellipse cx="16" cy="8" rx="10" ry="3.5" fill="currentColor" fillOpacity={0.25} />
        <path d="M6 8v16c0 1.9 4.5 3.5 10 3.5s10-1.6 10-3.5V8" />
        <path d="M6 16c0 1.9 4.5 3.5 10 3.5s10-1.6 10-3.5" />
      </>
    ),
  },
  "http-server": {
    cor: "#34d399",
    desenho: (
      <>
        <rect x="5" y="5" width="22" height="9" rx="2" fill="currentColor" fillOpacity={0.15} />
        <rect x="5" y="18" width="22" height="9" rx="2" />
        <path d="M10 9.5h.01M10 22.5h.01" strokeWidth={3} />
        <path d="M15 9.5h7M15 22.5h7" />
      </>
    ),
  },
  "claude-code": {
    cor: "#f0956b",
    desenho: (
      <>
        <path d="M6 6h20a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H14l-6 5v-5H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2z" fill="currentColor" fillOpacity={0.12} />
        <path d="M10 11l3.5 3L10 17M16 17h6" />
      </>
    ),
  },
  bittorrent: {
    cor: "#a78bfa",
    desenho: (
      <>
        <path d="M16 16L7 8M16 16l9-8M16 16l-9 9M16 16l9 9M7 8l18 0M7 25h18" strokeOpacity={0.55} />
        <circle cx="16" cy="16" r="3.2" fill="currentColor" />
        <circle cx="7" cy="8" r="2.4" fill="currentColor" fillOpacity={0.25} />
        <circle cx="25" cy="8" r="2.4" fill="currentColor" fillOpacity={0.25} />
        <circle cx="7" cy="25" r="2.4" fill="currentColor" fillOpacity={0.25} />
        <circle cx="25" cy="25" r="2.4" fill="currentColor" fillOpacity={0.25} />
      </>
    ),
  },
  kafka: {
    cor: "#d4d4d8",
    desenho: (
      <>
        <rect x="3" y="11" width="6" height="10" rx="1" fill="currentColor" fillOpacity={0.3} />
        <rect x="10.5" y="11" width="6" height="10" rx="1" fill="currentColor" fillOpacity={0.3} />
        <rect x="18" y="11" width="6" height="10" rx="1" />
        <path d="M26 16h4M28 13.5l2.5 2.5-2.5 2.5" />
      </>
    ),
  },
  grep: {
    cor: "#818cf8",
    desenho: (
      <>
        <path d="M4 7h14M4 12h8M4 17h7" strokeOpacity={0.55} />
        <circle cx="19" cy="17" r="6" fill="currentColor" fillOpacity={0.15} />
        <path d="M23.5 21.5L28 26" />
      </>
    ),
  },
  shell: {
    cor: "#e4e4e7",
    desenho: (
      <>
        <rect x="3" y="6" width="26" height="20" rx="3" fill="currentColor" fillOpacity={0.1} />
        <path d="M8 12l4 4-4 4M15 20h8" />
      </>
    ),
  },
  interpreter: {
    cor: "#22d3ee",
    desenho: (
      <>
        <path d="M16 9v4M16 13l-7 6M16 13l7 6" strokeOpacity={0.6} />
        <rect x="12" y="4" width="8" height="6" rx="1.5" fill="currentColor" fillOpacity={0.3} />
        <rect x="5" y="19" width="8" height="6" rx="1.5" />
        <rect x="19" y="19" width="8" height="6" rx="1.5" />
      </>
    ),
  },
  redis: {
    cor: "#f87171",
    desenho: (
      <>
        <path d="M16 5l11 5-11 5-11-5z" fill="currentColor" fillOpacity={0.3} />
        <path d="M5 15.5l11 5 11-5" />
        <path d="M5 21l11 5 11-5" />
      </>
    ),
  },
};

const PADRAO = {
  cor: "#a1a1aa",
  desenho: (
    <>
      <rect x="4" y="6" width="24" height="20" rx="3" />
      <path d="M9 12l4 4-4 4" />
    </>
  ),
};

/** Ícone do desafio num quadradinho com fundo da própria cor; `apagado` deixa cinza (desafio bloqueado). */
export function DesafioIcone({
  slug,
  apagado = false,
  tamanho = "md",
  className,
}: {
  slug: string;
  apagado?: boolean;
  tamanho?: "md" | "lg";
  className?: string;
}) {
  const icone = ICONES[slug] ?? PADRAO;
  return (
    <span
      aria-hidden
      className={cn(
        "grid shrink-0 place-items-center rounded-xl border",
        tamanho === "lg" ? "h-14 w-14" : "h-11 w-11",
        apagado && "opacity-40 grayscale",
        className
      )}
      style={{
        color: icone.cor,
        borderColor: `${icone.cor}33`,
        backgroundColor: `${icone.cor}14`,
      }}
    >
      <svg
        viewBox="0 0 32 32"
        className={tamanho === "lg" ? "h-9 w-9" : "h-7 w-7"}
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {icone.desenho}
      </svg>
    </span>
  );
}
