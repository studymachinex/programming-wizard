import { NextResponse } from "next/server";
import {
  atualizacaoDesligada,
  atualizacaoEmAndamento,
  avaliarAtualizacao,
  iniciarAtualizacao,
  lerPedidoAtualizacao,
} from "@/lib/atualizacao";
import { recusarOrigem, recusarPost } from "@/lib/requisicao-local";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SEM_CACHE = { "Cache-Control": "no-store" };
const json = (corpo: unknown, status = 200) => NextResponse.json(corpo, { status, headers: SEM_CACHE });
const DESLIGADA = { desligado: true, erro: "A atualização está desligada (VERCEL, CODE_RUNNER=off ou PW_ATUALIZACAO=off)." };

/**
 * Atualização pela própria plataforma (docs/specs/atualizacao/README.md). O POST roda programas na máquina da pessoa,
 * então nenhuma página aberta no navegador pode dispará-lo: o corpo é só `{ acao: "aplicar", puxar }`, o POST exige JSON,
 * host local e Origin igual ao host, e a rota some com VERCEL, CODE_RUNNER=off ou PW_ATUALIZACAO=off.
 */
export async function GET(request: Request) {
  if (atualizacaoDesligada()) return json(DESLIGADA, 403);
  const recusa = recusarOrigem(request, { exigirOrigem: false });
  if (recusa) return json({ erro: recusa }, 403);
  return json(await avaliarAtualizacao());
}

export async function POST(request: Request) {
  if (atualizacaoDesligada()) return json(DESLIGADA, 403);
  const recusa = recusarOrigem(request, { exigirOrigem: true });
  if (recusa) return json({ erro: recusa }, 403);
  const tipo = recusarPost(request);
  if (tipo) return json({ erro: tipo }, 415);
  const lido = await lerPedidoAtualizacao(request);
  if ("erro" in lido) return json({ erro: lido.erro }, 400);

  if (atualizacaoEmAndamento()) return json({ erro: "Já existe uma atualização em andamento." }, 409);
  const avaliacao = await avaliarAtualizacao();
  if (avaliacao.precisaManual) {
    return json({ erro: "Esta atualização precisa parar o servidor, e ele não foi iniciado por `npm run dev`. Use o caminho manual.", precisaManual: true }, 409);
  }
  iniciarAtualizacao(lido.pedido.puxar);
  return json({ iniciado: true }, 202);
}
