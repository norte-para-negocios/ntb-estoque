'use server'

import { viaDesktop } from '@/lib/offline/via-desktop'
import { guardaModulo } from '@/lib/plataforma/guarda'

import { revalidatePath } from 'next/cache'
import { getCurrentLojaId, getProfile, requirePermissao } from '@/lib/auth'
import { createServiceClient } from '@/lib/supabase/server'
import { registrarAuditoria } from '@/lib/auditoria'
import { modoDaLoja } from '@/lib/estoque/ledger'
import { ehDesenvolvedor, exigirFinancasAcao } from '@/lib/recursos-dev'
import { nivelAprovacaoUsuario, PERM, semMigration } from '@/lib/financeiro/dados'
import { pagamentoEhDeFuncionario, tituloEhDeFuncionario } from '@/lib/financeiro/contas-pagar-consultas'
import { analisarBoleto } from '@/lib/financeiro/boleto-puro'
import { executarEmLote, normalizarForma, resumoLote } from '@/lib/financeiro/contas-pagar-puro'
import { calcularPagamento, paraCentavos } from '@/lib/financeiro/titulo-puro'
import { selecaoParaGerar } from '@/lib/financeiro/titulos-da-nota-puro'
import { validarConfig } from '@/lib/financeiro/aprovacao-puro'
import { validarRecorrente, type Periodicidade } from '@/lib/financeiro/recorrentes-puro'
import { validarTransferencia } from '@/lib/financeiro/lancamentos-puro'

// Finanças, etapa 1 (migrations 285/286): contas correntes, categorias, contas a pagar e registro de pagamento.
// Só desenvolvedores, só loja de estoque próprio, sempre depois da permissão. Escrita só pelas funções SQL (security definer,
// só service role): cada uma é uma transação com trava no título e chave de idempotência. NENHUMA chamada ao Omie nem a banco:
// pagar é só registrar. Precisa de internet (fora da política offline do desktop, lib/offline/politica.ts).

type Erro = { error: string }
type Ctx = { lojaId: number; userId: string; nome: string }

async function contexto(permissao: string): Promise<Ctx | Erro> {
  const lojaId = await getCurrentLojaId()
  if ((await modoDaLoja(lojaId)) !== 'proprio') return { error: 'O financeiro do Norte só existe na loja de estoque próprio.' }
  if (!(await requirePermissao(lojaId, permissao))) return { error: 'Sem permissão' }
  const p = await getProfile()
  return { lojaId, userId: p.id, nome: p.name }
}

const msgErro = (e: { message?: string; code?: string } | null | undefined) => {
  if ((e?.code === '22023' || e?.code === 'PF001') && e.message) return e.message
  if (semMigration(e)) return 'O financeiro ainda não foi ativado nesta instalação (migrations 285 e 286).'
  console.error('financeiro:', e?.code, e?.message)
  return 'Não foi possível concluir agora. Tente de novo; se continuar, avise o suporte.'
}

const num = (v: unknown): number => { const c = paraCentavos(v as number | string); return Number.isNaN(c) ? NaN : c / 100 }
const texto = (v: unknown, max = 300) => String(v ?? '').trim().slice(0, max)
const dataISO = (v: unknown) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v ?? '')) ? String(v) : '')

// Conta de funcionário: pagar, estornar, aprovar, confirmar valor e editar exigem "Financeiro - Ver salarios" (checado AQUI, no servidor,
// pelo que está gravado no banco, nunca pelo que a tela mandou). Sem a permissão o valor nem chega ao navegador, então agir "às cegas" fica proibido.
const SEM_VER_SALARIOS = 'Conta de funcionário: é preciso a permissão "Financeiro - Ver salarios" para fazer isso.'
async function exigeVerSalariosDaConta(lojaId: number, tituloId: number): Promise<Erro | null> {
  const func = await tituloEhDeFuncionario(createServiceClient(), lojaId, Number(tituloId))
  if (func === null) return { error: 'Conta a pagar não encontrada.' }
  if (func && !(await requirePermissao(lojaId, PERM.verSalarios))) return { error: SEM_VER_SALARIOS }
  return null
}
async function exigeVerSalariosDoPagamento(lojaId: number, pagamentoId: number): Promise<Erro | null> {
  const func = await pagamentoEhDeFuncionario(createServiceClient(), lojaId, Number(pagamentoId))
  if (func === null) return { error: 'Pagamento não encontrado.' }
  if (func && !(await requirePermissao(lojaId, PERM.verSalarios))) return { error: SEM_VER_SALARIOS }
  return null
}

function atualizar() {
  revalidatePath('/financeiro/aprovacoes')
  revalidatePath('/financeiro/recorrentes')
  revalidatePath('/financeiro/lancamentos')
  revalidatePath('/financeiro/contas-pagar')
  revalidatePath('/financeiro/notas-sem-conta')
  revalidatePath('/financeiro/notas-desfeitas')
  revalidatePath('/financeiro/familias')
  revalidatePath('/financeiro/contas-correntes')
  revalidatePath('/financeiro/extrato')
  revalidatePath('/financeiro/categorias')
}

// ------------------------------------------------------------------------------------------------ contas correntes
export type ContaInput = {
  id?: number | null; nome: string; tipo: 'caixa' | 'banco' | 'outro'; banco?: string; agencia?: string; numeroConta?: string
  saldoInicial: number | string; dataSaldoInicial?: string; ativa?: boolean; observacao?: string
}

export async function salvarContaCorrente(input: ContaInput): Promise<{ ok: true; id: number } | Erro> {
  const __d = viaDesktop('financeiro#salvarContaCorrente', salvarContaCorrente, [input]); if (__d) return __d as never
  const __g = await guardaModulo('financeiro#salvarContaCorrente'); if (__g) return __g as never
  await exigirFinancasAcao()
  const ctx = await contexto(PERM.contasCorrentes)
  if ('error' in ctx) return ctx
  const saldo = num(input.saldoInicial === '' ? 0 : input.saldoInicial)
  if (Number.isNaN(saldo)) return { error: 'Saldo inicial inválido.' }
  const { data, error } = await createServiceClient().rpc('fin_conta_salvar', {
    p_loja: ctx.lojaId, p_id: input.id ?? null, p_user: ctx.userId, p_user_nome: ctx.nome,
    p_dados: {
      nome: texto(input.nome, 80), tipo: input.tipo, banco: texto(input.banco, 80), agencia: texto(input.agencia, 20), numero_conta: texto(input.numeroConta, 30),
      saldo_inicial: saldo, data_saldo_inicial: dataISO(input.dataSaldoInicial) || null, ativa: input.ativa ?? true, observacao: texto(input.observacao),
    },
  })
  if (error) return { error: msgErro(error) }
  const r = data as { id: number; criada: boolean }
  await registrarAuditoria(r.criada ? 'criar' : 'editar', 'conta corrente', r.id, texto(input.nome, 80))
  atualizar()
  return { ok: true, id: r.id }
}

