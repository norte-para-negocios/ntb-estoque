// Robô da Norte Cozinha oficial, parte que ESCREVE (ticket 23): usa a tela como uma pessoa, SÓ na cópia local.
// Entra como dono na ODARA (15) e no laboratório (19) e cria, pela tela: 3 insumos (com entrada de estoque e custo), 1 preparação
// e 2 pratos (cadastro + ficha com fator de correção e perda), edita (nova entrada de custo, ficha, preço, nome), monta cardápios
// (salão e delivery, preço próprio por item e porções) e eventos (reserva de insumo, lista de produção e de compras, finalizar com
// consumo real e dar baixa no estoque). Cada número da tela é conferido contra o gabarito (cozinha-gabarito.ts), refeito a partir do
// que o robô digitou, não do que o ERP calcula. No fim confere o que gerente e estoquista conseguem fazer na /cozinha.
// Sertão (Omie): sem fichas na cópia, só se registra o limite (nada é inventado nem gravado lá).
// NUNCA toca produção: trava local (trava.ts), Omie bloqueado, só 127.0.0.1:3107. O banco é lido em sessão read-only.
// Uso: npm run robo:cozinha-escrita   (saída em .local-data/robo-cozinha-escrita/<rodada>/, fora do git)
//      ROBO_COMPARAR_FOTO=<caminho/foto.json> npm run robo:cozinha-escrita   (só compara a foto do banco com a de antes e sai)
// Variáveis: ROBO_LOJAS=15,19 (filtra), ROBO_BLOCOS=criar,editar,cardapio,evento,baixa,cargos (filtra os blocos).
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import pg from 'pg'
import { chromium, type Page, type BrowserContext, type Browser } from 'playwright'
import { verificarTravaLocal } from './trava.ts'
import { PORTA_PG_LOCAL, ORIGEM_API_LOCAL } from './base.ts'
import { formatarListaFalhas, ordenarFalhas, gravidadeDoTipo, valoresInvalidos, type Falha, type TipoFalha } from './relatorio.ts'
import {
  custoDoPrato, precoSugeridoSalao, precoSugeridoDelivery, sobraSalao, cmvDoPrato, situacaoDoPrato, cabeNaEscala, decGab, textoGab, precoReal,
  custoMedioDeEntradas, contaItemCardapioGab, resumoCardapioGab, contaEventoGab, explosaoEventoGab, linhaCompraGab, saldoDepoisDaBaixaGab,
  type FichaGab, type TaxasGab, type CanalGab,
} from './cozinha-gabarito.ts'

const RAIZ = path.resolve(import.meta.dirname, '..', '..')
const sair = (msg: string): never => { console.error(`ROBÔ RECUSOU RODAR: ${msg}`); process.exit(2) }

// ---- Trava ----
const trava = await verificarTravaLocal(RAIZ)
if (!trava.ok) sair(trava.motivo)
const ORIGEM = trava.origem
const ORIGEM_API = ORIGEM_API_LOCAL
const senhaPg = fs.readFileSync(path.join(RAIZ, '.local-data', 'env'), 'utf8').match(/^POSTGRES_PASSWORD=(.*)$/m)?.[1]?.trim()
if (!senhaPg) sair('POSTGRES_PASSWORD ausente em .local-data/env')

type Login = { email: string; senha: string }
const logins = new Map<string, Login>() // "loja:cargo"
for (const l of fs.readFileSync(path.join(RAIZ, '.local-data', 'logins.txt'), 'utf8').split('\n')) {
  const x = l.match(/^(\S+@ntb-teste\.local)\s+(\S+)\s+loja=(\d+)\s+cargo=(\w+)/)
  if (x) logins.set(`${x[3]}:${x[4]}`, { email: x[1], senha: x[2] })
}
const NOMES: Record<number, string> = { 4: 'Sertão', 15: 'ODARA', 19: 'Loja 19' }
const lojasRodar = (process.env.ROBO_LOJAS ?? '15,19').split(',').map((s) => Number(s.trim())).filter((n) => logins.has(`${n}:dono`))
const BLOCOS = new Set((process.env.ROBO_BLOCOS ?? 'criar,editar,cardapio,evento,baixa,cargos,sertao').split(',').map((s) => s.trim()))
const ID_RODADA = process.env.ROBO_RODADA ?? new Date().toISOString().replace(/[:.]/g, '-')
const SAIDA = path.join(RAIZ, '.local-data', 'robo-cozinha-escrita', ID_RODADA)
fs.mkdirSync(path.join(SAIDA, 'prints'), { recursive: true })

