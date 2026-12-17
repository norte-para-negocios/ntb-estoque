import Link from 'next/link'
import { notFound } from 'next/navigation'
import { hojeBahiaISO } from '@/lib/data-bahia'
import { acessoFinanceiro, contasDoFuncionario, lerFuncionario, PERM, podeVerSalarios } from '@/lib/financeiro/dados'
import { descreverVale, proximoPagamento, textoValor, formatarCpf } from '@/lib/financeiro/funcionarios-puro'
import { PageHeader } from '@/components/ui-kit/PageHeader'
import { dataBR } from '@/components/financeiro/comum'
import { DesativarFuncionario, FormFuncionario } from '@/components/financeiro/FuncionarioUI'

// Ficha do funcionário. Salário, vale e valor das contas dele chegam MASCARADOS do servidor (null) para quem não tem 'Ver salarios':
// o componente do formulário nem recebe o campo, e a lista de contas mostra •••.
export default async function FuncionarioPage({ params }: { params: Promise<{ id: string }> }) {
  const { lojaId } = await acessoFinanceiro(PERM.funcionarios)
  const { id } = await params
  if (!/^\d+$/.test(id)) notFound()
  const podeVer = await podeVerSalarios(lojaId)
  const f = await lerFuncionario(lojaId, Number(id), podeVer)
  if (!f) notFound()
  const contas = await contasDoFuncionario(lojaId, f.id, podeVer)
  const hoje = hojeBahiaISO()
  const prox = proximoPagamento(f, hoje)
  return (
    <div className="space-y-4">
      <PageHeader title={f.nome} voltarHref="/financeiro/funcionarios"
        description={[f.cargoTexto, f.cpf ? formatarCpf(f.cpf) : null, f.ativo ? 'ativo' : `desligado${f.demissao ? ` em ${dataBR(f.demissao)}` : ''}`].filter(Boolean).join(' · ')}
        actions={<DesativarFuncionario id={f.id} ativo={f.ativo} hoje={hoje} />} />

      <section className="grid gap-3 rounded-[var(--r-lg)] bg-surface p-4 text-[13px] u-card sm:grid-cols-3">
        <div><p className="text-text-muted">Salário</p><p className="num text-[15px] font-semibold text-text">{textoValor(f.salario)}</p><p className="text-text-muted">paga no dia {f.diaSalario}</p></div>
        <div><p className="text-text-muted">Vale</p><p className="text-[15px] font-semibold text-text">{descreverVale(f)}</p>{f.valeTipo !== 'nenhum' && <p className="text-text-muted">no dia {f.valeDia}</p>}</div>
        <div><p className="text-text-muted">Próximo pagamento</p><p className="text-[15px] font-semibold text-text">{prox ? dataBR(prox.data) : '—'}</p>{prox && <p className="text-text-muted">{prox.tipo === 'vale' ? 'vale' : 'salário'}</p>}</div>
      </section>

      <FormFuncionario funcionario={f} podeVerSalarios={podeVer} />

      <section className="space-y-2 rounded-[var(--r-lg)] bg-surface p-4 text-[13px] u-card">
        <h2 className="text-[15px] font-semibold text-text">Contas dele</h2>
        {contas.length === 0 ? <p className="text-text-muted">Nenhuma conta ainda. O vale, o salário e o 13º aparecem aqui quando o sistema passar a gerá-los.</p> : (
          <table className="w-full text-left">
            <thead className="text-text-muted"><tr><th className="py-1 font-medium">Conta</th><th className="py-1 font-medium">Vencimento</th><th className="py-1 font-medium">Situação</th><th className="py-1 text-right font-medium">Valor</th></tr></thead>
            <tbody>
              {contas.map((c) => (
                <tr key={c.id} className="border-t border-[var(--border)]">
                  <td className="py-1"><Link href={`/financeiro/contas-pagar/${c.id}`} className="hover:underline">nº {c.numero}</Link></td>
                  <td className="py-1">{dataBR(c.data_vencimento)}</td>
                  <td className="py-1">{c.status}{c.valor_a_confirmar ? ' · valor a confirmar' : ''}</td>
                  <td className="num py-1 text-right">{textoValor(c.valor)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {!podeVer && contas.length > 0 && <p className="text-text-muted">Valores escondidos (•••): falta a permissão de ver salários.</p>}
      </section>
    </div>
  )
}
