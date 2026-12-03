import Link from "next/link";
import { notFound } from "next/navigation";
import { AlertTriangle, ArrowLeft, Clock, Cpu, FlaskConical, Target } from "lucide-react";
import { getTrackPageData } from "@/lib/data";
import { getLab, labPercent, type LabResult } from "@/lib/labs";
import { cn } from "@/lib/utils";
import { Markdown } from "@/components/markdown";
import { LabStateBadge } from "@/components/lab-state-badge";
import { AmbienteRequisitosLab } from "@/components/ambiente-panel";
import { passosDoLab, trilhaTemAmbiente } from "@/lib/ambiente";
import { Breadcrumb, TrackIcon, accentOf } from "@/components/ui";

export const dynamic = "force-dynamic";

const REQUIRES: Record<string, string> = {
  chat: "Modelo de chat no Ollama",
  tools: "Modelo com suporte a ferramentas (tool calling)",
  embeddings: "Modelo de embeddings no Ollama",
  docker: "Docker",
  gpu: "GPU com suporte a treino",
};

export async function generateMetadata({ params }: { params: Promise<{ slug: string; lab: string }> }) {
  const { slug, lab } = await params;
  return { title: getLab(slug, lab)?.title ?? "Laboratório" };
}

function Interval({ value, min }: { value: [number, number]; min?: number }) {
  return (
    <div className="relative h-2 rounded-full bg-white/[0.06]" role="img" aria-label={`intervalo de ${labPercent(value[0])} a ${labPercent(value[1])}`}>
      <div className="absolute inset-y-0 rounded-full bg-arcane-400/50" style={{ left: `${value[0] * 100}%`, width: `${Math.max(1, (value[1] - value[0]) * 100)}%` }} />
      {min !== undefined && <div className="absolute -inset-y-1 w-px bg-amber-300/80" style={{ left: `${min * 100}%` }} title={`mínimo ${labPercent(min)}`} />}
    </div>
  );
}

