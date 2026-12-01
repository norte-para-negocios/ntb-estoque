// Gabarito da Norte Cozinha (ticket 11): conta independente, SÓ função pura (sem banco, sem navegador, sem código do ERP).
// Regra de negócio em palavras (não copiada do ERP):
//  - custo do prato = soma, item a item da ficha, de (quantidade bruta x quantidade do prato / rendimento) x custo médio do insumo;
//    bruta = líquida x fator de correção x (1 + perda%), 6 casas; item que é preparação (tem ficha) desce pela ficha dela;
//    insumo sem custo médio custa zero e conta como "sem custo"; ficha que volta a si mesma é ciclo;
//  - CMV = custo / preço de venda; preço abaixo de R$ 0,10 é marcador de cadastro, não preço;
//  - preço p/ meta = custo / meta, para cima, terminando em ,90;
//  - situação: até a meta ok, até 5 pontos acima atenção, mais acima; sem preço, suspeito, sem custo e incompleto à parte;
//  - CMV do prato típico = mediana do CMV dos pratos com preço e custo confiável (ok, atenção ou acima);
//  - evento: custo por pessoa = soma das porções por convidado x custo do prato, vezes (1 + folga%).
// Decimais em BigInt com 9 casas; texto decimal entra e sai. Arredondamento meia para longe do zero.
const E = 10n ** 9n
const abs = (n: bigint) => (n < 0n ? -n : n)

function dec(v: string | number): bigint {
  const s = String(v).trim()
  const m = s.match(/^([+-])?(\d*)(?:\.(\d*))?$/)
  if (!m || (!m[2] && !m[3])) throw new Error(`decimal inválido: "${s}"`)
  const frac = (m[3] ?? '').padEnd(10, '0')
  let n = BigInt(m[2] || '0') * E + BigInt(frac.slice(0, 9))
  if (Number(frac[9]) >= 5) n += 1n
  return m[1] === '-' ? -n : n
}
function txt(n: bigint): string {
  const neg = n < 0n
  const a = abs(n)
  const f = (a % E).toString().padStart(9, '0').replace(/0+$/, '')
  return `${neg ? '-' : ''}${a / E}${f ? `.${f}` : ''}`
}
/** a / b arredondado meia para longe do zero. */
function div(a: bigint, b: bigint): bigint {
  const neg = (a < 0n) !== (b < 0n)
  const q = (abs(a) * 2n + abs(b)) / (abs(b) * 2n)
  return neg ? -q : q
}
const mul = (a: bigint, b: bigint) => div(a * b, E)
const r6 = (a: bigint) => div(a, 1000n) * 1000n // 9 casas -> 6 casas

export type ItemFichaGab = { insumo: string; liquida: string; fator: string; perda: string }
export type FichaGab = { rendimento: string; itens: ItemFichaGab[] }

export function custoDoPrato(prato: string, fichas: Record<string, FichaGab>, cmc: Record<string, string | null | undefined>, unidade: Record<string, string | null | undefined> = {}): { custo: string; semCusto: number; ciclo: boolean; suspeitos: number; folhas: string[] } {
  let semCusto = 0
  let suspeitos = 0
  const folhas = new Set<string>()
  let ciclo = false
  const descer = (cod: string, qtd: bigint, caminho: string[]): bigint => {
    const f = fichas[cod]
    const rend = dec(f.rendimento)
    let soma = 0n
    for (const i of f.itens) {
      const bruta = r6(mul(mul(dec(i.liquida), dec(i.fator)), E + div(dec(i.perda), 100n)))
      const q = r6(div(bruta * qtd, rend))
      if (caminho.includes(i.insumo) || caminho.length > 10) { ciclo = true; continue }
      if (fichas[i.insumo]) { soma += descer(i.insumo, q, [...caminho, i.insumo]); continue }
      const c = cmc[i.insumo]
      folhas.add(i.insumo)
      if (c != null && custoSuspeitoGab(c, unidade[i.insumo] ?? null)) suspeitos++
      if (c == null || !(dec(c) > 0n)) { semCusto++; continue }
      soma += mul(q, dec(c))
    }
    return soma
  }
  if (!fichas[prato]) throw new Error(`prato sem ficha: ${prato}`)
  return { custo: txt(descer(prato, E, [prato])), semCusto, ciclo, suspeitos, folhas: [...folhas] }
}

