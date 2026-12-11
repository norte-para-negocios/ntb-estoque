import { test } from 'node:test'
import assert from 'node:assert/strict'
import { conferirTitulos, resumirProblemas } from './conferencia-contas-puro.ts'

const contas = [
  { nCodCC: 1, descricao: 'Caixinha', tipo_conta_corrente: 'CX' },
  { nCodCC: 2, descricao: 'Rede - Visa Credito', tipo_conta_corrente: 'AC' },
  { nCodCC: 3, descricao: 'ITAU PIX', tipo_conta_corrente: 'CC' },
]
const comTaxa = new Set([2])
const t = (x: Record<string, unknown>) => ({ codigo_lancamento_integracao: 'nfce10-2', chave_nfe: 'K', valor_documento: 100, data_emissao: '10/12/2026', ...x })

test('cartão e Pix na Caixinha são problema; dinheiro na Caixinha não', () => {
  const p = conferirTitulos([
    t({ codigo_tipo_documento: 'CRC', id_conta_corrente: 1, status_titulo: 'ATRASADO' }),
    t({ codigo_tipo_documento: 'PIX', id_conta_corrente: 1, status_titulo: 'RECEBIDO' }),
    t({ codigo_tipo_documento: 'DIN', id_conta_corrente: 1, status_titulo: 'RECEBIDO' }),
  ], contas, comTaxa)
  assert.deepEqual(p.map((x) => [x.motivo, x.tipo]), [['na_caixinha', 'CRC'], ['na_caixinha', 'PIX']])
})

test('cartão na conta da Rede sem baixa = sem taxa; com baixa parcial (taxa lançada) = certo', () => {
  const p = conferirTitulos([
    t({ codigo_tipo_documento: 'CRC', id_conta_corrente: 2, status_titulo: 'ATRASADO' }),
    t({ codigo_tipo_documento: 'CRD', id_conta_corrente: 2, status_titulo: 'PAGTO PARCIAL' }),
  ], contas, comTaxa)
  assert.deepEqual(p.map((x) => x.motivo), ['sem_taxa'])
})

test('Pix no ITAU PIX em aberto está certo; título fora da NFC-e é ignorado', () => {
  const p = conferirTitulos([
    t({ codigo_tipo_documento: 'PIX', id_conta_corrente: 3, status_titulo: 'ATRASADO' }),
    t({ codigo_lancamento_integracao: 'manual-1', codigo_tipo_documento: 'CRC', id_conta_corrente: 1 }),
  ], contas, comTaxa)
  assert.equal(p.length, 0)
})

test('resumo soma valor e separa os motivos', () => {
  const p = conferirTitulos([
    t({ codigo_tipo_documento: 'CRC', id_conta_corrente: 1, valor_documento: 10.5 }),
    t({ codigo_tipo_documento: 'CRD', id_conta_corrente: 2, status_titulo: 'A VENCER', valor_documento: 20.25 }),
  ], contas, comTaxa)
  assert.deepEqual(resumirProblemas(p), { quantidade: 2, valor: 30.75, caixinha: 1, semTaxa: 1 })
  assert.equal(p[0].nota, 'nfce10-2')
})