// ----------------------------------------------------------------------------------------------------- categorias
export type CategoriaInput = {
  id?: number | null; codigo?: string; nome: string; tipo: 'despesa' | 'receita'; grupoDre: string; categoriaContabilId?: number | null; ativa?: boolean
}

export async function salvarCategoriaFinanceira(input: CategoriaInput): Promise<{ ok: true; id: number } | Erro> {
  const __d = viaDesktop('financeiro#salvarCategoriaFinanceira', salvarCategoriaFinanceira, [input]); if (__d) return __d as never
  const __g = await guardaModulo('financeiro#salvarCategoriaFinanceira'); if (__g) return __g as never
  await exigirFinancasAcao()
  const ctx = await contexto(PERM.categorias)
  if ('error' in ctx) return ctx
  const { data, error } = await createServiceClient().rpc('fin_categoria_salvar', {
    p_loja: ctx.lojaId, p_id: input.id ?? null, p_user: ctx.userId, p_user_nome: ctx.nome,
    p_dados: {
      codigo: texto(input.codigo, 20), nome: texto(input.nome, 80), tipo: input.tipo, grupo_dre: input.grupoDre,
      categoria_contabil_id: input.categoriaContabilId ?? null, ativa: input.ativa ?? true,
    },
  })
  if (error) return { error: msgErro(error) }
  const r = data as { id: number; criada: boolean }
  await registrarAuditoria(r.criada ? 'criar' : 'editar', 'categoria financeira', r.id, texto(input.nome, 80))
  atualizar()
  return { ok: true, id: r.id }
}

export async function criarCategoriasPadrao(): Promise<{ ok: true; criadas: number } | Erro> {
  const __d = viaDesktop('financeiro#criarCategoriasPadrao', criarCategoriasPadrao, []); if (__d) return __d as never
  const __g = await guardaModulo('financeiro#criarCategoriasPadrao'); if (__g) return __g as never
  await exigirFinancasAcao()
  const ctx = await contexto(PERM.categorias)
  if ('error' in ctx) return ctx
  const db = createServiceClient()
  const { data, error } = await db.rpc('fin_categorias_semear', { p_loja: ctx.lojaId })
  if (error) return { error: msgErro(error) }
  let criadas = Number(data ?? 0)
  // 486: categorias de pessoal (Salários, 13º, Férias…). Sem a migration (função ausente) segue só com as padrão de antes.
  const pessoal = await db.rpc('fin_categorias_pessoal_semear', { p_loja: ctx.lojaId })
  if (pessoal.error) { if (!semMigration(pessoal.error)) return { error: msgErro(pessoal.error) } } else criadas += Number(pessoal.data ?? 0)
  if (criadas > 0) await registrarAuditoria('criar', 'categoria financeira', null, `${criadas} categorias padrão`)
  atualizar()
  return { ok: true, criadas }
}

// ------------------------------------------------------------------------------------------------------- títulos
export type TituloInput = {
  id?: number | null; fornecedorId: number; documento?: string; valor: number | string; dataEmissao?: string; dataVencimento: string
  competencia?: string; categoriaId?: number | null; observacao?: string; chave: string
  // 488: banco que paga, forma, código de barras/linha digitável e chave Pix (opcionais; só vão ao banco se vierem)
  contaPrevistaId?: number | null; formaPrevista?: string | null; codigoBarras?: string | null; pixChave?: string | null
}

/** Valida e normaliza os 4 campos novos (488). Devolve só as chaves que vieram, no formato do jsonb da função SQL. */
function camposDePagamento(i: { contaPrevistaId?: number | null; formaPrevista?: string | null; codigoBarras?: string | null; pixChave?: string | null }):
  { campos: Record<string, unknown> } | Erro {
  const campos: Record<string, unknown> = {}
  if (i.contaPrevistaId !== undefined) campos.conta_prevista_id = i.contaPrevistaId ? Number(i.contaPrevistaId) : null
  if (i.formaPrevista !== undefined) {
    const f = texto(i.formaPrevista, 30)
    if (f && !normalizarForma(f)) return { error: 'Forma de pagamento inválida.' }
    campos.forma_prevista = f || null
  }
  if (i.codigoBarras !== undefined) {
    const cod = texto(i.codigoBarras, 80)
    if (cod) {
      const b = analisarBoleto(cod)
      if (!b.ok) return { error: b.erro }
      campos.codigo_barras = b.digitos
    } else campos.codigo_barras = null
  }
  if (i.pixChave !== undefined) campos.pix_chave = texto(i.pixChave, 140) || null
  return { campos }
}

export async function salvarTituloPagar(input: TituloInput): Promise<{ ok: true; id: number; numero: number } | Erro> {
  const __d = viaDesktop('financeiro#salvarTituloPagar', salvarTituloPagar, [input]); if (__d) return __d as never
  const __g = await guardaModulo('financeiro#salvarTituloPagar'); if (__g) return __g as never
  await exigirFinancasAcao()
  const ctx = await contexto(PERM.contasPagar)
  if ('error' in ctx) return ctx
  const valor = num(input.valor)
  if (!(valor > 0)) return { error: 'Informe um valor maior que zero.' }
  if (!dataISO(input.dataVencimento)) return { error: 'Informe o vencimento.' }
  if (!Number(input.fornecedorId)) return { error: 'Escolha o fornecedor.' }
  if (input.id) { const sem = await exigeVerSalariosDaConta(ctx.lojaId, input.id); if (sem) return sem }
  const extra = camposDePagamento(input)
  if ('error' in extra) return extra
  const args = {
    p_loja: ctx.lojaId, p_id: input.id ?? null, p_user: ctx.userId, p_user_nome: ctx.nome, p_chave: input.id ? null : input.chave || null,
    p_dados: {
      fornecedor_id: Number(input.fornecedorId), documento: texto(input.documento, 60), valor, data_emissao: dataISO(input.dataEmissao) || null,
      data_vencimento: input.dataVencimento, data_competencia: texto(input.competencia, 10) || null, categoria_id: input.categoriaId ?? null,
      observacao: texto(input.observacao, 500), origem_tipo: 'manual',
      // inclusão sem banco escolhido: a chave fica de fora para valer o banco padrão da loja
      ...(!input.id && !extra.campos.conta_prevista_id ? { ...extra.campos, conta_prevista_id: undefined } : extra.campos),
    },
  }
  const db = createServiceClient()
  let { data, error } = await db.rpc('fin_titulo_pagar_salvar_completo', args)
  // 488 ainda não aplicada: sem campos novos segue pela função de sempre; com campos novos avisa
  if (error && semMigration(error)) {
    if (Object.keys(extra.campos).length) return { error: 'Banco, forma, código de barras e Pix ainda não foram ativados nesta instalação (migration 488).' }
    ;({ data, error } = await db.rpc('fin_titulo_pagar_salvar', args))
  }
  if (error) return { error: msgErro(error) }
  const r = data as { id: number; numero: number; duplicado: boolean }
  if (!r.duplicado) await registrarAuditoria(input.id ? 'editar' : 'criar', 'conta a pagar', r.id, `Título nº ${r.numero}`)
  atualizar()
  return { ok: true, id: r.id, numero: r.numero }
}

