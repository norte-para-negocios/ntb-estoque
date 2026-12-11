import { createServiceClient } from '@/lib/supabase/server'
import type { LojaOmie } from './client'
import type { IncluirNfcePayload } from './nota-fiscal-venda'
import { rotearTitulosDeCartao } from './roteamento-cartao'
import { esperaRoteamentoMin, MAX_TENTATIVAS_ROTEAMENTO } from './roteamento-cartao-puro'

/** Guarda a nota para nova tentativa do roteamento. Nunca lanca (sem a migration 480, so loga). */
export async function guardarRoteamentoPendente(loja: LojaOmie, payload: IncluirNfcePayload): Promise<void> {
  try {
    const supabase = createServiceClient({ semAutor: true })
    const { error } = await supabase.from('fin_roteamento_pendente').upsert(
      {
        loja_id: loja.id,
        ch_nfe: payload.chNFe,
        payload,
        status: 'Pendente',
        tentativas: 0,
        proximo_em: new Date(Date.now() + esperaRoteamentoMin(1) * 60_000).toISOString(),
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'loja_id,ch_nfe', ignoreDuplicates: true },
    )
    if (error) console.error('roteamento-pendente: nao guardou', payload.chNFe, error.message)
  } catch (e) {
    console.error('roteamento-pendente: nao guardou', payload.chNFe, e)
  }
}

type Linha = { id: number; loja_id: number; ch_nfe: string; payload: IncluirNfcePayload; tentativas: number }

/** Cron: tenta de novo as notas vencidas, uma por vez (o Omie nao gosta de paralelo). */
export async function processarRoteamentoPendente(limite = 30) {
  const supabase = createServiceClient({ semAutor: true })
  // Linha presa em 'Processando' (rodada que caiu no meio) volta para a fila depois de 15 min.
  await supabase
    .from('fin_roteamento_pendente')
    .update({ status: 'Pendente', updated_at: new Date().toISOString() })
    .eq('status', 'Processando')
    .lt('updated_at', new Date(Date.now() - 15 * 60_000).toISOString())
  const { data: linhas, error } = await supabase
    .from('fin_roteamento_pendente')
    .select('id, loja_id, ch_nfe, payload, tentativas')
    .eq('status', 'Pendente')
    .lte('proximo_em', new Date().toISOString())
    .order('proximo_em', { ascending: true })
    .limit(limite)
    .returns<Linha[]>()
  if (error) return { tentadas: 0, concluidas: 0, pendentes: 0, desistiu: 0, erro: error.message }

  const lojaIds = [...new Set((linhas ?? []).map((l) => l.loja_id))]
  const { data: lojas } = lojaIds.length
    ? await supabase.from('lojas').select('id, omie_app_key, omie_app_secret, is_test').in('id', lojaIds).returns<LojaOmie[]>()
    : { data: [] as LojaOmie[] }
  const porId = new Map((lojas ?? []).map((l) => [l.id, l]))

  const r = { tentadas: 0, concluidas: 0, pendentes: 0, desistiu: 0 }
  for (const l of linhas ?? []) {
    const loja = porId.get(l.loja_id)
    if (!loja?.omie_app_key) continue
    // Trava: so segue quem conseguiu trocar Pendente -> Processando (outra rodada pode ter pego a mesma nota).
    const { data: pega } = await supabase
      .from('fin_roteamento_pendente')
      .update({ status: 'Processando', updated_at: new Date().toISOString() })
      .eq('id', l.id)
      .eq('status', 'Pendente')
      .select('id')
    if (!pega?.length) continue
    r.tentadas++
    const { pendente } = await rotearTitulosDeCartao(loja, l.payload)
    const tentativas = l.tentativas + 1
    const status = !pendente ? 'Concluido' : tentativas >= MAX_TENTATIVAS_ROTEAMENTO ? 'Desistiu' : 'Pendente'
    if (status === 'Concluido') r.concluidas++
    else if (status === 'Desistiu') r.desistiu++
    else r.pendentes++
    await supabase
      .from('fin_roteamento_pendente')
      .update({
        status,
        tentativas,
        proximo_em: new Date(Date.now() + esperaRoteamentoMin(tentativas + 1) * 60_000).toISOString(),
        ultimo_motivo: pendente ? 'titulo ainda nao roteado (ver integration_attempts RoteamentoCartao)' : null,
        updated_at: new Date().toISOString(),
      })
      .eq('id', l.id)
  }
  return r
}
