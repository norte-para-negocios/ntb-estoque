// Regras puras da tela "Hoje" do Novo Finanças e do aviso das 7h (migration 489). Sem imports de outros módulos (node --test não resolve @/).
// Datas SEMPRE em America/Bahia (o servidor está em Europe/Berlin): nada aqui usa o fuso do servidor.

export const FUSO = 'America/Bahia'
/** O aviso do dia só nasce a partir das 07:00 da Bahia. */
export const MINUTO_DO_AVISO = 7 * 60

const FORMATO = new Intl.DateTimeFormat('en-CA', {
  timeZone: FUSO, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})

/** Data (YYYY-MM-DD) e minuto do dia (0 a 1439) em America/Bahia no instante dado. */
export function agoraBahia(agora: Date = new Date()): { data: string; minuto: number } {
  const p: Record<string, string> = {}
  for (const x of FORMATO.formatToParts(agora)) p[x.type] = x.value
  return { data: `${p.year}-${p.month}-${p.day}`, minuto: Number(p.hour) * 60 + Number(p.minute) }
}

export const jaPassouDoAviso = (minuto: number): boolean => minuto >= MINUTO_DO_AVISO

export function somarDiasISO(iso: string, dias: number): string {
  const d = new Date(`${iso}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + dias)
  return d.toISOString().slice(0, 10)
}

/** "Próximos 7 dias" = de amanhã até hoje + 7 (o dia de hoje tem bloco próprio). */
export const intervaloProximos = (hoje: string): { de: string; ate: string } => ({ de: somarDiasISO(hoje, 1), ate: somarDiasISO(hoje, 7) })

// ------------------------------------------------------------------------------------------------------------------ blocos
export const CHAVES_BLOCO = ['hoje', 'atrasadas', 'a_aprovar', 'a_confirmar', 'proximos'] as const
export type ChaveBloco = (typeof CHAVES_BLOCO)[number]

/** Um bloco como a função fin_hoje_resumo (489) devolve: o `valor` NUNCA tem salário sem a permissão; `salarios` avisa que há conta de funcionário. */
export type BlocoResumo = { quantidade: number; valor: number; salarios: boolean }
export type ResumoHoje = { data: string; proximosDe: string; proximosAte: string } & Record<ChaveBloco, BlocoResumo>

const BLOCO_VAZIO: BlocoResumo = { quantidade: 0, valor: 0, salarios: false }
const num = (v: unknown) => { const n = Number(v ?? 0); return Number.isFinite(n) ? n : 0 }
function bloco(x: unknown): BlocoResumo {
  const o = (x ?? {}) as Record<string, unknown>
  return { quantidade: Math.max(0, Math.trunc(num(o.quantidade))), valor: Math.round(num(o.valor) * 100) / 100, salarios: o.salarios === true }
}

/** Lê o jsonb da função; qualquer coisa fora do formato vira bloco zerado. */
export function lerResumo(json: unknown): ResumoHoje {
  const o = (json ?? {}) as Record<string, unknown>
  const data = typeof o.data === 'string' ? o.data.slice(0, 10) : ''
  const proximos = data ? intervaloProximos(data) : { de: '', ate: '' }
  return {
    data,
    proximosDe: typeof o.proximos_de === 'string' ? o.proximos_de.slice(0, 10) : proximos.de,
    proximosAte: typeof o.proximos_ate === 'string' ? o.proximos_ate.slice(0, 10) : proximos.ate,
    hoje: o.hoje ? bloco(o.hoje) : BLOCO_VAZIO, atrasadas: o.atrasadas ? bloco(o.atrasadas) : BLOCO_VAZIO,
    a_aprovar: o.a_aprovar ? bloco(o.a_aprovar) : BLOCO_VAZIO, a_confirmar: o.a_confirmar ? bloco(o.a_confirmar) : BLOCO_VAZIO,
    proximos: o.proximos ? bloco(o.proximos) : BLOCO_VAZIO,
  }
}

export const ROTULO_BLOCO: Record<ChaveBloco, string> = {
  hoje: 'Vence hoje', atrasadas: 'Atrasadas', a_aprovar: 'A aprovar', a_confirmar: 'A confirmar (valor estimado)', proximos: 'Próximos 7 dias',
}
export const DICA_BLOCO: Record<ChaveBloco, string> = {
  hoje: 'Contas em aberto que vencem hoje.', atrasadas: 'Contas em aberto que já venceram.',
  a_aprovar: 'Esperando a aprovação de quem tem a alçada.', a_confirmar: 'O valor ainda é estimado: confirme antes de pagar.',
  proximos: 'Vencem de amanhã até daqui a 7 dias.',
}
export const TOM_BLOCO: Record<ChaveBloco, 'err' | 'warn' | 'info' | 'neutro'> = {
  hoje: 'warn', atrasadas: 'err', a_aprovar: 'info', a_confirmar: 'info', proximos: 'neutro',
}

/** Cada bloco leva à lista única (ticket 04) já filtrada, com a mesma regra da função. */
export function linkDoBloco(chave: ChaveBloco, hoje: string): string {
  const base = '/financeiro/contas-pagar'
  switch (chave) {
    case 'hoje': return `${base}?aba=hoje`
    case 'atrasadas': return `${base}?aba=atrasadas`
    case 'a_aprovar': return `${base}?aba=a_aprovar`
    case 'a_confirmar': return `${base}?aba=a_confirmar`
    case 'proximos': { const p = intervaloProximos(hoje); return `${base}?de=${p.de}&ate=${p.ate}` }
  }
}

export type BlocoTela = BlocoResumo & { chave: ChaveBloco; rotulo: string; dica: string; tom: 'err' | 'warn' | 'info' | 'neutro'; href: string }
export const montarBlocos = (r: ResumoHoje, hoje: string): BlocoTela[] =>
  CHAVES_BLOCO.map((chave) => ({ chave, ...r[chave], rotulo: ROTULO_BLOCO[chave], dica: DICA_BLOCO[chave], tom: TOM_BLOCO[chave], href: linkDoBloco(chave, hoje) }))

const brl = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })

/**
 * Texto do valor de um bloco. Sem "Ver salarios" o número já veio SEM o salário (a função do banco o deixa de fora): aqui só se avisa
 * "e salários" (ou "só salários" quando não sobra nada). Nunca soma nem mostra o valor de salário.
 */
export function textoValorBloco(b: BlocoResumo, podeVerSalarios: boolean): { valor: string; aviso: string | null } {
  if (podeVerSalarios || !b.salarios) return { valor: brl(b.valor), aviso: null }
  return b.valor > 0 ? { valor: brl(b.valor), aviso: 'e salários (valor oculto)' } : { valor: '•••', aviso: 'só salários (valor oculto)' }
}

// ---------------------------------------------------------------------------------------------------------- a pagar × saldo
export type Comparacao = { aPagar: number; saldo: number; sobra: number; cobre: boolean }
/** "A pagar hoje × saldo": cobre quando o saldo é maior ou igual ao que vence (centavos exatos, sem erro de ponto flutuante). */
export function compararComSaldo(aPagar: number, saldo: number): Comparacao {
  const c = (v: number) => Math.round(v * 100)
  const sobra = (c(saldo) - c(aPagar)) / 100
  return { aPagar, saldo, sobra, cobre: sobra >= 0 }
}