const db = new pg.Client({ host: '127.0.0.1', port: PORTA_PG_LOCAL, user: 'postgres', password: senhaPg, database: 'postgres', options: '-c default_transaction_read_only=on' })
await db.connect()
const q = async <T = Record<string, string>>(sql: string, args: unknown[] = []) => (await db.query({ text: sql, values: args })).rows as T[]

// ---- Foto do banco (antes e depois do reset) ----
const TABELAS_FOTO = ['custo_cardapio_config', 'custo_cardapios', 'custo_cardapio_itens', 'custo_eventos', 'custo_evento_itens', 'custo_receita_info', 'fichas_tecnicas', 'ficha_tecnica_itens',
  'produtos', 'estoque_movimentos', 'estoque_saldos', 'estoque_custos', 'estrutura_produto_cache', 'posicao_estoques', 'notas_fiscais', 'integration_attempts', 'movimentos', 'auditoria']
async function foto(): Promise<Record<string, string>> {
  const f: Record<string, string> = {}
  for (const t of TABELAS_FOTO) {
    if (!(await q('select to_regclass($1)::text r', [`public.${t}`]))[0].r) continue
    f[t] = (await q(`select count(*)::text c from public.${t}`))[0].c
  }
  const hash = async (tab: string) => (await q(`select md5(coalesce(string_agg(t::text, ',' order by t::text),'')) c from public.${tab} t`))[0].c
  for (const t of ['custo_eventos', 'custo_evento_itens', 'custo_cardapios', 'custo_cardapio_itens', 'custo_receita_info', 'produtos', 'fichas_tecnicas', 'ficha_tecnica_itens', 'estoque_saldos', 'estoque_custos'])
    if (f[t] != null) f[`${t}_hash`] = await hash(t)
  return f
}
if (process.env.ROBO_COMPARAR_FOTO) {
  const antes = JSON.parse(fs.readFileSync(process.env.ROBO_COMPARAR_FOTO, 'utf8')).fotoAntes as Record<string, string>
  const depois = await foto()
  const dif = Object.keys({ ...antes, ...depois }).filter((k) => antes[k] !== depois[k])
  console.log(dif.length ? `DIFERENTE em ${dif.join(', ')}` : `IGUAL (${Object.keys(depois).length} impressões)`)
  await db.end()
  process.exit(dif.length ? 1 : 0)
}

// ---- Falhas e conferências ----
const falhas: Falha[] = []
const evid: string[] = []
const achados: string[] = []
let conferencias = 0
let lojaAtual = ''
let cargoAtual = 'dono'
const falha = (tipo: TipoFalha, tela: string, passo: string, esperado: string, mostrado: string, print = '') =>
  falhas.push({ tipo, gravidade: gravidadeDoTipo(tipo), loja: lojaAtual, cargo: cargoAtual, tela, passo, esperado, mostrado, print })
