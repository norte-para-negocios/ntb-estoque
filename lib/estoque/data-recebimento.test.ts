import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dataBR, dataPadraoRecebimento, dataParaEnviar, lerDataDoRetorno, montarCompraEntrada, validarDataRecebimento } from './data-recebimento.ts'

const HOJE = '2026-12-15'

test('validar: vazio vale (sem data), passado e hoje valem, futuro e lixo não', () => {
  assert.deepEqual(validarDataRecebimento('', HOJE), { ok: true, data: null })
  assert.deepEqual(validarDataRecebimento(undefined, HOJE), { ok: true, data: null })
  assert.deepEqual(validarDataRecebimento('2026-12-10', HOJE), { ok: true, data: '2026-12-10' })
  assert.deepEqual(validarDataRecebimento(HOJE, HOJE), { ok: true, data: HOJE })
  assert.deepEqual(validarDataRecebimento('2026-12-16', HOJE), { error: 'A data de recebimento não pode ser no futuro.' })
  assert.deepEqual(validarDataRecebimento('2026-02-30', HOJE), { error: 'Data de recebimento inválida.' })
  assert.deepEqual(validarDataRecebimento('15/12/2026', HOJE), { error: 'Data de recebimento inválida.' })
})

test('padrão: entrada anterior, senão emissão, senão hoje; nunca no futuro', () => {
  assert.equal(dataPadraoRecebimento({ anterior: '2026-11-20', emissao: '2026-11-18', hoje: HOJE }), '2026-11-20')
  assert.equal(dataPadraoRecebimento({ emissao: '2026-11-18T00:00:00', hoje: HOJE }), '2026-11-18')
  assert.equal(dataPadraoRecebimento({ hoje: HOJE }), HOJE)
  assert.equal(dataPadraoRecebimento({ emissao: '2027-01-05', hoje: HOJE }), HOJE)
})

test('enviar: sem mudança e sem entrada anterior não manda; mudou manda; entrada anterior manda sempre', () => {
  assert.equal(dataParaEnviar({ escolhida: '2026-11-18', padrao: '2026-11-18', temAnterior: false }), undefined)
  assert.equal(dataParaEnviar({ escolhida: '2026-11-25', padrao: '2026-11-18', temAnterior: false }), '2026-11-25')
  assert.equal(dataParaEnviar({ escolhida: '2026-11-20', padrao: '2026-11-20', temAnterior: true }), '2026-11-20')
  assert.equal(dataParaEnviar({ escolhida: '', padrao: '2026-11-18', temAnterior: true }), undefined)
})

test('p_compra: sem data fica igual ao de hoje; com data entra data_entrada', () => {
  assert.deepEqual(montarCompraEntrada({ lojaId: 15, compraId: 9 }), { loja_id: 15, id: 9, itens: [] })
  assert.deepEqual(montarCompraEntrada({ lojaId: 15, compraId: 9, avisosAceitos: [{ linha: 1, tipo: 'custo_fora' }], dataEntrada: '2026-12-10' }),
    { loja_id: 15, id: 9, itens: [], avisos_aceitos: [{ linha: 1, tipo: 'custo_fora' }], data_entrada: '2026-12-10' })
})

test('retorno do banco: data usada e avisos', () => {
  assert.deepEqual(lerDataDoRetorno({ data_entrada: '2026-12-01', avisos: ['A nota é de 28/10/2026, mas outubro já foi fechado.', 5, ''] }),
    { dataEntrada: '2026-12-01', avisos: ['A nota é de 28/10/2026, mas outubro já foi fechado.'] })
  assert.deepEqual(lerDataDoRetorno(null), { dataEntrada: null, avisos: [] })
  assert.equal(dataBR('2026-12-01'), '01/12/2026')
})

test('a ação manda a data no p_compra e a auto-entrada (nf-sefaz) continua sem data', () => {
  const ler = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8')
  const acao = ler('lib/actions/nota-fiscal-proprio.ts')
  assert.match(acao, /montarCompraEntrada\(/)
  assert.match(acao, /validarDataRecebimento\(/)
  assert.doesNotMatch(ler('lib/estoque/nf-sefaz.ts'), /data_entrada/)
})
