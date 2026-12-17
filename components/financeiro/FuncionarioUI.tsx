'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { btnClass } from '@/components/ui-kit/Button'
import { Spinner } from '@/components/ui-kit/Spinner'
import { desativarFuncionario, gerarAgoraFuncionarios, lancarAvulsoFuncionario, reativarFuncionario, salvarFuncionario } from '@/lib/actions/financeiro-funcionarios'
import { AVULSO_TIPOS, PODE_DESCONTAR, ROTULO_AVULSO, type AvulsoTipo } from '@/lib/financeiro/funcionarios-gerar-puro'
import { PIX_TIPOS, ROTULO_PIX, formatarCpf } from '@/lib/financeiro/funcionarios-puro'
import type { Funcionario } from '@/lib/financeiro/funcionarios-consultas'
import { campo, chaveNova, PreviaMoeda, rotulo } from './comum'

// Cadastro de funcionário (novo Finanças, migration 486). O componente só recebe o salário se o servidor mandou: sem
// "Financeiro - Ver salarios" o campo nem existe aqui e o valor gravado nunca passa pelo navegador.

const virgula = (v: number | null | undefined) => (v == null ? '' : String(v).replace('.', ','))

export function FormFuncionario({ funcionario: f, podeVerSalarios }: { funcionario?: Funcionario; podeVerSalarios: boolean }) {
  const router = useRouter()
  const [pend, start] = useTransition()
  const [nome, setNome] = useState(f?.nome ?? '')
  const [cpf, setCpf] = useState(f?.cpf ? formatarCpf(f.cpf) : '')
  const [cargo, setCargo] = useState(f?.cargoTexto ?? '')
  const [admissao, setAdmissao] = useState(f?.admissao ?? '')
  const [salario, setSalario] = useState(virgula(f?.salario))
  const [diaSalario, setDiaSalario] = useState(String(f?.diaSalario ?? 5))
  const [valeTipo, setValeTipo] = useState<string>(f?.valeTipo ?? 'nenhum')
  const [valeValor, setValeValor] = useState(virgula(f?.valeValor))
  const [valeDia, setValeDia] = useState(String(f?.valeDia ?? 20))
  const [pixTipo, setPixTipo] = useState(f?.pixTipo ?? '')
  const [pixChave, setPixChave] = useState(f?.pixChave ?? '')
  const [banco, setBanco] = useState(f?.banco ?? '')
  const [agencia, setAgencia] = useState(f?.agencia ?? '')
  const [conta, setConta] = useState(f?.conta ?? '')
  const [titular, setTitular] = useState(f?.titular ?? '')
  const [obs, setObs] = useState(f?.observacao ?? '')

  const salvar = () => start(async () => {
    const r = await salvarFuncionario({
      id: f?.id ?? null, nome, cpf, cargoTexto: cargo, admissao, pixTipo, pixChave, banco, agencia, conta, titular, observacao: obs,
      ...(podeVerSalarios ? { salario, diaSalario, valeTipo, valeValor, valeDia } : {}),
    })
    if ('error' in r) { toast.error(r.error); return }
    toast.success(f ? 'Funcionário salvo' : 'Funcionário cadastrado')
    router.push(`/financeiro/funcionarios/${r.id}`)
    router.refresh()
  })

  return (
    <div className="space-y-5 text-[13px]">
      <section className="space-y-3 rounded-[var(--r-lg)] bg-surface p-4 u-card">
        <h2 className="text-[15px] font-semibold text-text">Dados</h2>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <label className={rotulo}><span>Nome</span><input className={campo} value={nome} onChange={(e) => setNome(e.target.value)} maxLength={120} /></label>
          <label className={rotulo}><span>CPF</span><input className={campo} inputMode="numeric" value={cpf} onChange={(e) => setCpf(e.target.value)} placeholder="000.000.000-00" /></label>
          <label className={rotulo}><span>Cargo</span><input className={campo} value={cargo} onChange={(e) => setCargo(e.target.value)} /></label>
          <label className={rotulo}><span>Admissão</span><input type="date" className={campo} value={admissao} onChange={(e) => setAdmissao(e.target.value)} /></label>
        </div>
        {!f && <p className="text-text-muted">O funcionário também entra no cadastro de fornecedores (pessoa física), para as contas a pagar dele.</p>}
      </section>

      <section className="space-y-3 rounded-[var(--r-lg)] bg-surface p-4 u-card">
        <h2 className="text-[15px] font-semibold text-text">Salário e vale</h2>
        {podeVerSalarios ? (
          <>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <label className={rotulo}><span>Salário (R$)</span><input inputMode="decimal" className={campo} value={salario} onChange={(e) => setSalario(e.target.value)} /><PreviaMoeda texto={salario} /></label>
              <label className={rotulo}><span>Paga no dia (1 a 31)</span><input inputMode="numeric" className={campo} value={diaSalario} onChange={(e) => setDiaSalario(e.target.value)} /></label>
              <label className={rotulo}><span>Vale</span>
                <select className={campo} value={valeTipo} onChange={(e) => setValeTipo(e.target.value)}>
                  <option value="nenhum">Sem vale</option><option value="valor">Valor fixo (R$)</option><option value="percentual">Porcentagem do salário (%)</option>
                </select></label>
              {valeTipo !== 'nenhum' && (
                <>
                  <label className={rotulo}><span>{valeTipo === 'percentual' ? 'Vale (% do salário)' : 'Vale (R$)'}</span>
                    <input inputMode="decimal" className={campo} value={valeValor} onChange={(e) => setValeValor(e.target.value)} />
                    {valeTipo === 'valor' && <PreviaMoeda texto={valeValor} />}</label>
                  <label className={rotulo}><span>Vale no dia (1 a 31)</span><input inputMode="numeric" className={campo} value={valeDia} onChange={(e) => setValeDia(e.target.value)} /></label>
                </>
              )}
            </div>
            <p className="text-text-muted">O salário do mês vence no dia escolhido do mês seguinte, já descontado o vale. Dia 29 a 31 em mês curto vira o último dia.</p>
          </>
        ) : (
          <p className="text-text-muted">Você não tem a permissão para ver salários, então esta parte fica escondida. O que já está gravado não muda quando você salva o cadastro.</p>
        )}
      </section>

      <section className="space-y-3 rounded-[var(--r-lg)] bg-surface p-4 u-card">
        <h2 className="text-[15px] font-semibold text-text">Banco e Pix</h2>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className={rotulo}><span>Tipo da chave Pix</span>
            <select className={campo} value={pixTipo} onChange={(e) => setPixTipo(e.target.value)}>
              <option value="">Sem Pix</option>{PIX_TIPOS.map((p) => <option key={p} value={p}>{ROTULO_PIX[p]}</option>)}
            </select></label>
          <label className={rotulo}><span>Chave Pix</span><input className={campo} value={pixChave} onChange={(e) => setPixChave(e.target.value)} /></label>
          <label className={rotulo}><span>Banco</span><input className={campo} value={banco} onChange={(e) => setBanco(e.target.value)} /></label>
          <label className={rotulo}><span>Agência</span><input className={campo} value={agencia} onChange={(e) => setAgencia(e.target.value)} /></label>
          <label className={rotulo}><span>Conta</span><input className={campo} value={conta} onChange={(e) => setConta(e.target.value)} /></label>
          <label className={rotulo}><span>Titular (se não for o funcionário)</span><input className={campo} value={titular} onChange={(e) => setTitular(e.target.value)} /></label>
        </div>
        <label className={rotulo}><span>Observação</span><textarea className={campo} rows={2} value={obs} onChange={(e) => setObs(e.target.value)} maxLength={500} /></label>
      </section>

      <button type="button" className={btnClass('primary')} disabled={pend} onClick={salvar}>{pend && <Spinner />}Salvar</button>
    </div>
  )
}

