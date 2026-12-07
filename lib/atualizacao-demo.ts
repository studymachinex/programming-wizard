import { cookies } from "next/headers";
import type { AvaliacaoAtualizacao, PassoPlano } from "./atualizacao-tipos";

/**
 * Pré-visualização da janela de atualização, só em desenvolvimento. Abra /api/atualizacao/demo?cenario=<nome> (e
 * `cenario=nenhum` para sair): um cookie faz o layout mostrar uma avaliação falsa, sem tocar no banco, nos arquivos
 * nem em nenhum programa. Os botões simulam a execução no próprio navegador.
 */
export const COOKIE_DEMO = "pw-atualizacao-demo";

const passo = (id: string, titulo: string, exigeParada = false): PassoPlano => ({ id, titulo, exigeParada });
const P = {
  dependencias: passo("dependencias", "Instalar as dependências", true),
  backup: passo("backup", "Guardar uma cópia do banco"),
  esquema: passo("esquema", "Atualizar o esquema do banco"),
  cliente: passo("cliente", "Gerar o cliente do banco (Prisma)", true),
  indices: passo("indices", "Aplicar os índices"),
  sandbox: passo("sandbox", "Preparar o executor de SQL"),
  conteudo: passo("conteudo", "Importar o conteúdo novo"),
  banco: passo("banco", "Subir o banco de dados"),
};

const base: AvaliacaoAtualizacao = {
  modo: "ok",
  titulo: "",
  motivos: [],
  plano: [],
  bancoFora: false,
  primeiraConfiguracao: false,
  precisaManual: false,
  assinatura: "demo",
  remoto: null,
  progresso: null,
  demo: true,
};

const necessaria: AvaliacaoAtualizacao = {
  ...base,
  modo: "bloqueia",
  titulo: "Atualização necessária",
  motivos: ["Dependências novas ou diferentes das do projeto.", "O esquema do banco mudou.", "O cliente do banco (Prisma) está desatualizado.", "Há conteúdo novo: aulas, exercícios ou problemas."],
  plano: [P.dependencias, P.backup, P.esquema, P.cliente, P.conteudo],
};

export const CENARIOS: Record<string, AvaliacaoAtualizacao> = {
  necessaria,
  primeira: {
    ...base,
    modo: "bloqueia",
    titulo: "Primeira configuração",
    primeiraConfiguracao: true,
    motivos: ["O banco ainda está vazio: falta criar as tabelas e importar o conteúdo."],
    plano: [P.esquema, P.cliente, P.indices, P.sandbox, P.conteudo],
  },
  banco: {
    ...base,
    modo: "bloqueia",
    titulo: "O banco não está respondendo",
    bancoFora: true,
    motivos: ["O banco de dados não respondeu em 2 segundos."],
    plano: [P.banco],
  },
  manual: { ...necessaria, precisaManual: true },
  opcional: {
    ...base,
    modo: "opcional",
    titulo: "Atualização disponível",
    motivos: ["Há índices novos para o banco.", "Há conteúdo novo: aulas, exercícios ou problemas."],
    plano: [P.indices, P.conteudo],
  },
  erro: {
    ...necessaria,
    plano: [P.esquema, P.indices, P.conteudo],
    motivos: ["O esquema do banco mudou.", "Há conteúdo novo: aulas, exercícios ou problemas."],
    demoFalhaEm: 2,
  },
  remoto: { ...base, remoto: { atras: 4, podeAvancar: true, motivo: null } },
  "remoto-bloqueado": { ...base, remoto: { atras: 4, podeAvancar: false, motivo: "alteracoes-locais" } },
};

/** A avaliação falsa pedida pelo cookie, ou null (sempre null fora de desenvolvimento). */
export async function avaliacaoDemoDoCookie(): Promise<AvaliacaoAtualizacao | null> {
  if (process.env.NODE_ENV !== "development") return null;
  const nome = (await cookies()).get(COOKIE_DEMO)?.value;
  return nome && Object.hasOwn(CENARIOS, nome) ? CENARIOS[nome] : null;
}
