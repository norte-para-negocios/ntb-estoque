// Testes do verificador do contrato da ponte Vendas -> ERP (ticket 11 do portão de compatibilidade).
// Rodam contra o código REAL das rotas desta árvore; as "mudanças de exemplo" são sobreposições em memória (nada é escrito em disco).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { carregarContrato, conferir, conferirOrigemVendas, validarContrato, type Achado } from './contrato-ponte.ts'

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const contrato = carregarContrato(path.join(raiz, 'contratos/vendas-1.2.121-para-erp.json'))
const lerReal = (rel: string) => fs.readFileSync(path.join(raiz, rel), 'utf8')
const erros = (a: Achado[]) => a.filter((x) => x.gravidade === 'erro')
const tipos = (a: Achado[]) => erros(a).map((x) => `${x.tipo}:${x.chamada}:${x.campo ?? ''}`)

const ORDEM = 'app/api/integracao/ordem-producao/route.ts'
const STATUS = 'app/api/integracao/ordem-producao/status/route.ts'
const SALDO = 'app/api/integracao/saldo/route.ts'
const PRODUTOS = 'app/api/integracao/produtos/route.ts'
const FECHAMENTO_LIB = 'lib/estoque/fechamento.ts'
const REGISTRO_LIB = 'lib/vendas/registro-pedido-venda.ts'

test('contrato: estrutura válida e cobre baixa, estorno, status e nota', () => {
  assert.deepEqual(validarContrato(contrato), [])
  const ids = contrato.chamadas.map((c) => c.id)
  for (const id of ['baixa-ordem-producao', 'status-pedido', 'estorno-fila', 'estorno-cancelamento-nota', 'nfce-registrar', 'nfce-cancelar']) assert.ok(ids.includes(id), id)
  assert.equal(contrato.release, '1.2.121')
})

test('sem mudança: o código atual do ERP passa no contrato do Vendas 1.2.121', () => {
  const a = conferir(raiz, contrato)
  assert.deepEqual(tipos(a), [])
})

test('mudança inócua (comentário, campo novo opcional na resposta e no corpo) continua passando', () => {
  const a = conferir(raiz, contrato, {
    sobrepor: {
      [SALDO]: lerReal(SALDO).replace("return NextResponse.json({ saldos: [] })", "return NextResponse.json({ saldos: [], extra: 1 }) // comentário novo"),
      [ORDEM]: lerReal(ORDEM).replace("const body = (await request.json().catch(() => null)) as { itens?:", "const body = (await request.json().catch(() => null)) as { novoOpcional?: string; itens?:"),
    },
  })
  assert.deepEqual(tipos(a), [])
})

test('rota usada pelo Vendas removida: reprova (rota_sumiu)', () => {
  const a = conferir(raiz, contrato, { sobrepor: { [STATUS]: null } })
  assert.ok(tipos(a).includes('rota_sumiu:status-pedido:'), tipos(a).join(','))
})

test('rota renomeada de pasta (ordem-producao -> baixa): reprova baixa e status', () => {
  const t = lerReal(ORDEM)
  const a = conferir(raiz, contrato, { sobrepor: { [ORDEM]: null, 'app/api/integracao/baixa/route.ts': t } })
  assert.ok(tipos(a).includes('rota_sumiu:baixa-ordem-producao:'))
})

test('método da rota mudou (POST -> PUT): reprova', () => {
  const a = conferir(raiz, contrato, { sobrepor: { [ORDEM]: lerReal(ORDEM).replace('export async function POST', 'export async function PUT') } })
  assert.ok(tipos(a).includes('metodo_mudou:baixa-ordem-producao:'))
})

test('autenticação mudou (a rota deixa de ler Authorization: Bearer): reprova', () => {
  const novo = lerReal(STATUS).replace(/request\.headers\.get\('authorization'\)/g, "request.headers.get('x-chave')")
  const a = conferir(raiz, contrato, { sobrepor: { [STATUS]: novo } })
  assert.ok(tipos(a).includes('auth_mudou:status-pedido:'))
})

test('campo do corpo que o Vendas manda deixa de ser lido (itens -> items): reprova', () => {
  const a = conferir(raiz, contrato, { sobrepor: { [ORDEM]: lerReal(ORDEM).replace(/\bitens\b/g, 'items') } })
  assert.ok(tipos(a).includes('campo_corpo_removido:baixa-ordem-producao:itens'), tipos(a).join(','))
})

test('ERP passa a exigir campo novo na própria rota: reprova (campo_obrigatorio_novo)', () => {
  const novo = lerReal(ORDEM).replace(
    "  const supabase = createServiceClient()\n",
    "  if (!body.codigoDaLoja) {\n    return NextResponse.json({ error: 'codigoDaLoja obrigatório' }, { status: 400 })\n  }\n  const supabase = createServiceClient()\n"
  )
  assert.notEqual(novo, lerReal(ORDEM))
  const a = conferir(raiz, contrato, { sobrepor: { [ORDEM]: novo } })
  assert.ok(tipos(a).includes('campo_obrigatorio_novo:baixa-ordem-producao:codigoDaLoja'), tipos(a).join(','))
})

