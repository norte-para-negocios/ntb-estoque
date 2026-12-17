import { test } from 'node:test'
import assert from 'node:assert/strict'
// @ts-expect-error: o node --test exige a extensão .ts
import { analisarBoleto, dvModulo10, dvModulo11Bancario, dvModulo11Convenio, formatarCodigo, vencimentoDoFator } from './boleto-puro.ts'

// Monta um boleto bancário a partir dos pedaços (código independente do validador, só para gerar entradas válidas).
function bancario(banco: string, fator: string, valorCent: number, livre: string) {
  const base = `${banco}9`.slice(0, 4) + fator + String(valorCent).padStart(10, '0') + livre // sem o DV geral
  const dv = dvModulo11Bancario(base)
  const barras = base.slice(0, 4) + dv + base.slice(4)
  const c1 = barras.slice(0, 4) + barras.slice(19, 24)
  const c2 = barras.slice(24, 34)
  const c3 = barras.slice(34, 44)
  const linha = c1 + dvModulo10(c1) + c2 + dvModulo10(c2) + c3 + dvModulo10(c3) + barras[4] + barras.slice(5, 19)
  return { barras, linha }
}

test('módulos 10 e 11 (casos conhecidos)', () => {
  assert.equal(dvModulo10('0019000009'), 1) // 1º campo do exemplo clássico do Banco do Brasil
  assert.equal(dvModulo10('9'), 1)          // 9×2 = 18 → 1+8 = 9 → 10−9 = 1
  assert.equal(dvModulo11Convenio('00000000000'), 0)
})

test('linha digitável bancária: valida, extrai valor e vencimento, e bate com o código de barras', () => {
  const { barras, linha } = bancario('001', '9995', 123456, '0000012345678901234567890') // 9995 = 17/02/2025 (fim do ciclo antigo)
  const l = analisarBoleto(linha, '2025-02-10')
  assert.ok(l.ok)
  assert.equal(l.valor, 1234.56)
  assert.equal(l.codigoBarras, barras)
  assert.equal(l.vencimento, '2025-02-17')
  const b = analisarBoleto(barras, '2025-02-10')
  assert.ok(b.ok && b.formato === 'barras' && b.valor === 1234.56 && b.vencimento === l.vencimento)
  // com máscara
  assert.ok(analisarBoleto(formatarCodigo(linha), '2025-02-10').ok)
})

test('fator de vencimento: ciclo novo (1000 = 22/02/2025) e sem vencimento', () => {
  assert.equal(vencimentoDoFator(1000, '2025-03-01'), '2025-02-22')
  assert.equal(vencimentoDoFator(1010, '2026-12-16'), '2025-03-04')
  assert.equal(vencimentoDoFator(9999, '2025-02-15'), '2025-02-21')
  assert.equal(vencimentoDoFator(0, '2026-01-01'), null)
  const sem = bancario('237', '0000', 0, '1111111111111111111111111')
  const r = analisarBoleto(sem.linha)
  assert.ok(r.ok && r.valor === null && r.vencimento === null)
})

test('erros: dígito trocado, tamanho errado, vazio', () => {
  const { linha } = bancario('341', '1500', 5000, '2222222222222222222222222')
  const ruim = linha.slice(0, 5) + (linha[5] === '9' ? '8' : String(Number(linha[5]) + 1)) + linha.slice(6)
  const r = analisarBoleto(ruim)
  assert.ok(!r.ok && /campo/.test(r.erro))
  const geral = linha.slice(0, 32) + (linha[32] === '9' ? '8' : String(Number(linha[32]) + 1)) + linha.slice(33)
  const g = analisarBoleto(geral)
  assert.ok(!g.ok && /geral/.test(g.erro))
  const t = analisarBoleto('1234567')
  assert.ok(!t.ok && /7 dígitos/.test(t.erro))
  assert.ok(!analisarBoleto('').ok)
})

function convenioLinha(ref: '6' | '7' | '8' | '9', valorCent: number) {
  const mod10 = ref === '6' || ref === '7'
  const dv = (x: string) => (mod10 ? dvModulo10(x) : dvModulo11Convenio(x))
  const corpo = `81${ref}` + String(valorCent).padStart(11, '0') + '12345678901234567890123456789' // 43 dígitos, sem o DV geral
  const barras = corpo.slice(0, 3) + dv(corpo) + corpo.slice(3)
  let linha = ''
  for (let i = 0; i < 4; i++) { const b = barras.slice(i * 11, i * 11 + 11); linha += b + dv(b) }
  return { barras, linha }
}

test('convênio: 48 dígitos e 44, módulo 10 e módulo 11, com e sem valor', () => {
  for (const ref of ['6', '7', '8', '9'] as const) {
    const { barras, linha } = convenioLinha(ref, 15075)
    const l = analisarBoleto(linha)
    assert.ok(l.ok, `ref ${ref}: ${l.ok ? '' : l.erro}`)
    assert.equal(l.tipo, 'convenio')
    assert.equal(l.valor, ref === '6' || ref === '8' ? 150.75 : null)
    assert.equal(l.codigoBarras, barras)
    const b = analisarBoleto(barras)
    assert.ok(b.ok && b.formato === 'barras')
  }
  const { linha } = convenioLinha('6', 100)
  const ruim = linha.slice(0, 11) + (linha[11] === '9' ? '8' : String(Number(linha[11]) + 1)) + linha.slice(12)
  assert.ok(!analisarBoleto(ruim).ok)
})
