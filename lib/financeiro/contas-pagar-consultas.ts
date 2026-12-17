// @ts-expect-error: o node --test exige a extensão .ts no import; o tsc do Next não a aceita
import { listarAprovacoes, semMigration, extratoConta, type Db, type TituloAprovacao, type LinhaExtrato, type PagamentoTitulo, type DetalheTitulo } from './consultas.ts'
// @ts-expect-error: idem
import { ehContaDeFuncionario, mascararDetalheEvento, mascararPagamento, normalizarAba, type Aba, type PagamentoMascarado } from './contas-pagar-puro.ts'

// Leituras da tela única de Contas a pagar (migration 488) JÁ MASCARADAS. Recebem o cliente por parâmetro (testáveis com cliente falso).
// SEGURANÇA DO SALÁRIO: `podeVerSalarios` NÃO tem valor padrão. Sem a permissão "Financeiro - Ver salarios", conta de funcionário
// (origem 'funcionario' ou funcionario_id) sai com valor/restante/quitado = null e o valor nunca chega ao componente nem ao navegador.

const n = (v: unknown) => Number(v ?? 0)
const nn = (v: unknown) => (v == null ? null : Number(v))

export type FiltrosLista = {
  aba?: Aba; venc_de?: string; venc_ate?: string; fornecedor_id?: number; categoria_id?: number
  /** 0 = contas sem banco definido */
  conta_prevista_id?: number; q?: string
}
export type TituloLista = {
  id: number; numero: number; fornecedor_id: number; fornecedor_nome: string; documento: string | null; parcela: number; total_parcelas: number
  valor: number | null; valor_quitado: number | null; restante: number | null
  data_vencimento: string; data_competencia: string; categoria_id: number | null; categoria_nome: string | null
  status: string; situacao: string; origem_tipo: string; origem_id: number | null; funcionario_id: number | null; funcionario_tipo: string | null
  aprovacao: string; aprovacao_nivel: number; valor_a_confirmar: boolean
  conta_prevista_id: number | null; conta_prevista_nome: string | null; forma_prevista: string | null; tem_codigo_barras: boolean; tem_pix: boolean
  oculto: boolean
}
export type TotaisLista = {
  quantidade: number; valor_total: number; valor_pago: number; valor_restante: number; valor_atrasado: number; quantidade_atrasada: number
  quantidade_funcionario: number
  /** true = o total soma contas de funcionário que o usuário não pode ver ("inclui salários") */
  incluiSalarios: boolean
}
export type ContadoresAbas = Record<Aba, number>

