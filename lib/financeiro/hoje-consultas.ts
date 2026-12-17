// @ts-expect-error: o node --test exige a extensão .ts no import; o tsc do Next não a aceita
import { listarContas, semMigration, type Db } from './consultas.ts'
// @ts-expect-error: idem
import { compararComSaldo, lerResumo, montarBlocos, type BlocoTela, type Comparacao, type ResumoHoje } from './hoje-puro.ts'

// Leituras da tela "Hoje" (migration 489), recebem o cliente por parâmetro (testáveis com cliente falso).
// SEGURANÇA DO SALÁRIO: `podeVerSalarios` NÃO tem valor padrão e vai para a função do banco, que NUNCA soma salário no valor sem a permissão.
// Os saldos dos bancos só são lidos para quem tem a permissão de Contas correntes (`podeVerBancos`): quem só tem Contas a pagar não os recebe.

export type SaldoBanco = { id: number; nome: string; tipo: string; saldo: number; padrao: boolean }
export type DadosHoje = {
  resumo: ResumoHoje
  blocos: BlocoTela[]
  /** null = sem permissão de ver os bancos (os saldos nem foram lidos) */
  saldos: SaldoBanco[] | null
  /** "para pagar hoje" = vence hoje + atrasadas (em aberto), contra o saldo do banco padrão; null = sem banco padrão ou sem permissão */
  comparacao: (Comparacao & { banco: string; incluiSalarios: boolean }) | null
  semBancoPadrao: boolean
  erro: string | null
}

export async function carregarHoje(db: Db, lojaId: number, hoje: string, podeVerSalarios: boolean, podeVerBancos: boolean, contaPadraoId: number | null): Promise<DadosHoje> {
  const vazio = lerResumo(null)
  const falha = (erro: string): DadosHoje => ({ resumo: vazio, blocos: montarBlocos(vazio, hoje), saldos: null, comparacao: null, semBancoPadrao: false, erro })
  const { data, error } = await db.rpc('fin_hoje_resumo', { p_loja: lojaId, p_hoje: hoje, p_ver_salarios: podeVerSalarios })
  if (error) {
    if (!semMigration(error)) console.error('financeiro: fin_hoje_resumo', error.code, error.message)
    return falha(semMigration(error) ? 'A tela Hoje ainda não foi ativada nesta instalação (migration 489).' : 'Não foi possível carregar o resumo do dia.')
  }
  const resumo = lerResumo(data)
  const blocos = montarBlocos(resumo, hoje)
  if (!podeVerBancos) return { resumo, blocos, saldos: null, comparacao: null, semBancoPadrao: false, erro: null }

  let saldos: SaldoBanco[] = []
  let erro: string | null = null
  try {
    const r = await listarContas(db, lojaId)
    saldos = r.contas.filter((c) => c.ativa).map((c) => ({ id: c.id, nome: c.nome, tipo: c.tipo, saldo: c.saldo_atual, padrao: c.id === contaPadraoId }))
  } catch (e) {
    console.error('financeiro: saldos do Hoje', e)
    erro = 'Não foi possível carregar os saldos dos bancos.'
  }
  const padrao = saldos.find((s) => s.padrao)
  const aPagar = Math.round((resumo.hoje.valor + resumo.atrasadas.valor) * 100) / 100
  const comparacao = padrao ? { ...compararComSaldo(aPagar, padrao.saldo), banco: padrao.nome, incluiSalarios: resumo.hoje.salarios || resumo.atrasadas.salarios } : null
  return { resumo, blocos, saldos, comparacao, semBancoPadrao: !padrao && erro == null, erro }
}
