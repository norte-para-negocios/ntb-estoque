import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  casarContaDoCartao, casarContaPix, casarTitulosDaNota, decidirAlteracaoDoTitulo, decidirTaxaDoTitulo, ehPix, escolherPrazoDias, normalizarNome, somarDiasBR, tipoDoTPag,
  type ContaCorrenteOmie, type RegraConta,
} from './roteamento-cartao-puro.ts'

const nomes: Array<[number, string, string?]> = [
  [6690551203, 'GetNet - Visa Crédito'], [6690551204, 'GetNet - Visa Electron Débito'],
  [6690551205, 'GetNet - Mastercard Crédito'], [6690551206, 'GetNet - Mastercard Débito'],
  [6690551207, 'GetNet - Elo Crédito'], [6690551208, 'GetNet - Elo Débito'],
  [6690551209, 'GetNet - American Express Crédito'], [6690551210, 'GetNet - Hipercard Crédito'],
  [6690551211, 'GetNet - Sodexo Refeição Crédito'], [6690551212, 'GetNet - Alelo Refeição Crédito'],
  [6690551213, 'GetNet - Ticket Alimentação Crédito'],
  [6719180709, 'Rede - Visa Credito'], [6719180710, 'Rede - Visa Debito'],
  [6719180711, 'Rede - Matercard Credito'], [6719180712, 'Rede - Matercard Debito'],
  [6719180713, 'Rede - Elo Credito'], [6719180714, 'Rede - Hipercard Credito'], [6719180715, 'Rede - Amex Credito'],
  // contas antigas de 2021: sem maquininha no nome
  [111, 'Visa - Crédito (à vista)'], [112, 'MasterCard - Débito'], [113, 'Elo - Crédito (à vista)'],
]
const contas: ContaCorrenteOmie[] = [
  ...nomes.map(([nCodCC, descricao]) => ({ nCodCC, descricao, tipo_conta_corrente: 'AC', inativo: 'N' })),
  { nCodCC: 2104002652, descricao: 'Caixinha', tipo_conta_corrente: 'CX', inativo: 'N' },
]
const id = (r: ReturnType<typeof casarContaDoCartao>) => (r.ok ? r.conta.nCodCC : r.motivo)

test('tPag: cartao e vale', () => {
  assert.equal(tipoDoTPag('03'), 'credito')
  assert.equal(tipoDoTPag('04'), 'debito')
  assert.equal(tipoDoTPag('10'), 'vale')
  assert.equal(tipoDoTPag('12'), 'vale')
  assert.equal(tipoDoTPag('17'), null) // pix
  assert.equal(tipoDoTPag('01'), null) // dinheiro
})

test('normaliza acento e caixa', () => {
  assert.equal(normalizarNome('GetNet - Visa Crédito').trim(), 'getnet visa credito')
})

test('casa por maquininha + bandeira + credito/debito', () => {
  assert.equal(id(casarContaDoCartao(contas, { acquirer: 'getnet', brand: 'visa', tPag: '03' })), 6690551203)
  assert.equal(id(casarContaDoCartao(contas, { acquirer: 'rede', brand: 'visa', tPag: '03' })), 6719180709)
  assert.equal(id(casarContaDoCartao(contas, { acquirer: 'getnet', brand: 'visa', tPag: '04' })), 6690551204) // Visa Electron
  assert.equal(id(casarContaDoCartao(contas, { acquirer: 'rede', brand: 'visa', tPag: '04' })), 6719180710)
})

test('apelidos de bandeira: matercard, amex, american express', () => {
  assert.equal(id(casarContaDoCartao(contas, { acquirer: 'rede', brand: 'mastercard', tPag: '04' })), 6719180712)
  assert.equal(id(casarContaDoCartao(contas, { acquirer: 'rede', brand: 'mastercard', tPag: '03' })), 6719180711)
  assert.equal(id(casarContaDoCartao(contas, { acquirer: 'getnet', brand: 'amex', tPag: '03' })), 6690551209)
  assert.equal(id(casarContaDoCartao(contas, { acquirer: 'rede', brand: 'amex', tPag: '03' })), 6719180715)
})

test('vale nao exige credito/debito e casa pelo nome da bandeira', () => {
  assert.equal(id(casarContaDoCartao(contas, { acquirer: 'getnet', brand: 'alelo', tPag: '10' })), 6690551212)
  assert.equal(id(casarContaDoCartao(contas, { acquirer: 'getnet', brand: 'sodexo', tPag: '10' })), 6690551211)
  assert.equal(id(casarContaDoCartao(contas, { acquirer: 'getnet', brand: 'ticket', tPag: '11' })), 6690551213)
})

