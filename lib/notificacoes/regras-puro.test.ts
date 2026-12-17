import { test } from 'node:test'
import assert from 'node:assert/strict'
import { montarNotificacoes, tipoVisivel, TIPOS_NOTIFICACAO, type DadosNotificacao } from './regras-puro.ts'

const base = (p: Partial<DadosNotificacao> = {}): DadosNotificacao => ({
  modo: 'omie', hoje: '2026-10-19',
  validade: { vencidos: 0, vencendo: 0, dias: 7 }, abaixoMinimo: 0, notasParadas: { quantidade: 0, diasMaisAntiga: 0, dias: 3 },
  opsCorrigirOmie: 0, movimentosTeto: 0, bloqueiosOmie: { quantidade: 0, metodo: null }, vendasFilaErro: 0, pedidosAguardando: null,
  certificadoValidade: '', catalogoErros: null, contasPagar: null, contasOmie: { quantidade: 0, valor: 0, caixinha: 0, semTaxa: 0, reenfileiradas: 0 },
  financasNovo: false, minutoBahia: 8 * 60, financasHoje: null,
  ...p,
})

test('nada pendente: nenhuma notificação, todos os tipos avaliados (as antigas se resolvem)', () => {
  const r = montarNotificacoes(base())
  assert.equal(r.itens.length, 0)
  assert.deepEqual([...r.avaliados].sort(), [...TIPOS_NOTIFICACAO].sort())
})

test('validade: vencidos = erro, vencendo = aviso, com link e nível', () => {
  const r = montarNotificacoes(base({ validade: { vencidos: 2, vencendo: 5, dias: 7 } }))
  const v = r.itens.find((i) => i.tipo === 'validade_vencida')!
  assert.equal(v.gravidade, 'err')
  assert.equal(v.nivel, 2)
  assert.match(v.titulo, /2 itens vencidos/)
  assert.equal(v.link, '/validade?modo=vencidos')
  const p = r.itens.find((i) => i.tipo === 'validade_proxima')!
  assert.equal(p.gravidade, 'warn')
  assert.match(p.titulo, /5 itens vencem em até 7 dias/)
  assert.equal(p.link, '/validade?dias=7')
})

test('singular e plural', () => {
  const r = montarNotificacoes(base({ validade: { vencidos: 1, vencendo: 0, dias: 7 }, abaixoMinimo: 1 }))
  assert.match(r.itens.find((i) => i.tipo === 'validade_vencida')!.titulo, /^1 item vencido/)
  assert.match(r.itens.find((i) => i.tipo === 'estoque_minimo')!.titulo, /^1 produto abaixo do estoque mínimo/)
})

test('estoque mínimo: link depende do modo', () => {
  assert.equal(montarNotificacoes(base({ abaixoMinimo: 3 })).itens[0].link, '/produto?vista=compras&repor=1')
  assert.equal(montarNotificacoes(base({ modo: 'proprio', abaixoMinimo: 3, pedidosAguardando: 0 })).itens[0].link, '/reposicao')
})

test('nota parada: dias da mais antiga na mensagem e período no link', () => {
  const n = montarNotificacoes(base({ notasParadas: { quantidade: 4, diasMaisAntiga: 12, dias: 3 } })).itens[0]
  assert.equal(n.tipo, 'nota_parada')
  assert.match(n.titulo, /4 notas de entrada paradas há 3 dias ou mais/)
  assert.match(n.mensagem, /12 dias/)
  assert.equal(n.link, '/nota-fiscal?status=PENDENTE&ini=2026-09-04&fim=2026-10-19')
})

test('erros do Omie: OP para corrigir, teto de tentativas, bloqueio, fila do Vendas', () => {
  const r = montarNotificacoes(base({ opsCorrigirOmie: 2, movimentosTeto: 3, bloqueiosOmie: { quantidade: 1, metodo: 'IncluirAjusteEstoque' }, vendasFilaErro: 4 }))
  assert.deepEqual(r.itens.map((i) => i.tipo).sort(), ['bloqueio_omie', 'movimento_teto', 'op_corrigir_omie', 'vendas_fila_erro'])
  assert.ok(r.itens.every((i) => i.gravidade === 'err'))
  assert.match(r.itens.find((i) => i.tipo === 'bloqueio_omie')!.mensagem, /IncluirAjusteEstoque/)
})

