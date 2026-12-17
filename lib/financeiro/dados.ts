import { notFound } from 'next/navigation'
import { getCurrentLojaId, requirePermissao } from '@/lib/auth'
import { createServiceClient } from '@/lib/supabase/server'
import { modoDaLoja } from '@/lib/estoque/ledger'
import { ehDesenvolvedor, exigirFinancas } from '@/lib/recursos-dev'
import * as q from './consultas'
import * as rc from './receber-consultas'
import * as rl from './relatorios-consultas'
import * as fc from './funcionarios-consultas'
import * as cp from './contas-pagar-consultas'
import * as hj from './hoje-consultas'

// Leitura do financeiro (migrations 285/286) para as telas. Sempre pelo servidor, com o service role, DEPOIS de checar:
// desenvolvedor, loja de estoque próprio e permissão. Nenhum cliente acessa as tabelas fin_* direto.

export const PERM = {
  contasPagar: 'Financeiro - Contas a pagar',
  pagar: 'Financeiro - Contas a pagar - Pagar',
  contasCorrentes: 'Financeiro - Contas correntes',
  categorias: 'Financeiro - Categorias',
  // 360: parcela paga em nota desfeita (cargo Gerente; Admin/AdminLoja já têm tudo)
  decidirNotaDesfeita: 'Financeiro - Decidir nota desfeita',
  // 370/371: aprovação (Gerente até a faixa dele; alto valor e configurar só Admin/AdminLoja), recorrentes (Gerente),
  // lançamento avulso e transferência (só Admin/AdminLoja, mexem em dinheiro como o Pagar)
  aprovar: 'Financeiro - Aprovar pagamento',
  aprovarAlto: 'Financeiro - Aprovar pagamento alto valor',
  configurarAprovacao: 'Financeiro - Configurar aprovacao',
  recorrentes: 'Financeiro - Contas recorrentes',
  lancamentos: 'Financeiro - Lancamentos e transferencias',
  // 380: contas a receber das vendas do Norte Vendas (ver e configurar / dar baixa)
  contasReceber: 'Financeiro - Contas a receber',
  receber: 'Financeiro - Contas a receber - Receber',
  // 486 (Novo Finanças): cadastro de funcionários e a permissão de ver salários (sem ela o valor é mascarado NO SERVIDOR)
  funcionarios: 'Financeiro - Funcionarios',
  verSalarios: 'Financeiro - Ver salarios',
} as const

/** Porta de entrada de toda página do financeiro: 404 para quem não é dev e a loja não tem o novo Finanças, loja não-própria ou sem permissão. */
export async function acessoFinanceiro(permissao: string): Promise<{ lojaId: number; podePagar: boolean }> {
  await exigirFinancas()
  const lojaId = await getCurrentLojaId()
  if ((await modoDaLoja(lojaId)) !== 'proprio') notFound()
  if (!(await requirePermissao(lojaId, permissao))) notFound()
  const podePagar = permissao === PERM.contasPagar ? await requirePermissao(lojaId, PERM.pagar)
    : permissao === PERM.contasReceber ? await requirePermissao(lojaId, PERM.receber) : false
  return { lojaId, podePagar }
}

// Atalhos com o cliente de serviço (use depois de acessoFinanceiro). Tipos e regras de erro vivem em consultas.ts (testado com cliente falso).
export type {
  ContaCorrente, Categoria, Titulo, TotaisTitulos, LinhaExtrato, PagamentoTitulo, TituloNota, FamiliaCategoria,
  NotaSemConta, PendenciaNotaDesfeita, ParcelaPrevista, TituloAprovacao, Recorrente, LancamentoAvulso, Transferencia,
} from './consultas'
export { semMigration } from './consultas'