test('nao casa contas antigas de 2021 (sem maquininha) nem combinacao inexistente', () => {
  const r = casarContaDoCartao(contas, { acquirer: 'cielo', brand: 'visa', tPag: '03' })
  assert.equal(r.ok, false)
  const soAntigas = contas.filter((c) => c.nCodCC < 1000)
  assert.equal(casarContaDoCartao(soAntigas, { acquirer: 'getnet', brand: 'visa', tPag: '03' }).ok, false)
  // GetNet nao tem Hipercard debito
  assert.equal(casarContaDoCartao(contas, { acquirer: 'getnet', brand: 'hipercard', tPag: '04' }).ok, false)
})

test('ambiguo (duas contas casam) nao escolhe', () => {
  const dup = [...contas, { nCodCC: 999, descricao: 'GetNet Visa Credito 2', tipo_conta_corrente: 'AC', inativo: 'N' }]
  const r = casarContaDoCartao(dup, { acquirer: 'getnet', brand: 'visa', tPag: '03' })
  assert.equal(r.ok, false)
  assert.match(String(id(r)), /ambiguo/)
})

test('ignora conta inativa e conta que nao e AC', () => {
  const inativa = contas.map((c) => (c.nCodCC === 6690551203 ? { ...c, inativo: 'S' } : c))
  assert.equal(casarContaDoCartao(inativa, { acquirer: 'getnet', brand: 'visa', tPag: '03' }).ok, false)
  const naoAc = contas.map((c) => (c.nCodCC === 6690551203 ? { ...c, tipo_conta_corrente: 'CC' } : c))
  assert.equal(casarContaDoCartao(naoAc, { acquirer: 'getnet', brand: 'visa', tPag: '03' }).ok, false)
})

test('sem bandeira ou tPag nao cartao: nao casa', () => {
  assert.equal(casarContaDoCartao(contas, { acquirer: 'getnet', brand: null, tPag: '03' }).ok, false)
  assert.equal(casarContaDoCartao(contas, { acquirer: 'getnet', brand: 'visa', tPag: '17' }).ok, false)
})

// Exemplo real: loja 4, titulo nfce1334-2, valor 127, Visa credito, hoje na Caixinha
const CH = '1'.repeat(44)
const tituloReal = {
  codigo_lancamento_omie: 555, chave_nfe: CH, valor_documento: 127, id_conta_corrente: 2104002652,
  codigo_cliente_fornecedor: 77, data_vencimento: '22/11/2026', codigo_categoria: '1.01.01',
}
const porId = new Map(contas.map((c) => [c.nCodCC, c]))
const getnetVisa = contas.find((c) => c.nCodCC === 6690551203)!

test('decide alterar: exemplo real nfce1334-2', () => {
  const d = decidirAlteracaoDoTitulo({ titulo: tituloReal, chNFe: CH, vPag: 127, contaDestino: getnetVisa, contasPorId: porId })
  assert.equal(d.alterar, true)
  if (d.alterar) {
    assert.equal(d.payload.id_conta_corrente, 6690551203)
    assert.equal(d.payload.codigo_lancamento_omie, 555)
    assert.equal(d.payload.codigo_categoria, '1.01.01')
  }
})

test('nao altera: chave diferente, valor diferente, conta ja mexida, ja na conta certa', () => {
  const base = { chNFe: CH, vPag: 127, contaDestino: getnetVisa, contasPorId: porId }
  assert.equal(decidirAlteracaoDoTitulo({ ...base, titulo: { ...tituloReal, chave_nfe: '2'.repeat(44) } }).alterar, false)
  assert.equal(decidirAlteracaoDoTitulo({ ...base, titulo: { ...tituloReal, valor_documento: 120 } }).alterar, false)
  assert.equal(decidirAlteracaoDoTitulo({ ...base, titulo: { ...tituloReal, id_conta_corrente: 6719180709 } }).alterar, false) // ja em AC
  assert.equal(decidirAlteracaoDoTitulo({ ...base, titulo: { ...tituloReal, id_conta_corrente: 6690551203 } }).alterar, false)
  assert.equal(decidirAlteracaoDoTitulo({ ...base, titulo: { ...tituloReal, id_conta_corrente: 42 } }).alterar, false) // conta desconhecida
  assert.equal(decidirAlteracaoDoTitulo({ ...base, titulo: { ...tituloReal, codigo_categoria: undefined } }).alterar, false)
})