export function DesativarFuncionario({ id, ativo, hoje }: { id: number; ativo: boolean; hoje: string }) {
  const router = useRouter()
  const [pend, start] = useTransition()
  const [data, setData] = useState(hoje)
  const [aberto, setAberto] = useState(false)
  const rodar = (fn: () => ReturnType<typeof reativarFuncionario>, ok: string) => start(async () => {
    const r = await fn()
    if ('error' in r) { toast.error(r.error); return }
    toast.success(ok)
    setAberto(false)
    router.refresh()
  })
  if (!ativo) return <button type="button" className={btnClass('outline')} disabled={pend} onClick={() => rodar(() => reativarFuncionario(id), 'Funcionário reativado')}>{pend && <Spinner />}Reativar</button>
  if (!aberto) return <button type="button" className={btnClass('outline')} onClick={() => setAberto(true)}>Desativar</button>
  return (
    <span className="flex flex-wrap items-end gap-2 text-[13px]">
      <label className={rotulo}><span>Data da demissão</span><input type="date" className={campo} value={data} onChange={(e) => setData(e.target.value)} /></label>
      <button type="button" className={btnClass('primary')} disabled={pend || !data} onClick={() => rodar(() => desativarFuncionario(id, data), 'Funcionário desativado')}>{pend && <Spinner />}Confirmar demissão</button>
      <button type="button" className={btnClass('outline')} onClick={() => setAberto(false)}>Voltar</button>
    </span>
  )
}

