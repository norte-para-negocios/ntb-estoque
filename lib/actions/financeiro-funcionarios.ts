'use server'

import { viaDesktop } from '@/lib/offline/via-desktop'
import { guardaModulo } from '@/lib/plataforma/guarda'

import { revalidatePath } from 'next/cache'
import { getCurrentLojaId, getProfile, requirePermissao } from '@/lib/auth'
import { createServiceClient } from '@/lib/supabase/server'
import { registrarAuditoria } from '@/lib/auditoria'
import { modoDaLoja } from '@/lib/estoque/ledger'
import { exigirFinancasAcao } from '@/lib/recursos-dev'
import { PERM, semMigration } from '@/lib/financeiro/dados'
import { validarFuncionario, type EntradaFuncionario } from '@/lib/financeiro/funcionarios-puro'

// Novo Finanças, funcionários (migration 486). Escrita só por fin_funcionario_salvar (security definer, só service role).
// SALÁRIO: quem não tem 'Financeiro - Ver salarios' nunca manda salário nem valor do vale (validarFuncionario os descarta e a função
// SQL só muda o que vem) — editar o cadastro sem ver salários NÃO zera o que está gravado. Só com internet (fora da política offline).

type Erro = { error: string }
type Ctx = { lojaId: number; userId: string; nome: string; verSalarios: boolean }

async function contexto(): Promise<Ctx | Erro> {
  const lojaId = await getCurrentLojaId()
  if ((await modoDaLoja(lojaId)) !== 'proprio') return { error: 'O financeiro do Norte só existe na loja de estoque próprio.' }
  if (!(await requirePermissao(lojaId, PERM.funcionarios))) return { error: 'Sem permissão' }
  const p = await getProfile()
  return { lojaId, userId: p.id, nome: p.name, verSalarios: await requirePermissao(lojaId, PERM.verSalarios) }
}

const msgErro = (e: { message?: string; code?: string } | null | undefined) => {
  if ((e?.code === '22023' || e?.code === 'PF001') && e.message) return e.message
  if (semMigration(e)) return 'Os funcionários ainda não foram ativados nesta instalação (migration 486).'
  console.error('financeiro-funcionarios:', e?.code, e?.message)
  return 'Não foi possível concluir agora. Tente de novo; se continuar, avise o suporte.'
}

function atualizar(id?: number) {
  revalidatePath('/financeiro/funcionarios')
  if (id) revalidatePath(`/financeiro/funcionarios/${id}`)
}

export type FuncionarioInput = EntradaFuncionario & { id?: number | null; fornecedorId?: number | null }

export async function salvarFuncionario(input: FuncionarioInput): Promise<{ ok: true; id: number } | Erro> {
  const __d = viaDesktop('financeiro-funcionarios#salvarFuncionario', salvarFuncionario, [input]); if (__d) return __d as never
  const __g = await guardaModulo('financeiro-funcionarios#salvarFuncionario'); if (__g) return __g as never
  await exigirFinancasAcao()
  const ctx = await contexto()
  if ('error' in ctx) return ctx
  const v = validarFuncionario(input, ctx.verSalarios)
  if (!v.ok) return { error: v.erros[0] }
  const dados: Record<string, unknown> = { ...v.dados }
  // demissão só entra pelo "Desativar" (que pede a data); no cadastro comum não mexe
  if (!input.demissao) delete dados.demissao
  // sem "Ver salarios": nada de salário, vale nem dias de pagamento vai para o banco (o que está gravado fica; cadastro novo usa os padrões)
  if (!ctx.verSalarios) for (const k of ['salario', 'vale_tipo', 'vale_valor', 'dia_salario', 'vale_dia']) delete dados[k]
  if (!input.id && input.fornecedorId) dados.fornecedor_id = Number(input.fornecedorId)
  const { data, error } = await createServiceClient().rpc('fin_funcionario_salvar', {
    p_loja: ctx.lojaId, p_id: input.id ?? null, p_dados: dados, p_user: ctx.userId, p_user_nome: ctx.nome,
  })
  if (error) return { error: msgErro(error) }
  const r = data as { id: number; criado: boolean }
  await registrarAuditoria(r.criado ? 'criar' : 'editar', 'funcionario', r.id, v.dados.nome)
  atualizar(r.id)
  return { ok: true, id: r.id }
}

/** Desativa com a data de demissão: não gera mais vale, salário nem 13º depois dela. As contas já lançadas não mudam. */
export async function desativarFuncionario(id: number, demissao: string): Promise<{ ok: true } | Erro> {
  const __d = viaDesktop('financeiro-funcionarios#desativarFuncionario', desativarFuncionario, [id, demissao]); if (__d) return __d as never
  const __g = await guardaModulo('financeiro-funcionarios#desativarFuncionario'); if (__g) return __g as never
  await exigirFinancasAcao()
  const ctx = await contexto()
  if ('error' in ctx) return ctx
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(demissao ?? ''))) return { error: 'Informe a data da demissão.' }
  const { error } = await createServiceClient().rpc('fin_funcionario_salvar', {
    p_loja: ctx.lojaId, p_id: Number(id), p_dados: { ativo: false, demissao }, p_user: ctx.userId, p_user_nome: ctx.nome,
  })
  if (error) return { error: msgErro(error) }
  await registrarAuditoria('editar', 'funcionario', id, `desativado em ${demissao}`)
  atualizar(id)
  return { ok: true }
}

/** Volta a ativar (limpa a data de demissão). */
export async function reativarFuncionario(id: number): Promise<{ ok: true } | Erro> {
  const __d = viaDesktop('financeiro-funcionarios#reativarFuncionario', reativarFuncionario, [id]); if (__d) return __d as never
  const __g = await guardaModulo('financeiro-funcionarios#reativarFuncionario'); if (__g) return __g as never
  await exigirFinancasAcao()
  const ctx = await contexto()
  if ('error' in ctx) return ctx
  const { error } = await createServiceClient().rpc('fin_funcionario_salvar', {
    p_loja: ctx.lojaId, p_id: Number(id), p_dados: { ativo: true }, p_user: ctx.userId, p_user_nome: ctx.nome,
  })
  if (error) return { error: msgErro(error) }
  await registrarAuditoria('editar', 'funcionario', id, 'reativado')
  atualizar(id)
  return { ok: true }
}