test('tolerancia de 1 centavo no valor', () => {
  const d = decidirAlteracaoDoTitulo({ titulo: { ...tituloReal, valor_documento: 127.005 }, chNFe: CH, vPag: 127, contaDestino: getnetVisa, contasPorId: porId })
  assert.equal(d.alterar, true)
})

// ---- Pix e prazo de recebimento ----
const contaPix: ContaCorrenteOmie = { nCodCC: 6845514790, descricao: 'ITAU PIX', tipo_conta_corrente: 'CC', inativo: 'N' }
const comPix = [...contas, contaPix]
const porIdPix = new Map(comPix.map((c) => [c.nCodCC, c]))
const semRegras = new Map<number, RegraConta>()

test('pix: tPag 17 e reconhecido', () => {
  assert.equal(ehPix('17'), true)
  assert.equal(ehPix('03'), false)
})

test('pix: vai para a conta configurada (existente e ativa)', () => {
  const r = casarContaPix(comPix, 6845514790)
  assert.equal(r.ok && r.conta.nCodCC, 6845514790)
})

test('pix: nao vai sem config, conta ausente ou inativa', () => {
  assert.equal(casarContaPix(comPix, null).ok, false)
  assert.equal(casarContaPix(contas, 6845514790).ok, false)
  assert.equal(casarContaPix(comPix.map((c) => (c.nCodCC === 6845514790 ? { ...c, inativo: 'S' } : c)), 6845514790).ok, false)
})

test('pix: titulo na Caixinha e movido; fora do CX nao', () => {
  const base = { chNFe: CH, vPag: 127, contaDestino: contaPix, contasPorId: porIdPix }
  const d = decidirAlteracaoDoTitulo({ ...base, titulo: tituloReal })
  assert.equal(d.alterar, true)
  if (d.alterar) assert.equal(d.payload.id_conta_corrente, 6845514790)
  assert.equal(decidirAlteracaoDoTitulo({ ...base, titulo: { ...tituloReal, id_conta_corrente: 6690551203 } }).alterar, false)
  assert.equal(decidirAlteracaoDoTitulo({ ...base, titulo: { ...tituloReal, chave_nfe: '2'.repeat(44) } }).alterar, false)
})

test('prazo: tabela vence pdv_dias_venc; pdv_dias_venc quando fora da tabela; senao null', () => {
  const regras = new Map<number, RegraConta>([[6719180709, { prazo_dias: 30, taxa_percentual: 1.69 }]])
  assert.equal(escolherPrazoDias({ nCodCC: 6719180709, descricao: 'x', pdv_dias_venc: 5 }, regras), 30)
  assert.equal(escolherPrazoDias({ nCodCC: 1, descricao: 'x', pdv_dias_venc: 5 }, regras), 5)
  assert.equal(escolherPrazoDias({ nCodCC: 1, descricao: 'x' }, regras), null)
  assert.equal(escolherPrazoDias({ nCodCC: 1, descricao: 'x', pdv_dias_venc: 0 }, regras), null)
  // prazo 0 na tabela vale (ex.: Pix)
  assert.equal(escolherPrazoDias(contaPix, new Map([[6845514790, { prazo_dias: 0 }]])), 0)
})

test('somarDiasBR: virada de mes e ano, bissexto, data invalida', () => {
  assert.equal(somarDiasBR('22/11/2026', 30), '22/12/2026')
  assert.equal(somarDiasBR('22/12/2026', 30), '21/01/2027')
  assert.equal(somarDiasBR('31/01/2027', 30), '02/03/2027')
  assert.equal(somarDiasBR('15/02/2028', 15), '01/03/2028')
  assert.equal(somarDiasBR('22/11/2026', 0), '22/11/2026')
  assert.equal(somarDiasBR('2026-11-22', 1), null)
  assert.equal(somarDiasBR('31/02/2026', 1), null)
  assert.equal(somarDiasBR(undefined, 1), null)
})