export async function listarContasPagar(db: Db, lojaId: number, filtros: FiltrosLista, hoje: string, limite: number, offset: number, podeVerSalarios: boolean):
  Promise<{ itens: TituloLista[]; totais: TotaisLista; abas: ContadoresAbas; erro: string | null }> {
  const zero = { quantidade: 0, valor_total: 0, valor_pago: 0, valor_restante: 0, valor_atrasado: 0, quantidade_atrasada: 0, quantidade_funcionario: 0, incluiSalarios: false }
  const abas0: ContadoresAbas = { hoje: 0, atrasadas: 0, a_aprovar: 0, a_confirmar: 0, abertas: 0, pagas: 0, todas: 0 }
  const { data, error } = await db.rpc('fin_titulos_pagar_lista', {
    p_loja: lojaId, p_filtros: { ...filtros, aba: normalizarAba(filtros.aba), ver_salarios: podeVerSalarios }, p_limite: limite, p_offset: offset, p_hoje: hoje,
  })
  if (error && !semMigration(error)) console.error('financeiro: fin_titulos_pagar_lista', error.code, error.message)
  if (error) {
    return { itens: [], totais: zero, abas: abas0, erro: semMigration(error) ? 'A tela única de contas a pagar ainda não foi ativada nesta instalação (migration 488).' : 'Não foi possível carregar as contas.' }
  }
  const r = data as { itens: Record<string, unknown>[]; totais: Record<string, unknown>; abas: Record<string, unknown> }
  const itens = (r.itens ?? []).map((x): TituloLista => {
    const func = ehContaDeFuncionario({ origem_tipo: String(x.origem_tipo ?? ''), funcionario_id: nn(x.funcionario_id) })
    const oculta = func && !podeVerSalarios // defesa em profundidade: mesmo que o banco mande o valor, ele é descartado aqui
    return {
      id: n(x.id), numero: n(x.numero), fornecedor_id: n(x.fornecedor_id), fornecedor_nome: String(x.fornecedor_nome ?? ''), documento: (x.documento as string | null) ?? null,
      parcela: n(x.parcela), total_parcelas: n(x.total_parcelas),
      valor: oculta ? null : nn(x.valor), valor_quitado: oculta ? null : nn(x.valor_quitado), restante: oculta ? null : nn(x.restante),
      data_vencimento: String(x.data_vencimento), data_competencia: String(x.data_competencia), categoria_id: nn(x.categoria_id),
      categoria_nome: (x.categoria_nome as string | null) ?? null, status: String(x.status), situacao: String(x.situacao), origem_tipo: String(x.origem_tipo),
      origem_id: nn(x.origem_id), funcionario_id: nn(x.funcionario_id), funcionario_tipo: (x.funcionario_tipo as string | null) ?? null,
      aprovacao: String(x.aprovacao ?? 'nao_exige'), aprovacao_nivel: n(x.aprovacao_nivel), valor_a_confirmar: x.valor_a_confirmar === true,
      conta_prevista_id: nn(x.conta_prevista_id), conta_prevista_nome: (x.conta_prevista_nome as string | null) ?? null,
      forma_prevista: (x.forma_prevista as string | null) ?? null, tem_codigo_barras: x.tem_codigo_barras === true, tem_pix: x.tem_pix === true, oculto: oculta,
    }
  })
  const t = r.totais ?? {}
  const qf = n(t.quantidade_funcionario)
  const a = r.abas ?? {}
  return {
    itens,
    totais: { quantidade: n(t.quantidade), valor_total: n(t.valor_total), valor_pago: n(t.valor_pago), valor_restante: n(t.valor_restante),
      valor_atrasado: n(t.valor_atrasado), quantidade_atrasada: n(t.quantidade_atrasada), quantidade_funcionario: qf, incluiSalarios: !podeVerSalarios && qf > 0 },
    abas: { hoje: n(a.hoje), atrasadas: n(a.atrasadas), a_aprovar: n(a.a_aprovar), a_confirmar: n(a.a_confirmar), abertas: n(a.abertas), pagas: n(a.pagas), todas: n(a.todas) },
    erro: null,
  }
}

// -------------------------------------------------------------------------------------------------------------- ficha
const CHAVES_TITULO = [
  'id', 'numero', 'fornecedor_id', 'fornecedor_nome', 'documento', 'parcela', 'total_parcelas', 'data_emissao', 'data_vencimento', 'data_competencia',
  'categoria_id', 'categoria_nome', 'status', 'situacao', 'data_quitacao', 'origem_tipo', 'origem_id', 'cancelado_em', 'motivo_cancelamento',
  'cancelado_por_nome', 'criado_por_nome', 'aprovacao', 'aprovacao_nivel', 'aprovacao_em', 'aprovacao_por_nome', 'aprovacao_motivo',
  'valor_a_confirmar', 'funcionario_id', 'funcionario_tipo', 'desconta_salario', 'conta_prevista_id', 'forma_prevista', 'codigo_barras', 'pix_chave',
] as const

export type DetalheContaPagar = {
  titulo: Record<(typeof CHAVES_TITULO)[number], unknown> & {
    valor: number | null; valor_quitado: number | null; restante: number | null; observacao: string | null; oculto: boolean
    conta_prevista_nome: string | null
  }
  pagamentos: PagamentoMascarado<PagamentoTitulo>[]
  eventos: { tipo: string; detalhe: Record<string, unknown>; user_nome: string | null; created_at: string }[]
}

