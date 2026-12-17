import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  cpfValido, descreverVale, formatarCpf, mascararValor, proximaData, proximoPagamento, somarComOculto, textoParaCentavos, textoValor,
  validarFuncionario, valorDoVale, VALOR_OCULTO,
} from './funcionarios-puro.ts'

test('cpfValido: dígitos verificadores, máscara, repetidos e tamanho', () => {
  assert.ok(cpfValido('529.982.247-25'))
  assert.ok(cpfValido('11144477735'))
  assert.ok(!cpfValido('11111111111'))
  assert.ok(!cpfValido('12345678900'))
  assert.ok(!cpfValido('123'))
  assert.ok(!cpfValido(''))
  assert.ok(!cpfValido(null))
  assert.equal(formatarCpf('52998224725'), '529.982.247-25')
})

test('textoParaCentavos: formatos brasileiros e americanos; lixo vira NaN', () => {
  assert.equal(textoParaCentavos('1.500,50'), 150050)
  assert.equal(textoParaCentavos('1500.5'), 150050)
  assert.equal(textoParaCentavos('R$ 2.000'), 200000)
  assert.equal(textoParaCentavos('40'), 4000)
  assert.equal(textoParaCentavos(12.34), 1234)
  assert.ok(Number.isNaN(textoParaCentavos('')))
  assert.ok(Number.isNaN(textoParaCentavos('abc')))
  assert.ok(Number.isNaN(textoParaCentavos('1,234')))
  assert.ok(Number.isNaN(textoParaCentavos('-5')))
})

test('valorDoVale: fixo, percentual do salário (arredonda ao centavo) e sem vale', () => {
  assert.equal(valorDoVale({ salarioCent: 2000_00, valeTipo: 'valor', valeValor: 500 }), 500_00)
  assert.equal(valorDoVale({ salarioCent: 2000_00, valeTipo: 'percentual', valeValor: 40 }), 800_00)
  assert.equal(valorDoVale({ salarioCent: 1234_56, valeTipo: 'percentual', valeValor: 33.33 }), 411_48) // 123456 × 3333 / 10000 = 41147,8
  assert.equal(valorDoVale({ salarioCent: 2000_00, valeTipo: 'nenhum', valeValor: 500 }), 0)
  assert.equal(valorDoVale({ salarioCent: 0, valeTipo: 'percentual', valeValor: 40 }), 0)
})

test('validarFuncionario: cadastro completo com salário e vale em %', () => {
  const r = validarFuncionario({ nome: ' Maria ', cpf: '529.982.247-25', salario: '2.100,50', diaSalario: '', valeTipo: 'percentual', valeValor: '40', valeDia: '', pixTipo: 'cpf', pixChave: '52998224725' }, true)
  assert.ok(r.ok)
  if (!r.ok) return
  assert.equal(r.dados.nome, 'Maria')
  assert.equal(r.dados.cpf, '52998224725')
  assert.equal(r.dados.salario, '2100.50')
  assert.equal(r.dados.dia_salario, 5)
  assert.equal(r.dados.vale_dia, 20)
  assert.equal(r.dados.vale_tipo, 'percentual')
  assert.equal(r.dados.vale_valor, '40.00')
  assert.equal(r.dados.pix_tipo, 'cpf')
})

test('validarFuncionario: sem permissão de salário, salário e valor do vale NUNCA entram nos dados', () => {
  const r = validarFuncionario({ nome: 'João', salario: '9999', valeTipo: 'valor', valeValor: '500' }, false)
  assert.ok(r.ok)
  if (!r.ok) return
  assert.ok(!('salario' in r.dados))
  assert.ok(!('vale_valor' in r.dados))
  assert.equal(JSON.stringify(r.dados).includes('9999'), false)
})