function conferir(tela: string, passo: string, esperado: string, mostrado: string, print = '', tipo: TipoFalha = 'conta-divergente') {
  conferencias++
  if (esperado !== mostrado) falha(tipo, tela, passo, esperado, mostrado, print)
}
function conferirNum(tela: string, passo: string, exato: string | null, tela_: bigint | null, divisor: bigint, mostradoTxt: string, fmt: (e: string) => string, print = '') {
  conferencias++
  if (exato == null) return falha('conta-divergente', tela, passo, 'sem valor (a conta do gabarito não tem número)', mostradoTxt, print)
  if (tela_ == null) return falha('conta-divergente', tela, passo, fmt(exato), `não achei o valor na tela (${mostradoTxt})`, print)
  if (!cabeNaEscala(exato, tela_, divisor)) falha('conta-divergente', tela, passo, fmt(exato), mostradoTxt, print)
}
const brlFmt = (e: string) => { const cent = (decGab(e) + 5_000_000n) / 10_000_000n; return `R$ ${(cent / 100n).toLocaleString('pt-BR')},${String(cent % 100n).padStart(2, '0')} (exato ${e})` }
const pctFmt = (e: string) => `${(Number(e) * 100).toFixed(1).replace('.', ',')}% (exato ${e})`
const numFmt = (e: string) => `${e} (exato)`
const SP = /[  \s]+/g
const centDe = (t: string): bigint | null => { const m = t.replace(SP, ' ').match(/(-)?\s*R\$\s*(-)?\s*([\d.]+),(\d{2})(?!\d)/); return m ? BigInt((m[1] || m[2] ? '-' : '') + m[3].replace(/\./g, '') + m[4]) : null }
const numCasas = (t: string): { n: bigint; div: bigint } | null => {
  const m = t.replace(SP, ' ').match(/R\$\s*([\d.]+),(\d+)/)
  return m ? { n: BigInt(m[1].replace(/\./g, '') + m[2]), div: 10n ** BigInt(m[2].length) } : null
}
const pctDe = (t: string): bigint | null => { const m = t.replace(SP, ' ').match(/(-?[\d.]+),(\d)%/); return m ? BigInt(m[1].replace(/\./g, '') + m[2]) : null }
/** "12,5 kg" / "120 g" / "1.234,567" -> quantidade na unidade base do insumo (g e ml viram kg e l quando a unidade é kg/l). */
const qtdDe = (t: string): { n: bigint; div: bigint; un: string } | null => {
  const m = t.replace(SP, ' ').match(/(-)?\s*([\d.]+)(?:,(\d+))?\s*(kg|g|l|ml|un)?/i)
  if (!m || (m[2] === '' && !m[3])) return null
  const frac = m[3] ?? ''
  return { n: BigInt((m[1] ? '-' : '') + m[2].replace(/\./g, '') + frac), div: 10n ** BigInt(frac.length), un: (m[4] ?? '').toLowerCase() }
}
const depoisDe = (texto: string, rotulo: string, pulo = 1): string | null => {
  const ls = texto.split('\n').map((s) => s.trim()).filter(Boolean)
  const i = ls.findIndex((l) => l === rotulo)
  return i >= 0 ? ls[i + pulo] ?? null : null
}
const norm = (s: string) => s.replace(/\s+/g, ' ').replace(/[0-9a-f]{8}-[0-9a-f-]{27}/gi, '<uuid>').slice(0, 260)
const slug = (r: string) => r.replace(/^\//, '').replace(/[^a-z0-9]+/gi, '-').slice(0, 70) || 'raiz'
const brBR = (n: string) => decGab(n) === 0n ? '0' : Number(n).toLocaleString('pt-BR', { maximumFractionDigits: 6 })

// ---- Navegador ----
const externos = new Set<string>()
async function novoContexto(browser: Browser): Promise<BrowserContext> {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 }, locale: 'pt-BR', timezoneId: 'America/Sao_Paulo', reducedMotion: 'reduce' })
  await ctx.route('**/*', (rota) => {
    const u = new URL(rota.request().url())
    if (u.protocol === 'data:' || u.protocol === 'blob:' || u.origin === ORIGEM || u.origin === ORIGEM_API) return rota.continue()
    externos.add(u.origin)
    return rota.abort('blockedbyclient')
  })
  return ctx
}

type Sessao = { ctx: BrowserContext; page: Page; erros: string[] }
async function entrar(browser: Browser, loja: number, cargo: string): Promise<Sessao | null> {
  const lg = logins.get(`${loja}:${cargo}`)
  if (!lg) { achados.push(`${NOMES[loja]}: sem login de ${cargo} na cópia`); return null }
  const ctx = await novoContexto(browser)
  const page = await ctx.newPage()
  page.setDefaultTimeout(30000)
  const erros: string[] = []
  page.on('pageerror', (e) => erros.push(norm(`${e.name}: ${e.message}`)))
  try {
    await page.goto(`${ORIGEM}/login`, { waitUntil: 'domcontentloaded', timeout: 90000 })
    await page.fill('#email', lg.email)
    await page.fill('#password', lg.senha)
    await page.click('button[type=submit]')
    await page.waitForURL(/\/(home|resumo|central|entrar|porta|aguardando)/, { timeout: 90000 })
    await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {})
  } catch (e) {
    falha('tela-quebrada', '/login', `entrar como ${cargo} em ${lojaAtual}`, 'entrar e cair na tela inicial', norm(String((e as Error).message).split('\n')[0]))
    await ctx.close()
    return null
  }
  return { ctx, page, erros }
}

