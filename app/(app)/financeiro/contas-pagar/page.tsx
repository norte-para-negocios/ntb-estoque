import Link from 'next/link'
import { requirePermissao } from '@/lib/auth'
import { Receipt } from 'lucide-react'
import { hojeBahiaISO } from '@/lib/data-bahia'
import {
  acessoFinanceiro, lerContaPadrao, listarCategorias, listarContas, listarContasPagar, listarFornecedores, nivelAprovacaoUsuario, notasSemConta,
  pendenciasNotaDesfeita, PERM, podeVerSalarios, type FiltrosLista,
} from '@/lib/financeiro/dados'
import { ABAS, normalizarAba, ROTULO_ABA } from '@/lib/financeiro/contas-pagar-puro'
import { PageHeader } from '@/components/ui-kit/PageHeader'
import { EmptyState } from '@/components/ui-kit/EmptyState'
import { btnClass } from '@/components/ui-kit/Button'
import { FormTitulo } from '@/components/financeiro/ContasPagarUI'
import { ContasPagarLote } from '@/components/financeiro/ContasPagarLote'
import { BancoPadrao } from '@/components/financeiro/FichaContaUI'
import { campo, Valor } from '@/components/financeiro/comum'

// Contas a pagar numa tela só (migration 488): abas-filtro, busca, período, fornecedor, categoria e banco, avisos de notas, e seleção em lote.
// Só dev ou loja com o novo Finanças liberado, só estoque próprio. Conta de funcionário sem "Ver salarios" sai com valor null do servidor.
const POR_PAGINA = 50

type Sp = { aba?: string; de?: string; ate?: string; fornecedor?: string; categoria?: string; banco?: string; q?: string; page?: string }