test('validarFuncionario: erros em português', () => {
  const ruim = (e: Parameters<typeof validarFuncionario>[0], padrao: RegExp) => {
    const r = validarFuncionario(e, true)
    assert.ok(!r.ok, JSON.stringify(e))
    if (!r.ok) assert.match(r.erros.join('|'), padrao)
  }
  ruim({ nome: 'A' }, /nome/)
  ruim({ nome: 'Fulano', cpf: '12345678900' }, /CPF/)
  ruim({ nome: 'Fulano', diaSalario: '32' }, /dia do salário/)
  ruim({ nome: 'Fulano', valeDia: '0' }, /dia do vale/)
  ruim({ nome: 'Fulano', valeTipo: 'valor', valeValor: '0' }, /valor do vale/)
  ruim({ nome: 'Fulano', valeTipo: 'percentual', valeValor: '150' }, /0 a 100/)
  ruim({ nome: 'Fulano', valeTipo: 'quinzena' }, /Tipo de vale/)
  ruim({ nome: 'Fulano', salario: 'abc' }, /Salário/)
  ruim({ nome: 'Fulano', pixTipo: 'foto' }, /Pix/)
  ruim({ nome: 'Fulano', admissao: '2026-05-01', demissao: '2026-04-01' }, /demissão/)
  ruim({ nome: 'Fulano', admissao: '2026-02-30' }, /admissão/)
})

test('proximaData: mês corrente se ainda não passou, senão o seguinte; dia 31 em mês curto = último dia', () => {
  assert.equal(proximaData(20, '2026-12-16'), '2026-12-20')
  assert.equal(proximaData(5, '2026-12-16'), '2027-01-05')
  assert.equal(proximaData(16, '2026-12-16'), '2026-12-16')
  assert.equal(proximaData(31, '2027-02-10'), '2027-02-28')
  assert.equal(proximaData(30, '2027-01-31'), '2027-02-28')
})

test('proximoPagamento: o mais perto entre vale e salário; inativo não tem', () => {
  const f = { ativo: true, diaSalario: 5, valeTipo: 'valor' as const, valeDia: 20 }
  assert.deepEqual(proximoPagamento(f, '2026-12-16'), { data: '2026-12-20', tipo: 'vale' })
  assert.deepEqual(proximoPagamento(f, '2026-12-21'), { data: '2027-01-05', tipo: 'salario' })
  assert.deepEqual(proximoPagamento({ ...f, valeTipo: 'nenhum' }, '2026-12-16'), { data: '2027-01-05', tipo: 'salario' })
  assert.equal(proximoPagamento({ ...f, ativo: false }, '2026-12-16'), null)
})

test('descreverVale: fixo, % e oculto', () => {
  assert.equal(descreverVale({ valeTipo: 'nenhum', valeValor: 0 }), 'sem vale')
  assert.equal(descreverVale({ valeTipo: 'percentual', valeValor: 40 }), '40%')
  assert.equal(descreverVale({ valeTipo: 'valor', valeValor: null }), VALOR_OCULTO)
  assert.match(descreverVale({ valeTipo: 'valor', valeValor: 500 }), /500,00/)
})

test('mascararValor: sem "Ver salarios", conta de funcionário perde TODOS os valores; as outras ficam', () => {
  const t = { id: 1, origem_tipo: 'funcionario', valor: 2100.5, valor_quitado: 100, restante: 2000.5, fornecedor_nome: 'Maria' }
  const m = mascararValor(false, t)
  assert.equal(m.valor, null)
  assert.equal(m.valor_quitado, null)
  assert.equal(m.restante, null)
  assert.equal(m.oculto, true)
  assert.equal(m.fornecedor_nome, 'Maria')
  assert.equal(JSON.stringify(m).includes('2100'), false)
  assert.equal(JSON.stringify(m).includes('2000'), false)
  const v = mascararValor(true, t)
  assert.equal(v.valor, 2100.5)
  assert.equal(v.oculto, false)
  const aluguel = mascararValor(false, { origem_tipo: 'recorrente', valor: 3500, valor_quitado: 0, restante: 3500 })
  assert.equal(aluguel.valor, 3500)
  assert.equal(aluguel.oculto, false)
})

test('somarComOculto: sem permissão a conta de funcionário fica fora da soma e avisa', () => {
  const l = [{ origem_tipo: 'funcionario', valor: 2000 }, { origem_tipo: 'recorrente', valor: 3500 }, { origem_tipo: 'manual', valor: 10.1 }]
  assert.deepEqual(somarComOculto(false, l), { total: 3510.1, incluiOculto: true })
  assert.deepEqual(somarComOculto(true, l), { total: 5510.1, incluiOculto: false })
  assert.deepEqual(somarComOculto(false, [{ origem_tipo: 'manual', valor: 5 }]), { total: 5, incluiOculto: false })
})

test('textoValor: null vira •••', () => {
  assert.equal(textoValor(null), VALOR_OCULTO)
  assert.match(textoValor(10), /10,00/)
})
