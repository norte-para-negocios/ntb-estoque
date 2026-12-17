import { test } from 'node:test'
import assert from 'node:assert/strict'
import { contasDoFuncionario, lerFuncionario, listarFuncionarios } from './funcionarios-consultas.ts'
import type { Db } from './consultas.ts'

// Cliente falso: guarda as colunas pedidas e devolve a resposta combinada (como o banco, a linha traz só o que foi selecionado).
type Resp = { data: unknown; error: { code?: string; message: string } | null }
function falso(linhas: Record<string, unknown>[], resp?: Resp) {
  const pedidos: string[] = []
  const db = {
    from: () => {
      const cadeia: Record<string, unknown> = {}
      const r = resp ?? { data: linhas, error: null }
      for (const m of ['eq', 'neq', 'order', 'limit']) cadeia[m] = () => cadeia
      cadeia.select = (cols: string) => {
        pedidos.push(cols)
        const colunas = cols.split(',').map((c) => c.trim())
        const filtradas = linhas.map((l) => Object.fromEntries(Object.entries(l).filter(([k]) => colunas.includes(k))))
        cadeia.then = (ok: (v: Resp) => unknown) => ok(resp ?? { data: filtradas, error: null })
        cadeia.maybeSingle = () => Promise.resolve(resp ?? { data: filtradas[0] ?? null, error: null })
        return cadeia
      }
      return cadeia
    },
    rpc: () => { throw new Error('não usa rpc') },
  }
  return { db: db as unknown as Db, pedidos }
}

const linha = { id: 1, nome: 'Maria', cpf: '52998224725', ativo: true, fornecedor_id: 9, dia_salario: 5, vale_tipo: 'percentual', vale_dia: 20,
  salario: '2100.50', vale_valor: '40.00' }

test('sem "Ver salarios": salario e vale_valor nem são pedidos ao banco e não saem do loader', async () => {
  const { db, pedidos } = falso([linha])
  const r = await listarFuncionarios(db, 19, false)
  assert.ok(!/salario|vale_valor/.test(pedidos[0].replace('dia_salario', '')), `colunas pedidas: ${pedidos[0]}`)
  assert.equal(r.funcionarios[0].salario, null)
  assert.equal(r.funcionarios[0].valeValor, null)
  assert.equal(r.funcionarios[0].salarioOculto, true)
  assert.equal(JSON.stringify(r).includes('2100'), false)
  const f = await lerFuncionario(db, 19, 1, false)
  assert.equal(f?.salario, null)
  assert.equal(JSON.stringify(f).includes('2100'), false)
})

test('com "Ver salarios": traz salário e vale em número', async () => {
  const { db, pedidos } = falso([linha])
  const r = await listarFuncionarios(db, 19, true)
  assert.match(pedidos[0], /salario, vale_valor/)
  assert.equal(r.funcionarios[0].salario, 2100.5)
  assert.equal(r.funcionarios[0].valeValor, 40)
  assert.equal(r.funcionarios[0].salarioOculto, false)
  assert.equal(r.funcionarios[0].diaSalario, 5)
})

test('defesa em profundidade: mesmo se a linha trouxer o salário, sem permissão ele é descartado', async () => {
  const { db } = falso([linha], { data: [linha], error: null })
  const r = await listarFuncionarios(db, 19, false)
  assert.equal(r.funcionarios[0].salario, null)
  assert.equal(r.funcionarios[0].valeValor, null)
})

test('sem migration vira aviso; erro real lança', async () => {
  assert.deepEqual(await listarFuncionarios(falso([], { data: null, error: { code: '42P01', message: 'x' } }).db, 19, true), { funcionarios: [], semMigration: true })
  await assert.rejects(listarFuncionarios(falso([], { data: null, error: { code: '57014', message: 'x' } }).db, 19, true), /funcionários/)
})

test('contasDoFuncionario: sem permissão os valores saem null já no loader', async () => {
  const conta = { id: 3, numero: 12, data_vencimento: '2026-12-05', status: 'aberto', origem_tipo: 'funcionario', valor_a_confirmar: true, funcionario_tipo: 'salario', valor: '2000', valor_quitado: '0' }
  const sem = await contasDoFuncionario(falso([conta]).db, 19, 1, false)
  assert.equal(sem[0].valor, null)
  assert.equal(sem[0].restante, null)
  assert.equal(sem[0].oculto, true)
  assert.equal(JSON.stringify(sem).includes('2000'), false)
  const com = await contasDoFuncionario(falso([conta]).db, 19, 1, true)
  assert.equal(com[0].valor, 2000)
  assert.equal(com[0].restante, 2000)
  assert.equal(com[0].oculto, false)
  assert.equal(com[0].funcionario_tipo, 'salario')
  assert.deepEqual(await contasDoFuncionario(falso([], { data: null, error: { code: '42703', message: 'coluna' } }).db, 19, 1, true), [])
})
