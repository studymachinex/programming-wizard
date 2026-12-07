/**
 * Recusas de segurança das rotas que rodam programas na máquina da pessoa (/api/ambiente e /api/atualizacao):
 * só localhost, só a própria página (Origin igual ao host) e POST só em JSON.
 */

const HOSTS_LOCAIS = new Set(["localhost", "127.0.0.1", "[::1]"]);

function hostname(hostPort: string): string {
  if (hostPort.startsWith("[")) return hostPort.slice(0, hostPort.indexOf("]") + 1);
  return hostPort.split(":")[0];
}

/** Recusa páginas de outros sites e acessos por nome que não seja da própria máquina (inclui DNS rebinding). */
export function recusarOrigem(request: Request, { exigirOrigem }: { exigirOrigem: boolean }): string | null {
  const host = request.headers.get("host") ?? "";
  if (!host || !HOSTS_LOCAIS.has(hostname(host).toLowerCase())) return "Esta função só responde em localhost.";
  const origin = request.headers.get("origin");
  if (origin === null) return exigirOrigem ? "Requisição sem Origin." : null;
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return "Origin inválido.";
  }
  if ((url.protocol !== "http:" && url.protocol !== "https:") || url.host.toLowerCase() !== host.toLowerCase()) return "Origin diferente do host.";
  const site = request.headers.get("sec-fetch-site");
  if (site !== null && site !== "same-origin") return "Requisição de outro site.";
  return null;
}

export function recusarPost(request: Request): string | null {
  const tipo = (request.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (tipo !== "application/json") return "Content-Type deve ser application/json.";
  return null;
}
