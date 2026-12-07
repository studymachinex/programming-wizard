/** Tipos da atualização pela própria plataforma (sem nada de Node: também são importados pela janela, no navegador). */

export type EstadoPassoAtualizacao = "pendente" | "rodando" | "ok" | "erro" | "aviso" | "pulado";

export type PassoProgresso = {
  id: string;
  titulo: string;
  estado: EstadoPassoAtualizacao;
  detalhe?: string;
  /** Últimas ~40 linhas da saída do passo. */
  log?: string;
};

/** O estado.json gravado por scripts/atualizar.mjs, mais o que o servidor deduz da trava. */
export type ProgressoAtualizacao = {
  id: string;
  iniciadoEm: string;
  terminadoEm?: string;
  ok?: boolean;
  servidor: "rodando" | "parando" | "parado" | "subindo";
  passos: PassoProgresso[];
  puxar?: boolean;
  /** Passo que exige parar o servidor e o servidor não foi iniciado por `npm run dev`. */
  precisaManual?: boolean;
  erro?: string;
  /** Deduzido: o script está vivo (trava válida) e ainda não terminou. */
  rodando: boolean;
  /** Deduzido: o estado diz que estava rodando, mas o script morreu. */
  interrompido?: boolean;
};

export type PassoPlano = { id: string; titulo: string; exigeParada: boolean };

export type MotivoSemAvanco = "alteracoes-locais" | "historico-divergente";

export type RemotoAtualizacao = {
  atras: number;
  podeAvancar: boolean;
  motivo: MotivoSemAvanco | null;
};

export type ModoAtualizacao = "ok" | "bloqueia" | "opcional";

/** O que o layout e a rota sabem para decidir o que mostrar. */
export type AvaliacaoAtualizacao = {
  modo: ModoAtualizacao;
  titulo: string;
  /** Frases do que mudou. */
  motivos: string[];
  /** O que vai rodar (vazio enquanto já está rodando). */
  plano: PassoPlano[];
  bancoFora: boolean;
  primeiraConfiguracao: boolean;
  precisaManual: boolean;
  /** Muda quando o que está pendente muda: é a chave do "Agora não". */
  assinatura: string;
  remoto: RemotoAtualizacao | null;
  progresso: ProgressoAtualizacao | null;
  /** Só na pré-visualização de desenvolvimento: a janela simula tudo e não chama a API. */
  demo?: boolean;
  /** Na demonstração: índice do passo que falha (cenário de erro). */
  demoFalhaEm?: number;
};

/** Os três comandos do caminho manual. */
export const COMANDOS_MANUAIS = [
  { passo: "Pare o servidor", comando: "Ctrl+C no terminal do servidor" },
  { passo: "Aplique a atualização", comando: "npm run atualizar" },
  { passo: "Suba de novo", comando: "npm run dev" },
] as const;

export function formatarDuracao(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, "0")} s`;
}
