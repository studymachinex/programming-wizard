import { NextResponse } from "next/server";
import { CENARIOS, COOKIE_DEMO } from "@/lib/atualizacao-demo";
import { recusarOrigem } from "@/lib/requisicao-local";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Só em desenvolvimento: escolhe a pré-visualização da janela de atualização (cookie lido pelo layout). Nada aqui
 * toca no banco, nos arquivos ou em programas. `?cenario=nenhum` sai da demonstração.
 */
export async function GET(request: Request) {
  if (process.env.NODE_ENV !== "development") return new NextResponse("Não encontrado.", { status: 404 });
  const recusa = recusarOrigem(request, { exigirOrigem: false });
  if (recusa) return NextResponse.json({ erro: recusa }, { status: 403 });
  const url = new URL(request.url);
  const cenario = url.searchParams.get("cenario") ?? "";
  if (cenario !== "nenhum" && !Object.hasOwn(CENARIOS, cenario)) {
    return NextResponse.json({ erro: "Cenário desconhecido.", cenarios: [...Object.keys(CENARIOS), "nenhum"] }, { status: 400 });
  }
  const resposta = NextResponse.redirect(new URL("/", url));
  if (cenario === "nenhum") resposta.cookies.delete(COOKIE_DEMO);
  else resposta.cookies.set(COOKIE_DEMO, cenario, { path: "/", httpOnly: true, sameSite: "lax" });
  return resposta;
}