test('consulta que falhou (null) deixa o tipo fora de avaliados: a notificação antiga não some por engano', () => {
  const r = montarNotificacoes(base({ abaixoMinimo: null, validade: null }))
  assert.ok(!r.avaliados.includes('estoque_minimo'))
  assert.ok(!r.avaliados.includes('validade_vencida'))
  assert.ok(!r.avaliados.includes('validade_proxima'))
  assert.ok(r.avaliados.includes('nota_parada'))
})

test('modo próprio: sem erros de Omie (avaliados e resolvidos), com pedido aguardando aprovação', () => {
  const r = montarNotificacoes(base({ modo: 'proprio', opsCorrigirOmie: 9, movimentosTeto: 9, pedidosAguardando: 2 }))
  assert.deepEqual(r.itens.map((i) => i.tipo), ['pedido_aprovacao'])
  assert.equal(r.itens[0].link, '/pedido-compra?etapa=aguardando_aprovacao')
  assert.ok(r.avaliados.includes('op_corrigir_omie'))
})

test('modo Omie: nunca gera pedido de compra local', () => {
  assert.equal(montarNotificacoes(base({ pedidosAguardando: 5 })).itens.length, 0)
})

test('Fase 9: certificado A1, catálogo do Vendas e contas a pagar', () => {
  const base = { modo: 'proprio' as const, hoje: '2026-11-07', validade: null, abaixoMinimo: null, notasParadas: null, opsCorrigirOmie: null,
    movimentosTeto: null, bloqueiosOmie: null, vendasFilaErro: null, pedidosAguardando: null,
    certificadoValidade: null as string | null, catalogoErros: null as number | null, contasPagar: null as { vencidas: number; valorVencido: number; hoje: number } | null, contasOmie: null }
  // A1: fora dos 30 dias não avisa mas é avaliado (resolve); 20 dias = aviso nível 1; 5 dias = erro; vencido = 100
  let r = montarNotificacoes({ ...base, certificadoValidade: '2027-06-10' })
  assert.ok(r.avaliados.includes('certificado_a1')); assert.equal(r.itens.length, 0)
  r = montarNotificacoes({ ...base, certificadoValidade: '2026-11-27' })
  let a = r.itens.find((i) => i.tipo === 'certificado_a1')!
  assert.equal(a.gravidade, 'warn'); assert.equal(a.nivel, 1); assert.match(a.titulo, /vence em 20 dias \(27\/11\/2026\)/)
  a = montarNotificacoes({ ...base, certificadoValidade: '2026-11-12' }).itens.find((i) => i.tipo === 'certificado_a1')!
  assert.equal(a.gravidade, 'err'); assert.equal(a.nivel, 3)
  a = montarNotificacoes({ ...base, certificadoValidade: '2026-11-01' }).itens.find((i) => i.tipo === 'certificado_a1')!
  assert.match(a.titulo, /vencido em 01\/11\/2026/); assert.equal(a.nivel, 100)
  // loja sem certificado ('') = avaliado sem aviso; consulta falhou (null) = fora de avaliados
  assert.ok(montarNotificacoes({ ...base, certificadoValidade: '' }).avaliados.includes('certificado_a1'))
  assert.ok(!montarNotificacoes({ ...base, certificadoValidade: null }).avaliados.includes('certificado_a1'))
  // catálogo e contas
  r = montarNotificacoes({ ...base, catalogoErros: 2, contasPagar: { vencidas: 3, valorVencido: 1500.5, hoje: 1 } })
  assert.match(r.itens.find((i) => i.tipo === 'catalogo_vendas_erro')!.titulo, /^2 itens do cadastro não chegaram/)
  const c = r.itens.find((i) => i.tipo === 'contas_pagar_vencidas')!
  assert.match(c.titulo, /^3 contas a pagar vencidas \(R\$\s1\.500,50\)/); assert.equal(c.nivel, 3001); assert.match(c.mensagem, /E mais 1 vence hoje/)
  // loja Omie: catálogo e contas não se aplicam (avaliados para resolver), A1 sim
  r = montarNotificacoes({ ...base, modo: 'omie', catalogoErros: 5, contasPagar: { vencidas: 1, valorVencido: 10, hoje: 0 }, certificadoValidade: '2026-11-10' })
  assert.deepEqual(r.itens.map((i) => i.tipo), ['certificado_a1'])
})

