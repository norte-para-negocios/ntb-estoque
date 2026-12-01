// Registro de cada pedido de baixa do Norte Vendas (migration 319) e a resposta de
// GET /api/integracao/ordem-producao/status?pedidoRef= (02/11/2026). Puro: node --test lib/vendas/registro-pedido-venda.test.ts.
//
// Contrato com o Vendas (lib/baixaEstoque.ts decidirIncerto, lado de lá):
//  - `envios`: cada POST recebido para o pedido, em ordem de chegada. Sem `concluidoEm` = em andamento ou interrompido.
//  - `primeiroRegistro`/`ultimoRegistro`: primeiro e último pedido registrado DA LOJA (qualquer pedido). É a prova de
//    que o registro estava ligado: o Vendas só conclui "não chegou" se o Estoque registrou pedidos antes E depois do
//    envio incerto. Sem isso (Estoque antigo, tabela nova, rollback) a baixa continua incerta.

export interface LinhaRegistroPedido {
  recebido_em: string
  concluido_em: string | null
  itens: string[] | null
  resultados: unknown
}

/** Situação do item AGORA (ticket 34): o que o cron do ERP concluiu depois da resposta. Só traz o que mudou/é conhecido. */
export interface SituacaoAtualItem {
  baixa?: string
  op?: 'criada'
}

export interface EnvioStatus {
  recebidoEm: string
  concluidoEm: string | null
  itens: Array<Record<string, unknown> & { codigo: string; atual?: SituacaoAtualItem }>
}

export interface StatusPedidoVenda {
  versao: 1
  pedidoRef: string
  primeiroRegistro: string | null
  ultimoRegistro: string | null
  processado: boolean
  emAndamento: boolean
  envios: EnvioStatus[]
  itens: Array<{ codigo: string; nCodOP?: number }>
}

/** pedidoRef como gravado (mesma normalização de venda_op_vinculo, migration 178). */
export function normalizarPedidoRef(ref: unknown): string | null {
  if (typeof ref !== 'string') return null
  const r = ref.trim().toLowerCase()
  return r.length > 0 && r.length <= 200 ? r : null
}

export function montarStatusPedido(
  pedidoRef: string,
  linhas: LinhaRegistroPedido[],
  marcos: { primeiro: string | null; ultimo: string | null }
): StatusPedidoVenda {
  const ordenadas = linhas.slice().sort((a, b) => Date.parse(a.recebido_em) - Date.parse(b.recebido_em))
  const envios: EnvioStatus[] = ordenadas.map((l) => {
    const codigos = Array.isArray(l.itens) ? l.itens : []
    const res = Array.isArray(l.resultados) ? (l.resultados as Array<Record<string, unknown>>) : []
    return {
      recebidoEm: l.recebido_em,
      concluidoEm: l.concluido_em,
      itens: codigos.map((codigo, i) => {
        // Só o resultado da MESMA posição e do mesmo código conta (resultados vem na ordem dos itens enviados).
        const r = l.concluido_em && res[i] && typeof res[i] === 'object' && String(res[i].codigo ?? codigo) === codigo ? res[i] : {}
        return { ...r, codigo }
      }),
    }
  })
  // Último envio CONCLUÍDO por código: o resumo curto pedido no plano ({codigo, nCodOP}).
  const ultimoPorCodigo = new Map<string, { codigo: string; nCodOP?: number }>()
  for (const e of envios) {
    if (!e.concluidoEm) continue
    for (const it of e.itens) {
      const n = typeof it.nCodOP === 'number' ? it.nCodOP : undefined
      ultimoPorCodigo.set(it.codigo, n !== undefined ? { codigo: it.codigo, nCodOP: n } : { codigo: it.codigo })
    }
  }
  return {
    versao: 1,
    pedidoRef,
    primeiroRegistro: marcos.primeiro,
    ultimoRegistro: marcos.ultimo,
    processado: envios.some((e) => !!e.concluidoEm),
    emAndamento: envios.some((e) => !e.concluidoEm),
    envios,
    itens: [...ultimoPorCodigo.values()],
  }
}

/** Erro do PostgREST/Postgres de "tabela não existe" (migration 319 ainda não aplicada). */
export function ehTabelaAusente(error: { code?: string | null; message?: string } | null): boolean {
  if (!error) return false
  return error.code === '42P01' || error.code === 'PGRST205' || /venda_integracao_pedidos/.test(error.message ?? '') && /does not exist|not find|schema cache/i.test(error.message ?? '')
}