export type DadosPagamentoInput = { tituloId: number; contaPrevistaId?: number | null; formaPrevista?: string | null; codigoBarras?: string | null; pixChave?: string | null }

/** Banco que paga, forma, código de barras e Pix de uma conta que já existe (aba Detalhes da ficha). Só muda o que vier. */
export async function salvarDadosPagamentoTitulo(input: DadosPagamentoInput): Promise<{ ok: true; mudou: boolean } | Erro> {
  const __d = viaDesktop('financeiro#salvarDadosPagamentoTitulo', salvarDadosPagamentoTitulo, [input]); if (__d) return __d as never
  const __g = await guardaModulo('financeiro#salvarDadosPagamentoTitulo'); if (__g) return __g as never
  await exigirFinancasAcao()
  const ctx = await contexto(PERM.contasPagar)
  if ('error' in ctx) return ctx
  const extra = camposDePagamento(input)
  if ('error' in extra) return extra
  const { data, error } = await createServiceClient().rpc('fin_titulo_pagar_dados_pagamento', {
    p_loja: ctx.lojaId, p_id: Number(input.tituloId), p_dados: extra.campos, p_user: ctx.userId, p_user_nome: ctx.nome,
  })
  if (error) return { error: semMigration(error) ? 'Ainda não ativado nesta instalação (migration 488).' : msgErro(error) }
  const mudou = !!(data as { mudou?: boolean })?.mudou
  if (mudou) await registrarAuditoria('editar', 'conta a pagar', Number(input.tituloId), 'dados de pagamento (banco, forma, código ou Pix)')
  atualizar()
  revalidatePath(`/financeiro/contas-pagar/${input.tituloId}`)
  return { ok: true, mudou }
}

/** Banco padrão da loja (contas novas já nascem com ele). null limpa. */
export async function salvarContaPadraoFinanceiro(contaId: number | null): Promise<{ ok: true } | Erro> {
  const __d = viaDesktop('financeiro#salvarContaPadraoFinanceiro', salvarContaPadraoFinanceiro, [contaId]); if (__d) return __d as never
  const __g = await guardaModulo('financeiro#salvarContaPadraoFinanceiro'); if (__g) return __g as never
  await exigirFinancasAcao()
  const ctx = await contexto(PERM.contasCorrentes)
  if ('error' in ctx) return ctx
  const { error } = await createServiceClient().rpc('fin_conta_padrao_salvar', { p_loja: ctx.lojaId, p_conta: contaId ? Number(contaId) : null, p_user: ctx.userId, p_user_nome: ctx.nome })
  if (error) return { error: semMigration(error) ? 'Ainda não ativado nesta instalação (migration 488).' : msgErro(error) }
  await registrarAuditoria('editar', 'configuração do financeiro', ctx.lojaId, `banco padrão ${contaId ?? 'nenhum'}`)
  atualizar()
  return { ok: true }
}

export async function cancelarTituloPagar(id: number, motivo: string): Promise<{ ok: true } | Erro> {
  const __d = viaDesktop('financeiro#cancelarTituloPagar', cancelarTituloPagar, [id, motivo]); if (__d) return __d as never
  const __g = await guardaModulo('financeiro#cancelarTituloPagar'); if (__g) return __g as never
  await exigirFinancasAcao()
  const ctx = await contexto(PERM.contasPagar)
  if ('error' in ctx) return ctx
  if (texto(motivo).length < 3) return { error: 'Informe o motivo do cancelamento.' }
  const { data, error } = await createServiceClient().rpc('fin_titulo_pagar_cancelar', {
    p_loja: ctx.lojaId, p_id: Number(id), p_motivo: texto(motivo), p_user: ctx.userId, p_user_nome: ctx.nome,
  })
  if (error) return { error: msgErro(error) }
  if (!(data as { duplicado?: boolean })?.duplicado) await registrarAuditoria('cancelar', 'conta a pagar', id, texto(motivo))
  atualizar()
  return { ok: true }
}

// ---------------------------------------------------------------------------------------------------- pagamentos
export type PagamentoInput = {
  tituloId: number; contaId: number; dataPagamento: string; valorPrincipal?: number | string | null
  juros?: number | string; desconto?: number | string; forma?: string; observacao?: string; chave: string
}

