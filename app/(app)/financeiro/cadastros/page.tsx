import { BadgeCheck, CalendarClock, FolderTree, Percent, Settings, Tags } from 'lucide-react'
import { acessoFinanceiroAlguma, PERM } from '@/lib/financeiro/dados'
import { PageHeader } from '@/components/ui-kit/PageHeader'
import { CartoesHub, type CartaoHub } from '@/components/financeiro/CartoesHub'

// Novo Finanças, engrenagem "Cadastros": categorias, família → categoria, formas de recebimento, recorrentes e aprovação.
// Cada atalho só aparece para quem tem a permissão da tela de destino (a tela confere de novo).
export default async function CadastrosFinanceirosPage() {
  const { tem } = await acessoFinanceiroAlguma([PERM.categorias, PERM.contasReceber, PERM.recorrentes, PERM.aprovar, PERM.aprovarAlto, PERM.configurarAprovacao])
  const todos: (CartaoHub & { ver: boolean })[] = [
    { href: '/financeiro/categorias', titulo: 'Categorias financeiras', desc: 'Onde cada despesa cai no DRE.', icone: FolderTree, ver: tem.has(PERM.categorias) },
    { href: '/financeiro/familias', titulo: 'Categoria por família', desc: 'Família do produto → categoria da conta.', icone: Tags, ver: tem.has(PERM.categorias) },
    { href: '/financeiro/formas-recebimento', titulo: 'Formas de recebimento', desc: 'Adquirente, taxa e prazo de cada forma.', icone: Percent, ver: tem.has(PERM.contasReceber) },
    { href: '/financeiro/recorrentes', titulo: 'Contas recorrentes', desc: 'Aluguel, energia: contas que se repetem.', icone: CalendarClock, ver: tem.has(PERM.recorrentes) },
    { href: '/financeiro/aprovacoes', titulo: 'Aprovação de pagamentos', desc: 'Faixas de valor e contas aguardando aprovação.', icone: BadgeCheck,
      ver: tem.has(PERM.aprovar) || tem.has(PERM.aprovarAlto) || tem.has(PERM.configurarAprovacao) },
  ]
  return (
    <div className="space-y-4">
      <PageHeader title="Cadastros" icon={Settings} description="Os cadastros que alimentam as contas, o DRE e os recebimentos." />
      <CartoesHub cartoes={todos.filter((c) => c.ver)} />
    </div>
  )
}