async function ir(page: Page, rota: string): Promise<number> {
  const r = await page.goto(`${ORIGEM}${rota}`, { waitUntil: 'domcontentloaded', timeout: 120000 })
  await page.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => {})
  await page.waitForTimeout(400)
  return r?.status() ?? 0
}
const textoMain = (page: Page) => page.evaluate(() => (document.querySelector('main') as HTMLElement | null)?.innerText ?? document.body.innerText)
async function print(page: Page, nome: string): Promise<string> {
  const f = `prints/${slug(`${lojaAtual}-${cargoAtual}-${nome}`)}.png`
  await page.screenshot({ path: path.join(SAIDA, f), fullPage: false }).catch(() => {})
  return f
}
/** Espera o aviso (toast) que a tela mostra depois de gravar e devolve o texto. */
async function toastDepois(page: Page, acao: () => Promise<unknown>, ms = 15000): Promise<string> {
  const alvo = page.locator('[data-sonner-toast]')
  const antes = await alvo.count()
  await acao()
  const fim = Date.now() + ms
  while (Date.now() < fim) {
    const n = await alvo.count()
    if (n > 0) { await page.waitForTimeout(250); return norm(await alvo.last().innerText()) }
    await page.waitForTimeout(200)
    void antes
  }
  return ''
}
const toastErro = (t: string) => /não foi possível|erro|inválid|sem permiss|falha|não encontrad/i.test(t)


// ---- Passos pela tela ----
type Prod = { codigoProduto: string; codigo: string }
async function produtoDoBanco(loja: number, descricao: string): Promise<Prod | null> {
  const r = await q<{ c: string; t: string }>('select codigo_produto c, codigo t from produtos where loja_id=$1 and descricao=$2 order by codigo_produto desc limit 1', [loja, descricao])
  return r[0] ? { codigoProduto: r[0].c, codigo: r[0].t } : null
}
async function criarProduto(page: Page, loja: number, d: { descricao: string; tipo: string; unidade: string; preco?: string }): Promise<Prod | null> {
  await ir(page, '/produto/novo')
  await page.getByRole('button', { name: /^Produto simples/ }).click().catch(() => {})
  await page.getByPlaceholder('Nome do produto').fill(d.descricao)
  await page.locator('select').first().selectOption({ label: d.tipo })
  await page.getByPlaceholder('UN, KG, G, ML…').fill(d.unidade)
  if (d.preco) await page.getByPlaceholder('0,00').first().fill(d.preco)
  const t = await toastDepois(page, () => page.getByRole('button', { name: 'Criar produto' }).click(), 20000)
  const p = await produtoDoBanco(loja, d.descricao)
  if (!p) { falha('tela-quebrada', '/produto/novo', `criar ${d.descricao}`, 'produto criado e gravado', `não gravou (aviso: ${t || 'nenhum'})`, await print(page, `criar-${d.descricao}`)); return null }
  return p
}
async function entradaEstoque(page: Page, p: Prod, qtd: string, custo: string, local = 'Cozinha'): Promise<boolean> {
  await ir(page, `/estoque?q=${p.codigo}`)
  await page.locator('button[aria-label="Entrada"]').first().click()
  const dlg = page.getByRole('dialog')
  await dlg.locator('select').first().selectOption({ label: new RegExp(`^${local}`) as never }).catch(async () => {
    const op = await dlg.locator('select option').allInnerTexts(); const alvo = op.find((o) => o.startsWith(local)); if (alvo) await dlg.locator('select').first().selectOption({ label: alvo })
  })
  await dlg.getByPlaceholder('0', { exact: true }).fill(qtd)
  await dlg.getByPlaceholder('0,00').first().fill(custo)
  const t = await toastDepois(page, () => dlg.getByRole('button', { name: 'Registrar entrada' }).click())
  if (toastErro(t) || !t) { falha('tela-quebrada', '/estoque', `entrada de ${qtd} a ${custo} em ${p.codigo}`, 'Entrada registrada', t || 'sem aviso', await print(page, `entrada-${p.codigo}`)); return false }
  return true
}

