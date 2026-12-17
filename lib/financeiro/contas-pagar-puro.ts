// Regras puras da tela única de Contas a pagar (migration 488): abas, formas de pagamento, lote (uma por vez, para no 1º erro) e a
// máscara dos eventos e pagamentos de conta de funcionário. Sem imports de valor de outros módulos (o node --test não resolve o alias @/).

export const ABAS = ['hoje', 'atrasadas', 'a_aprovar', 'a_confirmar', 'abertas', 'pagas', 'todas'] as const
export type Aba = (typeof ABAS)[number]
export const ROTULO_ABA: Record<Aba, string> = {
  hoje: 'Vence hoje', atrasadas: 'Atrasadas', a_aprovar: 'A aprovar', a_confirmar: 'A confirmar', abertas: 'Abertas', pagas: 'Pagas', todas: 'Todas',
}
export const ABA_PADRAO: Aba = 'abertas'
export const normalizarAba = (v: unknown): Aba => (ABAS as readonly string[]).includes(String(v)) ? (v as Aba) : ABA_PADRAO

export const FORMAS = ['pix', 'boleto', 'transferencia', 'dinheiro', 'cartao', 'debito_automatico'] as const
export type Forma = (typeof FORMAS)[number]
export const ROTULO_FORMA: Record<Forma, string> = {
  pix: 'Pix', boleto: 'Boleto', transferencia: 'Transferência', dinheiro: 'Dinheiro', cartao: 'Cartão', debito_automatico: 'Débito automático',
}
export const normalizarForma = (v: unknown): Forma | null => (FORMAS as readonly string[]).includes(String(v)) ? (v as Forma) : null

/** Conta ligada a um funcionário (a máscara de salário vale para ela). */
export const ehContaDeFuncionario = (t: { origem_tipo?: string | null; funcionario_id?: number | null }): boolean =>
  t.origem_tipo === 'funcionario' || (t.funcionario_id != null && Number(t.funcionario_id) > 0)

// ----------------------------------------------------------------------------------------------------------------- seleção
type ContaSelecionavel = {
  status: string; aprovacao: string; valor_a_confirmar: boolean; origem_tipo?: string | null; funcionario_id?: number | null
}
/** Por que a conta NÃO entra num pagamento em lote (null = pode). O banco confere de novo; isto só avisa antes. */
export function motivoNaoPagavel(t: ContaSelecionavel, podeVerSalarios: boolean): string | null {
  if (t.status === 'pago') return 'já está paga'
  if (t.status === 'cancelado') return 'está cancelada'
  if (t.aprovacao === 'pendente') return 'aguarda aprovação'
  if (t.aprovacao === 'reprovado') return 'foi reprovada'
  if (t.valor_a_confirmar) return 'tem valor a confirmar'
  if (ehContaDeFuncionario(t) && !podeVerSalarios) return 'é de funcionário (precisa da permissão Ver salários)'
  return null
}
/** Por que a conta NÃO entra numa aprovação em lote (null = pode). */
export function motivoNaoAprovavel(t: ContaSelecionavel, podeVerSalarios: boolean): string | null {
  if (t.status === 'cancelado') return 'está cancelada'
  if (t.aprovacao !== 'pendente') return 'não está aguardando aprovação'
  if (ehContaDeFuncionario(t) && !podeVerSalarios) return 'é de funcionário (precisa da permissão Ver salários)'
  return null
}

// ----------------------------------------------------------------------------------------------------------------- lote
export type FalhaLote = { id: number; mensagem: string }
export type ResultadoLote<R> = {
  /** o que foi feito, na ordem em que foi feito */
  feitas: { id: number; resultado: R }[]
  /** a conta em que parou (null = fez todas) */
  falhou: FalhaLote | null
  /** as que nem foram tentadas por causa da falha */
  naoTentadas: number[]
}

/**
 * Executa UMA por vez, na ordem, e PARA no primeiro erro (retorno `{ error }` ou exceção). Quem já foi feita continua feita: não desfaz.
 * Ids repetidos são ignorados (a mesma conta nunca é paga duas vezes no mesmo lote).
 */