test('datas do titulo: vencimento e previsao = emissao + prazo; sem prazo ou sem emissao nao mexe', () => {
  const t = { ...tituloReal, data_emissao: '20/12/2026', data_vencimento: '20/12/2026' }
  const base = { chNFe: CH, vPag: 127, contaDestino: getnetVisa, contasPorId: porId }
  const d = decidirAlteracaoDoTitulo({ ...base, titulo: t, prazoDias: 30 })
  assert.equal(d.alterar && d.payload.data_vencimento, '19/01/2027')
  assert.equal(d.alterar && d.payload.data_previsao, '19/01/2027')
  assert.equal(d.alterar && d.vencimentoNovo, '19/01/2027')
  const sem = decidirAlteracaoDoTitulo({ ...base, titulo: t, prazoDias: null })
  assert.equal(sem.alterar && sem.payload.data_vencimento, '20/12/2026')
  assert.equal(sem.alterar && 'data_previsao' in sem.payload, false)
  const semEmissao = decidirAlteracaoDoTitulo({ ...base, titulo: tituloReal, prazoDias: 30 })
  assert.equal(semEmissao.alterar && semEmissao.payload.data_vencimento, '22/11/2026')
  assert.equal(semEmissao.alterar && 'data_previsao' in semEmissao.payload, false)
})

test('taxa: baixa com valor 0 e desconto = taxa, como o PDV antigo', () => {
  const d = decidirTaxaDoTitulo({
    codigoLancamento: 6959796425, dataEmissao: '28/09/2026', vPag: 239.25, taxaPercentual: 1.69,
    contaDestino: 6719180709, codigoBaixaIntegracao: 'tx71288-1',
  })
  assert.equal(d.lancar, true)
  if (d.lancar) {
    assert.equal(d.valorTaxa, 4.04) // igual ao titulo de 28/09 no Omie
    assert.deepEqual(d.payload, {
      codigo_lancamento: 6959796425, codigo_conta_corrente: 6719180709, codigo_baixa_integracao: 'tx71288-1',
      valor: 0, desconto: 4.04, data: '28/09/2026', observacao: 'Taxa da maquininha 1,69%',
    })
  }
})

test('taxa: nao lanca sem taxa, com baixa ou sem dados', () => {
  const base = { codigoLancamento: 1, dataEmissao: '23/11/2026', vPag: 100, contaDestino: 9, codigoBaixaIntegracao: 'tx1-1' }
  assert.equal(decidirTaxaDoTitulo({ ...base, taxaPercentual: 0 }).lancar, false)
  assert.equal(decidirTaxaDoTitulo({ ...base, taxaPercentual: null }).lancar, false)
  assert.equal(decidirTaxaDoTitulo({ ...base, taxaPercentual: 1.69, statusTitulo: 'PAGTO PARCIAL' }).lancar, false)
  assert.equal(decidirTaxaDoTitulo({ ...base, taxaPercentual: 1.69, statusTitulo: 'RECEBIDO' }).lancar, false)
  assert.equal(decidirTaxaDoTitulo({ ...base, taxaPercentual: 1.69, statusTitulo: 'A VENCER' }).lancar, true)
  assert.equal(decidirTaxaDoTitulo({ ...base, taxaPercentual: 1.69, dataEmissao: undefined }).lancar, false)
  assert.equal(decidirTaxaDoTitulo({ ...base, taxaPercentual: 1.69, codigoLancamento: undefined }).lancar, false)
  assert.equal(decidirTaxaDoTitulo({ ...base, vPag: 0.5, taxaPercentual: 0.69 }).lancar, false) // < 1 centavo
})

test('titulos da nota: mesmo codigo de integracao, casa por chave, valor e tipo (exemplo real nfce1292-2)', () => {
  const ch = '2926113991271700014565002000001292189564506'
  const t = (cod: number, valor: number, doc: string, chave = ch) =>
    ({ codigo_lancamento_omie: cod, chave_nfe: chave, valor_documento: valor, codigo_tipo_documento: doc, codigo_lancamento_integracao: 'nfce1292-2' })
  const lista = [t(6968530326, 324, 'CRC'), t(6968530324, 324, 'CRC'), t(6968530325, 324, 'CRC'), t(1, 324, 'CRC', 'outra')]
  const r = casarTitulosDaNota(lista, ch, [{ tPag: '03', vPag: 324 }, { tPag: '03', vPag: 324 }, { tPag: '03', vPag: 324 }])
  assert.deepEqual(r.map((x) => x?.codigo_lancamento_omie), [6968530324, 6968530325, 6968530326])
  // tipo decide quando o valor empata; dinheiro sem titulo nao rouba o do cartao
  const m = casarTitulosDaNota([t(10, 50, 'CRD'), t(11, 50, 'PIX')], ch, [{ tPag: '17', vPag: 50 }, { tPag: '04', vPag: 50 }, { tPag: '01', vPag: 20 }])
  assert.deepEqual(m.map((x) => x?.codigo_lancamento_omie ?? null), [11, 10, null])
  // cartao nao pega titulo de outro tipo conhecido
  assert.deepEqual(casarTitulosDaNota([t(12, 30, 'PIX')], ch, [{ tPag: '03', vPag: 30 }]), [null])
  // vale (tPag 10) aceita qualquer tipo
  assert.equal(casarTitulosDaNota([t(13, 30, 'VRF')], ch, [{ tPag: '10', vPag: 30 }])[0]?.codigo_lancamento_omie, 13)
})