// ---- Cenário (o que o robô digita; o gabarito sai daqui) ----
const TAG = Date.now().toString(36).slice(-4).toUpperCase()
type ItemFichaDig = { de: 'farinha' | 'camarao' | 'leite' | 'molho'; qtd: string; fc?: string; perda?: string }
type Cen = {
  loja: number
  cod: Record<string, Prod>
  entradas: Record<string, { qtd: string; custo: string }[]>
  preco: Record<string, string>
  fichas: Record<string, { rend: string; itens: ItemFichaDig[] }>
  nomes: Record<string, string>
}
const nome = (k: string) => ({ farinha: `ROBO23 Farinha ${TAG}`, camarao: `ROBO23 Camarao ${TAG}`, leite: `ROBO23 Leite ${TAG}`, molho: `ROBO23 Molho ${TAG}`, moqueca: `ROBO23 Moqueca ${TAG}`, farofa: `ROBO23 Farofa ${TAG}` } as Record<string, string>)[k]
function novoCenario(loja: number): Cen {
  return {
    loja, cod: {},
    entradas: { farinha: [{ qtd: '20', custo: '10' }], camarao: [{ qtd: '8', custo: '60' }], leite: [{ qtd: '12', custo: '7.5' }] },
    preco: { moqueca: '62.90', farofa: '28' },
    fichas: {
      molho: { rend: '2', itens: [{ de: 'leite', qtd: '1.5' }, { de: 'farinha', qtd: '0.4', fc: '1.1', perda: '5' }] },
      moqueca: { rend: '1', itens: [{ de: 'molho', qtd: '0.3' }, { de: 'camarao', qtd: '0.25', fc: '1.2', perda: '10' }, { de: 'farinha', qtd: '0.05' }] },
      farofa: { rend: '2', itens: [{ de: 'farinha', qtd: '0.3' }, { de: 'leite', qtd: '0.2' }] },
    },
    nomes: Object.fromEntries(['farinha', 'camarao', 'leite', 'molho', 'moqueca', 'farofa'].map((k) => [k, nome(k)])),
  }
}
const cmcDe = (c: Cen, k: string) => custoMedioDeEntradas(c.entradas[k] ?? [])
/** Fichas e custos no formato do gabarito (chave = codigo_produto). */
function gabDe(c: Cen) {
  const fichas: Record<string, FichaGab> = {}
  for (const [k, f] of Object.entries(c.fichas)) fichas[c.cod[k].codigoProduto] = { rendimento: f.rend, itens: f.itens.map((i) => ({ insumo: c.cod[i.de].codigoProduto, liquida: i.qtd, fator: i.fc ?? '1', perda: i.perda ?? '0' })) }
  const cmc: Record<string, string> = {}
  for (const k of ['farinha', 'camarao', 'leite']) { const v = cmcDe(c, k); if (v) cmc[c.cod[k].codigoProduto] = v }
  const unidade: Record<string, string> = { [c.cod.farinha.codigoProduto]: 'KG', [c.cod.camarao.codigoProduto]: 'KG', [c.cod.leite.codigoProduto]: 'L' }
  return { fichas, cmc, unidade }
}
async function taxasDaLoja(loja: number): Promise<TaxasGab> {
  const cfg = (await q('select meta_cmv m, imposto_pct i, taxa_cartao_pct c, taxa_delivery_pct a, embalagem e from custo_cardapio_config where loja_id=$1', [loja]))[0]
  return cfg ? { meta: cfg.m, imposto: cfg.i, cartao: cfg.c, app: cfg.a, embalagem: cfg.e } : { meta: '0.30', imposto: '0.06', cartao: '0.03', app: '0.23', embalagem: '2' }
}
const custoPrato = (c: Cen, k: string) => { const g = gabDe(c); return custoDoPrato(c.cod[k].codigoProduto, g.fichas, g.cmc, g.unidade) }

