// Regra única de visibilidade de um item de menu (admin, gestão, dev, modo da loja, permissão).
// Usada por Sidebar, MobileNav e pela central de módulos. Só importa regra pura: roda no node --test e não carrega nomes de telas.
// @ts-expect-error: o node --test (type stripping) exige a extensão .ts; o tsc do Next não a aceita
import { moduloDaRota, type Acesso, type ModuloId } from './plataforma/modulos-puro.ts'

/** Subconjunto estrutural de NavItem (sem o ícone). */
export type NavRegra = {
  href: string
  admin?: boolean
  gestaoUsuarios?: boolean
  superAdmin?: boolean
  soEstoqueProprio?: boolean
  comEstoque?: boolean
  ouPedidosOmie?: boolean
  /** Pacioli (robô de correções): só dev (admin) e lojas que contrataram o robô. */
  soPacioli?: boolean
  cadeadoSemAdmin?: boolean
  /** Só quem gere a loja (Admin ou AdminLoja): mesmo critério do layout da /cozinha (getAtorGestao().podeGerir). */
  soGestao?: boolean
}

/** Mesmos valores que app/(app)/layout.tsx entrega ao AppShell. */
export type CtxVisibilidade = {
  isAdmin: boolean
  isSuperAdmin: boolean
  podeGerirUsuarios: boolean
  /** null = admin/super admin (vê tudo). */
  rotasVisiveis: string[] | null
  estoqueProprio: boolean
  temEstoque: boolean
  pedidosOmie: boolean
  /** App Norte Estoque para computador (NEXT_PUBLIC_DESKTOP). */
  desktop: boolean
  /** Loja atual contratou o Pacioli, ou o usuário é dev/admin. */
  pacioli?: boolean
  /** Plataforma Norte: acesso da loja atual a cada módulo. Ausente = menu como antes. Módulo em 'vitrine' some do menu. */
  modulos?: Record<ModuloId, Acesso>
  /** Loja atual com o novo Finanças liberado (lojas.financas_novo, migration 485): as rotas /financeiro deixam de ser só-dev. Ausente = false. */
  financasNovo?: boolean
}

/** Rota do novo Finanças (/financeiro e filhas): a única que a flag financas_novo libera para quem não é dev. */
export function ehRotaFinancas(href: string | undefined): boolean {
  if (!href) return false
  const h = href.split('?')[0]
  return h === '/financeiro' || h.startsWith('/financeiro/')
}

/** Filtro do menu lateral. `permitidas` pode vir pré-calculada (evita refazer o Set a cada item). */
export function navItemVisivel(
  n: NavRegra,
  ctx: CtxVisibilidade,
  permitidas: Set<string> | null = ctx.rotasVisiveis ? new Set(ctx.rotasVisiveis) : null
): boolean {
  return (
    (!n.admin || ctx.isAdmin) &&
    (!n.gestaoUsuarios || ctx.isAdmin || ctx.podeGerirUsuarios) &&
    (!n.superAdmin || ctx.isSuperAdmin || (!!ctx.financasNovo && ehRotaFinancas(n.href))) &&
    (!n.soGestao || ctx.isAdmin || ctx.podeGerirUsuarios) &&
    (!n.soEstoqueProprio || ctx.estoqueProprio || (!!n.ouPedidosOmie && ctx.pedidosOmie)) &&
    (!n.comEstoque || ctx.temEstoque) &&
    (!n.soPacioli || !!ctx.pacioli) &&
    !moduloEmVitrine(n.href, ctx.modulos) &&
    // Pacioli não depende da permissão por perfil: a loja que paga o robô vê para todos os usuários dela.
    // Cozinha idem: não tem entrada em permissoes-menu; com o módulo aberto ('abre') aparece para todos da loja.
    (permitidas === null || permitidas.has(n.href) || (!!n.soPacioli && !!ctx.pacioli) || cozinhaAberta(n.href, ctx.modulos))
  )
}

function cozinhaAberta(href: string, modulos: CtxVisibilidade['modulos']): boolean {
  return moduloDaRota(href) === 'cozinha' && modulos?.cozinha === 'abre'
}

function moduloEmVitrine(href: string, modulos: CtxVisibilidade['modulos']): boolean {
  if (!modulos) return false
  const m = moduloDaRota(href)
  return m != null && modulos[m] === 'vitrine'
}

/** O menu novo (por módulos) está disponível: para desenvolvedores, ou para qualquer usuário da loja liberada (lojas.menu_novo). */
export function menuNovoDisponivel(isSuperAdmin: boolean, menuNovoLoja: boolean): boolean {
  return isSuperAdmin || menuNovoLoja
}

/**
 * Menu novo ligado: disponível (dev ou loja liberada) e o usuário não escolheu "Menu antigo". Padrão: novo.
 * Sem liberação da loja, quem não é dev nunca o recebe.
 */
export function menuNovoAtivo(isSuperAdmin: boolean, preferencia: string | null, menuNovoLoja = false): boolean {
  return menuNovoDisponivel(isSuperAdmin, menuNovoLoja) && preferencia !== 'antigo'
}

/** Quem o menu trata como "gere usuários/Cozinha": mesma regra de getAtorGestao().podeGerir (Admin, ou AdminLoja com ao menos 1 loja vinculada). */
export function podeGerirNoMenu(perfil: string | null | undefined, lojasVinculadas: number): boolean {
  return perfil === 'Admin' || (perfil === 'AdminLoja' && lojasVinculadas > 0)
}
