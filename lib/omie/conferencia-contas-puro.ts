// Conferência diária das contas das vendas no Omie (11/12/2026, pedido do Joaquim depois do imposto a mais de outubro):
// título da NFC-e de cartão/Pix que ficou na conta de caixa (vira "dinheiro" no Omie) ou cartão sem a taxa da maquininha.
// Puro (sem @/): node --test lib/omie/conferencia-contas-puro.test.ts

export type ContaConferida = { nCodCC: number; descricao: string; tipo_conta_corrente?: string }
export type TituloConferido = {
  codigo_lancamento_omie?: number
  chave_nfe?: string
  valor_documento?: number
  id_conta_corrente?: number
  data_emissao?: string
  status_titulo?: string
  codigo_tipo_documento?: string
  codigo_lancamento_integracao?: string
}

export type MotivoProblema = 'na_caixinha' | 'sem_taxa'
export type ProblemaConta = {
  motivo: MotivoProblema
  nota: string // ex. nfce1736-2
  chNFe: string
  tipo: string // CRC | CRD | PIX
  valor: number
  conta: string
  emissao: string // dd/mm/aaaa
}

const SEM_BAIXA = new Set(['A VENCER', 'VENCE HOJE', 'ATRASADO', 'ABERTO', 'EM ABERTO'])
const CARTAO = new Set(['CRC', 'CRD'])

/**
 * Problemas dos títulos de NFC-e (código de integração "nfce…"):
 * - cartão ou Pix numa conta de caixa (tipo CX) = venda contada como dinheiro;
 * - cartão sem baixa numa conta que tem taxa cadastrada (omie_contas_regras) = taxa da maquininha não lançada.
 * Dinheiro e títulos que não vieram da NFC-e ficam de fora.
 */
export function conferirTitulos(titulos: TituloConferido[], contas: ContaConferida[], contasComTaxa: Set<number>): ProblemaConta[] {
  const porId = new Map(contas.map((c) => [Number(c.nCodCC), c]))
  const out: ProblemaConta[] = []
  for (const t of titulos) {
    const integ = String(t.codigo_lancamento_integracao ?? '')
    if (!integ.startsWith('nfce')) continue
    const tipo = String(t.codigo_tipo_documento ?? '').toUpperCase()
    if (!CARTAO.has(tipo) && tipo !== 'PIX') continue
    const idConta = Number(t.id_conta_corrente)
    const conta = porId.get(idConta)
    const base = {
      nota: integ.replace(/^(nfce\d+-\d+).*$/, '$1'),
      chNFe: String(t.chave_nfe ?? ''),
      tipo,
      valor: Number(t.valor_documento) || 0,
      conta: conta?.descricao ?? String(idConta || '?'),
      emissao: String(t.data_emissao ?? ''),
    }
    if (String(conta?.tipo_conta_corrente ?? '').toUpperCase() === 'CX') {
      out.push({ motivo: 'na_caixinha', ...base })
    } else if (CARTAO.has(tipo) && contasComTaxa.has(idConta) && SEM_BAIXA.has(String(t.status_titulo ?? '').trim().toUpperCase())) {
      out.push({ motivo: 'sem_taxa', ...base })
    }
  }
  return out
}

/** Resumo para a notificação: quantidade, valor e uma frase curta. */
export function resumirProblemas(p: ProblemaConta[]): { quantidade: number; valor: number; caixinha: number; semTaxa: number } {
  const caixinha = p.filter((x) => x.motivo === 'na_caixinha').length
  return {
    quantidade: p.length,
    valor: Math.round(p.reduce((t, x) => t + x.valor, 0) * 100) / 100,
    caixinha,
    semTaxa: p.length - caixinha,
  }
}
