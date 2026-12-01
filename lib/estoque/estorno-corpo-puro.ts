// Forma do corpo de POST /api/integracao/venda/estornar: venda inteira ({pedidoRef}) ou item cancelado ({pedidoRef, itens, estornoRef}).
// Puro: node --test lib/estoque/estorno-corpo-puro.test.ts. Devolve o motivo do 400, ou null.
export function validarCorpoEstorno(
  body: { itens?: unknown; estornoRef?: unknown },
  validarItens: (itens: unknown) => string | null
): string | null {
  const temItens = body.itens !== undefined
  const temEstornoRef = body.estornoRef !== undefined && body.estornoRef !== null
  // Só estornoRef (sem itens) não pode derrubar a venda inteira: o Vendas mandou a metade de um estorno parcial.
  if (temEstornoRef && !temItens) return 'estornoRef só vale junto com itens (estorno parcial)'
  if (!temItens) return null
  const erro = validarItens(body.itens)
  if (erro) return erro
  if (typeof body.estornoRef !== 'string' || !/^[0-9a-zA-Z-]{8,64}$/.test(body.estornoRef)) return 'estornoRef obrigatório com itens'
  return null
}
