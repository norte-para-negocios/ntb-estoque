import { NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/server'
import { estornarVenda } from '@/lib/vendas-estorno'
import type { LojaOmie } from '@/lib/omie/client'
import { estornarVendaProprio } from '@/lib/estoque/venda-proprio'
import { enviarFatoFrio } from '@/lib/estoque/fechamento'
import { estornarItensProprio } from '@/lib/estoque/estorno-item-proprio'
import { validarItensEstorno } from '@/lib/estoque/estorno-item-puro'
import { validarPedidoRefEstorno } from '@/lib/vendas/pedido-ref-puro'
import { validarCorpoEstorno } from '@/lib/estoque/estorno-corpo-puro'

// Chamada pelo ntb-vendas quando a nota fiscal de uma venda inteira é cancelada: desfaz
// no Omie da loja o que a venda gerou (saídas de estoque e ordens de produção).
// Mesma autenticação de ../../nota-fiscal/route.ts (API key por loja).
// ATENÇÃO: escreve de verdade no Omie da loja (exceto is_test=true, ver client.ts).
export async function POST(request: Request) {
  const auth = request.headers.get('authorization') ?? ''
  const apiKey = auth.startsWith('Bearer ') ? auth.slice(7).trim() : ''
  if (!apiKey) return NextResponse.json({ error: 'Authorization: Bearer <chave> ausente' }, { status: 401 })

  const body = (await request.json().catch(() => null)) as { pedidoRef?: string; itens?: unknown; estornoRef?: string } | null
  if (!body?.pedidoRef) return NextResponse.json({ error: 'pedidoRef obrigatório' }, { status: 400 })
  // pedidoRef entra em filtros (.like) do estorno: valida ANTES de qualquer consulta (revisão ERP, achado 6).
  const erroRef = validarPedidoRefEstorno(body.pedidoRef)
  if (erroRef) return NextResponse.json({ error: erroRef }, { status: 400 })

  // Estorno PARCIAL (item cancelado no Vendas, ticket 33): `itens` + `estornoRef` (id da linha cancelada, dá a idempotência).
  // `estornoRef` sem `itens` NÃO vira estorno da venda inteira (achado 11): 400.
  const parcial = body.itens !== undefined
  const erroCorpo = validarCorpoEstorno(body, validarItensEstorno)
  if (erroCorpo) return NextResponse.json({ error: erroCorpo }, { status: 400 })

  const supabase = createServiceClient()
  const { data: loja } = await supabase
    .from('lojas')
    .select('id, omie_app_key, omie_app_secret, is_test, modo_estoque')
    .eq('integracao_api_key', apiKey)
    .eq('ativo', true)
    .maybeSingle<LojaOmie & { modo_estoque?: string | null }>()
  if (!loja) return NextResponse.json({ error: 'Chave de integração inválida' }, { status: 401 })
  if (loja.modo_estoque === 'nenhum') return NextResponse.json({ ok: true, skipped: true, reason: 'Loja sem controle de estoque' })
  if (loja.modo_estoque === 'proprio') {
    if (parcial) {
      try {
        const r = await estornarItensProprio(supabase, loja.id, body.pedidoRef, body.estornoRef!, body.itens as { codigo: string; quantidade: number }[])
        return NextResponse.json({ parcial: true, ...r })
      } catch (e) {
        return NextResponse.json({ ok: false, reason: e instanceof Error ? e.message : 'Falha ao estornar o item' }, { status: 400 })
      }
    }
    try {
      const r = await estornarVendaProprio(supabase, loja.id, body.pedidoRef)
      // A venda estornada sai do faturamento (o histórico fica) e o fato do Contabo é atualizado.
      const cancelada = await supabase.rpc('cancelar_venda_proprio', { p_loja: loja.id, p_ref: body.pedidoRef })
      const vendaId = (cancelada.data as { venda_id?: number } | null)?.venda_id
      if (vendaId) await enviarFatoFrio(supabase, loja.id, { vendaIds: [vendaId] })
      return NextResponse.json({ ok: r.falhas === 0, ...r })
    } catch (e) {
      return NextResponse.json({ ok: false, reason: e instanceof Error ? e.message : 'Falha ao estornar a venda' }, { status: 400 })
    }
  }
  // Loja Omie: só o estorno da venda inteira existe. Item cancelado fica para o gerente conferir (nunca chama o Omie por item).
  if (parcial) return NextResponse.json({ ok: false, parcial_nao_suportado: true, reason: 'Estorno de item não é suportado em loja Omie: confira no Omie' })
  if (!loja.omie_app_key || !loja.omie_app_secret) return NextResponse.json({ skipped: true, reason: 'Loja sem Omie configurada' })

  try {
    const r = await estornarVenda(supabase, loja, body.pedidoRef)
    return NextResponse.json({ ok: r.falhas === 0, ...r })
  } catch (e) {
    return NextResponse.json({ ok: false, reason: e instanceof Error ? e.message : 'Falha ao estornar a venda' }, { status: 400 })
  }
}
