// Conferência diária das contas das vendas no Omie (migration 482). Só LÊ o Omie (ListarContasCorrentes e
// ListarContasReceber); a única escrita é no nosso banco: grava a rodada e devolve para a fila do roteamento
// (fin_roteamento_pendente) a nota que ainda tem cartão/Pix na Caixinha, para o cron rotear-pendentes corrigir.
// Cartão sem taxa só avisa (não relança nada sozinho).
import { omieRequest, type LojaOmie } from './client'
import { createServiceClient } from '@/lib/supabase/server'
import { addDias, relogioBahia } from '@/lib/estoque/espelho-lojas'
import { conferirTitulos, resumirProblemas, type ContaConferida, type TituloConferido } from './conferencia-contas-puro'

/** Quantos dias para trás (ontem incluso) a conferência olha. */
export const DIAS_CONFERIDOS = 3

const br = (iso: string) => iso.split('-').reverse().join('/')

async function contas(loja: LojaOmie): Promise<ContaConferida[]> {
  const out: ContaConferida[] = []
  for (let pagina = 1; pagina <= 20; pagina++) {
    const r = await omieRequest<{ total_de_paginas?: number; ListarContasCorrentes?: ContaConferida[] }>({
      loja_id: loja.id, omie_app_key: loja.omie_app_key, omie_app_secret: loja.omie_app_secret, is_test: loja.is_test,
      endpoint: 'v1/geral/contacorrente', call: 'ListarContasCorrentes',
      data: { pagina, registros_por_pagina: 100, apenas_importado_api: 'N' },
    })
    out.push(...(r?.ListarContasCorrentes ?? []))
    if (pagina >= Number(r?.total_de_paginas ?? 1)) break
  }
  return out
}

async function titulos(loja: LojaOmie, de: string, ate: string): Promise<TituloConferido[]> {
  const out: TituloConferido[] = []
  for (let pagina = 1; pagina <= 40; pagina++) {
    const r = await omieRequest<{ total_de_paginas?: number; conta_receber_cadastro?: TituloConferido[] }>({
      loja_id: loja.id, omie_app_key: loja.omie_app_key, omie_app_secret: loja.omie_app_secret, is_test: loja.is_test,
      endpoint: 'v1/financas/contareceber', call: 'ListarContasReceber',
      data: { pagina, registros_por_pagina: 500, apenas_importado_api: 'S', filtrar_por_emissao_de: br(de), filtrar_por_emissao_ate: br(ate) },
    })
    out.push(...(r?.conta_receber_cadastro ?? []))
    if (pagina >= Number(r?.total_de_paginas ?? 1)) break
  }
  return out
}

export type ResultadoConferencia = { loja: number; ok: boolean; titulos: number; problemas: number; valor: number; reenfileiradas: number; erro?: string }

export async function conferirContasLoja(loja: LojaOmie, agora = new Date()): Promise<ResultadoConferencia> {
  const sb = createServiceClient({ semAutor: true })
  const { hoje } = relogioBahia(agora)
  const ate = addDias(hoje, -1)
  const de = addDias(hoje, -DIAS_CONFERIDOS)
  try {
    const { data: regras, error: eR } = await sb.from('omie_contas_regras').select('n_cod_cc, taxa_percentual').eq('loja_id', loja.id)
    if (eR) throw new Error(`omie_contas_regras: ${eR.message}`)
    const comTaxa = new Set((regras ?? []).filter((r) => Number(r.taxa_percentual) > 0).map((r) => Number(r.n_cod_cc)))
    const lista = await titulos(loja, de, ate)
    const problemas = conferirTitulos(lista, await contas(loja), comTaxa)
    const resumo = resumirProblemas(problemas)

    // Nota com cartão/Pix na Caixinha que já passou pela fila: volta para a fila (o roteamento só mexe no que está em conta de caixa).
    const chaves = [...new Set(problemas.filter((p) => p.motivo === 'na_caixinha' && p.chNFe).map((p) => p.chNFe))]
    let reenfileiradas = 0
    if (chaves.length) {
      const { data, error } = await sb.from('fin_roteamento_pendente')
        .update({ status: 'Pendente', tentativas: 0, proximo_em: new Date().toISOString(), ultimo_motivo: 'conferência diária: ainda na Caixinha', updated_at: new Date().toISOString() })
        .eq('loja_id', loja.id).in('ch_nfe', chaves).in('status', ['Concluido', 'Desistiu']).select('id')
      if (error) console.error(`conferencia-contas: loja ${loja.id}, reenfileirar: ${error.message}`)
      reenfileiradas = data?.length ?? 0
    }

    const { error: eG } = await sb.from('fin_conferencia_contas').insert({
      loja_id: loja.id, emissao_de: de, emissao_ate: ate, titulos: lista.length,
      quantidade: resumo.quantidade, valor: resumo.valor, reenfileiradas, itens: problemas.slice(0, 500),
    })
    if (eG) throw new Error(`gravar conferência: ${eG.message}`)
    return { loja: loja.id, ok: true, titulos: lista.length, problemas: resumo.quantidade, valor: resumo.valor, reenfileiradas }
  } catch (e) {
    const erro = e instanceof Error ? e.message : String(e)
    await sb.from('fin_conferencia_contas').insert({ loja_id: loja.id, emissao_de: de, emissao_ate: ate, erro: erro.slice(0, 1000) })
    return { loja: loja.id, ok: false, titulos: 0, problemas: 0, valor: 0, reenfileiradas: 0, erro }
  }
}

/** Lojas com regras de conta cadastradas (omie_contas_regras): só elas têm roteamento de cartão para conferir. */
export async function lojasComRegras(lojas: LojaOmie[]): Promise<LojaOmie[]> {
  const sb = createServiceClient({ semAutor: true })
  const { data, error } = await sb.from('omie_contas_regras').select('loja_id')
  if (error) throw new Error(`omie_contas_regras: ${error.message}`)
  const ids = new Set((data ?? []).map((r) => Number(r.loja_id)))
  return lojas.filter((l) => ids.has(l.id))
}
