import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { ABAS_FINANCEIRO, PERMISSOES_DAS_ABAS, abaAtiva, abasVisiveis } from './abas-puro.ts'
import { CATALOGO_PERMISSOES } from '../permissoes-catalogo.ts'

test('são 6 abas fixas na ordem do menu, mais a engrenagem Cadastros', () => {
  assert.deepEqual(ABAS_FINANCEIRO.map((a) => a.rotulo), ['Hoje', 'Contas a pagar', 'Funcionários', 'Contas a receber', 'Bancos', 'Relatórios', 'Cadastros'])
  assert.deepEqual(ABAS_FINANCEIRO.filter((a) => a.engrenagem).map((a) => a.id), ['cadastros'])
})

test('toda permissão citada pelas abas existe no catálogo', () => {
  const nomes = new Set(CATALOGO_PERMISSOES.flatMap((g) => g.permissoes.map((p) => p.nome)))
  for (const p of PERMISSOES_DAS_ABAS) assert.ok(nomes.has(p), `permissão fora do catálogo: ${p}`)
})

test('abaAtiva: as telas antigas ficam dentro da aba nova; /financeiro só casa exato', () => {
  assert.equal(abaAtiva('/financeiro'), 'hoje')
  assert.equal(abaAtiva('/financeiro/'), 'hoje')
  assert.equal(abaAtiva('/financeiro/contas-pagar'), 'pagar')
  assert.equal(abaAtiva('/financeiro/contas-pagar/123'), 'pagar')
  assert.equal(abaAtiva('/financeiro/contas-pagar/nova'), 'pagar')
  assert.equal(abaAtiva('/financeiro/notas-sem-conta'), 'pagar')
  assert.equal(abaAtiva('/financeiro/notas-desfeitas'), 'pagar')
  assert.equal(abaAtiva('/financeiro/funcionarios'), 'funcionarios')
  assert.equal(abaAtiva('/financeiro/contas-receber'), 'receber')
  assert.equal(abaAtiva('/financeiro/contas-correntes'), 'bancos')
  assert.equal(abaAtiva('/financeiro/extrato'), 'bancos')
  assert.equal(abaAtiva('/financeiro/lancamentos'), 'bancos')
  assert.equal(abaAtiva('/financeiro/fluxo-caixa'), 'relatorios')
  assert.equal(abaAtiva('/financeiro/dre'), 'relatorios')
  assert.equal(abaAtiva('/financeiro/categorias'), 'cadastros')
  assert.equal(abaAtiva('/financeiro/familias'), 'cadastros')
  assert.equal(abaAtiva('/financeiro/formas-recebimento'), 'cadastros')
  assert.equal(abaAtiva('/financeiro/recorrentes'), 'cadastros')
  assert.equal(abaAtiva('/financeiro/aprovacoes'), 'cadastros')
  assert.equal(abaAtiva('/financeiro/coisa-que-nao-existe'), null)
  assert.equal(abaAtiva('/home'), null)
})

test('toda página de app/(app)/financeiro pertence a uma aba (nenhuma tela antiga fica órfã)', () => {
  const dir = join(import.meta.dirname, '..', '..', 'app', '(app)', 'financeiro')
  const pastas = readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)
  for (const p of pastas) {
    if (!existsSync(join(dir, p, 'page.tsx'))) continue
    assert.ok(abaAtiva(`/financeiro/${p}`), `/financeiro/${p} não pertence a nenhuma aba`)
  }
  assert.ok(existsSync(join(dir, 'page.tsx')), '/financeiro (Hoje) precisa de page.tsx')
})

test('abasVisiveis: mostra só a aba de que o usuário tem alguma permissão', () => {
  assert.deepEqual(abasVisiveis(new Set()).map((a) => a.id), [])
  assert.deepEqual(abasVisiveis(new Set(['Financeiro - Contas a pagar'])).map((a) => a.id), ['hoje', 'pagar'])
  assert.deepEqual(abasVisiveis(new Set(['Financeiro - Funcionarios'])).map((a) => a.id), ['funcionarios'])
  assert.deepEqual(abasVisiveis(new Set(['Financeiro - Contas correntes'])).map((a) => a.id), ['bancos', 'relatorios'])
  assert.deepEqual(abasVisiveis(new Set(['Financeiro - Contas recorrentes'])).map((a) => a.id), ['cadastros'])
  assert.equal(abasVisiveis(new Set(PERMISSOES_DAS_ABAS)).length, 7)
})
