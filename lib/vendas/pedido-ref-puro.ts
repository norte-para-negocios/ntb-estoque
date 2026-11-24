// pedidoRef que o Norte Vendas manda (id do pedido, UUID) antes de virar filtro de consulta. Puro: node --test lib/vendas/pedido-ref-puro.test.ts.
// O pedidoRef entra em .or()/.like() do PostgREST: sem validar, "x,id.gt.0" amplia o filtro e "%" casa tudo (revisão ERP, achado 6).

/** Só letras, números e hífen (UUID e ids de teste), 1 a 100 caracteres. Devolve o motivo do erro, ou null se serve. */
export function validarPedidoRefEstorno(ref: unknown): string | null {
  if (typeof ref !== 'string' || !/^[0-9a-zA-Z-]{1,100}$/.test(ref)) return 'pedidoRef inválido (use só letras, números e hífen)'
  return null
}

/** Escapa os curingas do LIKE (\\, % e _) para o valor casar literalmente. */
export function escaparLike(s: string): string {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`)
}
