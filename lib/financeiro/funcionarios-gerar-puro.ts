// Regras puras da GERAÇÃO AUTOMÁTICA de vale, salário líquido e 13º dos funcionários (migration 487) e dos lançamentos avulsos.
// Sem imports de rede (roda no node --test). Dinheiro em centavos inteiros; datas 'AAAA-MM-DD'; competência 'AAAA-MM'.
// ESPELHO NO BANCO: fin_funcionarios_gerar e as funções fin_func_* da migration 487. Os casos de lib/financeiro/funcionarios-gerar-casos.json
// são lidos por ESTE teste e pelo teste SQL (scripts/testes-sql/487_*), então as duas pontas dão o mesmo resultado nos mesmos casos.
//
// Regras:
//  - Vale da competência M: no `valeDia` do mês M (fixo ou % do salário). Salário da competência M: no `diaSalario` do mês M+1,
//    valor = salário − (vales da competência: o automático + os avulsos "desconta do salário"), sempre a confirmar.
//  - 13º: 1ª parcela (50%) em 30/11 e 2ª (o resto) em 20/12, a confirmar, proporcional aos meses trabalhados no ano
//    (mês com 15 dias ou mais de trabalho conta).
//  - Dia 29 a 31 em mês curto = último dia do mês. Só gera o que vence entre hoje e hoje + janela (dias da loja).
//  - Nada antes da admissão (vencimento nem competência) e nada depois da demissão. Inativo sem demissão não gera.
//    O limite da demissão vale pelo VENCIMENTO no vale e no 13º, e pela COMPETÊNCIA no salário: o salário de competência ANTERIOR ao
//    mês da demissão sai mesmo vencendo depois dela (salário de dezembro vence em janeiro, demissão em 02/01). O mês da própria demissão
//    é o saldo de salário, que vai na rescisão (lançamento avulso), então o salário dele não é gerado.
//  - Salário líquido zero ou negativo (os vales passaram do salário) não gera conta.
//  - Vale configurado que NÃO EXISTE na competência porque o vencimento dele já tinha passado quando a geração rodou (cadastro tardio),
//    com o funcionário apto naquela data, é descontado do salário mesmo assim (`valeImplicitoCent`) e a observação avisa. Se existe conta
//    de vale da competência, em qualquer estado (inclusive cancelada), NÃO se desconta o configurado: vale cancelado não desconta.

// @ts-expect-error: o node --test exige a extensão .ts no import; o tsc do Next não a aceita
import { valorDoVale, type ValeTipo } from './funcionarios-puro.ts'

export type TipoGeracao = 'vale' | 'salario' | 'decimo1' | 'decimo2'

export type FuncGerar = {
  ativo: boolean; admissao: string | null; demissao: string | null
  salarioCent: number; diaSalario: number
  valeTipo: ValeTipo; valeValor: number; valeDia: number
}

export type Geracao = {
  tipo: TipoGeracao
  /** Chave da geração: 'AAAA-MM' da competência (vale/salário) ou do mês de vencimento (13º). */
  competencia: string
  vencimento: string
  valorCent: number
  aConfirmar: boolean
  /** Vale automático desconta do salário da mesma competência. */
  descontaSalario: boolean
  /** Só no salário: vale configurado, sem conta lançada, descontado do líquido (0 = nenhum). */
  valeImplicitoCent?: number
}

const dia = (s: string) => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10))
const ultimoDia = (ano: number, mes: number) => new Date(Date.UTC(ano, mes, 0)).getUTCDate()
const p2 = (n: number) => String(n).padStart(2, '0')

/** Data do dia pedido no mês 'AAAA-MM'; 29–31 em mês curto cai no último dia. */
export function dataNoMes(competencia: string, diaDoMes: number): string {
  const a = +competencia.slice(0, 4), m = +competencia.slice(5, 7)
  return `${a}-${p2(m)}-${p2(Math.min(diaDoMes, ultimoDia(a, m)))}`
}

