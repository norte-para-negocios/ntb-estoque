'use client'

import * as React from 'react'
import type { CtxVisibilidade } from '@/lib/nav-visivel'
import { menuNovoAtivo, menuNovoDisponivel } from '@/lib/nav-visivel'

// Estado do menu novo (desenvolvedores e lojas liberadas): contexto de visibilidade, "menu antigo/novo" e favoritos.
// localStorage só dentro de useEffect (nada diferente do servidor na hidratação) e sempre com try/catch.

type Valor = { ctx: CtxVisibilidade; userId: string }
const CentralCtx = React.createContext<Valor | null>(null)

export function CentralProvider({ value, children }: { value: Valor; children: React.ReactNode }) {
  return <CentralCtx.Provider value={value}>{children}</CentralCtx.Provider>
}

export function useCentral(): Valor | null {
  return React.useContext(CentralCtx)
}

// ---- menu antigo / novo ----
const LS_MODO = 'ntb.menu.modo'
const EVT_MODO = 'ntb-menu-modo'
// Se o localStorage falhar (modo privado), a escolha vale em memória até recarregar, para todos os componentes.
let modoEmMemoria: string | null = null

/**
 * Padrão: novo quando disponível (dev, ou loja com `menu_novo`). O valor salvo só é lido depois de montar; até lá `pronto`
 * é false (o menu não desenha nenhuma das duas versões, para não piscar). Sem disponibilidade (não-dev em loja não
 * liberada): sempre [false, _, true], menu antigo como hoje; trocar para uma loja sem liberação volta ao menu antigo.
 */
export function useMenuNovo(isSuperAdmin: boolean, menuNovoLoja = false): [boolean, (novo: boolean) => void, boolean] {
  const disponivel = menuNovoDisponivel(isSuperAdmin, menuNovoLoja)
  const [novo, setNovo] = React.useState(disponivel)
  const [lido, setLido] = React.useState(false)

  React.useEffect(() => {
    if (!disponivel) return
    const ler = () => {
      let pref = modoEmMemoria
      try {
        pref = window.localStorage.getItem(LS_MODO) ?? modoEmMemoria
      } catch {
        /* usa a memória */
      }
      setNovo(menuNovoAtivo(isSuperAdmin, pref, menuNovoLoja))
      setLido(true)
    }
    ler()
    window.addEventListener(EVT_MODO, ler)
    window.addEventListener('storage', ler)
    return () => {
      window.removeEventListener(EVT_MODO, ler)
      window.removeEventListener('storage', ler)
    }
  }, [disponivel, isSuperAdmin, menuNovoLoja])

  const alterar = React.useCallback((v: boolean) => {
    setNovo(v)
    modoEmMemoria = v ? 'novo' : 'antigo'
    try {
      window.localStorage.setItem(LS_MODO, modoEmMemoria)
    } catch {
      /* sem localStorage: vale só nesta aba */
    }
    window.dispatchEvent(new Event(EVT_MODO))
  }, [])

  return [disponivel && novo, alterar, !disponivel || lido]
}

// ---- favoritos (por usuário) ----
const EVT_FAV = 'ntb-central-favs'

export function useFavoritos(userId: string): [string[], (href: string) => void] {
  const chave = `ntb.central.favs.${userId}`
  const [favs, setFavs] = React.useState<string[]>([])

  React.useEffect(() => {
    const ler = () => {
      try {
        const v = JSON.parse(window.localStorage.getItem(chave) ?? '[]')
        setFavs(Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
      } catch {
        setFavs([])
      }
    }
    ler()
    window.addEventListener(EVT_FAV, ler)
    window.addEventListener('storage', ler)
    return () => {
      window.removeEventListener(EVT_FAV, ler)
      window.removeEventListener('storage', ler)
    }
  }, [chave])

  const alternar = React.useCallback(
    (href: string) => {
      const prox = favs.includes(href) ? favs.filter((h) => h !== href) : [...favs, href]
      setFavs(prox)
      try {
        window.localStorage.setItem(chave, JSON.stringify(prox))
      } catch {
        /* sem localStorage: vale só nesta aba */
      }
      window.dispatchEvent(new Event(EVT_FAV))
    },
    [chave, favs]
  )

  return [favs, alternar]
}
