// Estorno de item cancelado no Vendas, loja de estoque PRÓPRIO (F-07/F-10, ticket 33). Sem Omie (nunca importa o Omie).
// O estorno da venda inteira (estornarVendaProprio) desfaz tudo; este aqui desfaz SÓ a quantidade do item cancelado:
//  - produto sem receita: uma ENTRADA (origem ESTORNO_ITEM) no local de onde a venda tirou;
//  - produto com receita: a entrada acima + o desfazer da produção da OP na mesma quantidade (produto -q, insumos +q pela ficha).
// Idempotente: chave (origem, ref = pedido|est|<estornoRef>, produto, local, linha). Confere o que já saiu: nunca devolve mais.
import type { SupabaseClient } from '@supabase/supabase-js'
import { entrada, producao } from './ledger'
import { exigirLeitura } from './venda-proprio-leituras'
import {
  agruparPorLocal, planejarDevolucao, refDevolucaoItem, refDevolucaoResto, ORIGEM_ESTORNO_ITEM, type ItemEstorno, type SaidaDoLocal,
} from './estorno-item-puro'

export type ResultadoEstornoItens = {
  ok: boolean
  devolvidos: { codigo: string; quantidade: number; local: number }[]
  duplicados: number
  falhas: number
  detalhes: string[]
}

type Mov = { id: number; codigo_produto: number; codigo_local_estoque: number; quantidade: number; tipo: string; ref: string; origem: string; reverses_id: number | null }

/** O que a venda tirou (VENDA, ainda não estornada inteira) e o que já voltou por estorno de item, por produto e local. */
export async function lerSaidasEDevolucoes(supabase: SupabaseClient, lojaId: number, pedidoRef: string, produtos: number[]) {
  const vendas = exigirLeitura(
    await supabase.from('estoque_movimentos').select('id, codigo_produto, codigo_local_estoque, quantidade, tipo, ref, origem, reverses_id')
      .eq('loja_id', lojaId).eq('origem', 'VENDA').eq('ref', pedidoRef).in('codigo_produto', produtos),
    'saídas da venda'
  ) as Mov[]
  const idsVenda = vendas.map((m) => m.id)
  const estornados = new Set<number>()
  if (idsVenda.length) {
    const rev = exigirLeitura(await supabase.from('estoque_movimentos').select('reverses_id').eq('loja_id', lojaId).in('reverses_id', idsVenda), 'estornos da venda') as { reverses_id: number }[]
    for (const r of rev) estornados.add(Number(r.reverses_id))
  }
  const devs = exigirLeitura(
    await supabase.from('estoque_movimentos').select('id, codigo_produto, codigo_local_estoque, quantidade, tipo, ref, origem, reverses_id')
      .eq('loja_id', lojaId).eq('origem', ORIGEM_ESTORNO_ITEM).eq('tipo', 'ENT').like('ref', `${pedidoRef}|est|%`).in('codigo_produto', produtos),
    'devoluções da venda'
  ) as Mov[]
  const saidas = new Map<number, SaidaDoLocal[]>()
  const devolvido = new Map<number, Map<number, number>>()
  for (const p of produtos) {
    const vs = vendas.filter((m) => m.codigo_produto === p && !estornados.has(Number(m.id)) && Number(m.quantidade) < 0)
    saidas.set(p, agruparPorLocal(vs.map((m) => ({ local: Number(m.codigo_local_estoque), quantidade: -Number(m.quantidade) }))))
    const dm = new Map<number, number>()
    for (const d of devs.filter((x) => x.codigo_produto === p)) dm.set(Number(d.codigo_local_estoque), (dm.get(Number(d.codigo_local_estoque)) ?? 0) + Number(d.quantidade))
    devolvido.set(p, dm)
  }
  return { saidas, devolvido, devs }
}

/** Desfaz a produção da OP da venda na quantidade `q` (produto -q no destino, insumos +q pela ficha, no local de consumo). */
async function desfazerProducao(supabase: SupabaseClient, lojaId: number, pedidoRef: string, produto: number, q: number, ref: string, linha: number, localPadrao: number) {
  const { data: ops } = await supabase.from('ordens_producao').select('identificacao_codigo_local_estoque, local_destino, concluida')
    .eq('loja_id', lojaId).like('venda_ref', `${pedidoRef}|${produto}|%`).order('id')
  const op = ((ops ?? []) as { identificacao_codigo_local_estoque: number | null; local_destino: number | null; concluida: unknown }[]).find((o) => o.concluida === true || o.concluida === 'S')
  if (!op) return // OP já excluída ou nunca concluída: nada a desfazer além da saída
  const consumo = Number(op.identificacao_codigo_local_estoque ?? localPadrao)
  const destino = Number(op.local_destino ?? consumo)
  const { data: itens, error } = await supabase.rpc('expandir_receita', { p_loja: lojaId, p_produto: produto, p_quantidade: q })
  if (error) throw new Error(`receita: ${error.message}`)
  await producao({ lojaId, local: destino, produto, quantidade: -q, origem: ORIGEM_ESTORNO_ITEM, ref: `${ref}|prd`, linha, obs: `Estorno de item da venda ${pedidoRef}` })
  for (const i of (itens ?? []) as { codigo_insumo: number; quantidade: number }[]) {
    await producao({ lojaId, local: consumo, produto: Number(i.codigo_insumo), quantidade: Number(i.quantidade), origem: ORIGEM_ESTORNO_ITEM, ref: `${ref}|prd`, linha, obs: `Estorno de item da venda ${pedidoRef}` })
  }
}