export const somarDias = (s: string, n: number): string => new Date(dia(s) + n * 86_400_000).toISOString().slice(0, 10)

export function somarMeses(competencia: string, n: number): string {
  const t = +competencia.slice(0, 4) * 12 + (+competencia.slice(5, 7) - 1) + n
  return `${Math.floor(t / 12)}-${p2((t % 12) + 1)}`
}

/** Meses trabalhados no ano para o 13º: o mês conta com 15 dias ou mais entre admissão e demissão (limitados ao mês). */
export function mesesTrabalhados13(admissao: string | null, demissao: string | null, ano: number): number {
  let n = 0
  for (let m = 1; m <= 12; m++) {
    const ini = `${ano}-${p2(m)}-01`, fim = `${ano}-${p2(m)}-${p2(ultimoDia(ano, m))}`
    const de = admissao && admissao > ini ? admissao : ini
    const ate = demissao && demissao < fim ? demissao : fim
    if (ate >= de && (dia(ate) - dia(de)) / 86_400_000 + 1 >= 15) n++
  }
  return n
}

/** 13º proporcional em centavos: total = salário × meses/12 (arredondado) e a 1ª parcela = metade; a 2ª leva o resto. */
export function decimoTerceiro(salarioCent: number, meses: number): { total: number; parcela1: number; parcela2: number } {
  const total = Math.round((salarioCent * meses) / 12)
  const parcela1 = Math.round(total / 2)
  return { total, parcela1, parcela2: total - parcela1 }
}

/** Salário líquido = salário − vales da competência. Nunca negativo (0 = nada a pagar). */
export const salarioLiquidoCent = (salarioCent: number, valesCent: number[]): number =>
  Math.max(0, salarioCent - valesCent.reduce((a, b) => a + b, 0))

/**
 * Um vencimento só vale se o funcionário já estava admitido (vencimento e competência) e ainda não tinha sido demitido.
 * `porCompetencia` (só o salário): o limite da demissão é a competência (precisa ser de mês ANTERIOR ao da demissão), não o vencimento.
 */
export function vencimentoPermitido(f: Pick<FuncGerar, 'ativo' | 'admissao' | 'demissao'>, vencimento: string, competencia: string | null, porCompetencia = false): boolean {
  if (!f.ativo && !f.demissao) return false
  if (f.admissao && vencimento < f.admissao) return false
  if (f.admissao && competencia && competencia < f.admissao.slice(0, 7)) return false
  if (f.demissao) {
    if (porCompetencia && competencia) { if (competencia >= f.demissao.slice(0, 7)) return false }
    else if (vencimento > f.demissao) return false
  }
  return true
}

/**
 * Tudo o que a rodada gera para o funcionário: vencimentos entre `hoje` e `hoje + dias`.
 * `jaLancados` = vales da competência que já existem e descontam do salário (avulsos, ou vales de rodadas anteriores), em centavos.
 * `competenciasComVale` = competências que JÁ TÊM conta de vale automático em qualquer estado (inclusive cancelada): nelas não há desconto implícito.
 * Os vales automáticos que caem NESTA janela entram no desconto do salário da mesma competência (como no banco, que gera os vales primeiro).
 * Não sabe o que já foi gerado antes: a idempotência é do banco (chave por funcionário, tipo e competência).
 */