test('nao move titulo que o Omie ja deu como recebido na importacao (pix 1338)', () => {
  const pix = { nCodCC: 2139695224, descricao: 'ITAU PIX', tipo_conta_corrente: 'CC', inativo: 'N' }
  const porId = new Map([...contas, pix].map((c) => [c.nCodCC, c]))
  const d = decidirAlteracaoDoTitulo({
    titulo: { codigo_lancamento_omie: 9, chave_nfe: 'x', valor_documento: 208.67, id_conta_corrente: 2104002652, status_titulo: 'RECEBIDO',
      codigo_cliente_fornecedor: 1, data_vencimento: '23/11/2026', codigo_categoria: '1.01.01' },
    chNFe: 'x', vPag: 208.67, contaDestino: pix, contasPorId: porId,
  })
  assert.equal(d.alterar, false)
})

import { decidirDesbaixaPix, esperaRoteamentoMin } from './roteamento-cartao-puro.ts'

const caixa = { nCodCC: 2104002652, descricao: 'Caixinha', tipo_conta_corrente: 'CX' }
const pixRecebido = {
  codigo_lancamento_omie: 6971499099, chave_nfe: 'X', valor_documento: 24.9, id_conta_corrente: 2104002652,
  data_emissao: '10/12/2026', status_titulo: 'RECEBIDO', codigo_tipo_documento: 'PIX',
}
const baixaAuto = { detalhes: { cGrupo: 'CONTA_CORRENTE_REC', nCodBaixa: 6971499101, nCodCC: 2104002652, nValorMovCC: 24.9, dDtPagamento: '10/12/2026' } }
const linhaTitulo = { detalhes: { cGrupo: 'CONTA_A_RECEBER' } }

test('desbaixa Pix: desfaz a baixa automatica unica da Caixinha (caso real nfce1722-2)', () => {
  assert.deepEqual(decidirDesbaixaPix({ titulo: pixRecebido, contaAtual: caixa, movimentos: [linhaTitulo, baixaAuto] }), { desbaixar: true, codigoBaixa: 6971499101 })
})

test('desbaixa Pix: nao mexe em titulo sem baixa, fora do caixa, com 2 baixas, outro valor ou outra data', () => {
  assert.equal(decidirDesbaixaPix({ titulo: { ...pixRecebido, status_titulo: 'ATRASADO' }, contaAtual: caixa, movimentos: [baixaAuto] }).desbaixar, false)
  assert.equal(decidirDesbaixaPix({ titulo: pixRecebido, contaAtual: { ...caixa, tipo_conta_corrente: 'CC' }, movimentos: [baixaAuto] }).desbaixar, false)
  assert.equal(decidirDesbaixaPix({ titulo: pixRecebido, contaAtual: caixa, movimentos: [baixaAuto, baixaAuto] }).desbaixar, false)
  assert.equal(decidirDesbaixaPix({ titulo: pixRecebido, contaAtual: caixa, movimentos: [{ detalhes: { ...baixaAuto.detalhes, nValorMovCC: 20 } }] }).desbaixar, false)
  assert.equal(decidirDesbaixaPix({ titulo: pixRecebido, contaAtual: caixa, movimentos: [{ detalhes: { ...baixaAuto.detalhes, dDtPagamento: '11/12/2026' } }] }).desbaixar, false)
  assert.equal(decidirDesbaixaPix({ titulo: pixRecebido, contaAtual: undefined, movimentos: [baixaAuto] }).desbaixar, false)
})

test('espera do roteamento cresce e para em 8h', () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 8, 9].map(esperaRoteamentoMin), [3, 10, 30, 60, 120, 240, 480, 480, 480])
})
