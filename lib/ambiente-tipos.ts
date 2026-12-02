/** Tipos e formatação do ambiente da trilha (sem nada de Node: também é importado pelo painel no navegador). */

export const PASSOS_AMBIENTE = ["python", "ollama", "modelos", "quantizacao", "treino"] as const;
export type PassoAmbiente = (typeof PASSOS_AMBIENTE)[number];

export const ESSENCIAIS_AMBIENTE: readonly PassoAmbiente[] = ["python", "ollama", "modelos"];

export type EstadoPasso = "pronto" | "faltando" | "indisponivel" | "parado" | "instalando";

export type PassoEstado = {
  id: PassoAmbiente;
  titulo: string;
  grupo: "essencial" | "opcional";
  paraQue: string;
  necessarioPara: string;
  dependeDe: PassoAmbiente[];
  licencas: { nome: string; url: string }[];
  estado: EstadoPasso;
  detalhe: string;
  /** Download em MB (null quando não dá para saber com honestidade). */
  tamanhoMB: number | null;
  discoMB: number;
  naFila: boolean;
  acaoManual?: { texto: string; link: string; comando?: string };
};

export type Progresso = {
  status: "instalando" | "concluido" | "erro" | "cancelado" | "interrompido";
  passos: PassoAmbiente[];
  indice: number;
  passoAtual: PassoAmbiente | null;
  rotulo: string;
  porcentagem: number | null;
  linhas: string[];
  erro: { passo: PassoAmbiente | null; mensagem: string; acao: string } | null;
  atualizadoEm: string;
};

export type EstadoAmbiente = {
  simulado: string | null;
  plataforma: string;
  espacoLivreMB: number | null;
  folgaMB: number;
  passos: PassoEstado[];
  progresso: Progresso | null;
};

export type AcaoAmbiente = "instalar" | "cancelar" | "remover";

/** MB -> "365 MB" / "3,3 GB" (decimal, como o Ollama e o PyTorch contam). */
export function formatarMB(mb: number): string {
  return mb >= 1000 ? `${(mb / 1000).toFixed(1).replace(".", ",")} GB` : `${Math.round(mb)} MB`;
}

export const ESTADO_LABEL: Record<EstadoPasso, string> = {
  pronto: "pronto",
  faltando: "falta instalar",
  indisponivel: "indisponível",
  parado: "parado",
  instalando: "instalando",
};
