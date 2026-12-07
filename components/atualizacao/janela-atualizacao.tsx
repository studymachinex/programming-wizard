"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, Check, CheckCircle2, Circle, Copy, Download, GitBranch, Loader2, MinusCircle, RefreshCw, XCircle, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { COMANDOS_MANUAIS, formatarDuracao, type AvaliacaoAtualizacao, type EstadoPassoAtualizacao, type PassoProgresso } from "@/lib/atualizacao-tipos";
import { useExecucao } from "./use-execucao";

const CHAVE_AGORA_NAO = "pw-atualizacao-agora-nao";
const CHAVE_FAIXA = "pw-atualizacao-faixa-ate";
const DIA_MS = 24 * 60 * 60 * 1000;
const SAIR_DEMO = "/api/atualizacao/demo?cenario=nenhum";

// ------------------------------------------------------------------ pecas pequenas
/** Bloco de comando com botão de copiar. */
function Comando({ texto, rotulo }: { texto: string; rotulo?: string }) {
  const [copiado, setCopiado] = useState(false);
  const copiar = async () => {
    try {
      await navigator.clipboard.writeText(texto);
      setCopiado(true);
      setTimeout(() => setCopiado(false), 1500);
    } catch {
      /* sem permissão da área de transferência: a pessoa seleciona o texto */
    }
  };
  return (
    <div className="flex items-center gap-2 rounded-lg border border-white/[0.08] bg-ink-950/80 py-1.5 pl-3 pr-1.5">
      <code className="min-w-0 flex-1 truncate font-mono text-[12.5px] text-arcane-100">{texto}</code>
      <button type="button" onClick={() => void copiar()} className="btn-ghost !gap-1.5 !rounded-md !px-2 !py-1 !text-[11px]" aria-label={`Copiar ${rotulo ?? texto}`}>
        {copiado ? <Check className="h-3.5 w-3.5 text-rune" /> : <Copy className="h-3.5 w-3.5" />}
        {copiado ? "Copiado" : "Copiar"}
      </button>
    </div>
  );
}

function ComandosManuais() {
  return (
    <ol className="space-y-2.5">
      {COMANDOS_MANUAIS.map((c, i) => (
        <li key={c.comando} className="flex gap-3">
          <span className="mt-1.5 grid h-5 w-5 shrink-0 place-items-center rounded-full border border-arcane-400/30 bg-arcane-500/10 font-mono text-[10px] text-arcane-200">{i + 1}</span>
          <div className="min-w-0 flex-1">
            <p className="mb-1 text-[12.5px] text-zinc-300">{c.passo}</p>
            {i === 0 ? <p className="rounded-lg border border-white/[0.08] bg-ink-950/80 px-3 py-2 font-mono text-[12.5px] text-arcane-100">{c.comando}</p> : <Comando texto={c.comando} />}
          </div>
        </li>
      ))}
    </ol>
  );
}

const ICONE_ESTADO: Record<EstadoPassoAtualizacao, { Icone: typeof Circle; classe: string; rotulo: string }> = {
  pendente: { Icone: Circle, classe: "text-zinc-600", rotulo: "Na fila" },
  rodando: { Icone: Loader2, classe: "animate-spin text-arcane-300", rotulo: "Rodando" },
  ok: { Icone: CheckCircle2, classe: "text-rune", rotulo: "Concluído" },
  erro: { Icone: XCircle, classe: "text-red-400", rotulo: "Falhou" },
  aviso: { Icone: AlertTriangle, classe: "text-ember", rotulo: "Aviso" },
  pulado: { Icone: MinusCircle, classe: "text-zinc-600", rotulo: "Não precisou" },
};

