import { test } from 'node:test'
import assert from 'node:assert/strict'
import { validarPedidoRefEstorno, escaparLike } from './pedido-ref-puro.ts'

test('validarPedidoRefEstorno: aceita UUID e id simples', () => {
  assert.equal(validarPedidoRefEstorno('3f2b8c1e-9d4a-4e7b-8a21-5c6d7e8f9a0b'), null)
  assert.equal(validarPedidoRefEstorno('PED-123'), null)
})

test('validarPedidoRefEstorno: recusa os casos maliciosos', () => {
  for (const ruim of ['x,id.gt.0', '%', '_', 'a|b', 'a.b', 'a)b', '', ' ', 'x'.repeat(101), 'a b', "a'b", 123, null, undefined, {}]) {
    assert.notEqual(validarPedidoRefEstorno(ruim), null, `deveria recusar ${JSON.stringify(ruim)}`)
  }
})

test('escaparLike: % _ e \\ viram literais', () => {
  assert.equal(escaparLike('a%b_c\\d'), 'a\\%b\\_c\\\\d')
  assert.equal(escaparLike('abc-1'), 'abc-1')
})
