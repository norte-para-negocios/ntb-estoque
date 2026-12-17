import { rpcTodos } from '@/lib/supabase/rpc-todos'
import { getProfile, getPermissoesNomes, getAtorGestao } from '@/lib/auth'
import { modoDaLoja } from '@/lib/estoque/ledger'
import { resumoValidade } from '@/lib/estoque/lotes'
import { createClient, createServiceClient } from '@/lib/supabase/server'
import { hojeBahiaISO } from '@/lib/data-bahia'
import { NAO_CANCELADA_OR } from '@/lib/nf-status'
import Link from 'next/link'
import {
  Package,
  ClipboardList,
  ArrowLeftRight,
  FileText,
  TrendingUp,
  CalendarClock,
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  type LucideIcon,
} from 'lucide-react'
import { EmptyState } from '@/components/ui-kit/EmptyState'
import { SyncButton } from '@/components/SyncButton'
import { CountUp } from '@/components/ui-kit/CountUp'
import { formatarNomeProduto } from '@/lib/formatar-nome'
import { TEXTO_CLASSE, type CorToken } from '@/lib/status-cor'
import { limiteJanelaQuente, contarOrdensProducaoAntigas, complementarOrdensProducao } from '@/lib/historico-contabo'
import { PainelGerencial, carregarPainelGerencial } from '@/components/home/PainelGerencial'
import { ehDesenvolvedor, financasNovoDaLoja } from '@/lib/recursos-dev'

