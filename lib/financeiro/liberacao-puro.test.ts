import { test } from 'node:test'
import assert from 'node:assert/strict'
import { financasLiberado } from './liberacao-puro.ts'

test('dev vê sempre, com ou sem flag e em qualquer modo (como hoje)', () => {
  assert.equal(financasLiberado({ isDev: true, financasNovo: false, modoEstoque: 'omie' }), true)
  assert.equal(financasLiberado({ isDev: true, financasNovo: null, modoEstoque: null }), true)
  assert.equal(financasLiberado({ isDev: true, financasNovo: true, modoEstoque: 'proprio' }), true)
})

test('não dev só com a flag da loja E estoque próprio', () => {
  assert.equal(financasLiberado({ isDev: false, financasNovo: true, modoEstoque: 'proprio' }), true)
  assert.equal(financasLiberado({ isDev: false, financasNovo: true, modoEstoque: 'omie' }), false) // loja Omie paga pelo Omie
  assert.equal(financasLiberado({ isDev: false, financasNovo: false, modoEstoque: 'proprio' }), false) // loja real sem a flag: 404 como hoje
})

test('não dev: coluna ausente, erro de leitura ou dado faltando = desligado (falha fechada)', () => {
  assert.equal(financasLiberado({ isDev: false, financasNovo: null, modoEstoque: 'proprio' }), false)
  assert.equal(financasLiberado({ isDev: false, financasNovo: undefined, modoEstoque: 'proprio' }), false)
  assert.equal(financasLiberado({ isDev: false, financasNovo: true, modoEstoque: null }), false)
  assert.equal(financasLiberado({ isDev: false, financasNovo: true, modoEstoque: undefined }), false)
})