test('ERP passa a exigir campo novo num validador da lib (fechamento): reprova', () => {
  const novo = lerReal(FECHAMENTO_LIB).replace("if (!b || !b.pedidoRef || !b.pedidoRef.trim())", "if (!b || !b.pedidoRef || !b.pedidoRef.trim() || !b.codigoDaLoja)")
  assert.notEqual(novo, lerReal(FECHAMENTO_LIB))
  const a = conferir(raiz, contrato, { sobrepor: { [FECHAMENTO_LIB]: novo } })
  assert.ok(tipos(a).includes('campo_obrigatorio_novo:fechamento-venda:codigoDaLoja'), tipos(a).join(','))
})

test('campo opcional do Vendas (estornoRef) continua não podendo ser exigido: exigir reprova', () => {
  const rota = 'app/api/integracao/venda/estornar/route.ts'
  const novo = lerReal(rota).replace("if (!body?.pedidoRef) return", "if (!body?.pedidoRef || !body.estornoRef) return")
  assert.notEqual(novo, lerReal(rota))
  const a = conferir(raiz, contrato, { sobrepor: { [rota]: novo } })
  assert.ok(tipos(a).includes('campo_obrigatorio_novo:estorno-cancelamento-nota:estornoRef'), tipos(a).join(','))
})

test('parâmetro de query que o Vendas manda deixa de ser lido: reprova', () => {
  const novo = lerReal(STATUS).replace("searchParams.get('pedidoRef')", "searchParams.get('ref')")
  const a = conferir(raiz, contrato, { sobrepor: { [STATUS]: novo } })
  assert.ok(tipos(a).includes('campo_query_removido:status-pedido:pedidoRef'), tipos(a).join(','))
})

test('campo da resposta que o Vendas lê some (saldos -> lista): reprova', () => {
  const novo = lerReal(SALDO).replace(/\bsaldos:/g, 'lista:')
  const a = conferir(raiz, contrato, { sobrepor: { [SALDO]: novo } })
  assert.ok(tipos(a).includes('campo_resposta_removido:saldo-alertas:saldos'), tipos(a).join(','))
})

test('campo aninhado da resposta (montado na lib) some: reprova', () => {
  const novo = lerReal(REGISTRO_LIB).replace(/\brecebidoEm\b/g, 'chegouEm')
  assert.notEqual(novo, lerReal(REGISTRO_LIB))
  const a = conferir(raiz, contrato, { sobrepor: { [REGISTRO_LIB]: novo } })
  assert.ok(tipos(a).includes('campo_resposta_removido:status-pedido:envios[].recebidoEm'), tipos(a).join(','))
})

test('formato da resposta mudou (ok: boolean -> string): reprova', () => {
  const novo = lerReal(PRODUTOS).replace("NextResponse.json({ ok: true, produtos: produtos ?? [] })", "NextResponse.json({ ok: 'sim', produtos: produtos ?? [] })")
  assert.notEqual(novo, lerReal(PRODUTOS))
  const a = conferir(raiz, contrato, { sobrepor: { [PRODUTOS]: novo } })
  assert.ok(tipos(a).includes('formato_resposta:produtos-buscar:ok'), tipos(a).join(','))
})

test('o proxy deixa de liberar /api/integracao sem sessão: reprova', () => {
  const novo = lerReal('proxy.ts').replace("path.startsWith('/api/integracao') ||", '')
  assert.notEqual(novo, lerReal('proxy.ts'))
  const a = conferir(raiz, contrato, { sobrepor: { 'proxy.ts': novo } })
  assert.ok(tipos(a).some((t) => t.startsWith('proxy_bloqueia:')), tipos(a).join(','))
})

test('campo opcional que sumiu da resposta só avisa, não reprova', () => {
  const novo = lerReal(STATUS).replace(/\berro\b/g, 'falha')
  const a = conferir(raiz, contrato, { sobrepor: { [STATUS]: novo } })
  assert.equal(erros(a).filter((x) => x.campo === 'envios[].itens[].erro').length, 0)
})

test('conferirOrigemVendas: acha o trecho no código do Vendas e acusa o que sumiu', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vendas-falso-'))
  try {
    for (const c of contrato.chamadas) for (const o of c.origem) {
      const f = path.join(dir, o.arquivo)
      fs.mkdirSync(path.dirname(f), { recursive: true })
      fs.appendFileSync(f, `${o.trecho}\n`)
    }
    assert.deepEqual(conferirOrigemVendas(dir, contrato), [])
    fs.writeFileSync(path.join(dir, 'lib/baixaEstoqueServidor.ts'), 'nada\n')
    const a = conferirOrigemVendas(dir, contrato)
    assert.ok(a.some((x) => x.tipo === 'origem_vendas' && x.chamada === 'baixa-ordem-producao'))
    fs.rmSync(path.join(dir, 'lib/baixaEstoqueServidor.ts'))
    assert.ok(conferirOrigemVendas(dir, contrato).some((x) => /não existe/.test(x.mensagem)))
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('validarContrato acusa contrato quebrado', () => {
  const ruim = { ...contrato, chamadas: [{ ...contrato.chamadas[0], rota: 'sem-barra', metodo: 'GRAB' }] } as unknown as typeof contrato
  assert.ok(validarContrato(ruim).length >= 2)
})
