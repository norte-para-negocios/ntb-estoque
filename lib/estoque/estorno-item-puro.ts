// Estorno de item cancelado no Vendas (F-07, ticket 33). Parte PURA (sem banco, sem imports): o que devolver ao ledger e onde.
// Regra: o estorno CONFERE o que já saiu. Nunca devolve mais do que saiu de verdade no local, e nunca devolve duas vezes o mesmo item
// (quem chama manda uma `estornoRef` por item; o ledger recusa a mesma chave com outra quantidade e devolve `duplicado` na mesma).

export type SaidaDoLocal = { local: number; saiu: number }

const arredonda = (n: number) => Math.round(n * 1e6) / 1e6

/** Soma `saiu` por local (quantidade positiva: o que a venda tirou do estoque). */
export function agruparPorLocal(linhas: { local: number; quantidade: number }[]): SaidaDoLocal[] {
  const m = new Map<number, number>()
  for (const l of linhas) m.set(l.local, arredonda((m.get(l.local) ?? 0) + l.quantidade))
  return [...m].map(([local, saiu]) => ({ local, saiu }))
}

/**
 * Reparte `quantidade` pelos locais onde a venda tirou o produto, descontando o que já voltou (`devolvido`, por local).
 * Devolve só quantidades positivas, no máximo o que sobrou em cada local. A soma pode ficar abaixo de `quantidade`
 * (o ERP não devolve o que não saiu: item que nunca foi baixado não vira saldo do nada).
 */
export function planejarDevolucao(quantidade: number, saidas: SaidaDoLocal[], devolvido: Map<number, number>): { local: number; quantidade: number }[] {
  let falta = arredonda(quantidade)
  const out: { local: number; quantidade: number }[] = []
  for (const s of saidas) {
    if (falta <= 0) break
    const resta = arredonda(s.saiu - (devolvido.get(s.local) ?? 0))
    if (resta <= 0) continue
    const q = Math.min(falta, resta)
    out.push({ local: s.local, quantidade: arredonda(q) })
    falta = arredonda(falta - q)
  }
  return out
}

/** Ref das devoluções de UM item cancelado (idempotência por item) e a ref da sobra no estorno da venda inteira. */
export const refDevolucaoItem = (pedidoRef: string, estornoRef: string) => `${pedidoRef}|est|${estornoRef}`
export const refDevolucaoResto = (pedidoRef: string) => `${pedidoRef}|est|resto`
export const ORIGEM_ESTORNO_ITEM = 'ESTORNO_ITEM'

export type ItemEstorno = { codigo: string; quantidade: number }

/** Valida o corpo `itens` da rota: cada item com código e quantidade > 0. Devolve o motivo do erro, ou null. */
export function validarItensEstorno(itens: unknown): string | null {
  if (!Array.isArray(itens) || itens.length === 0 || itens.length > 200) return 'itens: lista de 1 a 200 itens'
  for (const i of itens as Partial<ItemEstorno>[]) {
    if (!i || typeof i.codigo !== 'string' || !i.codigo.trim()) return 'itens: código ausente'
    if (typeof i.quantidade !== 'number' || !Number.isFinite(i.quantidade) || i.quantidade <= 0) return `itens: quantidade inválida para ${i.codigo}`
  }
  return null
}
