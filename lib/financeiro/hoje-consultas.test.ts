import { test } from 'node:test'
import assert from 'node:assert/strict'
// @ts-expect-error: o node --test exige a extensão .ts
import { carregarHoje } from './hoje-consultas.ts'

type Resp = { data: unknown; error: null | { code?: string; message: string } }
function falso(rpc: Record<string, Resp>) {
  const chamadas: { fn: string; args: Record<string, unknown> }[] = []
  return {
    chamadas,
    db: {
      rpc: async (fn: string, args: Record<string, unknown>): Promise<Resp> => { chamadas.push({ fn, args }); return rpc[fn] ?? { data: null, error: { code: 'PGRST202', message: 'x' } } },
      from: () => { throw new Error('não deve ler tabela') },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any,
  }
}
const RESUMO = {
  data: '2026-12-16', proximos_de: '2026-12-17', proximos_ate: '2026-12-23',
  hoje: { quantidade: 3, valor: 150, salarios: true }, atrasadas: { quantidade: 2, valor: 220, salarios: false },
  a_aprovar: { quantidade: 1, valor: 300, salarios: false }, a_confirmar: { quantidade: 1, valor: 40, salarios: true }, proximos: { quantidade: 0, valor: 0, salarios: false },
}
const CONTAS = [
  { id: 1, nome: 'Caixa', tipo: 'caixa', ativa: true, saldo_inicial: 0, saldo_atual: 100, lancamentos: 0 },
  { id: 2, nome: 'Banco A', tipo: 'banco', ativa: true, saldo_inicial: 0, saldo_atual: 1000, lancamentos: 0 },
  { id: 3, nome: 'Banco velho', tipo: 'banco', ativa: false, saldo_inicial: 0, saldo_atual: 5, lancamentos: 0 },
]

test('Hoje: chama a função com a permissão de salário do usuário (nunca true por padrão) e monta os 5 blocos', async () => {
  const f = falso({ fin_hoje_resumo: { data: RESUMO, error: null }, fin_contas_saldo: { data: CONTAS, error: null } })
  const r = await carregarHoje(f.db, 19, '2026-12-16', false, true, 2)
  assert.equal(f.chamadas[0].fn, 'fin_hoje_resumo')
  assert.equal(f.chamadas[0].args.p_ver_salarios, false)
  assert.equal(f.chamadas[0].args.p_hoje, '2026-12-16')
  assert.equal(r.erro, null)
  assert.deepEqual(r.blocos.map((b: { chave: string; quantidade: number }) => [b.chave, b.quantidade]), [['hoje', 3], ['atrasadas', 2], ['a_aprovar', 1], ['a_confirmar', 1], ['proximos', 0]])
  assert.equal(r.blocos[0].href, '/financeiro/contas-pagar?aba=hoje')
})

test('Hoje: saldos só das contas ativas, banco padrão marcado e "para pagar hoje" = vence hoje + atrasadas contra o saldo do padrão', async () => {
  const f = falso({ fin_hoje_resumo: { data: RESUMO, error: null }, fin_contas_saldo: { data: CONTAS, error: null } })
  const r = await carregarHoje(f.db, 19, '2026-12-16', false, true, 2)
  assert.deepEqual(r.saldos.map((s: { nome: string }) => s.nome), ['Caixa', 'Banco A'])
  assert.equal(r.saldos[1].padrao, true)
  assert.equal(r.comparacao.banco, 'Banco A')
  assert.equal(r.comparacao.aPagar, 370); assert.equal(r.comparacao.sobra, 630); assert.ok(r.comparacao.cobre)
  assert.ok(r.comparacao.incluiSalarios, 'há conta de funcionário no vence hoje: avisa')
  // saldo menor que o a pagar
  const f2 = falso({ fin_hoje_resumo: { data: RESUMO, error: null }, fin_contas_saldo: { data: [{ ...CONTAS[1], saldo_atual: 300 }], error: null } })
  const r2 = await carregarHoje(f2.db, 19, '2026-12-16', true, true, 2)
  assert.equal(r2.comparacao.cobre, false); assert.equal(r2.comparacao.sobra, -70)
})

test('Hoje: sem permissão de bancos os saldos nem são lidos; sem banco padrão avisa', async () => {
  const f = falso({ fin_hoje_resumo: { data: RESUMO, error: null }, fin_contas_saldo: { data: CONTAS, error: null } })
  const r = await carregarHoje(f.db, 19, '2026-12-16', false, false, 2)
  assert.equal(r.saldos, null); assert.equal(r.comparacao, null)
  assert.ok(!f.chamadas.some((c: { fn: string }) => c.fn === 'fin_contas_saldo'), 'não lê saldo sem permissão')
  const g = falso({ fin_hoje_resumo: { data: RESUMO, error: null }, fin_contas_saldo: { data: CONTAS, error: null } })
  const s = await carregarHoje(g.db, 19, '2026-12-16', false, true, null)
  assert.equal(s.comparacao, null); assert.ok(s.semBancoPadrao); assert.equal(s.saldos.length, 2)
})

test('Hoje: migration 489 ausente vira aviso (não derruba a página); erro real vira mensagem genérica', async () => {
  const sem = await carregarHoje(falso({}).db, 19, '2026-12-16', false, true, null)
  assert.match(sem.erro, /migration 489/); assert.equal(sem.blocos.length, 5); assert.ok(sem.blocos.every((b: { quantidade: number }) => b.quantidade === 0))
  const ruim = await carregarHoje(falso({ fin_hoje_resumo: { data: null, error: { code: '57014', message: 'timeout' } } }).db, 19, '2026-12-16', false, true, null)
  assert.equal(ruim.erro, 'Não foi possível carregar o resumo do dia.')
})
