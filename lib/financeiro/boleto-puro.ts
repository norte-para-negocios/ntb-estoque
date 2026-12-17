// Boleto: valida a linha digitável (47 dígitos, bancário; 48, convênio/arrecadação) e o código de barras (44 dígitos) SÓ pelos dígitos
// verificadores, sem ler imagem. Extrai valor e vencimento quando existem. Regras da FEBRABAN: módulo 10 nos campos da linha bancária,
// módulo 11 no dígito geral do código de barras; convênio usa módulo 10 ou 11 conforme o 3º dígito (6/7 = módulo 10, 8/9 = módulo 11).

export type ResultadoBoleto =
  | { ok: true; tipo: 'bancario' | 'convenio'; formato: 'linha' | 'barras'; digitos: string; codigoBarras: string; banco: string | null
      /** em reais; null = o boleto não traz valor (valor livre) */
      valor: number | null
      /** AAAA-MM-DD; null = sem vencimento no código */
      vencimento: string | null }
  | { ok: false; erro: string }

export const soDigitos = (v: unknown): string => String(v ?? '').replace(/\D/g, '')

/** Dígito verificador módulo 10 (pesos 2,1,2,1… da direita para a esquerda; soma os algarismos dos produtos). */
export function dvModulo10(digitos: string): number {
  let soma = 0
  let peso = 2
  for (let i = digitos.length - 1; i >= 0; i--) {
    const p = Number(digitos[i]) * peso
    soma += p > 9 ? Math.floor(p / 10) + (p % 10) : p
    peso = peso === 2 ? 1 : 2
  }
  return (10 - (soma % 10)) % 10
}

/** Módulo 11 do código de barras bancário (pesos 2..9 da direita): resto 0, 10 ou 11 vira 1. */
export function dvModulo11Bancario(digitos: string): number {
  let soma = 0
  let peso = 2
  for (let i = digitos.length - 1; i >= 0; i--) {
    soma += Number(digitos[i]) * peso
    peso = peso === 9 ? 2 : peso + 1
  }
  const dv = 11 - (soma % 11)
  return dv === 0 || dv === 10 || dv === 11 ? 1 : dv
}

/** Módulo 11 da arrecadação/convênio: resto 0 ou 1 vira 0; senão 11 − resto. */
export function dvModulo11Convenio(digitos: string): number {
  let soma = 0
  let peso = 2
  for (let i = digitos.length - 1; i >= 0; i--) {
    soma += Number(digitos[i]) * peso
    peso = peso === 9 ? 2 : peso + 1
  }
  const resto = soma % 11
  return resto === 0 || resto === 1 ? 0 : 11 - resto
}

const BASE_FATOR = Date.UTC(1997, 9, 7) // 07/10/1997 = fator 0000 (ciclo que reiniciou em 22/02/2025 com o fator 1000)
const DIA = 86_400_000
const isoDe = (ms: number) => new Date(ms).toISOString().slice(0, 10)

/** Fator de vencimento → data. O fator volta de 9999 para 1000 a cada 9.000 dias: escolhe a data MAIS PRÓXIMA de `hoje`. 0000 = sem vencimento. */
export function vencimentoDoFator(fator: number, hoje: string): string | null {
  if (!Number.isInteger(fator) || fator < 1000 || fator > 9999) return null
  const ref = Date.parse(`${hoje}T00:00:00Z`)
  let melhor = BASE_FATOR + fator * DIA
  for (let ciclo = 1; ciclo < 6; ciclo++) {
    const c = BASE_FATOR + (fator + 9000 * ciclo) * DIA
    if (Math.abs(c - ref) < Math.abs(melhor - ref)) melhor = c
  }
  return isoDe(melhor)
}

function barrasBancario(cod: string, hoje: string): ResultadoBoleto {
  const dv = dvModulo11Bancario(cod.slice(0, 4) + cod.slice(5))
  if (Number(cod[4]) !== dv) return { ok: false, erro: 'Código de barras inválido: o dígito verificador não confere. Confira se digitou todos os números.' }
  const fator = Number(cod.slice(5, 9))
  const centavos = Number(cod.slice(9, 19))
  return {
    ok: true, tipo: 'bancario', formato: 'barras', digitos: cod, codigoBarras: cod, banco: cod.slice(0, 3),
    valor: centavos > 0 ? centavos / 100 : null, vencimento: fator === 0 ? null : vencimentoDoFator(fator, hoje),
  }
}

