import { acessoFinanceiro, PERM, podeVerSalarios } from '@/lib/financeiro/dados'
import { PageHeader } from '@/components/ui-kit/PageHeader'
import { FormFuncionario } from '@/components/financeiro/FuncionarioUI'

export default async function NovoFuncionarioPage() {
  const { lojaId } = await acessoFinanceiro(PERM.funcionarios)
  const podeVer = await podeVerSalarios(lojaId)
  return (
    <div className="space-y-4">
      <PageHeader title="Novo funcionário" voltarHref="/financeiro/funcionarios" />
      <FormFuncionario podeVerSalarios={podeVer} />
    </div>
  )
}
