import { test } from 'node:test'
import assert from 'node:assert/strict'
// @ts-expect-error: o node --test exige a extensão .ts
import { detalheContaPagar, extratoContaMascarado, listarAprovacoesMascaradas, listarContasPagar, pagamentoEhDeFuncionario, tituloEhDeFuncionario } from './contas-pagar-consultas.ts'

type Resp = { data: unknown; error: null | { code?: string; message: string } }
function falso(opts: { rpc?: Record<string, unknown>; tabelas?: Record<string, unknown[]> }) {
  const chamadas: { fn: string; args: unknown }[] = []
  const tab = (nome: string) => {
    const f: Record<string, unknown> = {}
    let linhas = [...((opts.tabelas ?? {})[nome] ?? [])] as Record<string, unknown>[]
    const q = {
      select: () => q, eq: (c: string, v: unknown) => { linhas = linhas.filter((l) => l[c] == v); return q },
      in: (c: string, vs: unknown[]) => { linhas = linhas.filter((l) => vs.includes(l[c])); return q },
      maybeSingle: async (): Promise<Resp> => ({ data: linhas[0] ?? null, error: null }),
      then: (ok: (r: Resp) => unknown) => Promise.resolve({ data: linhas, error: null } as Resp).then(ok),
    }
    void f
    return q
  }
  return {
    chamadas,
    db: {
      rpc: async (fn: string, args: unknown): Promise<Resp> => { chamadas.push({ fn, args }); const r = (opts.rpc ?? {})[fn]; return { data: r ?? null, error: null } },
      from: (t: string) => tab(t),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any,
  }
}

const LINHA = (extra: Record<string, unknown>) => ({
  id: 1, numero: 10, fornecedor_id: 1, fornecedor_nome: 'Fulano', documento: null, parcela: 1, total_parcelas: 1, valor: 2800, valor_quitado: 0, restante: 2800,
  data_vencimento: '2026-12-05', data_competencia: '2026-11-01', categoria_id: 1, categoria_nome: 'Salários', status: 'aberto', situacao: 'aberto',
  origem_tipo: 'funcionario', origem_id: 1, funcionario_id: 7, funcionario_tipo: 'salario', aprovacao: 'nao_exige', aprovacao_nivel: 0, valor_a_confirmar: true,
  conta_prevista_id: null, conta_prevista_nome: null, forma_prevista: 'pix', tem_codigo_barras: false, tem_pix: true, ...extra,
})
const TOT = { quantidade: 2, valor_total: 3000, valor_pago: 0, valor_restante: 3000, valor_atrasado: 0, quantidade_atrasada: 0, quantidade_funcionario: 1 }
const ABAS = { hoje: 1, atrasadas: 0, a_aprovar: 0, a_confirmar: 1, abertas: 2, pagas: 0, todas: 2 }

test('lista: sem Ver salarios o valor da conta de funcionário é null MESMO que o banco mande; totais seguem e avisam', async () => {
  const f = falso({ rpc: { fin_titulos_pagar_lista: { itens: [LINHA({}), LINHA({ id: 2, origem_tipo: 'manual', funcionario_id: null, valor: 200, restante: 200 })], totais: TOT, abas: ABAS } } })
  const r = await listarContasPagar(f.db, 19, { aba: 'abertas' }, '2026-12-16', 50, 0, false)
  assert.equal(r.itens[0].valor, null); assert.equal(r.itens[0].restante, null); assert.equal(r.itens[0].oculto, true)
  assert.equal(r.itens[1].valor, 200); assert.equal(r.itens[1].oculto, false)
  assert.equal(r.totais.valor_restante, 3000); assert.ok(r.totais.incluiSalarios)
  assert.equal(r.abas.a_confirmar, 1)
  assert.ok(!JSON.stringify(r).includes('2800'), 'o valor do salário não pode aparecer em nenhum lugar do resultado')
  const args = f.chamadas[0].args as { p_filtros: { ver_salarios: boolean; aba: string } }
  assert.equal(args.p_filtros.ver_salarios, false)
})

test('lista: com Ver salarios mostra o valor e não avisa', async () => {
  const f = falso({ rpc: { fin_titulos_pagar_lista: { itens: [LINHA({})], totais: TOT, abas: ABAS } } })
  const r = await listarContasPagar(f.db, 19, { aba: 'qualquer' as never }, '2026-12-16', 50, 0, true)
  assert.equal(r.itens[0].valor, 2800); assert.ok(!r.totais.incluiSalarios)
  assert.equal((f.chamadas[0].args as { p_filtros: { ver_salarios: boolean; aba: string } }).p_filtros.ver_salarios, true)
  assert.equal((f.chamadas[0].args as { p_filtros: { aba: string } }).p_filtros.aba, 'abertas')
})

test('lista: sem a migration vira aviso, não erro', async () => {
  const db = { rpc: async () => ({ data: null, error: { code: 'PGRST202', message: 'x' } }), from: () => ({}) } as never
  const r = await listarContasPagar(db, 19, {}, '2026-12-16', 50, 0, true)
  assert.match(r.erro ?? '', /488/)
})

const DET = (extra: Record<string, unknown> = {}) => ({
  titulo: { id: 5, numero: 3, fornecedor_id: 1, fornecedor_nome: 'Maria', documento: null, parcela: 1, total_parcelas: 1, valor: 3000, valor_quitado: 100, restante: 2900,
    observacao: 'Gratificação 777', assinatura: 'md5segredo', chave_idempotencia: 'k', status: 'parcial', situacao: 'parcial', origem_tipo: 'funcionario', funcionario_id: 7,
    data_vencimento: '2026-12-05', data_competencia: '2026-11-01', pix_chave: 'maria@x.com', conta_prevista_id: 4, ...extra },
  pagamentos: [{ id: 1, conta_id: 4, conta_nome: 'Banco', valor_principal: 100, juros: 0, desconto: 0, valor_pago: 100, data_pagamento: '2026-12-01' }],
  eventos: [{ tipo: 'incluido', detalhe: { numero: 3, valor: 3000, vencimento: '2026-12-05' }, user_nome: 'X', created_at: '2026-11-30T00:00:00Z' },
    { tipo: 'valor_confirmado', detalhe: { estimado: 2900, valor: 3000 }, user_nome: 'X', created_at: '2026-12-01T00:00:00Z' }],
})

test('ficha: sem Ver salarios nada de valor sai (título, pagamentos, eventos, observação, campos internos)', async () => {
  const f = falso({ rpc: { fin_titulo_pagar_detalhe: DET() }, tabelas: { fin_contas_correntes: [{ id: 4, loja_id: 19, nome: 'Banco A' }] } })
  const r = await detalheContaPagar(f.db, 19, 5, '2026-12-16', false)
  assert.ok(r)
  const txt = JSON.stringify(r)
  for (const proibido of ['3000', '2900', '"valor":100', '777', 'md5segredo']) assert.ok(!txt.includes(proibido), `vazou ${proibido}`)
  assert.equal(r.titulo.valor, null); assert.equal(r.titulo.oculto, true)
  assert.equal(r.pagamentos[0].valor_pago, null)
  assert.deepEqual(r.eventos[0].detalhe, { numero: 3, vencimento: '2026-12-05' })
  assert.equal(r.titulo.conta_prevista_nome, 'Banco A')
  assert.equal(r.titulo.pix_chave, 'maria@x.com') // quem paga precisa do Pix
})

test('ficha: com Ver salarios, e conta que não é de funcionário, mostram tudo', async () => {
  const f = falso({ rpc: { fin_titulo_pagar_detalhe: DET() } })
  const r = await detalheContaPagar(f.db, 19, 5, '2026-12-16', true)
  assert.equal(r?.titulo.valor, 3000); assert.equal(r?.pagamentos[0].valor_pago, 100); assert.equal(r?.eventos[1].detalhe.estimado, 2900)
  const g = falso({ rpc: { fin_titulo_pagar_detalhe: DET({ origem_tipo: 'manual', funcionario_id: null }) } })
  const s = await detalheContaPagar(g.db, 19, 5, '2026-12-16', false)
  assert.equal(s?.titulo.valor, 3000); assert.equal(s?.titulo.oculto, false)
  const h = falso({ rpc: { fin_titulo_pagar_detalhe: null } })
  assert.equal(await detalheContaPagar(h.db, 19, 5, '2026-12-16', false), null)
})

test('aprovações: conta de funcionário sem Ver salarios sai com valor null', async () => {
  const item = (extra: Record<string, unknown>) => ({ id: 1, numero: 1, fornecedor_nome: 'F', documento: null, parcela: 1, total_parcelas: 1, valor: 2800, data_vencimento: '2026-12-05',
    categoria_nome: null, origem_tipo: 'funcionario', origem_id: 1, status: 'aberto', situacao: 'aberto', aprovacao: 'pendente', aprovacao_nivel: 2, aprovacao_em: null,
    aprovacao_por_nome: null, aprovacao_motivo: null, criado_por: null, criado_por_nome: null, valor_a_confirmar: false, observacao: 'vale 500', ...extra })
  const f = falso({ rpc: { fin_titulos_aprovacao_listar: [item({}), item({ id: 2, origem_tipo: 'manual', valor: 9000 })] } })
  const r = await listarAprovacoesMascaradas(f.db, 19, 'pendente', false)
  assert.equal(r.itens[0].valor, null); assert.equal(r.itens[0].observacao, null); assert.equal(r.itens[0].oculto, true)
  assert.equal(r.itens[1].valor, 9000)
  assert.ok(!JSON.stringify(r).includes('2800'))
  assert.equal((await listarAprovacoesMascaradas(f.db, 19, 'pendente', true)).itens[0].valor, 2800)
})

test('extrato: pagamento de conta de funcionário sem Ver salarios sai sem valor e sem saldo; as outras linhas ficam', async () => {
  const lin = (id: number, origem_id: number, valor: number) => ({ id, data: '2026-12-01', tipo: 'saida', valor, descricao: 'Pagamento', origem_tipo: 'pagamento', origem_id, estorno_de: null, saldo_apos: 1000 - valor })
  const f = falso({
    rpc: { fin_extrato: { saldo_anterior: 1000, saldo_final: 100, itens: [lin(1, 11, 2800), lin(2, 12, 100)] } },
    tabelas: { fin_pagamentos: [{ id: 11, loja_id: 19, titulo_id: 5 }, { id: 12, loja_id: 19, titulo_id: 6 }],
      fin_titulos_pagar: [{ id: 5, loja_id: 19, funcionario_id: 7, origem_tipo: 'funcionario' }, { id: 6, loja_id: 19, funcionario_id: null, origem_tipo: 'manual' }] },
  })
  const r = await extratoContaMascarado(f.db, 19, 1, null, null, false)
  assert.ok(r)
  assert.equal(r.itens[0].valor, null); assert.equal(r.itens[0].saldo_apos, null); assert.equal(r.itens[0].oculto, true)
  assert.equal(r.itens[1].valor, 100); assert.equal(r.itens[1].oculto, false)
  const v = await extratoContaMascarado(f.db, 19, 1, null, null, true)
  assert.equal(v?.itens[0].valor, 2800)
})

test('ações: conta e pagamento de funcionário são reconhecidos (e inexistente = null)', async () => {
  const f = falso({ tabelas: {
    fin_titulos_pagar: [{ id: 5, loja_id: 19, funcionario_id: 7, origem_tipo: 'funcionario' }, { id: 6, loja_id: 19, funcionario_id: null, origem_tipo: 'manual' }],
    fin_pagamentos: [{ id: 11, loja_id: 19, titulo_id: 5 }, { id: 12, loja_id: 19, titulo_id: 6 }] } })
  assert.equal(await tituloEhDeFuncionario(f.db, 19, 5), true)
  assert.equal(await tituloEhDeFuncionario(f.db, 19, 6), false)
  assert.equal(await tituloEhDeFuncionario(f.db, 19, 99), null)
  assert.equal(await tituloEhDeFuncionario(f.db, 20, 5), null) // outra loja
  assert.equal(await pagamentoEhDeFuncionario(f.db, 19, 11), true)
  assert.equal(await pagamentoEhDeFuncionario(f.db, 19, 12), false)
  assert.equal(await pagamentoEhDeFuncionario(f.db, 19, 99), null)
})
