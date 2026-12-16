import Link from 'next/link'
import { CalendarCheck } from 'lucide-react'
import { acessoFinanceiro, PERM } from '@/lib/financeiro/dados'
import { PageHeader } from '@/components/ui-kit/PageHeader'
import { EmptyState } from '@/components/ui-kit/EmptyState'
import { btnClass } from '@/components/ui-kit/Button'

// Novo Finanças, aba "Hoje". Por enquanto só a porta de entrada: o resumo do dia (vence hoje, atrasadas, a aprovar,
// saldo dos bancos) chega no ticket 05. Mesma permissão de Contas a pagar.
export default async function HojePage() {
  await acessoFinanceiro(PERM.contasPagar)
  return (
    <div className="space-y-4">
      <PageHeader title="Hoje" icon={CalendarCheck} description="O que vence hoje, o que está atrasado e quanto há em cada banco." />
      <EmptyState icon={CalendarCheck} title="O resumo do dia chega em breve" hint="Enquanto isso, as contas a pagar já estão na aba ao lado.">
        <Link href="/financeiro/contas-pagar" className={btnClass('primary')}>Ver contas a pagar</Link>
      </EmptyState>
    </div>
  )
}