async function temFicha(supabase: SupabaseClient, lojaId: number, produto: number) {
  const f = exigirLeitura(await supabase.from('fichas_tecnicas').select('codigo_produto').eq('loja_id', lojaId).eq('ativa', true).eq('codigo_produto', produto), 'ficha técnica') as unknown[]
  return f.length > 0
}

/** Devolve `quantidade` de um produto nos locais certos. Usado pelo item (ref do item) e pela sobra do estorno inteiro. */
export async function devolverProduto(
  supabase: SupabaseClient, lojaId: number, pedidoRef: string, produto: number, quantidade: number, ref: string, linha: number,
  saidas: SaidaDoLocal[], devolvido: Map<number, number>
): Promise<{ local: number; quantidade: number; duplicado: boolean }[]> {
  const plano = planejarDevolucao(quantidade, saidas, devolvido)
  const receita = plano.length ? await temFicha(supabase, lojaId, produto) : false
  const out: { local: number; quantidade: number; duplicado: boolean }[] = []
  for (const p of plano) {
    const r = await entrada({ lojaId, local: p.local, produto, quantidade: p.quantidade, origem: ORIGEM_ESTORNO_ITEM, ref, linha, obs: `Estorno de item da venda ${pedidoRef}` })
    if (receita) await desfazerProducao(supabase, lojaId, pedidoRef, produto, p.quantidade, ref, linha, p.local)
    out.push({ local: p.local, quantidade: p.quantidade, duplicado: r.duplicado === true })
  }
  return out
}

export async function estornarItensProprio(supabase: SupabaseClient, lojaId: number, pedidoRef: string, estornoRef: string, itens: ItemEstorno[]): Promise<ResultadoEstornoItens> {
  const r: ResultadoEstornoItens = { ok: true, devolvidos: [], duplicados: 0, falhas: 0, detalhes: [] }
  const codigos = Array.from(new Set(itens.map((i) => i.codigo)))
  const prods = exigirLeitura(await supabase.from('produtos').select('codigo, codigo_produto').eq('loja_id', lojaId).in('codigo', codigos), 'produtos') as { codigo: string; codigo_produto: number }[]
  const porCodigo = new Map(prods.map((p) => [p.codigo, Number(p.codigo_produto)]))
  const ids = Array.from(new Set(prods.map((p) => Number(p.codigo_produto))))
  const { saidas, devolvido, devs } = await lerSaidasEDevolucoes(supabase, lojaId, pedidoRef, ids)
  const ref = refDevolucaoItem(pedidoRef, estornoRef)
  for (let k = 0; k < itens.length; k++) {
    const it = itens[k]
    const produto = porCodigo.get(it.codigo)
    if (!produto) { r.detalhes.push(`${it.codigo}: produto sem cadastro no estoque (nada a estornar)`); continue }
    // Repetição do mesmo estorno: a chave (ref, produto, linha) já existe, então não devolve de novo.
    if (devs.some((d) => d.ref === ref && Number(d.codigo_produto) === produto)) { r.duplicados++; continue }
    try {
      const feitos = await devolverProduto(supabase, lojaId, pedidoRef, produto, it.quantidade, ref, k, saidas.get(produto) ?? [], devolvido.get(produto) ?? new Map())
      for (const f of feitos) {
        if (f.duplicado) r.duplicados++
        else r.devolvidos.push({ codigo: it.codigo, quantidade: f.quantidade, local: f.local })
      }
      if (!feitos.length) r.detalhes.push(`${it.codigo}: nada saiu no estoque para devolver`)
    } catch (e) {
      r.falhas++
      r.ok = false
      r.detalhes.push(`${it.codigo}: ${e instanceof Error ? e.message : 'falha ao estornar o item'}`)
    }
  }
  return r
}

/** Produtos da venda que já tiveram estorno de item (o estorno da venda inteira devolve só a sobra deles). */
export async function produtosComEstornoParcial(supabase: SupabaseClient, lojaId: number, pedidoRef: string): Promise<Set<number>> {
  const devs = exigirLeitura(
    await supabase.from('estoque_movimentos').select('codigo_produto').eq('loja_id', lojaId).eq('origem', ORIGEM_ESTORNO_ITEM).eq('tipo', 'ENT').like('ref', `${pedidoRef}|est|%`),
    'devoluções parciais'
  ) as { codigo_produto: number }[]
  return new Set(devs.map((d) => Number(d.codigo_produto)))
}

/** Estorno da venda inteira para os produtos que já tiveram estorno parcial: devolve só a sobra (saiu - já voltou). */
export async function devolverSobra(supabase: SupabaseClient, lojaId: number, pedidoRef: string, produtos: number[]): Promise<{ devolvidos: number; falhas: string[] }> {
  const { saidas, devolvido } = await lerSaidasEDevolucoes(supabase, lojaId, pedidoRef, produtos)
  const falhas: string[] = []
  let devolvidos = 0
  for (const p of produtos) {
    const total = (saidas.get(p) ?? []).reduce((a, s) => a + s.saiu, 0)
    try {
      const feitos = await devolverProduto(supabase, lojaId, pedidoRef, p, total, refDevolucaoResto(pedidoRef), 0, saidas.get(p) ?? [], devolvido.get(p) ?? new Map())
      devolvidos += feitos.filter((f) => !f.duplicado).length
    } catch (e) {
      falhas.push(`produto ${p}: ${e instanceof Error ? e.message : 'falha ao devolver a sobra'}`)
    }
  }
  return { devolvidos, falhas }
}
