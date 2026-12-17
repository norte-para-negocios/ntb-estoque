import Link from 'next/link'
import { origemDoTitulo, rotuloCategoria } from '@/lib/financeiro/titulos-da-nota-puro'
import { notFound } from 'next/navigation'
import { hojeBahiaISO } from '@/lib/data-bahia'
import { acessoFinanceiro, detalheContaPagar, listarCategorias, listarContas, listarFornecedores, nivelAprovacaoUsuario, PERM, podeVerSalarios } from '@/lib/financeiro/dados'
import { PageHeader } from '@/components/ui-kit/PageHeader'
import { BotaoPagar, CancelarTitulo, EstornarPagamento, FormTitulo } from '@/components/financeiro/ContasPagarUI'
import { dataBR, mesBR, SituacaoSelo, Valor } from '@/components/financeiro/comum'
import { ConfirmarValor, DecidirAprovacao } from '@/components/financeiro/RotinaUI'
import { CopiarTexto, FormDadosPagamento } from '@/components/financeiro/FichaContaUI'
import { bloqueioPagamento, ROTULO_APROVACAO, ROTULO_NIVEL, type Aprovacao, type Nivel } from '@/lib/financeiro/aprovacao-puro'
import { ROTULO_FORMA } from '@/lib/financeiro/contas-pagar-puro'
import { formatarCodigo } from '@/lib/financeiro/boleto-puro'
import { rotuloTipoConta } from '@/lib/financeiro/funcionarios-gerar-puro'
import { textoValor, VALOR_OCULTO } from '@/lib/financeiro/funcionarios-puro'
import type { SituacaoTitulo } from '@/lib/financeiro/titulo-puro'

// Ficha da conta a pagar (488): abas Detalhes (banco que paga, forma, código de barras, Pix), Pagamentos (com estorno) e Histórico de tudo que
// aconteceu. Nada é apagado. Conta de funcionário sem "Ver salarios": valores, pagamentos, observação e o detalhe do histórico saem mascarados do servidor.
const ROTULO_EVENTO: Record<string, string> = {
  incluido: 'Incluído', editado: 'Editado', pagamento: 'Pagamento registrado', estorno: 'Pagamento estornado', cancelado: 'Cancelado',
  aprovacao_exigida: 'Aguardando aprovação', aprovada: 'Aprovada', reprovada: 'Reprovada', aprovacao_recalculada: 'Aprovação recalculada (valor mudou)',
  valor_confirmado: 'Valor confirmado', salario_recalculado: 'Salário recalculado (vale entrou ou saiu)', salario_recalculo_ignorado: 'Recálculo do salário ignorado',
  dados_pagamento_alterados: 'Dados de pagamento alterados',
}
const dataHora = (d: string) => new Date(d).toLocaleString('pt-BR', { timeZone: 'America/Bahia' })
const ABAS = [['detalhes', 'Detalhes'], ['pagamentos', 'Pagamentos'], ['historico', 'Histórico']] as const

const num = (v: unknown): number | null => (typeof v === 'number' ? v : null)
/** Texto do detalhe de um evento. Com a máscara (oculto), o valor vira •••; o resto (datas, motivo) continua. */
function detalheDoEvento(tipo: string, d: Record<string, unknown>, oculto: boolean): string {
  const v = (x: unknown) => (oculto ? VALOR_OCULTO : num(x) != null ? textoValor(num(x)) : '')
  const partes: string[] = []
  switch (tipo) {
    case 'incluido': partes.push(`valor ${v(d.valor)}`); if (d.vencimento) partes.push(`vence ${dataBR(String(d.vencimento))}`); break
    case 'pagamento': partes.push(`saiu ${v(d.valor_pago)}`); if (d.data) partes.push(dataBR(String(d.data))); break
    case 'estorno': partes.push(`voltou ${v(d.valor_pago ?? d.valor)}`); if (d.motivo) partes.push(String(d.motivo)); break
    case 'valor_confirmado': partes.push(`de ${v(d.estimado)} para ${v(d.valor)}`); break
    case 'salario_recalculado': partes.push(`de ${v(d.valor_antes)} para ${v(d.valor)}`); break
    case 'aprovacao_exigida': partes.push(`valor ${v(d.valor)}`); break
    case 'aprovada': case 'reprovada': if (d.motivo) partes.push(String(d.motivo)); break
    case 'cancelado': if (d.motivo) partes.push(String(d.motivo)); break
    case 'dados_pagamento_alterados': if (Array.isArray(d.campos)) partes.push((d.campos as string[]).join(', ')); break
  }
  return partes.filter(Boolean).join(' · ')
}

