import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { agruparPorLocal, planejarDevolucao, refDevolucaoItem, validarItensEstorno } from './estorno-item-puro.ts'

test('devolve só o que saiu: pede mais do que saiu e volta o que saiu', () => {
  assert.deepEqual(planejarDevolucao(5, [{ local: 1, saiu: 3 }], new Map()), [{ local: 1, quantidade: 3 }])
})
test('desconta o que já voltou: estorno repetido não devolve de novo', () => {
  assert.deepEqual(planejarDevolucao(2, [{ local: 1, saiu: 2 }], new Map([[1, 2]])), [])
})
test('reparte entre locais na ordem e ignora local zerado', () => {
  assert.deepEqual(planejarDevolucao(3, [{ local: 1, saiu: 2 }, { local: 2, saiu: 5 }], new Map([[1, 2]])), [{ local: 2, quantidade: 3 }])
})
test('quantidade fracionada não acumula erro de ponto flutuante', () => {
  assert.deepEqual(planejarDevolucao(0.3, [{ local: 1, saiu: 0.1 + 0.2 }], new Map()), [{ local: 1, quantidade: 0.3 }])
})
test('agrupa saídas por local', () => {
  assert.deepEqual(agruparPorLocal([{ local: 1, quantidade: 1 }, { local: 1, quantidade: 2 }, { local: 2, quantidade: 1 }]), [{ local: 1, saiu: 3 }, { local: 2, saiu: 1 }])
})
test('ref do item é por pedido e item', () => {
  assert.equal(refDevolucaoItem('p', 'i'), 'p|est|i')
})
test('valida itens do corpo', () => {
  assert.equal(validarItensEstorno([{ codigo: 'a', quantidade: 1 }]), null)
  assert.ok(validarItensEstorno([]))
  assert.ok(validarItensEstorno([{ codigo: 'a', quantidade: 0 }]))
  assert.ok(validarItensEstorno([{ codigo: '', quantidade: 1 }]))
})
test('a rota recusa item em loja Omie antes de qualquer chamada ao Omie e o módulo do item nunca importa o Omie', () => {
  const rota = readFileSync(new URL('../../app/api/integracao/venda/estornar/route.ts', import.meta.url), 'utf8')
  assert.ok(rota.indexOf('parcial_nao_suportado') < rota.indexOf('estornarVenda(supabase, loja'))
  const mod = readFileSync(new URL('./estorno-item-proprio.ts', import.meta.url), 'utf8')
  assert.doesNotMatch(mod.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n'), /omie/i)
})