/** Preço de verdade: R$ 0,10 ou mais. */
export const precoReal = (preco: string | null) => preco != null && dec(preco) >= dec('0.1')

export function cmvDoPrato(custo: string, preco: string | null): string | null {
  if (!precoReal(preco)) return null
  return txt(div(dec(custo) * E, dec(preco as string)))
}

export function precoSugeridoSalao(custo: string, meta: string): string {
  const v = div(dec(custo) * E, dec(meta))
  const inteiro = v / E * E
  const candidato = inteiro + dec('0.9')
  return txt(candidato >= v ? candidato : inteiro + dec('1.9'))
}

export type SituacaoGab = 'ok' | 'atencao' | 'acima' | 'sem_preco' | 'sem_custo' | 'incompleto' | 'suspeito'
export function situacaoDoPrato(custo: string, preco: string | null, semCusto: number, suspeitos: number, meta: string): SituacaoGab {
  if (!precoReal(preco)) return 'sem_preco'
  if (suspeitos > 0) return 'suspeito'
  if (semCusto > 0 && dec(custo) <= 0n) return 'sem_custo'
  const c = div(dec(custo) * E, dec(preco as string))
  const m = dec(meta)
  const cinco = dec('0.05')
  if (semCusto > 0 && c <= m + cinco) return 'incompleto'
  if (c <= m) return 'ok'
  if (c <= m + cinco) return 'atencao'
  return 'acima'
}

export function medianaCmv(valores: string[]): string | null {
  if (!valores.length) return null
  const o = valores.map(dec).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  const m = Math.floor(o.length / 2)
  return txt(o.length % 2 ? o[m] : div(o[m - 1] + o[m], 2n))
}

export function custoSuspeitoGab(custoUnitario: string | null, unidade: string | null): boolean {
  if (custoUnitario == null || !(dec(custoUnitario) > 0n)) return false
  const u = (unidade ?? '').toUpperCase()
  const teto = u === 'G' || u === 'ML' || u === 'GR' ? '2' : u === 'KG' || u === 'L' || u === 'LT' ? '2000' : '5000'
  return dec(custoUnitario) > dec(teto)
}

export function custoPorPessoaEvento(itens: { porcoes: string; custo: string }[], folgaPct: string): string {
  const soma = itens.reduce((a, i) => a + mul(dec(i.porcoes), dec(i.custo)), 0n)
  return txt(mul(soma, E + div(dec(folgaPct), 100n)))
}

export function valorEmEstoqueGab(itens: { saldo: string; custo: string | null }[]): string {
  return txt(itens.reduce((a, i) => (i.custo != null && dec(i.custo) > 0n && dec(i.saldo) > 0n ? a + mul(dec(i.saldo), dec(i.custo)) : a), 0n))
}

export function precoSugeridoDelivery(custo: string, t: { meta: string; imposto: string; cartao: string; app: string; embalagem: string }): string {
  const liquido = E - dec(t.app) - dec(t.cartao) - dec(t.imposto)
  const v = div((dec(custo) + dec(t.embalagem)) * E * E, mul(dec(t.meta), liquido) * E)
  const inteiro = v / E * E
  const candidato = inteiro + dec('0.9')
  return txt(candidato >= v ? candidato : inteiro + dec('1.9'))
}

export function sobraSalao(preco: string, custo: string, t: { imposto: string; cartao: string }): string {
  return txt(mul(dec(preco), E - dec(t.imposto) - dec(t.cartao)) - dec(custo))
}

