/**
 * Ordem em que as opções de uma pergunta aparecem na tela (índices originais).
 *
 * No conteúdo a resposta certa tende a ficar sempre na mesma posição. O embaralhamento usa o texto da pergunta
 * como semente: a ordem é fixa entre visitas e igual no servidor e no navegador.
 */
export function displayOrder(question: string, count: number): number[] {
  let state = 2166136261;
  for (let i = 0; i < question.length; i++) state = Math.imul(state ^ question.charCodeAt(i), 16777619);
  const next = () => {
    // mulberry32
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const order = Array.from({ length: count }, (_, i) => i);
  for (let i = count - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order;
}