/** Ficha da conta, JÁ mascarada (valores, pagamentos, observação e o detalhe dos eventos de conta de funcionário). */
export async function detalheContaPagar(db: Db, lojaId: number, id: number, hoje: string, podeVerSalarios: boolean): Promise<DetalheContaPagar | null> {
  const { data, error } = await db.rpc('fin_titulo_pagar_detalhe', { p_loja: lojaId, p_id: id, p_hoje: hoje })
  if (error) {
    if (semMigration(error)) return null
    throw new Error(`Não foi possível carregar o título: ${error.message}`)
  }
  if (!data) return null
  const d = data as { titulo: Record<string, unknown>; pagamentos: Record<string, unknown>[]; eventos: DetalheTitulo['eventos'] }
  const t = d.titulo
  const oculta = ehContaDeFuncionario({ origem_tipo: String(t.origem_tipo ?? ''), funcionario_id: nn(t.funcionario_id) }) && !podeVerSalarios
  const base: Record<string, unknown> = {}
  for (const k of CHAVES_TITULO) base[k] = t[k] ?? null
  let contaNome: string | null = null
  if (t.conta_prevista_id != null) {
    const { data: c } = await db.from('fin_contas_correntes').select('nome').eq('loja_id', lojaId).eq('id', n(t.conta_prevista_id)).maybeSingle()
    contaNome = (c as { nome?: string } | null)?.nome ?? null
  }
  const valor = n(t.valor), quitado = n(t.valor_quitado), restante = n(t.restante)
  return {
    titulo: {
      ...base, aprovacao_nivel: n(t.aprovacao_nivel), valor_a_confirmar: t.valor_a_confirmar === true,
      valor: oculta ? null : valor, valor_quitado: oculta ? null : quitado, restante: oculta ? null : restante,
      observacao: oculta ? null : ((t.observacao as string | null) ?? null), oculto: oculta, conta_prevista_nome: contaNome,
    } as DetalheContaPagar['titulo'],
    pagamentos: (d.pagamentos ?? []).map((p) => mascararPagamento({
      ...(p as unknown as PagamentoTitulo), valor_principal: n(p.valor_principal), juros: n(p.juros), desconto: n(p.desconto), valor_pago: n(p.valor_pago),
    }, oculta)),
    eventos: (d.eventos ?? []).map((e) => ({ ...e, detalhe: mascararDetalheEvento(e.detalhe, oculta) })),
  }
}

// --------------------------------------------------------------------------------------------------- aprovações e extrato
export type TituloAprovacaoMascarado = Omit<TituloAprovacao, 'valor' | 'observacao'> & { valor: number | null; observacao: string | null; oculto: boolean }

export async function listarAprovacoesMascaradas(db: Db, lojaId: number, situacao: 'pendente' | 'decididas', podeVerSalarios: boolean):
  Promise<{ itens: TituloAprovacaoMascarado[]; semMigration: boolean }> {
  const r = await listarAprovacoes(db, lojaId, situacao)
  return {
    semMigration: r.semMigration,
    itens: r.itens.map((t) => {
      const oculta = ehContaDeFuncionario({ origem_tipo: t.origem_tipo }) && !podeVerSalarios
      return { ...t, valor: oculta ? null : t.valor, observacao: oculta ? null : t.observacao, oculto: oculta }
    }),
  }
}

export type LinhaExtratoMascarada = Omit<LinhaExtrato, 'valor' | 'saldo_apos'> & { valor: number | null; saldo_apos: number | null; oculto: boolean }