async function montarFicha(page: Page, c: Cen, k: string): Promise<boolean> {
  const f = c.fichas[k]
  const p = c.cod[k]
  await ir(page, `/produto?q=${p.codigo}`)
  await page.locator('button[aria-label="Estrutura"]').first().click()
  const dlg = page.getByRole('dialog')
  await dlg.getByRole('button', { name: 'Editar' }).click()
  await dlg.locator('#ficha-rendimento').fill(f.rend.replace('.', ','))
  for (const it of f.itens) {
    const busca = dlg.getByPlaceholder('Adicionar componente...')
    await busca.fill(c.nomes[it.de])
    await page.getByText(c.nomes[it.de], { exact: false }).last().click({ timeout: 15000 })
    await page.waitForTimeout(300)
  }
  const linhas = dlg.locator('tbody tr')
  for (let i = 0; i < f.itens.length; i++) {
    const it = f.itens[i]
    const ins = linhas.nth(i).locator('input')
    await ins.nth(0).fill(it.qtd.replace('.', ','))
    if (it.fc) await linhas.nth(i).getByPlaceholder('1', { exact: true }).fill(it.fc.replace('.', ','))
    if (it.perda) await linhas.nth(i).getByPlaceholder('0', { exact: true }).fill(it.perda.replace('.', ','))
  }
  const t = await toastDepois(page, () => dlg.getByRole('button', { name: 'Salvar ficha' }).click())
  if (!/salva/i.test(t)) { falha('tela-quebrada', '/produto', `salvar ficha de ${c.nomes[k]}`, 'Ficha técnica salva', t || 'sem aviso', await print(page, `ficha-${k}`)); return false }
  return true
}

async function blocoCriar(browser: Browser, loja: number): Promise<Cen | null> {
  const c = novoCenario(loja)
  const s = await entrar(browser, loja, 'dono')
  if (!s) return null
  const { page } = s
  const tipos: Record<string, string> = { farinha: 'Matéria Prima', camarao: 'Matéria Prima', leite: 'Matéria Prima', molho: 'Produto em Processo', moqueca: 'Produto Acabado', farofa: 'Produto Acabado' }
  const un: Record<string, string> = { farinha: 'KG', camarao: 'KG', leite: 'L', molho: 'KG', moqueca: 'UN', farofa: 'UN' }
  for (const k of Object.keys(tipos)) {
    const p = await criarProduto(page, loja, { descricao: c.nomes[k], tipo: tipos[k], unidade: un[k], preco: c.preco[k]?.replace('.', ',') })
    if (!p) { await s.ctx.close(); return null }
    c.cod[k] = p
  }
  for (const k of ['farinha', 'camarao', 'leite']) for (const e of c.entradas[k]) if (!(await entradaEstoque(page, c.cod[k], e.qtd.replace('.', ','), e.custo.replace('.', ',')))) { await s.ctx.close(); return null }
  for (const k of ['molho', 'moqueca', 'farofa']) if (!(await montarFicha(page, c, k))) { await s.ctx.close(); return null }
  await s.ctx.close()
  return c
}

// ---- Leitura das telas ----
type Tabela = { texto: string; linhas: string[][]; status: number }
async function tabela(page: Page, rota: string): Promise<Tabela> {
  const status = await ir(page, rota)
  const linhas = await page.$$eval('tbody tr', (trs) => trs.map((tr) => [...tr.querySelectorAll('td')].map((td) => (td as HTMLElement).innerText)))
  return { texto: await textoMain(page), linhas, status }
}
const linhaDo = (t: Tabela, codigo: string) => t.linhas.find((l) => ((l[0] ?? '').split('\n').map((x) => x.trim()).filter(Boolean)[1] ?? '').split(' · ')[0] === codigo)
const cel = (l: string[] | undefined, i: number) => (l?.[i] ?? '').replace(/\s+/g, ' ').trim()
/** Quantidade da tela ("260 g", "7,26 kg") na unidade base kg/l, como decimal exato mais o divisor da escala. */
function qtdBase(t: string): { n: bigint; div: bigint } | null {
  const v = qtdDe(t)
  if (!v) return null
  const milli = v.un === 'g' || v.un === 'ml'
  return { n: v.n, div: v.div * (milli ? 1000n : 1n) }
}
const dec2 = (x: string) => decGab(x)

