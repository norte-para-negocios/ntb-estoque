import { NextResponse } from 'next/server'
import { assertCronAuth } from '@/lib/omie/sync-all'
import { processarRoteamentoPendente } from '@/lib/omie/roteamento-pendente'

export const maxDuration = 300

// Nova tentativa do roteamento dos titulos da NFC-e (cartao/Pix para a conta certa do Omie).
// Ver lib/omie/roteamento-pendente.ts e a migration 480.
export async function GET(request: Request) {
  if (!assertCronAuth(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const r = await processarRoteamentoPendente(30)
  return NextResponse.json(r, { status: 'erro' in r ? 502 : 200 })
}
