import { test } from 'node:test'
import assert from 'node:assert/strict'
import { devolverProdutoCore, estornarItensCore, type PortasEstorno } from './estorno-item-core.ts'

// Ledger falso e idempotente pela chave (ref, produto, local, linha), como o registrar_movimento de verdade.
function ledgerFalso(opts: { receita?: boolean; falhaDesfazer?: number } = {}) {
  const entradas = new Map<string, number>()
  const producao = new Map<string, number>()
  const chamadasDesfazer: { produto: number; quantidade: number; linha: number; localPadrao: number }[] = []
  let falhasRestantes = opts.falhaDesfazer ?? 0
  const portas: PortasEstorno = {
    async entrada(b) {
      const k = `${b.ref}|${b.produto}|${b.local}|${b.linha}`
      if (entradas.has(k)) { assert.equal(entradas.get(k), b.quantidade, 'PF002: mesma chave com outra quantidade'); return { duplicado: true } }
      entradas.set(k, b.quantidade); return { duplicado: false }
    },
    async temFicha() { return opts.receita === true },
    async desfazerProducao(b) {
      chamadasDesfazer.push({ produto: b.produto, quantidade: b.quantidade, linha: b.linha, localPadrao: b.localPadrao })
      if (falhasRestantes > 0) { falhasRestantes--; throw new Error('falha ao desfazer a produção') }
      const k = `${b.ref}|prd|${b.produto}|${b.linha}`
      if (producao.has(k)) { assert.equal(producao.get(k), b.quantidade, 'PF002 na produção'); return }
      producao.set(k, b.quantidade)
    },
  }
  return { portas, entradas, producao, chamadasDesfazer }
}

const saidas2locais = [{ local: 1, saiu: 3 }, { local: 2, saiu: 4 }]

test('achado 1: repetição com a entrada já gravada ainda desfaz a produção que tinha falhado', async () => {
  const l = ledgerFalso({ receita: true, falhaDesfazer: 1 })
  await assert.rejects(devolverProdutoCore(l.portas, 10, 2, 'p|est|e1', 0, [{ local: 1, saiu: 5 }], new Map()), /desfazer/)
  assert.equal(l.entradas.size, 1)
  assert.equal(l.producao.size, 0)
  // repetição: ENT volta duplicada, mas a produção é desfeita agora
  const r = await devolverProdutoCore(l.portas, 10, 2, 'p|est|e1', 0, [{ local: 1, saiu: 5 }], new Map())
  assert.deepEqual(r, [{ local: 1, quantidade: 2, duplicado: true }])
  assert.equal(l.producao.size, 1)
})

test('achado 2: plano em dois locais desfaz a produção UMA vez, com a soma do plano', async () => {
  const l = ledgerFalso({ receita: true })
  const r = await devolverProdutoCore(l.portas, 10, 6, 'p|est|e1', 0, saidas2locais, new Map())
  assert.equal(r.length, 2)
  assert.deepEqual(l.chamadasDesfazer, [{ produto: 10, quantidade: 6, linha: 0, localPadrao: 1 }])
  // repetir: mesma chave, mesma quantidade, nada de PF002
  await devolverProdutoCore(l.portas, 10, 6, 'p|est|e1', 0, saidas2locais, new Map())
  assert.equal(l.producao.size, 1)
})

test('achado 2: produto sem ficha não desfaz produção', async () => {
  const l = ledgerFalso({ receita: false })
  await devolverProdutoCore(l.portas, 10, 6, 'p|est|e1', 0, saidas2locais, new Map())
  assert.equal(l.chamadasDesfazer.length, 0)
})

test('achado 3: dois itens do mesmo código no corpo não devolvem mais do que saiu', async () => {
  const l = ledgerFalso()
  const r = await estornarItensCore(l.portas, [{ codigo: 'A', quantidade: 3 }, { codigo: 'A', quantidade: 3 }], new Map([['A', 10]]), 'p|est|e1',
    new Map([[10, [{ local: 1, saiu: 4 }]]]), new Map())
  const total = r.devolvidos.reduce((a, d) => a + d.quantidade, 0)
  assert.equal(total, 4, 'saiu 4, pediu 3+3: devolve só 4')
  assert.deepEqual(r.devolvidos.map((d) => d.quantidade), [3, 1])
})

test('achado 3: repetição do mesmo corpo refaz o mesmo plano (tudo duplicado, nada a mais)', async () => {
  const l = ledgerFalso()
  const corpo = [{ codigo: 'A', quantidade: 3 }, { codigo: 'A', quantidade: 3 }]
  const args = () => [l.portas, corpo, new Map([['A', 10]]), 'p|est|e1', new Map([[10, [{ local: 1, saiu: 4 }]]]), new Map()] as const
  await estornarItensCore(...args())
  const r2 = await estornarItensCore(...args())
  assert.equal(r2.devolvidos.length, 0)
  assert.equal(r2.duplicados, 2)
  assert.equal(r2.ok, true)
})

test('item sem cadastro vira detalhe, não falha', async () => {
  const l = ledgerFalso()
  const r = await estornarItensCore(l.portas, [{ codigo: 'X', quantidade: 1 }], new Map(), 'p|est|e1', new Map(), new Map())
  assert.equal(r.ok, true)
  assert.match(r.detalhes[0], /sem cadastro/)
})
