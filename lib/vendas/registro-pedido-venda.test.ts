import { test } from 'node:test'
import assert from 'node:assert/strict'
import { normalizarPedidoRef, montarStatusPedido, ehTabelaAusente, situacaoAtualDoItem, aplicarSituacaoAtual, juntarSituacoesDoCodigo, refDaFilaOp } from './registro-pedido-venda.ts'

const marcos = { primeiro: '2026-11-03T10:00:00Z', ultimo: '2026-11-03T12:00:00Z' }

test('normalizarPedidoRef: minúsculas e sem espaço; vazio/inválido = null', () => {
  assert.equal(normalizarPedidoRef('  ABC-1 '), 'abc-1')
  assert.equal(normalizarPedidoRef(''), null)
  assert.equal(normalizarPedidoRef('   '), null)
  assert.equal(normalizarPedidoRef(123), null)
  assert.equal(normalizarPedidoRef('x'.repeat(201)), null)
})

test('sem registro: não processado, nada em andamento, marcos repassados', () => {
  const s = montarStatusPedido('p1', [], marcos)
  assert.equal(s.versao, 1)
  assert.equal(s.processado, false)
  assert.equal(s.emAndamento, false)
  assert.deepEqual(s.envios, [])
  assert.deepEqual(s.itens, [])
  assert.equal(s.primeiroRegistro, marcos.primeiro)
  assert.equal(s.ultimoRegistro, marcos.ultimo)
})

test('envio concluído: resultado por item na mesma ordem, resumo com nCodOP', () => {
  const s = montarStatusPedido('p1', [{
    recebido_em: '2026-11-03T11:00:00Z', concluido_em: '2026-11-03T11:03:00Z', itens: ['A', 'B'],
    resultados: [{ codigo: 'A', ok: true, nCodOP: 9, op: 'criada', baixa: 'Concluido' }, { codigo: 'B', ok: true, op: 'sem_estrutura', baixa: 'Concluido' }],
  }], marcos)
  assert.equal(s.processado, true)
  assert.equal(s.emAndamento, false)
  assert.deepEqual(s.itens, [{ codigo: 'A', nCodOP: 9 }, { codigo: 'B' }])
  assert.equal(s.envios[0].itens[0].ok, true)
  assert.equal(s.envios[0].itens[1].op, 'sem_estrutura')
})

test('envio sem conclusão: em andamento e itens sem resultado', () => {
  const s = montarStatusPedido('p1', [{ recebido_em: '2026-11-03T11:00:00Z', concluido_em: null, itens: ['A'], resultados: null }], marcos)
  assert.equal(s.processado, false)
  assert.equal(s.emAndamento, true)
  assert.deepEqual(s.envios[0].itens, [{ codigo: 'A' }])
  assert.deepEqual(s.itens, [])
})

test('resultado com código diferente na posição não é usado', () => {
  const s = montarStatusPedido('p1', [{
    recebido_em: '2026-11-03T11:00:00Z', concluido_em: '2026-11-03T11:01:00Z', itens: ['A'], resultados: [{ codigo: 'Z', ok: true }],
  }], marcos)
  assert.deepEqual(s.envios[0].itens, [{ codigo: 'A' }])
})

test('vários envios ficam em ordem de chegada; resumo usa o último concluído', () => {
  const s = montarStatusPedido('p1', [
    { recebido_em: '2026-11-03T11:30:00Z', concluido_em: '2026-11-03T11:31:00Z', itens: ['A'], resultados: [{ codigo: 'A', ok: true, nCodOP: 2 }] },
    { recebido_em: '2026-11-03T11:00:00Z', concluido_em: '2026-11-03T11:01:00Z', itens: ['A', 'B'], resultados: [{ codigo: 'A', ok: false, op: 'pulada' }, { codigo: 'B', ok: true }] },
  ], marcos)
  assert.deepEqual(s.envios.map((e) => e.recebidoEm), ['2026-11-03T11:00:00Z', '2026-11-03T11:30:00Z'])
  assert.deepEqual(s.itens, [{ codigo: 'A', nCodOP: 2 }, { codigo: 'B' }])
})

test('ehTabelaAusente', () => {
  assert.equal(ehTabelaAusente({ code: '42P01', message: 'relation "venda_integracao_pedidos" does not exist' }), true)
  assert.equal(ehTabelaAusente({ code: 'PGRST205', message: "Could not find the table 'public.venda_integracao_pedidos'" }), true)
  assert.equal(ehTabelaAusente({ code: '23505', message: 'duplicate' }), false)
  assert.equal(ehTabelaAusente(null), false)
})

// ---------- situação ATUAL do item (ticket 34, F-09): o cron do ERP conclui depois o que ficou em Erro / na fila ----------
test('situacaoAtualDoItem: a saída vem do estado atual do movimento', () => {
  assert.deepEqual(situacaoAtualDoItem({ op: 'criada', baixa: 'Erro' }, { saidaStatus: 'Concluido', vinculoEstado: 'concluida', filaOp: null }), { baixa: 'Concluido' })
  assert.deepEqual(situacaoAtualDoItem({ op: 'criada', baixa: 'Erro' }, { saidaStatus: 'Erro', vinculoEstado: 'concluida', filaOp: null }), { baixa: 'Erro' })
  assert.deepEqual(situacaoAtualDoItem({ op: 'sem_estrutura', baixa: 'Sem CMC' }, { saidaStatus: 'Concluido', vinculoEstado: null, filaOp: null }), { baixa: 'Concluido' })
})