/** Um pagamento (corpo comum da ação avulsa e do lote). Quem chama já conferiu loja e permissão `Contas a pagar - Pagar`. */
async function pagarUm(ctx: Ctx, input: PagamentoInput): Promise<{ ok: true; status: string; restante: number } | Erro> {
  if (!input.chave) return { error: 'Recarregue a tela e tente de novo.' }
  if (!Number(input.contaId)) return { error: 'Escolha a conta corrente do pagamento.' }
  const sem = await exigeVerSalariosDaConta(ctx.lojaId, input.tituloId)
  if (sem) return sem
  const vazio = input.valorPrincipal === null || input.valorPrincipal === undefined || input.valorPrincipal === ''
  const principal = vazio ? null : num(input.valorPrincipal)
  const juros = num(input.juros === undefined || input.juros === '' ? 0 : input.juros)
  const desconto = num(input.desconto === undefined || input.desconto === '' ? 0 : input.desconto)
  // Confere as contas antes de ir ao banco (o banco confere de novo, com a trava): mensagem rápida e igual.
  if (Number.isNaN(juros) || Number.isNaN(desconto) || (principal !== null && Number.isNaN(principal))) return { error: 'Valor inválido.' }
  if (juros < 0 || desconto < 0) return { error: 'Juros e desconto não podem ser negativos.' }
  // Com valor informado, confere as contas (o saldo do título só o banco sabe, com a trava). "Quitar tudo" (vazio) vai direto: o banco
  // calcula o principal pelo saldo real e confere desconto, juros e saída.
  if (principal !== null) {
    const pre = calcularPagamento({ restanteCent: Number.MAX_SAFE_INTEGER, principalCent: Math.round(principal * 100), jurosCent: Math.round(juros * 100), descontoCent: Math.round(desconto * 100) })
    if (!pre.ok && !/passa do que falta/.test(pre.erro)) return { error: pre.erro }
  }
  const { data, error } = await createServiceClient().rpc('fin_pagamento_registrar', {
    p_loja: ctx.lojaId, p_titulo: Number(input.tituloId), p_user: ctx.userId, p_user_nome: ctx.nome, p_chave: input.chave,
    p_dados: {
      conta_id: Number(input.contaId), data_pagamento: dataISO(input.dataPagamento) || null, valor_principal: principal,
      juros, desconto, forma: texto(input.forma, 40), observacao: texto(input.observacao, 300),
    },
  })
  if (error) return { error: msgErro(error) }
  const r = data as { id: number; duplicado: boolean; status: string; restante: number }
  if (!r.duplicado) await registrarAuditoria('concluir', 'pagamento de conta a pagar', r.id, `Título ${input.tituloId}`)
  return { ok: true, status: r.status, restante: Number(r.restante) }
}

export async function registrarPagamentoTitulo(input: PagamentoInput): Promise<{ ok: true; status: string; restante: number } | Erro> {
  const __d = viaDesktop('financeiro#registrarPagamentoTitulo', registrarPagamentoTitulo, [input]); if (__d) return __d as never
  const __g = await guardaModulo('financeiro#registrarPagamentoTitulo'); if (__g) return __g as never
  await exigirFinancasAcao()
  const ctx = await contexto(PERM.pagar)
  if ('error' in ctx) return ctx
  const r = await pagarUm(ctx, input)
  atualizar()
  return r
}

export type ResultadoLoteAcao = {
  /** ids feitos, na ordem */
  feitas: number[]; falhou: { id: number; numero: number | null; mensagem: string } | null; naoTentadas: number[]; resumo: string
}
const TETO_LOTE = 50

async function numerosDasContas(lojaId: number, ids: number[]): Promise<Map<number, number>> {
  const { data } = await createServiceClient().from('fin_titulos_pagar').select('id, numero').eq('loja_id', lojaId).in('id', ids)
  return new Map(((data ?? []) as { id: number; numero: number }[]).map((x) => [Number(x.id), Number(x.numero)]))
}
function resultadoDoLote(verbo: string, r: Awaited<ReturnType<typeof executarEmLote<unknown>>>, numeros: Map<number, number>): ResultadoLoteAcao {
  return {
    feitas: r.feitas.map((f) => f.id), naoTentadas: r.naoTentadas, resumo: resumoLote(verbo, r, numeros),
    falhou: r.falhou ? { id: r.falhou.id, numero: numeros.get(r.falhou.id) ?? null, mensagem: r.falhou.mensagem } : null,
  }
}

export type PagamentoLoteInput = { ids: number[]; contaId: number; dataPagamento: string; forma?: string; chave: string }

/**
 * Paga VÁRIAS contas de uma vez: mesma conta corrente e mesma data, cada uma quita o que falta e vira um fin_pagamentos normal (extrato igual).
 * UMA POR VEZ, na ordem, e PARA no primeiro erro: quem já foi paga fica paga e a resposta diz quais foram e qual falhou.
 * A chave de cada pagamento é `<chave do lote>:<id>`: reenviar o mesmo lote não paga duas vezes.
 */
export async function pagarContasEmLote(input: PagamentoLoteInput): Promise<{ ok: true; lote: ResultadoLoteAcao } | Erro> {
  const __d = viaDesktop('financeiro#pagarContasEmLote', pagarContasEmLote, [input]); if (__d) return __d as never
  const __g = await guardaModulo('financeiro#pagarContasEmLote'); if (__g) return __g as never
  await exigirFinancasAcao()
  const ctx = await contexto(PERM.pagar)
  if ('error' in ctx) return ctx
  const ids = [...new Set((Array.isArray(input.ids) ? input.ids : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))]
  if (ids.length === 0) return { error: 'Marque pelo menos uma conta.' }
  if (ids.length > TETO_LOTE) return { error: `No máximo ${TETO_LOTE} contas por vez.` }
  if (!input.chave) return { error: 'Recarregue a tela e tente de novo.' }
  if (!Number(input.contaId)) return { error: 'Escolha a conta corrente do pagamento.' }
  if (!dataISO(input.dataPagamento)) return { error: 'Informe a data do pagamento.' }
  const numeros = await numerosDasContas(ctx.lojaId, ids)
  const r = await executarEmLote(ids, (id) => pagarUm(ctx, {
    tituloId: id, contaId: input.contaId, dataPagamento: input.dataPagamento, forma: input.forma, chave: `${input.chave}:${id}`,
  }))
  atualizar()
  return { ok: true, lote: resultadoDoLote('paga', r, numeros) }
}

export async function estornarPagamentoTitulo(pagamentoId: number, motivo: string): Promise<{ ok: true } | Erro> {
  const __d = viaDesktop('financeiro#estornarPagamentoTitulo', estornarPagamentoTitulo, [pagamentoId, motivo]); if (__d) return __d as never
  const __g = await guardaModulo('financeiro#estornarPagamentoTitulo'); if (__g) return __g as never
  await exigirFinancasAcao()
  const ctx = await contexto(PERM.pagar)
  if ('error' in ctx) return ctx
  if (texto(motivo).length < 3) return { error: 'Informe o motivo do estorno.' }
  const sem = await exigeVerSalariosDoPagamento(ctx.lojaId, pagamentoId)
  if (sem) return sem
  const { data, error } = await createServiceClient().rpc('fin_pagamento_estornar', {
    p_loja: ctx.lojaId, p_pagamento: Number(pagamentoId), p_motivo: texto(motivo), p_user: ctx.userId, p_user_nome: ctx.nome,
  })
  if (error) return { error: msgErro(error) }
  if (!(data as { duplicado?: boolean })?.duplicado) await registrarAuditoria('reverter', 'pagamento de conta a pagar', pagamentoId, texto(motivo))
  atualizar()
  return { ok: true }
}

