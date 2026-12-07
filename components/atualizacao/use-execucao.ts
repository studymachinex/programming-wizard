"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { AvaliacaoAtualizacao, PassoProgresso, ProgressoAtualizacao } from "@/lib/atualizacao-tipos";

export type Fase = "ocioso" | "iniciando" | "rodando" | "ok" | "erro";

const ESPERA_INICIO_MS = 20_000;
const RECARREGAR_EM_MS = 1500;

/** Pela primeira leitura: rodando continua rodando; uma execução antiga que deu certo não conta (senão recarregaria em laço). */
function faseInicial(p: ProgressoAtualizacao | null): Fase {
  if (!p) return "ocioso";
  if (p.rodando) return "rodando";
  return p.ok === false && (p.terminadoEm || p.interrompido) ? "erro" : "ocioso";
}

/** Passos da demonstração: cada um passa por "rodando" e termina; no cenário de erro, um deles falha. */
function passosDemo(av: AvaliacaoAtualizacao): PassoProgresso[] {
  const base = av.plano.length ? av.plano : [{ id: "puxar", titulo: "Baixar a versão nova do GitHub" }, { id: "conteudo", titulo: "Importar o conteúdo novo" }];
  return base.map((p) => ({ id: p.id, titulo: p.titulo, estado: "pendente" as const }));
}

/**
 * Controla a execução da atualização: dispara o POST, acompanha /api/atualizacao a cada 1 s (só enquanto roda) e tolera
 * falhas de rede, porque o servidor pode estar reiniciando. Na demonstração de desenvolvimento nada vai à rede.
 */
export function useExecucao(avaliacao: AvaliacaoAtualizacao) {
  const demo = Boolean(avaliacao.demo);
  const [progresso, setProgresso] = useState<ProgressoAtualizacao | null>(avaliacao.progresso);
  const [fase, setFase] = useState<Fase>(() => faseInicial(avaliacao.progresso));
  const [erroLocal, setErroLocal] = useState<string | null>(null);
  const [precisaManual, setPrecisaManual] = useState(false);
  const [semResposta, setSemResposta] = useState(false);
  const idAntes = useRef<string | null>(avaliacao.progresso?.id ?? null);
  const comecouEm = useRef(0);

  const iniciar = useCallback(
    async (puxar: boolean) => {
      setErroLocal(null);
      setPrecisaManual(false);
      comecouEm.current = Date.now();
      if (demo) {
        setProgresso({ id: "demo", iniciadoEm: new Date().toISOString(), servidor: "rodando", passos: passosDemo(avaliacao), rodando: true });
        setFase("rodando");
        return;
      }
      idAntes.current = progresso?.id ?? null;
      setFase("iniciando");
      try {
        const res = await fetch("/api/atualizacao", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ acao: "aplicar", puxar }) });
        if (res.status !== 202) {
          const corpo = (await res.json().catch(() => ({}))) as { erro?: string; precisaManual?: boolean };
          setErroLocal(corpo.erro ?? `A plataforma recusou o pedido (HTTP ${res.status}).`);
          setPrecisaManual(Boolean(corpo.precisaManual));
          setFase("erro");
        }
      } catch {
        setErroLocal("Não consegui falar com a plataforma. Confira se o servidor está rodando.");
        setFase("erro");
      }
    },
    [avaliacao, demo, progresso?.id],
  );

  // Demonstração: um passo a cada 1,2 s; no cenário de erro, o segundo passo falha.
  useEffect(() => {
    if (!demo || fase !== "rodando") return;
    const id = setInterval(() => {
      setProgresso((atual) => {
        if (!atual) return atual;
        const passos = atual.passos.map((p) => ({ ...p }));
        const i = passos.findIndex((p) => p.estado === "pendente" || p.estado === "rodando");
        if (i === -1) return atual;
        const falha = avaliacao.demoFalhaEm === i;
        if (passos[i].estado === "pendente") {
          passos[i].estado = "rodando";
        } else if (falha) {
          passos[i].estado = "erro";
          passos[i].detalhe = "A importação do conteúdo falhou. Veja o log abaixo.";
          passos[i].log = 'Error: JSON inválido em content/tracks/exemplo/aula.json: Unexpected token } in JSON at position 482\n    at readJson (prisma/seed.ts:27:11)\n(texto de exemplo da demonstração)';
          return { ...atual, passos, rodando: false, ok: false, terminadoEm: new Date().toISOString(), erro: passos[i].detalhe };
        } else {
          passos[i].estado = "ok";
        }
        const fim = passos.every((p) => p.estado === "ok");
        return fim ? { ...atual, passos, rodando: false, ok: true, terminadoEm: new Date().toISOString() } : { ...atual, passos };
      });
    }, 1200);
    return () => clearInterval(id);
  }, [demo, fase, avaliacao.demoFalhaEm]);

  useEffect(() => {
    if (!demo || fase !== "rodando" || !progresso?.terminadoEm) return;
    setFase(progresso.ok ? "ok" : "erro");
  }, [demo, fase, progresso?.terminadoEm, progresso?.ok]);

  // Polling real, a cada 1 s, só enquanto a atualização está começando ou rodando.
  useEffect(() => {
    if (demo || (fase !== "iniciando" && fase !== "rodando")) return;
    let parou = false;
    const buscar = async () => {
      try {
        const res = await fetch("/api/atualizacao", { cache: "no-store" });
        if (!res.ok) throw new Error(String(res.status));
        const dados = (await res.json()) as AvaliacaoAtualizacao;
        if (parou) return;
        setSemResposta(false);
        const p = dados.progresso;
        setProgresso(p);
        if (!p) return;
        const nova = p.id !== idAntes.current;
        if (fase === "iniciando" && !nova && !p.rodando) {
          if (Date.now() - comecouEm.current > ESPERA_INICIO_MS) {
            setErroLocal("A atualização não começou. Rode `npm run atualizar` no terminal.");
            setFase("erro");
          }
          return;
        }
        if (p.rodando) setFase("rodando");
        else if (p.terminadoEm || p.interrompido) setFase(p.ok ? "ok" : "erro");
      } catch {
        if (!parou) setSemResposta(true); // o servidor pode estar reiniciando: segue tentando
      }
    };
    const id = setInterval(() => void buscar(), 1000);
    return () => {
      parou = true;
      clearInterval(id);
    };
  }, [demo, fase]);

  // Terminou bem: recarrega a página para a plataforma abrir já atualizada.
  useEffect(() => {
    if (fase !== "ok" || demo) return;
    const id = setTimeout(() => window.location.reload(), RECARREGAR_EM_MS);
    return () => clearTimeout(id);
  }, [fase, demo]);

  const tentarDeNovo = useCallback(() => {
    setFase("ocioso");
    setErroLocal(null);
    setPrecisaManual(false);
  }, []);

  return { fase, progresso, erroLocal, precisaManual, semResposta, iniciar, tentarDeNovo };
}
