import type { ItemCentral, ModuloCentral, TipoSecao } from './modulos'
// @ts-expect-error: o import com extensão .ts é exigido pelo node --test (type stripping); o tsc do Next não o aceita
import { ehRotaFinancas, navItemVisivel } from '../nav-visivel.ts'
import type { CtxVisibilidade, NavRegra } from '../nav-visivel'

// Visibilidade dos itens da central. NÃO inventa regra nova: cada item herda a do item de menu (NAV_ITEMS) dono da rota,
// com o mesmo filtro (navItemVisivel) que Sidebar.tsx / MobileNav.tsx aplicam.

export type { CtxVisibilidade, NavRegra }

const semQuery = (href: string) => href.split('?')[0]

/**
 * Espelho de ROTAS_SO_DEV (lib/recursos-dev.ts). Não dá para importar de lá num componente de cliente
 * (puxa lib/auth, só servidor). lib/central/modulos.test.ts garante que as duas listas não se afastem.
 */
export const ROTAS_SO_DEV_ESPELHO: readonly string[] = [
  '/sugestao-compra',
  '/tarefas-compras',
  '/requisicao-compra',
  '/pedido-compra',
  '/devolucao-fornecedor',
  '/nfe-saida',
  '/transferencia-loja',
  '/contador',
  '/relatorio-posicao-estoque',
  '/relatorio-cmv',
  '/relatorio-produtos-fornecedor',
  '/financeiro',
  '/relatorios/dinamico',
  '/relatorio-consumo',
  '/relatorio-perdas',
  '/relatorio-variacao-preco',
  '/relatorio-engenharia-cardapio',
  '/cliente',
  '/historico-cadastro',
  '/migracao-omie',
  '/plataforma',
  '/porta',
]

/** Item de menu que governa a visibilidade do item da central (regra explícita ou NAV de maior prefixo). */
export function navDoItem(item: ItemCentral, nav: readonly NavRegra[]): NavRegra | null {
  if (item.regra) return nav.find((n) => n.href === item.regra) ?? null
  if (!item.href) return null
  const h = semQuery(item.href)
  let melhor: NavRegra | null = null
  for (const n of nav) {
    if ((h === n.href || h.startsWith(n.href + '/')) && (melhor == null || n.href.length > melhor.href.length)) melhor = n
  }
  return melhor
}

export function itemVisivel(item: ItemCentral, nav: readonly NavRegra[], ctx: CtxVisibilidade): boolean {
  if (item.emBreve) return true // "em breve" aparece sempre (desabilitado); Finanças é só informativo
  // Flags de modo próprias do item (relatórios que a página recusa em certos modos de loja, tela só do desktop).
  if (item.soEstoqueProprio && !ctx.estoqueProprio) return false
  if (item.comEstoque && !ctx.temEstoque) return false
  if (item.soOmie && (ctx.estoqueProprio || !ctx.temEstoque)) return false // modo Omie = tem estoque e não é próprio
  if (item.soDesktop && !ctx.desktop) return false
  const n = navDoItem(item, nav)
  // Quem não é dev nunca vê recurso só-dev nem o Pacioli no menu novo (regra do dono: Pacioli só dev).
  // Exceção: rota do novo Finanças com a loja liberada (lojas.financas_novo): as permissões de cada tela continuam valendo.
  if (!ctx.isSuperAdmin && ((itemSoDev(item, nav) && !financasLiberadoNoCtx(item, ctx)) || n?.soPacioli)) return false
  return n ? navItemVisivel(n, ctx) : true
}

/** Item do novo Finanças numa loja com a flag financas_novo: deixa de ser só-dev. */
function financasLiberadoNoCtx(item: ItemCentral, ctx: CtxVisibilidade): boolean {
  return !!ctx.financasNovo && ehRotaFinancas(item.href)
}

/** Etiqueta "só dev": item de menu superAdmin ou rota ainda listada em ROTAS_SO_DEV. */
export function itemSoDev(item: ItemCentral, nav: readonly NavRegra[]): boolean {
  if (item.emBreve || !item.href) return false
  if (navDoItem(item, nav)?.superAdmin) return true
  const h = semQuery(item.href)
  return ROTAS_SO_DEV_ESPELHO.some((r) => h === r || h.startsWith(r + '/'))
}

export type ItemPronto = ItemCentral & { soDev: boolean; cadeado: boolean }
export type SecaoPronta = { nome: string; itens: ItemPronto[]; tipo?: TipoSecao; desc?: string }
export type ModuloPronto = {
  id: string
  nome: string
  desc: string
  icone: ModuloCentral['icone']
  href: string
  novos: ItemPronto[]
  telas: ItemPronto[]
  secoes: SecaoPronta[]
}

/** Módulo já filtrado por permissão/loja, com as etiquetas calculadas. Seções vazias somem. */
export function moduloVisivel(m: ModuloCentral, nav: readonly NavRegra[], ctx: CtxVisibilidade): ModuloPronto {
  const pronto = (i: ItemCentral): ItemPronto => ({
    ...i,
    soDev: itemSoDev(i, nav) && !financasLiberadoNoCtx(i, ctx),
    // Mesmo cadeado do menu atual ("Minha loja" para quem não é admin global).
    cadeado: !!navDoItem(i, nav)?.cadeadoSemAdmin && !ctx.isAdmin,
  })
  const ok = (i: ItemCentral) => itemVisivel(i, nav, ctx)
  return {
    id: m.id,
    nome: m.nome,
    desc: m.desc,
    icone: m.icone,
    href: m.href ?? `/central/${m.id}`,
    novos: m.novos.filter(ok).map(pronto),
    telas: m.telas.filter(ok).map(pronto),
    secoes: m.secoes
      .map((s) => ({ nome: s.nome, tipo: s.tipo, desc: s.desc, itens: s.itens.filter(ok).map(pronto) }))
      .filter((s) => s.itens.length > 0),
  }
}

/** Módulos que aparecem no menu: com ao menos um item utilizável (Finanças, só "em breve", aparece sempre). */
export function modulosVisiveis(
  modulos: readonly ModuloCentral[],
  nav: readonly NavRegra[],
  ctx: CtxVisibilidade
): ModuloPronto[] {
  return modulos
    .map((m) => moduloVisivel(m, nav, ctx))
    .filter((m) => m.telas.length > 0 || m.novos.length > 0 || m.secoes.length > 0)
}
