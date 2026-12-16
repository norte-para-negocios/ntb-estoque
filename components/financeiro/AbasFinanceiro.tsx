'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { Settings } from 'lucide-react'
import { abaAtiva } from '@/lib/financeiro/abas-puro'

export type AbaVisivel = { id: string; rotulo: string; href: string; engrenagem?: boolean }

// Abas fixas do novo Finanças: Hoje, Contas a pagar, Funcionários, Contas a receber, Bancos, Relatórios e a engrenagem Cadastros.
// As telas antigas (extrato, DRE, categorias...) deixam a aba dona delas marcada (lib/financeiro/abas-puro.ts).
export function AbasFinanceiro({ abas }: { abas: AbaVisivel[] }) {
  const ativa = abaAtiva(usePathname())
  if (abas.length === 0) return null
  const comuns = abas.filter((a) => !a.engrenagem)
  const engrenagem = abas.find((a) => a.engrenagem)
  const base = 'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3.5 py-1.5 text-[13px] font-medium u-motion u-press-sm'
  return (
    <nav aria-label="Finanças" className="mb-4 flex items-center gap-1 overflow-x-auto print:hidden sm:mb-5">
      {comuns.map((a) => (
        <Link key={a.id} href={a.href} aria-current={ativa === a.id ? 'page' : undefined}
          className={`${base} ${ativa === a.id ? 'bg-brand-soft text-brand' : 'text-text-muted hover:bg-surface-2 hover:text-text'}`}>
          {a.rotulo}
        </Link>
      ))}
      {engrenagem && (
        <Link href={engrenagem.href} aria-label="Cadastros" title="Cadastros" aria-current={ativa === engrenagem.id ? 'page' : undefined}
          className={`${base} ml-auto ${ativa === engrenagem.id ? 'bg-brand-soft text-brand' : 'text-text-muted hover:bg-surface-2 hover:text-text'}`}>
          <Settings className="size-[16px]" strokeWidth={2} />
          <span className="hidden sm:inline">Cadastros</span>
        </Link>
      )}
    </nav>
  )
}