export default async function ContasPagarPage({ searchParams }: { searchParams: Promise<Sp> }) {
  const { lojaId, podePagar } = await acessoFinanceiro(PERM.contasPagar)
  const sp = await searchParams
  const [podeNotasDesfeitas, podeContasCorrentes, verSalarios, nivel] = await Promise.all([
    requirePermissao(lojaId, PERM.decidirNotaDesfeita), requirePermissao(lojaId, PERM.contasCorrentes), podeVerSalarios(lojaId), nivelAprovacaoUsuario(lojaId),
  ])
  const hoje = hojeBahiaISO()
  const data = (v?: string) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined)
  const aba = normalizarAba(sp.aba)
  const filtros: FiltrosLista = {
    aba, venc_de: data(sp.de), venc_ate: data(sp.ate), fornecedor_id: Number(sp.fornecedor) || undefined, categoria_id: Number(sp.categoria) || undefined,
    conta_prevista_id: sp.banco === '0' ? 0 : Number(sp.banco) || undefined, q: sp.q?.trim().slice(0, 80) || undefined,
  }
  const page = Math.max(1, Number(sp.page) || 1)

  const [{ itens, totais, abas, erro }, fornecedores, categorias, { contas }, contaPadraoId, semConta, desfeitas] = await Promise.all([
    listarContasPagar(lojaId, filtros, hoje, POR_PAGINA, (page - 1) * POR_PAGINA, verSalarios),
    listarFornecedores(lojaId), listarCategorias(lojaId), listarContas(lojaId), lerContaPadrao(lojaId),
    notasSemConta(lojaId).then((r) => r.notas.length).catch(() => 0),
    podeNotasDesfeitas ? pendenciasNotaDesfeita(lojaId).then((r) => r.pendencias.length).catch(() => 0) : Promise.resolve(0),
  ])
  const catDespesa = categorias.filter((c) => c.tipo === 'despesa' && c.ativa).map((c) => ({ id: c.id, nome: c.nome }))
  const contasAtivas = contas.filter((c) => c.ativa).map((c) => ({ id: c.id, nome: c.nome })) // sem saldos: quem só tem "Pagar" não precisa deles no navegador
  const temProxima = page * POR_PAGINA < totais.quantidade

  const link = (mudar: Record<string, string | undefined>) => {
    const q = new URLSearchParams()
    for (const [k, v] of Object.entries({ ...sp, ...mudar })) if (v && k !== 'page') q.set(k, v)
    if (mudar.page && mudar.page !== '1') q.set('page', mudar.page)
    const s = q.toString()
    return s ? `/financeiro/contas-pagar?${s}` : '/financeiro/contas-pagar'
  }

  return (
    <div className="space-y-4">
      <PageHeader title="Contas a pagar" icon={Receipt}
        description="Tudo o que você precisa pagar numa tela: marque várias contas para aprovar ou pagar de uma vez. Registrar pagamento só anota a baixa e a saída no extrato; não paga no banco."
        actions={<FormTitulo fornecedores={fornecedores} categorias={catDespesa} hoje={hoje} contas={contasAtivas} contaPadraoId={contaPadraoId}>Nova conta a pagar</FormTitulo>} />
      {erro && <p className="rounded-[var(--r-lg)] bg-err/10 px-4 py-3 text-[13px] text-err">{erro}</p>}

      {(semConta > 0 || desfeitas > 0) && (
        <div className="flex flex-wrap gap-2 text-[13px]">
          {semConta > 0 && <Link href="/financeiro/notas-sem-conta" className="rounded-[var(--r-lg)] bg-warn/10 px-4 py-2.5 text-warn hover:underline">
            {semConta} nota(s) de entrada sem conta a pagar: ver e gerar</Link>}
          {desfeitas > 0 && <Link href="/financeiro/notas-desfeitas" className="rounded-[var(--r-lg)] bg-warn/10 px-4 py-2.5 text-warn hover:underline">
            {desfeitas} conta(s) paga(s) de nota desfeita esperando decisão</Link>}
        </div>
      )}
      {semConta === 0 && desfeitas === 0 && (
        <div className="flex flex-wrap gap-2">
          <Link href="/financeiro/notas-sem-conta" className={btnClass('outline')}>Notas sem conta a pagar</Link>
          {podeNotasDesfeitas && <Link href="/financeiro/notas-desfeitas" className={btnClass('outline')}>Notas desfeitas com conta paga</Link>}
        </div>
      )}

      <nav aria-label="Filtros rápidos" className="flex flex-wrap gap-1.5">
        {ABAS.map((a) => (
          <Link key={a} href={link({ aba: a === 'abertas' ? undefined : a, page: undefined })} aria-current={a === aba ? 'page' : undefined}
            className={`rounded-full px-3.5 py-1.5 text-[13px] font-medium ${a === aba ? 'bg-brand text-white' : 'bg-surface text-text-muted u-card hover:text-text'}`}>
            {ROTULO_ABA[a]} <span className={a === aba ? 'opacity-80' : 'text-text-muted'}>{abas[a]}</span>
          </Link>
        ))}
      </nav>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {([
          ['Contas no filtro', String(totais.quantidade), null],
          ['Falta pagar', null, totais.valor_restante],
          [`Atrasado (${totais.quantidade_atrasada})`, null, totais.valor_atrasado],
          ['Já pago', null, totais.valor_pago],
        ] as const).map(([rot, txt, val]) => (
          <div key={rot} className="rounded-[var(--r-lg)] bg-surface p-4 u-card">
            <p className="text-[13px] text-text-muted">{rot}</p>
            <p className="mt-1 text-[22px] font-semibold tracking-[-0.02em] text-text">{txt ?? <Valor value={val as number} />}</p>
            {txt === null && totais.incluiSalarios && <p className="text-[11px] text-text-muted">inclui salários (valor individual oculto)</p>}
          </div>
        ))}
      </div>

      <form method="get" className="grid gap-3 rounded-[var(--r-lg)] bg-surface p-4 text-[13px] u-card sm:grid-cols-2 lg:grid-cols-6">
        <input type="hidden" name="aba" value={aba === 'abertas' ? '' : aba} />
        <label className="space-y-1"><span>Vence de</span><input type="date" name="de" defaultValue={sp.de} className={campo} /></label>
        <label className="space-y-1"><span>até</span><input type="date" name="ate" defaultValue={sp.ate} className={campo} /></label>
        <label className="space-y-1"><span>Fornecedor</span>
          <select name="fornecedor" defaultValue={sp.fornecedor ?? ''} className={campo}>
            <option value="">Todos</option>
            {fornecedores.map((f) => <option key={f.id} value={f.id}>{f.nome}</option>)}
          </select>
        </label>
        <label className="space-y-1"><span>Categoria</span>
          <select name="categoria" defaultValue={sp.categoria ?? ''} className={campo}>
            <option value="">Todas</option>
            {categorias.filter((c) => c.tipo === 'despesa').map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}
          </select>
        </label>
        <label className="space-y-1"><span>Banco que paga</span>
          <select name="banco" defaultValue={sp.banco ?? ''} className={campo}>
            <option value="">Todos</option>
            <option value="0">Sem banco definido</option>
            {contasAtivas.map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}
          </select>
        </label>
        <label className="space-y-1"><span>Buscar</span><input name="q" defaultValue={sp.q} placeholder="fornecedor, documento, nº, código" className={campo} /></label>
        <div className="flex flex-wrap items-center gap-2 sm:col-span-2 lg:col-span-6">
          <button type="submit" className={btnClass('primary')}>Filtrar</button>
          <Link href={aba === 'abertas' ? '/financeiro/contas-pagar' : `/financeiro/contas-pagar?aba=${aba}`} className={btnClass('outline')}>Limpar</Link>
          <span className="flex-1" />
          {podeContasCorrentes && <BancoPadrao contas={contasAtivas} atual={contaPadraoId} />}
        </div>
      </form>

      {itens.length === 0 && !erro ? (
        <EmptyState icon={Receipt} title="Nenhuma conta aqui" hint="Escolha outra aba, ajuste os filtros ou use “Nova conta a pagar”." />
      ) : (
        <ContasPagarLote itens={itens} contas={contasAtivas} contaPadraoId={contaPadraoId} hoje={hoje} podePagar={podePagar} nivelAprovacao={nivel} podeVerSalarios={verSalarios} />
      )}

      {(page > 1 || temProxima) && (
        <div className="flex items-center justify-between text-[13px]">
          {page > 1 ? <Link className={btnClass('outline')} href={link({ page: String(page - 1) })}>Anterior</Link> : <span />}
          <span className="text-text-muted">Página {page} · {totais.quantidade} contas</span>
          {temProxima ? <Link className={btnClass('outline')} href={link({ page: String(page + 1) })}>Próxima</Link> : <span />}
        </div>
      )}
    </div>
  )
}
