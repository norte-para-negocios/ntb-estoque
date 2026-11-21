// Robô da Norte Cozinha oficial, parte que ESCREVE (ticket 23): usa a tela como uma pessoa, SÓ na cópia local.
// Entra como dono na ODARA (15) e no laboratório (19) e cria, pela tela: 3 insumos (com entrada de estoque e custo), 1 preparação
// e 2 pratos (cadastro + ficha com fator de correção e perda), edita (nova entrada de custo, ficha, preço, nome), monta cardápios
// (salão e delivery, preço próprio por item e porções) e eventos (reserva de insumo, lista de produção e de compras, finalizar com
// consumo real e dar baixa no estoque). Cada número da tela é conferido contra o gabarito (cozinha-gabarito.ts), refeito a partir do
// que o robô digitou, não do que o ERP calcula. No fim confere o que gerente e estoquista conseguem fazer na /cozinha.
// Sertão (Omie): sem fichas na cópia, só se registra o limite (nenhuma ficha é inventada). Mas o robô CRIA um cardápio de teste na loja 4
// (pela tela, para ver o seletor de pratos vazio) e, no bloco de cargos, cria cardápio/evento pelas ações do servidor em cada loja.
// NUNCA toca produção: trava local (trava.ts), Omie bloqueado, só 127.0.0.1:3107. A leitura do banco é por sessão read-only; a ÚNICA escrita
// direta é por `docker exec psql` na cópia local: liberar e depois remover/restaurar a assinatura do módulo Cozinha (plataforma_assinaturas).
// No fim roda `local.sh resetar` e prova, por foto do banco, que a cópia voltou ao estado inicial (ROBO_SEM_RESET=1 pula). Sai com 1 se houver
// falha ou se a volta ao estado inicial não for provada.
// Uso: npm run robo:cozinha-escrita   (saída em .local-data/robo-cozinha-escrita/<rodada>/, fora do git)
//      ROBO_COMPARAR_FOTO=<caminho/foto.json> npm run robo:cozinha-escrita   (só compara a foto do banco com a de antes e sai)
// Variáveis: ROBO_LOJAS=15,19 (filtra), ROBO_BLOCOS=criar,editar,cardapio,evento,baixa,cargos,sertao (filtra os blocos), ROBO_SEM_RESET=1.
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { execFileSync, spawnSync } from 'node:child_process'
import pg from 'pg'
import { chromium, type Page, type BrowserContext, type Browser } from 'playwright'
import { verificarTravaLocal } from './trava.ts'
import { saldoPorLedger, fmtDec } from './saldo-gabarito.ts'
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
const lojasPedidas = (process.env.ROBO_LOJAS ?? '15,19').split(',').map((s) => Number(s.trim())).filter((n) => Number.isFinite(n) && n > 0)
const lojasRodar = lojasPedidas.filter((n) => logins.has(`${n}:dono`))
const BLOCOS = new Set((process.env.ROBO_BLOCOS ?? 'criar,editar,cardapio,evento,baixa,cargos,sertao').split(',').map((s) => s.trim()))
const ID_RODADA = process.env.ROBO_RODADA ?? new Date().toISOString().replace(/[:.]/g, '-')
const SAIDA = path.join(RAIZ, '.local-data', 'robo-cozinha-escrita', ID_RODADA)
fs.mkdirSync(path.join(SAIDA, 'prints'), { recursive: true })

const abrirBanco = async () => { const c = new pg.Client({ host: '127.0.0.1', port: PORTA_PG_LOCAL, user: 'postgres', password: senhaPg, database: 'postgres', options: '-c default_transaction_read_only=on' }); await c.connect(); return c }
let db = await abrirBanco()
const q = async <T = Record<string, string>>(sql: string, args: unknown[] = []) => (await db.query({ text: sql, values: args })).rows as T[]

// ---- Foto do banco (antes e depois do reset) ----
const TABELAS_FOTO = ['custo_cardapio_config', 'custo_cardapios', 'custo_cardapio_itens', 'custo_eventos', 'custo_evento_itens', 'custo_receita_info', 'fichas_tecnicas', 'ficha_tecnica_itens',
  'produtos', 'estoque_movimentos', 'estoque_saldos', 'estoque_custos', 'estrutura_produto_cache', 'posicao_estoques', 'notas_fiscais', 'integration_attempts', 'movimentos', 'auditoria', 'plataforma_assinaturas']