export const listarContas = (lojaId: number) => q.listarContas(createServiceClient(), lojaId)
export const listarCategorias = (lojaId: number) => q.listarCategorias(createServiceClient(), lojaId)
export const listarCategoriasContabeis = (lojaId: number) => q.listarCategoriasContabeis(createServiceClient(), lojaId)
export const listarFornecedores = (lojaId: number) => q.listarFornecedores(createServiceClient(), lojaId)
// Contas a pagar e extrato (488): SEMPRE mascarados. `podeVerSalarios` não tem valor padrão de propósito (veja `podeVerSalarios(lojaId)` abaixo):
// sem a permissão "Financeiro - Ver salarios", conta de funcionário sai com valor null do servidor. As leituras cruas (consultas.ts) não são exportadas aqui.
export type { FiltrosLista, TituloLista, TotaisLista, ContadoresAbas, DetalheContaPagar, TituloAprovacaoMascarado, LinhaExtratoMascarada } from './contas-pagar-consultas'
export const listarContasPagar = (lojaId: number, filtros: cp.FiltrosLista, hoje: string, limite: number, offset: number, podeVerSalarios: boolean) =>
  cp.listarContasPagar(createServiceClient(), lojaId, filtros, hoje, limite, offset, podeVerSalarios)
export const detalheContaPagar = (lojaId: number, id: number, hoje: string, podeVerSalarios: boolean) =>
  cp.detalheContaPagar(createServiceClient(), lojaId, id, hoje, podeVerSalarios)
export const extratoConta = (lojaId: number, contaId: number, de: string | null, ate: string | null, podeVerSalarios: boolean) =>
  cp.extratoContaMascarado(createServiceClient(), lojaId, contaId, de, ate, podeVerSalarios)
export const lerContaPadrao = (lojaId: number) => cp.lerContaPadrao(createServiceClient(), lojaId)

// Contas a pagar geradas pela nota de entrada (migration 340): a tela da nota usa só para desenvolvedor, depois de exigir 'proprio'.
export const titulosDaNota = (lojaId: number, notaId: number) => q.titulosDaNota(createServiceClient(), lojaId, notaId)

// Decisões do dono de 05/11 (migration 360): mapa família → categoria, notas sem conta e notas desfeitas com conta paga.
export const listarFamiliasCategoria = (lojaId: number) => q.listarFamiliasCategoria(createServiceClient(), lojaId)
export const notasSemConta = (lojaId: number | null) => q.notasSemConta(createServiceClient(), lojaId)
export const pendenciasNotaDesfeita = (lojaId: number) => q.pendenciasNotaDesfeita(createServiceClient(), lojaId)

// Fase 4 passo 2 (migration 370): configuração, aprovações, recorrentes, avulsos e transferências.
export const lerConfigFinanceiro = (lojaId: number) => q.lerConfigFinanceiro(createServiceClient(), lojaId)
export const listarAprovacoes = (lojaId: number, situacao: 'pendente' | 'decididas', podeVerSalarios: boolean) =>
  cp.listarAprovacoesMascaradas(createServiceClient(), lojaId, situacao, podeVerSalarios)
export const listarRecorrentes = (lojaId: number, hoje: string) => q.listarRecorrentes(createServiceClient(), lojaId, hoje)
export const listarAvulsosTransferencias = (lojaId: number) => q.listarAvulsosTransferencias(createServiceClient(), lojaId)

/** Nível de aprovação do usuário na loja: 2 = alto valor (admin/dono), 1 = gerente, 0 = não aprova. */
export async function nivelAprovacaoUsuario(lojaId: number): Promise<0 | 1 | 2> {
  if (await requirePermissao(lojaId, PERM.aprovarAlto)) return 2
  return (await requirePermissao(lojaId, PERM.aprovar)) ? 1 : 0
}
// Contas a receber das vendas (migration 380): cadastro das formas, títulos e a chave da loja.
export type { FormaCadastro, TituloReceber, TotaisReceber, FiltrosReceber } from './receber-consultas'
export const listarFormasRecebimento = (lojaId: number) => rc.listarFormasRecebimento(createServiceClient(), lojaId)
export const listarTitulosReceber = (lojaId: number, filtros: rc.FiltrosReceber, hoje: string, limite: number, offset: number) =>
  rc.listarTitulosReceber(createServiceClient(), lojaId, filtros, hoje, limite, offset)
export const chaveReceberVendas = (lojaId: number) => rc.chaveLigada(createServiceClient(), lojaId)

/**
 * Lojas de estoque próprio (ativas) em que o usuário tem a permissão. O desenvolvedor olha todas; quem não é dev
 * (loja com o novo Finanças liberado) só enxerga a loja atual, nunca as outras.
 */
