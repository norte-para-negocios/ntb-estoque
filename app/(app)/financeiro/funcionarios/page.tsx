import { Users } from 'lucide-react'
import { acessoFinanceiro, PERM } from '@/lib/financeiro/dados'
import { PageHeader } from '@/components/ui-kit/PageHeader'
import { EmptyState } from '@/components/ui-kit/EmptyState'

// Novo Finanças, aba "Funcionários": espaço reservado. O cadastro, o vale e a geração do salário chegam no ticket 02,
// com a permissão própria. Até lá usa a de Contas a pagar.
export default async function FuncionariosPage() {
  await acessoFinanceiro(PERM.contasPagar)
  return (
    <div className="space-y-4">
      <PageHeader title="Funcionários" icon={Users} description="Salário, vale e 13º de cada pessoa, gerados como contas a pagar." />
      <EmptyState icon={Users} title="Em breve" hint="O cadastro de funcionários e a geração automática de vale e salário chegam no próximo passo." />
    </div>
  )
}
