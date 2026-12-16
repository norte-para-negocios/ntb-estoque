import Link from 'next/link'
import type { LucideIcon } from 'lucide-react'

export type CartaoHub = { href: string; titulo: string; desc: string; icone: LucideIcon }

/** Atalhos das páginas-hub do Finanças (Bancos, Relatórios, Cadastros): cada cartão abre uma tela que já existe. */
export function CartoesHub({ cartoes }: { cartoes: CartaoHub[] }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {cartoes.map(({ href, titulo, desc, icone: Icone }) => (
        <Link key={href} href={href} className="flex items-start gap-3 rounded-[var(--r-lg)] bg-surface p-4 u-card u-motion u-press hover:bg-surface-2">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-[var(--r-md)] bg-brand-soft text-brand">
            <Icone className="size-[18px]" strokeWidth={2} />
          </span>
          <span className="min-w-0">
            <span className="block text-[15px] font-semibold text-text">{titulo}</span>
            <span className="mt-0.5 block text-[13px] text-text-muted">{desc}</span>
          </span>
        </Link>
      ))}
    </div>
  )
}