function linhaBancaria(lin: string, hoje: string): ResultadoBoleto {
  const campos = [lin.slice(0, 10), lin.slice(10, 21), lin.slice(21, 32)]
  for (let i = 0; i < 3; i++) {
    const c = campos[i]
    if (dvModulo10(c.slice(0, -1)) !== Number(c.slice(-1))) return { ok: false, erro: `Linha digitável inválida: o ${i + 1}º campo não confere. Confira os números.` }
  }
  const cod = lin.slice(0, 4) + lin.slice(32, 33) + lin.slice(33, 47) + lin.slice(4, 9) + lin.slice(10, 20) + lin.slice(21, 31)
  const r = barrasBancario(cod, hoje)
  if (!r.ok) return { ok: false, erro: 'Linha digitável inválida: o dígito geral não confere. Confira os números.' }
  return { ...r, formato: 'linha', digitos: lin }
}

function convenio(dig: string, hoje: string): ResultadoBoleto {
  void hoje
  const ref = dig[2]
  if (!'6789'.includes(ref)) return { ok: false, erro: 'Boleto de convênio com identificação de valor inválida.' }
  const modulo10 = ref === '6' || ref === '7'
  const dvDe = (s: string) => (modulo10 ? dvModulo10(s) : dvModulo11Convenio(s))
  let barras: string
  if (dig.length === 48) {
    barras = ''
    for (let i = 0; i < 4; i++) {
      const bloco = dig.slice(i * 12, i * 12 + 12)
      if (dvDe(bloco.slice(0, 11)) !== Number(bloco[11])) return { ok: false, erro: `Linha digitável inválida: o ${i + 1}º bloco não confere. Confira os números.` }
      barras += bloco.slice(0, 11)
    }
  } else barras = dig
  if (dvDe(barras.slice(0, 3) + barras.slice(4)) !== Number(barras[3])) return { ok: false, erro: 'Código inválido: o dígito geral não confere. Confira os números.' }
  const temValor = ref === '6' || ref === '8'
  const centavos = temValor ? Number(barras.slice(4, 15)) : 0
  return {
    ok: true, tipo: 'convenio', formato: dig.length === 48 ? 'linha' : 'barras', digitos: dig, codigoBarras: barras, banco: null,
    valor: centavos > 0 ? centavos / 100 : null, vencimento: null,
  }
}

/** Valida e interpreta o que a pessoa colou/digitou (com pontos, espaços e traços). `hoje` (AAAA-MM-DD) decide o ciclo do fator de vencimento. */
export function analisarBoleto(entrada: string, hoje: string = new Date().toISOString().slice(0, 10)): ResultadoBoleto {
  const dig = soDigitos(entrada)
  if (!dig) return { ok: false, erro: 'Informe a linha digitável ou o código de barras.' }
  if (dig[0] === '8' && (dig.length === 44 || dig.length === 48)) return convenio(dig, hoje)
  if (dig.length === 47) return linhaBancaria(dig, hoje)
  if (dig.length === 44) return barrasBancario(dig, hoje)
  return { ok: false, erro: `O código tem ${dig.length} dígitos: use os 47 da linha digitável, os 44 do código de barras ou os 48 de convênio.` }
}

/** Mostra a linha digitável bancária com pontos e espaços (47 dígitos) ou em blocos (48). Outros tamanhos voltam só os dígitos. */
export function formatarCodigo(entrada: string): string {
  const d = soDigitos(entrada)
  if (d.length === 47) return `${d.slice(0, 5)}.${d.slice(5, 10)} ${d.slice(10, 15)}.${d.slice(15, 21)} ${d.slice(21, 26)}.${d.slice(26, 32)} ${d[32]} ${d.slice(33)}`
  if (d.length === 48) return [0, 12, 24, 36].map((i) => d.slice(i, i + 12)).join(' ')
  return d
}
