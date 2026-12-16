'use client'

import * as React from 'react'
import Image from 'next/image'
import Link from 'next/link'
import dynamic from 'next/dynamic'
import { usePathname } from 'next/navigation'
import { ChevronDown, PanelLeftClose, PanelLeftOpen, Lock } from 'lucide-react'
import { motion } from 'motion/react'
import { SPRING_UI } from '@/lib/motion'
import { NAV_ITEMS, type NavItem } from './NavItems'
import { hrefAtivo } from '@/lib/nav-ativo'
import { useMenuNovo } from '@/components/central/central-estado'
import { navItemVisivel } from '@/lib/nav-visivel'
import type { Acesso, ModuloId } from '@/lib/plataforma/modulos-puro'

// Menu por módulos: carregado sob demanda, só para desenvolvedores. NAV_ITEMS já vai no JS de todos; ficam fora dele só a Central, Finanças e os relatórios novos (lib/central/*).
const MenuModulos = dynamic(() => import('@/components/central/MenuModulos').then((m) => m.MenuModulos), { ssr: false })
const AlternaMenu = dynamic(() => import('@/components/central/MenuModulos').then((m) => m.AlternaMenu), { ssr: false })

const GRUPOS = ['Operação', 'Cadastros', 'Administração'] as const
type Grupo = (typeof GRUPOS)[number]

const LS_RECOLHIDA = 'ntb.sidebar.recolhida'
const LS_GRUPO_ABERTO = 'ntb.sidebar.grupoAberto'

/** Lê localStorage com segurança (SSR + JSON quebrado não derrubam a UI). */
function lerLS<T>(chave: string, fallback: T): T {
  if (typeof window === 'undefined') return fallback
  try {
    const v = window.localStorage.getItem(chave)
    return v === null ? fallback : (JSON.parse(v) as T)
  } catch {
    return fallback
  }
}

function gravarLS(chave: string, valor: unknown) {
  try {
    window.localStorage.setItem(chave, JSON.stringify(valor))
  } catch {
    /* localStorage indisponível (modo privado): degrada sem quebrar. */
  }
}

