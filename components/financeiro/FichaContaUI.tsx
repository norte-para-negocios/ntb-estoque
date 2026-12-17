'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { Copy } from 'lucide-react'
import { btnClass } from '@/components/ui-kit/Button'
import { Spinner } from '@/components/ui-kit/Spinner'
import { salvarContaPadraoFinanceiro, salvarDadosPagamentoTitulo } from '@/lib/actions/financeiro'
import { analisarBoleto, formatarCodigo } from '@/lib/financeiro/boleto-puro'
import { FORMAS, ROTULO_FORMA } from '@/lib/financeiro/contas-pagar-puro'
import { campo, dataBR, rotulo } from './comum'
import { textoValor } from '@/lib/financeiro/funcionarios-puro'
import type { OpcaoConta } from './ContasPagarUI'

/** Copia o texto com um clique (código de barras, linha digitável, chave Pix). */
export function CopiarTexto({ texto, rotuloBotao = 'Copiar' }: { texto: string; rotuloBotao?: string }) {
  const [copiado, setCopiado] = useState(false)
  return (
    <button type="button" className="inline-flex items-center gap-1 text-[13px] font-medium text-brand hover:underline" onClick={async () => {
      try {
        await navigator.clipboard.writeText(texto)
        setCopiado(true); toast.success('Copiado')
        setTimeout(() => setCopiado(false), 1800)
      } catch { toast.error('Não foi possível copiar: selecione o texto e copie à mão.') }
    }}><Copy className="size-3.5" aria-hidden />{copiado ? 'Copiado' : rotuloBotao}</button>
  )
}

/** Mostra o que o código de barras/linha digitável diz (banco, valor, vencimento) e se o dígito confere. */
export function LeituraBoleto({ codigo, hoje }: { codigo: string; hoje: string }) {
  if (!codigo.trim()) return null
  const r = analisarBoleto(codigo, hoje)
  if (!r.ok) return <p className="text-err">{r.erro}</p>
  return (
    <p className="text-text-muted">
      Código confere ({r.tipo === 'convenio' ? 'convênio' : `banco ${r.banco}`}).
      {r.valor != null ? ` Valor no boleto: ${textoValor(r.valor)}.` : ' Sem valor no código.'}
      {r.vencimento ? ` Vencimento no código: ${dataBR(r.vencimento)}.` : ''}
    </p>
  )
}

/** Aba Detalhes da ficha: banco que paga, forma, código de barras e Pix. */
export function FormDadosPagamento({ tituloId, contas, hoje, inicial, podeEditar }: {
  tituloId: number; contas: OpcaoConta[]; hoje: string; podeEditar: boolean
  inicial: { contaPrevistaId: number | null; formaPrevista: string | null; codigoBarras: string | null; pixChave: string | null }
}) {
  const router = useRouter()
  const [conta, setConta] = useState(inicial.contaPrevistaId ? String(inicial.contaPrevistaId) : '')
  const [forma, setForma] = useState(inicial.formaPrevista ?? '')
  const [codigo, setCodigo] = useState(inicial.codigoBarras ? formatarCodigo(inicial.codigoBarras) : '')
  const [pix, setPix] = useState(inicial.pixChave ?? '')
  const [pend, start] = useTransition()
  const salvar = () => start(async () => {
    const r = await salvarDadosPagamentoTitulo({ tituloId, contaPrevistaId: conta ? Number(conta) : null, formaPrevista: forma || null, codigoBarras: codigo, pixChave: pix })
    if ('error' in r) { toast.error(r.error); return }
    toast.success(r.mudou ? 'Dados de pagamento salvos' : 'Nada mudou')
    router.refresh()
  })
  const digitos = codigo.replace(/\D/g, '')
  return (
    <div className="space-y-3 text-[13px]">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className={rotulo}><span>Banco que paga</span>
          <select className={campo} value={conta} onChange={(e) => setConta(e.target.value)} disabled={!podeEditar}>
            <option value="">— não definido —</option>{contas.map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}
          </select>
        </label>
        <label className={rotulo}><span>Forma</span>
          <select className={campo} value={forma} onChange={(e) => setForma(e.target.value)} disabled={!podeEditar}>
            <option value="">—</option>{FORMAS.map((f) => <option key={f} value={f}>{ROTULO_FORMA[f]}</option>)}
          </select>
        </label>
      </div>
      <label className={rotulo}><span>Código de barras ou linha digitável</span>
        <textarea className={campo} rows={2} value={codigo} onChange={(e) => setCodigo(e.target.value)} disabled={!podeEditar} placeholder="Cole aqui (44, 47 ou 48 dígitos)" />
      </label>
      <LeituraBoleto codigo={codigo} hoje={hoje} />
      <label className={rotulo}><span>Chave Pix</span><input className={campo} value={pix} onChange={(e) => setPix(e.target.value)} maxLength={140} disabled={!podeEditar} /></label>
      <div className="flex flex-wrap items-center gap-4">
        {podeEditar && <button type="button" className={btnClass('primary')} disabled={pend} onClick={salvar}>{pend && <Spinner />}Salvar</button>}
        {digitos && <CopiarTexto texto={digitos} rotuloBotao="Copiar código" />}
        {pix.trim() && <CopiarTexto texto={pix.trim()} rotuloBotao="Copiar Pix" />}
      </div>
    </div>
  )
}

/** Banco padrão da loja: contas novas já nascem com ele. */
export function BancoPadrao({ contas, atual }: { contas: OpcaoConta[]; atual: number | null }) {
  const router = useRouter()
  const [v, setV] = useState(atual ? String(atual) : '')
  const [pend, start] = useTransition()
  return (
    <label className="flex flex-wrap items-center gap-2 text-[13px]">
      <span className="text-text-muted">Banco padrão das contas novas</span>
      <select className={`${campo} w-auto`} value={v} disabled={pend} onChange={(e) => {
        const novo = e.target.value
        setV(novo)
        start(async () => {
          const r = await salvarContaPadraoFinanceiro(novo ? Number(novo) : null)
          if ('error' in r) { toast.error(r.error); setV(atual ? String(atual) : ''); return }
          toast.success('Banco padrão salvo'); router.refresh()
        })
      }}>
        <option value="">— nenhum —</option>{contas.map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}
      </select>
    </label>
  )
}
