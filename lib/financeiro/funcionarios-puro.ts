// Regras puras dos funcionários do novo Finanças (migration 486): validação do cadastro, valor do vale, próximo pagamento e a
// MÁSCARA DE SALÁRIO. Sem imports (roda no node --test). Dinheiro em centavos inteiros; datas 'AAAA-MM-DD'.
// Espelho no banco: fin_cpf_valido e as validações de fin_funcionario_salvar (o banco confere de novo).

export type ValeTipo = 'nenhum' | 'valor' | 'percentual'
export const PIX_TIPOS = ['cpf', 'cnpj', 'email', 'telefone', 'aleatoria'] as const
export type PixTipo = (typeof PIX_TIPOS)[number]
export const ROTULO_PIX: Record<PixTipo, string> = { cpf: 'CPF', cnpj: 'CNPJ', email: 'E-mail', telefone: 'Telefone', aleatoria: 'Chave aleatória' }

/** O que aparece no lugar de um valor que o usuário não pode ver. */
export const VALOR_OCULTO = '•••'

export const soDigitos = (v: unknown): string => String(v ?? '').replace(/\D/g, '')

/** CPF válido: 11 dígitos, não todos iguais, dois dígitos verificadores. */
export function cpfValido(v: unknown): boolean {
  const d = soDigitos(v)
  if (d.length !== 11 || /^(\d)\1{10}$/.test(d)) return false
  const dv = (n: number) => {
    let s = 0
    for (let i = 0; i < n; i++) s += Number(d[i]) * (n + 1 - i)
    const r = (s * 10) % 11
    return r === 10 ? 0 : r
  }
  return dv(9) === Number(d[9]) && dv(10) === Number(d[10])
}

export function formatarCpf(v: unknown): string {
  const d = soDigitos(v)
  return d.length === 11 ? `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9)}` : String(v ?? '')
}

/** Texto digitado → centavos. Aceita "1.500,50", "1500.50", "1500". NaN se não for um valor claro (até 2 casas). */
export function textoParaCentavos(v: unknown): number {
  if (typeof v === 'number') return Number.isFinite(v) ? Math.round(v * 100) : NaN
  let s = String(v ?? '').trim().replace(/^R\$\s*/i, '')
  if (s === '') return NaN
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.')
  else if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '')
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return NaN
  return Math.round(Number(s) * 100)
}

export const centavosParaTexto = (c: number): string => (c / 100).toFixed(2)

const dataValida = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s + 'T00:00:00Z')) && new Date(s + 'T00:00:00Z').toISOString().slice(0, 10) === s

export type EntradaFuncionario = {
  nome?: string; cpf?: string; cargoTexto?: string; admissao?: string; demissao?: string
  /** Só vem preenchido para quem pode ver salários. Ausente (undefined) = não mexe no que está gravado. */
  salario?: string; diaSalario?: string
  valeTipo?: string; valeValor?: string; valeDia?: string
  pixTipo?: string; pixChave?: string; banco?: string; agencia?: string; conta?: string; titular?: string; observacao?: string
}

export type DadosFuncionario = {
  nome: string; cpf: string | null; cargo_texto: string | null; admissao: string | null; demissao: string | null
  salario?: string; dia_salario: number; vale_tipo: ValeTipo; vale_valor?: string; vale_dia: number
  pix_tipo: PixTipo | null; pix_chave: string | null; banco: string | null; agencia: string | null; conta: string | null
  titular: string | null; observacao: string | null
}

const ou = (v: unknown, max = 200) => { const t = String(v ?? '').trim().slice(0, max); return t === '' ? null : t }
const diaDe = (v: unknown, padrao: number) => (String(v ?? '').trim() === '' ? padrao : Number(v))

/**
 * Valida o cadastro. `podeVerSalario` = false: o salário e o valor do vale nunca entram nos dados (o que está gravado fica como está).
 * Devolve os dados prontos para a função do banco ou a lista de erros em português.
 */
