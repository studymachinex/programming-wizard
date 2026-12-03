"use client";

import { Fragment, useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  Circle,
  Download,
  ExternalLink,
  HardDrive,
  Loader2,
  RefreshCw,
  Settings2,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import {
  ESSENCIAIS_AMBIENTE,
  ESTADO_LABEL,
  formatarMB,
  type EstadoAmbiente,
  type PassoAmbiente,
  type PassoEstado,
} from "@/lib/ambiente-tipos";

type Carga = "carregando" | "ok" | "desligado" | "erro";

/** Lê /api/ambiente e, enquanto há instalação, repete a cada 1,5 s (só com a aba visível). */
function useAmbiente() {
  const [dados, setDados] = useState<EstadoAmbiente | null>(null);
  const [carga, setCarga] = useState<Carga>("carregando");
  const [aguardandoDesde, setAguardandoDesde] = useState<number | null>(null);
  const [atualizando, setAtualizando] = useState(false);

  const buscar = useCallback(async () => {
    setAtualizando(true);
    try {
      const res = await fetch("/api/ambiente", { cache: "no-store" });
      if (res.status === 403) {
        setCarga("desligado");
        return;
      }
      if (!res.ok) throw new Error(String(res.status));
      setDados((await res.json()) as EstadoAmbiente);
      setCarga("ok");
    } catch {
      setCarga((c) => (c === "ok" ? c : "erro"));
    } finally {
      setAtualizando(false);
    }
  }, []);

  useEffect(() => {
    void buscar();
  }, [buscar]);

  // O instalador leva um instante para gravar o primeiro progresso depois do clique.
  const status = dados?.progresso?.status;
  const comecou = aguardandoDesde !== null && dados?.progresso && Date.parse(dados.progresso.atualizadoEm) >= aguardandoDesde - 2000;
  useEffect(() => {
    if (comecou || (aguardandoDesde !== null && Date.now() - aguardandoDesde > 20_000)) setAguardandoDesde(null);
  }, [comecou, aguardandoDesde, dados]);

  const ativo = status === "instalando" || aguardandoDesde !== null;
  useEffect(() => {
    if (!ativo) return;
    const id = setInterval(() => {
      if (!document.hidden) void buscar();
    }, 1500);
    return () => clearInterval(id);
  }, [ativo, buscar]);

  useEffect(() => {
    const voltou = () => {
      if (!document.hidden) void buscar();
    };
    document.addEventListener("visibilitychange", voltou);
    return () => document.removeEventListener("visibilitychange", voltou);
  }, [buscar]);

  return { dados, carga, buscar, atualizando, aguardandoDesde, esperarInicio: () => setAguardandoDesde(Date.now()) };
}

async function enviar(corpo: unknown): Promise<{ ok: boolean; status: number; erro?: string; mensagem?: string }> {
  try {
    const res = await fetch("/api/ambiente", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(corpo) });
    const d = (await res.json().catch(() => ({}))) as { erro?: string; mensagem?: string };
    return { ok: res.ok, status: res.status, erro: d.erro, mensagem: d.mensagem };
  } catch {
    return { ok: false, status: 0, erro: "Não consegui falar com o servidor local." };
  }
}

function tamanhoTexto(p: PassoEstado): string {
  const partes: string[] = [];
  if (p.tamanhoMB) partes.push(`cerca de ${formatarMB(p.tamanhoMB)} de download`);
  if (p.discoMB && p.discoMB !== p.tamanhoMB) partes.push(`${p.tamanhoMB ? "ocupa" : "ocupa cerca de"} ${formatarMB(p.discoMB)} em disco${p.tamanhoMB ? " depois de instalado" : ""}`);
  return partes.join(", ");
}

function Marca({ estado }: { estado: PassoEstado["estado"] }) {
  if (estado === "pronto") return <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400/80" aria-hidden />;
  if (estado === "instalando") return <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-arcane-300" aria-hidden />;
  if (estado === "indisponivel") return <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-300/80" aria-hidden />;
  return <Circle className="mt-0.5 h-4 w-4 shrink-0 text-zinc-600" aria-hidden />;
}

const CHIP: Record<PassoEstado["estado"], string> = {
  pronto: "text-emerald-300/80",
  faltando: "text-zinc-400",
  parado: "text-amber-200/80",
  indisponivel: "text-amber-200/80",
  instalando: "text-arcane-200",
};

