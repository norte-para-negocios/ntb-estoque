import { test } from 'node:test'
import assert from 'node:assert/strict'
// @ts-expect-error: o node --test exige a extensão .ts
import { ABAS, ehContaDeFuncionario, executarEmLote, mascararDetalheEvento, motivoNaoAprovavel, motivoNaoPagavel, mascararPagamento, normalizarAba, normalizarForma, resumoLote } from './contas-pagar-puro.ts'

test('abas e formas: valor desconhecido cai no padrão', () => {
  assert.equal(normalizarAba('atrasadas'), 'atrasadas')
  assert.equal(normalizarAba('xyz'), 'abertas')
  assert.equal(normalizarAba(undefined), 'abertas')
  assert.equal(ABAS.length, 7)
  assert.equal(normalizarForma('pix'), 'pix')
  assert.equal(normalizarForma('cheque'), null)
})

test('conta de funcionário: pela origem ou pelo funcionario_id', () => {
  assert.ok(ehContaDeFuncionario({ origem_tipo: 'funcionario' }))
  assert.ok(ehContaDeFuncionario({ origem_tipo: 'manual', funcionario_id: 7 }))
  assert.ok(!ehContaDeFuncionario({ origem_tipo: 'manual', funcionario_id: null }))
  assert.ok(!ehContaDeFuncionario({}))
})

test('lote: faz todas, uma por vez e na ordem; ignora repetida', async () => {
  const ordem: number[] = []
  const r = await executarEmLote([3, 1, 3, 2], async (id) => { ordem.push(id); return { ok: true as const, id } })
  assert.deepEqual(ordem, [3, 1, 2])
  assert.equal(r.falhou, null)
  assert.equal(r.feitas.length, 3)
})

test('lote: para no 1º erro, informa as pagas e a que falhou, e não tenta o resto', async () => {
  const ordem: number[] = []
  const r = await executarEmLote([1, 2, 3, 4], async (id) => { ordem.push(id); return id === 3 ? { error: 'Conta aguardando aprovação' } : { ok: true as const } })
  assert.deepEqual(ordem, [1, 2, 3])
  assert.deepEqual(r.feitas.map((f) => f.id), [1, 2])
  assert.deepEqual(r.falhou, { id: 3, mensagem: 'Conta aguardando aprovação' })
  assert.deepEqual(r.naoTentadas, [4])
  const txt = resumoLote('paga', r, new Map([[1, 101], [2, 102], [3, 103], [4, 104]]))
  assert.match(txt, /Pagas: nº 101, nº 102/)
  assert.match(txt, /Parou na conta nº 103: Conta aguardando aprovação/)
  assert.match(txt, /Não tentadas: nº 104/)
})

test('lote: exceção também para; falha na primeira não paga nada', async () => {
  const r = await executarEmLote([5, 6], async () => { throw new Error('rede caiu') })
  assert.equal(r.feitas.length, 0)
  assert.deepEqual(r.falhou, { id: 5, mensagem: 'rede caiu' })
  assert.deepEqual(r.naoTentadas, [6])
  assert.match(resumoLote('paga', r), /Nenhuma foi feita/)
  const vazio = await executarEmLote([], async () => ({ ok: true }))
  assert.equal(vazio.falhou, null)
})

test('evento de conta de funcionário: sem Ver salarios só passam chaves seguras e nenhum valor', () => {
  const evs = [
    { valor: 3000, numero: 12, vencimento: '2026-12-05', fornecedor: 'Maria', origem: 'funcionario' },
    { principal: 100, juros: 1, desconto: 0, valor_pago: 101, conta_id: 4, data: '2026-12-05', status: 'pago', pagamento_id: 9 },
    { estimado: 2900, valor: 2800 },
    { antes: { valor: 1, vencimento: 'x' }, depois: { valor: 2 } },
    { valor_antes: 3000, valor: 2800, competencia: '2026-11', antes: 'nao_exige', depois: 'pendente', nivel: 1 },
    { motivo: 'lançado errado', campos: ['salario'] },
  ]
  const m = evs.map((e) => mascararDetalheEvento(e, true))
  const texto = JSON.stringify(m)
  for (const proibido of ['3000', '2900', '2800', '101', '"valor"', 'principal', 'juros', 'estimado', 'valor_antes']) assert.ok(!texto.includes(proibido), `vazou ${proibido}`)
  assert.deepEqual(m[0], { numero: 12, vencimento: '2026-12-05', fornecedor: 'Maria', origem: 'funcionario' })
  assert.deepEqual(m[1], { conta_id: 4, data: '2026-12-05', status: 'pago', pagamento_id: 9 })
  assert.deepEqual(m[3], {})
  assert.deepEqual(m[4], { competencia: '2026-11', antes: 'nao_exige', depois: 'pendente', nivel: 1 })
  assert.deepEqual(m[5], { motivo: 'lançado errado', campos: ['salario'] })
  // quem pode ver recebe tudo
  assert.deepEqual(mascararDetalheEvento(evs[0], false), evs[0])
  assert.deepEqual(mascararDetalheEvento(null, true), {})
})

test('pagamento de conta de funcionário: valores viram null', () => {
  const p = { id: 1, valor_principal: 100, juros: 2, desconto: 1, valor_pago: 101, conta_nome: 'Banco' }
  const m = mascararPagamento(p, true)
  assert.deepEqual([m.valor_principal, m.juros, m.desconto, m.valor_pago, m.oculto], [null, null, null, null, true])
  assert.equal(m.conta_nome, 'Banco')
  const v = mascararPagamento(p, false)
  assert.equal(v.valor_pago, 101); assert.equal(v.oculto, false)
})

test('seleção em lote: o que pode ser pago e aprovado', () => {
  const ok = { status: 'aberto', aprovacao: 'nao_exige', valor_a_confirmar: false, origem_tipo: 'manual' }
  assert.equal(motivoNaoPagavel(ok, false), null)
  assert.match(motivoNaoPagavel({ ...ok, status: 'pago' }, true) ?? '', /paga/)
  assert.match(motivoNaoPagavel({ ...ok, status: 'cancelado' }, true) ?? '', /cancelada/)
  assert.match(motivoNaoPagavel({ ...ok, aprovacao: 'pendente' }, true) ?? '', /aprovação/)
  assert.match(motivoNaoPagavel({ ...ok, aprovacao: 'reprovado' }, true) ?? '', /reprovada/)
  assert.match(motivoNaoPagavel({ ...ok, valor_a_confirmar: true }, true) ?? '', /confirmar/)
  const func = { ...ok, origem_tipo: 'funcionario' }
  assert.match(motivoNaoPagavel(func, false) ?? '', /Ver salários/)
  assert.equal(motivoNaoPagavel(func, true), null)
  assert.equal(motivoNaoAprovavel({ ...ok, aprovacao: 'pendente' }, false), null)
  assert.match(motivoNaoAprovavel(ok, true) ?? '', /não está aguardando/)
  assert.match(motivoNaoAprovavel({ ...func, aprovacao: 'pendente' }, false) ?? '', /Ver salários/)
  assert.equal(motivoNaoAprovavel({ ...func, aprovacao: 'pendente' }, true), null)
})