async function verificarCustos(page: Page, c: Cen, rot: string) {
  const g = gabDe(c)
  const t = await taxasDaLoja(c.loja)
  const pr = (k: string) => (c.preco[k] && precoReal(c.preco[k]) ? c.preco[k] : null)
  // pratos
  const lp = await tabela(page, '/cozinha/pratos')
  for (const k of ['moqueca', 'farofa']) {
    const r = custoPrato(c, k)
    const cod = c.cod[k].codigo
    const l = linhaDo(lp, cod)
    const tela = `/cozinha/pratos (${rot})`
    if (!l) { conferir(tela, `linha do prato ${cod} existe`, 'linha do prato', 'sem linha', await print(page, `pratos-${rot}`)); continue }
    conferirNum(tela, `custo de ${cod}`, r.custo, centDe(cel(l, 1)), 100n, cel(l, 1), brlFmt)
    conferir(tela, `preço de ${cod}`, pr(k) ? brlFmt(pr(k)!).split(' (')[0] : '—', cel(l, 2))
    const cmv = cmvDoPrato(r.custo, pr(k))
    if (cmv) conferirNum(tela, `CMV de ${cod}`, cmv, pctDe(cel(l, 3)), 1000n, cel(l, 3), pctFmt)
    conferirNum(tela, `preço p/ meta de ${cod}`, precoSugeridoSalao(r.custo, t.meta), centDe(cel(l, 4)), 100n, cel(l, 4), brlFmt)
    conferirNum(tela, `delivery p/ meta de ${cod}`, precoSugeridoDelivery(r.custo, t), centDe(cel(l, 5)), 100n, cel(l, 5), brlFmt)
  }
  // preparação
  const lpp = await tabela(page, '/cozinha/preparacoes')
  { const r = custoPrato(c, 'molho'); const l = linhaDo(lpp, c.cod.molho.codigo)
    if (!l) conferir('/cozinha/preparacoes', `linha da preparação ${c.cod.molho.codigo}`, 'linha', 'sem linha', await print(page, `preps-${rot}`))
    else conferirNum(`/cozinha/preparacoes (${rot})`, `custo de ${c.cod.molho.codigo}`, r.custo, centDe(cel(l, 1)), 100n, cel(l, 1), brlFmt) }
  // insumos: custo médio e usado em
  const li = await tabela(page, '/cozinha/insumos')
  const raizes = Object.keys(c.fichas).map((k) => ({ k, r: custoPrato(c, k) }))
  for (const k of ['farinha', 'camarao', 'leite']) {
    const cod = c.cod[k].codigo
    const l = linhaDo(li, cod)
    const tela = `/cozinha/insumos (${rot})`
    if (!l) { conferir(tela, `linha do insumo ${cod}`, 'linha', 'sem linha', await print(page, `insumos-${rot}`)); continue }
    const nc = numCasas(cel(l, 1))
    conferirNum(tela, `custo médio de ${cod} (${k})`, cmcDe(c, k), nc?.n ?? null, nc?.div ?? 100n, cel(l, 1), (e) => `R$ ${e}`)
    const usos = raizes.filter((x) => x.r.folhas.includes(c.cod[k].codigoProduto))
    const nPr = usos.filter((x) => x.k !== 'molho').length
    const nPp = usos.filter((x) => x.k === 'molho').length
    const usado = cel(l, 3)
    conferir(tela, `usado em quantos pratos: ${cod} (${k})`, String(nPr), String(Number((usado.match(/(\d+)\s+pratos?/) ?? [])[1] ?? 0)))
    conferir(tela, `usado em quantas preparações: ${cod} (${k})`, String(nPp), String(Number((usado.match(/(\d+)\s+preparaç/) ?? [])[1] ?? 0)))
  }
  // ficha de cada prato
  for (const k of ['moqueca', 'farofa']) {
    const r = custoPrato(c, k)
    const rota = `/cozinha/pratos/${c.cod[k].codigoProduto}`
    await ir(page, rota)
    const tx = await textoMain(page)
    const pg = await print(page, `ficha-${k}-${rot}`)
    const tela = `${rota} (${rot})`
    conferirNum(tela, `custo do prato na ficha de ${k}`, r.custo, centDe(depoisDe(tx, 'Custo do prato') ?? ''), 100n, depoisDe(tx, 'Custo do prato') ?? '(sem)', brlFmt, pg)
    if (pr(k)) {
      conferirNum(tela, `CMV (preço no salão) de ${k}`, cmvDoPrato(r.custo, pr(k)), pctDe(depoisDe(tx, 'Preço no salão') ?? ''), 1000n, depoisDe(tx, 'Preço no salão') ?? '(sem)', pctFmt, pg)
      conferirNum(tela, `sobra por venda de ${k}`, sobraSalao(pr(k)!, r.custo, t), centDe(depoisDe(tx, 'Sobra por venda') ?? ''), 100n, depoisDe(tx, 'Sobra por venda') ?? '(sem)', brlFmt, pg)
    }
    const ls = tx.split('\n').map((x) => x.trim()).filter(Boolean)
    const idx = ls.map((l, i) => (/^Preço para a meta/.test(l) ? i : -1)).filter((i) => i >= 0)
    if (idx.length >= 2) {
      conferirNum(tela, `preço p/ meta (salão) de ${k}`, precoSugeridoSalao(r.custo, t.meta), centDe(ls[idx[0] + 1] ?? ''), 100n, ls[idx[0] + 1] ?? '', brlFmt, pg)
      conferirNum(tela, `preço p/ meta (delivery) de ${k}`, precoSugeridoDelivery(r.custo, t), centDe(ls[idx[1] + 1] ?? ''), 100n, ls[idx[1] + 1] ?? '', brlFmt, pg)
    } else conferir(tela, `dois "Preço para a meta" em ${k}`, '2', String(idx.length), pg)
  }
  void g; void dec2
}