export function geracoesNaJanela(f: FuncGerar, hoje: string, dias: number, jaLancados: Record<string, number[]> = {}, competenciasComVale: string[] = []): Geracao[] {
  if (!f.ativo && !f.demissao) return []
  const fim = somarDias(hoje, dias)
  const dentro = (v: string) => v >= hoje && v <= fim
  const out: Geracao[] = []
  const vales: Record<string, number[]> = Object.fromEntries(Object.entries(jaLancados).map(([k, v]) => [k, [...v]]))
  const valesDaRodada = new Set<string>()
  const meses: string[] = []
  for (let m = hoje.slice(0, 7); m <= fim.slice(0, 7); m = somarMeses(m, 1)) meses.push(m)

  for (const mm of meses) {
    if (f.valeTipo === 'nenhum') break
    const venc = dataNoMes(mm, f.valeDia)
    const valor = valorDoVale({ salarioCent: f.salarioCent, valeTipo: f.valeTipo, valeValor: f.valeValor })
    if (valor > 0 && dentro(venc) && vencimentoPermitido(f, venc, mm)) {
      out.push({ tipo: 'vale', competencia: mm, vencimento: venc, valorCent: valor, aConfirmar: false, descontaSalario: true });
      (vales[mm] ??= []).push(valor); valesDaRodada.add(mm)
    }
  }
  for (const mm of meses) {
    const comp = somarMeses(mm, -1)
    const venc = dataNoMes(mm, f.diaSalario)
    if (f.salarioCent > 0 && dentro(venc) && vencimentoPermitido(f, venc, comp, true)) {
      const implicito = valeImplicito(f, comp, hoje, competenciasComVale, valesDaRodada.has(comp))
      const liquido = salarioLiquidoCent(f.salarioCent, [...(vales[comp] ?? []), implicito])
      if (liquido > 0) {
        out.push({ tipo: 'salario', competencia: comp, vencimento: venc, valorCent: liquido, aConfirmar: true, descontaSalario: false, ...(implicito > 0 ? { valeImplicitoCent: implicito } : {}) })
      }
    }
  }
  for (let ano = +hoje.slice(0, 4); ano <= +fim.slice(0, 4); ano++) {
    if (f.salarioCent <= 0) break
    const d = decimoTerceiro(f.salarioCent, mesesTrabalhados13(f.admissao, f.demissao, ano))
    for (const [tipo, mes, diaParc, valor] of [['decimo1', 11, 30, d.parcela1], ['decimo2', 12, 20, d.parcela2]] as const) {
      const venc = `${ano}-${p2(mes)}-${p2(diaParc)}`
      if (valor > 0 && dentro(venc) && vencimentoPermitido(f, venc, null)) {
        out.push({ tipo, competencia: `${ano}-${p2(mes)}`, vencimento: venc, valorCent: valor, aConfirmar: true, descontaSalario: false })
      }
    }
  }
  const ordem: Record<TipoGeracao, number> = { vale: 0, salario: 1, decimo1: 2, decimo2: 3 }
  return out.sort((a, b) => a.vencimento.localeCompare(b.vencimento) || ordem[a.tipo] - ordem[b.tipo])
}

/**
 * Vale configurado da competência que o salário deve descontar mesmo sem conta de vale: o vencimento dele já passou (antes de `hoje`),
 * o funcionário estava apto naquela data, e não existe conta de vale da competência (nem cancelada) nem vale gerado nesta rodada.
 */
export function valeImplicito(f: FuncGerar, competencia: string, hoje: string, competenciasComVale: string[], geradoNaRodada: boolean): number {
  if (f.valeTipo === 'nenhum' || competenciasComVale.includes(competencia) || geradoNaRodada) return 0
  const venc = dataNoMes(competencia, f.valeDia)
  if (venc >= hoje || !vencimentoPermitido(f, venc, competencia)) return 0
  return valorDoVale({ salarioCent: f.salarioCent, valeTipo: f.valeTipo, valeValor: f.valeValor })
}

/** Texto que o salário leva quando descontou um vale sem conta lançada. Espelho: a observação gravada pela migration 487. */
export const observacaoValeImplicito = (competencia: string): string =>
  `vale de ${competencia.slice(5, 7)}/${competencia.slice(0, 4)} descontado sem conta lançada (confira)`

/** O salário já gerado só é recalculado se está aberto (nada pago), ainda a confirmar e não foi reprovado. Pago, confirmado ou cancelado nunca muda. */
export function salarioRecalculavel(t: { status: string; valorAConfirmar: boolean; aprovacao?: string | null }): boolean {
  return t.status === 'aberto' && t.valorAConfirmar && t.aprovacao !== 'reprovado'
}

