// Núcleo do estorno de item (F-07/F-10, ticket 33) com as gravações INJETADAS (portas): sem banco, roda no node --test.
// Quem grava de verdade (ledger + OP) é lib/estoque/estorno-item-proprio.ts; aqui fica só a ordem das coisas.
//
// Regras (revisão ERP, ticket 40 parte 2):
//  - Repetição do mesmo estorno roda o devolverProduto INTEIRO outra vez: toda gravação do ledger é idempotente pela chave
//    (origem, ref, produto, local, linha). Se a entrada gravou e o desfazer da produção falhou, a repetição termina o serviço.
//  - O desfazer da produção roda UMA vez por item, com a soma do plano (fora do laço por local): chave única por (ref, produto, linha).
//  - `devolvido` é atualizado a cada devolução: dois itens do mesmo código no corpo nunca devolvem o dobro do que saiu.
// @ts-expect-error: o node --test (type stripping) exige a extensão .ts; o tsc do Next não a aceita
import { planejarDevolucao, type ItemEstorno, type SaidaDoLocal } from './estorno-item-puro.ts'

export type PortasEstorno = {
  /** Entrada do produto devolvido no local (idempotente pela chave do ledger). Devolve se já existia. */
  entrada(b: { local: number; produto: number; quantidade: number; ref: string; linha: number }): Promise<{ duplicado: boolean }>
  /** O produto tem ficha técnica ativa (então a OP da venda também precisa ser desfeita na mesma quantidade)? */
  temFicha(produto: number): Promise<boolean>
  /** Desfaz a produção da OP da venda na quantidade total `quantidade` (idempotente pela chave do ledger). */
  desfazerProducao(b: { produto: number; quantidade: number; ref: string; linha: number; localPadrao: number }): Promise<void>
}

const arredonda = (n: number) => Math.round(n * 1e6) / 1e6

/** Devolve `quantidade` de um produto nos locais certos e atualiza `devolvido` (por local) com o que acabou de voltar. */
export async function devolverProdutoCore(
  portas: PortasEstorno, produto: number, quantidade: number, ref: string, linha: number,
  saidas: SaidaDoLocal[], devolvido: Map<number, number>
): Promise<{ local: number; quantidade: number; duplicado: boolean }[]> {
  const plano = planejarDevolucao(quantidade, saidas, devolvido)
  const receita = plano.length ? await portas.temFicha(produto) : false
  const out: { local: number; quantidade: number; duplicado: boolean }[] = []
  for (const p of plano) {
    const r = await portas.entrada({ local: p.local, produto, quantidade: p.quantidade, ref, linha })
    // O que acabou de entrar já conta como devolvido: o próximo item do mesmo produto não devolve o mesmo saldo outra vez.
    devolvido.set(p.local, arredonda((devolvido.get(p.local) ?? 0) + p.quantidade))
    out.push({ local: p.local, quantidade: p.quantidade, duplicado: r.duplicado === true })
  }
  // Uma vez por item, SEMPRE (inclusive quando todas as entradas vieram duplicadas: o desfazer pode ter ficado pela metade).
  if (receita) {
    const total = arredonda(plano.reduce((a, p) => a + p.quantidade, 0))
    await portas.desfazerProducao({ produto, quantidade: total, ref, linha, localPadrao: plano[0].local })
  }
  return out
}

export type ResultadoEstornoItens = {
  ok: boolean
  devolvidos: { codigo: string; quantidade: number; local: number }[]
  duplicados: number
  falhas: number
  detalhes: string[]
}

/** Laço dos itens do corpo. `saidas`/`devolvido` já vêm SEM as devolvidas desta mesma `ref` (a repetição refaz o mesmo plano). */
export async function estornarItensCore(
  portas: PortasEstorno, itens: ItemEstorno[], porCodigo: Map<string, number>, ref: string,
  saidas: Map<number, SaidaDoLocal[]>, devolvido: Map<number, Map<number, number>>
): Promise<ResultadoEstornoItens> {
  const r: ResultadoEstornoItens = { ok: true, devolvidos: [], duplicados: 0, falhas: 0, detalhes: [] }
  for (let k = 0; k < itens.length; k++) {
    const it = itens[k]
    const produto = porCodigo.get(it.codigo)
    if (!produto) { r.detalhes.push(`${it.codigo}: produto sem cadastro no estoque (nada a estornar)`); continue }
    let dev = devolvido.get(produto)
    if (!dev) { dev = new Map(); devolvido.set(produto, dev) }
    try {
      const feitos = await devolverProdutoCore(portas, produto, it.quantidade, ref, k, saidas.get(produto) ?? [], dev)
      for (const f of feitos) {
        if (f.duplicado) r.duplicados++
        else r.devolvidos.push({ codigo: it.codigo, quantidade: f.quantidade, local: f.local })
      }
      if (!feitos.length) r.detalhes.push(`${it.codigo}: nada saiu no estoque para devolver`)
    } catch (e) {
      r.falhas++
      r.ok = false
      r.detalhes.push(`${it.codigo}: ${e instanceof Error ? e.message : 'falha ao estornar o item'}`)
    }
  }
  return r
}