// ------------------------------------------------------------------------ conta a pagar gerada pela nota (migration 340)
/** "Gerar agora" na tela da nota (só desenvolvedor). Desde a 360 é geração À MÃO (decisão humana explícita): vale mesmo com
 *  a chave lojas.fin_cp_da_nota_ativo desligada. Sem a 360 aplicada, cai na função da 340 (que respeita a chave).
 *  Idempotente: parcela que já tem conta não é gerada de novo. */
export async function gerarContasPagarDaNota(notaId: number): Promise<{ ok: true; gerados: number; jaExistiam: number; motivo: string | null } | Erro> {
  const __d = viaDesktop('financeiro#gerarContasPagarDaNota', gerarContasPagarDaNota, [notaId]); if (__d) return __d as never
  const __g = await guardaModulo('financeiro#gerarContasPagarDaNota'); if (__g) return __g as never
  await exigirFinancasAcao()
  const ctx = await contexto(PERM.contasPagar)
  if ('error' in ctx) return ctx
  const db = createServiceClient()
  const args = { p_loja: ctx.lojaId, p_nota: Number(notaId), p_user: ctx.userId, p_user_nome: ctx.nome }
  let { data, error } = await db.rpc('fin_titulos_da_nota_gerar_manual', args)
  if (error && semMigration(error)) ({ data, error } = await db.rpc('fin_titulos_da_nota_gerar', args))
  if (error) return { error: msgErro(error) }
  const r = data as { gerados: number; ja_existiam: number; motivo?: string | null }
  if (r.gerados > 0) await registrarAuditoria('criar', 'conta a pagar', null, `${r.gerados} parcela(s) da nota ${notaId}`)
  atualizar()
  revalidatePath(`/nota-fiscal/${notaId}`)
  return { ok: true, gerados: Number(r.gerados) || 0, jaExistiam: Number(r.ja_existiam) || 0, motivo: r.motivo ?? null }
}

// ------------------------------------------------------------- decisões do dono de 05/11 (migration 360)
const SEM_360 = 'Recurso ainda não ativado nesta instalação (migration 360).'

/** Mapa família → categoria financeira da loja atual (null desliga). A conta da nota leva a categoria da família de maior valor. */
export async function salvarFamiliaCategoria(codigoFamilia: number, categoriaId: number | null): Promise<{ ok: true; mudou: boolean } | Erro> {
  const __d = viaDesktop('financeiro#salvarFamiliaCategoria', salvarFamiliaCategoria, [codigoFamilia, categoriaId]); if (__d) return __d as never
  const __g = await guardaModulo('financeiro#salvarFamiliaCategoria'); if (__g) return __g as never
  await exigirFinancasAcao()
  const ctx = await contexto(PERM.categorias)
  if ('error' in ctx) return ctx
  if (!Number.isFinite(Number(codigoFamilia))) return { error: 'Família inválida.' }
  const { data, error } = await createServiceClient().rpc('fin_familia_categoria_salvar', {
    p_loja: ctx.lojaId, p_codigo_familia: Number(codigoFamilia), p_categoria: categoriaId ? Number(categoriaId) : null, p_user: ctx.userId, p_user_nome: ctx.nome,
  })
  if (error) return { error: semMigration(error) ? SEM_360 : msgErro(error) }
  const mudou = !!(data as { mudou?: boolean })?.mudou
  if (mudou) await registrarAuditoria('editar', 'categoria por família', Number(codigoFamilia), categoriaId ? `categoria ${categoriaId}` : 'sem categoria')
  atualizar()
  return { ok: true, mudou }
}

export type ResultadoGerarNota = { notaId: number; ok: boolean; gerados: number; mensagem: string | null }
const TETO_GERAR = 50

/** "Gerar contas desta nota" / "Gerar das selecionadas" (tela só dev "Notas sem conta a pagar", todas as lojas próprias). Geração
 *  À MÃO: vale com a chave da loja desligada. Cada nota numa transação; uma nota que falha não para as outras.
 *  Quem não é desenvolvedor só gera notas da LOJA ATUAL (nota de outra loja é recusada, nota a nota, mesmo que ele tenha permissão lá);
 *  o desenvolvedor segue podendo gerar de qualquer loja própria. */
export async function gerarContasNotasSemConta(notaIds: number[]): Promise<{ ok: true; resultados: ResultadoGerarNota[] } | Erro> {
  const __d = viaDesktop('financeiro#gerarContasNotasSemConta', gerarContasNotasSemConta, [notaIds]); if (__d) return __d as never
  const __g = await guardaModulo('financeiro#gerarContasNotasSemConta'); if (__g) return __g as never
  await exigirFinancasAcao()
  const sel = selecaoParaGerar(Array.isArray(notaIds) ? notaIds : [], TETO_GERAR)
  if (sel.erro) return { error: sel.erro }
  const db = createServiceClient()
  const { data: notas, error: en } = await db.from('notas_fiscais').select('id, loja_id').in('id', sel.ids)
  if (en) return { error: msgErro(en) }
  const lojaDa = new Map(((notas ?? []) as { id: number; loja_id: number }[]).map((x) => [Number(x.id), Number(x.loja_id)]))
  const p = await getProfile()
  const dev = await ehDesenvolvedor()
  const lojaAtual = dev ? null : await getCurrentLojaId()
  const podeNaLoja = new Map<number, string | null>()
  const resultados: ResultadoGerarNota[] = []
  for (const id of sel.ids) {
    const loja = lojaDa.get(id)
    if (!loja) { resultados.push({ notaId: id, ok: false, gerados: 0, mensagem: 'Nota não encontrada.' }); continue }
    if (!dev && loja !== lojaAtual) { resultados.push({ notaId: id, ok: false, gerados: 0, mensagem: 'Esta nota é de outra loja. Troque de loja para gerar as contas dela.' }); continue }
    if (!podeNaLoja.has(loja)) {
      const proprio = (await modoDaLoja(loja)) === 'proprio'
      podeNaLoja.set(loja, !proprio ? 'O financeiro do Norte só existe na loja de estoque próprio.' : (await requirePermissao(loja, PERM.contasPagar)) ? null : 'Sem permissão nesta loja.')
    }
    const bloqueio = podeNaLoja.get(loja)
    if (bloqueio) { resultados.push({ notaId: id, ok: false, gerados: 0, mensagem: bloqueio }); continue }
    const { data, error } = await db.rpc('fin_titulos_da_nota_gerar_manual', { p_loja: loja, p_nota: id, p_user: p.id, p_user_nome: p.name })
    if (error) {
      if (semMigration(error)) return { error: SEM_360 }
      resultados.push({ notaId: id, ok: false, gerados: 0, mensagem: msgErro(error) })
      continue
    }
    const r = data as { gerados: number; motivo?: string | null }
    const gerados = Number(r.gerados) || 0
    if (gerados > 0) await registrarAuditoria('criar', 'conta a pagar', null, `${gerados} parcela(s) da nota ${id} (à mão, loja ${loja})`)
    resultados.push({ notaId: id, ok: true, gerados, mensagem: gerados ? null : r.motivo ?? 'Nada a gerar: as parcelas já têm conta.' })
    revalidatePath(`/nota-fiscal/${id}`)
  }
  atualizar()
  return { ok: true, resultados }
}