// ------------------------------------------------------------------------------------------------------------ avulsos
export const AVULSO_TIPOS = ['vale_avulso', 'emprestimo', 'ferias', 'rescisao', 'gratificacao', 'vale_transporte', 'alimentacao'] as const
export type AvulsoTipo = (typeof AVULSO_TIPOS)[number]

export const ROTULO_AVULSO: Record<AvulsoTipo, string> = {
  vale_avulso: 'Vale avulso', emprestimo: 'Empréstimo', ferias: 'Férias', rescisao: 'Rescisão', gratificacao: 'Gratificação',
  vale_transporte: 'Vale transporte', alimentacao: 'Alimentação',
}
/** Categoria padrão de pessoal (chave `padrao` de fin_categorias, migration 486) de cada lançamento. */
export const CATEGORIA_AVULSO: Record<AvulsoTipo, string> = {
  vale_avulso: 'pessoal_adiantamento', emprestimo: 'pessoal_emprestimo', ferias: 'pessoal_ferias', rescisao: 'pessoal_rescisoes',
  gratificacao: 'pessoal_gratificacao', vale_transporte: 'pessoal_vale_transporte', alimentacao: 'pessoal_alimentacao',
}
/** Só vale avulso e empréstimo podem descontar do salário. */
export const PODE_DESCONTAR: readonly AvulsoTipo[] = ['vale_avulso', 'emprestimo']

const ROTULO_GERADO: Record<TipoGeracao, string> = { vale: 'Vale', salario: 'Salário', decimo1: '13º salário (1ª parcela)', decimo2: '13º salário (2ª parcela)' }
/** Nome do tipo da conta do funcionário (`fin_titulos_pagar.funcionario_tipo`) para a ficha. */
export const rotuloTipoConta = (t: string | null | undefined): string =>
  (t && (ROTULO_GERADO as Record<string, string>)[t]) || (t && (ROTULO_AVULSO as Record<string, string>)[t]) || 'Conta'

export type EntradaAvulso = { tipo?: string; valor?: string; vencimento?: string; competencia?: string; desconta?: boolean; observacao?: string }
export type DadosAvulso = { tipo: AvulsoTipo; valor: string; data_vencimento: string; competencia: string; desconta_salario: boolean; observacao: string | null }

const dataOk = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && new Date(s + 'T00:00:00Z').toISOString().slice(0, 10) === s

/** Valida o lançamento avulso. A competência (de qual salário desconta) é o mês do vencimento, se não vier. */
export function validarAvulso(e: EntradaAvulso, textoParaCentavos: (v: unknown) => number): { ok: true; dados: DadosAvulso } | { ok: false; erros: string[] } {
  const erros: string[] = []
  const tipo = String(e.tipo ?? '').trim() as AvulsoTipo
  if (!(AVULSO_TIPOS as readonly string[]).includes(tipo)) erros.push('Escolha o tipo do lançamento.')
  const c = textoParaCentavos(e.valor)
  if (Number.isNaN(c) || c <= 0) erros.push('Informe o valor (maior que zero).')
  const venc = String(e.vencimento ?? '').trim()
  if (!dataOk(venc)) erros.push('Informe o vencimento.')
  const comp = String(e.competencia ?? '').trim() || venc.slice(0, 7)
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(comp)) erros.push('Competência inválida (use mês e ano).')
  const desconta = e.desconta ?? PODE_DESCONTAR.includes(tipo)
  if (desconta && !PODE_DESCONTAR.includes(tipo)) erros.push('Só vale avulso e empréstimo descontam do salário.')
  if (erros.length) return { ok: false, erros }
  return {
    ok: true,
    dados: { tipo, valor: (c / 100).toFixed(2), data_vencimento: venc, competencia: comp, desconta_salario: !!desconta, observacao: String(e.observacao ?? '').trim().slice(0, 300) || null },
  }
}