export default async function TituloPagarPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ aba?: string }> }) {
  const { lojaId, podePagar } = await acessoFinanceiro(PERM.contasPagar)
  const { id } = await params
  const { aba: abaSp } = await searchParams
  if (!/^\d+$/.test(id)) notFound()
  const aba = ABAS.some(([k]) => k === abaSp) ? abaSp! : 'detalhes'
  const hoje = hojeBahiaISO()
  const verSalarios = await podeVerSalarios(lojaId)
  const d = await detalheContaPagar(lojaId, Number(id), hoje, verSalarios)
  if (!d) notFound()
  const t = d.titulo
  const oculto = t.oculto
  const [fornecedores, categorias, { contas }] = await Promise.all([listarFornecedores(lojaId), listarCategorias(lojaId), listarContas(lojaId)])
  const contasAtivas = contas.filter((c) => c.ativa || c.id === t.conta_prevista_id).map((c) => ({ id: c.id, nome: c.nome }))
  const status = String(t.status)
  const aberto = status === 'aberto' || status === 'parcial'
  // 370: conta aguardando aprovação, reprovada ou com valor a confirmar não recebe pagamento (o banco também recusa)
  const aprovacao = (t.aprovacao ?? 'nao_exige') as Aprovacao
  const bloqueio = aberto ? bloqueioPagamento({ aprovacao, valorAConfirmar: !!t.valor_a_confirmar }) : null
  const nivelUsuario = aprovacao === 'pendente' && aberto ? await nivelAprovacaoUsuario(lojaId) : 0
  const fornId = Number(t.fornecedor_id)
  const href = (a: string) => `/financeiro/contas-pagar/${id}${a === 'detalhes' ? '' : `?aba=${a}`}`
  const forma = t.forma_prevista ? ROTULO_FORMA[t.forma_prevista as keyof typeof ROTULO_FORMA] ?? String(t.forma_prevista) : null
  const o = origemDoTitulo(String(t.origem_tipo), t.origem_id as number | null, t.documento as string | null)

  return (
    <div className="space-y-4">
      <PageHeader title={`Conta a pagar nº ${t.numero}`} voltarHref="/financeiro/contas-pagar"
        description={`${t.fornecedor_nome}${t.documento ? ` · doc ${t.documento}` : ''}${t.funcionario_tipo ? ` · ${rotuloTipoConta(String(t.funcionario_tipo))}` : ''}`} />

      <section className="space-y-3 rounded-[var(--r-lg)] bg-surface p-4 text-[13px] u-card">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <SituacaoSelo situacao={t.situacao as SituacaoTitulo} />
          <span className="flex flex-wrap items-center gap-4">
            {!oculto && (status === 'aberto' || status === 'parcial' || status === 'pago') && (
              <FormTitulo titulo={{ id: Number(t.id), fornecedor_id: fornId, documento: t.documento as string | null, valor: t.valor ?? 0, valor_quitado: t.valor_quitado ?? 0,
                data_emissao: t.data_emissao as string | null, data_vencimento: String(t.data_vencimento), data_competencia: String(t.data_competencia),
                categoria_id: t.categoria_id as number | null, observacao: t.observacao, status,
                conta_prevista_id: t.conta_prevista_id as number | null, forma_prevista: t.forma_prevista as string | null,
                codigo_barras: t.codigo_barras as string | null, pix_chave: t.pix_chave as string | null }}
                fornecedores={fornecedores} categorias={categorias.filter((c) => c.tipo === 'despesa' && (c.ativa || c.id === t.categoria_id)).map((c) => ({ id: c.id, nome: c.nome }))}
                hoje={hoje} contas={contasAtivas}>Editar</FormTitulo>
            )}
            {podePagar && aberto && !bloqueio && !oculto && t.restante != null && (
              <BotaoPagar tituloId={Number(t.id)} rotuloTitulo={`${t.fornecedor_nome} · nº ${t.numero}`} restante={t.restante} contas={contasAtivas.filter((c) => contas.find((x) => x.id === c.id)?.ativa)} hoje={hoje}>Registrar pagamento</BotaoPagar>
            )}
            {status === 'aberto' && <CancelarTitulo id={Number(t.id)} />}
          </span>
        </div>
        <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {[
            ['Valor', <Valor key="v" value={t.valor} />], ['Já pago (do título)', <Valor key="q" value={t.valor_quitado} />],
            ['Falta pagar', <Valor key="r" value={t.restante} />], ['Vencimento', dataBR(String(t.data_vencimento))],
            ['Competência', mesBR(String(t.data_competencia))], ['Emissão', dataBR(t.data_emissao as string | null)], ['Categoria', rotuloCategoria(t.categoria_nome as string | null)],
            ['Origem', o.href ? <Link key="o" href={o.href} className="hover:underline">{o.rotulo}</Link> : o.rotulo],
          ].map(([rot, val]) => (
            <div key={String(rot)}><dt className="text-[12px] text-text-muted">{rot}</dt><dd className="mt-0.5 text-[15px] text-text">{val}</dd></div>
          ))}
        </dl>
        {oculto && <p className="rounded-[var(--r-md)] bg-surface-2 p-3 text-text-muted">Conta de funcionário: os valores ficam ocultos sem a permissão “Financeiro - Ver salarios”. Pagar, estornar, aprovar e confirmar valor também exigem essa permissão.</p>}
        {aprovacao !== 'nao_exige' && (
          <div className="space-y-2 rounded-[var(--r-md)] bg-surface-2 p-3">
            <p className={aprovacao === 'reprovado' ? 'font-medium text-err' : aprovacao === 'pendente' ? 'font-medium text-warn' : 'text-text'}>
              {ROTULO_APROVACAO[aprovacao]} · quem aprova: {ROTULO_NIVEL[(Number(t.aprovacao_nivel) || 0) as Nivel]}
              {t.aprovacao_por_nome ? ` · ${aprovacao === 'reprovado' ? 'reprovada' : 'aprovada'} por ${t.aprovacao_por_nome} em ${dataHora(String(t.aprovacao_em ?? ''))}` : ''}
              {t.aprovacao_motivo ? ` · motivo: ${t.aprovacao_motivo}` : ''}
            </p>
            {aprovacao === 'pendente' && aberto && !oculto && (nivelUsuario >= (Number(t.aprovacao_nivel) || 1)
              ? <DecidirAprovacao tituloId={Number(t.id)} rotulo={`a conta nº ${t.numero}`} />
              : nivelUsuario > 0 && <p className="text-text-muted">Passa da faixa do gerente: só admin/dono aprova.</p>)}
          </div>
        )}
        {t.valor_a_confirmar === true && aberto && (
          <div className="space-y-2 rounded-[var(--r-md)] bg-surface-2 p-3">
            <p className="font-medium text-warn">Valor estimado: confirme o valor de verdade antes de pagar.</p>
            {oculto || t.valor == null ? <p className="text-text-muted">Quem confirma o valor de conta de funcionário precisa da permissão “Financeiro - Ver salarios”.</p> : <ConfirmarValor tituloId={Number(t.id)} valorAtual={t.valor} />}
          </div>
        )}
        {bloqueio && podePagar && <p className="text-text-muted">{bloqueio}</p>}
        {t.observacao && <p className="text-text-muted">Obs.: {t.observacao}</p>}
        {status === 'cancelado' && <p className="text-text-muted">Cancelado em {dataHora(String(t.cancelado_em ?? ''))}{t.cancelado_por_nome ? ` por ${t.cancelado_por_nome}` : ''}: {t.motivo_cancelamento as string}</p>}
        {status === 'parcial' && <p className="text-text-muted">Para cancelar, estorne antes os pagamentos abaixo.</p>}
      </section>

      <nav aria-label="Seções da conta" className="flex gap-1.5 border-b border-[var(--border)] text-[13px]">
        {ABAS.map(([k, rot]) => (
          <Link key={k} href={href(k)} aria-current={k === aba ? 'page' : undefined}
            className={`-mb-px border-b-2 px-3 py-2 font-medium ${k === aba ? 'border-brand text-text' : 'border-transparent text-text-muted hover:text-text'}`}>
            {rot}{k === 'pagamentos' && d.pagamentos.length > 0 ? ` (${d.pagamentos.length})` : ''}
          </Link>
        ))}
      </nav>

      {aba === 'detalhes' && (
        <section className="space-y-3 rounded-[var(--r-lg)] bg-surface p-4 text-[13px] u-card">
          <h2 className="text-[15px] font-semibold text-text">Como vai ser pago</h2>
          {status === 'cancelado'
            ? <p className="text-text-muted">Conta cancelada: os dados de pagamento não mudam.</p>
            : <FormDadosPagamento tituloId={Number(t.id)} contas={contasAtivas.filter((c) => contas.find((x) => x.id === c.id)?.ativa || c.id === t.conta_prevista_id)} hoje={hoje} podeEditar
                inicial={{ contaPrevistaId: t.conta_prevista_id as number | null, formaPrevista: t.forma_prevista as string | null, codigoBarras: t.codigo_barras as string | null, pixChave: t.pix_chave as string | null }} />}
          <dl className="grid gap-3 border-t border-[var(--border)] pt-3 sm:grid-cols-2">
            <div><dt className="text-[12px] text-text-muted">Banco que paga</dt><dd className="mt-0.5 text-text">{(t.conta_prevista_nome as string | null) ?? 'não definido'}</dd></div>
            <div><dt className="text-[12px] text-text-muted">Forma</dt><dd className="mt-0.5 text-text">{forma ?? '—'}</dd></div>
            {t.codigo_barras ? <div className="sm:col-span-2"><dt className="text-[12px] text-text-muted">Código de barras / linha digitável</dt>
              <dd className="mt-0.5 flex flex-wrap items-center gap-3 font-mono text-text">{formatarCodigo(String(t.codigo_barras))}<CopiarTexto texto={String(t.codigo_barras)} rotuloBotao="Copiar" /></dd></div> : null}
            {t.pix_chave ? <div className="sm:col-span-2"><dt className="text-[12px] text-text-muted">Chave Pix</dt>
              <dd className="mt-0.5 flex flex-wrap items-center gap-3 text-text">{String(t.pix_chave)}<CopiarTexto texto={String(t.pix_chave)} rotuloBotao="Copiar" /></dd></div> : null}
          </dl>
          {t.funcionario_id ? <p className="text-text-muted">O Pix e o banco desta conta vêm do cadastro do funcionário. <Link href={`/financeiro/funcionarios/${t.funcionario_id}`} className="font-medium text-brand hover:underline">Abrir o cadastro</Link></p> : null}
        </section>
      )}

      {aba === 'pagamentos' && (
        <section className="space-y-2 rounded-[var(--r-lg)] bg-surface p-4 text-[13px] u-card">
          <h2 className="text-[15px] font-semibold text-text">Pagamentos</h2>
          {d.pagamentos.length === 0 ? <p className="text-text-muted">Nenhum pagamento registrado.</p> : (
            <ul className="divide-y divide-[var(--border)]">
              {d.pagamentos.map((p) => (
                <li key={p.id} className="space-y-1 py-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className={p.estornado_em ? 'text-text-muted line-through' : 'text-text'}>
                      {dataBR(p.data_pagamento)} · <Valor value={p.valor_pago} /> · {p.conta_nome}{p.forma ? ` · ${p.forma}` : ''}
                    </span>
                    {podePagar && !p.estornado_em && !p.oculto && <EstornarPagamento id={p.id} />}
                  </div>
                  <p className="text-text-muted">
                    Quitou <Valor value={p.valor_principal} />{(p.juros == null || p.juros > 0) && <> + juros <Valor value={p.juros} /></>}{(p.desconto == null || p.desconto > 0) && <> − desconto <Valor value={p.desconto} /></>}
                    {p.criado_por_nome ? ` · por ${p.criado_por_nome}` : ''}{p.observacao && !p.oculto ? ` · ${p.observacao}` : ''}
                  </p>
                  {p.estornado_em && <p className="text-warn">Estornado em {dataHora(p.estornado_em)}{p.estornado_por_nome ? ` por ${p.estornado_por_nome}` : ''}: {p.motivo_estorno}</p>}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {aba === 'historico' && (
        <section className="space-y-2 rounded-[var(--r-lg)] bg-surface p-4 text-[13px] u-card">
          <h2 className="text-[15px] font-semibold text-text">Histórico</h2>
          <ul className="space-y-1 text-text-muted">
            {[...d.eventos].reverse().map((e, i) => {
              const det = detalheDoEvento(e.tipo, e.detalhe, oculto)
              return <li key={i}>{dataHora(e.created_at)} · <span className="text-text">{ROTULO_EVENTO[e.tipo] ?? e.tipo}</span>{e.user_nome ? ` · ${e.user_nome}` : ''}{det ? ` · ${det}` : ''}</li>
            })}
          </ul>
        </section>
      )}
    </div>
  )
}