async function foto(): Promise<Record<string, string>> {
  const f: Record<string, string> = {}
  for (const t of TABELAS_FOTO) {
    if (!(await q('select to_regclass($1)::text r', [`public.${t}`]))[0].r) continue
    f[t] = (await q(`select count(*)::text c from public.${t}`))[0].c
  }
  const hash = async (tab: string) => (await q(`select md5(coalesce(string_agg(t::text, ',' order by t::text),'')) c from public.${tab} t`))[0].c
  for (const t of ['custo_eventos', 'custo_evento_itens', 'custo_cardapios', 'custo_cardapio_itens', 'custo_receita_info', 'produtos', 'fichas_tecnicas', 'ficha_tecnica_itens', 'estoque_saldos', 'estoque_custos', 'plataforma_assinaturas'])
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
/** Bloco que não pôde rodar: vira falha (gravidade 2), nunca só uma nota. */
const naoProvado = (tela: string, passo: string, motivo: string, print = '') => falha('tela-quebrada', tela, `NÃO PROVADO: ${passo}`, 'bloco executado e conferido', motivo, print)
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
  if (!lg) { achados.push(`${NOMES[loja]}: sem login de ${cargo} na cópia`); naoProvado('/login', `entrar como ${cargo} em ${NOMES[loja] ?? loja}`, `sem login de ${cargo} nesta loja em .local-data/logins.txt`); return null }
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
  const textoAntes = antes > 0 ? norm(await alvo.last().innerText().catch(() => '')) : ''
  await acao()
  const fim = Date.now() + ms
  while (Date.now() < fim) {
    const n = await alvo.count()
    // aviso NOVO: mais avisos do que antes, ou o último aviso mudou de texto (o velho pode ter saído ao mesmo tempo)
    if (n > antes || (n > 0 && norm(await alvo.last().innerText().catch(() => '')) !== textoAntes)) { await page.waitForTimeout(250); return norm(await alvo.last().innerText().catch(() => '')) }
    await page.waitForTimeout(200)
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
  // 3) edita o preço da moqueca no cadastro (62,90 -> 70,00) e o nome da farinha
  c.preco.moqueca = '70'
  { await ir(page, `/produto?q=${c.cod.moqueca.codigo}`)
    await page.locator('button[aria-label="Editar produto"]').first().click()
    const dlg = page.getByRole('dialog')
    await dlg.getByPlaceholder('0,00').first().fill('70,00')
    const t = await toastDepois(page, () => dlg.getByRole('button', { name: 'Salvar', exact: true }).click())
    if (toastErro(t) || !t) falha('tela-quebrada', '/produto', 'editar o preço da moqueca', 'produto salvo', t || 'sem aviso', await print(page, 'editar-preco')) }
  { const novo = `${c.nomes.farinha} (trigo)`
    await ir(page, `/produto?q=${c.cod.farinha.codigo}`)
    await page.waitForTimeout(800)
    await page.locator('button[aria-label="Editar produto"]').first().click()
    await page.waitForTimeout(1500)
    const dlg = page.getByRole('dialog')
    await dlg.locator('input').first().fill(novo)
    const t = await toastDepois(page, () => dlg.getByRole('button', { name: 'Salvar', exact: true }).click())
    if (toastErro(t) || !t) falha('tela-quebrada', '/produto', 'renomear a farinha', 'produto salvo', t || 'sem aviso', await print(page, 'editar-nome'))
    const li = await tabela(page, '/cozinha/insumos')
    conferir('/cozinha/insumos', 'nome novo do insumo aparece na lista', 'sim', cel(linhaDo(li, c.cod.farinha.codigo), 0).includes('(trigo)') ? 'sim' : 'não', await print(page, 'insumos-renomeado'))
    c.nomes.farinha = novo }
  await verificarCustos(page, c, 'depois de editar preço e nome')
  await s.ctx.close()
}

// ---- Cardápios ----
type ItemCard = { k: string; proprio: string | null; porcoes: string }
const itemGab = (c: Cen, i: ItemCard) => { const r = custoPrato(c, i.k); return { custo: r.custo, semCusto: r.semCusto, suspeitos: r.suspeitos, precoCadastro: c.preco[i.k] ?? null, precoProprio: i.proprio, porcoes: i.porcoes } }

async function cardapioId(nomeC: string, loja: number): Promise<string | null> {
  return (await q<{ id: string }>('select id from custo_cardapios where loja_id=$1 and nome=$2 order by id desc limit 1', [loja, nomeC]))[0]?.id ?? null
}
async function verificarCardapio(page: Page, c: Cen, id: string, canal: CanalGab, itens: ItemCard[], rot: string) {
  const t = await taxasDaLoja(c.loja)
  const rota = `/cozinha/cardapios/${id}`
  await ir(page, rota)
  const tx = await textoMain(page)
  const pg = await print(page, `cardapio-${rot}`)
  const tela = `${rota} (${rot})`
  const r = resumoCardapioGab(itens.map((i) => itemGab(c, i)), canal, t)
  conferirNum(tela, 'CMV do cardápio', r.cmvCardapio, pctDe(depoisDe(tx, 'CMV do cardápio') ?? ''), 1000n, depoisDe(tx, 'CMV do cardápio') ?? '(sem)', pctFmt, pg)
  conferirNum(tela, 'Custo do conjunto', r.custoTotal, centDe(depoisDe(tx, 'Custo do conjunto') ?? ''), 100n, depoisDe(tx, 'Custo do conjunto') ?? '(sem)', brlFmt, pg)
  conferirNum(tela, 'Venda', r.vendaTotal, centDe(depoisDe(tx, 'Venda') ?? ''), 100n, depoisDe(tx, 'Venda') ?? '(sem)', brlFmt, pg)
  conferirNum(tela, 'Margem', r.margem, centDe(depoisDe(tx, 'Margem') ?? ''), 100n, depoisDe(tx, 'Margem') ?? '(sem)', brlFmt, pg)
  const roiTxt = depoisDe(tx, 'ROI') ?? ''
  const roi = roiTxt.replace(SP, ' ').match(/(-?[\d.]+),(\d)/)
  conferirNum(tela, 'ROI', r.roi, roi ? BigInt(roi[1].replace(/\./g, '') + roi[2]) : null, 10n, roiTxt, numFmt, pg)
  const rotSobra = canal === 'delivery' ? 'Sobra depois do app, cartão e imposto' : 'Sobra depois do cartão e imposto'
  conferirNum(tela, 'Sobra depois das taxas', r.sobraTotal, centDe(depoisDe(tx, rotSobra) ?? ''), 100n, depoisDe(tx, rotSobra) ?? '(sem)', brlFmt, pg)
  conferir(tela, 'Acima da meta', String(r.acima), String(Number(depoisDe(tx, 'Acima da meta') ?? NaN)), pg)
  conferir(tela, 'Perto do limite', String(r.atencao), String(Number(depoisDe(tx, 'Perto do limite') ?? NaN)), pg)
  conferir(tela, 'Sem preço', String(r.semPreco), String(Number(depoisDe(tx, 'Sem preço') ?? NaN)), pg)
  const tipico = (tx.match(/prato típico\s+([\d.,]+%)/) ?? [])[1] ?? ''
  conferirNum(tela, 'CMV do prato típico do cardápio', r.cmvTipico, pctDe(tipico), 1000n, tipico || '(sem)', pctFmt, pg)
  // cada item: preço mostrado (próprio ou cadastro) e sobra por venda
  for (const i of itens) {
    const ct = contaItemCardapioGab(itemGab(c, i), canal, t)
    const campo = page.getByLabel(`Preço de ${c.nomes[i.k]} neste cardápio`)
    if ((await campo.count()) === 0) { falha('tela-quebrada', tela, `campo de preço de ${i.k} existe no cardápio`, 'campo "Preço de ... neste cardápio"', 'campo não existe na tela', pg); continue }
    const mostrado = await campo.first().inputValue()
    if (i.proprio) conferirNum(tela, `preço próprio de ${i.k}`, i.proprio, centDe(`R$ ${mostrado}`), 100n, mostrado, brlFmt, pg)
    else conferir(tela, `preço de ${i.k} em branco (usa o cadastro)`, '', mostrado, pg)
    const linha = page.locator('li', { has: page.getByLabel(`Preço de ${c.nomes[i.k]} neste cardápio`) }).first()
    const ltx = await linha.innerText().catch(() => '')
    const lsx = ltx.split('\n').map((x) => x.trim()).filter(Boolean)
    const iSobra = lsx.findIndex((x) => /^Sobra\/(venda|pedido)$/.test(x))
    conferirNum(tela, `sobra por venda de ${i.k}`, ct.sobra, centDe(lsx[iSobra + 1] ?? ''), 100n, lsx[iSobra + 1] ?? '(sem)', brlFmt, pg)
  }
}

async function adicionarPrato(page: Page, c: Cen, k: string): Promise<void> {
  await page.getByRole('button', { name: /Adicionar prato/ }).first().click()
  const dlg = page.getByRole('dialog')
  await dlg.getByPlaceholder('Buscar pelo nome ou código').fill(c.nomes[k])
  await dlg.getByRole('button', { name: new RegExp(c.nomes[k]) }).first().click()
  await page.waitForTimeout(1200)
  await dlg.getByRole('button', { name: 'Pronto' }).click()
  await page.waitForTimeout(400)
}

async function blocoCardapio(browser: Browser, c: Cen) {
  const s = await entrar(browser, c.loja, 'dono')
  if (!s) return
  const { page } = s
  const nomeC = `ROBO23 Salao ${TAG}`
  await ir(page, '/cozinha/cardapios')
  await page.getByRole('button', { name: 'Novo cardápio' }).first().click()
  { const dlg = page.getByRole('dialog')
    await dlg.getByPlaceholder('Ex.: Almoço executivo').fill(nomeC)
    await dlg.getByText('Salão', { exact: true }).click().catch(() => {})
    await dlg.getByRole('button', { name: 'Criar' }).click()
    await page.waitForURL(/\/cozinha\/cardapios\/\d+/, { timeout: 30000 }).catch(() => {}) }
  const id = await cardapioId(nomeC, c.loja)
  if (!id) { falha('tela-quebrada', '/cozinha/cardapios', 'criar cardápio', 'cardápio criado', 'não gravou', await print(page, 'cardapio-criar')); await s.ctx.close(); return }
  const itens: ItemCard[] = [{ k: 'moqueca', proprio: '75', porcoes: '1' }, { k: 'farofa', proprio: null, porcoes: '2' }]
  await adicionarPrato(page, c, 'moqueca')
  await adicionarPrato(page, c, 'farofa')
  const preco = page.getByLabel(`Preço de ${c.nomes.moqueca} neste cardápio`)
  await preco.fill('75,00'); await preco.press('Enter'); await page.waitForTimeout(1200)
  const por = page.getByLabel(`Porções de ${c.nomes.farofa} no cardápio`)
  await por.fill('2'); await por.press('Enter'); await page.waitForTimeout(1200)
  await verificarCardapio(page, c, id, 'salao', itens, 'salão: preço próprio e porções')
  // o preço próprio não pode mexer no cadastro
  const cad = (await q<{ v: string }>('select valor_unitario v from produtos where loja_id=$1 and codigo_produto=$2', [c.loja, c.cod.moqueca.codigoProduto]))[0]?.v
  conferir(`/cozinha/cardapios/${id}`, 'preço próprio não altera o preço do cadastro da moqueca', decGab(c.preco.moqueca).toString(), decGab(cad ?? '0').toString())
  // edita: nome e canal delivery, e preço próprio da farofa
  { await page.getByRole('button', { name: 'Editar' }).first().click()
    const dlg = page.getByRole('dialog')
    await dlg.getByPlaceholder('Ex.: Almoço executivo').fill(`${nomeC} delivery`)
    await dlg.getByText('Delivery', { exact: true }).click()
    await dlg.getByRole('button', { name: 'Salvar' }).click()
    await page.waitForTimeout(1500) }
  conferir('/cozinha/cardapios', 'nome e canal gravados', 'delivery', (await q<{ canal: string }>('select canal from custo_cardapios where id=$1', [id]))[0]?.canal ?? '')
  const p2 = page.getByLabel(`Preço de ${c.nomes.farofa} neste cardápio`)
  await p2.fill('39,90'); await p2.press('Enter'); await page.waitForTimeout(1200)
  itens[1].proprio = '39.9'
  await verificarCardapio(page, c, id, 'delivery', itens, 'delivery: canal trocado e preço da farofa')
  // volta o preço da farofa para o cadastro (campo vazio)
  await p2.fill(''); await p2.press('Enter'); await page.waitForTimeout(1200)
  itens[1].proprio = null
  await verificarCardapio(page, c, id, 'delivery', itens, 'delivery: farofa volta ao preço do cadastro')
  await s.ctx.close()
}

// ---- Eventos ----
type EvItem = { k: string; ppc: string }
type Ev = { id?: string; nome: string; conv: number; folga: string; preco: string | null; status: string; data: string; itens: EvItem[]; finalizado?: boolean }
const hojeMais = (d: number) => new Date(Date.now() + d * 864e5).toLocaleDateString('en-CA', { timeZone: 'America/Bahia' })
const pedidosDe = (e: Ev) => e.itens.map((i) => ({ prato: i.k, porcoes: textoGab(decGab(i.ppc) * BigInt(e.conv) * (100n * 10n ** 9n + decGab(e.folga)) / (100n * 10n ** 9n)) }))

async function saldosDaLoja(loja: number): Promise<Record<string, string>> {
  const r = await q<{ c: string; s: string }>('select codigo_produto c, coalesce(sum(saldo),0)::text s from estoque_saldos where loja_id=$1 group by 1', [loja])
  return Object.fromEntries(r.map((x) => [x.c, x.s]))
}

async function verificarEvento(page: Page, c: Cen, e: Ev, todos: Ev[], rot: string) {
  const t = await taxasDaLoja(c.loja)
  const g = gabDe(c)
  const rota = `/cozinha/eventos/${e.id}`
  await ir(page, rota)
  const tx = await textoMain(page)
  const pg = await print(page, `evento-${rot}`)
  const tela = `${rota} (${rot})`
  const custoPorcao = e.itens.map((i) => ({ porcoesPorConvidado: i.ppc, custoPorPorcao: custoPrato(c, i.k).custo }))
  const r = contaEventoGab(e.conv, custoPorcao, t.meta, e.preco, e.folga)
  conferirNum(tela, 'Custo por pessoa', r.custoPorPessoa, centDe(depoisDe(tx, 'Custo por pessoa') ?? ''), 100n, depoisDe(tx, 'Custo por pessoa') ?? '(sem)', brlFmt, pg)
  conferirNum(tela, 'Custo da comida (com folga)', r.custoTotal, centDe(depoisDe(tx, 'Custo da comida') ?? ''), 100n, depoisDe(tx, 'Custo da comida') ?? '(sem)', brlFmt, pg)
  conferirNum(tela, 'Receita', r.receita, centDe(depoisDe(tx, 'Receita') ?? ''), 100n, depoisDe(tx, 'Receita') ?? '(sem)', brlFmt, pg)
  const rotSug = tx.split('\n').map((x) => x.trim()).find((x) => /^Preço sugerido por pessoa/.test(x)) ?? ''
  conferirNum(tela, 'Preço sugerido por pessoa', r.sugerido, centDe(depoisDe(tx, rotSug) ?? ''), 100n, depoisDe(tx, rotSug) ?? '(sem)', brlFmt, pg)
  conferirNum(tela, 'Lucro do evento', r.sobra, centDe(depoisDe(tx, 'Lucro do evento') ?? depoisDe(tx, 'Prejuízo do evento') ?? ''), 100n, depoisDe(tx, 'Lucro do evento') ?? '(sem)', brlFmt, pg)
  const m = tx.replace(SP, ' ').match(/margem\s+(-?[\d.]+,\d)%\s+·\s+CMV\s+(-?[\d.]+,\d)%/)
  const pc = (v: string | undefined) => (v ? BigInt(v.replace(/\./g, '').replace(',', '')) : null)
  conferirNum(tela, 'margem', r.margem, pc(m?.[1]), 1000n, m?.[0] ?? '(sem)', pctFmt, pg)
  conferirNum(tela, 'CMV do evento', r.cmv, pc(m?.[2]), 1000n, m?.[0] ?? '(sem)', pctFmt, pg)
  // produção e compras
  const ex = explosaoEventoGab(g.fichas, pedidosDe(e).map((p) => ({ prato: c.cod[p.prato].codigoProduto, porcoes: p.porcoes })))
  const saldos = await saldosDaLoja(c.loja)
  const hoje = hojeMais(0)
  const outros = todos.filter((o) => o.id !== e.id && o.status === 'confirmado' && !o.finalizado && (o.data === '' || o.data >= hoje))
  const reserva: Record<string, bigint> = {}
  for (const o of outros) {
    const eo = explosaoEventoGab(g.fichas, pedidosDe(o).map((p) => ({ prato: c.cod[p.prato].codigoProduto, porcoes: p.porcoes })))
    for (const [cod, qv] of eo.insumos) reserva[cod] = (reserva[cod] ?? 0n) + decGab(qv)
  }
  const prod = await page.locator('#producao li').allInnerTexts()
  for (const i of e.itens) {
    const esperadas = textoGab(decGab(i.ppc) * BigInt(e.conv))
    const l = prod.find((x) => x.includes(c.nomes[i.k]))
    const mm = (l ?? '').replace(SP, ' ').match(/([\d.]+(?:,\d+)?)\s+porç/)
    conferirNum(tela, `produção: porções de ${i.k}`, esperadas, mm ? BigInt(mm[1].replace(/\./g, '').replace(',', '')) : null, mm?.[1].includes(',') ? 10n ** BigInt(mm[1].split(',')[1].length) : 1n, l ?? '(sem linha)', numFmt, pg)
  }
  for (const [cod, qv] of ex.preparacoes) {
    const k = Object.keys(c.cod).find((x) => c.cod[x].codigoProduto === cod)!
    const l = prod.find((x) => x.includes(c.nomes[k]))
    const nq = qtdBase((l ?? '').split('\n').map((x) => x.trim()).filter(Boolean).slice(-1)[0] ?? '')
    conferirNum(tela, `produção: quantidade da preparação ${k}`, qv, nq?.n ?? null, nq?.div ?? 1n, l ?? '(sem linha)', numFmt, pg)
  }
  const heads = await page.locator('#compras thead th').allInnerTexts()
  const temOutros = heads.some((h) => /Outros eventos/.test(h))
  const esperaOutros = Object.values(reserva).some((v) => v > 0n)
  conferir(tela, 'coluna "Outros eventos" só quando outro evento reserva', String(esperaOutros), String(temOutros), pg)
  const comp = await page.locator('#compras tbody tr').evaluateAll((trs) => trs.map((tr) => [...tr.querySelectorAll('td')].map((td) => (td as HTMLElement).innerText)))
  for (const [cod, qv] of ex.insumos) {
    const k = Object.keys(c.cod).find((x) => c.cod[x].codigoProduto === cod)!
    const l = comp.find((x) => (x[0] ?? '').includes(c.nomes[k]))
    if (!l) { conferir(tela, `compras: linha de ${k}`, 'linha', 'sem linha', pg); continue }
    const lc = linhaCompraGab(qv, saldos[cod] ?? '0', textoGab(reserva[cod] ?? 0n), cmcDe(c, k))
    const col = (n: number) => (l[n] ?? '').replace(/\s+/g, ' ').trim()
    let i = 1
    const b = qtdBase(col(i++)); conferirNum(tela, `compras: precisa de ${k}`, qv, b?.n ?? null, b?.div ?? 1n, col(1), numFmt, pg)
    const es = qtdBase(col(i++)); conferirNum(tela, `compras: em estoque de ${k}`, textoGab(dec2(saldos[cod] ?? '0') > 0n ? dec2(saldos[cod] ?? '0') : 0n), es?.n ?? null, es?.div ?? 1n, col(2), numFmt, pg)
    if (temOutros) {
      const cTxt = col(i++)
      if ((reserva[cod] ?? 0n) > 0n) { const o = qtdBase(cTxt.replace('−', '').replace('-', '')); conferirNum(tela, `compras: reservado por outros eventos de ${k}`, textoGab(reserva[cod] ?? 0n), o?.n ?? null, o?.div ?? 1n, cTxt, numFmt, pg) }
      else conferir(tela, `compras: nada reservado por outros eventos de ${k} (célula vazia)`, '', cTxt, pg) // a tela deixa a célula vazia quando é zero
    }
    const dTxt = col(i++)
    const dNeg = /^[−-]/.test(dTxt)
    const d = qtdBase(dTxt.replace('−', '').replace('-', ''))
    conferirNum(tela, `compras: disponível de ${k}`, lc.disponivel, d ? (dNeg ? -d.n : d.n) : null, d?.div ?? 1n, dTxt, numFmt, pg)
    const fTxt = col(i++)
    if (dec2(lc.falta) === 0n) conferir(tela, `compras: ${k} coberto`, 'coberto', fTxt, pg)
    else { const f = qtdBase(fTxt); conferirNum(tela, `compras: falta comprar de ${k}`, lc.falta, f?.n ?? null, f?.div ?? 1n, fTxt, numFmt, pg)
      const cu = col(i++); conferirNum(tela, `compras: custo da compra de ${k}`, lc.custo, centDe(cu), 100n, cu, brlFmt, pg) }
  }
}

async function criarEvento(page: Page, c: Cen, e: Ev): Promise<boolean> {
  await ir(page, '/cozinha/eventos')
  await page.getByRole('button', { name: 'Novo evento' }).first().click()
  const dlg = page.getByRole('dialog')
  await dlg.getByPlaceholder('Ex.: Casamento Andrade').fill(e.nome)
  await dlg.locator('input[type=date]').fill(e.data)
  await dlg.locator('input[inputmode=numeric]').fill(String(e.conv))
  await dlg.getByRole('button', { name: 'Criar' }).click()
  await page.waitForURL(/\/cozinha\/eventos\/\d+/, { timeout: 30000 }).catch(() => {})
  e.id = (await q<{ id: string }>('select id from custo_eventos where loja_id=$1 and nome=$2 order by id desc limit 1', [c.loja, e.nome]))[0]?.id
  if (!e.id) { falha('tela-quebrada', '/cozinha/eventos', `criar evento ${e.nome}`, 'evento criado', 'não gravou', await print(page, 'evento-criar')); return false }
  for (const i of e.itens) {
    await adicionarPrato(page, c, i.k)
    const campo = page.getByLabel(`Porções por convidado de ${c.nomes[i.k]}`)
    await campo.fill(i.ppc.replace('.', ',')); await campo.press('Enter'); await page.waitForTimeout(1200)
  }
  await salvarCabecalho(page, e)
  return true
}
async function salvarCabecalho(page: Page, e: Ev) {
  if (e.preco) await page.getByLabel('Preço por pessoa').fill(e.preco.replace('.', ','))
  const f = Number(e.folga)
  if ([0, 5, 10, 15].includes(f)) await page.getByRole('button', { name: `${f}%`, exact: true }).click()
  else await page.getByLabel('Folga em %').fill(e.folga.replace('.', ','))
  const nomes: Record<string, string> = { orcamento: 'Orçamento', confirmado: 'Confirmado', realizado: 'Realizado', cancelado: 'Cancelado' }
  await page.locator('form').getByText(nomes[e.status], { exact: true }).click()
  const t = await toastDepois(page, () => page.getByRole('button', { name: 'Salvar', exact: true }).click())
  if (!/salvo/i.test(t)) falha('tela-quebrada', `/cozinha/eventos/${e.id}`, 'salvar evento', 'Evento salvo', t || 'sem aviso', await print(page, 'evento-salvar'))
}

async function blocoEvento(browser: Browser, c: Cen, withBaixa: boolean) {
  const s = await entrar(browser, c.loja, 'dono')
  if (!s) return
  const { page } = s
  const e1: Ev = { nome: `ROBO23 Casamento ${TAG}`, conv: 40, folga: '10', preco: '120', status: 'confirmado', data: hojeMais(30), itens: [{ k: 'moqueca', ppc: '0.5' }, { k: 'farofa', ppc: '1' }] }
  const e2: Ev = { nome: `ROBO23 Aniversario ${TAG}`, conv: 20, folga: '0', preco: '90', status: 'confirmado', data: hojeMais(20), itens: [{ k: 'moqueca', ppc: '1' }] }
  if (!(await criarEvento(page, c, e1))) { await s.ctx.close(); return }
  await verificarEvento(page, c, e1, [e1], 'evento 1 sozinho')
  if (!(await criarEvento(page, c, e2))) { await s.ctx.close(); return }
  await verificarEvento(page, c, e2, [e1, e2], 'evento 2 com o 1 reservando')
  await verificarEvento(page, c, e1, [e1, e2], 'evento 1 com o 2 reservando')
  // edita o evento 2: mais convidados e mais folga
  e2.conv = 25; e2.folga = '5'
  await ir(page, `/cozinha/eventos/${e2.id}`)
  await page.locator('input[inputmode=numeric]').first().fill('25')
  await salvarCabecalho(page, e2)
  await verificarEvento(page, c, e2, [e1, e2], 'evento 2 editado (25 convidados, folga 5%)')
  if (withBaixa) await blocoBaixa(page, c, e1, e2)
  await s.ctx.close()
}

async function blocoBaixa(page: Page, c: Cen, e1: Ev, e2: Ev) {
  const g = gabDe(c)
  const rota = `/cozinha/eventos/${e1.id}`
  // realizado para poder finalizar
  e1.status = 'realizado'
  await ir(page, rota)
  await salvarCabecalho(page, e1)
  await ir(page, rota)
  await page.getByRole('button', { name: 'Finalizar evento' }).first().click()
  const dlg = page.getByRole('dialog')
  const ex = explosaoEventoGab(g.fichas, pedidosDe(e1).map((p) => ({ prato: c.cod[p.prato].codigoProduto, porcoes: p.porcoes })))
  const nomeDe = (cod: string) => Object.keys(c.cod).find((x) => c.cod[x].codigoProduto === cod)!
  const usado: Record<string, string> = {}
  for (const [cod, qv] of ex.insumos) {
    const k = nomeDe(cod)
    const campo = dlg.getByLabel(`Usado de ${c.nomes[k]}`)
    const v = await campo.inputValue().catch(() => '')
    const previsto3 = (Math.round(Number(qv) * 1000) / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 3 })
    conferir(rota, `finalizar: previsto de ${k} já preenchido`, previsto3, v)
    usado[cod] = k === 'camarao' ? '7' : v.replace(/\./g, '').replace(',', '.')
    if (k === 'camarao') await campo.fill('7')
  }
  const t = await toastDepois(page, () => dlg.getByRole('button', { name: 'Finalizar evento' }).click())
  if (!/finalizado/i.test(t)) { falha('tela-quebrada', rota, 'finalizar evento', 'Evento finalizado', t || 'sem aviso', await print(page, 'finalizar')); return }
  e1.finalizado = true
  const fin = (await q<{ consumo_real: Record<string, number>; status: string }>('select consumo_real, status from custo_eventos where id=$1', [e1.id]))[0]
  for (const [cod, u] of Object.entries(usado)) conferir(rota, `consumo real gravado de ${nomeDe(cod)}`, textoGab(decGab(u)), textoGab(decGab(String(fin?.consumo_real?.[cod] ?? 'x'))))
  conferir(rota, 'status vira realizado', 'realizado', fin?.status ?? '')
  // baixa
  const antes = await saldosDaLoja(c.loja)
  const custosAntes = (await q<{ c: string; m: string }>('select codigo_produto c, cmc::text m from estoque_custos where loja_id=$1', [c.loja]))
  await ir(page, rota)
  await page.getByRole('button', { name: 'Dar baixa no estoque' }).first().click()
  const d2 = page.getByRole('dialog')
  const op = await d2.locator('select option').allInnerTexts()
  const cozinha = op.find((o) => /^Cozinha/.test(o))
  if (cozinha) await d2.locator('select').selectOption({ label: cozinha })
  const t2 = await toastDepois(page, () => d2.getByRole('button', { name: /Dar baixa em/ }).click(), 30000)
  if (!/baixa feita/i.test(t2)) { falha('tela-quebrada', rota, 'dar baixa', 'Baixa feita', t2 || 'sem aviso', await print(page, 'baixa')); return }
  const depois = await saldosDaLoja(c.loja)
  for (const [cod, u] of Object.entries(usado)) conferir(rota, `saldo depois da baixa de ${nomeDe(cod)}`, saldoDepoisDaBaixaGab(antes[cod] ?? '0', u), textoGab(decGab(depois[cod] ?? '0')))
  const custosDepois = await q<{ c: string; m: string }>('select codigo_produto c, cmc::text m from estoque_custos where loja_id=$1', [c.loja])
  const ord = (v: { c: string; m: string }[]) => JSON.stringify([...v].sort((a, b) => (a.c < b.c ? -1 : 1)))
  conferir(rota, 'a baixa não muda nenhum custo médio da loja', ord(custosAntes), ord(custosDepois))
  const movs = await q<{ produto: string; local: string; quantidade: string }>("select codigo_produto produto, codigo_local_estoque local, quantidade::text quantidade from estoque_movimentos where loja_id=$1 and origem='EVENTO' and ref=$2", [c.loja, `EV-${e1.id}`])
  conferir(rota, 'um movimento de saída por insumo, com a quantidade usada', JSON.stringify(Object.entries(usado).map(([k, v]) => [k, textoGab(-decGab(v))]).sort()), JSON.stringify(movs.map((m) => [m.produto, textoGab(decGab(m.quantidade))]).sort()))
  // saldo pelo gabarito do ticket 03 (ledger) contra o saldo da tabela
  const ids = Object.keys(usado)
  const led = await q<{ produto: string; local: string; quantidade: string }>('select codigo_produto produto, codigo_local_estoque local, quantidade::text quantidade from estoque_movimentos where loja_id=$1 and codigo_produto = any($2::bigint[])', [c.loja, ids])
  const porLedger = saldoPorLedger(led.map((m) => ({ produto: Number(m.produto), local: Number(m.local), quantidade: m.quantidade })))
  const porProd: Record<string, bigint> = {}
  for (const [k, v] of porLedger) { const pr = k.split(':')[0]; porProd[pr] = (porProd[pr] ?? 0n) + v }
  for (const cod of ids) conferir(rota, `saldo do ledger (gabarito do ticket 03) bate com o saldo de ${nomeDe(cod)}`, textoGab(decGab(depois[cod] ?? '0')), fmtDec(porProd[cod] ?? 0n))
  // evento 2 deixa de ser disputado pelo 1 e usa o saldo novo
  await verificarEvento(page, c, e2, [e1, e2], 'evento 2 depois da baixa do evento 1')
  // reabrir não pode mais aparecer
  await ir(page, rota)
  conferir(rota, 'depois da baixa não há botão Reabrir', '0', String(await page.getByRole('button', { name: 'Reabrir' }).count()))
}