/** "Gerar agora": cria já o vale, o salário e o 13º que vencem na janela da loja (o mesmo que o cron diário faz). */
export function GerarAgoraFuncionarios() {
  const router = useRouter()
  const [pend, start] = useTransition()
  const gerar = () => start(async () => {
    const r = await gerarAgoraFuncionarios()
    if ('error' in r) { toast.error(r.error); return }
    const partes = [`${r.gerados} ${r.gerados === 1 ? 'conta criada' : 'contas criadas'}`]
    if (r.recalculados) partes.push(`${r.recalculados} salário(s) recalculado(s)`)
    if (r.falhas) { toast.error(`${partes.join(', ')}; ${r.falhas} falha(s): veja o histórico do funcionário.`); router.refresh(); return }
    toast.success(r.gerados === 0 ? 'Nada novo para gerar: tudo já está criado.' : partes.join(', '))
    router.refresh()
  })
  return <button type="button" className={btnClass('outline')} disabled={pend} onClick={gerar}>{pend && <Spinner />}Gerar agora</button>
}

/** Lançamento avulso na ficha. Só aparece para quem vê salários (a ação confere de novo no servidor). */
export function LancamentoAvulso({ funcionarioId, hoje }: { funcionarioId: number; hoje: string }) {
  const router = useRouter()
  const [pend, start] = useTransition()
  const [tipo, setTipo] = useState<AvulsoTipo>('vale_avulso')
  const [valor, setValor] = useState('')
  const [venc, setVenc] = useState(hoje)
  const [desconta, setDesconta] = useState(true)
  const [obs, setObs] = useState('')
  const [chave, setChave] = useState(() => chaveNova('fa'))
  const podeDescontar = PODE_DESCONTAR.includes(tipo)

  const lancar = () => start(async () => {
    const r = await lancarAvulsoFuncionario({ funcionarioId, tipo, valor, vencimento: venc, desconta: podeDescontar && desconta, observacao: obs, chave })
    if ('error' in r) { toast.error(r.error); return }
    toast.success(r.duplicado ? 'Esse lançamento já estava feito' : r.recalculados ? 'Lançado; o salário em aberto foi recalculado' : 'Lançado')
    setValor(''); setObs(''); setChave(chaveNova('fa'))
    router.refresh()
  })

  return (
    <section className="space-y-3 rounded-[var(--r-lg)] bg-surface p-4 text-[13px] u-card">
      <h2 className="text-[15px] font-semibold text-text">Lançar avulso</h2>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <label className={rotulo}><span>Tipo</span>
          <select className={campo} value={tipo} onChange={(e) => { setTipo(e.target.value as AvulsoTipo); setChave(chaveNova('fa')) }}>
            {AVULSO_TIPOS.map((t) => <option key={t} value={t}>{ROTULO_AVULSO[t]}</option>)}
          </select></label>
        <label className={rotulo}><span>Valor (R$)</span><input inputMode="decimal" className={campo} value={valor} onChange={(e) => { setValor(e.target.value); setChave(chaveNova('fa')) }} /><PreviaMoeda texto={valor} /></label>
        <label className={rotulo}><span>Vencimento</span><input type="date" className={campo} value={venc} onChange={(e) => { setVenc(e.target.value); setChave(chaveNova('fa')) }} /></label>
        <label className={rotulo}><span>Observação</span><input className={campo} value={obs} maxLength={300} onChange={(e) => { setObs(e.target.value); setChave(chaveNova('fa')) }} /></label>
      </div>
      {podeDescontar && (
        <label className="flex items-center gap-2"><input type="checkbox" checked={desconta} onChange={(e) => setDesconta(e.target.checked)} />
          <span>Desconta do salário (do mês do vencimento, se o salário ainda estiver em aberto e a confirmar, o valor dele é recalculado)</span></label>
      )}
      <button type="button" className={btnClass('primary')} disabled={pend || !valor.trim() || !venc} onClick={lancar}>{pend && <Spinner />}Lançar</button>
    </section>
  )
}