/** O valor da tela (inteiro / divisor) é o mais próximo do exato? Aceita os dois lados na metade e folga de 1/20000 do passo. */
export function cabeNaEscala(exato: string, tela: bigint, divisor: bigint): boolean {
  const alvo = tela * E / divisor
  return abs(dec(exato) - alvo) <= E / (2n * divisor) + E / (divisor * 100n)
}

/** O valor da tela (em centavos) é o centavo mais próximo do exato? Aceita os dois lados na metade e uma folga de 0,0001. */
export function cabeNoCentavo(exato: string, centavosTela: bigint): boolean {
  const alvo = centavosTela * (E / 100n)
  return abs(dec(exato) - alvo) <= E / 200n + E / 10000n
}

export const decGab = dec
export const textoGab = txt
export const divGab = div
export const mulGab = mul

// ---------------------------------------------------------------- Ticket 23: escrita (custo médio, cardápio, evento)
// Regras em palavras (do que a tela diz, não copiadas do código do ERP):
//  - custo médio de um insumo novo: a 1ª entrada com custo fixa o custo; cada nova entrada com custo faz a média ponderada
//    pelo saldo (saldo anterior x custo atual + quantidade x custo da entrada) / (saldo + quantidade); entrada sem custo só soma saldo;
//  - cardápio salão: CMV = custo / preço; delivery: (custo + embalagem) / (o que sobra do preço depois de app, cartão e imposto) / preço;
//    o preço do item é o próprio do cardápio, ou o do cadastro se não houver; só pratos com preço real e custo confiável entram nos totais;
//    totais do conjunto pesam cada prato pelas suas porções; margem = venda - custo do conjunto (no delivery o custo inclui a embalagem);
//    ROI = margem / custo do conjunto; sobra = soma de (preço x (1 - imposto - cartão [- app no delivery]) - custo [- embalagem]) x porções;
//  - evento: porções do prato = convidados x porções por convidado; a folga só encarece (custo e compras); custo por pessoa = custo / convidados;
//    sugerido = custo por pessoa / meta, para cima, terminando em ,90; margem = (preço - custo por pessoa) / preço; sobra = receita - custo;
//  - explosão: o prato desce pela ficha; item com ficha é preparação a produzir, item sem ficha é insumo a comprar (quantidade bruta, 6 casas);
//  - compras: disponível = max(saldo, 0) - reservado por OUTROS eventos confirmados (não finalizados, de hoje em diante ou sem data);
//    falta comprar = max(bruta - max(disponível, 0), 0).
export type TaxasGab = { meta: string; imposto: string; cartao: string; app: string; embalagem: string }
export type CanalGab = 'salao' | 'delivery' | 'evento'

/** Custo médio depois de uma sequência de entradas num produto que começa sem saldo e sem custo. null = nunca teve custo. */
export function custoMedioDeEntradas(entradas: { qtd: string; custo: string | null }[]): string | null {
  let saldo = 0n
  let cmc: bigint | null = null
  for (const e of entradas) {
    const q = dec(e.qtd)
    if (e.custo != null && dec(e.custo) > 0n) {
      const c = dec(e.custo)
      cmc = cmc == null || saldo <= 0n ? c : div(saldo * cmc + q * c, saldo + q)
    }
    saldo += q
  }
  return cmc == null ? null : txt(cmc)
}

export type ItemCardapioGab = { custo: string; semCusto: number; suspeitos: number; precoCadastro: string | null; precoProprio: string | null; porcoes: string }
export type ContaItemCardapioGab = { preco: string | null; fontePreco: 'proprio' | 'cadastro' | 'nenhum'; custoCanal: string; cmv: string | null; sit: SituacaoGab; sugerido: string; sobra: string | null }

const liquidoDelivery = (t: TaxasGab) => E - dec(t.app) - dec(t.cartao) - dec(t.imposto)