/** Parcela paga em nota desfeita: o gerente decide. 'estornar' estorna os pagamentos (estorno de baixa de sempre) e cancela a conta;
 *  'manter' só registra a decisão. Motivo obrigatório. */
export async function decidirNotaDesfeita(tituloId: number, acao: 'estornar' | 'manter', motivo: string): Promise<{ ok: true; status: string } | Erro> {
  const __d = viaDesktop('financeiro#decidirNotaDesfeita', decidirNotaDesfeita, [tituloId, acao, motivo]); if (__d) return __d as never
  const __g = await guardaModulo('financeiro#decidirNotaDesfeita'); if (__g) return __g as never
  await exigirFinancasAcao()
  const ctx = await contexto(PERM.decidirNotaDesfeita)
  if ('error' in ctx) return ctx
  if (acao !== 'estornar' && acao !== 'manter') return { error: 'Decisão inválida.' }
  if (texto(motivo).length < 3) return { error: 'Informe o motivo da decisão.' }
  const { data, error } = await createServiceClient().rpc('fin_nota_desfeita_decidir', {
    p_loja: ctx.lojaId, p_titulo: Number(tituloId), p_acao: acao, p_motivo: texto(motivo), p_user: ctx.userId, p_user_nome: ctx.nome,
  })
  if (error) return { error: semMigration(error) ? SEM_360 : msgErro(error) }
  const r = data as { status: string; duplicado?: boolean }
  if (!r.duplicado) await registrarAuditoria(acao === 'estornar' ? 'reverter' : 'editar', 'conta a pagar de nota desfeita', Number(tituloId),
    `${acao === 'estornar' ? 'Estornou o pagamento' : 'Manteve a conta'}: ${texto(motivo)}`)
  atualizar()
  return { ok: true, status: r.status }
}

// ------------------------------------------------- Fase 4 passo 2 (migration 370): aprovação, recorrentes, avulso e transferência
const SEM_370 = 'Recurso ainda não ativado nesta instalação (migration 370).'
const erro370 = (e: { message?: string; code?: string } | null | undefined) => (semMigration(e) ? SEM_370 : msgErro(e))
const real = (cent: number) => (cent / 100).toFixed(2)

export type ConfigInput = { ativa: boolean; ate: number | string; altoAcima: number | string; autorPodeAprovar: boolean; recorrentesDias: number | string }

/** Liga/desliga a aprovação e define as faixas (padrão do dono: desligada, R$ 1.000 / R$ 5.000, autor pode aprovar, 45 dias). */
export async function salvarConfigFinanceiro(input: ConfigInput): Promise<{ ok: true } | Erro> {
  const __d = viaDesktop('financeiro#salvarConfigFinanceiro', salvarConfigFinanceiro, [input]); if (__d) return __d as never
  const __g = await guardaModulo('financeiro#salvarConfigFinanceiro'); if (__g) return __g as never
  await exigirFinancasAcao()
  const ctx = await contexto(PERM.configurarAprovacao)
  if ('error' in ctx) return ctx
  const ateCent = paraCentavos(input.ate as number | string)
  const altoCent = paraCentavos(input.altoAcima as number | string)
  const dias = Number(input.recorrentesDias)
  const cfg = { ativa: !!input.ativa, ateCent, altoAcimaCent: altoCent, autorPodeAprovar: !!input.autorPodeAprovar, recorrentesDias: dias }
  const invalido = validarConfig(cfg)
  if (invalido) return { error: invalido }
  const { error } = await createServiceClient().rpc('fin_config_salvar', {
    p_loja: ctx.lojaId, p_user: ctx.userId, p_user_nome: ctx.nome,
    p_dados: { aprovacao_ativa: cfg.ativa, aprovacao_ate: real(ateCent), aprovacao_alto_acima: real(altoCent),
      aprovacao_autor_pode_aprovar: cfg.autorPodeAprovar, recorrentes_dias: dias },
  })
  if (error) return { error: erro370(error) }
  await registrarAuditoria('editar', 'configuração do financeiro', ctx.lojaId,
    `aprovação ${cfg.ativa ? 'ligada' : 'desligada'}; até ${real(ateCent)}; admin acima de ${real(altoCent)}; ${dias} dias de recorrentes`)
  atualizar()
  return { ok: true }
}

type CtxAprovacao = { lojaId: number; nivel: 1 | 2; userId: string; nome: string }

/** Um aprovar/reprovar (corpo comum da ação avulsa e do lote). Quem chama já conferiu loja e nível. */
async function decidirUm(c: CtxAprovacao, tituloId: number, acao: 'aprovar' | 'reprovar', motivo: string): Promise<{ ok: true; aprovacao: string } | Erro> {
  if (acao !== 'aprovar' && acao !== 'reprovar') return { error: 'Decisão inválida.' }
  if (acao === 'reprovar' && texto(motivo).length < 3) return { error: 'Informe o motivo da reprovação.' }
  const sem = await exigeVerSalariosDaConta(c.lojaId, tituloId)
  if (sem) return sem
  const { data, error } = await createServiceClient().rpc('fin_titulo_aprovacao_decidir', {
    p_loja: c.lojaId, p_id: Number(tituloId), p_acao: acao, p_nivel_usuario: c.nivel, p_motivo: texto(motivo) || null, p_user: c.userId, p_user_nome: c.nome,
  })
  if (error) return { error: erro370(error) }
  const r = data as { aprovacao: string; duplicado?: boolean }
  if (!r.duplicado) await registrarAuditoria('editar', 'aprovação de conta a pagar', Number(tituloId),
    acao === 'reprovar' ? `Reprovou: ${texto(motivo)}` : `Aprovou (nível ${c.nivel})`)
  revalidatePath(`/financeiro/contas-pagar/${tituloId}`)
  return { ok: true, aprovacao: r.aprovacao }
}

