'use client'

import { useMemo, useState, useTransition } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { btnClass } from '@/components/ui-kit/Button'
import { Spinner } from '@/components/ui-kit/Spinner'
import { aprovarContasEmLote, pagarContasEmLote, type ResultadoLoteAcao } from '@/lib/actions/financeiro'
import { motivoNaoAprovavel, motivoNaoPagavel, ROTULO_FORMA, FORMAS } from '@/lib/financeiro/contas-pagar-puro'
import type { TituloLista } from '@/lib/financeiro/contas-pagar-consultas'
import { origemDoTitulo, rotuloCategoria } from '@/lib/financeiro/titulos-da-nota-puro'
import { rotuloTipoConta } from '@/lib/financeiro/funcionarios-gerar-puro'
import { BotaoPagar, type OpcaoConta } from './ContasPagarUI'
import { campo, chaveNova, dataBR, rotulo, SituacaoSelo, Valor } from './comum'
import { Money } from '@/components/ui-kit/Money'
import type { SituacaoTitulo } from '@/lib/financeiro/titulo-puro'

// Lista única de contas a pagar com seleção: aprovar e pagar várias de uma vez (uma por vez, para no primeiro erro).
type Props = {
  itens: TituloLista[]; contas: OpcaoConta[]; contaPadraoId: number | null; hoje: string
  podePagar: boolean; nivelAprovacao: 0 | 1 | 2; podeVerSalarios: boolean
}

