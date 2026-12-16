import { FileBarChart, TrendingUp } from 'lucide-react'
import { acessoFinanceiro, PERM } from '@/lib/financeiro/dados'
import { PageHeader } from '@/components/ui-kit/PageHeader'
import { CartoesHub } from '@/components/financeiro/CartoesHub'

// Novo Finanças, aba "Relatórios": fluxo de caixa e DRE (as telas de sempre, mesma permissão: Contas correntes).
export default async function RelatoriosFinanceirosPage() {
  await acessoFinanceiro(PERM.contasCorrentes)
  return (
    <div className="space-y-4">
      <PageHeader title="Relatórios" icon={FileBarChart} description="Para onde o dinheiro vai e o resultado de cada mês." />
      <CartoesHub cartoes={[
        { href: '/financeiro/fluxo-caixa', titulo: 'Fluxo de caixa', desc: 'Entrou, saiu e o previsto; saldo por conta.', icone: TrendingUp },
        { href: '/financeiro/dre', titulo: 'DRE', desc: 'Resultado por mês, por loja e consolidado.', icone: FileBarChart },
      ]} />
    </div>
  )
}