export function validarFuncionario(e: EntradaFuncionario, podeVerSalario: boolean): { ok: true; dados: DadosFuncionario } | { ok: false; erros: string[] } {
  const erros: string[] = []
  const nome = String(e.nome ?? '').trim()
  if (nome.length < 2) erros.push('Informe o nome do funcionário.')
  if (nome.length > 120) erros.push('O nome passa de 120 letras.')
  const cpfTxt = String(e.cpf ?? '').trim()
  if (cpfTxt && !cpfValido(cpfTxt)) erros.push('CPF inválido.')
  const admissao = ou(e.admissao), demissao = ou(e.demissao)
  if (admissao && !dataValida(admissao)) erros.push('Data de admissão inválida.')
  if (demissao && !dataValida(demissao)) erros.push('Data de demissão inválida.')
  if (admissao && demissao && dataValida(admissao) && dataValida(demissao) && demissao < admissao) erros.push('A demissão não pode ser antes da admissão.')

  const diaSalario = diaDe(e.diaSalario, 5)
  const valeDia = diaDe(e.valeDia, 20)
  if (!Number.isInteger(diaSalario) || diaSalario < 1 || diaSalario > 31) erros.push('O dia do salário vai de 1 a 31.')
  if (!Number.isInteger(valeDia) || valeDia < 1 || valeDia > 31) erros.push('O dia do vale vai de 1 a 31.')

  const valeTipo = (String(e.valeTipo ?? '').trim() || 'nenhum') as ValeTipo
  if (!['nenhum', 'valor', 'percentual'].includes(valeTipo)) erros.push('Tipo de vale inválido.')

  const pixTipo = ou(e.pixTipo)
  if (pixTipo && !(PIX_TIPOS as readonly string[]).includes(pixTipo)) erros.push('Tipo de chave Pix inválido.')

  let salario: string | undefined
  let valeValor: string | undefined
  if (podeVerSalario) {
    if (e.salario !== undefined) {
      const c = String(e.salario).trim() === '' ? 0 : textoParaCentavos(e.salario)
      if (Number.isNaN(c) || c < 0) erros.push('Salário inválido.')
      else salario = centavosParaTexto(c)
    }
    if (valeTipo === 'nenhum') valeValor = '0.00'
    else if (valeTipo === 'valor' || valeTipo === 'percentual') {
      const c = textoParaCentavos(e.valeValor)
      if (Number.isNaN(c) || c <= 0) erros.push(valeTipo === 'percentual' ? 'Informe a porcentagem do vale.' : 'Informe o valor do vale.')
      else if (valeTipo === 'percentual' && c > 100_00) erros.push('O vale em porcentagem vai de 0 a 100.')
      else valeValor = centavosParaTexto(c)
    }
  }
  if (erros.length) return { ok: false, erros }
  return {
    ok: true,
    dados: {
      nome, cpf: soDigitos(cpfTxt) || null, cargo_texto: ou(e.cargoTexto), admissao, demissao,
      ...(salario !== undefined ? { salario } : {}), dia_salario: diaSalario, vale_tipo: valeTipo,
      ...(valeValor !== undefined ? { vale_valor: valeValor } : {}), vale_dia: valeDia,
      pix_tipo: (pixTipo as PixTipo | null), pix_chave: ou(e.pixChave), banco: ou(e.banco), agencia: ou(e.agencia), conta: ou(e.conta),
      titular: ou(e.titular), observacao: ou(e.observacao, 500),
    },
  }
}

/** Valor do vale em centavos: fixo, ou % do salário (arredonda ao centavo). 0 se não tem vale. */
export function valorDoVale(f: { salarioCent: number; valeTipo: ValeTipo; valeValor: number }): number {
  if (f.valeTipo === 'valor') return Math.round(f.valeValor * 100)
  if (f.valeTipo === 'percentual') return Math.round((f.salarioCent * Math.round(f.valeValor * 100)) / 10000)
  return 0
}

