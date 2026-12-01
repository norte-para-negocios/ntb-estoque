import { test } from 'node:test'
import assert from 'node:assert/strict'
import { validarCorpoEstorno } from './estorno-corpo-puro.ts'
import { validarItensEstorno } from './estorno-item-puro.ts'

const v = (b: { itens?: unknown; estornoRef?: unknown }) => validarCorpoEstorno(b, validarItensEstorno)

test('achado 11: estornoRef sem itens é 400 (não estorna a venda inteira)', () => {
  assert.match(v({ estornoRef: 'abcdef12-3456' }) ?? '', /junto com itens/)
})
test('venda inteira (sem itens nem estornoRef) passa', () => assert.equal(v({}), null))
test('parcial completo passa', () => assert.equal(v({ itens: [{ codigo: 'A', quantidade: 1 }], estornoRef: 'abcdef12-3456' }), null))
test('itens sem estornoRef ou com estornoRef curto: 400', () => {
  assert.match(v({ itens: [{ codigo: 'A', quantidade: 1 }] }) ?? '', /estornoRef obrigatório/)
  assert.match(v({ itens: [{ codigo: 'A', quantidade: 1 }], estornoRef: 'x' }) ?? '', /estornoRef obrigatório/)
})
test('itens inválidos: 400 com o motivo dos itens', () => assert.match(v({ itens: [], estornoRef: 'abcdef12-3456' }) ?? '', /itens/))
