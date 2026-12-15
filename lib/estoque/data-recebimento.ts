// Data de recebimento na entrada da nota (estoque próprio). Puro: a tela e a ação usam as mesmas regras.
// O banco (migration 313, _data_entrada_compra) é quem decide no fim: ajusta futuro, antes do ledger e mês fechado e devolve aviso.

const ISO = /^\d{4}-\d{2}-\d{2}$/

function diaValido(d: string): boolean {
  if (!ISO.test(d)) return false
  const t = new Date(`${d}T00:00:00Z`)
  return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === d
}

/** Valida a data escolhida (YYYY-MM-DD): data de verdade e nunca depois de hoje (Bahia). */
export function validarDataRecebimento(dia: string | null | undefined, hoje: string): { ok: true; data: string | null } | { error: string } {
  const v = (dia ?? '').trim()
  if (!v) return { ok: true, data: null }
  if (!diaValido(v)) return { error: 'Data de recebimento inválida.' }
  if (v > hoje) return { error: 'A data de recebimento não pode ser no futuro.' }
  return { ok: true, data: v }
}

/** Data que a tela mostra de início: a da entrada anterior desta compra (entrada parcial, relançar); senão a emissão da nota. */
export function dataPadraoRecebimento(o: { anterior?: string | null; emissao?: string | null; hoje: string }): string {
  const pega = (x?: string | null) => { const s = (x ?? '').slice(0, 10); return diaValido(s) ? s : null }
  const d = pega(o.anterior) ?? pega(o.emissao) ?? o.hoje
  return d > o.hoje ? o.hoje : d
}

/** O que mandar no p_compra.data_entrada. Sem entrada anterior e sem mudança, não manda (o banco usa a data de saída da nota,
 *  que pode ser diferente da emissão). Com entrada anterior, manda sempre: mantém a data original. */
export function dataParaEnviar(o: { escolhida: string; padrao: string; temAnterior: boolean }): string | undefined {
  if (!o.escolhida) return undefined
  if (o.temAnterior) return o.escolhida
  return o.escolhida !== o.padrao ? o.escolhida : undefined
}

/** p_compra do lancar_compra para "Confirmar entrada". Sem data = comportamento de sempre. */
export function montarCompraEntrada(o: { lojaId: number; compraId: number; avisosAceitos?: { linha: number; tipo: string }[]; dataEntrada?: string | null }): Record<string, unknown> {
  return {
    loja_id: o.lojaId, id: o.compraId, itens: [],
    ...(o.avisosAceitos?.length ? { avisos_aceitos: o.avisosAceitos } : {}),
    ...(o.dataEntrada ? { data_entrada: o.dataEntrada } : {}),
  }
}

/** Retorno do lancar_compra: data usada e avisos de data (texto vindo do banco). */
export function lerDataDoRetorno(r: unknown): { dataEntrada: string | null; avisos: string[] } {
  const o = (r && typeof r === 'object' ? r : {}) as { data_entrada?: unknown; avisos?: unknown }
  const d = typeof o.data_entrada === 'string' ? o.data_entrada.slice(0, 10) : null
  const avisos = Array.isArray(o.avisos) ? o.avisos.filter((a): a is string => typeof a === 'string' && a.length > 0) : []
  return { dataEntrada: d && ISO.test(d) ? d : null, avisos }
}

export function dataBR(iso: string): string {
  const [a, m, d] = iso.split('-')
  return `${d}/${m}/${a}`
}