export function ContasPagarLote({ itens, contas, contaPadraoId, hoje, podePagar, nivelAprovacao, podeVerSalarios }: Props) {
  const router = useRouter()
  const [marcadas, setMarcadas] = useState<Set<number>>(new Set())
  const [dialogo, setDialogo] = useState<'pagar' | 'aprovar' | null>(null)
  const [resultado, setResultado] = useState<ResultadoLoteAcao | null>(null)
  const [conta, setConta] = useState(() => String(contaPadraoId && contas.some((c) => c.id === contaPadraoId) ? contaPadraoId : contas[0]?.id ?? ''))
  const [data, setData] = useState(hoje)
  const [forma, setForma] = useState('')
  const [chave, setChave] = useState(() => chaveNova('lote'))
  const [pend, start] = useTransition()

  const selecionadas = useMemo(() => itens.filter((t) => marcadas.has(t.id)), [itens, marcadas])
  const naoPagaveis = selecionadas.map((t) => ({ t, motivo: motivoNaoPagavel(t, podeVerSalarios) })).filter((x) => x.motivo)
  const naoAprovaveis = selecionadas.map((t) => ({ t, motivo: motivoNaoAprovavel(t, podeVerSalarios) })).filter((x) => x.motivo)
  const somaCent = selecionadas.reduce((s, t) => s + Math.round((t.restante ?? 0) * 100), 0)
  const temOculta = selecionadas.some((t) => t.restante == null)
  const marcavel = (t: TituloLista) => t.status === 'aberto' || t.status === 'parcial'
  const todasMarcaveis = itens.filter(marcavel)

  const alternar = (id: number) => setMarcadas((m) => { const n = new Set(m); if (n.has(id)) n.delete(id); else n.add(id); return n })
  const todas = todasMarcaveis.length > 0 && todasMarcaveis.every((t) => marcadas.has(t.id))
  const alternarTodas = () => setMarcadas(todas ? new Set() : new Set(todasMarcaveis.map((t) => t.id)))

  function abrir(qual: 'pagar' | 'aprovar') { setResultado(null); setChave(chaveNova('lote')); setDialogo(qual) }
  function fechar() { if (pend) return; setDialogo(null); if (resultado) { setMarcadas(new Set()); router.refresh() } }

  function executar() {
    start(async () => {
      const r = dialogo === 'pagar'
        ? await pagarContasEmLote({ ids: selecionadas.map((t) => t.id), contaId: Number(conta), dataPagamento: data, forma, chave })
        : await aprovarContasEmLote(selecionadas.map((t) => t.id))
      if ('error' in r) { toast.error(r.error); return }
      setResultado(r.lote)
      if (r.lote.falhou) toast.error('O lote parou numa conta', { description: r.lote.resumo })
      else toast.success(r.lote.resumo)
      // quem já foi feita saiu da seleção; a que falhou e as não tentadas continuam marcadas
      setMarcadas((m) => { const n = new Set(m); for (const id of r.lote.feitas) n.delete(id); return n })
      router.refresh()
      setChave(chaveNova('lote'))
    })
  }

  return (
    <>
      {selecionadas.length > 0 && (
        <div className="sticky top-2 z-10 flex flex-wrap items-center gap-3 rounded-[var(--r-lg)] bg-surface px-4 py-3 text-[13px] u-card">
          <strong>{selecionadas.length} marcada(s)</strong>
          <span className="text-text-muted">falta pagar {temOculta ? <><Money value={somaCent / 100} /> e salários (valor oculto)</> : <Money value={somaCent / 100} />}</span>
          <span className="flex-1" />
          {nivelAprovacao > 0 && <button type="button" className={btnClass('outline')} onClick={() => abrir('aprovar')}>Aprovar ({selecionadas.length})</button>}
          {podePagar && <button type="button" className={btnClass('primary')} onClick={() => abrir('pagar')}>Pagar ({selecionadas.length})</button>}
          <button type="button" className="text-text-muted hover:underline" onClick={() => setMarcadas(new Set())}>limpar</button>
        </div>
      )}

      <div className="overflow-x-auto rounded-[var(--r-lg)] bg-surface u-card">
        <table className="w-full min-w-[980px] text-[13px]">
          <thead>
            <tr className="text-left text-text-muted">
              <th className="w-9 px-4 py-2.5"><input type="checkbox" aria-label="Marcar todas" checked={todas} onChange={alternarTodas} disabled={todasMarcaveis.length === 0} /></th>
              <th className="px-2 py-2.5 font-medium">Vence</th>
              <th className="px-2 py-2.5 font-medium">Fornecedor</th>
              <th className="px-2 py-2.5 font-medium">Categoria</th>
              <th className="px-2 py-2.5 font-medium">Banco · forma</th>
              <th className="px-2 py-2.5 text-right font-medium">Valor</th>
              <th className="px-2 py-2.5 text-right font-medium">Falta pagar</th>
              <th className="px-2 py-2.5 font-medium">Situação</th>
              <th className="px-4 py-2.5" />
            </tr>
          </thead>
          <tbody>
            {itens.map((t) => (
              <tr key={t.id} className="border-t border-[var(--border)] align-top">
                <td className="px-4 py-2"><input type="checkbox" aria-label={`Marcar conta nº ${t.numero}`} checked={marcadas.has(t.id)} onChange={() => alternar(t.id)} disabled={!marcavel(t)} /></td>
                <td className="px-2 py-2 whitespace-nowrap">{dataBR(t.data_vencimento)}</td>
                <td className="px-2 py-2">
                  <Link href={`/financeiro/contas-pagar/${t.id}`} className="font-medium text-text hover:underline">{t.fornecedor_nome}</Link>
                  <p className="text-text-muted">Nº {t.numero}{t.documento ? ` · doc ${t.documento}` : ''}{t.total_parcelas > 1 ? ` · parc. ${t.parcela}/${t.total_parcelas}` : ''}
                    {t.funcionario_tipo ? ` · ${rotuloTipoConta(t.funcionario_tipo)}` : ''}
                    {t.origem_tipo === 'nota_entrada' && t.origem_id ? <> · <Link href={origemDoTitulo(t.origem_tipo, t.origem_id).href!} className="hover:underline">ver a nota</Link></> : null}</p>
                </td>
                <td className="px-2 py-2 text-text-muted">{rotuloCategoria(t.categoria_nome)}</td>
                <td className="px-2 py-2 text-text-muted">{t.conta_prevista_nome ?? <span title="Sem banco definido">—</span>}{t.forma_prevista ? ` · ${ROTULO_FORMA[t.forma_prevista as keyof typeof ROTULO_FORMA] ?? t.forma_prevista}` : ''}</td>
                <td className="px-2 py-2 text-right"><Valor value={t.valor} /></td>
                <td className="px-2 py-2 text-right"><Valor value={t.restante} /></td>
                <td className="px-2 py-2">
                  <SituacaoSelo situacao={t.situacao as SituacaoTitulo} />
                  {t.aprovacao === 'pendente' && <p className="text-warn">a aprovar</p>}
                  {t.aprovacao === 'reprovado' && <p className="text-err">reprovada</p>}
                  {t.valor_a_confirmar && t.status !== 'cancelado' && t.status !== 'pago' && <p className="text-warn">a confirmar</p>}
                </td>
                <td className="px-4 py-2 text-right">
                  {podePagar && marcavel(t) && t.aprovacao !== 'pendente' && t.aprovacao !== 'reprovado' && !t.valor_a_confirmar && t.restante != null && (
                    <BotaoPagar tituloId={t.id} rotuloTitulo={`${t.fornecedor_nome} · nº ${t.numero}`} restante={t.restante} contas={contas} hoje={hoje}>Pagar</BotaoPagar>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <Dialog open={dialogo !== null} onOpenChange={(o) => { if (!o) fechar() }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{resultado ? 'Resultado' : dialogo === 'pagar' ? `Pagar ${selecionadas.length} conta(s)` : `Aprovar ${selecionadas.length} conta(s)`}</DialogTitle>
            <p className="text-[13px] text-text-muted">
              {dialogo === 'pagar'
                ? 'Cada conta quita o que falta e vira um pagamento normal, uma por vez. Se uma falhar, o lote para ali e as já pagas continuam pagas. Só registra: o Norte não paga no banco.'
                : 'Uma por vez, respeitando a faixa de valor de quem aprova. Se uma falhar, o lote para ali e as já aprovadas continuam aprovadas.'}
            </p>
          </DialogHeader>
          <div className="max-h-[60vh] space-y-3 overflow-auto text-[13px]">
            {dialogo === 'pagar' && !resultado && (
              <div className="grid grid-cols-2 gap-3">
                <label className={`${rotulo} col-span-2`}><span>Saiu de qual conta corrente</span>
                  <select className={campo} value={conta} onChange={(e) => setConta(e.target.value)}>{contas.map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}</select>
                </label>
                <label className={rotulo}><span>Data do pagamento</span><input type="date" className={campo} value={data} max={hoje} onChange={(e) => setData(e.target.value)} /></label>
                <label className={rotulo}><span>Forma</span>
                  <select className={campo} value={forma} onChange={(e) => setForma(e.target.value)}>
                    <option value="">—</option>{FORMAS.map((f) => <option key={f} value={ROTULO_FORMA[f]}>{ROTULO_FORMA[f]}</option>)}
                  </select>
                </label>
              </div>
            )}
            {!resultado && (
              <p className="rounded-[var(--r-md)] bg-surface-2 p-2">
                {selecionadas.length} conta(s) · falta pagar {temOculta ? <><Money value={somaCent / 100} /> e salários (valor oculto)</> : <Money value={somaCent / 100} />}
              </p>
            )}
            {!resultado && (dialogo === 'pagar' ? naoPagaveis : naoAprovaveis).length > 0 && (
              <div className="rounded-[var(--r-md)] bg-surface-2 p-2 text-warn">
                <p className="font-medium">Tire da seleção antes de continuar:</p>
                <ul className="list-disc pl-5">{(dialogo === 'pagar' ? naoPagaveis : naoAprovaveis).map(({ t, motivo }) => <li key={t.id}>Nº {t.numero} ({t.fornecedor_nome}): {motivo}</li>)}</ul>
              </div>
            )}
            {resultado && (
              <div className={`space-y-1 rounded-[var(--r-md)] p-2 ${resultado.falhou ? 'bg-surface-2 text-err' : 'bg-surface-2 text-text'}`}>
                <p className="font-medium">{resultado.resumo}</p>
                {resultado.falhou && <p className="text-text-muted">As que falharam ou não foram tentadas continuam marcadas. Resolva e rode de novo.</p>}
              </div>
            )}
          </div>
          <DialogFooter>
            {!resultado
              ? <button type="button" className={btnClass('primary')} onClick={executar}
                  disabled={pend || selecionadas.length === 0 || (dialogo === 'pagar' ? naoPagaveis.length > 0 || !Number(conta) || !data : naoAprovaveis.length > 0)}>
                  {pend && <Spinner />}{dialogo === 'pagar' ? 'Pagar as marcadas' : 'Aprovar as marcadas'}
                </button>
              : <button type="button" className={btnClass('outline')} onClick={fechar}>Fechar</button>}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
