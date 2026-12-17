import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  dataNoMes, decimoTerceiro, geracoesNaJanela, mesesTrabalhados13, salarioLiquidoCent, salarioRecalculavel, validarAvulso,
  vencimentoPermitido, rotuloTipoConta, type FuncGerar,
} from './funcionarios-gerar-puro.ts'
import { textoParaCentavos, centavosParaTexto } from './funcionarios-puro.ts'

// Os MESMOS casos rodam no teste SQL (scripts/testes-sql/487_*): lib/financeiro/funcionarios-gerar-casos.json.
type Caso = {
  nome: string
  func: { ativo: boolean; admissao: string | null; demissao: string | null; salario: string; diaSalario: number; valeTipo: 'nenhum' | 'valor' | 'percentual'; valeValor: string; valeDia: number }
  hoje: string; dias: number; avulsos: Record<string, string[]>
  esperado: { tipo: string; competencia: string; vencimento: string; valor: string }[]
}
const casos: Caso[] = JSON.parse(readFileSync(new URL('./funcionarios-gerar-casos.json', import.meta.url), 'utf8')).casos

for (const c of casos) {
  test(`gera: ${c.nome}`, () => {
    const f: FuncGerar = { ativo: c.func.ativo, admissao: c.func.admissao, demissao: c.func.demissao, salarioCent: textoParaCentavos(c.func.salario),
      diaSalario: c.func.diaSalario, valeTipo: c.func.valeTipo, valeValor: Number(c.func.valeValor), valeDia: c.func.valeDia }
    const avulsos = Object.fromEntries(Object.entries(c.avulsos).map(([k, v]) => [k, v.map((x) => textoParaCentavos(x))]))
    const r = geracoesNaJanela(f, c.hoje, c.dias, avulsos).map((g) => ({ tipo: g.tipo, competencia: g.competencia, vencimento: g.vencimento, valor: centavosParaTexto(g.valorCent) }))
    assert.deepEqual(r, c.esperado)
  })
}

test('salário e 13º sempre a confirmar; vale não', () => {
  const f: FuncGerar = { ativo: true, admissao: '2025-01-01', demissao: null, salarioCent: 300000, diaSalario: 5, valeTipo: 'valor', valeValor: 500, valeDia: 20 }
  const r = geracoesNaJanela(f, '2026-10-20', 70)
  assert.ok(r.filter((g) => g.tipo === 'vale').every((g) => !g.aConfirmar && g.descontaSalario))
  assert.ok(r.filter((g) => g.tipo !== 'vale').every((g) => g.aConfirmar && !g.descontaSalario))
})

test('dataNoMes: dia 29 a 31 em mês curto = último dia', () => {
  assert.equal(dataNoMes('2026-02', 31), '2026-02-28')
  assert.equal(dataNoMes('2028-02', 30), '2028-02-29')
  assert.equal(dataNoMes('2026-04', 31), '2026-04-30')
  assert.equal(dataNoMes('2026-05', 31), '2026-05-31')
})

test('mesesTrabalhados13: 15 dias ou mais contam', () => {
  assert.equal(mesesTrabalhados13('2025-01-01', null, 2026), 12)
  assert.equal(mesesTrabalhados13('2026-01-17', null, 2026), 12)
  assert.equal(mesesTrabalhados13('2026-01-18', null, 2026), 11)
  assert.equal(mesesTrabalhados13('2026-12-18', null, 2026), 0)
  assert.equal(mesesTrabalhados13('2025-01-01', '2026-06-14', 2026), 5)
  assert.equal(mesesTrabalhados13('2025-01-01', '2026-06-15', 2026), 6)
  assert.equal(mesesTrabalhados13('2027-01-01', null, 2026), 0)
})

test('decimoTerceiro e salarioLiquido', () => {
  assert.deepEqual(decimoTerceiro(240000, 7), { total: 140000, parcela1: 70000, parcela2: 70000 })
  assert.deepEqual(decimoTerceiro(100001, 12), { total: 100001, parcela1: 50001, parcela2: 50000 })
  assert.equal(salarioLiquidoCent(300000, [50000, 20000]), 230000)
  assert.equal(salarioLiquidoCent(40000, [50000]), 0)
})

test('vencimentoPermitido: admissão e demissão', () => {
  const f = { ativo: true, admissao: '2026-03-18', demissao: null }
  assert.equal(vencimentoPermitido(f, '2026-03-10', '2026-03'), false)
  assert.equal(vencimentoPermitido(f, '2026-03-18', '2026-03'), true)
  assert.equal(vencimentoPermitido(f, '2026-03-20', '2026-02'), false)
  const d = { ativo: false, admissao: null, demissao: '2026-04-10' }
  assert.equal(vencimentoPermitido(d, '2026-04-10', '2026-03'), true)
  assert.equal(vencimentoPermitido(d, '2026-04-11', '2026-03'), false)
  assert.equal(vencimentoPermitido({ ativo: false, admissao: null, demissao: null }, '2026-04-01', null), false)
})

test('salarioRecalculavel: só aberto, a confirmar e não reprovado', () => {
  assert.equal(salarioRecalculavel({ status: 'aberto', valorAConfirmar: true }), true)
  assert.equal(salarioRecalculavel({ status: 'aberto', valorAConfirmar: false }), false)
  assert.equal(salarioRecalculavel({ status: 'pago', valorAConfirmar: true }), false)
  assert.equal(salarioRecalculavel({ status: 'parcial', valorAConfirmar: true }), false)
  assert.equal(salarioRecalculavel({ status: 'cancelado', valorAConfirmar: true }), false)
  assert.equal(salarioRecalculavel({ status: 'aberto', valorAConfirmar: true, aprovacao: 'reprovado' }), false)
})

test('validarAvulso', () => {
  const ok = validarAvulso({ tipo: 'vale_avulso', valor: '200,50', vencimento: '2026-03-10' }, textoParaCentavos)
  assert.ok(ok.ok && ok.dados.valor === '200.50' && ok.dados.competencia === '2026-03' && ok.dados.desconta_salario === true)
  const fer = validarAvulso({ tipo: 'ferias', valor: '1000', vencimento: '2026-03-10' }, textoParaCentavos)
  assert.ok(fer.ok && fer.dados.desconta_salario === false)
  assert.ok(!validarAvulso({ tipo: 'ferias', valor: '1000', vencimento: '2026-03-10', desconta: true }, textoParaCentavos).ok)
  assert.ok(!validarAvulso({ tipo: 'x', valor: '1', vencimento: '2026-03-10' }, textoParaCentavos).ok)
  assert.ok(!validarAvulso({ tipo: 'emprestimo', valor: '0', vencimento: '2026-03-10' }, textoParaCentavos).ok)
  assert.ok(!validarAvulso({ tipo: 'emprestimo', valor: '5', vencimento: '2026-02-30' }, textoParaCentavos).ok)
  assert.equal(rotuloTipoConta('decimo1'), '13º salário (1ª parcela)')
  assert.equal(rotuloTipoConta('rescisao'), 'Rescisão')
})
