/**
 * Grava em AppMeta a marca de uma etapa já aplicada (docs/specs/atualizacao/README.md, seção 1): quem aplica é quem
 * marca, para que rodar o comando à mão também conte.
 *
 *   node scripts/atualizacao/marcar.mjs esquema|indices|sandbox|conteudo
 *
 * Usa o `pg` e o DATABASE_URL (do ambiente ou do .env). Também pode ser importado: `marcar(nome, root)`.
 */
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { MARCAS, conectarBanco, gravarMarca, hashDaMarca } from "./detectar.mjs";

/** Grava a marca com o hash atual do que ela cobre. Devolve `{ ok, erro? }` e nunca lança. */
export async function marcar(nome, root = process.cwd()) {
  if (!MARCAS.includes(nome)) return { ok: false, erro: `Marca desconhecida: "${String(nome).slice(0, 30)}". Use: ${MARCAS.join(", ")}.` };
  const c = await conectarBanco(root, 5000);
  if (!c.client) return { ok: false, erro: c.erro };
  try {
    await gravarMarca(c.client, nome, hashDaMarca(root, nome));
    return { ok: true };
  } catch (e) {
    return { ok: false, erro: String(e?.message ?? e).slice(0, 200) };
  } finally {
    try {
      await c.client.end();
    } catch {
      /* ignora */
    }
  }
}

// Sem await no topo do módulo: o seed.ts (tsx, CommonJS) o importa com require, e um módulo com top-level await não pode.
const principal = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (principal) {
  const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
  marcar(process.argv[2], raiz).then((r) => {
    if (!r.ok) {
      console.error(`✗ Não consegui gravar a marca "${process.argv[2]}": ${r.erro}`);
      process.exit(1);
    }
    console.log(`✓ Marca "${process.argv[2]}" gravada.`);
  });
}