function ResultPanel({ result, min }: { result: LabResult; min: number }) {
  const ok = result.nota >= min;
  const slices = Object.entries(result.por_fatia);
  return (
    <div className="panel p-5">
      <p className="eyebrow mb-3">Última avaliação</p>
      <div className="flex items-end justify-between gap-3">
        <span className={cn("text-4xl font-semibold tracking-tight", ok ? "text-emerald-300" : "text-amber-200")}>{labPercent(result.nota)}</span>
        <span className="pb-1 text-right font-mono text-[10px] text-zinc-500">
          IC 95%: {labPercent(result.ic95[0])} a {labPercent(result.ic95[1])}
          <br />
          mínimo {labPercent(min)}
        </span>
      </div>
      <div className="mt-3">
        <Interval value={result.ic95} min={min} />
      </div>
      <p className="mt-3 font-mono text-[9.5px] leading-relaxed text-zinc-600">
        {result.n} casos · modelo {result.modelo || "?"} · {result.em ? new Date(result.em).toLocaleString("pt-BR", { timeZone: "UTC" }) + " UTC" : ""}
        <br />
        latência por caso: p50 {result.latencia.p50_s.toFixed(1)}s, p95 {result.latencia.p95_s.toFixed(1)}s · tokens: {result.tokens.prompt} de prompt, {result.tokens.saida} de saída
      </p>

      {slices.length > 0 && (
        <div className="mt-5">
          <p className="mb-2 font-mono text-[8.5px] uppercase tracking-[0.15em] text-zinc-600">por fatia</p>
          <div className="space-y-2.5">
            {slices.map(([name, s]) => (
              <div key={name}>
                <div className="mb-1 flex items-baseline justify-between gap-2 text-[11.5px]">
                  <span className="min-w-0 truncate text-zinc-300">{name}</span>
                  <span className="shrink-0 font-mono text-[10px] text-zinc-500">
                    {labPercent(s.nota)} <span className="text-zinc-700">· n={s.n} · {labPercent(s.ic95[0])} a {labPercent(s.ic95[1])}</span>
                  </span>
                </div>
                <Interval value={s.ic95} />
              </div>
            ))}
          </div>
        </div>
      )}

      {result.falhas.length > 0 && (
        <div className="mt-5">
          <p className="mb-2 font-mono text-[8.5px] uppercase tracking-[0.15em] text-zinc-600">casos com nota abaixo de 100%</p>
          <ul className="divide-y divide-white/[0.05] rounded-lg border border-white/[0.06]">
            {result.falhas.map((f) => (
              <li key={f.id} className="px-3 py-2">
                <div className="flex items-center justify-between gap-2 font-mono text-[10px]">
                  <span className="min-w-0 truncate text-zinc-300">
                    {f.id} <span className="text-zinc-600">· {f.fatia}</span>
                  </span>
                  <span className="shrink-0 text-amber-200/80">{labPercent(f.nota)}</span>
                </div>
                {f.detalhe && <p className="mt-0.5 break-words text-[11px] leading-snug text-zinc-500">{f.detalhe}</p>}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

export default async function LabPage({ params }: { params: Promise<{ slug: string; lab: string }> }) {
  const { slug, lab: labSlug } = await params;
  const lab = getLab(slug, labSlug);
  if (!lab) notFound();
  const track = await getTrackPageData(slug);
  if (!track) notFound();
  const mod = track.modules.find((m) => m.slug === lab.moduleSlug);
  const a = accentOf(track.accent);

  const commands = [
    "# 1. cria o workspace a partir do esqueleto",
    `npm run lab -- ${lab.slug}`,
    "",
    ...(lab.scriptsTreino?.length
      ? [
          "# 2. depois de editar o solucao.py, rode nesta ordem",
          ...lab.scriptsTreino.map((arquivo) => `npm run lab -- ${lab.slug} --rodar ${arquivo}`),
          "",
          "# 3. avalie o modelo que você treinou",
        ]
      : ["# 2. depois de editar o solucao.py, avalie com o modelo local"]),
    `npm run lab:avaliar -- ${lab.slug}`,
  ].join("\n");

  return (
    <div>
      <Breadcrumb
        items={[
          { label: "Trilhas", href: "/trilhas" },
          { label: track.title, href: `/trilhas/${track.slug}` },
          { label: lab.title },
        ]}
      />

      <header className="mb-6">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <span className="flex items-center gap-1 rounded-full border border-arcane-400/20 bg-arcane-400/[0.07] px-2.5 py-0.5 font-mono text-[9.5px] uppercase tracking-wider text-arcane-200">
            <FlaskConical className="h-3 w-3" /> laboratório
          </span>
          <LabStateBadge state={lab.state} result={lab.result} />
          {lab.scriptsTreino?.length ? (
            <span className="rounded-full border border-white/10 px-2.5 py-0.5 font-mono text-[9.5px] uppercase tracking-wider text-zinc-400" title="Não conta para concluir o módulo nem a trilha">
              opcional · exige GPU
            </span>
          ) : null}
          <span className={cn("flex items-center gap-1 font-mono text-[9.5px] uppercase tracking-wider", a.text)}>
            <TrackIcon icon={track.icon} className="h-2.5 w-2.5" />
            {track.title}
          </span>
          {mod && <span className="font-mono text-[9.5px] uppercase tracking-wider text-zinc-600">· {mod.title}</span>}
        </div>
        <h1 className="max-w-3xl text-[1.9rem] font-semibold leading-[1.12] tracking-[-0.03em] text-white sm:text-[2.35rem]">{lab.title}</h1>
        <p className="mt-3 max-w-3xl text-[13.5px] leading-relaxed text-zinc-400">{lab.summary}</p>
        <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-1.5 font-mono text-[10px] text-zinc-600">
          <span className="flex items-center gap-1.5">
            <Clock className="h-3 w-3" /> {lab.estimatedMinutes} min
          </span>
          <span className="flex items-center gap-1.5">
            <Target className="h-3 w-3" /> nota mínima {labPercent(lab.notaMinima)}
          </span>
        </div>
      </header>

      {trilhaTemAmbiente(track.slug) && <AmbienteRequisitosLab trackSlug={track.slug} passos={passosDoLab(lab.slug)} />}

      {!lab.calibrado && (
        <div className="mb-6 flex items-start gap-2.5 rounded-xl border border-amber-400/15 bg-amber-400/[0.04] p-4">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-300/80" />
          <p className="text-[11.5px] leading-relaxed text-amber-200/70">
            <strong className="font-medium text-amber-200">Nota mínima provisória.</strong> Este laboratório ainda não foi calibrado com o
            modelo padrão: o valor de {labPercent(lab.notaMinima)} é uma estimativa e pode mudar. Use a nota para comparar as suas versões, não como
            veredito.
          </p>
        </div>
      )}

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,0.85fr)]">
        <div className="min-w-0">
          <div className="panel p-5 sm:p-6">
            <div className="mb-4 flex items-center justify-between border-b border-white/[0.06] pb-3">
              <h2 className="text-[13px] font-medium text-white">Enunciado</h2>
              <span className="font-mono text-[9px] uppercase tracking-wider text-zinc-600">leia até o fim antes de codar</span>
            </div>
            <Markdown content={lab.readme} />
          </div>
        </div>

        <aside className="min-w-0 space-y-4">
          <div className="panel p-5">
            <p className="eyebrow mb-3">Comandos</p>
            <Markdown content={"```bash\n" + commands + "\n```"} />
            <p className="mt-2 text-[11px] leading-relaxed text-zinc-600">
              Rode na raiz do projeto. O código fica em <code>labs-workspace/{lab.slug}/</code>; o resultado, em <code>labs-workspace/.resultados/</code>.
            </p>
          </div>

          <div className="panel p-5">
            <p className="eyebrow mb-3">Requisitos</p>
            <ul className="space-y-2">
              {lab.requer.map((r) => (
                <li key={r} className="flex items-start gap-2 text-[12px] text-zinc-400">
                  <Cpu className="mt-0.5 h-3 w-3 shrink-0 text-arcane-400/60" />
                  {REQUIRES[r] ?? r}
                </li>
              ))}
              {lab.scriptsTreino?.length ? (
                <li className="flex items-start gap-2 text-[12px] text-zinc-400">
                  <Cpu className="mt-0.5 h-3 w-3 shrink-0 text-arcane-400/60" />
                  <span>
                    Ollama e ambiente de treino (<code>npm run ambiente -- instalar treino</code>)
                  </span>
                </li>
              ) : null}
              {(lab.modelos ?? []).map((m) => (
                <li key={m} className="flex items-start gap-2 text-[12px] text-zinc-400">
                  <Cpu className="mt-0.5 h-3 w-3 shrink-0 text-arcane-400/60" />
                  Modelo <code>{m}</code> (<code>ollama pull {m}</code>)
                </li>
              ))}
              <li className="flex items-start gap-2 text-[12px] text-zinc-400">
                <Cpu className="mt-0.5 h-3 w-3 shrink-0 text-arcane-400/60" />
                Python do projeto (<code>npm run runner:python</code>)
              </li>
            </ul>
            <p className="mt-3 text-[11px] leading-relaxed text-zinc-600">
              Variáveis <code>OLLAMA_URL</code>, <code>OLLAMA_MODEL</code> e <code>OLLAMA_EMBED_MODEL</code>: veja o <code>.env.example</code>.
            </p>
          </div>

          <div className="panel p-5">
            <p className="eyebrow mb-2">Como a nota é calculada</p>
            <p className="text-[12px] leading-relaxed text-zinc-400">{lab.metrica}.</p>
          </div>

          {lab.result ? (
            <ResultPanel result={lab.result} min={lab.notaMinima} />
          ) : (
            <div className="panel p-5">
              <p className="eyebrow mb-2">Última avaliação</p>
              <p className="text-[12px] leading-relaxed text-zinc-500">
                Ainda sem resultado. Depois de rodar <code>npm run lab:avaliar -- {lab.slug}</code>, a nota, o intervalo e os casos que falharam aparecem aqui.
              </p>
            </div>
          )}

          <div className="panel p-5">
            <p className="eyebrow mb-3">O que levar daqui</p>
            <ul className="space-y-2">
              {lab.takeaways.map((t) => (
                <li key={t} className="text-[12px] leading-relaxed text-zinc-400">
                  {t}
                </li>
              ))}
            </ul>
          </div>

          <details className="panel group overflow-hidden">
            <summary className="cursor-pointer list-none px-5 py-4 text-[12.5px] text-zinc-300 transition-colors hover:text-white [&::-webkit-details-marker]:hidden">
              Ver a solução de referência
              <span className="ml-2 font-mono text-[9px] uppercase tracking-wider text-zinc-600">tente antes de abrir</span>
            </summary>
            <div className="space-y-3 border-t border-white/[0.05] p-4">
              {lab.solution.map((f) => (
                <div key={f.file}>
                  <p className="mb-1.5 font-mono text-[10px] text-zinc-500">{f.file}</p>
                  <Markdown content={"```python\n" + f.code.trimEnd() + "\n```"} />
                </div>
              ))}
            </div>
          </details>
        </aside>
      </div>

      <div className="mt-8">
        <Link href={`/trilhas/${track.slug}`} className="flex items-center gap-1.5 text-[11.5px] text-zinc-500 hover:text-arcane-300">
          <ArrowLeft className="h-3.5 w-3.5" /> Voltar para {track.title}
        </Link>
      </div>
    </div>
  );
}