async function contextoAprovacao(): Promise<CtxAprovacao | Erro> {
  const lojaId = await getCurrentLojaId()
  if ((await modoDaLoja(lojaId)) !== 'proprio') return { error: 'O financeiro do Norte só existe na loja de estoque próprio.' }
  const nivel = await nivelAprovacaoUsuario(lojaId)
  if (nivel < 1) return { error: 'Sem permissão' }
  const p = await getProfile()
  return { lojaId, nivel: nivel as 1 | 2, userId: p.id, nome: p.name }
}

/** Aprovar ou reprovar uma conta a pagar. O nível vem das permissões (gerente = 1, alto valor = 2); o banco confere a faixa. */
export async function decidirAprovacaoTitulo(tituloId: number, acao: 'aprovar' | 'reprovar', motivo: string): Promise<{ ok: true; aprovacao: string } | Erro> {
  const __d = viaDesktop('financeiro#decidirAprovacaoTitulo', decidirAprovacaoTitulo, [tituloId, acao, motivo]); if (__d) return __d as never
  const __g = await guardaModulo('financeiro#decidirAprovacaoTitulo'); if (__g) return __g as never
  await exigirFinancasAcao()
  const c = await contextoAprovacao()
  if ('error' in c) return c
  const r = await decidirUm(c, tituloId, acao, motivo)
  atualizar()
  return r
}

/** Aprova VÁRIAS contas (a lista marcada), uma por vez e respeitando o nível de quem aprova; para no primeiro erro (a faixa é conferida no banco). */
export async function aprovarContasEmLote(ids: number[]): Promise<{ ok: true; lote: ResultadoLoteAcao } | Erro> {
  const __d = viaDesktop('financeiro#aprovarContasEmLote', aprovarContasEmLote, [ids]); if (__d) return __d as never
  const __g = await guardaModulo('financeiro#aprovarContasEmLote'); if (__g) return __g as never
  await exigirFinancasAcao()
  const c = await contextoAprovacao()
  if ('error' in c) return c
  const lista = [...new Set((Array.isArray(ids) ? ids : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))]
  if (lista.length === 0) return { error: 'Marque pelo menos uma conta.' }
  if (lista.length > TETO_LOTE) return { error: `No máximo ${TETO_LOTE} contas por vez.` }
  const numeros = await numerosDasContas(c.lojaId, lista)
  const r = await executarEmLote(lista, (id) => decidirUm(c, id, 'aprovar', ''))
  atualizar()
  return { ok: true, lote: resultadoDoLote('aprovada', r, numeros) }
}

/** Conta de recorrente com valor estimado: grava o valor de verdade (só depois disso ela pode ser paga). */
export async function confirmarValorTitulo(tituloId: number, valor: number | string): Promise<{ ok: true } | Erro> {
  const __d = viaDesktop('financeiro#confirmarValorTitulo', confirmarValorTitulo, [tituloId, valor]); if (__d) return __d as never
  const __g = await guardaModulo('financeiro#confirmarValorTitulo'); if (__g) return __g as never
  await exigirFinancasAcao()
  const ctx = await contexto(PERM.contasPagar)
  if ('error' in ctx) return ctx
  const c = paraCentavos(valor)
  if (!(c > 0)) return { error: 'Informe um valor maior que zero.' }
  const sem = await exigeVerSalariosDaConta(ctx.lojaId, tituloId)
  if (sem) return sem
  const { data, error } = await createServiceClient().rpc('fin_titulo_valor_confirmar', {
    p_loja: ctx.lojaId, p_id: Number(tituloId), p_valor: real(c), p_user: ctx.userId, p_user_nome: ctx.nome,
  })
  if (error) return { error: erro370(error) }
  if (!(data as { duplicado?: boolean })?.duplicado) await registrarAuditoria('editar', 'conta a pagar', Number(tituloId), `valor confirmado ${real(c)}`)
  atualizar()
  revalidatePath(`/financeiro/contas-pagar/${tituloId}`)
  return { ok: true }
}

export type RecorrenteInput = {
  id?: number | null; descricao: string; fornecedorId: number; categoriaId?: number | null; documento?: string; valor: number | string
  valorEstimado: boolean; periodicidade: Periodicidade; dia: number; inicio: string; fim?: string | null; ativa?: boolean; observacao?: string
}

export async function salvarRecorrente(input: RecorrenteInput): Promise<{ ok: true; id: number } | Erro> {
  const __d = viaDesktop('financeiro#salvarRecorrente', salvarRecorrente, [input]); if (__d) return __d as never
  const __g = await guardaModulo('financeiro#salvarRecorrente'); if (__g) return __g as never
  await exigirFinancasAcao()
  const ctx = await contexto(PERM.recorrentes)
  if ('error' in ctx) return ctx
  const c = paraCentavos(input.valor)
  const fim = dataISO(input.fim) || null
  const invalido = validarRecorrente({ descricao: texto(input.descricao, 120), fornecedorId: Number(input.fornecedorId), valorCent: c,
    periodicidade: input.periodicidade, dia: Number(input.dia), inicio: dataISO(input.inicio), fim })
  if (invalido) return { error: invalido }
  const { data, error } = await createServiceClient().rpc('fin_recorrente_salvar', {
    p_loja: ctx.lojaId, p_id: input.id ?? null, p_user: ctx.userId, p_user_nome: ctx.nome,
    p_dados: { descricao: texto(input.descricao, 120), fornecedor_id: Number(input.fornecedorId), categoria_id: input.categoriaId ?? null,
      documento: texto(input.documento, 60), valor: real(c), valor_estimado: !!input.valorEstimado, periodicidade: input.periodicidade,
      dia: Number(input.dia), data_inicio: dataISO(input.inicio), data_fim: fim, ativa: input.ativa ?? true, observacao: texto(input.observacao, 300) },
  })
  if (error) return { error: erro370(error) }
  const r = data as { id: number; criada: boolean }
  await registrarAuditoria(r.criada ? 'criar' : 'editar', 'conta recorrente', r.id, texto(input.descricao, 120))
  atualizar()
  return { ok: true, id: r.id }
}