export async function executarEmLote<R>(ids: number[], executar: (id: number) => Promise<R | { error: string }>): Promise<ResultadoLote<R>> {
  const unicos = [...new Set(ids.map(Number).filter((n) => Number.isInteger(n) && n > 0))]
  const feitas: { id: number; resultado: R }[] = []
  for (let i = 0; i < unicos.length; i++) {
    const id = unicos[i]
    let r: R | { error: string }
    try {
      r = await executar(id)
    } catch (e) {
      return { feitas, falhou: { id, mensagem: e instanceof Error ? e.message : 'Erro inesperado.' }, naoTentadas: unicos.slice(i + 1) }
    }
    if (r && typeof r === 'object' && 'error' in r && typeof (r as { error: unknown }).error === 'string') {
      return { feitas, falhou: { id, mensagem: (r as { error: string }).error }, naoTentadas: unicos.slice(i + 1) }
    }
    feitas.push({ id, resultado: r as R })
  }
  return { feitas, falhou: null, naoTentadas: [] }
}

/** Texto para o usuário: quais foram feitas e qual falhou. `numeros` traduz id → nº da conta (opcional). */
export function resumoLote(verbo: string, r: ResultadoLote<unknown>, numeros?: Map<number, number>): string {
  const nome = (id: number) => `nº ${numeros?.get(id) ?? id}`
  const feitas = r.feitas.map((f) => nome(f.id)).join(', ')
  if (!r.falhou) return `${r.feitas.length} conta(s) ${verbo}: ${feitas}.`
  const antes = r.feitas.length ? `${verbo[0].toUpperCase()}${verbo.slice(1)}s: ${feitas}. ` : 'Nenhuma foi feita. '
  const depois = r.naoTentadas.length ? ` Não tentadas: ${r.naoTentadas.map(nome).join(', ')}.` : ''
  return `${antes}Parou na conta ${nome(r.falhou.id)}: ${r.falhou.mensagem}${depois}`
}

// ---------------------------------------------------------------------------------------------------------------- máscara
// Eventos (fin_eventos.detalhe) e pagamentos de conta de funcionário carregam valores (incluído, pagamento, valor confirmado,
// salário recalculado…). Sem "Ver salarios" só passam chaves de uma lista segura, com valor simples (texto/número que NÃO é dinheiro).
const CHAVES_SEGURAS = new Set([
  'motivo', 'origem', 'numero', 'fornecedor', 'vencimento', 'status', 'nivel', 'nivel_exigido', 'nivel_usuario', 'campos', 'data', 'competencia',
  'conta_id', 'pagamento_id', 'antes', 'depois', 'erro',
])
// 'antes'/'depois' da aprovação recalculada são textos (nao_exige/pendente…); os de 'editado' são objetos com valores e caem fora.

export function mascararDetalheEvento(detalhe: Record<string, unknown> | null | undefined, oculta: boolean): Record<string, unknown> {
  const d = detalhe ?? {}
  if (!oculta) return d
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(d)) {
    if (!CHAVES_SEGURAS.has(k)) continue
    if (typeof v === 'string' || typeof v === 'boolean') out[k] = v
    else if (typeof v === 'number' && k !== 'valor') out[k] = v
    else if (Array.isArray(v) && v.every((x) => typeof x === 'string')) out[k] = v
  }
  return out
}

type PagamentoBase = { valor_principal: number; juros: number; desconto: number; valor_pago: number }
export type PagamentoMascarado<T extends PagamentoBase> = Omit<T, keyof PagamentoBase> & {
  valor_principal: number | null; juros: number | null; desconto: number | null; valor_pago: number | null; oculto: boolean
}
export function mascararPagamento<T extends PagamentoBase>(p: T, oculta: boolean): PagamentoMascarado<T> {
  return oculta
    ? { ...p, valor_principal: null, juros: null, desconto: null, valor_pago: null, oculto: true }
    : { ...p, oculto: false }
}