/** ids (de fin_pagamentos) que pagaram conta de funcionário. */
export async function pagamentosDeFuncionario(db: Db, lojaId: number, pagamentoIds: number[]): Promise<Set<number>> {
  const out = new Set<number>()
  const ids = [...new Set(pagamentoIds)]
  for (let i = 0; i < ids.length; i += 200) {
    const lote = ids.slice(i, i + 200)
    const { data: pgs, error } = await db.from('fin_pagamentos').select('id, titulo_id').eq('loja_id', lojaId).in('id', lote)
    if (error) throw new Error(`Não foi possível conferir os pagamentos: ${error.message}`)
    const porTitulo = new Map<number, number[]>()
    for (const p of (pgs ?? []) as { id: number; titulo_id: number }[]) porTitulo.set(n(p.titulo_id), [...(porTitulo.get(n(p.titulo_id)) ?? []), n(p.id)])
    if (!porTitulo.size) continue
    const { data: ts, error: e2 } = await db.from('fin_titulos_pagar').select('id, funcionario_id, origem_tipo').eq('loja_id', lojaId).in('id', [...porTitulo.keys()])
    if (e2) throw new Error(`Não foi possível conferir as contas pagas: ${e2.message}`)
    for (const t of (ts ?? []) as { id: number; funcionario_id: number | null; origem_tipo: string }[]) {
      if (ehContaDeFuncionario(t)) for (const pid of porTitulo.get(n(t.id)) ?? []) out.add(pid)
    }
  }
  return out
}

/**
 * Extrato JÁ mascarado: a linha de pagamento (ou estorno) de conta de funcionário sai com valor e saldo depois = null.
 * Limite conhecido: os saldos das OUTRAS linhas continuam visíveis (quem tem acesso ao extrato do banco vê o saldo do banco).
 */
export async function extratoContaMascarado(db: Db, lojaId: number, contaId: number, de: string | null, ate: string | null, podeVerSalarios: boolean):
  Promise<{ saldoAnterior: number; saldoFinal: number; itens: LinhaExtratoMascarada[] } | null> {
  const ex = await extratoConta(db, lojaId, contaId, de, ate)
  if (!ex) return null
  const ocultos = podeVerSalarios ? new Set<number>() : await pagamentosDeFuncionario(db, lojaId, ex.itens.filter((l) => l.origem_tipo === 'pagamento' && l.origem_id != null).map((l) => n(l.origem_id)))
  return {
    ...ex,
    itens: ex.itens.map((l) => {
      const oculta = l.origem_tipo === 'pagamento' && l.origem_id != null && ocultos.has(n(l.origem_id))
      return oculta ? { ...l, valor: null, saldo_apos: null, oculto: true } : { ...l, oculto: false }
    }),
  }
}

// ------------------------------------------------------------------------------------------------------ apoio às ações
/** A conta (da loja) é de funcionário? null = conta não encontrada. Usado nas ações: pagar, estornar, aprovar e confirmar exigem "Ver salarios". */
export async function tituloEhDeFuncionario(db: Db, lojaId: number, tituloId: number): Promise<boolean | null> {
  const { data, error } = await db.from('fin_titulos_pagar').select('funcionario_id, origem_tipo').eq('loja_id', lojaId).eq('id', tituloId).maybeSingle()
  if (error) throw new Error(`Não foi possível conferir a conta: ${error.message}`)
  return data ? ehContaDeFuncionario(data as { funcionario_id: number | null; origem_tipo: string }) : null
}

/** Mesmo que o anterior para um pagamento (estorno). null = pagamento não encontrado. */
export async function pagamentoEhDeFuncionario(db: Db, lojaId: number, pagamentoId: number): Promise<boolean | null> {
  const { data, error } = await db.from('fin_pagamentos').select('titulo_id').eq('loja_id', lojaId).eq('id', pagamentoId).maybeSingle()
  if (error) throw new Error(`Não foi possível conferir o pagamento: ${error.message}`)
  return data ? tituloEhDeFuncionario(db, lojaId, n((data as { titulo_id: number }).titulo_id)) : null
}

export async function lerContaPadrao(db: Db, lojaId: number): Promise<number | null> {
  const { data, error } = await db.from('fin_config_loja').select('conta_padrao_id').eq('loja_id', lojaId).maybeSingle()
  if (error) {
    if (semMigration(error) || error.code === '42703') return null
    throw new Error(`Não foi possível ler o banco padrão: ${error.message}`)
  }
  return nn((data as { conta_padrao_id?: number | null } | null)?.conta_padrao_id)
}