async function lojasProprias(permissao: string, soReais: boolean): Promise<{ id: number; nome: string }[]> {
  await exigirFinancas()
  let q = createServiceClient().from('lojas').select('id, nome').eq('modo_estoque', 'proprio').eq('ativo', true)
  if (soReais) q = q.eq('is_test', false)
  if (!(await ehDesenvolvedor())) q = q.eq('id', await getCurrentLojaId())
  const { data, error } = await q.order('id')
  if (error) throw new Error(`Não foi possível carregar as lojas: ${error.message}`)
  const out: { id: number; nome: string }[] = []
  for (const l of (data ?? []) as { id: number; nome: string }[]) if (await requirePermissao(l.id, permissao)) out.push({ id: Number(l.id), nome: String(l.nome) })
  return out
}

/** Lojas de estoque próprio (ativas) em que o usuário tem a permissão: a tela "Notas sem conta a pagar" olha todas (dev) ou a atual (não dev). */
export const lojasPropriasComPermissao = (permissao: string) => lojasProprias(permissao, false)

// DRE e fluxo de caixa (Fase 4 passo 5): só leitura; regras em dre-puro.ts e fluxo-caixa-puro.ts.
export const entradaDreLoja = (lojaId: number, meses: string[], podeVerSalarios: boolean) => rl.lerEntradaDreLoja(createServiceClient(), lojaId, meses, podeVerSalarios)
export const vendasPorProdutoMes = (lojaId: number, mes: string) => rl.vendasPorProduto(createServiceClient(), lojaId, mes)
export const entradaFluxo = (lojaId: number, de: string, ate: string, hoje: string, por: 'dia' | 'semana' | 'mes', podeVerSalarios: boolean) =>
  rl.lerEntradaFluxo(createServiceClient(), lojaId, de, ate, hoje, por, podeVerSalarios)

/** Lojas da DRE consolidada: estoque próprio, ativas, reais (loja de teste fica fora) e com a permissão do usuário (não dev: só a atual). */
export const lojasDaConsolidada = (permissao: string) => lojasProprias(permissao, true)

/**
 * Porta das páginas-hub (Bancos, Relatórios, Cadastros): basta UMA das permissões. Devolve as que o usuário tem,
 * para a página mostrar só os atalhos que ele pode abrir. 404 se não tiver nenhuma.
 */
export async function acessoFinanceiroAlguma(permissoes: readonly string[]): Promise<{ lojaId: number; tem: Set<string> }> {
  await exigirFinancas()
  const lojaId = await getCurrentLojaId()
  if ((await modoDaLoja(lojaId)) !== 'proprio') notFound()
  const tem = new Set<string>()
  for (const p of permissoes) if (await requirePermissao(lojaId, p)) tem.add(p)
  if (tem.size === 0) notFound()
  return { lojaId, tem }
}

// Novo Finanças, funcionários (migration 486). O salário só é lido do banco para quem tem 'Financeiro - Ver salarios':
// `podeVerSalarios` decide ANTES da consulta (sem a permissão as colunas nem são pedidas).
export type { Funcionario, ContaDoFuncionario } from './funcionarios-consultas'
export const podeVerSalarios = (lojaId: number) => requirePermissao(lojaId, PERM.verSalarios)
export const listarFuncionarios = (lojaId: number, podeVer: boolean) => fc.listarFuncionarios(createServiceClient(), lojaId, podeVer)
export const lerFuncionario = (lojaId: number, id: number, podeVer: boolean) => fc.lerFuncionario(createServiceClient(), lojaId, id, podeVer)
export const contasDoFuncionario = (lojaId: number, id: number, podeVer: boolean) => fc.contasDoFuncionario(createServiceClient(), lojaId, id, podeVer)

// Tela Hoje (migration 489): resumo do dia já MASCARADO pelo banco (sem `Ver salarios` o valor nunca leva salário). Saldos só com `podeVerBancos`.
export type { DadosHoje, SaldoBanco } from './hoje-consultas'
export const carregarHoje = (lojaId: number, hoje: string, podeVerSalarios: boolean, podeVerBancos: boolean, contaPadraoId: number | null) =>
  hj.carregarHoje(createServiceClient(), lojaId, hoje, podeVerSalarios, podeVerBancos, contaPadraoId)