function LinhaPasso({ p, filaDe }: { p: PassoEstado; filaDe?: boolean }) {
  const tam = p.estado === "pronto" ? "" : tamanhoTexto(p);
  return (
    <li className="flex items-start gap-3 py-2.5">
      <Marca estado={p.estado} />
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-[12.5px] text-zinc-200">
          {p.titulo}
          <span className={cn("font-mono text-[9.5px] uppercase tracking-wider", CHIP[p.estado])}>{filaDe ? "na fila" : ESTADO_LABEL[p.estado]}</span>
        </p>
        <p className="mt-0.5 break-words text-[11.5px] leading-relaxed text-zinc-500">{p.paraQue}</p>
        {p.estado !== "pronto" && <p className="mt-0.5 break-words text-[11px] leading-relaxed text-zinc-600">{p.detalhe}</p>}
        {tam && <p className="mt-0.5 font-mono text-[10px] text-zinc-500">{tam}</p>}
      </div>
    </li>
  );
}

function AcaoManual({ p }: { p: PassoEstado }) {
  if (!p.acaoManual) return null;
  return (
    <div className="mt-2 rounded-lg border border-amber-400/15 bg-amber-400/[0.04] p-3 text-[11.5px] leading-relaxed text-amber-100/80">
      <p>{p.acaoManual.texto}</p>
      {p.acaoManual.comando && <pre className="mt-2 overflow-x-auto rounded-md border border-white/[0.06] bg-ink-950/60 p-2 font-mono text-[11px] text-zinc-300">{p.acaoManual.comando}</pre>}
      <a href={p.acaoManual.link} target="_blank" rel="noopener noreferrer" className="mt-2 inline-flex items-center gap-1 text-arcane-300 hover:text-arcane-200">
        {p.acaoManual.link.replace(/^https?:\/\//, "")} <ExternalLink className="h-3 w-3" aria-hidden />
      </a>
    </div>
  );
}

function UltimasLinhas({ linhas }: { linhas: string[] }) {
  if (!linhas.length) return null;
  return (
    <details className="group mt-3 rounded-lg border border-white/[0.06] bg-ink-950/40">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 text-[11px] text-zinc-500 hover:text-zinc-300 [&::-webkit-details-marker]:hidden">
        <ChevronDown className="h-3 w-3 transition-transform group-open:rotate-180" aria-hidden />
        Últimas linhas do instalador
      </summary>
      <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words border-t border-white/[0.05] px-3 py-2 font-mono text-[10.5px] leading-relaxed text-zinc-500">{linhas.join("\n")}</pre>
    </details>
  );
}

function Confirmacao({
  passos,
  dados,
  onConfirmar,
  onVoltar,
  enviando,
}: {
  passos: PassoEstado[];
  dados: EstadoAmbiente;
  onConfirmar: () => void;
  onVoltar: () => void;
  enviando: boolean;
}) {
  const download = passos.reduce((s, p) => s + (p.tamanhoMB ?? 0), 0);
  const desconhecido = passos.some((p) => p.tamanhoMB === null && p.discoMB === 0 && p.id !== "python");
  const preciso = passos.reduce((s, p) => s + (p.tamanhoMB ?? 0) + p.discoMB, 0) + dados.folgaMB;
  const livre = dados.espacoLivreMB;
  const semEspaco = livre !== null && livre < preciso;
  const licencas = [...new Map(passos.flatMap((p) => p.licencas).map((l) => [l.url, l])).values()];
  return (
    <div className="mt-4 rounded-xl border border-arcane-400/20 bg-arcane-400/[0.04] p-4" role="group" aria-label="Confirmar a instalação">
      <p className="text-[12.5px] font-medium text-white">Confira antes de começar. Nada foi instalado ainda.</p>
      <ol className="mt-3 list-decimal space-y-1.5 pl-5 text-[12px] text-zinc-300 marker:text-zinc-600">
        {passos.map((p) => (
          <li key={p.id} className="break-words">
            {p.titulo}
            {tamanhoTexto(p) && <span className="text-zinc-500"> · {tamanhoTexto(p)}</span>}
          </li>
        ))}
      </ol>
      <div className="mt-3 space-y-1.5 text-[11.5px] text-zinc-400">
        <p className="flex items-start gap-2">
          <Download className="mt-0.5 h-3.5 w-3.5 shrink-0 text-zinc-500" aria-hidden />
          <span>{download > 0 ? `Download total: cerca de ${formatarMB(download)}${desconhecido ? " (mais os de tamanho desconhecido)" : ""}.` : "Quase nada para baixar."}</span>
        </p>
        <p className="flex items-start gap-2">
          <HardDrive className="mt-0.5 h-3.5 w-3.5 shrink-0 text-zinc-500" aria-hidden />
          <span>{livre !== null ? `Espaço livre: ${formatarMB(livre)} (a instalação pede ${formatarMB(preciso)}, já com folga de ${formatarMB(dados.folgaMB)}).` : "Não consegui medir o espaço livre."}</span>
        </p>
      </div>
      {semEspaco && (
        <p role="alert" className="mt-2 text-[11.5px] text-amber-200">
          Não há espaço suficiente. Libere espaço em disco e verifique de novo.
        </p>
      )}
      {licencas.length > 0 && (
        <p className="mt-3 text-[11px] leading-relaxed text-zinc-500">
          Ao continuar, você aceita as licenças de quem publica cada parte:{" "}
          {licencas.map((l, i) => (
            <span key={l.url}>
              {i > 0 && " · "}
              <a href={l.url} target="_blank" rel="noopener noreferrer" className="text-arcane-300 hover:text-arcane-200">
                {l.nome}
              </a>
            </span>
          ))}
          .
        </p>
      )}
      <div className="mt-4 flex flex-wrap gap-2">
        <button type="button" className="btn-primary" onClick={onConfirmar} disabled={enviando || semEspaco}>
          {enviando ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Check className="h-4 w-4" aria-hidden />} Confirmar e instalar
        </button>
        <button type="button" className="btn-secondary" onClick={onVoltar} disabled={enviando}>
          Voltar
        </button>
      </div>
    </div>
  );
}

function ProgressoInstalacao({ dados, onCancelar, cancelando }: { dados: EstadoAmbiente; onCancelar: () => void; cancelando: boolean }) {
  const pr = dados.progresso!;
  const pct = pr.porcentagem;
  const marco = pct === null ? "" : ` ${Math.floor(pct / 10) * 10}%`;
  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        <Loader2 className="h-4 w-4 animate-spin text-arcane-300" aria-hidden />
        <h2 className="text-[15px] font-semibold text-white">Configurando o ambiente</h2>
      </div>
      <p className="mt-1 text-[12px] text-zinc-500">Pode fechar esta página ou navegar: a instalação continua e o progresso volta quando você abrir de novo.</p>
      <ul className="mt-3 divide-y divide-white/[0.05]">
        {dados.passos
          .filter((p) => pr.passos.includes(p.id))
          .map((p) => (
            <LinhaPasso key={p.id} p={p} filaDe={p.naFila} />
          ))}
      </ul>
      <div className="mt-3">
        <div className="mb-1.5 flex items-baseline justify-between gap-3 text-[11.5px]">
          <span className="min-w-0 break-words text-zinc-300">{pr.rotulo}</span>
          <span className="shrink-0 font-mono text-[10.5px] text-zinc-500">{pct === null ? "…" : `${pct}%`}</span>
        </div>
        <div
          role="progressbar"
          aria-label={pr.rotulo}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={pct ?? undefined}
          className="progress-track"
        >
          <div className={cn("h-full rounded-full bg-gradient-to-r from-arcane-500 via-arcane-400 to-mana transition-all duration-500", pct === null && "w-1/3 animate-pulse")} style={pct === null ? undefined : { width: `${pct}%` }} />
        </div>
        <p className="sr-only" aria-live="polite" aria-atomic="true">
          {`${pr.rotulo}${marco}`}
        </p>
      </div>
      <UltimasLinhas linhas={pr.linhas} />
      <div className="mt-4">
        <button type="button" className="btn-secondary" onClick={onCancelar} disabled={cancelando}>
          {cancelando ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <X className="h-4 w-4" aria-hidden />} Cancelar instalação
        </button>
      </div>
    </div>
  );
}

export function AmbientePanel() {
  const { dados, carga, buscar, atualizando, aguardandoDesde, esperarInicio } = useAmbiente();
  const [confirmando, setConfirmando] = useState<PassoAmbiente[] | null>(null);
  const [enviando, setEnviando] = useState(false);
  const [cancelando, setCancelando] = useState(false);
  const [aviso, setAviso] = useState<string | null>(null);
  const [removendo, setRemovendo] = useState(false);
  const [confirmaRemover, setConfirmaRemover] = useState(false);

  const instalar = useCallback(
    async (passos: PassoAmbiente[]) => {
      setEnviando(true);
      setAviso(null);
      const r = await enviar({ acao: "instalar", passos });
      setEnviando(false);
      if (!r.ok) {
        setAviso(r.status === 409 ? "Já existe uma instalação em andamento." : (r.erro ?? "Não consegui iniciar a instalação."));
        void buscar();
        return;
      }
      setConfirmando(null);
      esperarInicio();
      void buscar();
    },
    [buscar, esperarInicio],
  );

  const cancelar = useCallback(async () => {
    setCancelando(true);
    await enviar({ acao: "cancelar" });
    setCancelando(false);
    void buscar();
  }, [buscar]);

  const removerTreino = useCallback(async () => {
    setRemovendo(true);
    const r = await enviar({ acao: "remover", passos: ["treino"] });
    setRemovendo(false);
    setConfirmaRemover(false);
    setAviso(r.ok ? null : (r.mensagem ?? r.erro ?? "Não consegui remover."));
    void buscar();
  }, [buscar]);

  if (carga === "desligado") return null;
  if (carga === "carregando") {
    return <div className="panel mt-6 h-[72px] animate-pulse" aria-busy="true" aria-label="Verificando o ambiente" />;
  }
  if (carga === "erro" || !dados) {
    return (
      <section id="ambiente" className="panel mt-6 flex flex-wrap items-center gap-3 p-5">
        <p className="min-w-0 flex-1 text-[12.5px] text-zinc-400">Não consegui verificar o ambiente agora.</p>
        <button type="button" className="btn-secondary" onClick={() => void buscar()} disabled={atualizando}>
          <RefreshCw className={cn("h-4 w-4", atualizando && "animate-spin")} aria-hidden /> Verificar de novo
        </button>
      </section>
    );
  }

  const pr = dados.progresso;
  const comecouAgora = aguardandoDesde === null || (pr && Date.parse(pr.atualizadoEm) >= aguardandoDesde - 2000);
  const instalando = (pr?.status === "instalando" && comecouAgora) || (aguardandoDesde !== null && !comecouAgora);
  const porId = Object.fromEntries(dados.passos.map((p) => [p.id, p])) as Record<PassoAmbiente, PassoEstado>;
  const essenciais = dados.passos.filter((p) => p.grupo === "essencial");
  const opcionais = dados.passos.filter((p) => p.grupo === "opcional");
  const faltam = essenciais.filter((p) => p.estado !== "pronto");
  const bloqueia = (p: PassoEstado) => p.estado === "indisponivel" || p.dependeDe.some((d) => porId[d].estado === "indisponivel");
  const instalaveis = faltam.filter((p) => !bloqueia(p));
  const manuais = dados.passos.filter((p) => p.estado === "indisponivel" && p.acaoManual && (p.grupo === "essencial" || confirmando?.includes(p.id)));
  // Um erro antigo some quando o passo que falhou já está pronto (por exemplo, o Ollama instalado à mão depois).
  const resolvido = pr?.erro?.passo ? porId[pr.erro.passo as PassoAmbiente]?.estado === "pronto" : false;
  const erro = pr && (pr.status === "erro" || pr.status === "interrompido") && comecouAgora && !resolvido ? pr : null;
  const cancelada = pr?.status === "cancelado" && comecouAgora;

  if (instalando && pr?.status === "instalando") {
    return (
      <section id="ambiente" className="panel mt-6 p-5 sm:p-6" aria-label="Configurar ambiente">
        <ProgressoInstalacao dados={dados} onCancelar={() => void cancelar()} cancelando={cancelando} />
      </section>
    );
  }
  if (instalando) {
    return (
      <section id="ambiente" className="panel mt-6 flex items-center gap-3 p-5" aria-label="Configurar ambiente" aria-busy="true">
        <Loader2 className="h-4 w-4 animate-spin text-arcane-300" aria-hidden />
        <p className="text-[12.5px] text-zinc-400">Iniciando a instalação...</p>
      </section>
    );
  }

  const selecionados = (ids: PassoAmbiente[]) => dados.passos.filter((p) => ids.includes(p.id));

  const botaoOpcional = (p: PassoEstado) => {
    if (p.estado === "pronto") return null;
    const dependencia = p.dependeDe.find((d) => porId[d].estado !== "pronto");
    const motivo = p.estado === "indisponivel" ? "Indisponível neste computador." : dependencia ? "Configure o ambiente essencial primeiro." : null;
    return (
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button type="button" className="btn-secondary !px-3 !py-1.5 !text-[12px]" disabled={Boolean(motivo)} onClick={() => setConfirmando([p.id])}>
          <Download className="h-3.5 w-3.5" aria-hidden /> Instalar
        </button>
        {motivo && <span className="text-[11px] text-zinc-600">{motivo}</span>}
      </div>
    );
  };

  const opcionaisLista = (
    <div>
      <p className="eyebrow mb-1">Opcionais</p>
      <p className="text-[11.5px] text-zinc-600">Cada um serve a um laboratório só. Concluir a trilha não depende deles.</p>
      <ul className="mt-1 divide-y divide-white/[0.05]">
        {opcionais.map((p) => (
          <li key={p.id} className="py-1">
            <ul>
              <LinhaPasso p={p} />
            </ul>
            <div className="pl-7">
              {p.estado === "indisponivel" && <AcaoManual p={p} />}
              {botaoOpcional(p)}
              {p.id === "treino" && p.estado === "pronto" && (
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  {confirmaRemover ? (
                    <>
                      <span className="text-[11.5px] text-zinc-400">Apagar do disco o ambiente de treino e o modelo que ele baixou?</span>
                      <button type="button" className="btn-secondary !px-3 !py-1.5 !text-[12px]" onClick={() => void removerTreino()} disabled={removendo}>
                        {removendo && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />} Sim, remover
                      </button>
                      <button type="button" className="btn-ghost !px-3 !py-1.5 !text-[12px]" onClick={() => setConfirmaRemover(false)}>
                        Não
                      </button>
                    </>
                  ) : (
                    <button type="button" className="btn-ghost !px-3 !py-1.5 !text-[12px]" onClick={() => setConfirmaRemover(true)}>
                      Remover do disco
                    </button>
                  )}
                </div>
              )}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );

  const confirmacao = confirmando && (
    <Confirmacao passos={selecionados(confirmando)} dados={dados} enviando={enviando} onConfirmar={() => void instalar(confirmando)} onVoltar={() => setConfirmando(null)} />
  );
  const avisoBox = aviso && (
    <p role="alert" className="mt-3 text-[12px] text-amber-200">
      {aviso}
    </p>
  );

  // Tudo pronto: uma linha discreta que abre os detalhes e os opcionais.
  if (faltam.length === 0 && !erro) {
    return (
      <details id="ambiente" className="group panel mt-6 overflow-hidden" open={Boolean(confirmando) || undefined}>
        <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-1 px-5 py-3.5 text-[12.5px] text-zinc-300 transition-colors hover:text-white [&::-webkit-details-marker]:hidden">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400/80" aria-hidden />
          <span className="font-medium text-white">Ambiente pronto</span>
          <span className="min-w-0 flex-1 text-[11.5px] text-zinc-500">Python, Ollama e modelos. Opcionais e detalhes aqui.</span>
          <ChevronDown className="h-4 w-4 shrink-0 text-zinc-600 transition-transform group-open:rotate-180" aria-hidden />
        </summary>
        <div className="space-y-5 border-t border-white/[0.05] p-5">
          <ul className="divide-y divide-white/[0.05]">
            {essenciais.map((p) => (
              <LinhaPasso key={p.id} p={p} />
            ))}
          </ul>
          {opcionaisLista}
          {confirmacao}
          {avisoBox}
        </div>
      </details>
    );
  }

  return (
    <section id="ambiente" className="panel mt-6 p-5 sm:p-6" aria-labelledby="ambiente-titulo">
      <div className="flex items-start gap-3">
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-arcane-400/25 bg-arcane-400/[0.08] text-arcane-200">
          <Settings2 className="h-4 w-4" aria-hidden />
        </span>
        <div className="min-w-0">
          <p className="eyebrow">Ambiente</p>
          <h2 id="ambiente-titulo" className="mt-0.5 text-[15px] font-semibold text-white">
            {erro ? "A configuração não terminou" : "Falta configurar o ambiente"}
          </h2>
          {!erro && (
            <p className="mt-1 text-[12.5px] leading-relaxed text-zinc-400">
              As aulas já podem ser lidas. Os exercícios de código dependem do Python do projeto; os laboratórios dependem também do Ollama (que roda os modelos no seu computador) e dos modelos. Um clique instala o que falta.
            </p>
          )}
        </div>
      </div>

      {erro?.erro && (
        <div role="alert" className="mt-4 rounded-xl border border-amber-400/20 bg-amber-400/[0.05] p-4">
          <p className="text-[12.5px] font-medium text-amber-100">{erro.erro.mensagem}</p>
          {erro.erro.acao && <p className="mt-1 text-[12px] leading-relaxed text-amber-100/70">{erro.erro.acao}</p>}
          {!erro.erro.acao && erro.status === "interrompido" && <p className="mt-1 text-[12px] text-amber-100/70">Tente de novo: o que já foi baixado é aproveitado.</p>}
          <UltimasLinhas linhas={erro.linhas} />
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" className="btn-primary" onClick={() => void instalar(erro.passos)} disabled={enviando}>
              <RefreshCw className="h-4 w-4" aria-hidden /> Tentar de novo
            </button>
            <button type="button" className="btn-secondary" onClick={() => void buscar()} disabled={atualizando}>
              Verificar de novo
            </button>
          </div>
        </div>
      )}
      {cancelada && !erro && <p className="mt-3 text-[12px] text-zinc-500">A instalação anterior foi cancelada. Ao configurar de novo, o que já foi baixado é aproveitado.</p>}

      <ul className="mt-3 divide-y divide-white/[0.05]">
        {essenciais.map((p) => (
          <Fragment key={p.id}>
            <LinhaPasso p={p} />
            {p.estado === "indisponivel" && p.acaoManual && (
              <li className="pb-2 pl-7">
                <AcaoManual p={p} />
              </li>
            )}
          </Fragment>
        ))}
      </ul>

      {!confirmando && !erro && (
        <div className="mt-4 flex flex-wrap items-center gap-2">
          {instalaveis.length > 0 ? (
            <button type="button" className="btn-primary" onClick={() => setConfirmando(instalaveis.map((p) => p.id))}>
              <Settings2 className="h-4 w-4" aria-hidden /> Configurar ambiente <ArrowRight className="h-3.5 w-3.5" aria-hidden />
            </button>
          ) : (
            <button type="button" className="btn-primary" onClick={() => void buscar()} disabled={atualizando}>
              <RefreshCw className={cn("h-4 w-4", atualizando && "animate-spin")} aria-hidden /> Verificar de novo
            </button>
          )}
          {instalaveis.length > 0 && manuais.length > 0 && (
            <button type="button" className="btn-secondary" onClick={() => void buscar()} disabled={atualizando}>
              <RefreshCw className={cn("h-4 w-4", atualizando && "animate-spin")} aria-hidden /> Verificar de novo
            </button>
          )}
          {instalaveis.length > 0 && <p className="min-w-0 text-[11px] text-zinc-600">Nada começa sem a sua confirmação na próxima etapa.</p>}
        </div>
      )}
      {confirmacao}
      {avisoBox}

      <details className="group mt-5 border-t border-white/[0.05] pt-4">
        <summary className="flex cursor-pointer list-none items-center gap-2 text-[12px] text-zinc-400 hover:text-white [&::-webkit-details-marker]:hidden">
          <ChevronDown className="h-3.5 w-3.5 transition-transform group-open:rotate-180" aria-hidden />
          Opcionais ({opcionais.length}): só para laboratórios específicos
        </summary>
        <div className="mt-3">{opcionaisLista}</div>
      </details>
    </section>
  );
}

/** Na página de um laboratório: o que falta no ambiente para aquele laboratório, com link para o painel. */
export function AmbienteRequisitosLab({ trackSlug, passos }: { trackSlug: string; passos: PassoAmbiente[] }) {
  const { dados, carga } = useAmbiente();
  if (carga !== "ok" || !dados) return null;
  const faltam = dados.passos.filter((p) => passos.includes(p.id) && p.estado !== "pronto");
  if (!faltam.length) return null;
  const essencialFalta = faltam.some((p) => (ESSENCIAIS_AMBIENTE as readonly string[]).includes(p.id));
  return (
    <div role="status" className="mb-6 flex items-start gap-2.5 rounded-xl border border-amber-400/15 bg-amber-400/[0.04] p-4">
      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-300/80" aria-hidden />
      <div className="min-w-0 text-[11.5px] leading-relaxed text-amber-200/70">
        <p>
          <strong className="font-medium text-amber-200">Falta no ambiente para este laboratório:</strong> {faltam.map((p) => `${p.titulo} (${ESTADO_LABEL[p.estado]})`).join("; ")}.
        </p>
        <a href={`/trilhas/${trackSlug}#ambiente`} className="mt-1.5 inline-flex items-center gap-1 text-arcane-300 hover:text-arcane-200">
          {essencialFalta ? "Abrir o painel e configurar o ambiente" : "Abrir o painel e instalar o opcional"} <ArrowRight className="h-3 w-3" aria-hidden />
        </a>
      </div>
    </div>
  );
}
