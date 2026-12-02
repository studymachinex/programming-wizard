import { NextResponse } from "next/server";
import {
  ambienteDesligado,
  cancelarInstalacao,
  iniciarInstalacao,
  instalacaoEmAndamento,
  lerEstadoAmbiente,
  lerPedido,
  recusarOrigem,
  recusarPost,
  removerTreino,
} from "@/lib/ambiente";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SEM_CACHE = { "Cache-Control": "no-store" };
const json = (corpo: unknown, status = 200) => NextResponse.json(corpo, { status, headers: SEM_CACHE });

/**
 * Painel "Configurar ambiente". A instalação roda programas na máquina da pessoa, então nenhuma página aberta no
 * navegador pode dispará-la: passos e ações vêm de lista fixa, o POST exige JSON, host local e Origin igual ao host,
 * e a rota some com CODE_RUNNER=off ou hospedada (VERCEL). Ver docs/specs/ai-engineering/ambiente.md.
 */
export async function GET(request: Request) {
  if (ambienteDesligado()) return json({ desligado: true, erro: "O ambiente está desligado (CODE_RUNNER=off ou execução hospedada)." }, 403);
  const recusa = recusarOrigem(request, { exigirOrigem: false });
  if (recusa) return json({ erro: recusa }, 403);
  const estado = await lerEstadoAmbiente();
  if (!estado) return json({ erro: "Não consegui ler o estado do ambiente." }, 500);
  return json(estado);
}

export async function POST(request: Request) {
  if (ambienteDesligado()) return json({ desligado: true, erro: "O ambiente está desligado (CODE_RUNNER=off ou execução hospedada)." }, 403);
  const recusa = recusarOrigem(request, { exigirOrigem: true });
  if (recusa) return json({ erro: recusa }, 403);
  const tipo = recusarPost(request);
  if (tipo) return json({ erro: tipo }, 415);
  const lido = await lerPedido(request);
  if ("erro" in lido) return json({ erro: lido.erro }, 400);
  const { pedido } = lido;

  if (pedido.acao === "instalar") {
    if (instalacaoEmAndamento()) return json({ erro: "Já existe uma instalação em andamento." }, 409);
    iniciarInstalacao(pedido.passos);
    return json({ iniciado: true }, 202);
  }
  if (pedido.acao === "cancelar") return json({ ok: await cancelarInstalacao() });
  const r = await removerTreino();
  return json(r, r.ok ? 200 : 409);
}