export default async function HomePage() {
  const profile = await getProfile()

  if (!profile.current_loja_id) {
    return (
      <EmptyState
        icon={Package}
        title="Selecione uma loja"
        hint="Escolha uma loja no menu lateral para ver o painel."
      />
    )
  }

  const lojaId = profile.current_loja_id
  const supabase = await createClient()
  const isAdmin = profile.perfil === 'Admin'

  // Fase 12 (velocidade): papel, permissões, vínculo, modo de estoque e "é desenvolvedor" em paralelo (antes, em série).
  const [ator, perms, vinculoRes, homeProprio, dev, financasNovo] = await Promise.all([
    getAtorGestao(),
    getPermissoesNomes(lojaId),
    isAdmin
      ? Promise.resolve(null)
      : supabase.from('loja_user').select('id').eq('loja_id', lojaId).eq('user_id', profile.id).maybeSingle(),
    modoDaLoja(Number(lojaId)).then((m) => m === 'proprio'),
    ehDesenvolvedor(),
    financasNovoDaLoja(Number(lojaId)), // Novo Finanças: false se a coluna ainda não existe (loja sem a flag = tudo como antes)
  ])
  const pode = (nome: string) => perms.has('*') || perms.has(nome)

  if (!isAdmin) {
    const vinculo = vinculoRes?.data
    if (!vinculo) {
      return (
        <EmptyState
          icon={Package}
          title="Selecione uma loja válida"
          hint="Você não tem acesso à loja atual. Escolha uma loja no menu lateral."
        />
      )
    }
  }

  // Datas ancoradas em HOJE (America/Bahia) + offset, com aritmética UTC.
  function localISO(offsetDias: number): string {
    const d = new Date(`${hojeBahiaISO()}T00:00:00Z`)
    d.setUTCDate(d.getUTCDate() + offsetDias)
    return d.toISOString().slice(0, 10)
  }
  const trintaDias = localISO(-30)
  const hojeLocal = localISO(0)
  const ontemLocal = localISO(-1)
  const seteDias = localISO(7)
  const primeiroDiaMesISO = `${hojeLocal.slice(0, 7)}-01`
  const desde24h = new Date(Date.now() - 24 * 3600000).toISOString()
  const head = { count: 'exact' as const, head: true }
  // Achado real (2026-07-30): count('exact') em ordens_producao sozinho leva
  // ~1.9s (74 mil linhas na janela quente de 90 dias) -- bem mais caro que as
  // outras contagens da mesma tela. 'estimated' e hibrido no PostgREST: so
  // cai pra estatistica do planner (pg_class.reltuples) quando a contagem
  // exata passaria do limite de linhas (max-rows, default 1000 no Supabase)
  // -- aqui, bem acima do limite, cai pro estimado e fica quase instantaneo.
  // Troca deliberada: o numero deixa de ser exato ao segundo, pode ficar
  // levemente desatualizado ate o proximo ANALYZE/autovacuum -- aceitavel
  // pra um card de exibicao que nao alimenta paginacao nem logica critica.
  const headEstimado = { count: 'estimated' as const, head: true }
  const SALDO_OR = 'quantidade.gt.0,and(quantidade.is.null,identificacao_n_qtde.gt.0)'

  // Fase 12: o que não depende das contagens começa junto com elas (validade por lote da loja própria, alertas do
  // menu novo, painel gerencial). Mesmas consultas e regras de antes, só sem esperar uma pela outra.
  const validadePromise = homeProprio && pode('Validade') ? resumoValidade(Number(lojaId), hojeBahiaISO()) : null
  // Novo Finanças (loja com a flag): o alerta de contas a pagar sai do só-dev e vale para quem tem "Financeiro - Contas a pagar". As tabelas fin_* não são
  // legíveis pelo cliente do usuário: a contagem sai do servidor (service role) e é SÓ contagem, nunca valor (salário não aparece). Sem a flag: igual a antes.
  const contasFinancas = homeProprio && financasNovo && (dev || pode('Financeiro - Contas a pagar'))
  const contasFinancasPromise = contasFinancas
    ? Promise.resolve(createServiceClient().from('fin_titulos_pagar').select('id', head).eq('loja_id', lojaId).in('status', ['aberto', 'parcial']).lte('data_vencimento', hojeLocal))
    : null
  const devPromise = homeProprio && dev
    ? Promise.all([
        supabase.from('fin_titulos_pagar').select('id', head).eq('loja_id', lojaId).in('status', ['aberto', 'parcial']).lte('data_vencimento', hojeLocal),
        supabase.from('ordens_producao').select('id', head).eq('loja_id', lojaId).eq('concluida', false).lte('identificacao_d_dt_previsao', hojeLocal),
        supabase.from('pedidos_compra').select('id', head).eq('loja_id', lojaId).eq('etapa', 'aguardando_aprovacao'),
        supabase.from('requisicoes_compra').select('id', head).eq('loja_id', lojaId).eq('etapa', 'aberta'),
      ])
    : null
  const painelPromise = ator.podeGerir ? carregarPainelGerencial(lojaId) : null
  // Promessa que só é lida mais abaixo: evita "unhandled rejection" se falhar antes (o await de baixo ainda lança).
  validadePromise?.catch(() => {})
  devPromise?.catch(() => {})
  contasFinancasPromise?.catch(() => {})
  painelPromise?.catch(() => {})

  // Phase 1: todas as contagens + data mais recente de posicao (para valor do estoque)
  const [produtos, nfs, ops, invAbertos, vencendo, errosSync, loja, nfPendentes, reporRes, transfAbertas, maxPosRes, opsPendentesRetry] =
    await Promise.all([
      supabase.from('produtos').select('id', head).eq('loja_id', lojaId),
      supabase.from('notas_fiscais').select('id', head).eq('loja_id', lojaId).gte('d_emissao_nfe', trintaDias).is('deleted_at', null),
      supabase.from('ordens_producao').select('id', headEstimado).eq('loja_id', lojaId),
      supabase.from('inventarios').select('id', head).eq('loja_id', lojaId).neq('status', 'Finalizado'),
      // SALDO_OR (não só `quantidade.gt.0`): `quantidade` é a etiqueta setada
      // manualmente e fica NULL na maioria das OPs -- o saldo real cai em
      // `identificacao_n_qtde` (planejado no Omie) quando não há etiqueta.
      // Achado real (auditoria de relatórios, 2026-07-26): mesmo bug já
      // corrigido em /validade e lib/resumo-dia.ts, deixado pra trás aqui --
      // loja 4 mostrava 0 produtos vencendo quando o real era 6.
      supabase.from('ordens_producao').select('id', head).eq('loja_id', lojaId).not('validade', 'is', null).gte('validade', hojeLocal).lte('validade', seteDias).or(SALDO_OR),
      supabase.from('integration_attempts').select('id', head).eq('loja_id', lojaId).eq('error', true).gte('created_at', desde24h),
      supabase.from('lojas').select('produto_ultima_atualizacao').eq('id', lojaId).single(),
      // Item #16: mesma logica de "NF travada" ja usada no painel de acao
      // gerencial (lib/resumo-dia.ts, carregarPainelAcao) -- mes atual, etapa
      // != concluida (60), nao cancelada, ate ontem (hoje ainda esta em
      // processamento natural). Antes, a home nao tinha esse alerta -- so o
      // /resumo (gerencial) tinha.
      supabase
        .from('notas_fiscais')
        .select('id', head)
        .eq('loja_id', lojaId)
        .is('deleted_at', null)
        .neq('c_etapa', '60')
        .or(NAO_CANCELADA_OR)
        .gte('d_emissao_nfe', primeiroDiaMesISO)
        .lte('d_emissao_nfe', ontemLocal),
      // paginado (migration 183): a lista de repor passa de 1.000 em loja grande
      rpcTodos<number>(supabase, 'produtos_repor', { p_loja_id: lojaId }).then((data) => ({ data })),
      supabase.from('transferencias').select('id', head).eq('loja_id', lojaId).neq('status', 'Concluido'),
      supabase.from('posicao_estoques').select('data_posicao').eq('loja_id', lojaId).order('data_posicao', { ascending: false }).limit(1).maybeSingle(),
      // Pendentes de reenvio: falhou ao concluir (erro generico ou Sem CMC) e ainda
      // nao concluiu. Usa o indice parcial idx_op_retry_pendente.
      supabase.from('ordens_producao').select('id', head).eq('loja_id', lojaId).eq('concluida', false).not('conclusao_status', 'is', null),
    ])

  const codigosRepor = (reporRes.data ?? []) as number[]
  const qtdRepor = codigosRepor.length
  const maxDate = (maxPosRes.data as { data_posicao: string } | null)?.data_posicao ?? null

  // Card "Ordens de producao" (ops.count, ja calculado no Promise.all acima) nao
  // tem filtro de data (conta todas as recentes, pos-poda). Completa com a parte
  // antiga do Contabo via contagem real (count=true, sem LIMIT) pra nao truncar
  // o numero -- disjunta do que o Supabase ja tem, sem duplicar.
  //
  // Estoque JA vencido (validade < hoje, ainda com saldo) -- mesma logica da tela
  // /validade ("Vencidos"), so que aqui e so a contagem pro alerta. Sem limite
  // inferior de data, entao busca as linhas (nao head:true) e mescla com o Contabo
  // por id pra nao contar em dobro o que ainda esta nos dois lugares antes da poda.
  //
  // Paraleliza contarOrdensProducaoAntigas com a query de vencidas -- as
  // duas nao dependem uma da outra (so complementarOrdensProducao depende
  // do resultado de vencidasQuentesRaw). Achado real (2026-07-30): rodavam
  // em sequencia sem necessidade, cada uma custando uma rodada inteira de
  // rede ate Supabase/Contabo.
  // Fase 12: "vencidos" (OPs com validade) só alimenta o alerta da loja Omie; na loja própria o alerta vem dos lotes
  // (resumoValidade) e essa leitura (com a ida ao Contabo) não aparecia na tela. Agora só roda na loja Omie, e em
  // paralelo com a lista de repor (Phase 2), que não depende dela.
  const vencidosPromise = homeProprio
    ? Promise.resolve(0)
    : supabase
        .from('ordens_producao')
        .select('id, identificacao_n_cod_op, identificacao_n_cod_produto, quantidade, identificacao_n_qtde')
        .eq('loja_id', lojaId)
        .not('validade', 'is', null)
        .or(SALDO_OR)
        .lt('validade', hojeLocal)
        .then(({ data: vencidasQuentesRaw }) => complementarOrdensProducao(vencidasQuentesRaw ?? [], {
          lojaId,
          validadeInicio: '0001-01-01',
          validadeFinal: localISO(-1),
        }))
        .then((vencidasCompletas) => vencidasCompletas.filter((o) => {
          const temSaldo = Number(o.quantidade ?? 0) > 0 || (o.quantidade == null && Number(o.identificacao_n_qtde ?? 0) > 0)
          return temSaldo
        }).length)

  // Phase 2: produtos a repor + saldo/mínimo para a lista
  const [opsAntigasCount, qtdVencidos, prodsReporRes, posReporRes] = await Promise.all([
    contarOrdensProducaoAntigas({ lojaId, dataFinal: limiteJanelaQuente() }),
    vencidosPromise,
    qtdRepor
      ? supabase.from('produtos').select('codigo_produto, codigo, descricao').eq('loja_id', lojaId).in('codigo_produto', codigosRepor.slice(0, 8)).order('descricao')
      : (Promise.resolve({ data: [] }) as Promise<{ data: { codigo_produto: number; codigo: string; descricao: string }[] }>),
    maxDate && qtdRepor
      ? supabase.from('posicao_estoques').select('n_cod_prod, n_saldo, estoque_minimo').eq('loja_id', lojaId).eq('data_posicao', maxDate).in('n_cod_prod', codigosRepor.slice(0, 8))
      : (Promise.resolve({ data: [] }) as Promise<{ data: { n_cod_prod: number; n_saldo: number; estoque_minimo: number | null }[] }>),
  ])

  const opsTotalCount = (ops.count ?? 0) + opsAntigasCount
  const prodsRepor = prodsReporRes.data ?? []

  // A.3.4: mapa de saldo/mínimo por produto (acumula locais)
  const saldoMap = new Map<number, { saldo: number; minimo: number }>()
  for (const r of posReporRes.data ?? []) {
    const cod = Number(r.n_cod_prod)
    const e = saldoMap.get(cod) ?? { saldo: 0, minimo: 0 }
    e.saldo += Number(r.n_saldo) || 0
    e.minimo += Number(r.estoque_minimo) || 0
    saldoMap.set(cod, e)
  }

  // A.3.3: último sync - data+hora completa + aviso se >24h
  const syncTs = loja.data?.produto_ultima_atualizacao ? new Date(loja.data.produto_ultima_atualizacao) : null
  const ultimaSync = syncTs
    ? syncTs.toLocaleString('pt-BR', { timeZone: 'America/Bahia', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
    : 'nunca'
  const syncAtraso = !syncTs || Date.now() - syncTs.getTime() > 24 * 3600 * 1000

  const lojaNome = profile.loja?.nome_fantasia || profile.loja?.nome || ''

  type Alerta = {
    icon: LucideIcon
    token: CorToken
    texto: string
    href: string
    action?: { endpoint: string; label: string }
  }
  const alertas: Alerta[] = []
  if ((opsPendentesRetry.count ?? 0) > 0 && pode('Ordens de Producao - Concluir'))
    alertas.push({
      icon: AlertTriangle,
      token: 'err',
      texto: `${opsPendentesRetry.count} ordem(ns) de produção com falha ao concluir no Omie`,
      href: '/ordem-producao',
      action: { endpoint: '/api/sync/retry-op-conclusao', label: 'Reenviar pendentes' },
    })
  if (qtdRepor > 0 && pode('Produtos'))
    alertas.push({ icon: AlertTriangle, token: 'err', texto: `${qtdRepor} produto(s) abaixo do mínimo para repor`, href: '/produto?vista=compras&repor=1' })
  if ((errosSync.count ?? 0) > 0 && isAdmin)
    alertas.push({ icon: AlertTriangle, token: 'err', texto: `${errosSync.count} erro(s) de sincronização nas últimas 24h`, href: '/sync-status' })
  if (syncAtraso && isAdmin && !homeProprio)
    alertas.push({ icon: TrendingUp, token: 'warn', texto: 'Sincronização com Omie atrasada (mais de 24h)', href: '/sync-status' })
  if (homeProprio && pode('Validade')) {
    // Estoque próprio: validade por lote (migration 145), com o prazo de alerta da loja.
    const rv = await validadePromise!
    if (rv.vencidos > 0)
      alertas.push({ icon: CalendarClock, token: 'err', texto: `${rv.vencidos} lote(s) vencido(s) ainda em estoque`, href: '/validade?modo=vencidos' })
    if (rv.vencendo > 0)
      alertas.push({ icon: CalendarClock, token: 'warn', texto: `${rv.vencendo} lote(s) vencem nos próximos ${rv.alertaDias} dias`, href: `/validade?dias=${rv.alertaDias}` })
  } else {
    if (qtdVencidos > 0 && pode('Validade'))
      alertas.push({ icon: CalendarClock, token: 'err', texto: `${qtdVencidos} produto(s) já vencido(s) ainda em estoque`, href: '/validade?modo=vencidos' })
    if ((vencendo.count ?? 0) > 0 && pode('Validade'))
      alertas.push({ icon: CalendarClock, token: 'warn', texto: `${vencendo.count} produto(s) vencem nos próximos 7 dias`, href: '/validade' })
  }
  if ((invAbertos.count ?? 0) > 0 && pode('Inventarios - Ver'))
    alertas.push({ icon: ClipboardList, token: 'brand', texto: `${invAbertos.count} inventário(s) em contagem aguardando finalização`, href: '/inventario' })
  if ((transfAbertas.count ?? 0) > 0 && pode('Transferencias - Ver'))
    alertas.push({ icon: ArrowLeftRight, token: 'brand', texto: `${transfAbertas.count} transferência(s) em aberto`, href: '/transferencia' })
  if ((nfPendentes.count ?? 0) > 0 && pode('Notas Fiscais'))
    alertas.push({ icon: FileText, token: 'warn', texto: `${nfPendentes.count} nota(s) fiscal(is) pendente(s) este mês`, href: '/nota-fiscal?status=P' })

  // Menu novo (só desenvolvedores, loja de estoque próprio): o que os módulos de compras, produção e finanças
  // já calculam e o painel não mostrava. Tabela que ainda não existe (migration não aplicada) só não gera alerta.
  if (contasFinancasPromise) {
    const r = await contasFinancasPromise
    const qtd = r.error ? 0 : r.count ?? 0
    if (qtd > 0)
      alertas.push({ icon: CalendarClock, token: 'warn', texto: `${qtd} conta(s) a pagar vencem hoje ou estão atrasadas`, href: '/financeiro' })
  }
  if (devPromise) {
    const [contasHoje, opsHoje, pedidosAprovar, requisicoesAprovar] = await devPromise
    const n = (r: { count: number | null; error: unknown }) => (r.error ? 0 : r.count ?? 0)
    if (n(contasHoje) > 0 && !contasFinancas)
      alertas.push({ icon: CalendarClock, token: 'warn', texto: `${n(contasHoje)} conta(s) a pagar vencem hoje ou estão atrasadas`, href: `/financeiro/contas-pagar?situacao=em_aberto&ate=${hojeLocal}` })
    if (n(opsHoje) > 0 && pode('Ordens de Producao'))
      alertas.push({ icon: ClipboardList, token: 'brand', texto: `${n(opsHoje)} ordem(ns) de produção de hoje ou atrasadas para concluir`, href: `/ordem-producao?op_concluido=N&data_inicio=&data_final=${hojeLocal}` })
    const aprovar = n(pedidosAprovar) + n(requisicoesAprovar)
    if (aprovar > 0)
      alertas.push({ icon: FileText, token: 'brand', texto: `${aprovar} pedido(s) ou requisição(ões) de compra esperando aprovação`, href: '/tarefas-compras' })
  }

  const secundarios = [
    { label: 'Notas fiscais', value: nfs.count ?? 0, hint: '30 dias', href: '/nota-fiscal', perm: 'Notas Fiscais' },
    { label: 'Ordens de produção', value: opsTotalCount, hint: 'total', href: '/ordem-producao', perm: 'Ordens de Producao' },
    { label: 'Inventários', value: invAbertos.count ?? 0, hint: 'abertos', href: '/inventario', perm: 'Inventarios - Ver' },
  ].filter((k) => pode(k.perm))

  // Desenvolvedores: "Novo …" já abre o formulário da lista (?criar=1, useCriarDaCentral); os demais seguem na lista.
  const criarDireto = dev ? '?criar=1' : ''
  const atalhos = [
    { label: 'Novo inventário', desc: 'Contagem de estoque', href: `/inventario${criarDireto}`, icon: ClipboardList, perm: 'Inventarios - Criar' },
    { label: 'Nova transferência', desc: 'Entre locais', href: `/transferencia${criarDireto}`, icon: ArrowLeftRight, perm: 'Transferencias - Criar' },
    { label: 'Etiquetas de NF', desc: 'Imprimir', href: '/nota-fiscal', icon: FileText, perm: 'Notas Fiscais' },
  ].filter((a) => pode(a.perm))

  const painelDados = painelPromise ? await painelPromise : null

  const fmtQtd = (n: number) =>
    n.toLocaleString('pt-BR', { minimumFractionDigits: 0, maximumFractionDigits: 2 })

  return (
    <div className="space-y-8">
      {/* Hero: cartão da marca (mesma superfície azul do menu lateral) */}
      <section className="sidebar-blue relative overflow-hidden rounded-[22px] p-7 shadow-[var(--shadow-sm)] lg:p-9">
        <div className="relative">
          <div className="flex items-center gap-2 text-[13px] font-semibold text-text-muted">
            <span className="inline-block size-2 rounded-full bg-white/80" />
            {lojaNome}
          </div>
          <div className="mt-6 flex items-end justify-between gap-6 flex-wrap">
            <div>
              <p className="mb-2 text-[13px] text-text-muted">Produtos em estoque</p>
              <div className="num text-[4.5rem] leading-[0.85] font-bold tracking-[-0.03em] text-white">
                <CountUp value={produtos.count ?? 0} duration={750} />
              </div>
            </div>
            {/* A.3.3: selo de sync com data+hora e aviso se atrasado. Loja de estoque próprio não sincroniza com o Omie: sem selo. */}
            {!homeProprio && <div className="flex flex-col items-end gap-1">
              <div className="flex items-center gap-2 text-[13px] font-medium text-white">
                <span className={`size-2 shrink-0 rounded-full ${syncAtraso ? 'bg-[#ffb340]' : 'bg-white/80'}`} />
                <span className="num">sync {ultimaSync}</span>
              </div>
              {syncAtraso && (
                <span className="text-[12px] text-text-muted">atrasado (+24h)</span>
              )}
            </div>}
          </div>
        </div>
      </section>

      {/* Precisa de atenção */}
      <section>
        <h2 className="mb-3 text-[20px] font-bold tracking-[-0.01em] text-text">Precisa de atenção</h2>
        {alertas.length ? (
          <div className="overflow-clip rounded-[var(--r-lg)] bg-surface shadow-[var(--shadow-sm)] divide-y divide-border/60">
            {alertas.map((a, i) => (
              <div key={i} className="group flex items-center gap-3 px-4 py-3 max-sm:min-h-[52px]">
                <Link href={a.href} className="flex min-w-0 flex-1 items-center gap-3 u-press">
                  <a.icon className={`size-[18px] shrink-0 ${TEXTO_CLASSE[a.token]}`} strokeWidth={2} />
                  <span className="min-w-0 flex-1 text-[15px] text-text">{a.texto}</span>
                  {!a.action && (
                    <ChevronRight className="size-4 shrink-0 text-text-muted/50 u-motion group-hover:text-text-muted group-hover:translate-x-0.5" />
                  )}
                </Link>
                {a.action && <SyncButton endpoint={a.action.endpoint} label={a.action.label} />}
              </div>
            ))}
          </div>
        ) : (
          <div className="flex items-center gap-3 rounded-[var(--r-lg)] bg-surface px-4 py-3.5 shadow-[var(--shadow-sm)]">
            <CheckCircle2 className="size-[18px] shrink-0 text-ok" strokeWidth={2} />
            <span className="text-[15px] text-text">Tudo em ordem. Nada pendente na loja.</span>
          </div>
        )}
      </section>

      {/* KPIs secundários */}
      {secundarios.length > 0 && (
        <section className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          {secundarios.map((k) => (
            <Link
              key={k.label}
              href={k.href}
              className="group rounded-[var(--r-lg)] bg-surface p-5 shadow-[var(--shadow-sm)] u-motion u-card"
            >
              <p className="text-[13px] text-text-muted">{k.label}</p>
              <div className="mt-2 flex items-baseline gap-2">
                <span className="num text-[28px] leading-none font-bold tracking-[-0.02em] text-text">
                  <CountUp value={k.value} duration={550} />
                </span>
                <span className="text-[13px] text-text-muted">{k.hint}</span>
              </div>
            </Link>
          ))}
        </section>
      )}

      {/* Atalhos */}
      {atalhos.length > 0 && (
        <section>
          <h2 className="mb-3 text-[20px] font-bold tracking-[-0.01em] text-text">Ações rápidas</h2>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {atalhos.map((a) => (
              <Link
                key={a.href}
                href={a.href}
                className="group flex items-center gap-3 rounded-[var(--r-lg)] bg-surface px-4 py-3.5 shadow-[var(--shadow-sm)] u-motion u-press u-card"
              >
                <span className="flex size-9 items-center justify-center rounded-full bg-brand-soft text-brand shrink-0">
                  <a.icon className="size-[18px]" strokeWidth={2} />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="text-[15px] font-semibold text-text">{a.label}</div>
                  <div className="truncate text-[13px] text-text-muted">{a.desc}</div>
                </div>
                <ChevronRight className="size-4 shrink-0 text-text-muted/50 u-motion group-hover:text-text-muted group-hover:translate-x-0.5" />
              </Link>
            ))}
          </div>
        </section>
      )}

      {/* A.3.4: Repor estoque com saldo e mínimo lado a lado */}
      {qtdRepor > 0 && pode('Produtos') && (
        <section>
          <div className="mb-3 flex items-baseline justify-between gap-3">
            <h2 className="text-[20px] font-bold tracking-[-0.01em] text-text">Repor estoque</h2>
            <Link href="/produto?vista=compras&repor=1" className="text-[15px] text-brand hover:underline">
              ver todos (<span className="num">{qtdRepor}</span>) →
            </Link>
          </div>
          <ul className="overflow-clip rounded-[var(--r-lg)] bg-surface shadow-[var(--shadow-sm)] divide-y divide-border/60">
            {prodsRepor.map((p) => {
              const pos = saldoMap.get(p.codigo_produto)
              return (
                <li key={p.codigo_produto} className="flex items-center gap-3 px-4 py-3">
                  <AlertTriangle className="size-4 shrink-0 text-err" strokeWidth={2} />
                  <span className="min-w-0 flex-1 truncate text-[15px] text-text">{formatarNomeProduto(p.descricao)}</span>
                  {pos && (
                    <span className="flex items-center gap-1 shrink-0 text-[13px]">
                      <span className="num text-err font-medium" title="Saldo atual">{fmtQtd(pos.saldo)}</span>
                      <span className="text-text-muted">/</span>
                      <span className="num text-text-muted" title="Estoque mínimo">{fmtQtd(pos.minimo)}</span>
                    </span>
                  )}
                  <span className="num text-[13px] text-text-muted shrink-0">{p.codigo}</span>
                </li>
              )
            })}
          </ul>
        </section>
      )}

      {/* Item #16: painel gerencial (graficos) so pra quem pode gerir --
          Operacao nunca ve valor de faturamento/compra/rejeito aqui. A secao
          "Ultimas notas fiscais" que existia antes (mostrava n_valor_nfe pra
          TODO MUNDO, inclusive Operacao -- vazamento real, achado nesta
          tarefa) saiu daqui; quem precisa dessa lista usa /nota-fiscal. */}
      {painelDados && <PainelGerencial lojaId={lojaId} dados={painelDados} />}
    </div>
  )
}
