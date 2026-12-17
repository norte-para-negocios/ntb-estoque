import Link from 'next/link'
import { Users } from 'lucide-react'
import { hojeBahiaISO } from '@/lib/data-bahia'
import { acessoFinanceiro, listarFuncionarios, PERM, podeVerSalarios } from '@/lib/financeiro/dados'
import { descreverVale, proximoPagamento, textoValor } from '@/lib/financeiro/funcionarios-puro'
import { PageHeader } from '@/components/ui-kit/PageHeader'
import { EmptyState } from '@/components/ui-kit/EmptyState'
import { btnClass } from '@/components/ui-kit/Button'
import { dataBR } from '@/components/financeiro/comum'
import { GerarAgoraFuncionarios } from '@/components/financeiro/FuncionarioUI'

// Novo Finanças, aba Funcionários (migration 486). O salário é mascarado NO SERVIDOR: sem 'Financeiro - Ver salarios' o loader nem lê
// o valor do banco, e esta página só recebe null (mostra •••).
export default async function FuncionariosPage() {
  const { lojaId } = await acessoFinanceiro(PERM.funcionarios)
  const podeVer = await podeVerSalarios(lojaId)
  const { funcionarios, semMigration } = await listarFuncionarios(lojaId, podeVer)
  const hoje = hojeBahiaISO()
  return (
    <div className="space-y-4">
      <PageHeader title="Funcionários" icon={Users} description="Salário, vale e 13º de cada pessoa, gerados como contas a pagar."
        actions={!semMigration && <span className="flex gap-2"><GerarAgoraFuncionarios /><Link href="/financeiro/funcionarios/nova" className={btnClass('primary')}>Novo funcionário</Link></span>} />
      {semMigration && <p className="rounded-[var(--r-lg)] bg-err/10 px-4 py-3 text-[13px] text-err">Ainda não ativado nesta instalação (migration 486).</p>}
      {!podeVer && !semMigration && <p className="rounded-[var(--r-lg)] bg-surface-2 px-4 py-3 text-[13px] text-text-muted">Os valores de salário e vale ficam escondidos (•••) para quem não tem a permissão de ver salários.</p>}
      {funcionarios.length === 0 && !semMigration ? <EmptyState icon={Users} title="Nenhum funcionário" hint="Cadastre as pessoas da loja para o sistema criar o vale e o salário de cada uma." /> : (
        <div className="overflow-x-auto rounded-[var(--r-lg)] bg-surface u-card">
          <table className="w-full text-left text-[13px]">
            <thead className="text-text-muted">
              <tr><th className="px-4 py-2 font-medium">Nome</th><th className="px-4 py-2 font-medium">Cargo</th><th className="px-4 py-2 text-right font-medium">Salário</th>
                <th className="px-4 py-2 font-medium">Vale</th><th className="px-4 py-2 font-medium">Próximo pagamento</th></tr>
            </thead>
            <tbody>
              {funcionarios.map((f) => {
                const prox = proximoPagamento(f, hoje)
                return (
                  <tr key={f.id} className={`border-t border-[var(--border)] ${f.ativo ? '' : 'opacity-60'}`}>
                    <td className="px-4 py-2"><Link href={`/financeiro/funcionarios/${f.id}`} className="font-medium text-text hover:underline">{f.nome}</Link>{!f.ativo && <span className="ml-2 text-text-muted">desligado</span>}</td>
                    <td className="px-4 py-2 text-text-muted">{f.cargoTexto ?? '—'}</td>
                    <td className="num px-4 py-2 text-right">{textoValor(f.salario)}</td>
                    <td className="px-4 py-2">{descreverVale(f)}{f.valeTipo !== 'nenhum' && <span className="text-text-muted"> · dia {f.valeDia}</span>}</td>
                    <td className="px-4 py-2 text-text-muted">{prox ? `${dataBR(prox.data)} (${prox.tipo === 'vale' ? 'vale' : 'salário'})` : '—'}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
