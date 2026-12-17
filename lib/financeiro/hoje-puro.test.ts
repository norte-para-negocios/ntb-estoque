import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  agoraBahia, compararComSaldo, intervaloProximos, jaPassouDoAviso, lerResumo, linkDoBloco, MINUTO_DO_AVISO, montarBlocos, somarDiasISO, textoValorBloco,
  // @ts-expect-error: o node --test exige a extensão .ts
} from './hoje-puro.ts'

test('Bahia: o dia e a hora vêm do fuso America/Bahia, nunca do servidor (Berlim)', () => {
  // 2026-12-17 02:30 UTC = 16/12 23:30 na Bahia (UTC-3): o dia ainda é 16 e o aviso das 7h ainda não passou
  assert.deepEqual(agoraBahia(new Date('2026-12-17T02:30:00Z')), { data: '2026-12-16', minuto: 23 * 60 + 30 })
  // 2026-12-16 09:59 UTC = 06:59 Bahia (antes do aviso); 10:00 UTC = 07:00 Bahia (já vale)
  const antes = agoraBahia(new Date('2026-12-16T09:59:00Z'))
  const depois = agoraBahia(new Date('2026-12-16T10:00:00Z'))
  assert.equal(antes.data, '2026-12-16'); assert.equal(antes.minuto, 6 * 60 + 59); assert.ok(!jaPassouDoAviso(antes.minuto))
  assert.equal(depois.minuto, MINUTO_DO_AVISO); assert.ok(jaPassouDoAviso(depois.minuto))
  // meia-noite: 03:00 UTC = 00:00 Bahia, minuto 0 (não 1440)
  assert.deepEqual(agoraBahia(new Date('2026-12-16T03:00:00Z')), { data: '2026-12-16', minuto: 0 })
  assert.deepEqual(agoraBahia(new Date('2026-12-16T02:59:00Z')), { data: '2026-12-15', minuto: 23 * 60 + 59 })
})

test('datas: soma de dias e intervalo dos próximos 7 dias (amanhã até hoje + 7)', () => {
  assert.equal(somarDiasISO('2026-12-28', 7), '2027-01-04')
  assert.equal(somarDiasISO('2026-03-01', -1), '2026-02-28')
  assert.deepEqual(intervaloProximos('2026-12-16'), { de: '2026-12-17', ate: '2026-12-23' })
})

test('links: cada bloco leva à lista única já filtrada', () => {
  assert.equal(linkDoBloco('hoje', '2026-12-16'), '/financeiro/contas-pagar?aba=hoje')
  assert.equal(linkDoBloco('atrasadas', '2026-12-16'), '/financeiro/contas-pagar?aba=atrasadas')
  assert.equal(linkDoBloco('a_aprovar', '2026-12-16'), '/financeiro/contas-pagar?aba=a_aprovar')
  assert.equal(linkDoBloco('a_confirmar', '2026-12-16'), '/financeiro/contas-pagar?aba=a_confirmar')
  assert.equal(linkDoBloco('proximos', '2026-12-16'), '/financeiro/contas-pagar?de=2026-12-17&ate=2026-12-23')
})

test('lerResumo: lê a função, arredonda e trata o que falta como zero', () => {
  const r = lerResumo({ data: '2026-12-16', proximos_de: '2026-12-17', proximos_ate: '2026-12-23', hoje: { quantidade: 2, valor: '150.004', salarios: true }, atrasadas: { quantidade: '3', valor: 220, salarios: false } })
  assert.equal(r.hoje.quantidade, 2); assert.equal(r.hoje.valor, 150); assert.ok(r.hoje.salarios)
  assert.equal(r.atrasadas.quantidade, 3)
  assert.deepEqual(r.a_aprovar, { quantidade: 0, valor: 0, salarios: false })
  assert.equal(r.proximosAte, '2026-12-23')
  const vazio = lerResumo(null)
  assert.equal(vazio.hoje.quantidade, 0); assert.equal(vazio.proximosDe, '')
  assert.equal(lerResumo({ hoje: { quantidade: 'x', valor: 'y' } }).hoje.quantidade, 0)
})

test('montarBlocos: 5 blocos na ordem da tela, com rótulo e link', () => {
  const b = montarBlocos(lerResumo({ data: '2026-12-16', hoje: { quantidade: 1, valor: 10, salarios: false } }), '2026-12-16')
  assert.deepEqual(b.map((x: { chave: string }) => x.chave), ['hoje', 'atrasadas', 'a_aprovar', 'a_confirmar', 'proximos'])
  assert.equal(b[0].rotulo, 'Vence hoje'); assert.equal(b[0].quantidade, 1)
  assert.match(b[4].href, /de=2026-12-17&ate=2026-12-23/)
})

test('máscara: sem Ver salarios o texto só avisa "e salários" e nunca mostra salário; com a permissão não avisa', () => {
  const brl = (s: string) => s.replace(/\s/g, ' ')
  assert.equal(brl(textoValorBloco({ quantidade: 3, valor: 150, salarios: true }, false).valor), 'R$ 150,00')
  assert.equal(textoValorBloco({ quantidade: 3, valor: 150, salarios: true }, false).aviso, 'e salários (valor oculto)')
  // só salário no bloco: não mostra "R$ 0,00" (pareceria que não há nada a pagar)
  assert.deepEqual(textoValorBloco({ quantidade: 1, valor: 0, salarios: true }, false), { valor: '•••', aviso: 'só salários (valor oculto)' })
  // sem salário no bloco: normal
  assert.equal(textoValorBloco({ quantidade: 1, valor: 80, salarios: false }, false).aviso, null)
  // com a permissão: o número que vier (já com salário) e sem aviso
  assert.equal(textoValorBloco({ quantidade: 1, valor: 927.77, salarios: true }, true).aviso, null)
  assert.match(textoValorBloco({ quantidade: 1, valor: 927.77, salarios: true }, true).valor, /927,77/)
})

test('a pagar × saldo: centavos exatos e cobre/não cobre', () => {
  assert.deepEqual(compararComSaldo(150, 1000), { aPagar: 150, saldo: 1000, sobra: 850, cobre: true })
  assert.equal(compararComSaldo(150, 150).cobre, true)
  const falta = compararComSaldo(0.3, 0.1 + 0.1)
  assert.equal(falta.cobre, false); assert.equal(falta.sobra, -0.1)
  assert.equal(compararComSaldo(200, -50).cobre, false)
})