async function blocoEditar(browser: Browser, c: Cen) {
  const s = await entrar(browser, c.loja, 'dono')
  if (!s) return
  const { page } = s
  // 1) nova entrada de custo da farinha: média ponderada
  c.entradas.farinha.push({ qtd: '10', custo: '14' })
  await entradaEstoque(page, c.cod.farinha, '10', '14,00')
  await verificarCustos(page, c, 'depois da 2ª entrada da farinha')
  // 2) edita a ficha da moqueca: camarão 0,25 -> 0,30 e perda 10 -> 8
  { const it = c.fichas.moqueca.itens[1]; it.qtd = '0.3'; it.perda = '8'
    await ir(page, `/produto?q=${c.cod.moqueca.codigo}`)
    await page.locator('button[aria-label="Estrutura"]').first().click()
    const dlg = page.getByRole('dialog')
    await dlg.getByRole('button', { name: 'Editar' }).click()
    await page.waitForTimeout(500)
    const linha = dlg.locator('tbody tr').nth(1)
    await linha.locator('input').nth(0).fill('0,3')
    await linha.getByPlaceholder('0', { exact: true }).fill('8')
    const t = await toastDepois(page, () => dlg.getByRole('button', { name: 'Salvar ficha' }).click())
    if (!/salva/i.test(t)) falha('tela-quebrada', '/produto', 'editar a ficha da moqueca', 'Ficha técnica salva', t || 'sem aviso', await print(page, 'editar-ficha'))
  }
  await verificarCustos(page, c, 'depois de editar a ficha da moqueca')
  await s.ctx.close()
}

lojaAtual = ''
const browser = await chromium.launch({ channel: 'chrome' })
for (const loja of lojasRodar) {
  lojaAtual = NOMES[loja] ?? `Loja ${loja}`
  if (BLOCOS.has('criar')) {
    const c = await blocoCriar(browser, loja)
    if (c) {
      const s = await entrar(browser, loja, 'dono')
      if (s) { await verificarCustos(s.page, c, 'depois de criar'); await s.ctx.close() }
      if (BLOCOS.has('editar')) await blocoEditar(browser, c)
    }
  }
}
await browser.close()
console.log('conferencias', conferencias); console.log(JSON.stringify(falhas, null, 1))
await db.end()
process.exit(0)
void [custoDoPrato, precoSugeridoSalao, precoSugeridoDelivery, sobraSalao, cmvDoPrato, situacaoDoPrato, precoReal, custoMedioDeEntradas, contaItemCardapioGab, resumoCardapioGab, contaEventoGab, explosaoEventoGab, linhaCompraGab, saldoDepoisDaBaixaGab, crypto, valoresInvalidos, brBR, numFmt, qtdDe, centDe, numCasas, pctDe, depoisDe, textoMain, pctFmt, conferir, evid, achados, conferencias, textoGab, ordenarFalhas, formatarListaFalhas, conferirNum, brlFmt, ORIGEM]
void ({} as FichaGab | TaxasGab | CanalGab | undefined)
