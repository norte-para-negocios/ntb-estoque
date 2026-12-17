import { NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/server'
import { assertCronAuth } from '@/lib/omie/sync-all'
import { semMigration } from '@/lib/financeiro/consultas'

export const maxDuration = 120

// Contas recorrentes (migration 370): cria as contas a pagar dos próximos N dias (configuração da loja, padrão 45) de cada
// recorrente ativa, em todas as lojas de estoque próprio (nunca a loja 4). Idempotente: cada vencimento vira uma conta uma vez
// só (conta cancelada não volta). Só o banco: não fala com Omie nem com banco. 1×/dia no scripts/sync-cron.sh.
// Também gera vale, salário líquido e 13º dos funcionários (fin_funcionarios_gerar, migration 487).
export async function GET(request: Request) {
  if (!assertCronAuth(request)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = createServiceClient()
  const { data, error } = await db.rpc('fin_recorrentes_gerar', {})
  if (error) {
    // código no ar antes da migration: nada a fazer, sem alarme diário
    if (semMigration(error)) return NextResponse.json({ ok: true, pulado: 'migration 370 não aplicada' })
    return NextResponse.json({ ok: false, erro: error.message }, { status: 502 })
  }
  const lojas = ((data as { lojas?: { loja_id: number; gerados: number; falhas: number }[] })?.lojas ?? [])
  let falhou = lojas.some((l) => l.falhas > 0)

  // Funcionários (migration 487): vale, salário líquido e 13º, na mesma rodada diária. Uma falha aqui não desfaz as recorrentes acima.
  let funcionarios: { loja_id: number; gerados: number; falhas: number; recalculados?: number }[] | { pulado: string } | { erro: string } = []
  const f = await db.rpc('fin_funcionarios_gerar', {})
  if (f.error) {
    if (semMigration(f.error)) funcionarios = { pulado: 'migration 487 não aplicada' }
    else { funcionarios = { erro: f.error.message }; falhou = true }
  } else {
    funcionarios = (f.data as { lojas?: { loja_id: number; gerados: number; falhas: number; recalculados?: number }[] })?.lojas ?? []
    if (funcionarios.some((l) => l.falhas > 0)) falhou = true
  }
  return NextResponse.json({ ok: !falhou, lojas, funcionarios }, { status: falhou ? 500 : 200 })
}
