import { NextResponse } from 'next/server'
import { assertCronAuth, getLojasAtivas } from '@/lib/omie/sync-all'
import { janelaProibida } from '@/lib/estoque/espelho-lojas'
import { conferirContasLoja, lojasComRegras } from '@/lib/omie/conferencia-contas'

export const maxDuration = 300

// Conferência diária (migration 482): confere no Omie as vendas dos últimos 3 dias (cartão/Pix na Caixinha, cartão sem
// taxa), grava a rodada e devolve à fila do roteamento o que ainda está na Caixinha. O aviso sai no sininho
// (gerar-notificacoes). Agendado 1x por dia no scripts/sync-cron.sh (08h na Bahia). Nunca de madrugada (00h–07h).
export async function GET(request: Request) {
  if (!assertCronAuth(request)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (janelaProibida(new Date())) return NextResponse.json({ pulado: 'madrugada (00h-07h na Bahia)' })
  try {
    const lojas = await lojasComRegras(await getLojasAtivas())
    const r = []
    for (const loja of lojas) r.push(await conferirContasLoja(loja))
    for (const f of r.filter((x) => !x.ok)) console.error(`conferir-contas-omie: loja ${f.loja}: ${f.erro}`)
    const todasFalharam = r.length > 0 && r.every((x) => !x.ok)
    return NextResponse.json({ lojas: r }, { status: todasFalharam ? 502 : 200 })
  } catch (e) {
    console.error('conferir-contas-omie:', e)
    return NextResponse.json({ error: 'falha na conferência' }, { status: 502 })
  }
}