export function Sidebar({
  isAdmin,
  isSuperAdmin = false,
  menuNovoLoja = false,
  financasNovoLoja = false,
  podeGerirUsuarios = false,
  rotasVisiveis,
  estoqueProprio = false,
  temEstoque = false,
  pedidosOmie = false,
  pacioli = false,
  modulos,
  lojaSelector,
  userMenu,
}: {
  isAdmin: boolean
  isSuperAdmin?: boolean
  /** Loja atual com o menu novo liberado (lojas.menu_novo): vale para todos os usuários dela. */
  menuNovoLoja?: boolean
  /** Loja atual com o novo Finanças liberado (lojas.financas_novo): /financeiro deixa de ser só-dev. */
  financasNovoLoja?: boolean
  podeGerirUsuarios?: boolean
  rotasVisiveis: string[] | null
  /** Loja atual usa o estoque próprio: mostra o item Estoque. */
  estoqueProprio?: boolean
  temEstoque?: boolean
  pedidosOmie?: boolean
  /** Pacioli (robô) liberado: dev ou loja que contratou (lib/pacioli.ts). */
  pacioli?: boolean
  /** Plataforma Norte: acesso da loja a cada módulo (lib/plataforma/modulos-puro.ts). Módulo em vitrine some do menu. */
  modulos?: Record<ModuloId, Acesso>
  lojaSelector: React.ReactNode
  userMenu: React.ReactNode
}) {
  const pathname = usePathname()
  // Menu por módulos (padrão) ou o antigo: dev, ou loja liberada. Sem liberação, não-dev: sempre false, nada muda.
  const [menuNovo, setMenuNovo, menuPronto] = useMenuNovo(isSuperAdmin, menuNovoLoja)
  const ctxCentral = React.useMemo(
    () => ({ isAdmin, isSuperAdmin, podeGerirUsuarios, rotasVisiveis, estoqueProprio, temEstoque, pedidosOmie, pacioli, modulos, financasNovo: financasNovoLoja, desktop: process.env.NEXT_PUBLIC_DESKTOP === '1' }),
    [isAdmin, isSuperAdmin, podeGerirUsuarios, rotasVisiveis, estoqueProprio, temEstoque, pedidosOmie, pacioli, modulos, financasNovoLoja]
  )

  // Filtro de permissão (4.2) intacto: mesma regra de antes.
  // - admin: so admin global. - gestaoUsuarios: admin global OU AdminLoja.
  const permitidas = rotasVisiveis ? new Set(rotasVisiveis) : null
  const itens = React.useMemo(
    () =>
      NAV_ITEMS.filter((i) => navItemVisivel(i, ctxCentral, permitidas)),
    [isAdmin, isSuperAdmin, podeGerirUsuarios, rotasVisiveis, estoqueProprio, temEstoque, pedidosOmie, pacioli, modulos, ctxCentral] // eslint-disable-line react-hooks/exhaustive-deps
  )

  // Só os grupos que sobraram itens depois do filtro.
  const gruposVisiveis = React.useMemo(
    () => GRUPOS.filter((g) => itens.some((i) => i.group === g)),
    [itens]
  )

  // Qual grupo contém a rota atual? Ele começa aberto.
  const ativoHref = React.useMemo(() => hrefAtivo(pathname, itens.map((i) => i.href)), [itens, pathname])

  const grupoDaRota = React.useMemo<Grupo | null>(() => {
    const atual = itens.find(
      (i) => pathname === i.href || pathname.startsWith(i.href + '/')
    )
    return atual?.group ?? null
  }, [itens, pathname])

  // Estado: sanfona com um grupo aberto por vez + sidebar recolhida.
  // Inicializa de forma estável no SSR; reidrata do localStorage após montar.
  const [montado, setMontado] = React.useState(false)
  const [recolhida, setRecolhida] = React.useState(false)
  const [grupoAberto, setGrupoAberto] = React.useState<Grupo | null>(null)

  React.useEffect(() => {
    const r = lerLS<boolean>(LS_RECOLHIDA, false)
    const salvoAberto = lerLS<Grupo | null>(LS_GRUPO_ABERTO, null)
    setRecolhida(r)
    // Prioriza o grupo da rota atual; cai pro salvo; por fim o primeiro grupo.
    const inicial =
      (grupoDaRota && gruposVisiveis.includes(grupoDaRota) && grupoDaRota) ||
      (salvoAberto && gruposVisiveis.includes(salvoAberto) ? salvoAberto : null) ||
      gruposVisiveis[0] ||
      null
    setGrupoAberto(inicial)
    setMontado(true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Ao navegar, garante que o grupo da rota atual esteja aberto.
  React.useEffect(() => {
    if (!montado || !grupoDaRota) return
    setGrupoAberto((atual) => (atual === grupoDaRota ? atual : grupoDaRota))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [grupoDaRota])

  function alternarGrupo(g: Grupo) {
    setGrupoAberto((atual) => {
      const proximo = atual === g ? null : g
      gravarLS(LS_GRUPO_ABERTO, proximo)
      return proximo
    })
  }

  function recolher() {
    setRecolhida(true)
    gravarLS(LS_RECOLHIDA, true)
  }

  function expandir() {
    setRecolhida(false)
    gravarLS(LS_RECOLHIDA, false)
  }

  // Botão flutuante: aparece quando recolhida. Retângulo de cantos bem
  // arredondados, solto sobre o conteúdo (não preso à borda).
  return (
    <>
      <FloatingToggle visivel={montado && recolhida} onClick={expandir} />

      <aside
        data-recolhida={recolhida}
        className={`sidebar-blue ${menuNovo ? 'sidebar-contraste' : ''} hidden lg:flex shrink-0 flex-col sticky top-0 h-screen self-start overflow-hidden will-change-[width,opacity] ${
          recolhida ? 'w-0 -translate-x-2 opacity-0 pointer-events-none' : 'w-64 translate-x-0 opacity-100'
        }`}
        style={{
          transition:
            'width var(--dur-slow) var(--ease-in-out), opacity var(--dur) var(--ease-out), transform var(--dur-slow) var(--ease-in-out)',
        }}
        aria-hidden={recolhida}
      >
        {/* min-w-64 trava a largura do conteúdo durante a animação de width,
            evitando reflow/“amassado” do texto enquanto a aside encolhe. */}
        <div className="flex w-64 min-w-64 flex-col h-full">
          <div className="flex h-16 items-center justify-between gap-2 px-5">
            <Image
              src="/norte-estoque-logo.png"
              alt="Norte Estoque"
              width={569}
              height={240}
              priority
              className="logo-adapt h-7 w-auto"
            />
            <button
              type="button"
              onClick={recolher}
              aria-label="Recolher menu"
              title="Recolher menu"
              className="flex size-8 items-center justify-center rounded-full text-text-muted u-motion u-press-sm hover:bg-surface-2 hover:text-text"
            >
              <PanelLeftClose className="size-[18px]" strokeWidth={2} />
            </button>
          </div>

          <div className="px-3 pb-3">{lojaSelector}</div>

          <nav className="flex-1 overflow-y-auto px-3 py-3 space-y-1">
            {!menuPronto ? null : menuNovo ? (
              <MenuModulos ctx={ctxCentral} />
            ) : (
              gruposVisiveis.map((g) => {
              const list = itens.filter((i) => i.group === g)
              const aberto = montado ? grupoAberto === g : g === gruposVisiveis[0]
              const temAtivoFechado =
                !aberto &&
                list.some(
                  (i) => pathname === i.href || pathname.startsWith(i.href + '/')
                )
              return (
                <GrupoSanfona
                  key={g}
                  grupo={g}
                  aberto={aberto}
                  temAtivoFechado={temAtivoFechado}
                  onToggle={() => alternarGrupo(g)}
                >
                  {list.map((item) => (
                    <SideLink
                      key={item.href}
                      item={item}
                      isAdmin={isAdmin}
                      active={
                        item.href === ativoHref
                      }
                    />
                  ))}
                </GrupoSanfona>
              )
            })
            )}
          </nav>

          <div className="border-t border-border p-3">
            {(isSuperAdmin || menuNovoLoja) && (
              <div className="mb-2">
                <AlternaMenu novo={menuNovo} onChange={setMenuNovo} />
              </div>
            )}
            {userMenu}
          </div>
        </div>
      </aside>
    </>
  )
}

function FloatingToggle({ visivel, onClick }: { visivel: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label="Abrir menu"
      title="Abrir menu"
      className={`hidden lg:flex fixed left-4 top-4 z-40 items-center gap-2 rounded-[var(--r-lg)] shadow-[var(--shadow-sm)] bg-surface/90 px-3 py-2.5 text-sm font-medium text-text shadow-[var(--shadow-md)] backdrop-blur will-change-transform hover:-translate-y-px hover:bg-surface hover:shadow-[var(--shadow-md)] active:scale-[var(--press)] ${
        visivel
          ? 'translate-x-0 scale-100 opacity-100 pointer-events-auto'
          : '-translate-x-3 scale-95 opacity-0 pointer-events-none'
      }`}
      style={{
        transition:
          'transform var(--dur-slow) var(--ease-in-out), opacity var(--dur) var(--ease-out)',
      }}
    >
      <PanelLeftOpen className="size-[18px] text-brand" strokeWidth={2} />
      <Image
        src="/norte-estoque-logo.png"
        alt="Norte Estoque"
        width={569}
        height={240}
        className="logo-adapt h-4 w-auto"
      />
    </button>
  )
}

function GrupoSanfona({
  grupo,
  aberto,
  temAtivoFechado,
  onToggle,
  children,
}: {
  grupo: string
  aberto: boolean
  temAtivoFechado: boolean
  onToggle: () => void
  children: React.ReactNode
}) {
  return (
    <div>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={aberto}
        className="group flex w-full items-center justify-between gap-2 rounded-[10px] px-2.5 py-2 text-[13px] font-semibold text-text-muted u-motion hover:bg-surface-2 hover:text-text"
      >
        <span className="flex items-center gap-1.5">
          {grupo}
          {temAtivoFechado && (
            <span className="size-1.5 rounded-full bg-brand-fill" aria-hidden />
          )}
        </span>
        <ChevronDown
          className={`size-3.5 shrink-0 text-text-muted/60 transition-transform ${
            aberto ? 'rotate-0' : '-rotate-90'
          }`}
          strokeWidth={2.5}
          style={{ transitionDuration: 'var(--dur-slow)', transitionTimingFunction: 'var(--ease-in-out)' }}
        />
      </button>
      {/* grid-template-rows 0fr->1fr: anima a altura sem medir o DOM e sem
          animar `height` (mais barato; só transform/opacity no conteúdo). */}
      <div
        className="grid transition-[grid-template-rows]"
        style={{
          gridTemplateRows: aberto ? '1fr' : '0fr',
          transitionDuration: 'var(--dur-slow)',
          transitionTimingFunction: 'var(--ease-in-out)',
        }}
      >
        <div className="overflow-hidden">
          <div
            className={`space-y-0.5 pt-0.5 pb-1 transition-opacity ${
              aberto ? 'opacity-100' : 'opacity-0'
            }`}
            style={{ transitionDuration: 'var(--dur)', transitionTimingFunction: 'var(--ease-out)' }}
          >
            {children}
          </div>
        </div>
      </div>
    </div>
  )
}


function SideLink({ item, active, isAdmin }: { item: NavItem; active: boolean; isAdmin: boolean }) {
  const Icon = item.icon
  // Bloqueada para quem nao e admin global: cadeado e cinza, mas ainda navega
  // (a propria pagina mostra o "em breve").
  const bloqueada = !!item.cadeadoSemAdmin && !isAdmin
  return (
    <Link
      href={item.href}
      className={`group relative flex h-9 items-center gap-2.5 rounded-[10px] px-2.5 text-[14px] u-motion u-press-sm ${
        active
          ? 'text-text font-semibold'
          : `text-text-muted hover:bg-white/10 hover:text-text ${bloqueada ? 'opacity-70' : ''}`
      }`}
      title={bloqueada ? 'Em breve' : undefined}
    >
      {/* Pílula branca translúcida que desliza entre os itens (estilo Apple). */}
      {active && (
        <motion.span
          layoutId="nav-ativo"
          transition={SPRING_UI}
          className="absolute inset-0 rounded-[10px] bg-white/[0.18] shadow-[inset_0_1px_0_rgba(255,255,255,0.18)]"
        />
      )}
      <Icon className="relative size-[17px] shrink-0" strokeWidth={1.9} />
      <span className="relative flex-1">{item.label}</span>
      {bloqueada && <Lock className="size-3.5 shrink-0 text-text-muted/60" strokeWidth={2} />}
    </Link>
  )
}