test('contas no Omie erradas viram aviso vermelho com caixinha e taxa', () => {
  const r = montarNotificacoes(base({ modo: 'omie', contasOmie: { quantidade: 3, valor: 450.5, caixinha: 2, semTaxa: 1, reenfileiradas: 2 } }))
  const n = r.itens.find((x) => x.tipo === 'contas_omie_erradas')
  assert.ok(n)
  assert.equal(n!.gravidade, 'err')
  assert.equal(n!.nivel, 3)
  assert.match(n!.titulo, /3 vendas estão na conta errada no Omie/)
  assert.match(n!.mensagem, /Caixinha/)
  assert.match(n!.mensagem, /sem a taxa/)
  assert.ok(r.avaliados.includes('contas_omie_erradas'))
  const sem = montarNotificacoes(base({ modo: 'omie', contasOmie: null }))
  assert.ok(!sem.avaliados.includes('contas_omie_erradas'))
})

// ---------------------------------------------------------------------------------------------------- Novo Finanças (ticket 05)
const proprio = (p: Partial<DadosNotificacao> = {}) => base({ modo: 'proprio', pedidosAguardando: 0, catalogoErros: 0, ...p })
const HOJE = (p: Partial<NonNullable<DadosNotificacao['financasHoje']>> = {}): NonNullable<DadosNotificacao['financasHoje']> =>
  ({ hoje: { quantidade: 3, valor: 1200, salarios: false }, atrasadas: 2, aprovar: 1, ...p })
const sem = (s: string) => s.replace(/\s/g, ' ')

test('aviso das 7h: "Hoje: N contas (R$ X), M atrasadas, K a aprovar", link /financeiro', () => {
  const r = montarNotificacoes(proprio({ financasNovo: true, financasHoje: HOJE() }))
  const n = r.itens.find((i) => i.tipo === 'financas_hoje')!
  assert.ok(n)
  assert.equal(sem(n.titulo), 'Hoje: 3 contas (R$ 1.200,00), 2 atrasadas, 1 a aprovar')
  assert.equal(n.link, '/financeiro'); assert.equal(n.gravidade, 'err'); assert.equal(n.nivel, 6); assert.equal(n.chave, 'financas_hoje')
  assert.ok(r.avaliados.includes('financas_hoje'))
})

test('aviso das 7h: só depois das 07:00 da Bahia (antes, o de ontem se resolve; nada nasce)', () => {
  const antes = montarNotificacoes(proprio({ financasNovo: true, financasHoje: HOJE(), minutoBahia: 6 * 60 + 59 }))
  assert.ok(!antes.itens.some((i) => i.tipo === 'financas_hoje'))
  assert.ok(antes.avaliados.includes('financas_hoje'), 'avaliado sem item = resolvida')
  const sete = montarNotificacoes(proprio({ financasNovo: true, financasHoje: HOJE(), minutoBahia: 7 * 60 }))
  assert.ok(sete.itens.some((i) => i.tipo === 'financas_hoje'))
  // hora desconhecida: nem cria nem resolve
  const desconhecida = montarNotificacoes(proprio({ financasNovo: true, financasHoje: HOJE(), minutoBahia: null }))
  assert.ok(!desconhecida.avaliados.includes('financas_hoje') && !desconhecida.itens.some((i) => i.tipo === 'financas_hoje'))
})

test('aviso das 7h: loja sem a flag, loja Omie e consulta falha não geram aviso', () => {
  const semFlag = montarNotificacoes(proprio({ financasNovo: false, financasHoje: HOJE() }))
  assert.ok(!semFlag.itens.some((i) => i.tipo === 'financas_hoje')); assert.ok(semFlag.avaliados.includes('financas_hoje'))
  const omie = montarNotificacoes(base({ modo: 'omie', financasNovo: true, financasHoje: HOJE() }))
  assert.ok(!omie.itens.some((i) => i.tipo === 'financas_hoje'))
  const falhou = montarNotificacoes(proprio({ financasNovo: true, financasHoje: null }))
  assert.ok(!falhou.avaliados.includes('financas_hoje'))
})