function ListaPassos({ passos }: { passos: PassoProgresso[] }) {
  return (
    <ul className="space-y-1.5" aria-label="Passos da atualização">
      {passos.map((p) => {
        const { Icone, classe, rotulo } = ICONE_ESTADO[p.estado];
        return (
          <li key={p.id} className={cn("flex items-start gap-3 rounded-lg px-3 py-2", p.estado === "rodando" && "bg-arcane-500/[0.08]", p.estado === "erro" && "bg-red-500/[0.07]")}>
            <Icone className={cn("mt-0.5 h-4 w-4 shrink-0", classe)} aria-label={rotulo} />
            <div className="min-w-0 flex-1">
              <p className={cn("text-[13px]", p.estado === "pendente" || p.estado === "pulado" ? "text-zinc-500" : "text-zinc-100")}>{p.titulo}</p>
              {p.detalhe && p.estado !== "pendente" && <p className={cn("mt-0.5 whitespace-pre-line text-[11.5px]", p.estado === "erro" ? "text-red-300" : p.estado === "aviso" ? "text-ember" : "text-zinc-500")}>{p.detalhe}</p>}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/** Prende o foco no cartão, trava a rolagem da página e trata Esc (só fecha quando há como fechar). */
function useJanela(ref: React.RefObject<HTMLDivElement | null>, aoEsc?: () => void) {
  const esc = useRef(aoEsc);
  esc.current = aoEsc;
  useEffect(() => {
    const anterior = document.activeElement as HTMLElement | null;
    const cartao = ref.current;
    cartao?.focus();
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const aoTeclar = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        esc.current?.();
        return;
      }
      if (e.key !== "Tab" || !cartao) return;
      const focaveis = [...cartao.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])')];
      if (!focaveis.length) {
        e.preventDefault();
        cartao.focus();
        return;
      }
      const primeiro = focaveis[0];
      const ultimo = focaveis[focaveis.length - 1];
      const dentro = cartao.contains(document.activeElement);
      if (e.shiftKey && (document.activeElement === primeiro || document.activeElement === cartao || !dentro)) {
        e.preventDefault();
        ultimo.focus();
      } else if (!e.shiftKey && (document.activeElement === ultimo || !dentro)) {
        e.preventDefault();
        primeiro.focus();
      }
    };
    document.addEventListener("keydown", aoTeclar, true);
    return () => {
      document.removeEventListener("keydown", aoTeclar, true);
      document.body.style.overflow = overflow;
      anterior?.focus?.();
    };
  }, [ref]);
}

/** Fundo esmaecido: um esboço apagado do app por trás do desfoque (só quando a tela inteira está travada). */
function FundoEsmaecido() {
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden">
      <div className="absolute inset-y-0 left-0 hidden w-[268px] border-r border-white/[0.06] bg-ink-900/60 p-5 lg:block">
        <div className="h-9 w-40 rounded-xl bg-white/[0.04]" />
        <div className="mt-10 space-y-3">
          {[60, 80, 70, 90, 65, 75, 55].map((w, i) => (
            <div key={i} className="h-3.5 rounded bg-white/[0.035]" style={{ width: `${w}%` }} />
          ))}
        </div>
      </div>
      <div className="absolute inset-x-0 top-0 h-16 border-b border-white/[0.06] bg-ink-950/50 lg:left-[268px]" />
      <div className="absolute left-4 right-4 top-28 grid gap-4 sm:grid-cols-3 lg:left-[300px] lg:right-8">
        {[0, 1, 2].map((i) => (
          <div key={i} className="h-28 rounded-2xl border border-white/[0.05] bg-white/[0.025]" />
        ))}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ a janela
type Props = {
  avaliacao: AvaliacaoAtualizacao;
  /** Versão nova no GitHub: o botão roda `aplicar --puxar`. */
  puxar?: boolean;
  /** Presente quando dá para recusar ("Agora não"). Sem ele a janela não fecha. */
  aoFechar?: () => void;
  /** A tela inteira está travada (layout sem o AppShell): desenha o fundo esmaecido. */
  tela?: boolean;
};

function JanelaAtualizacao({ avaliacao, puxar = false, aoFechar, tela = false }: Props) {
  const exec = useExecucao(avaliacao);
  const { fase, progresso, erroLocal, semResposta } = exec;
  const cartao = useRef<HTMLDivElement>(null);
  const [agora, setAgora] = useState(() => Date.now());
  const demo = Boolean(avaliacao.demo);
  const emExecucao = fase === "iniciando" || fase === "rodando";
  const podeFechar = Boolean(aoFechar) && !emExecucao && fase !== "ok";
  useJanela(cartao, podeFechar ? aoFechar : undefined);

  useEffect(() => {
    if (!emExecucao) return;
    const id = setInterval(() => setAgora(Date.now()), 1000);
    return () => clearInterval(id);
  }, [emExecucao]);

  const manual = avaliacao.precisaManual || exec.precisaManual || Boolean(progresso?.precisaManual);
  const passoComErro = progresso?.passos.find((p) => p.estado === "erro");
  const reiniciando = progresso?.servidor === "parando" || progresso?.servidor === "parado" || progresso?.servidor === "subindo" || (emExecucao && semResposta);
  const decorrido = progresso ? formatarDuracao(agora - Date.parse(progresso.iniciadoEm)) : null;

  let titulo = avaliacao.titulo || "Atualização";
  if (puxar && fase === "ocioso") titulo = "Versão nova disponível";
  if (emExecucao) titulo = "Atualizando a plataforma";
  if (fase === "ok") titulo = "Pronto";
  if (fase === "erro") titulo = manual ? "Falta um passo manual" : "A atualização não terminou";

  const planoParaMostrar = avaliacao.plano.map((p) => p.titulo);
  const temBackup = avaliacao.plano.some((p) => p.id === "backup");
  const pedeParada = avaliacao.plano.some((p) => p.exigeParada);

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-ink-950/75 p-4 backdrop-blur-md">
      {tela && <FundoEsmaecido />}
      <div
        ref={cartao}
        role="dialog"
        aria-modal="true"
        aria-labelledby="atualizacao-titulo"
        aria-describedby="atualizacao-descricao"
        tabIndex={-1}
        className="panel-strong relative max-h-[92vh] w-full max-w-[560px] overflow-y-auto p-6 shadow-glow outline-none sm:p-7"
      >
        {podeFechar && (
          <button type="button" onClick={aoFechar} className="absolute right-3 top-3 rounded-lg p-1.5 text-zinc-500 hover:bg-white/5 hover:text-white" aria-label="Agora não">
            <X className="h-4 w-4" />
          </button>
        )}

        <div className="flex items-center gap-3.5">
          <span className="relative grid h-11 w-11 shrink-0 place-items-center overflow-hidden rounded-xl border border-arcane-400/30 bg-gradient-to-br from-arcane-500/30 to-mana/10 shadow-glow">
            {fase === "ok" ? <CheckCircle2 className="h-5 w-5 text-rune" /> : fase === "erro" ? <AlertTriangle className="h-5 w-5 text-ember" /> : puxar && fase === "ocioso" ? <GitBranch className="h-5 w-5 text-arcane-200" /> : <RefreshCw className={cn("h-5 w-5 text-arcane-200", emExecucao && "animate-spin")} />}
          </span>
          <div className="min-w-0">
            <p className="eyebrow !text-[10px]">Programming Wizard{demo ? " · demonstração" : ""}</p>
            <h2 id="atualizacao-titulo" className="mt-1 text-[19px] font-semibold leading-tight tracking-tight text-white">
              {titulo}
            </h2>
          </div>
        </div>

        <div id="atualizacao-descricao" className="mt-5 space-y-4 text-[13px] leading-relaxed text-zinc-300" aria-live="polite">
          {/* ---- decidir */}
          {fase === "ocioso" && !manual && (
            <>
              {puxar ? (
                <p>
                  Saiu uma versão nova no GitHub{avaliacao.remoto ? ` (${avaliacao.remoto.atras} ${avaliacao.remoto.atras === 1 ? "commit" : "commits"})` : ""}. A plataforma baixa a versão e aplica só o que mudou.
                </p>
              ) : avaliacao.bancoFora ? (
                <p>A plataforma não conseguiu falar com o banco de dados. Se ele roda no Docker, o botão abaixo tenta ligá-lo (o Docker precisa estar aberto).</p>
              ) : avaliacao.primeiraConfiguracao ? (
                <p>Este banco ainda está vazio. Vou criar as tabelas, preparar os executores e importar o conteúdo. Só leva alguns minutos.</p>
              ) : (
                <p>{avaliacao.modo === "bloqueia" ? "Depois da última atualização, ficou algo para trás. Sem aplicar, a plataforma pode quebrar." : "Há novidades para aplicar. A plataforma continua funcionando sem elas."}</p>
              )}
              {avaliacao.motivos.length > 0 && !puxar && (
                <div>
                  <p className="mb-1.5 font-mono text-[10px] uppercase tracking-[0.18em] text-zinc-500">O que mudou</p>
                  <ul className="space-y-1">
                    {avaliacao.motivos.map((m) => (
                      <li key={m} className="flex gap-2">
                        <span className="mt-[7px] h-1 w-1 shrink-0 rounded-full bg-arcane-400" />
                        {m}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {planoParaMostrar.length > 0 && (
                <div>
                  <p className="mb-1.5 font-mono text-[10px] uppercase tracking-[0.18em] text-zinc-500">{puxar ? "Depois de baixar, o que mudou roda assim" : "O que vai rodar"}</p>
                  <ol className="space-y-1">
                    {avaliacao.plano.map((p, i) => (
                      <li key={p.id} className="flex gap-2.5">
                        <span className="w-4 shrink-0 text-right font-mono text-[11px] text-zinc-600">{i + 1}</span>
                        <span>
                          {p.titulo}
                          {p.exigeParada && <span className="ml-2 rounded-full border border-ember/20 bg-ember/10 px-1.5 py-0.5 font-mono text-[9.5px] text-ember">reinicia o servidor</span>}
                        </span>
                      </li>
                    ))}
                  </ol>
                </div>
              )}
              {(temBackup || pedeParada) && (
                <p className="text-[12px] text-zinc-500">
                  {temBackup && "Antes de mudar o esquema, uma cópia do banco vai para a pasta backups/. "}
                  {pedeParada && "A página volta sozinha depois do reinício."}
                </p>
              )}
              <div className="flex flex-wrap items-center gap-2.5 pt-1">
                <button type="button" className="btn-primary" onClick={() => void exec.iniciar(puxar)} autoFocus>
                  <Download className="h-4 w-4" />
                  Atualizar agora
                </button>
                {aoFechar && (
                  <button type="button" className="btn-ghost" onClick={aoFechar}>
                    Agora não
                  </button>
                )}
              </div>
            </>
          )}

          {/* ---- caminho manual */}
          {(fase === "ocioso" || fase === "erro") && manual && (
            <>
              <p>Esta atualização precisa parar o servidor, e ele não foi iniciado por <code className="font-mono text-arcane-200">npm run dev</code>, então não consigo reiniciá-lo daqui. Faça assim:</p>
              <ComandosManuais />
              <div className="flex flex-wrap items-center gap-2.5 pt-1">
                <button type="button" className="btn-secondary" onClick={() => window.location.reload()}>
                  <RefreshCw className="h-4 w-4" />
                  Já fiz, recarregar
                </button>
                {aoFechar && fase === "ocioso" && (
                  <button type="button" className="btn-ghost" onClick={aoFechar}>
                    Agora não
                  </button>
                )}
              </div>
            </>
          )}

          {/* ---- rodando */}
          {emExecucao && (
            <>
              {progresso && progresso.passos.length > 0 ? <ListaPassos passos={progresso.passos} /> : <p className="flex items-center gap-2.5 text-zinc-400"><Loader2 className="h-4 w-4 animate-spin text-arcane-300" />Preparando a atualização…</p>}
              {reiniciando && (
                <p className="rounded-lg border border-ember/20 bg-ember/[0.07] px-3 py-2.5 text-[12.5px] text-ember">
                  Reiniciando a plataforma… a página volta sozinha. Pode levar alguns instantes.
                </p>
              )}
              <p className="font-mono text-[11px] text-zinc-500">{decorrido ? `há ${decorrido}` : "começando"} · não feche esta janela</p>
            </>
          )}

          {/* ---- pronto */}
          {fase === "ok" && (
            <>
              {progresso && progresso.passos.length > 0 && <ListaPassos passos={progresso.passos} />}
              <p className="text-zinc-400">{demo ? "Fim da demonstração: nada foi alterado." : "Tudo em dia. Recarregando a página…"}</p>
              {demo && (
                <a href={SAIR_DEMO} className="btn-secondary">
                  Sair da demonstração
                </a>
              )}
            </>
          )}

          {/* ---- erro */}
          {fase === "erro" && !manual && (
            <>
              {erroLocal && <p className="rounded-lg border border-red-500/20 bg-red-500/[0.07] px-3 py-2.5 text-red-300">{erroLocal}</p>}
              {progresso && progresso.passos.length > 0 && <ListaPassos passos={progresso.passos} />}
              {progresso?.interrompido && <p className="text-ember">A atualização foi interrompida antes de terminar. O que já foi feito é aproveitado.</p>}
              {!passoComErro && progresso?.erro && !progresso.interrompido && <p className="text-red-300">{progresso.erro}</p>}
              {passoComErro?.log && (
                <div>
                  <p className="mb-1.5 font-mono text-[10px] uppercase tracking-[0.18em] text-zinc-500">Últimas linhas do passo</p>
                  <pre tabIndex={0} aria-label="Saída do passo que falhou" className="max-h-48 overflow-auto rounded-lg border border-white/[0.08] bg-ink-950/90 p-3 font-mono text-[11px] leading-relaxed text-zinc-300">
                    {passoComErro.log}
                  </pre>
                </div>
              )}
              <div>
                <p className="mb-1.5 text-[12px] text-zinc-500">Ou, no terminal (com o servidor parado):</p>
                <Comando texto="npm run atualizar" />
              </div>
              <div className="flex flex-wrap items-center gap-2.5 pt-1">
                <button type="button" className="btn-primary" onClick={exec.tentarDeNovo}>
                  <RefreshCw className="h-4 w-4" />
                  Tentar de novo
                </button>
                {aoFechar && (
                  <button type="button" className="btn-ghost" onClick={aoFechar}>
                    Fechar
                  </button>
                )}
              </div>
            </>
          )}
        </div>

        {demo && fase !== "ok" && (
          <p className="mt-5 border-t border-white/[0.06] pt-3 text-[11px] text-zinc-600">
            Demonstração de desenvolvimento: nada é executado.{" "}
            <a href={SAIR_DEMO} className="text-arcane-300 underline underline-offset-2 hover:text-white">
              Sair
            </a>
          </p>
        )}
      </div>
    </div>
  );
}

/** A tela travada: o layout renderiza só isto quando a plataforma precisa ser atualizada (ou está sendo). */
export function TelaAtualizacao({ avaliacao }: { avaliacao: AvaliacaoAtualizacao }) {
  return <JanelaAtualizacao avaliacao={avaliacao} tela />;
}

/** Atualização dispensável (conteúdo, índices, executor de SQL, Python): a janela abre, com "Agora não". */
function JanelaDispensavel({ avaliacao }: { avaliacao: AvaliacaoAtualizacao }) {
  const [visivel, setVisivel] = useState(false);
  useEffect(() => {
    try {
      setVisivel(sessionStorage.getItem(CHAVE_AGORA_NAO) !== avaliacao.assinatura);
    } catch {
      setVisivel(true);
    }
  }, [avaliacao.assinatura]);
  const fechar = useCallback(() => {
    try {
      sessionStorage.setItem(CHAVE_AGORA_NAO, avaliacao.assinatura);
    } catch {
      /* sem sessionStorage: some só até a próxima página */
    }
    setVisivel(false);
  }, [avaliacao.assinatura]);
  return visivel ? <JanelaAtualizacao avaliacao={avaliacao} aoFechar={fechar} /> : null;
}

/** Faixa de "versão nova" no topo, dispensável por 24 h. Com `podeAvancar`, o botão atualiza; sem, explica e mostra o comando. */
function FaixaVersao({ avaliacao }: { avaliacao: AvaliacaoAtualizacao }) {
  const [visivel, setVisivel] = useState(false);
  const [aberta, setAberta] = useState(false);
  useEffect(() => {
    try {
      setVisivel(Date.now() > Number(localStorage.getItem(CHAVE_FAIXA) ?? 0));
    } catch {
      setVisivel(true);
    }
  }, []);
  const remoto = avaliacao.remoto;
  if (!remoto || !visivel) return null;
  const dispensar = () => {
    try {
      localStorage.setItem(CHAVE_FAIXA, String(Date.now() + DIA_MS));
    } catch {
      /* sem localStorage: volta na próxima página */
    }
    setVisivel(false);
  };
  const motivo = remoto.motivo === "alteracoes-locais" ? "Você tem alterações locais nos arquivos do projeto" : "O histórico local diverge do GitHub";
  return (
    <>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-arcane-400/15 bg-arcane-500/[0.08] px-4 py-2.5 text-[12.5px] text-zinc-200 sm:px-6 lg:px-8">
        <GitBranch className="h-4 w-4 shrink-0 text-arcane-300" />
        <span className="font-medium text-white">
          Versão nova disponível ({remoto.atras} {remoto.atras === 1 ? "commit" : "commits"})
        </span>
        {remoto.podeAvancar ? (
          <button type="button" className="btn-primary !rounded-lg !px-3 !py-1 !text-[12px]" onClick={() => setAberta(true)}>
            Atualizar agora
          </button>
        ) : (
          <span className="flex min-w-0 flex-wrap items-center gap-2 text-zinc-400">
            {motivo}, então não dá para atualizar sozinho. No terminal:
            <code className="rounded-md border border-white/10 bg-ink-950/80 px-2 py-0.5 font-mono text-[12px] text-arcane-100">git pull</code>
          </span>
        )}
        <button type="button" onClick={dispensar} className="ml-auto rounded-md p-1 text-zinc-500 hover:bg-white/5 hover:text-white" aria-label="Dispensar por 24 horas" title="Dispensar por 24 horas">
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
      {aberta && <JanelaAtualizacao avaliacao={avaliacao} puxar aoFechar={() => setAberta(false)} />}
    </>
  );
}

/** A faixa vai dentro do AppShell (no topo da coluna principal); a janela dispensável fica solta no layout. */
export function FaixaAtualizacao({ avaliacao }: { avaliacao: AvaliacaoAtualizacao }) {
  return avaliacao.remoto ? <FaixaVersao avaliacao={avaliacao} /> : null;
}

export function AvisoAtualizacao({ avaliacao }: { avaliacao: AvaliacaoAtualizacao }) {
  return avaliacao.modo === "opcional" ? <JanelaDispensavel avaliacao={avaliacao} /> : null;
}