/** O que o ERP sabe hoje de um item da venda de loja Omie (lido de movimentos, venda_op_vinculo e vendas_integracao_fila). */
export interface EstadoAtualItem {
  /** movimentos.status da saída desta venda (chave venda_chave), ou null se não há linha */
  saidaStatus: string | null
  /** venda_op_vinculo.estado da OP deste item, ou null */
  vinculoEstado: string | null
  /** vendas_integracao_fila.status da OP deste item (tipo 'op'), ou null */
  filaOp: string | null
}

/**
 * Situação atual do item para o Vendas conferir uma baixa que ficou pendente (F-09): a saída vale pelo estado do movimento hoje
 * (o cron retry-ajustes-movimentos conclui o que estava em Erro/Sem CMC) e a OP que estava na fila só vira `criada` quando a OP
 * está concluída (vínculo ou linha da fila Concluido). Sem nada novo a dizer, devolve null.
 */
export function situacaoAtualDoItem(registrado: { op?: unknown; baixa?: unknown }, e: EstadoAtualItem): SituacaoAtualItem | null {
  const out: SituacaoAtualItem = {}
  if (e.saidaStatus) out.baixa = e.saidaStatus
  if (registrado.op === 'na_fila' && (e.vinculoEstado === 'concluida' || e.filaOp === 'Concluido')) out.op = 'criada'
  return out.baixa !== undefined || out.op !== undefined ? out : null
}

/** Põe `atual` nos itens do ÚLTIMO envio concluído que traz o código; os outros envios e o que o ERP respondeu na hora ficam como estavam. */
export function aplicarSituacaoAtual(status: StatusPedidoVenda, atualPorCodigo: Map<string, SituacaoAtualItem>): StatusPedidoVenda {
  const ultimoPorCodigo = new Map<string, number>()
  status.envios.forEach((e, i) => { if (e.concluidoEm) for (const it of e.itens) ultimoPorCodigo.set(it.codigo, i) })
  return {
    ...status,
    envios: status.envios.map((e, i) => ({
      ...e,
      itens: e.itens.map((it) => {
        const atual = atualPorCodigo.get(it.codigo)
        return atual && ultimoPorCodigo.get(it.codigo) === i ? { ...it, atual } : it
      }),
    })),
  }
}

/**
 * Ref de uma linha da fila de OP (vendas_integracao_fila.ref) como é gravada: trim + minúsculas, igual ao pedido_ref do registro e
 * ao que o GET de status consulta. Linhas antigas (gravadas cruas) continuam acháveis pelo GET porque ele compara sem diferenciar maiúsculas.
 * (A chave da saída `venda_chave` NÃO tem esse problema: chaveSaidaVenda já normaliza o pedido antes do hash.)
 */
export function refDaFilaOp(ref: string | null): string | null {
  if (ref === null) return null
  return normalizarPedidoRef(ref) ?? ref
}

/**
 * Várias ocorrências do MESMO código no pedido: o estado atual do código é o PIOR entre elas (nunca o da última).
 * `baixa`: só confirma se todas têm estado atual; vale o primeiro que não é Concluido, senão Concluido.
 * `op`: só 'criada' se todas subiram para criada. Uma ocorrência sem estado atual impede confirmar o código (null = Vendas fica com o registrado).
 */
export function juntarSituacoesDoCodigo(ocorrencias: Array<{ atual: SituacaoAtualItem | null }>): SituacaoAtualItem | null {
  if (ocorrencias.length === 0) return null
  if (ocorrencias.length === 1) return ocorrencias[0].atual
  if (ocorrencias.some((o) => !o.atual)) return null
  const atuais = ocorrencias.map((o) => o.atual as SituacaoAtualItem)
  const out: SituacaoAtualItem = {}
  if (atuais.every((a) => a.baixa !== undefined)) out.baixa = atuais.map((a) => a.baixa as string).find((b) => b !== 'Concluido') ?? 'Concluido'
  if (atuais.every((a) => a.op === 'criada')) out.op = 'criada'
  return out.baixa !== undefined || out.op !== undefined ? out : null
}