test('aviso das 7h: sem pendência não há aviso; partes zeradas somem do texto', () => {
  const nada = montarNotificacoes(proprio({ financasNovo: true, financasHoje: HOJE({ hoje: { quantidade: 0, valor: 0, salarios: false }, atrasadas: 0, aprovar: 0 }) }))
  assert.ok(!nada.itens.some((i) => i.tipo === 'financas_hoje'))
  const so = montarNotificacoes(proprio({ financasNovo: true, financasHoje: HOJE({ hoje: { quantidade: 1, valor: 80, salarios: false }, atrasadas: 0, aprovar: 0 }) }))
  const n = so.itens.find((i) => i.tipo === 'financas_hoje')!
  assert.equal(sem(n.titulo), 'Hoje: 1 conta (R$ 80,00)'); assert.equal(n.gravidade, 'warn')
  const aprovar = montarNotificacoes(proprio({ financasNovo: true, financasHoje: HOJE({ hoje: { quantidade: 0, valor: 0, salarios: false }, atrasadas: 0, aprovar: 4 }) }))
  const a = aprovar.itens.find((i) => i.tipo === 'financas_hoje')!
  assert.equal(a.titulo, 'Hoje: 4 a aprovar'); assert.equal(a.gravidade, 'info')
})

test('SALÁRIO: a notificação é da loja, então o texto nunca leva valor de salário (total sem salários + "e salários")', () => {
  // o banco já entrega o valor SEM as contas de funcionário (R$ 1.200,00); o salário (R$ 3.456,78) nem chega aqui
  const r = montarNotificacoes(proprio({ financasNovo: true, financasHoje: HOJE({ hoje: { quantidade: 4, valor: 1200, salarios: true } }) }))
  const n = r.itens.find((i) => i.tipo === 'financas_hoje')!
  assert.equal(sem(n.titulo), 'Hoje: 4 contas (R$ 1.200,00 e salários), 2 atrasadas, 1 a aprovar')
  assert.ok(!/3\.?456/.test(JSON.stringify(r.itens)))
  // só salários no dia: não mostra R$ 0,00
  const so = montarNotificacoes(proprio({ financasNovo: true, financasHoje: HOJE({ hoje: { quantidade: 1, valor: 0, salarios: true }, atrasadas: 0, aprovar: 0 }) }))
  assert.equal(so.itens.find((i) => i.tipo === 'financas_hoje')!.titulo, 'Hoje: 1 conta (só salários)')
})

test('contas_pagar_vencidas: loja com a flag exclui salário do valor e avisa "e salários"; sem a flag fica igual a antes', () => {
  const com = montarNotificacoes(proprio({ financasNovo: true, contasPagar: { vencidas: 3, valorVencido: 1500.5, hoje: 1, salarios: true } }))
  assert.equal(sem(com.itens.find((i) => i.tipo === 'contas_pagar_vencidas')!.titulo), '3 contas a pagar vencidas (R$ 1.500,50 e salários)')
  const so = montarNotificacoes(proprio({ financasNovo: true, contasPagar: { vencidas: 1, valorVencido: 0, hoje: 0, salarios: true } }))
  assert.equal(so.itens.find((i) => i.tipo === 'contas_pagar_vencidas')!.titulo, '1 conta a pagar vencida (salários)')
  const sem2 = montarNotificacoes(proprio({ contasPagar: { vencidas: 3, valorVencido: 1500.5, hoje: 1 } }))
  assert.equal(sem(sem2.itens.find((i) => i.tipo === 'contas_pagar_vencidas')!.titulo), '3 contas a pagar vencidas (R$ 1.500,50)')
})

test('visibilidade no sininho: contas_pagar_vencidas sai do só-dev com a flag; os outros tipos só-dev continuam só-dev; financas_hoje é liberado', () => {
  const dev = { dev: true, financasNovo: false }, flag = { dev: false, financasNovo: true }, nada = { dev: false, financasNovo: false }
  assert.ok(tipoVisivel('contas_pagar_vencidas', dev)); assert.ok(tipoVisivel('contas_pagar_vencidas', flag)); assert.ok(!tipoVisivel('contas_pagar_vencidas', nada))
  assert.ok(!tipoVisivel('certificado_a1', flag), 'a flag do Finanças não libera o resto do só-dev')
  assert.ok(!tipoVisivel('catalogo_vendas_erro', flag)); assert.ok(tipoVisivel('certificado_a1', dev))
  assert.ok(tipoVisivel('financas_hoje', nada), 'nem é só-dev (só nasce em loja com a flag)'); assert.ok(tipoVisivel('validade_vencida', nada))
})