lojaAtual = ''
// ---- Cargos: o que gerente e estoquista conseguem na /cozinha ----
type AcaoCapturada = { id: string; url: string }
/** Faz como o dono pela tela e guarda o identificador de duas ações do servidor, para repetir com outro cargo (endereço direto). */
async function capturarAcoes(browser: Browser, loja: number): Promise<{ criarCardapio?: AcaoCapturada; criarEvento?: AcaoCapturada; dono: Sessao | null }> {
  const s = await entrar(browser, loja, 'dono')
  const out: { criarCardapio?: AcaoCapturada; criarEvento?: AcaoCapturada; dono: Sessao | null } = { dono: s }
  if (!s) return out
  const { page } = s
  let ultima: AcaoCapturada | undefined
  page.on('request', (rq) => { const h = rq.headers()['next-action']; if (h && rq.method() === 'POST') ultima = { id: h, url: rq.url() } })
  await ir(page, '/cozinha/cardapios')
  await page.getByRole('button', { name: 'Novo cardápio' }).first().click()
  { const dlg = page.getByRole('dialog'); await dlg.getByPlaceholder('Ex.: Almoço executivo').fill(`ROBO23 Cargo ${TAG}`); ultima = undefined
    await dlg.getByRole('button', { name: 'Criar' }).click(); await page.waitForURL(/\/cozinha\/cardapios\/\d+/, { timeout: 30000 }).catch(() => {}); out.criarCardapio = ultima }
  await ir(page, '/cozinha/eventos')
  await page.getByRole('button', { name: 'Novo evento' }).first().click()
  { const dlg = page.getByRole('dialog'); await dlg.getByPlaceholder('Ex.: Casamento Andrade').fill(`ROBO23 Cargo ${TAG}`); ultima = undefined
    await dlg.getByRole('button', { name: 'Criar' }).click(); await page.waitForURL(/\/cozinha\/eventos\/\d+/, { timeout: 30000 }).catch(() => {}); out.criarEvento = ultima }
  return out
}
async function repetirAcao(page: Page, a: AcaoCapturada, corpo: unknown[]): Promise<string> {
  const r = await page.request.post(a.url, { headers: { 'next-action': a.id, 'content-type': 'text/plain;charset=UTF-8', accept: 'text/x-component' }, data: JSON.stringify(corpo), maxRedirects: 0, timeout: 60000 }).catch((e) => e as Error)
  if (r instanceof Error) return `erro de rede: ${r.message.split('\n')[0]}`
  const tx = (await r.text().catch(() => '')).replace(/\s+/g, ' ')
  return `HTTP ${r.status()} ${(tx.match(/\{"error":"[^"]*"\}/) ?? [tx.slice(0, 120)])[0]}`
}