test('situacaoAtualDoItem: OP que estava na fila só vira criada com a OP concluída (vínculo ou fila)', () => {
  assert.deepEqual(situacaoAtualDoItem({ op: 'na_fila', baixa: 'Concluido' }, { saidaStatus: 'Concluido', vinculoEstado: 'concluida', filaOp: 'Pendente' }), { baixa: 'Concluido', op: 'criada' })
  assert.deepEqual(situacaoAtualDoItem({ op: 'na_fila', baixa: 'Concluido' }, { saidaStatus: null, vinculoEstado: null, filaOp: 'Concluido' }), { op: 'criada' })
  // ainda pendente/criada-não-concluída/estornada: continua o que estava (não inventa conclusão)
  assert.equal(situacaoAtualDoItem({ op: 'na_fila' }, { saidaStatus: null, vinculoEstado: 'criada', filaOp: 'Pendente' }), null)
  assert.equal(situacaoAtualDoItem({ op: 'na_fila' }, { saidaStatus: null, vinculoEstado: 'estornada', filaOp: 'Erro' }), null)
  // OP que não estava na fila nunca muda de op
  assert.equal((situacaoAtualDoItem({ op: 'criada', baixa: 'Erro' }, { saidaStatus: 'Concluido', vinculoEstado: 'concluida', filaOp: 'Concluido' }) ?? {}).op, undefined)
})

test('situacaoAtualDoItem: sem movimento nem OP conhecidos (serviço, modo próprio) = sem situação', () => {
  assert.equal(situacaoAtualDoItem({ op: 'sem_estrutura', baixa: 'Serviço (sem estoque)' }, { saidaStatus: null, vinculoEstado: null, filaOp: null }), null)
})

test('aplicarSituacaoAtual: só o último envio concluído do item leva `atual`, o resto fica como estava', () => {
  const s = montarStatusPedido('p1', [
    { recebido_em: '2026-11-03T11:00:00Z', concluido_em: '2026-11-03T11:01:00Z', itens: ['A'], resultados: [{ codigo: 'A', ok: false, op: 'pulada', baixa: 'pulada' }] },
    { recebido_em: '2026-11-03T12:00:00Z', concluido_em: '2026-11-03T12:01:00Z', itens: ['A', 'B'], resultados: [{ codigo: 'A', ok: true, op: 'criada', baixa: 'Erro' }, { codigo: 'B', ok: true, op: 'sem_estrutura', baixa: 'Concluido' }] },
    { recebido_em: '2026-11-03T12:05:00Z', concluido_em: null, itens: ['A'], resultados: null },
  ], marcos)
  const r = aplicarSituacaoAtual(s, new Map([['A', { baixa: 'Concluido' }]]))
  assert.equal(r.envios[0].itens[0].atual, undefined)
  assert.deepEqual(r.envios[1].itens[0].atual, { baixa: 'Concluido' })
  assert.equal(r.envios[1].itens[1].atual, undefined)
  assert.equal(r.envios[2].itens[0].atual, undefined)       // envio sem conclusão nunca leva situação
  assert.equal(r.envios[1].itens[0].baixa, 'Erro')           // o que o ERP respondeu na hora não é apagado
  assert.equal(s.envios[1].itens[0].atual, undefined)        // a entrada não é alterada
})

test('achado 4: mesmo código duas vezes junta pelo PIOR estado, nunca pelo último', () => {
  const ok = { atual: { baixa: 'Concluido', op: 'criada' as const } }
  const erro = { atual: { baixa: 'Erro' } }
  // o último estar bom não esconde o primeiro com erro (e a ordem não importa)
  assert.deepEqual(juntarSituacoesDoCodigo([erro, ok]), { baixa: 'Erro' })
  assert.deepEqual(juntarSituacoesDoCodigo([ok, erro]), { baixa: 'Erro' })
  // as duas boas: conclui
  assert.deepEqual(juntarSituacoesDoCodigo([ok, ok]), { baixa: 'Concluido', op: 'criada' })
})

test('achado 4: ocorrência sem estado atual impede confirmar a baixa do código; uma só ocorrência fica como estava', () => {
  const bom = { atual: { baixa: 'Concluido' } }
  const semInfo = { atual: null }
  assert.equal(juntarSituacoesDoCodigo([bom, semInfo]), null)
  assert.deepEqual(juntarSituacoesDoCodigo([bom]), { baixa: 'Concluido' })
  assert.equal(juntarSituacoesDoCodigo([semInfo]), null)
  assert.equal(juntarSituacoesDoCodigo([]), null)
})

test('achado 4: op criada só se TODAS as ocorrências subiram para criada', () => {
  const sobe = { atual: { op: 'criada' as const, baixa: 'Concluido' } }
  const naoSobe = { atual: { baixa: 'Concluido' } }
  assert.deepEqual(juntarSituacoesDoCodigo([sobe, naoSobe]), { baixa: 'Concluido' })
})

test('achado 5: ref da fila de OP é gravada normalizada (igual ao que o GET consulta)', () => {
  assert.equal(refDaFilaOp('  ABC-1 '), 'abc-1')
  assert.equal(refDaFilaOp(null), null)
  assert.equal(refDaFilaOp(''), '')
})
