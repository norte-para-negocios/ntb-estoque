import Link from 'next/link'
import { CalendarCheck, Landmark } from 'lucide-react'
import { requirePermissao } from '@/lib/auth'
import { hojeBahiaISO } from '@/lib/data-bahia'
import { acessoFinanceiro, carregarHoje, lerContaPadrao, PERM, podeVerSalarios } from '@/lib/financeiro/dados'
import { textoValorBloco } from '@/lib/financeiro/hoje-puro'
import { PageHeader } from '@/components/ui-kit/PageHeader'
import { Money } from '@/components/ui-kit/Money'
import { TEXTO_CLASSE, type CorToken } from '@/lib/status-cor'
import { dataBR } from '@/components/financeiro/comum'

// Novo Finanças, aba "Hoje" (ticket 05). O resumo vem da função fin_hoje_resumo (migration 489), que já devolve o valor SEM salário a quem não tem
// "Financeiro - Ver salarios" (a máscara é do servidor, nunca do navegador). Saldos dos bancos só para quem tem "Financeiro - Contas correntes".
// Datas em America/Bahia. Mesma permissão de Contas a pagar; só dev ou loja com o novo Finanças liberado.
const COR: Record<'err' | 'warn' | 'info' | 'neutro', CorToken> = { err: 'err', warn: 'warn', info: 'info', neutro: 'neutro' }

export default async function HojePage() {
  const { lojaId } = await acessoFinanceiro(PERM.contasPagar)
  const hoje = hojeBahiaISO()
  const [verSalarios, verBancos] = await Promise.all([podeVerSalarios(lojaId), requirePermissao(lojaId, PERM.contasCorrentes)])
  const contaPadraoId = verBancos ? await lerContaPadrao(lojaId).catch(() => null) : null
  const { blocos, saldos, comparacao, semBancoPadrao, erro } = await carregarHoje(lojaId, hoje, verSalarios, verBancos, contaPadraoId)
  const a = comparacao
  const salarioFora = !verSalarios && !!a?.incluiSalarios // só quem não vê salários recebe o valor sem eles

  return (
    <div className="space-y-4">
      <PageHeader title="Hoje" icon={CalendarCheck} description={`${dataBR(hoje)}: o que vence, o que está atrasado e quanto há em cada banco.`} />
      {erro && <p className="rounded-[var(--r-lg)] bg-err/10 px-4 py-3 text-[13px] text-err">{erro}</p>}

      <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
        {blocos.map((b) => {
          const t = textoValorBloco(b, verSalarios)
          return (
            <li key={b.chave}>
              <Link href={b.href} className="block h-full space-y-1 rounded-[var(--r-lg)] bg-surface p-4 text-[13px] u-card hover:bg-surface-2">
                <p className="text-text-muted">{b.rotulo}</p>
                <p className={`text-[28px] font-semibold tracking-[-0.02em] ${b.quantidade > 0 ? TEXTO_CLASSE[COR[b.tom]] : 'text-text'}`}>{b.quantidade}</p>
                <p className="text-[15px] font-medium text-text"><span className="num">{t.valor}</span></p>
                {t.aviso && <p className="text-[11px] text-text-muted">{t.aviso}</p>}
                <p className="text-[11px] text-text-muted">{b.dica}</p>
              </Link>
            </li>
          )
        })}
      </ul>

      {verBancos && (
        <section className="space-y-3">
          <h2 className="text-[15px] font-semibold text-text">Bancos</h2>
          {a ? (
            <div className={`rounded-[var(--r-lg)] p-4 text-[13px] ${a.cobre ? 'bg-ok/10' : 'bg-err/10'}`}>
              <p className="font-medium text-text">Para pagar hoje (vence hoje e atrasadas): <Money value={a.aPagar} />{salarioFora && <span className="text-text-muted"> e salários</span>}</p>
              <p className="text-text">Saldo no banco padrão ({a.banco}): <Money value={a.saldo} /></p>
              <p className={a.cobre ? 'text-ok' : 'text-err'}>
                {a.cobre ? <>Sobra <Money value={a.sobra} /> depois de pagar.</> : <>Faltam <Money value={-a.sobra} /> no banco padrão para pagar tudo.</>}
                {salarioFora && ' O valor dos salários fica de fora desta conta.'}
              </p>
            </div>
          ) : semBancoPadrao ? (
            <p className="rounded-[var(--r-lg)] bg-warn/10 px-4 py-3 text-[13px] text-warn">
              Defina o banco padrão da loja (em Contas a pagar) para comparar o que vence hoje com o saldo.
            </p>
          ) : null}
          {saldos && saldos.length > 0 && (
            <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              {saldos.map((s) => (
                <li key={s.id} className="space-y-1 rounded-[var(--r-lg)] bg-surface p-4 text-[13px] u-card">
                  <p className="flex items-center gap-1.5 text-text-muted"><Landmark className="size-3.5" />{s.nome}{s.padrao && <span className="rounded-full bg-brand/10 px-2 py-0.5 text-[11px] text-brand">padrão</span>}</p>
                  <p className={`text-[20px] font-semibold tracking-[-0.02em] ${s.saldo < 0 ? 'text-err' : 'text-text'}`}><Money value={s.saldo} /></p>
                  <Link href={`/financeiro/extrato?conta=${s.id}`} className="font-medium text-brand hover:underline">Ver extrato</Link>
                </li>
              ))}
            </ul>
          )}
          {saldos && saldos.length === 0 && !erro && <p className="text-[13px] text-text-muted">Nenhuma conta corrente ativa. Crie o caixa e os bancos na aba Bancos.</p>}
        </section>
      )}
    </div>
  )
}