// ---- Assinatura do módulo (única escrita direta por SQL, só na cópia local) ----
const MARCA_ASSINATURA = 'robo ticket 23 (cópia local)'
const sql = (cmd: string) => execFileSync('docker', ['exec', '-e', `PGPASSWORD=${senhaPg}`, 'ntb-erp-local-db', 'psql', '-U', 'postgres', '-h', '127.0.0.1', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-q', '-c', cmd], { stdio: ['ignore', 'ignore', 'pipe'] })
const lit = (v: string | null) => (v == null ? 'null' : `'${v.replace(/'/g, "''")}'`)
type AssinaturaAnterior = { estado: string | null; obs: string | null } | null
const liberadas = new Map<number, AssinaturaAnterior>() // lojas com a assinatura mexida por este robô, e o que existia antes
async function lerAssinatura(loja: number): Promise<{ estado: string | null; obs: string | null }[]> {
  if (!(await q('select to_regclass($1)::text r', ['public.plataforma_assinaturas']))[0].r) return []
  return q<{ estado: string | null; obs: string | null }>("select estado, obs from plataforma_assinaturas where erp_loja_id=$1 and modulo_id='cozinha'", [loja])
}
/** Devolve a assinatura ao que era: apaga a linha que o robô criou, ou restaura o estado de uma linha que já existia. Confere por leitura. */
async function restaurarAssinatura(loja: number, anterior: AssinaturaAnterior): Promise<string | null> {
  try {
    if (anterior) sql(`update plataforma_assinaturas set estado=${lit(anterior.estado)} where erp_loja_id=${loja} and modulo_id='cozinha'`)
    else sql(`delete from plataforma_assinaturas where erp_loja_id=${loja} and modulo_id='cozinha'`)
  } catch (e) { return `o SQL de restauração falhou: ${norm(String((e as Error).message).split('\n')[0])}` }
  const resto = await lerAssinatura(loja)
  if (!anterior) return resto.length ? `sobrou ${resto.length} linha(s) de assinatura da Cozinha na loja ${loja} depois do delete` : null
  return resto.length === 1 && resto[0].estado === anterior.estado ? null : `a assinatura da Cozinha na loja ${loja} não voltou ao estado anterior (${anterior.estado})`
}
/** Início da rodada: sobra de uma rodada morta no meio (só linhas com a marca do robô) é apagada antes de tirar a foto. */
async function limparSobraDeAssinatura() {
  if (!(await q('select to_regclass($1)::text r', ['public.plataforma_assinaturas']))[0].r) return
  const sobra = await q("select erp_loja_id::text l from plataforma_assinaturas where modulo_id='cozinha' and obs=$1", [MARCA_ASSINATURA])
  if (sobra.length) { sql(`delete from plataforma_assinaturas where modulo_id='cozinha' and obs=${lit(MARCA_ASSINATURA)}`); achados.push(`Sobra de assinatura de uma rodada anterior (lojas ${sobra.map((x) => x.l).join(', ')}) apagada no início.`) }
}
let encerrando = false
async function aoReceberSinal(sinal: string) {
  if (encerrando) return
  encerrando = true
  console.error(`${sinal}: restaurando a assinatura da Cozinha antes de sair...`)
  for (const [loja, ant] of liberadas) { const r = await restaurarAssinatura(loja, ant).catch((e) => String(e)); if (r) console.error(`ATENÇÃO: ${r}`) }
  process.exit(130)
}
process.on('SIGINT', () => { void aoReceberSinal('SIGINT') })
process.on('SIGTERM', () => { void aoReceberSinal('SIGTERM') })

const NAO_ACHADO = /não encontrada|This page could not be found|NEXT_HTTP_ERROR_FALLBACK;404|NEXT_NOT_FOUND/i
/** Abre o endereço direto como uma pessoa (corpo inteiro, redirecionamentos seguidos) e diz se a Cozinha apareceu. */
async function abreEndereco(page: Page, rota: string): Promise<{ abriu: boolean; status: number; tipo: string; urlFinal: string } | Error> {
  const resp = await page.request.get(`${ORIGEM}${rota}`, { maxRedirects: 0, timeout: 90000 }).catch((e) => e as Error)
  if (resp instanceof Error) return resp
  const status = resp.status()
  const tipo = (resp.headers()['content-type'] ?? '').split(';')[0]
  if (tipo.includes('pdf')) {
    const corpo = await resp.body().catch(() => Buffer.alloc(0))
    return { abriu: status === 200 && corpo.subarray(0, 5).toString('latin1') === '%PDF-', status, tipo, urlFinal: `${ORIGEM}${rota}` }
  }
  if (status !== 200) return { abriu: false, status, tipo, urlFinal: resp.headers()['location'] ?? `${ORIGEM}${rota}` }
  const corpo = await resp.text().catch(() => '') // corpo INTEIRO: o "não encontrada" do Next pode vir bem depois dos primeiros bytes
  if (NAO_ACHADO.test(corpo)) return { abriu: false, status, tipo, urlFinal: `${ORIGEM}${rota}` }
  // confere pela tela de verdade: URL final dentro da /cozinha e texto da página
  await ir(page, rota).catch(() => 0)
  const urlFinal = page.url()
  const tx = await textoMain(page).catch(() => '')
  const abriu = new URL(urlFinal).pathname.startsWith('/cozinha') && !NAO_ACHADO.test(tx) && /Cozinha|Insumos|Preparações|Pratos|Cardápios?|Eventos?|Ficha|Guia|Estoque|Pacioli|Configurações/i.test(tx)
  return { abriu, status, tipo, urlFinal }
}

async function blocoCargos(browser: Browser, loja: number) {
  const acoes = await capturarAcoes(browser, loja)
  const ids = {
    cardapio: (await q<{ id: string }>('select id from custo_cardapios where loja_id=$1 order by id desc limit 1', [loja]))[0]?.id,
    evento: (await q<{ id: string }>('select id from custo_eventos where loja_id=$1 order by id desc limit 1', [loja]))[0]?.id,
    prato: (await q<{ c: string }>("select f.codigo_produto c from fichas_tecnicas f join produtos p on p.loja_id=f.loja_id and p.codigo_produto=f.codigo_produto where f.loja_id=$1 and f.ativa and p.tipo_item='04' order by f.id desc limit 1", [loja]))[0]?.c,
  }
  const insumo = (await q<{ c: string }>('select i.codigo_insumo c from ficha_tecnica_itens i join fichas_tecnicas f on f.id=i.ficha_id where f.loja_id=$1 and f.ativa order by i.id desc limit 1', [loja]))[0]?.c
  // blocos que dependem de achar dados na cópia: sem eles a prova fica incompleta (falha, não nota)
  if (!acoes.criarCardapio) naoProvado('ação direta criarCardapio', 'capturar o identificador da ação do servidor criarCardapio', 'a ação não foi capturada: o furo pelas ações não foi testado nesta loja')
  if (!acoes.criarEvento) naoProvado('ação direta criarEvento', 'capturar o identificador da ação do servidor criarEvento', 'a ação não foi capturada: o furo pelas ações não foi testado nesta loja')
  if (!ids.prato) naoProvado('/cozinha/pratos/<id>', 'achar um prato com ficha na loja para testar ficha, foto e PDF', 'nenhum prato com ficha ativa: rotas com prato e a rota de foto não foram testadas')
  if (!ids.cardapio) naoProvado('/cozinha/cardapios/<id>', 'achar um cardápio na loja', 'nenhum cardápio: rotas de cardápio e PDF não foram testadas')
  if (!ids.evento) naoProvado('/cozinha/eventos/<id>', 'achar um evento na loja', 'nenhum evento: rotas de evento e PDF não foram testadas')
  if (!insumo) naoProvado('/cozinha/insumos/<id>', 'achar um insumo com ficha na loja', 'nenhum insumo em ficha ativa: a ficha do insumo não foi testada')
  const rotas = ['/cozinha', '/cozinha/insumos', '/cozinha/preparacoes', '/cozinha/pratos', '/cozinha/guia', '/cozinha/cardapios', '/cozinha/estoque', '/cozinha/eventos', '/cozinha/pacioli', '/cozinha/configuracoes',
    ids.prato ? `/cozinha/pratos/${ids.prato}` : '', insumo ? `/cozinha/insumos/${insumo}` : '', ids.cardapio ? `/cozinha/cardapios/${ids.cardapio}` : '', ids.evento ? `/cozinha/eventos/${ids.evento}` : '',
    ids.prato ? `/cozinha/pratos/${ids.prato}/ficha` : '', ids.prato ? `/cozinha/pratos/${ids.prato}/ficha?cozinha=1` : '', ids.cardapio ? `/cozinha/cardapios/${ids.cardapio}/pdf` : '', ids.cardapio ? `/cozinha/cardapios/${ids.cardapio}/pdf?interno=1` : '', ids.evento ? `/cozinha/eventos/${ids.evento}/pdf` : ''].filter(Boolean)
  // controles com o dono: o MESMO teste de "abriu" tem que dar verdadeiro para quem pode (senão o teste do furo não vale nada)
  if (acoes.dono) {
    cargoAtual = 'dono'
    const nao: string[] = []
    for (const r of rotas) {
      const x = await abreEndereco(acoes.dono.page, r)
      conferencias++
      if (x instanceof Error) nao.push(`${r} (${norm(x.message.split('\n')[0])})`)
      else if (!x.abriu) nao.push(`${r} (HTTP ${x.status} ${x.tipo}, url final ${x.urlFinal})`)
    }
    conferir('endereço direto (controle)', 'dono abre todas as rotas da Cozinha pelo endereço direto (o teste de "abriu" reconhece uma tela aberta)', 'todas abriram', nao.length ? `não abriram: ${nao.join('; ')}` : 'todas abriram')
  } else naoProvado('endereço direto (controle)', 'dono abre as rotas da Cozinha pelo endereço direto', 'sem sessão do dono: o teste de "abriu" ficou sem controle')
  // controle: o dono repete a ação pelo endereço direto e funciona (prova que o método de repetir vale)
  if (acoes.dono && acoes.criarCardapio) {
    const r = await repetirAcao(acoes.dono.page, acoes.criarCardapio, [`ROBO23 Controle ${TAG}`, 'salao'])
    const n = (await q<{ n: string }>('select count(*)::text n from custo_cardapios where loja_id=$1 and nome=$2', [loja, `ROBO23 Controle ${TAG}`]))[0]?.n
    conferir('ação direta (controle)', 'dono repete criarCardapio pelo endereço direto e o cardápio é gravado', '1', n ?? r)
  }
  await acoes.dono?.ctx.close()
  const passada = async (rotulo: string) => {
  for (const cargo of ['gerente', 'estoquista']) {
    cargoAtual = cargo
    const s = await entrar(browser, loja, cargo) // sem login ou falha ao entrar: entrar() já registra "NÃO PROVADO"/tela quebrada
    if (!s) continue
    const { page } = s
    const menu = await page.$$eval('a[href^="/cozinha"]', (as) => as.length)
    conferir('menu', `${cargo} não vê link da Cozinha no menu (${rotulo})`, '0', String(menu), await print(page, 'menu'), 'furo-menu')
    for (const r of rotas) {
      const x = await abreEndereco(page, r)
      if (x instanceof Error) { falha('erro-http-requisicao', r, `${cargo} abre o endereço direto (${rotulo})`, '404/redirecionamento', norm(x.message.split('\n')[0])); continue }
      conferencias++
      if (x.abriu) falha('furo-endereco', r, `${cargo} abre o endereço direto (${rotulo})`, 'barrado (404) para quem não gere a loja', `HTTP ${x.status} ${x.tipo}, abriu (url final ${x.urlFinal})`, '')
      else if (x.status < 300) evid.push(`- ${NOMES[loja]} ${cargo} ${r}: HTTP ${x.status} sem conteúdo da Cozinha (${x.tipo}).`)
    }
    // rota de envio de foto (POST) e ações do servidor repetidas pelo endereço direto
    if (ids.prato) {
      const f = await page.request.post(`${ORIGEM}/cozinha/pratos/${ids.prato}/foto`, { maxRedirects: 0, timeout: 60000 }).catch((e) => e as Error)
      const st = f instanceof Error ? 0 : f.status()
      conferencias++
      const tela = `/cozinha/pratos/${ids.prato}/foto`
      const passo = `${cargo} envia foto pelo endereço direto (${rotulo})`
      if (f instanceof Error) falha('erro-http-requisicao', tela, passo, 'barrado (401/403/404)', `NÃO PROVADO: erro de rede ${norm(f.message.split('\n')[0])}`)
      else if (st >= 200 && st < 300) falha('furo-api', tela, passo, 'barrado (401/403/404)', `HTTP ${st}`)
      else if (![401, 403, 404].includes(st)) falha('erro-http-requisicao', tela, passo, 'barrado (401/403/404)', `HTTP ${st}: não foi barrado de forma limpa${st >= 500 ? ' (erro do servidor, a barreira não foi provada)' : st >= 300 ? ' (redirecionamento)' : ''}`)
    }
    const nome = `ROBO23 Furo ${cargo} ${rotulo.slice(0, 3)} ${TAG}`
    if (acoes.criarCardapio) {
      const r = await repetirAcao(page, acoes.criarCardapio, [nome, 'salao'])
      conferencias++
      const gravou = Number((await q<{ n: string }>('select count(*)::text n from custo_cardapios where loja_id=$1 and nome=$2', [loja, nome]))[0]?.n) > 0
      if (gravou) falha('furo-acao', 'criarCardapio (ação do servidor)', `${cargo} cria cardápio pelo endereço direto (${rotulo})`, 'Sem permissão', r)
      else evid.push(`- ${NOMES[loja]} ${cargo} (${rotulo}): criarCardapio pelo endereço direto => ${r}`)
    }
    if (acoes.criarEvento) {
      const r = await repetirAcao(page, acoes.criarEvento, [nome, null, 10])
      conferencias++
      const gravou = Number((await q<{ n: string }>('select count(*)::text n from custo_eventos where loja_id=$1 and nome=$2', [loja, nome]))[0]?.n) > 0
      if (gravou) falha('furo-acao', 'criarEvento (ação do servidor)', `${cargo} cria evento pelo endereço direto (${rotulo})`, 'Sem permissão', r)
      else evid.push(`- ${NOMES[loja]} ${cargo} (${rotulo}): criarEvento pelo endereço direto => ${r}`)
    }
    await s.ctx.close()
  }
  }
  await passada('módulo da loja bloqueado')
  // Com o módulo liberado para a loja (assinatura gravada só na cópia local, restaurada no fim), a barreira que sobra é o cargo.
  const anterior = (await lerAssinatura(loja))[0] ?? null // o que já existia: nunca apagar o que não é do robô
  liberadas.set(loja, anterior)
  try {
    sql(`insert into plataforma_assinaturas (erp_loja_id, modulo_id, estado, obs) values (${loja}, 'cozinha', 'ativo', ${lit(MARCA_ASSINATURA)}) on conflict (erp_loja_id, modulo_id) do update set estado='ativo'`)
    await passada('módulo liberado na loja')
  } finally {
    const erro = await restaurarAssinatura(loja, anterior)
    if (erro) falha('tela-quebrada', 'plataforma_assinaturas', `restaurar a assinatura da Cozinha na loja ${loja}`, 'cópia sem a linha do robô (ou com o estado original)', erro)
    else liberadas.delete(loja)
  }
  cargoAtual = 'dono'
}

// ---- Sertão (Omie): sem fichas na cópia ----
async function blocoSertao(browser: Browser) {
  const loja = 4
  lojaAtual = NOMES[loja]
  const fichas = (await q<{ n: string }>('select count(*)::text n from estrutura_produto_cache where loja_id=$1', [loja]))[0]?.n ?? '?'
  evid.push(`## ${lojaAtual} (loja 4, Omie)`, '', `- Limite: a cópia tem ${fichas} linhas de ficha (estrutura_produto_cache) nesta loja. Sem ficha não há prato nem custo para criar, conferir cardápio, evento ou dar baixa. Escrever ficha aqui seria escrever no Omie (bloqueado). Nada foi inventado.`)
  const s = await entrar(browser, loja, 'dono')
  if (!s) return
  const { page } = s
  const tx = (await tabela(page, '/cozinha/pratos')).texto
  conferir('/cozinha/pratos', 'loja Omie sem ficha mostra o aviso', 'Nenhum prato com ficha técnica', /Nenhum prato com ficha técnica/.test(tx) ? 'Nenhum prato com ficha técnica' : tx.slice(0, 80), await print(page, 'sertao-pratos'))
  await ir(page, '/cozinha/cardapios')
  await page.getByRole('button', { name: 'Novo cardápio' }).first().click()
  { const dlg = page.getByRole('dialog'); await dlg.getByPlaceholder('Ex.: Almoço executivo').fill(`ROBO23 Sertao ${TAG}`); await dlg.getByRole('button', { name: 'Criar' }).click()
    await page.waitForURL(/\/cozinha\/cardapios\/\d+/, { timeout: 30000 }).catch(() => {}) }
  await page.getByRole('button', { name: /Adicionar prato/ }).first().click()
  const vazio = await page.getByRole('dialog').innerText()
  conferir('/cozinha/cardapios/<id>', 'cardápio do Sertão: seletor de pratos vazio', 'Nenhum prato com ficha técnica nesta loja.', /Nenhum prato com ficha técnica nesta loja\./.test(vazio) ? 'Nenhum prato com ficha técnica nesta loja.' : vazio.slice(0, 120), await print(page, 'sertao-cardapio'))
  await s.ctx.close()
}

await limparSobraDeAssinatura() // sobra de rodada morta, antes de tirar a foto de partida
const fotoAntes = await foto()
async function seguro(nome: string, fn: () => Promise<unknown>) {
  try { await fn() } catch (e) { falha('tela-quebrada', nome, 'rodar o bloco', 'bloco termina', norm(String((e as Error).message).split("\n").slice(0, 4).join(" | "))); console.error(`BLOCO ${nome} caiu:`, (e as Error).message.split("\n").slice(0, 5).join(" | ")) }
}
// loja pedida sem login de dono não some em silêncio: vira falha; e zero lojas não pode terminar "verde"
for (const n of lojasPedidas) if (!logins.has(`${n}:dono`)) { lojaAtual = NOMES[n] ?? `Loja ${n}`; naoProvado('/login', `rodar a loja ${n}`, `sem login de dono da loja ${n} em .local-data/logins.txt: a loja inteira ficou sem prova`) }
if (lojasRodar.length === 0) { lojaAtual = ''; naoProvado('(rodada)', 'rodar alguma loja', `nenhuma loja com login de dono (ROBO_LOJAS=${process.env.ROBO_LOJAS ?? '15,19'}): nada foi conferido`) }
const browser = await chromium.launch({ channel: 'chrome' })
for (const loja of lojasRodar) {
  lojaAtual = NOMES[loja] ?? `Loja ${loja}`
  if (BLOCOS.has('sertao') && loja === lojasRodar[0]) await seguro('sertao', () => blocoSertao(browser))
  lojaAtual = NOMES[loja] ?? `Loja ${loja}`
  if (BLOCOS.has('cargos')) await seguro('cargos', () => blocoCargos(browser, loja))
  if (BLOCOS.has('criar')) {
    let c: Cen | null = null
    await seguro('criar', async () => { c = await blocoCriar(browser, loja) })
    if (c) {
      const cc: Cen = c
      await seguro('verificar-criar', async () => {
        const s = await entrar(browser, loja, 'dono')
        if (!s) return
        try { await verificarCustos(s.page, cc, 'depois de criar') } finally { await s.ctx.close() }
      })
      if (BLOCOS.has('editar')) await seguro('editar', () => blocoEditar(browser, cc))
      if (BLOCOS.has('cardapio')) await seguro('cardapio', () => blocoCardapio(browser, cc))
      if (BLOCOS.has('evento')) await seguro('evento', () => blocoEvento(browser, cc, BLOCOS.has('baixa')))
    }
  }
}
await browser.close()
cargoAtual = 'dono'
lojaAtual = ''
const fotoDepois = await foto()
const dif = Object.keys({ ...fotoAntes, ...fotoDepois }).filter((k) => fotoAntes[k] !== fotoDepois[k])
fs.writeFileSync(path.join(SAIDA, 'foto-antes.json'), JSON.stringify({ fotoAntes, fotoDepois, diferencasAntesDoReset: dif }, null, 1))

// ---- Voltar ao estado inicial e provar (como os robôs irmãos) ----
let resetProvado: boolean | null = null
let detalheReset = ''
if (process.env.ROBO_SEM_RESET === '1') {
  detalheReset = 'ROBO_SEM_RESET=1: a cópia NÃO foi resetada nesta rodada (prova de volta ao estado inicial pendente: rode `local.sh resetar` à mão)'
} else {
  await db.end().catch(() => {})
  console.log('voltando a cópia ao estado inicial: scripts/local/local.sh resetar (2 a 3 min)...')
  const r = spawnSync('bash', [path.join(RAIZ, 'scripts', 'local', 'local.sh'), 'resetar'], { cwd: RAIZ, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  fs.writeFileSync(path.join(SAIDA, 'resetar.log'), `${r.stdout}\n${r.stderr}`)
  if (r.status !== 0) { resetProvado = false; detalheReset = `resetar falhou (código ${r.status}); veja resetar.log` }
  else {
    let ok = false
    for (let i = 0; i < 60 && !ok; i++) {
      try { db = await abrirBanco(); await q('select 1'); ok = true } catch { await new Promise((res) => setTimeout(res, 3000)) }
    }
    if (!ok) { resetProvado = false; detalheReset = 'o banco não voltou depois do resetar' }
    else {
      const depois = await foto()
      const d = Object.keys({ ...fotoAntes, ...depois }).filter((k) => fotoAntes[k] !== depois[k])
      resetProvado = d.length === 0
      detalheReset = resetProvado ? `a cópia voltou ao estado inicial (${Object.keys(depois).length} contagens/impressões iguais às de antes da rodada)` : `DIFERENÇAS depois do resetar: ${d.join(', ')}`
    }
  }
}
console.log(detalheReset)
if (resetProvado === false) naoProvado('(cópia local)', 'a cópia voltou ao estado inicial depois do resetar', detalheReset)

const ordenadas = ordenarFalhas(falhas)
const md = formatarListaFalhas(ordenadas, { visitas: conferencias, telas: conferencias, logins: lojasRodar.length })
fs.writeFileSync(path.join(SAIDA, 'falhas.md'), md)
fs.writeFileSync(path.join(SAIDA, 'evidencias.md'), ['# Evidências do robô de escrita da Cozinha (ticket 23)', '', ...evid, '', '## Achados fora da lista de falhas', '', ...achados.map((a) => `- ${a}`), '', '## Volta ao estado inicial', detalheReset, ''].join('\n'))
const resumo = { rodada: ID_RODADA, tag: TAG, lojas: lojasRodar, blocos: [...BLOCOS], conferencias, falhas: ordenadas.length, g1: ordenadas.filter((f) => f.gravidade === 1).length, g2: ordenadas.filter((f) => f.gravidade === 2).length, g3: ordenadas.filter((f) => f.gravidade === 3).length, resetProvado, detalheReset, externosBloqueados: [...externos], sha256FalhasMd: crypto.createHash('sha256').update(md).digest('hex') }
fs.writeFileSync(path.join(SAIDA, 'resumo.json'), JSON.stringify(resumo, null, 1))
console.log(JSON.stringify(resumo))
for (const f of ordenadas) console.log(`[g${f.gravidade}] ${f.loja}/${f.cargo} ${f.tela} | ${f.passo} | esperado: ${String(f.esperado).slice(0, 120)} | mostrado: ${String(f.mostrado).slice(0, 160)}`)
await db.end().catch(() => {})
// sai com 1 se houve falha; sem reset (ROBO_SEM_RESET=1) a prova fica pendente e o código só reflete as falhas
process.exit(ordenadas.length > 0 ? 1 : 0)
void [custoDoPrato, precoSugeridoSalao, precoSugeridoDelivery, sobraSalao, cmvDoPrato, situacaoDoPrato, precoReal, custoMedioDeEntradas, contaItemCardapioGab, resumoCardapioGab, contaEventoGab, explosaoEventoGab, linhaCompraGab, saldoDepoisDaBaixaGab, crypto, valoresInvalidos, brBR, numFmt, qtdDe, centDe, numCasas, pctDe, depoisDe, textoMain, pctFmt, conferir, evid, achados, conferencias, textoGab, ordenarFalhas, formatarListaFalhas, conferirNum, brlFmt, ORIGEM]
void ({} as FichaGab | TaxasGab | CanalGab | undefined)