/** "Gerar agora" (a mesma função do cron diário, só na loja atual; idempotente). */
export async function gerarRecorrentesAgora(): Promise<{ ok: true; gerados: number; falhas: number } | Erro> {
  const __d = viaDesktop('financeiro#gerarRecorrentesAgora', gerarRecorrentesAgora, []); if (__d) return __d as never
  const __g = await guardaModulo('financeiro#gerarRecorrentesAgora'); if (__g) return __g as never
  await exigirFinancasAcao()
  const ctx = await contexto(PERM.recorrentes)
  if ('error' in ctx) return ctx
  const { data, error } = await createServiceClient().rpc('fin_recorrentes_gerar', { p_loja: ctx.lojaId })
  if (error) return { error: erro370(error) }
  const l = ((data as { lojas?: { gerados: number; falhas: number }[] })?.lojas ?? [])[0]
  const gerados = Number(l?.gerados ?? 0)
  if (gerados > 0) await registrarAuditoria('criar', 'conta a pagar', null, `${gerados} conta(s) de recorrentes`)
  atualizar()
  return { ok: true, gerados, falhas: Number(l?.falhas ?? 0) }
}

export type AvulsoInput = { contaId: number; data: string; tipo: 'entrada' | 'saida'; valor: number | string; descricao: string; categoriaId: number | null; chave: string }

export async function registrarLancamentoAvulso(input: AvulsoInput): Promise<{ ok: true; id: number } | Erro> {
  const __d = viaDesktop('financeiro#registrarLancamentoAvulso', registrarLancamentoAvulso, [input]); if (__d) return __d as never
  const __g = await guardaModulo('financeiro#registrarLancamentoAvulso'); if (__g) return __g as never
  await exigirFinancasAcao()
  const ctx = await contexto(PERM.lancamentos)
  if ('error' in ctx) return ctx
  if (!input.chave) return { error: 'Recarregue a tela e tente de novo.' }
  const c = paraCentavos(input.valor)
  if (!(c > 0)) return { error: 'Informe um valor maior que zero.' }
  if (!input.categoriaId) return { error: 'Escolha a categoria (entra na DRE).' }
  const { data, error } = await createServiceClient().rpc('fin_lancamento_avulso_registrar', {
    p_loja: ctx.lojaId, p_user: ctx.userId, p_user_nome: ctx.nome, p_chave: input.chave,
    p_dados: { conta_id: Number(input.contaId), data: dataISO(input.data) || null, tipo: input.tipo, valor: real(c),
      descricao: texto(input.descricao, 300), categoria_id: Number(input.categoriaId) },
  })
  if (error) return { error: erro370(error) }
  const r = data as { id: number; duplicado: boolean }
  if (!r.duplicado) await registrarAuditoria('criar', 'lançamento avulso', r.id, `${input.tipo} ${real(c)}: ${texto(input.descricao, 80)}`)
  atualizar()
  return { ok: true, id: r.id }
}

export async function estornarLancamentoAvulso(id: number, motivo: string): Promise<{ ok: true } | Erro> {
  const __d = viaDesktop('financeiro#estornarLancamentoAvulso', estornarLancamentoAvulso, [id, motivo]); if (__d) return __d as never
  const __g = await guardaModulo('financeiro#estornarLancamentoAvulso'); if (__g) return __g as never
  await exigirFinancasAcao()
  const ctx = await contexto(PERM.lancamentos)
  if ('error' in ctx) return ctx
  if (texto(motivo).length < 3) return { error: 'Informe o motivo do estorno.' }
  const { data, error } = await createServiceClient().rpc('fin_lancamento_avulso_estornar', {
    p_loja: ctx.lojaId, p_lancamento: Number(id), p_motivo: texto(motivo), p_user: ctx.userId, p_user_nome: ctx.nome,
  })
  if (error) return { error: erro370(error) }
  if (!(data as { duplicado?: boolean })?.duplicado) await registrarAuditoria('reverter', 'lançamento avulso', Number(id), texto(motivo))
  atualizar()
  return { ok: true }
}

export type TransferenciaInput = { origemId: number; destinoId: number; data: string; valor: number | string; descricao?: string; chave: string; hoje: string }

export async function registrarTransferencia(input: TransferenciaInput): Promise<{ ok: true; id: number } | Erro> {
  const __d = viaDesktop('financeiro#registrarTransferencia', registrarTransferencia, [input]); if (__d) return __d as never
  const __g = await guardaModulo('financeiro#registrarTransferencia'); if (__g) return __g as never
  await exigirFinancasAcao()
  const ctx = await contexto(PERM.lancamentos)
  if ('error' in ctx) return ctx
  if (!input.chave) return { error: 'Recarregue a tela e tente de novo.' }
  const c = paraCentavos(input.valor)
  const invalido = validarTransferencia({ origemId: Number(input.origemId), destinoId: Number(input.destinoId), valorCent: c,
    data: dataISO(input.data), hoje: dataISO(input.hoje) || dataISO(input.data) })
  if (invalido) return { error: invalido }
  const { data, error } = await createServiceClient().rpc('fin_transferencia_registrar', {
    p_loja: ctx.lojaId, p_user: ctx.userId, p_user_nome: ctx.nome, p_chave: input.chave,
    p_dados: { conta_origem_id: Number(input.origemId), conta_destino_id: Number(input.destinoId), data: dataISO(input.data), valor: real(c),
      descricao: texto(input.descricao, 200) },
  })
  if (error) return { error: erro370(error) }
  const r = data as { id: number; duplicado: boolean }
  if (!r.duplicado) await registrarAuditoria('criar', 'transferência entre contas', r.id, real(c))
  atualizar()
  return { ok: true, id: r.id }
}

export async function estornarTransferencia(id: number, motivo: string): Promise<{ ok: true } | Erro> {
  const __d = viaDesktop('financeiro#estornarTransferencia', estornarTransferencia, [id, motivo]); if (__d) return __d as never
  const __g = await guardaModulo('financeiro#estornarTransferencia'); if (__g) return __g as never
  await exigirFinancasAcao()
  const ctx = await contexto(PERM.lancamentos)
  if ('error' in ctx) return ctx
  if (texto(motivo).length < 3) return { error: 'Informe o motivo do estorno.' }
  const { data, error } = await createServiceClient().rpc('fin_transferencia_estornar', {
    p_loja: ctx.lojaId, p_id: Number(id), p_motivo: texto(motivo), p_user: ctx.userId, p_user_nome: ctx.nome,
  })
  if (error) return { error: erro370(error) }
  if (!(data as { duplicado?: boolean })?.duplicado) await registrarAuditoria('reverter', 'transferência entre contas', Number(id), texto(motivo))
  atualizar()
  return { ok: true }
}