export function contaItemCardapioGab(i: ItemCardapioGab, canal: CanalGab, t: TaxasGab): ContaItemCardapioGab {
  const proprio = precoReal(i.precoProprio) ? i.precoProprio : null
  const cadastro = precoReal(i.precoCadastro) ? i.precoCadastro : null
  const preco = proprio ?? cadastro
  const delivery = canal === 'delivery'
  const custoCanal = delivery ? txt(div((dec(i.custo) + dec(t.embalagem)) * E, liquidoDelivery(t))) : i.custo
  const sugerido = dec(i.custo) > 0n ? (delivery ? precoSugeridoDelivery(i.custo, t) : precoSugeridoSalao(i.custo, t.meta)) : '0'
  const taxas = dec(t.imposto) + dec(t.cartao) + (delivery ? dec(t.app) : 0n)
  return {
    preco, fontePreco: proprio != null ? 'proprio' : cadastro != null ? 'cadastro' : 'nenhum', custoCanal,
    cmv: preco != null ? txt(div(dec(custoCanal) * E, dec(preco))) : null,
    sit: situacaoDoPrato(custoCanal, preco, i.semCusto, i.suspeitos, t.meta),
    sugerido,
    sobra: preco != null ? txt(mul(dec(preco), E - taxas) - dec(i.custo) - (delivery ? dec(t.embalagem) : 0n)) : null,
  }
}

export type ResumoCardapioGab = {
  cmvCardapio: string | null; custoTotal: string; vendaTotal: string; margem: string | null; margemPct: string | null; roi: string | null; sobraTotal: string | null
  acima: number; atencao: number; semPreco: number; aConferir: number; cmvTipico: string | null
}

export function resumoCardapioGab(itens: ItemCardapioGab[], canal: CanalGab, t: TaxasGab): ResumoCardapioGab {
  const delivery = canal === 'delivery'
  const contas = itens.map((i) => ({ i, c: contaItemCardapioGab(i, canal, t), p: dec(i.porcoes) }))
  const validos = contas.filter((x) => x.c.preco != null && dec(x.i.custo) > 0n && (x.c.sit === 'ok' || x.c.sit === 'atencao' || x.c.sit === 'acima'))
  const somaCustoCanal = validos.reduce((a, x) => a + mul(dec(x.c.custoCanal), x.p), 0n)
  const somaPreco = validos.reduce((a, x) => a + mul(dec(x.c.preco as string), x.p), 0n)
  const custoTotal = validos.reduce((a, x) => a + mul(dec(x.i.custo) + (delivery ? dec(t.embalagem) : 0n), x.p), 0n)
  const margem = validos.length ? somaPreco - custoTotal : null
  return {
    cmvCardapio: somaPreco > 0n ? txt(div(somaCustoCanal * E, somaPreco)) : null,
    custoTotal: txt(custoTotal), vendaTotal: txt(somaPreco),
    margem: margem != null ? txt(margem) : null,
    margemPct: margem != null && somaPreco > 0n ? txt(div(margem * E, somaPreco)) : null,
    roi: margem != null && custoTotal > 0n ? txt(div(margem * E, custoTotal)) : null,
    sobraTotal: validos.length ? txt(validos.reduce((a, x) => a + mul(dec(x.c.sobra as string), x.p), 0n)) : null,
    acima: contas.filter((x) => x.c.sit === 'acima').length,
    atencao: contas.filter((x) => x.c.sit === 'atencao').length,
    semPreco: contas.filter((x) => x.c.sit === 'sem_preco').length,
    aConferir: contas.filter((x) => x.c.sit === 'sem_custo' || x.c.sit === 'incompleto' || x.c.sit === 'suspeito').length,
    cmvTipico: medianaCmv(validos.map((x) => x.c.cmv as string)),
  }
}

export type ContaEventoGab = {
  custoSemFolga: string; custoTotal: string; custoPorPessoa: string; sugerido: string
  receita: string | null; margem: string | null; cmv: string | null; sobra: string | null
}

