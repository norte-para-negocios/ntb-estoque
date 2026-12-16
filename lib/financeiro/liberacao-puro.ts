// Quem pode usar o novo Finanças (/financeiro). Regra pura: sem imports, roda no node --test.
//   - Desenvolvedor: sempre (como antes).
//   - Os demais: só se a loja atual tem `lojas.financas_novo` (migration 485) E é de estoque próprio.
// A permissão de cada tela (Financeiro - ...) continua valendo por cima disto.

export type EntradaLiberacao = {
  isDev: boolean
  /** lojas.financas_novo da loja atual (null/undefined = coluna ausente ou erro de leitura = desligado). */
  financasNovo: boolean | null | undefined
  /** lojas.modo_estoque da loja atual. */
  modoEstoque: string | null | undefined
}

export function financasLiberado({ isDev, financasNovo, modoEstoque }: EntradaLiberacao): boolean {
  if (isDev) return true
  return financasNovo === true && modoEstoque === 'proprio'
}
