/**
 * Planejamento puro: dado o resultado de `detectar`, quais passos rodam, em que ordem e quando o servidor precisa
 * parar. Não executa nada (por isso dá para testar). Ver docs/specs/atualizacao/README.md, seção 2.
 */

/** Ordem fixa dos passos. `exigeParada`: precisa do servidor parado (npm ci mexe em node_modules; no Windows o generate trava a DLL). */
export const PASSOS = [
  { id: "puxar", titulo: "Baixar a versão nova do GitHub", exigeParada: false },
  { id: "banco", titulo: "Subir o banco de dados", exigeParada: false },
  { id: "dependencias", titulo: "Instalar as dependências", exigeParada: true },
  { id: "backup", titulo: "Guardar uma cópia do banco", exigeParada: false },
  { id: "esquema", titulo: "Atualizar o esquema do banco", exigeParada: false },
  { id: "cliente", titulo: "Gerar o cliente do banco (Prisma)", exigeParada: true },
  { id: "indices", titulo: "Aplicar os índices", exigeParada: false },
  { id: "sandbox", titulo: "Preparar o executor de SQL", exigeParada: false },
  { id: "python", titulo: "Atualizar o Python dos exercícios", exigeParada: false },
  { id: "conteudo", titulo: "Importar o conteúdo novo", exigeParada: false },
];
export const PASSO = Object.fromEntries(PASSOS.map((p) => [p.id, p]));

/**
 * @param det resultado de `detectar`
 * @param {{ vigia: boolean, puxar?: boolean }} opcoes `vigia`: o servidor roda sob scripts/servidor.mjs e pode ser parado e religado
 * @returns {{ passos: {id:string,titulo:string,exigeParada:boolean,servidorParado:boolean}[], pararAntes: string|null, subirDepois: string|null, precisaManual: boolean, incompleto: boolean }}
 *   `incompleto`: o que sobrou depende do resultado destes passos; refaça a detecção depois deles.
 */
export function planejar(det, { vigia, puxar = false }) {
  const ids = [];
  let incompleto = false;
  if (puxar) ids.push("puxar");
  const i = det.itens;
  if (!det.banco.ok && !det.banco.desconhecido) {
    ids.push("banco");
    incompleto = true; // sem banco não dá para saber o resto
  } else {
    if (i.dependencias.emDia === false) ids.push("dependencias");
    if (det.banco.desconhecido) {
      // sem o pg não dá para ler as marcas: depois das dependências a detecção é refeita
      incompleto = true;
      if (i.cliente.emDia === false || i.dependencias.emDia === false) ids.push("cliente");
    } else {
      if (i.esquema.emDia === false) ids.push("backup", "esquema");
      if (i.cliente.emDia === false || i.dependencias.emDia === false) ids.push("cliente");
      if (i.indices.emDia === false) ids.push("indices");
      if (i.sandbox.emDia === false) ids.push("sandbox");
      if (i.python.aplicavel && i.python.emDia === false) ids.push("python");
      if (i.conteudo.emDia === false) ids.push("conteudo");
    }
  }
  // Ordem canônica (a lista acima já segue, mas a regra fica explícita e testável).
  const ordenados = PASSOS.filter((p) => ids.includes(p.id));

  const paradas = ordenados.map((p, n) => (p.exigeParada ? n : -1)).filter((n) => n >= 0);
  const primeira = paradas.length ? paradas[0] : -1;
  const ultima = paradas.length ? paradas[paradas.length - 1] : -1;
  const passos = ordenados.map((p, n) => ({ ...p, servidorParado: primeira >= 0 && n >= primeira && n <= ultima }));
  return {
    passos,
    pararAntes: primeira >= 0 ? ordenados[primeira].id : null,
    subirDepois: ultima >= 0 ? ordenados[ultima].id : null,
    precisaManual: primeira >= 0 && !vigia,
    incompleto,
  };
}

/** Frases simples do que mudou, para a janela. */
export function motivos(det) {
  const lista = [];
  if (!det.banco.ok && !det.banco.desconhecido) {
    lista.push("O banco de dados não respondeu em 2 segundos.");
    return lista;
  }
  const i = det.itens;
  if (det.primeiraConfiguracao) lista.push("O banco ainda está vazio: falta criar as tabelas e importar o conteúdo.");
  if (i.dependencias.emDia === false) lista.push("Dependências novas ou diferentes das do projeto.");
  if (i.cliente.emDia === false) lista.push("O cliente do banco (Prisma) está desatualizado.");
  if (i.esquema.emDia === false && !det.primeiraConfiguracao) lista.push(i.esquema.detalhe === "nunca aplicado" ? "O esquema do banco nunca foi registrado por esta versão." : "O esquema do banco mudou.");
  if (i.indices.emDia === false) lista.push("Há índices novos para o banco.");
  if (i.sandbox.emDia === false) lista.push("O executor de SQL precisa ser reconfigurado.");
  if (i.python.aplicavel && i.python.emDia === false) lista.push("As bibliotecas Python dos exercícios mudaram.");
  if (i.conteudo.emDia === false && !det.primeiraConfiguracao) lista.push("Há conteúdo novo: aulas, exercícios ou problemas.");
  return lista;
}

export function tituloDaJanela(det) {
  if (!det.banco.ok && !det.banco.desconhecido) return "O banco não está respondendo";
  if (det.primeiraConfiguracao) return "Primeira configuração";
  return det.bloqueia ? "Atualização necessária" : "Atualização disponível";
}
