// Notificações dentro do app (Fase G, migration 222): das contagens de uma loja para as notificações do sininho.
// Puro (sem @/): node --test lib/notificacoes/regras-puro.test.ts
// Uma notificação por tipo e loja (chave = tipo), com `nivel` = a contagem principal: a RPC notificacoes_sincronizar
// só volta a marcar como "não lida" quando o nível SOBE (melhorar não incomoda ninguém).
// `avaliados` = tipos cuja situação é conhecida: o que não se aplica ao modo da loja entra (fica resolvido) e o que teve a
// consulta falhando (null) fica de fora, para uma falha de banco não "resolver" uma notificação verdadeira.

export const TIPOS_NOTIFICACAO = [
  'validade_vencida', 'validade_proxima', 'estoque_minimo', 'nota_parada',
  'op_corrigir_omie', 'movimento_teto', 'bloqueio_omie', 'vendas_fila_erro', 'pedido_aprovacao',
  'certificado_a1', 'catalogo_vendas_erro', 'contas_pagar_vencidas', 'contas_omie_erradas', 'financas_hoje',
] as const
export type TipoNotificacao = (typeof TIPOS_NOTIFICACAO)[number]
export type Gravidade = 'err' | 'warn' | 'info'

/** Permissão necessária para VER cada tipo no sininho (Admin/AdminLoja veem tudo). */
export const PERMISSAO_DO_TIPO: Record<TipoNotificacao, string> = {
  validade_vencida: 'Validade',
  validade_proxima: 'Validade',
  estoque_minimo: 'Movimentacoes',
  nota_parada: 'Notas Fiscais',
  op_corrigir_omie: 'Ordens de Producao',
  movimento_teto: 'Movimentacoes',
  bloqueio_omie: 'Movimentacoes',
  vendas_fila_erro: 'Ordens de Producao',
  pedido_aprovacao: 'Compras - Aprovar pedidos',
  certificado_a1: 'Notas Fiscais',
  catalogo_vendas_erro: 'Produtos',
  contas_pagar_vencidas: 'Financeiro - Contas a pagar',
  contas_omie_erradas: 'Notas Fiscais',
  financas_hoje: 'Financeiro - Contas a pagar',
}

/** Fase 9 (07/11): tipos novos só aparecem para os logins de desenvolvedor até o dono liberar (regra do layout novo). */
export const TIPOS_SO_DEV: readonly TipoNotificacao[] = ['certificado_a1', 'catalogo_vendas_erro', 'contas_pagar_vencidas']

/**
 * Novo Finanças (ticket 05): dos tipos só-dev, estes saem do só-dev na loja com `lojas.financas_novo` (a permissão de cada tipo continua valendo).
 * `financas_hoje` nem entra em TIPOS_SO_DEV: só é gerado para loja com a flag. Loja sem a flag: tudo como antes (só dev vê).
 */
export const TIPOS_LIBERADOS_COM_FINANCAS: readonly TipoNotificacao[] = ['contas_pagar_vencidas']

/** O usuário pode VER este tipo no sininho, antes da checagem de permissão? */
export function tipoVisivel(tipo: TipoNotificacao, ctx: { dev: boolean; financasNovo: boolean }): boolean {
  if (!TIPOS_SO_DEV.includes(tipo)) return true
  return ctx.dev || (ctx.financasNovo && TIPOS_LIBERADOS_COM_FINANCAS.includes(tipo))
}

/** O aviso das 7h só nasce a partir das 07:00 America/Bahia (minuto do dia 420). */
export const MINUTO_AVISO_FINANCAS = 7 * 60

/** A1: avisa a partir de 30 dias; erro com 7 dias ou menos (ou vencido). */
export const DIAS_AVISO_A1 = 30

