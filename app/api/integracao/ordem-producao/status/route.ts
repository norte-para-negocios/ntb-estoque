import { NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/server'
import { montarStatusPedido, normalizarPedidoRef, ehTabelaAusente, situacaoAtualDoItem, aplicarSituacaoAtual, juntarSituacoesDoCodigo, type LinhaRegistroPedido, type SituacaoAtualItem } from '@/lib/vendas/registro-pedido-venda'
import { escaparLike } from '@/lib/vendas/pedido-ref-puro'
import { chaveSaidaVenda, ocorrenciasPorCodigo } from '@/lib/vendas/venda-idempotente'

// GET /api/integracao/ordem-producao/status?pedidoRef=<id do pedido no Norte Vendas> (02/11/2026).
// O Vendas consulta quando a baixa ficou "incerta" (desistiu de esperar a resposta do POST). Responde a partir do
// registro que o POST grava ANTES de mexer no estoque (venda_integracao_pedidos, migration 319): se chegou, se
// terminou e o resultado de cada item. Só leitura: não chama o Omie.
// Ticket 34 (F-09): para loja Omie o último envio concluído de cada item também traz `atual` (estado de HOJE da saída em `movimentos`
// e da OP: o cron do ERP conclui depois o que a resposta deu como Erro/na fila), para o Vendas só marcar a baixa ok com a saída concluída. Mesma autenticação das outras rotas de
// integração (lojas.integracao_api_key). Tabela ausente/erro = 503 (o Vendas mantém a baixa incerta).
export async function GET(request: Request) {
  const auth = request.headers.get('authorization') ?? ''
  const apiKey = auth.startsWith('Bearer ') ? auth.slice(7).trim() : ''
  if (!apiKey) return NextResponse.json({ error: 'Authorization: Bearer <chave> ausente' }, { status: 401 })

  const pedidoRef = normalizarPedidoRef(new URL(request.url).searchParams.get('pedidoRef'))
  if (!pedidoRef) return NextResponse.json({ error: 'Informe pedidoRef' }, { status: 400 })

  const supabase = createServiceClient()
  const { data: loja } = await supabase
    .from('lojas')
    .select('id')
    .eq('integracao_api_key', apiKey)
    .eq('ativo', true)
    .maybeSingle<{ id: number }>()
  if (!loja) return NextResponse.json({ error: 'Chave de integração inválida' }, { status: 401 })

  const [linhas, primeiro, ultimo] = await Promise.all([
    supabase
      .from('venda_integracao_pedidos')
      .select('recebido_em, concluido_em, itens, resultados')
      .eq('loja_id', loja.id)
      .eq('pedido_ref', pedidoRef)
      .order('recebido_em', { ascending: true })
      .limit(200),
    supabase.from('venda_integracao_pedidos').select('recebido_em').eq('loja_id', loja.id).order('recebido_em', { ascending: true }).limit(1).maybeSingle<{ recebido_em: string }>(),
    supabase.from('venda_integracao_pedidos').select('recebido_em').eq('loja_id', loja.id).order('recebido_em', { ascending: false }).limit(1).maybeSingle<{ recebido_em: string }>(),
  ])
  const erro = linhas.error ?? primeiro.error ?? ultimo.error
  if (erro) {
    console.error('integracao/ordem-producao/status:', erro.message)
    return NextResponse.json(
      { error: ehTabelaAusente(erro) ? 'Registro de pedidos ainda não ativado no Estoque' : 'Falha ao consultar o registro de pedidos' },
      { status: 503 }
    )
  }

  const status = montarStatusPedido(pedidoRef, (linhas.data ?? []) as LinhaRegistroPedido[], {
    primeiro: primeiro.data?.recebido_em ?? null,
    ultimo: ultimo.data?.recebido_em ?? null,
  })
  // Falha ao ler o estado atual nunca derruba a consulta: sem `atual` o Vendas segue com o que ficou gravado (e mantém incerto).
  const atual = await estadoAtualDosItens(supabase, loja.id, pedidoRef, status).catch((e) => {
    console.error('integracao/ordem-producao/status: falha ao ler o estado atual dos itens:', e instanceof Error ? e.message : e)
    return new Map<string, SituacaoAtualItem>()
  })
  return NextResponse.json(atual.size ? aplicarSituacaoAtual(status, atual) : status)
}

/** Estado de hoje de cada item do último envio concluído (só envio de loja Omie: é lá que a saída e a OP concluem depois, pelos crons). */
async function estadoAtualDosItens(supabase: ReturnType<typeof createServiceClient>, lojaId: number, pedidoRef: string, status: ReturnType<typeof montarStatusPedido>) {
  const out = new Map<string, SituacaoAtualItem>()
  const concluidos = status.envios.filter((e) => e.concluidoEm)
  const ultimo = concluidos[concluidos.length - 1]
  if (!ultimo) return out
  const modos = await supabase.from('venda_integracao_pedidos').select('modo').eq('loja_id', lojaId).eq('pedido_ref', pedidoRef).not('concluido_em', 'is', null).order('recebido_em', { ascending: false }).limit(1).maybeSingle<{ modo: string | null }>()
  if (modos.data?.modo !== 'omie') return out
  const codigos = [...new Set(ultimo.itens.map((i) => i.codigo))]
  const { data: produtos } = await supabase.from('produtos').select('codigo, codigo_produto').eq('loja_id', lojaId).in('codigo', codigos).returns<{ codigo: string; codigo_produto: number }[]>()
  const codigoProduto = new Map((produtos ?? []).map((p) => [p.codigo, p.codigo_produto]))
  const ocorrencias = ocorrenciasPorCodigo(ultimo.itens.map((i) => ({ codigo: i.codigo })))
  const chaves = ultimo.itens.flatMap((it, i) => { const cp = codigoProduto.get(it.codigo); return cp != null ? [chaveSaidaVenda(pedidoRef, cp, ocorrencias[i])] : [] })
  const [movs, vinculos, fila] = await Promise.all([
    chaves.length ? supabase.from('movimentos').select('venda_chave, status').eq('loja_id', lojaId).in('venda_chave', chaves).returns<{ venda_chave: string; status: string }[]>() : Promise.resolve({ data: [] as { venda_chave: string; status: string }[] }),
    supabase.from('venda_op_vinculo').select('codigo_produto, ocorrencia, estado').eq('loja_id', lojaId).eq('pedido_ref', pedidoRef).returns<{ codigo_produto: number; ocorrencia: number; estado: string }[]>(),
    supabase.from('vendas_integracao_fila').select('payload, status').eq('loja_id', lojaId).eq('tipo', 'op').ilike('ref', escaparLike(pedidoRef)).returns<{ payload: { codigo?: string } | null; status: string }[]>(),
  ])
  const statusSaida = new Map((movs.data ?? []).map((m) => [m.venda_chave, m.status]))
  // Mesmo código mais de uma vez no pedido: junta pelo PIOR estado (achado 4), não pelo último que sobrescreve.
  const porCodigo = new Map<string, { atual: SituacaoAtualItem | null }[]>()
  ultimo.itens.forEach((it, i) => {
    const cp = codigoProduto.get(it.codigo)
    const filaDoItem = (fila.data ?? []).filter((f) => f.payload?.codigo === it.codigo).map((f) => f.status)
    const situacao = situacaoAtualDoItem(it as { op?: unknown; baixa?: unknown }, {
      saidaStatus: cp != null ? statusSaida.get(chaveSaidaVenda(pedidoRef, cp, ocorrencias[i])) ?? null : null,
      vinculoEstado: (vinculos.data ?? []).find((v) => v.codigo_produto === cp && v.ocorrencia === ocorrencias[i])?.estado ?? null,
      filaOp: filaDoItem.length ? (filaDoItem.every((x) => x === 'Concluido') ? 'Concluido' : filaDoItem.includes('Erro') ? 'Erro' : 'Pendente') : null,
    })
    porCodigo.set(it.codigo, [...(porCodigo.get(it.codigo) ?? []), { atual: situacao }])
  })
  for (const [codigo, ocs] of porCodigo) {
    const junto = juntarSituacoesDoCodigo(ocs)
    if (junto) out.set(codigo, junto)
  }
  return out
}