/** Texto curto do vale para a lista: "R$ 500,00", "40%" ou "sem vale"; valor oculto vira "•••". */
export function descreverVale(f: { valeTipo: ValeTipo; valeValor: number | null }): string {
  if (f.valeTipo === 'nenhum') return 'sem vale'
  if (f.valeValor == null) return VALOR_OCULTO
  if (f.valeTipo === 'percentual') return `${String(f.valeValor).replace('.', ',')}%`
  return (f.valeValor).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
}

const ultimoDiaDoMes = (ano: number, mes: number) => new Date(Date.UTC(ano, mes, 0)).getUTCDate()
const iso = (ano: number, mes: number, dia: number) => `${ano}-${String(mes).padStart(2, '0')}-${String(Math.min(dia, ultimoDiaDoMes(ano, mes))).padStart(2, '0')}`

/** Próxima data (hoje inclusive) do dia pedido; dia 29–31 em mês curto cai no último dia. */
export function proximaData(dia: number, hoje: string): string {
  const [a, m] = hoje.split('-').map(Number)
  const este = iso(a, m, dia)
  if (este >= hoje) return este
  return m === 12 ? iso(a + 1, 1, dia) : iso(a, m + 1, dia)
}

/** O pagamento mais próximo do funcionário (vale ou salário). Inativo/demitido = null. */
export function proximoPagamento(f: { ativo: boolean; diaSalario: number; valeTipo: ValeTipo; valeDia: number }, hoje: string): { data: string; tipo: 'salario' | 'vale' } | null {
  if (!f.ativo) return null
  const sal = { data: proximaData(f.diaSalario, hoje), tipo: 'salario' as const }
  if (f.valeTipo === 'nenhum') return sal
  const vale = { data: proximaData(f.valeDia, hoje), tipo: 'vale' as const }
  return vale.data < sal.data ? vale : sal
}

// ------------------------------------------------------------------------------------------------------------ máscara
type Mascaravel = { origem_tipo?: string | null; valor?: number | null; valor_quitado?: number | null; restante?: number | null }
export type Mascarado<T extends Mascaravel> = Omit<T, 'valor' | 'valor_quitado' | 'restante'> & {
  valor: number | null; valor_quitado: number | null; restante: number | null; oculto: boolean
}

/**
 * Conta a pagar com origem 'funcionario' sem a permissão "Ver salarios": os valores viram null e `oculto` = true (a tela mostra •••).
 * Sempre chamar NO SERVIDOR (loader/server component), antes de entregar a conta ao componente: o que vai para o navegador já vem mascarado.
 */
export function mascararValor<T extends Mascaravel>(podeVerSalario: boolean, titulo: T): Mascarado<T> {
  const oculta = !podeVerSalario && titulo.origem_tipo === 'funcionario'
  return {
    ...titulo,
    valor: oculta ? null : (titulo.valor ?? null),
    valor_quitado: oculta ? null : (titulo.valor_quitado ?? null),
    restante: oculta ? null : (titulo.restante ?? null),
    oculto: oculta,
  } as Mascarado<T>
}

/** Soma o campo das contas; sem "Ver salarios" as contas de funcionário ficam FORA da soma e `incluiOculto` avisa ("inclui salários (oculto)"). */
export function somarComOculto(podeVerSalario: boolean, titulos: { origem_tipo?: string | null; valor: number | null }[]): { total: number; incluiOculto: boolean } {
  let total = 0, incluiOculto = false
  for (const t of titulos) {
    if (!podeVerSalario && t.origem_tipo === 'funcionario') { incluiOculto = true; continue }
    total += t.valor ?? 0
  }
  return { total: Math.round(total * 100) / 100, incluiOculto }
}

export const textoValor = (v: number | null | undefined): string =>
  v == null ? VALOR_OCULTO : v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