export type DadosNotificacao = {
  modo: 'omie' | 'proprio' | 'nenhum'
  hoje: string // YYYY-MM-DD (Bahia)
  validade: { vencidos: number; vencendo: number; dias: number } | null
  abaixoMinimo: number | null
  notasParadas: { quantidade: number; diasMaisAntiga: number; dias: number } | null
  opsCorrigirOmie: number | null
  movimentosTeto: number | null
  bloqueiosOmie: { quantidade: number; metodo: string | null } | null
  vendasFilaErro: number | null
  pedidosAguardando: number | null
  /** Validade do certificado A1 (YYYY-MM-DD) ou '' quando a loja não tem certificado; null = consulta falhou. */
  certificadoValidade: string | null
  catalogoErros: number | null
  /**
   * `valorVencido` NUNCA leva valor de salário (a notificação é da loja, não do usuário); `salarios` = há conta de funcionário no meio ("e salários").
   * Só loja com o novo Finanças preenche `salarios`; as demais seguem como antes (sem exclusão, sem aviso).
   */
  contasPagar: { vencidas: number; valorVencido: number; hoje: number; salarios?: boolean } | null
  /** Última conferência diária das contas no Omie (migration 482); null = sem conferência recente ou consulta falhou. */
  contasOmie: { quantidade: number; valor: number; caixinha: number; semTaxa: number; reenfileiradas: number } | null
  /** lojas.financas_novo (migration 485); só então existe o aviso das 7h. */
  financasNovo: boolean
  /** Minutos desde 00:00 em America/Bahia (0 a 1439); null = não deu para saber (o aviso do dia fica como está). */
  minutoBahia: number | null
  /** Aviso das 7h: `valor` é o que falta pagar SEM contas de funcionário; `salarios` = há conta de funcionário no bloco. null = consulta falhou. */
  financasHoje: { hoje: { quantidade: number; valor: number; salarios: boolean }; atrasadas: number; aprovar: number } | null
}

export type NotificacaoNova = {
  tipo: TipoNotificacao
  chave: string
  gravidade: Gravidade
  titulo: string
  mensagem: string
  link: string
  nivel: number
}

/** Janela das notas paradas: 45 dias para trás (nota mais velha que isso já foi resolvida por fora, ver painel de ação). */
export const JANELA_NOTAS_DIAS = 45

/** Dias de b até a (a - b); negativo = a está antes de b. */
function diasAte(a: string, b: string): number {
  return Math.round((new Date(`${a}T00:00:00Z`).getTime() - new Date(`${b}T00:00:00Z`).getTime()) / 86_400_000)
}

const plural = (n: number, um: string, varios: string) => `${n.toLocaleString('pt-BR')} ${n === 1 ? um : varios}`

