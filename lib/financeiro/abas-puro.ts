// Abas fixas do novo Finanças (layout de /financeiro). Regra pura: sem imports, roda no node --test.
// As telas antigas não somem: cada URL antiga pertence a uma aba (`rotas`), que fica marcada quando ela está aberta.
// Os nomes de permissão repetem os de PERM (lib/financeiro/dados.ts); abas-puro.test.ts confere todos contra o catálogo.

export type AbaFinanceiro = {
  id: 'hoje' | 'pagar' | 'funcionarios' | 'receber' | 'bancos' | 'relatorios' | 'cadastros'
  rotulo: string
  href: string
  /** A aba aparece se o usuário tiver ao menos UMA delas (Admin/AdminLoja passam sempre). */
  permissoes: readonly string[]
  /** Rotas que pertencem à aba (a própria e as telas antigas que viraram parte dela). */
  rotas: readonly string[]
  /** Engrenagem no fim da barra, em vez de aba comum. */
  engrenagem?: boolean
}

const P = {
  pagar: 'Financeiro - Contas a pagar',
  contasCorrentes: 'Financeiro - Contas correntes',
  lancamentos: 'Financeiro - Lancamentos e transferencias',
  categorias: 'Financeiro - Categorias',
  recorrentes: 'Financeiro - Contas recorrentes',
  aprovar: 'Financeiro - Aprovar pagamento',
  aprovarAlto: 'Financeiro - Aprovar pagamento alto valor',
  configurarAprovacao: 'Financeiro - Configurar aprovacao',
  receber: 'Financeiro - Contas a receber',
  decidirNotaDesfeita: 'Financeiro - Decidir nota desfeita',
  funcionarios: 'Financeiro - Funcionarios',
} as const

export const ABAS_FINANCEIRO: readonly AbaFinanceiro[] = [
  // Hoje usa Contas a pagar; Funcionários tem a permissão própria (migration 486).
  { id: 'hoje', rotulo: 'Hoje', href: '/financeiro', permissoes: [P.pagar], rotas: ['/financeiro'] },
  { id: 'pagar', rotulo: 'Contas a pagar', href: '/financeiro/contas-pagar', permissoes: [P.pagar],
    rotas: ['/financeiro/contas-pagar', '/financeiro/notas-sem-conta', '/financeiro/notas-desfeitas'] },
  { id: 'funcionarios', rotulo: 'Funcionários', href: '/financeiro/funcionarios', permissoes: [P.funcionarios], rotas: ['/financeiro/funcionarios'] },
  { id: 'receber', rotulo: 'Contas a receber', href: '/financeiro/contas-receber', permissoes: [P.receber], rotas: ['/financeiro/contas-receber'] },
  { id: 'bancos', rotulo: 'Bancos', href: '/financeiro/bancos', permissoes: [P.contasCorrentes, P.lancamentos],
    rotas: ['/financeiro/bancos', '/financeiro/contas-correntes', '/financeiro/extrato', '/financeiro/lancamentos'] },
  { id: 'relatorios', rotulo: 'Relatórios', href: '/financeiro/relatorios', permissoes: [P.contasCorrentes],
    rotas: ['/financeiro/relatorios', '/financeiro/fluxo-caixa', '/financeiro/dre'] },
  { id: 'cadastros', rotulo: 'Cadastros', href: '/financeiro/cadastros', engrenagem: true,
    permissoes: [P.categorias, P.recorrentes, P.receber, P.aprovar, P.aprovarAlto, P.configurarAprovacao],
    rotas: ['/financeiro/cadastros', '/financeiro/categorias', '/financeiro/familias', '/financeiro/formas-recebimento', '/financeiro/recorrentes', '/financeiro/aprovacoes'] },
]

/** Todas as permissões citadas pelas abas (sem repetir): o layout consulta cada uma uma vez. */
export const PERMISSOES_DAS_ABAS: readonly string[] = [...new Set(ABAS_FINANCEIRO.flatMap((a) => a.permissoes))]

/** Abas que o usuário pode ver, dado o conjunto de permissões que ele tem (de PERMISSOES_DAS_ABAS). */
export function abasVisiveis(tem: ReadonlySet<string>): AbaFinanceiro[] {
  return ABAS_FINANCEIRO.filter((a) => a.permissoes.some((p) => tem.has(p)))
}

/** Aba dona do caminho aberto: a rota mais específica que casa (/financeiro só casa exato, senão engoliria todas). */
export function abaAtiva(pathname: string): AbaFinanceiro['id'] | null {
  const caminho = pathname.split('?')[0].replace(/\/+$/, '') || '/'
  let melhor: { id: AbaFinanceiro['id']; tam: number } | null = null
  for (const a of ABAS_FINANCEIRO) {
    for (const r of a.rotas) {
      const casa = r === '/financeiro' ? caminho === r : caminho === r || caminho.startsWith(r + '/')
      if (casa && (melhor == null || r.length > melhor.tam)) melhor = { id: a.id, tam: r.length }
    }
  }
  return melhor?.id ?? null
}
