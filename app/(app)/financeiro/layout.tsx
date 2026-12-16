import { getCurrentLojaId, requirePermissao } from '@/lib/auth'
import { exigirFinancas } from '@/lib/recursos-dev'
import { PERMISSOES_DAS_ABAS, abasVisiveis } from '@/lib/financeiro/abas-puro'
import { AbasFinanceiro } from '@/components/financeiro/AbasFinanceiro'

// Novo Finanças: só desenvolvedores e lojas com lojas.financas_novo (migration 485; regra em lib/financeiro/liberacao-puro.ts).
// Cada página confere também loja de estoque próprio e permissão (lib/financeiro/dados.ts: acessoFinanceiro).
// As abas fixas mostram só o que o usuário pode abrir; as URLs antigas continuam funcionando e marcam a aba dona delas.
export default async function Layout({ children }: { children: React.ReactNode }) {
  await exigirFinancas()
  const lojaId = await getCurrentLojaId()
  const tem = new Set<string>()
  await Promise.all(PERMISSOES_DAS_ABAS.map(async (p) => { if (await requirePermissao(lojaId, p)) tem.add(p) }))
  const abas = abasVisiveis(tem).map(({ id, rotulo, href, engrenagem }) => ({ id, rotulo, href, engrenagem }))
  return (
    <>
      <AbasFinanceiro abas={abas} />
      {children}
    </>
  )
}