export function contaEventoGab(convidados: number, itens: { porcoesPorConvidado: string; custoPorPorcao: string }[], meta: string, precoPorPessoa: string | null, folgaPct: string): ContaEventoGab {
  const conv = BigInt(convidados) * E
  const semFolga = itens.reduce((a, i) => a + mul(mul(conv, dec(i.porcoesPorConvidado)), dec(i.custoPorPorcao)), 0n)
  const total = mul(semFolga, E + div(dec(folgaPct), 100n))
  const cpp = conv > 0n ? div(total * E, conv) : 0n
  const preco = precoPorPessoa != null && dec(precoPorPessoa) > 0n ? dec(precoPorPessoa) : null
  const receita = preco != null ? mul(preco, conv) : null
  return {
    custoSemFolga: txt(semFolga), custoTotal: txt(total), custoPorPessoa: txt(cpp),
    sugerido: cpp > 0n ? precoSugeridoSalao(txt(cpp), meta) : '0',
    receita: receita != null ? txt(receita) : null,
    margem: preco != null ? txt(div((preco - cpp) * E, preco)) : null,
    cmv: preco != null ? txt(div(cpp * E, preco)) : null,
    sobra: receita != null ? txt(receita - total) : null,
  }
}

export type ExplosaoGab = { preparacoes: Map<string, string>; insumos: Map<string, string> }

/** Desce cada pedido (prato x porções) pela ficha: item com ficha = preparação (e continua descendo), item sem ficha = insumo. */
export function explosaoEventoGab(fichas: Record<string, FichaGab>, pedidos: { prato: string; porcoes: string }[]): ExplosaoGab {
  const preparacoes = new Map<string, bigint>()
  const insumos = new Map<string, bigint>()
  const descer = (cod: string, qtd: bigint, caminho: string[]) => {
    const f = fichas[cod]
    const rend = dec(f.rendimento)
    for (const i of f.itens) {
      if (caminho.includes(i.insumo) || caminho.length > 10) continue
      const bruta = r6(mul(mul(dec(i.liquida), dec(i.fator)), E + div(dec(i.perda), 100n)))
      const q = r6(div(bruta * qtd, rend))
      if (fichas[i.insumo]) { preparacoes.set(i.insumo, r6((preparacoes.get(i.insumo) ?? 0n) + q)); descer(i.insumo, q, [...caminho, i.insumo]) }
      else insumos.set(i.insumo, r6((insumos.get(i.insumo) ?? 0n) + q))
    }
  }
  for (const p of pedidos) if (fichas[p.prato] && dec(p.porcoes) > 0n) descer(p.prato, dec(p.porcoes), [p.prato])
  const fora = (m: Map<string, bigint>) => new Map([...m].map(([k, v]) => [k, txt(v)] as [string, string]))
  return { preparacoes: fora(preparacoes), insumos: fora(insumos) }
}

/** Linha da lista de compras de um insumo: quanto falta comprar e o custo estimado. */
export function linhaCompraGab(bruta: string, saldo: string | null, reservadoOutros: string, cmc: string | null): { disponivel: string | null; falta: string; custo: string; situacao: 'coberto' | 'comprar' | 'conflito' | 'conferir' } {
  if (saldo == null) return { disponivel: null, falta: txt(dec(bruta)), custo: txt(mul(dec(bruta), dec(cmc ?? '0'))), situacao: 'conferir' }
  const emEstoque = dec(saldo) > 0n ? dec(saldo) : 0n
  const disp = emEstoque - dec(reservadoOutros)
  const base = disp > 0n ? disp : 0n
  const falta = dec(bruta) > base ? dec(bruta) - base : 0n
  return {
    disponivel: txt(disp), falta: txt(falta), custo: txt(mul(falta, dec(cmc ?? '0'))),
    situacao: falta <= 0n ? 'coberto' : dec(reservadoOutros) > 0n && emEstoque > 0n ? 'conflito' : 'comprar',
  }
}

/** Saldo depois de tirar o consumo real do evento (a baixa não muda o custo médio). */
export function saldoDepoisDaBaixaGab(saldoAntes: string, usado: string): string { return txt(dec(saldoAntes) - dec(usado)) }
