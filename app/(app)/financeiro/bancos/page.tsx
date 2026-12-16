import Link from 'next/link'
import { Landmark, ScrollText, ArrowLeftRight } from 'lucide-react'
import { hojeBahiaISO } from '@/lib/data-bahia'
import { acessoFinanceiroAlguma, listarContas, PERM } from '@/lib/financeiro/dados'
import { PageHeader } from '@/components/ui-kit/PageHeader'
import { EmptyState } from '@/components/ui-kit/EmptyState'
import { btnClass } from '@/components/ui-kit/Button'
import { FormConta, ListaContas } from '@/components/financeiro/ContasCorrentesUI'

// Novo Finanças, aba "Bancos": contas correntes (caixa e bancos, com o saldo) e a porta para extrato e lançamentos/transferências.
// As telas antigas continuam nas mesmas URLs. Entra quem tem Contas correntes ou Lançamentos e transferências.
export default async function BancosPage() {
  const { lojaId, tem } = await acessoFinanceiroAlguma([PERM.contasCorrentes, PERM.lancamentos])
  const verContas = tem.has(PERM.contasCorrentes)
  const hoje = hojeBahiaISO()
  const { contas, semMigration } = verContas ? await listarContas(lojaId) : { contas: [], semMigration: false }
  return (
    <div className="space-y-4">
      <PageHeader title="Bancos" icon={Landmark}
        description="Onde o dinheiro está: caixa da loja e contas de banco, com o extrato e as transferências entre elas."
        actions={verContas ? <FormConta hoje={hoje}>Nova conta</FormConta> : undefined} />
      <div className="flex flex-wrap gap-2">
        {verContas && <Link href="/financeiro/extrato" className={btnClass('outline')}><ScrollText className="mr-1.5 size-4" />Extrato</Link>}
        {tem.has(PERM.lancamentos) && <Link href="/financeiro/lancamentos" className={btnClass('outline')}><ArrowLeftRight className="mr-1.5 size-4" />Lançamentos e transferências</Link>}
      </div>
      {semMigration && <p className="rounded-[var(--r-lg)] bg-err/10 px-4 py-3 text-[13px] text-err">O financeiro ainda não foi ativado nesta instalação (migrations 285 e 286).</p>}
      {verContas && (contas.length === 0 && !semMigration
        ? <EmptyState icon={Landmark} title="Nenhuma conta corrente" hint="Crie o caixa da loja e as contas de banco para poder registrar pagamentos." />
        : <ListaContas contas={contas} hoje={hoje} />)}
    </div>
  )
}