function menosDias(iso: string, dias: number): string {
  const d = new Date(`${iso}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() - dias)
  return d.toISOString().slice(0, 10)
}

function aplica(tipo: TipoNotificacao, d: Pick<DadosNotificacao, 'modo' | 'financasNovo'>): boolean {
  const modo = d.modo
  switch (tipo) {
    case 'op_corrigir_omie':
    case 'movimento_teto':
    case 'bloqueio_omie':
    case 'vendas_fila_erro':
    case 'contas_omie_erradas':
      return modo === 'omie'
    case 'pedido_aprovacao':
    case 'catalogo_vendas_erro':
    case 'contas_pagar_vencidas':
      return modo === 'proprio'
    case 'financas_hoje':
      return modo === 'proprio' && d.financasNovo
    case 'certificado_a1':
      return true
    case 'nota_parada':
      return true
    default:
      return modo !== 'nenhum'
  }
}

export function montarNotificacoes(d: DadosNotificacao): { avaliados: TipoNotificacao[]; itens: NotificacaoNova[] } {
  const conhecido: Record<TipoNotificacao, boolean> = {
    validade_vencida: d.validade != null, validade_proxima: d.validade != null, estoque_minimo: d.abaixoMinimo != null,
    nota_parada: d.notasParadas != null, op_corrigir_omie: d.opsCorrigirOmie != null, movimento_teto: d.movimentosTeto != null,
    bloqueio_omie: d.bloqueiosOmie != null, vendas_fila_erro: d.vendasFilaErro != null, pedido_aprovacao: d.pedidosAguardando != null,
    certificado_a1: d.certificadoValidade != null, catalogo_vendas_erro: d.catalogoErros != null, contas_pagar_vencidas: d.contasPagar != null,
    contas_omie_erradas: d.contasOmie != null,
    financas_hoje: d.financasHoje != null && d.minutoBahia != null,
  }
  const avaliados = TIPOS_NOTIFICACAO.filter((t) => !aplica(t, d) || conhecido[t])
  const itens: NotificacaoNova[] = []
  const add = (tipo: TipoNotificacao, n: Omit<NotificacaoNova, 'tipo' | 'chave'>) => {
    if (aplica(tipo, d) && conhecido[tipo] && n.nivel > 0) itens.push({ tipo, chave: tipo, ...n })
  }

  if (d.validade) {
    add('validade_vencida', {
      gravidade: 'err', nivel: d.validade.vencidos, link: '/validade?modo=vencidos',
      titulo: `${plural(d.validade.vencidos, 'item vencido', 'itens vencidos')} em estoque`,
      mensagem: 'Dê baixa (perda) ou confira a validade antes de usar ou vender.',
    })
    add('validade_proxima', {
      gravidade: 'warn', nivel: d.validade.vencendo, link: `/validade?dias=${d.validade.dias}`,
      titulo: `${plural(d.validade.vencendo, 'item vence', 'itens vencem')} em até ${d.validade.dias} dias`,
      mensagem: 'Use primeiro o que vence antes.',
    })
  }
  if (d.abaixoMinimo != null) {
    add('estoque_minimo', {
      gravidade: 'warn', nivel: d.abaixoMinimo, link: d.modo === 'proprio' ? '/reposicao' : '/produto?vista=compras&repor=1',
      titulo: `${plural(d.abaixoMinimo, 'produto abaixo', 'produtos abaixo')} do estoque mínimo`,
      mensagem: 'Veja o que repor e quanto falta para chegar no mínimo.',
    })
  }
  if (d.notasParadas) {
    const n = d.notasParadas
    add('nota_parada', {
      gravidade: 'warn', nivel: n.quantidade,
      link: `/nota-fiscal?status=PENDENTE&ini=${menosDias(d.hoje, JANELA_NOTAS_DIAS)}&fim=${d.hoje}`,
      titulo: `${plural(n.quantidade, 'nota de entrada parada', 'notas de entrada paradas')} há ${n.dias} dias ou mais`,
      mensagem: d.modo === 'proprio'
        ? `Conferir e dar entrada no estoque. A mais antiga está parada há ${n.diasMaisAntiga} dias.`
        : `Concluir o recebimento no Omie. A mais antiga está parada há ${n.diasMaisAntiga} dias.`,
    })
  }
  add('op_corrigir_omie', {
    gravidade: 'err', nivel: d.opsCorrigirOmie ?? 0, link: '/log',
    titulo: `${plural(d.opsCorrigirOmie ?? 0, 'OP precisa', 'OPs precisam')} de correção no Omie`,
    mensagem: 'A conclusão foi recusada pelo Omie (insumo inativo, produto sem ficha...) e não será tentada de novo sozinha.',
  })
  add('movimento_teto', {
    gravidade: 'err', nivel: d.movimentosTeto ?? 0, link: '/movimentacoes',
    titulo: `${plural(d.movimentosTeto ?? 0, 'ajuste de estoque não entrou', 'ajustes de estoque não entraram')} no Omie`,
    mensagem: 'O reenvio automático desistiu depois de 30 tentativas. Confira e lance de novo pela tela se ainda fizer sentido.',
  })
  if (d.bloqueiosOmie) {
    add('bloqueio_omie', {
      gravidade: 'err', nivel: d.bloqueiosOmie.quantidade, link: '/log',
      titulo: 'O Omie bloqueou a chave da loja nas últimas 6 horas',
      mensagem: `${d.bloqueiosOmie.metodo ? `Método bloqueado: ${d.bloqueiosOmie.metodo}. ` : ''}Não insista agora: cada tentativa estende o bloqueio. Os envios automáticos retomam sozinhos.`,
    })
  }
  add('vendas_fila_erro', {
    gravidade: 'err', nivel: d.vendasFilaErro ?? 0, link: '/log',
    titulo: `${plural(d.vendasFilaErro ?? 0, 'venda do Norte Vendas não baixou', 'vendas do Norte Vendas não baixaram')} no Omie`,
    mensagem: 'Itens da fila de integração que pararam com erro nos últimos 7 dias.',
  })
  add('pedido_aprovacao', {
    gravidade: 'info', nivel: d.pedidosAguardando ?? 0, link: '/pedido-compra?etapa=aguardando_aprovacao',
    titulo: `${plural(d.pedidosAguardando ?? 0, 'pedido de compra aguardando', 'pedidos de compra aguardando')} aprovação`,
    mensagem: 'Aprove ou devolva ao comprador.',
  })

  // Certificado A1 (nota fiscal): a partir de 30 dias. `nivel` sobe conforme a data chega (volta a ficar "não lida" em 15/7 dias).
  if (d.certificadoValidade) {
    const dias = -diasAte(d.hoje, d.certificadoValidade)
    const venc = d.certificadoValidade.split('-').reverse().join('/')
    if (dias <= DIAS_AVISO_A1) {
      const nivel = dias < 0 ? 100 : dias <= 7 ? 3 : dias <= 15 ? 2 : 1
      add('certificado_a1', {
        gravidade: dias <= 7 ? 'err' : 'warn', nivel, link: '/loja',
        titulo: dias < 0 ? `Certificado digital A1 vencido em ${venc}` : dias === 0 ? 'Certificado digital A1 vence hoje'
          : `Certificado digital A1 vence em ${plural(dias, 'dia', 'dias')} (${venc})`,
        mensagem: 'Sem o certificado em dia a loja não emite nem recebe nota pela SEFAZ. Renove e envie o novo em Minha loja.',
      })
    }
  }
  if (d.catalogoErros != null) {
    add('catalogo_vendas_erro', {
      gravidade: 'err', nivel: d.catalogoErros, link: '/sync-catalogo',
      titulo: `${plural(d.catalogoErros, 'item do cadastro não chegou', 'itens do cadastro não chegaram')} ao Norte Vendas`,
      mensagem: 'O envio falhou várias vezes. Veja o motivo e corrija o cadastro (o envio tenta de novo sozinho).',
    })
  }
  if (d.contasPagar) {
    const { vencidas, valorVencido, hoje, salarios } = d.contasPagar
    const valorBrl = valorVencido.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
    // Salário nunca aparece em valor: só o total das demais contas + "e salários" (ou "salários" quando só há eles).
    const brl = !salarios ? valorBrl : valorVencido > 0 ? `${valorBrl} e salários` : 'salários'
    add('contas_pagar_vencidas', {
      gravidade: vencidas > 0 ? 'err' : 'warn', nivel: vencidas * 1000 + hoje, link: '/financeiro/contas-pagar',
      titulo: vencidas > 0 ? `${plural(vencidas, 'conta a pagar vencida', 'contas a pagar vencidas')} (${brl})`
        : `${plural(hoje, 'conta a pagar vence', 'contas a pagar vencem')} hoje`,
      mensagem: vencidas > 0 && hoje > 0 ? `E mais ${plural(hoje, 'vence', 'vencem')} hoje. Pague ou renegocie.` : vencidas > 0 ? 'Pague ou renegocie.' : 'Confira se já estão programadas.',
    })
  }
  if (d.contasOmie) {
    const c = d.contasOmie
    const brl = c.valor.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
    const partes = [c.caixinha ? `${plural(c.caixinha, 'cartão/Pix ficou', 'cartões/Pix ficaram')} na Caixinha (conta como dinheiro e aumenta o imposto)` : '',
      c.semTaxa ? `${plural(c.semTaxa, 'cartão está', 'cartões estão')} sem a taxa da maquininha` : ''].filter(Boolean)
    add('contas_omie_erradas', {
      gravidade: 'err', nivel: c.quantidade, link: '/log',
      titulo: `${plural(c.quantidade, 'venda está', 'vendas estão')} na conta errada no Omie (${brl})`,
      mensagem: `${partes.join('; ')}.${c.reenfileiradas ? ` ${plural(c.reenfileiradas, 'nota voltou', 'notas voltaram')} para a correção automática.` : ''} Conferência dos últimos 3 dias.`.slice(0, 500),
    })
  }
  // Aviso das 7h (Novo Finanças): só loja com a flag, só a partir das 07:00 da Bahia. Antes das 7h o aviso de ontem se resolve e o de hoje nasce às 7h
  // (volta como "não lido"). Sem nenhuma pendência não há aviso. O TEXTO nunca leva valor de salário (notificação é da loja, não do usuário).
  if (d.financasHoje && d.minutoBahia != null && d.minutoBahia >= MINUTO_AVISO_FINANCAS) {
    const { hoje, atrasadas, aprovar } = d.financasHoje
    const partes: string[] = []
    if (hoje.quantidade > 0) {
      const valor = hoje.valor.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
      const txt = !hoje.salarios ? valor : hoje.valor > 0 ? `${valor} e salários` : 'só salários'
      partes.push(`${plural(hoje.quantidade, 'conta', 'contas')} (${txt})`)
    }
    if (atrasadas > 0) partes.push(plural(atrasadas, 'atrasada', 'atrasadas'))
    if (aprovar > 0) partes.push(`${aprovar.toLocaleString('pt-BR')} a aprovar`)
    add('financas_hoje', {
      gravidade: atrasadas > 0 ? 'err' : hoje.quantidade > 0 ? 'warn' : 'info', nivel: hoje.quantidade + atrasadas + aprovar, link: '/financeiro',
      titulo: `Hoje: ${partes.join(', ')}`,
      mensagem: 'Abra o Hoje para ver o que pagar, o que aprovar e o saldo dos bancos.',
    })
  }
  return { avaliados, itens }
}
