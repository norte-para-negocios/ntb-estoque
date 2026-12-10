// Contrato da ponte Vendas -> ERP (ticket 11 do portão de compatibilidade).
// O contrato (contratos/vendas-*-para-erp.json) lista o que o Vendas instalado nas lojas chama no ERP: rota, método, autenticação,
// campos do corpo/consulta que ele manda e campos da resposta que ele lê. Este módulo lê o código ATUAL das rotas do ERP (análise
// estática com o compilador do TypeScript, sem rodar nada, sem banco, sem rede) e reprova quando alguma coisa quebraria o app em uso.
//
// O que confere (cada item vira um Achado com `tipo`):
//   rota_sumiu / metodo_mudou ............ app/api/<rota>/route.ts não existe ou não exporta o método
//   auth_mudou ........................... a rota deixou de ler Authorization: Bearer (ou a chave cross-sistema, no bootstrap)
//   proxy_bloqueia ....................... proxy.ts deixou de liberar o caminho sem sessão
//   campo_corpo_removido / campo_query_removido  a rota deixou de ler um campo que o Vendas manda
//   campo_obrigatorio_novo ............... a rota (ou um validador `validar*` da lib que ela chama) passou a exigir um campo que o Vendas não manda em toda chamada
//   campo_resposta_removido .............. um campo da resposta que o Vendas lê não é mais produzido
//   formato_resposta ..................... o tipo literal do campo mudou (ex.: ok: true -> ok: 'sim')
//
// Limites (honestos): é análise estática. Campo de resposta montado fora de um objeto literal (função da lib, RPC do banco) é conferido
// só pelo NOME no código alcançável (rota, imports e o SQL das RPCs que ela chama), não pelo tipo. Exigência de campo vem de `if (!campo) ... 4xx`
// no topo da rota e de validadores `validar*`; validação escondida em outro lugar não é vista.
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'

export type Campo = { campo: string; tipo?: string; sempre?: boolean; informativo?: boolean; leitura?: 'obrigatoria' | 'opcional' }
export type Origem = { arquivo: string; trecho: string }
export type Chamada = {
  id: string; descricao?: string; rota: string; metodo: string; auth: 'bearer' | 'bearer-bootstrap'
  origem: Origem[]; query?: Campo[]; corpo?: Campo[]; resposta?: Campo[]
}
export type Contrato = { versao: number; app: string; release: string; commit: string; descricao?: string; convencoes?: unknown; chamadas: Chamada[] }

export type TipoAchado =
  | 'rota_sumiu' | 'metodo_mudou' | 'auth_mudou' | 'proxy_bloqueia'
  | 'campo_corpo_removido' | 'campo_query_removido' | 'campo_obrigatorio_novo'
  | 'campo_resposta_removido' | 'formato_resposta' | 'origem_vendas'
export type Achado = { chamada: string; rota: string; metodo: string; tipo: TipoAchado; campo?: string; mensagem: string; gravidade: 'erro' | 'aviso' }

export type OpcoesConferir = {
  /** Texto de arquivos (relativos à raiz) no lugar do que está no disco; `null` = o arquivo não existe. Só para provar mudanças de exemplo. */
  sobrepor?: Record<string, string | null>
}

const METODOS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']

// ---------------------------------------------------------------------------------------------- contrato
export function carregarContrato(arquivo: string): Contrato {
  return JSON.parse(fs.readFileSync(arquivo, 'utf8')) as Contrato
}

export function validarContrato(c: Contrato): string[] {
  const erros: string[] = []
  if (c.versao !== 1) erros.push(`versão do contrato não suportada: ${String(c.versao)}`)
  if (!Array.isArray(c.chamadas) || !c.chamadas.length) return [...erros, 'contrato sem chamadas']
  const ids = new Set<string>()
  for (const ch of c.chamadas) {
    const nome = ch.id || '(sem id)'
    if (!ch.id) erros.push('chamada sem id')
    else if (ids.has(ch.id)) erros.push(`${nome}: id repetido`)
    ids.add(ch.id)
    if (!ch.rota?.startsWith('/api/')) erros.push(`${nome}: rota precisa começar com /api/`)
    if (!METODOS.includes(ch.metodo)) erros.push(`${nome}: método inválido (${String(ch.metodo)})`)
    if (ch.auth !== 'bearer' && ch.auth !== 'bearer-bootstrap') erros.push(`${nome}: auth inválida`)
    if (!ch.origem?.length) erros.push(`${nome}: sem origem (arquivo do Vendas que faz a chamada)`)
  }
  return erros
}

/** Confere se cada trecho de origem do contrato existe mesmo no código do Vendas (árvore de leitura, ex.: worktree do commit do release). */
export function conferirOrigemVendas(dirVendas: string, contrato: Contrato): Achado[] {
  const out: Achado[] = []
  for (const ch of contrato.chamadas) {
    for (const o of ch.origem) {
      const f = path.join(dirVendas, o.arquivo)
      const base = { chamada: ch.id, rota: ch.rota, metodo: ch.metodo, tipo: 'origem_vendas' as const, gravidade: 'erro' as const }
      if (!fs.existsSync(f)) { out.push({ ...base, mensagem: `${o.arquivo} não existe no Vendas conferido` }); continue }
      if (!fs.readFileSync(f, 'utf8').includes(o.trecho)) out.push({ ...base, mensagem: `${o.arquivo} não tem mais o trecho "${o.trecho}": o contrato pode estar desatualizado` })
    }
  }
  return out
}

// ---------------------------------------------------------------------------------------------- leitura de arquivos
type Leitor = { ler(rel: string): string | null; listar(dirRel: string): string[] }

function criarLeitor(raiz: string, sobrepor: Record<string, string | null> = {}): Leitor {
  return {
    ler(rel) {
      if (Object.prototype.hasOwnProperty.call(sobrepor, rel)) return sobrepor[rel]
      try { return fs.readFileSync(path.join(raiz, rel), 'utf8') } catch { return null }
    },
    listar(dirRel) {
      let noDisco: string[] = []
      try { noDisco = fs.readdirSync(path.join(raiz, dirRel)).map((n) => `${dirRel}/${n}`) } catch { /* pasta não existe */ }
      const extras = Object.keys(sobrepor).filter((k) => k.startsWith(`${dirRel}/`) && !k.slice(dirRel.length + 1).includes('/'))
      return [...new Set([...noDisco, ...extras])].filter((r) => sobrepor[r] !== null)
    },
  }
}

class Projeto {
  private cache = new Map<string, ts.SourceFile | null>()
  readonly leitor: Leitor
  constructor(leitor: Leitor) { this.leitor = leitor }
  fonte(rel: string): ts.SourceFile | null {
    if (this.cache.has(rel)) return this.cache.get(rel)!
    const txt = this.leitor.ler(rel)
    const sf = txt === null ? null : ts.createSourceFile(rel, txt, ts.ScriptTarget.ES2022, true, rel.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
    this.cache.set(rel, sf)
    return sf
  }
  /** Resolve um import (relativo ou @/) para um arquivo do projeto; null para pacotes. */
  resolver(deRel: string, spec: string): string | null {
    let base: string
    if (spec.startsWith('@/')) base = spec.slice(2)
    else if (spec.startsWith('.')) base = path.posix.normalize(path.posix.join(path.posix.dirname(deRel), spec))
    else return null
    for (const cand of [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`, base]) if (this.leitor.ler(cand) !== null) return cand
    return null
  }
}

// ---------------------------------------------------------------------------------------------- AST: utilidades
const desembrulhar = (n: ts.Expression): ts.Expression => {
  let e = n
  for (;;) {
    if (ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e) || ts.isAsExpression(e) || ts.isTypeAssertionExpression(e) || ts.isAwaitExpression(e) || ts.isSatisfiesExpression(e)) e = e.expression
    else return e
  }
}
const nomeProp = (n: ts.PropertyName | ts.BindingName | undefined): string | null => {
  if (!n) return null
  if (ts.isIdentifier(n) || ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isNumericLiteral(n)) return n.text
  return null
}
function visitar(n: ts.Node, f: (x: ts.Node) => void) { f(n); ts.forEachChild(n, (c) => visitar(c, f)) }

function metodosExportados(sf: ts.SourceFile): Map<string, ts.Node> {
  const out = new Map<string, ts.Node>()
  const exportado = (n: ts.Node) => !!ts.canHaveModifiers(n) && !!ts.getModifiers(n)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
  const locais = new Map<string, ts.Node>()
  for (const st of sf.statements) {
    if (ts.isFunctionDeclaration(st) && st.name) {
      locais.set(st.name.text, st)
      if (exportado(st) && METODOS.includes(st.name.text)) out.set(st.name.text, st)
    } else if (ts.isVariableStatement(st)) {
      for (const d of st.declarationList.declarations) {
        if (!ts.isIdentifier(d.name)) continue
        if (d.initializer) locais.set(d.name.text, d.initializer)
        if (exportado(st) && METODOS.includes(d.name.text) && d.initializer) out.set(d.name.text, d.initializer)
      }
    }
  }
  for (const st of sf.statements) {
    if (ts.isExportDeclaration(st) && !st.moduleSpecifier && st.exportClause && ts.isNamedExports(st.exportClause)) {
      for (const el of st.exportClause.elements) {
        const exp = el.name.text
        const loc = (el.propertyName ?? el.name).text
        if (METODOS.includes(exp) && locais.has(loc)) out.set(exp, locais.get(loc)!)
      }
    }
  }
  return out
}

// ---------------------------------------------------------------------------------------------- AST: o que a rota lê e devolve
type Campos = { tipo: 'corpo' | 'query'; nome: string }

type AnaliseHandler = {
  /** Campos do corpo que a rota lê (primeiro nível). */
  corpoLido: Set<string>
  /** Parâmetros de consulta lidos (searchParams.get('x')). */
  queryLido: Set<string>
  /** O corpo é passado inteiro a outra função: o que ela lê só aparece nos imports. */
  corpoDelegado: boolean
  temCorpo: boolean
  /** Campos que a rota/validador exige (se faltar: 4xx). */
  exigidoCorpo: Set<string>
  exigidoQuery: Set<string>
  /** Caminhos de resposta que aparecem em objeto literal: caminho -> tipos literais vistos. */
  respostaLiteral: Map<string, string[]>
  /** Alguma resposta não é objeto literal (variável, retorno de função, spread). */
  respostaOpaca: boolean
  rpcs: Set<string>
}

const LEITURA_CORPO = (n: ts.CallExpression) => ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === 'json' && n.arguments.length === 0

function tipoLiteral(e: ts.Expression): string {
  const x = desembrulhar(e)
  if (ts.isStringLiteralLike(x) || ts.isTemplateExpression(x)) return 'string'
  if (ts.isNumericLiteral(x)) return 'number'
  if (x.kind === ts.SyntaxKind.TrueKeyword || x.kind === ts.SyntaxKind.FalseKeyword) return 'boolean'
  if (x.kind === ts.SyntaxKind.NullKeyword) return 'null'
  if (ts.isArrayLiteralExpression(x)) return 'lista'
  if (ts.isObjectLiteralExpression(x)) return 'objeto'
  if (ts.isPrefixUnaryExpression(x) && x.operator === ts.SyntaxKind.ExclamationToken) return 'boolean'
  if (ts.isBinaryExpression(x) && [ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken, ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken, ts.SyntaxKind.GreaterThanToken, ts.SyntaxKind.LessThanToken, ts.SyntaxKind.GreaterThanEqualsToken, ts.SyntaxKind.LessThanEqualsToken].includes(x.operatorToken.kind)) return 'boolean'
  return 'desconhecido'
}

function coletarLiterais(obj: ts.ObjectLiteralExpression, prefixo: string, out: Map<string, string[]>): boolean {
  let opaco = false
  for (const p of obj.properties) {
    if (ts.isSpreadAssignment(p)) { opaco = true; continue }
    const nome = ts.isShorthandPropertyAssignment(p) ? p.name.text : ts.isPropertyAssignment(p) ? nomeProp(p.name) : null
    if (!nome) continue
    const caminho = prefixo ? `${prefixo}${nome}` : nome
    const valor = ts.isPropertyAssignment(p) ? p.initializer : null
    const tipo = valor ? tipoLiteral(valor) : 'desconhecido'
    out.set(caminho, [...(out.get(caminho) ?? []), tipo])
    if (valor) {
      const v = desembrulhar(valor)
      if (ts.isObjectLiteralExpression(v)) opaco = coletarLiterais(v, `${caminho}.`, out) || opaco
      else if (ts.isArrayLiteralExpression(v)) {
        for (const el of v.elements) { const e = desembrulhar(el); if (ts.isObjectLiteralExpression(e)) opaco = coletarLiterais(e, `${caminho}[].`, out) || opaco }
      }
    }
  }
  return opaco
}

const ehChamadaDeResposta = (c: ts.CallExpression): boolean => {
  const f = c.expression
  if (ts.isPropertyAccessExpression(f)) return f.name.text === 'json' && /(NextResponse|Response)$/.test(f.expression.getText())
  if (ts.isIdentifier(f)) return ['responder', 'json', 'resposta'].includes(f.text)
  return false
}

function statusDe(obj: ts.ObjectLiteralExpression): number | null {
  for (const p of obj.properties) if (ts.isPropertyAssignment(p) && nomeProp(p.name) === 'status' && ts.isNumericLiteral(p.initializer)) return Number(p.initializer.text)
  return null
}
/** O ramo devolve resposta HTTP de erro do cliente (4xx)? */
function ramoRecusa4xx(n: ts.Node): boolean {
  let achou = false
  visitar(n, (x) => {
    if (ts.isObjectLiteralExpression(x)) { const s = statusDe(x); if (s !== null && s >= 400 && s < 500) achou = true }
  })
  return achou
}
const ramoTemRetorno = (n: ts.Node) => { let r = false; visitar(n, (x) => { if (ts.isReturnStatement(x)) r = true }); return r }

function expressaoComoErro(e: ts.Expression | undefined): boolean {
  if (!e) return false
  const x = desembrulhar(e)
  if (x.kind === ts.SyntaxKind.NullKeyword || x.kind === ts.SyntaxKind.TrueKeyword || x.kind === ts.SyntaxKind.FalseKeyword || x.kind === ts.SyntaxKind.UndefinedKeyword) return false
  if (ts.isIdentifier(x) && x.text === 'undefined') return false
  if (ts.isStringLiteralLike(x)) return x.text.length > 0
  if (ts.isObjectLiteralExpression(x) || ts.isArrayLiteralExpression(x)) return false
  return true // template, concatenação, chamada: devolve a mensagem de erro
}

class Contexto {
  corpoVars = new Set<string>()
  aliases = new Map<string, Campos>()
  readonly modoValidador: boolean
  constructor(modoValidador: boolean) { this.modoValidador = modoValidador }

  /** Campo do corpo/consulta a que uma expressão se refere (ex.: body?.nome?.trim() -> corpo:nome), se for uma só. */
  campoDe(e: ts.Expression): Campos | null {
    const x = desembrulhar(e)
    if (ts.isIdentifier(x)) return this.aliases.get(x.text) ?? null
    if (ts.isBinaryExpression(x) && (x.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken || x.operatorToken.kind === ts.SyntaxKind.BarBarToken)) return this.campoDe(x.left)
    if (ts.isCallExpression(x)) {
      const f = x.expression
      if (ts.isPropertyAccessExpression(f) && f.name.text === 'get' && ts.isStringLiteralLike(x.arguments[0] ?? f) && /searchParams$/.test(f.expression.getText())) return { tipo: 'query', nome: (x.arguments[0] as ts.StringLiteralLike).text }
      if (ts.isPropertyAccessExpression(f)) { const d = this.campoDe(f.expression); if (d) return d }
      for (const a of x.arguments) { const d = this.campoDe(a); if (d) return d }
      return null
    }
    if (ts.isPropertyAccessExpression(x) || ts.isElementAccessExpression(x)) {
      const base = desembrulhar(x.expression)
      const nome = ts.isPropertyAccessExpression(x) ? x.name.text : ts.isStringLiteralLike(x.argumentExpression) ? x.argumentExpression.text : null
      if (ts.isIdentifier(base) && this.corpoVars.has(base.text)) return nome ? { tipo: 'corpo', nome } : null
      return this.campoDe(base)
    }
    return null
  }

  /** Todos os campos referidos em qualquer ponto da expressão. */
  camposEm(e: ts.Node): Campos[] {
    const out: Campos[] = []
    visitar(e, (x) => {
      if (ts.isExpression(x)) {
        const eAcesso = ts.isPropertyAccessExpression(x) || ts.isElementAccessExpression(x) || ts.isIdentifier(x) || (ts.isCallExpression(x) && ts.isPropertyAccessExpression(x.expression) && x.expression.name.text === 'get')
        if (eAcesso) { const d = this.campoDe(x); if (d && !out.some((o) => o.tipo === d.tipo && o.nome === d.nome)) out.push(d) }
      }
    })
    return out
  }

  /** Campos que a condição de um `if` torna obrigatórios (só quando a condição é "falta isso": !x, x == null, typeof x !== ..., unidos por ||). */
  exigidosPor(cond: ts.Expression): Campos[] {
    const x = desembrulhar(cond)
    if (ts.isBinaryExpression(x)) {
      const op = x.operatorToken.kind
      if (op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken) return [...this.exigidosPor(x.left), ...this.exigidosPor(x.right)]
      if (op === ts.SyntaxKind.AmpersandAmpersandToken) return [] // condicional: só vale se algo já existe
      if (op === ts.SyntaxKind.EqualsEqualsEqualsToken || op === ts.SyntaxKind.EqualsEqualsToken) {
        const dir = desembrulhar(x.right)
        const nulo = dir.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(dir) && dir.text === 'undefined')
        return nulo ? this.camposEm(x.left) : []
      }
      if (op === ts.SyntaxKind.ExclamationEqualsEqualsToken || op === ts.SyntaxKind.ExclamationEqualsToken) {
        const esq = desembrulhar(x.left)
        return ts.isTypeOfExpression(esq) ? this.camposEm(esq.expression) : []
      }
      return []
    }
    if (ts.isPrefixUnaryExpression(x) && x.operator === ts.SyntaxKind.ExclamationToken) return this.camposEm(x.operand)
    return []
  }
}

/** Passa pelas instruções do topo (descendo em try) na ordem, coletando o que é exigido; para no primeiro retorno de sucesso. */
function varrerGuardas(corpo: ts.Node, ctx: Contexto, saida: { corpo: Set<string>; query: Set<string> }) {
  const lista: ts.Statement[] = []
  const achatar = (b: ts.Node) => {
    if (ts.isBlock(b)) for (const s of b.statements) { if (ts.isTryStatement(s)) achatar(s.tryBlock); else lista.push(s) }
    else if (ts.isStatement(b)) lista.push(b)
  }
  achatar(corpo)
  for (const st of lista) {
    if (ts.isVariableStatement(st)) { registrarAliases(st, ctx); continue }
    if (!ts.isIfStatement(st)) continue
    const recusa = ctx.modoValidador ? retornaErroDeValidador(st.thenStatement) : ramoRecusa4xx(st.thenStatement)
    if (recusa) {
      for (const c of ctx.exigidosPor(st.expression)) (c.tipo === 'corpo' ? saida.corpo : saida.query).add(c.nome)
    } else if (ramoTemRetorno(st.thenStatement)) {
      return // saída antecipada de sucesso: o que vem depois só vale em certos casos
    }
  }
}
function retornaErroDeValidador(n: ts.Node): boolean {
  let erro = false
  visitar(n, (x) => { if (ts.isReturnStatement(x) && expressaoComoErro(x.expression)) erro = true })
  return erro
}

function registrarAliases(st: ts.VariableStatement, ctx: Contexto) {
  for (const d of st.declarationList.declarations) {
    if (!ts.isIdentifier(d.name) || !d.initializer) continue
    const init = desembrulhar(d.initializer)
    if (ts.isPrefixUnaryExpression(init) || (ts.isBinaryExpression(init) && ![ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken].includes(init.operatorToken.kind))) continue
    const c = ctx.campoDe(init)
    if (c) ctx.aliases.set(d.name.text, c)
  }
}

function acharVariavelDoCorpo(handler: ts.Node, ctx: Contexto, lidos: Set<string>): boolean {
  let achou = false
  visitar(handler, (x) => {
    if (!ts.isVariableDeclaration(x) || !x.initializer) return
    let chamaJson = false
    visitar(x.initializer, (y) => { if (ts.isCallExpression(y) && LEITURA_CORPO(y)) chamaJson = true })
    if (!chamaJson) return
    achou = true
    if (ts.isIdentifier(x.name)) ctx.corpoVars.add(x.name.text)
    else if (ts.isObjectBindingPattern(x.name)) for (const el of x.name.elements) { const n = nomeProp(el.propertyName ?? el.name); if (n) lidos.add(n) }
    // tipo declarado no `as { itens?: ...; pedidoRef?: string }`: nomes de primeiro nível
    const t = ts.isAsExpression(desembrulharSoCast(x.initializer)) ? (desembrulharSoCast(x.initializer) as ts.AsExpression).type : x.type
    if (t) visitar(t, (y) => { if (ts.isTypeLiteralNode(y)) for (const m of y.members) { const n = ts.isPropertySignature(m) ? nomeProp(m.name) : null; if (n) lidos.add(n) } })
  })
  return achou
}
const desembrulharSoCast = (e: ts.Expression): ts.Expression => { let x = e; while (ts.isParenthesizedExpression(x) || ts.isAwaitExpression(x)) x = x.expression; return x }

type Importados = Map<string, { spec: string; nome: string }>
function importsDe(sf: ts.SourceFile): Importados {
  const m: Importados = new Map()
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier) || !st.importClause?.namedBindings || !ts.isNamedImports(st.importClause.namedBindings)) continue
    for (const el of st.importClause.namedBindings.elements) m.set(el.name.text, { spec: st.moduleSpecifier.text, nome: (el.propertyName ?? el.name).text })
  }
  return m
}

function acharFuncao(sf: ts.SourceFile, nome: string): ts.FunctionLikeDeclaration | null {
  for (const st of sf.statements) {
    if (ts.isFunctionDeclaration(st) && st.name?.text === nome && st.body) return st
    if (ts.isVariableStatement(st)) for (const d of st.declarationList.declarations) {
      if (ts.isIdentifier(d.name) && d.name.text === nome && d.initializer && (ts.isArrowFunction(d.initializer) || ts.isFunctionExpression(d.initializer))) return d.initializer
    }
  }
  return null
}

function analisarHandler(proj: Projeto, rel: string, sf: ts.SourceFile, handler: ts.Node): AnaliseHandler {
  const ctx = new Contexto(false)
  const corpoLido = new Set<string>()
  const queryLido = new Set<string>()
  const temCorpo = acharVariavelDoCorpo(handler, ctx, corpoLido)
  const exigidoCorpo = new Set<string>()
  const exigidoQuery = new Set<string>()
  let corpoDelegado = false
  const rpcs = new Set<string>()
  const respostaLiteral = new Map<string, string[]>()
  let respostaOpaca = false

  const bloco = (ts.isFunctionLike(handler) ? (handler as ts.FunctionLikeDeclaration).body : handler) as ts.Node | undefined
  visitar(handler, (x) => {
    if (ts.isPropertyAccessExpression(x) || ts.isElementAccessExpression(x)) {
      const base = desembrulhar(x.expression)
      if (ts.isIdentifier(base) && ctx.corpoVars.has(base.text)) {
        const n = ts.isPropertyAccessExpression(x) ? x.name.text : ts.isStringLiteralLike(x.argumentExpression) ? x.argumentExpression.text : null
        if (n) corpoLido.add(n)
      }
    }
    if (ts.isCallExpression(x)) {
      const f = x.expression
      if (ts.isPropertyAccessExpression(f) && f.name.text === 'get' && x.arguments.length >= 1 && ts.isStringLiteralLike(x.arguments[0]) && /searchParams$/.test(f.expression.getText())) queryLido.add((x.arguments[0] as ts.StringLiteralLike).text)
      if (ts.isPropertyAccessExpression(f) && f.name.text === 'rpc' && ts.isStringLiteralLike(x.arguments[0] ?? f)) rpcs.add((x.arguments[0] as ts.StringLiteralLike).text)
      // corpo entregue inteiro a outra função
      x.arguments.forEach((a) => {
        const u = desembrulhar(a)
        if (ts.isIdentifier(u) && ctx.corpoVars.has(u.text)) corpoDelegado = true
      })
      if (ehChamadaDeResposta(x)) {
        const a = x.arguments[0] ? desembrulhar(x.arguments[0]) : null
        if (a && ts.isObjectLiteralExpression(a)) { if (coletarLiterais(a, '', respostaLiteral)) respostaOpaca = true }
        else respostaOpaca = true
      }
    }
    if (ts.isSpreadElement(x) || ts.isSpreadAssignment(x)) {
      const u = desembrulhar(x.expression)
      if (ts.isIdentifier(u) && ctx.corpoVars.has(u.text)) corpoDelegado = true
    }
  })

  // guardas da própria rota
  const g = { corpo: exigidoCorpo, query: exigidoQuery }
  if (bloco) varrerGuardas(bloco, ctx, g)

  // validadores `validar*` da lib que recebem o corpo
  const imports = importsDe(sf)
  const chamadasValidador: { nome: string; idx: number }[] = []
  visitar(handler, (x) => {
    if (!ts.isCallExpression(x) || !ts.isIdentifier(x.expression) || !/^(validar|validate|checar|verificar)/i.test(x.expression.text)) return
    x.arguments.forEach((a, idx) => { const u = desembrulhar(a); if (ts.isIdentifier(u) && ctx.corpoVars.has(u.text)) chamadasValidador.push({ nome: (x.expression as ts.Identifier).text, idx }) })
  })
  for (const cv of chamadasValidador) {
    const imp = imports.get(cv.nome)
    const arq = imp ? proj.resolver(rel, imp.spec) : null
    const sfv = arq ? proj.fonte(arq) : null
    const fn = sfv && imp ? acharFuncao(sfv, imp.nome) : null
    const par = fn?.parameters[cv.idx]
    if (!fn || !par || !ts.isIdentifier(par.name) || !fn.body) continue
    const cv2 = new Contexto(true)
    cv2.corpoVars.add(par.name.text)
    varrerGuardas(fn.body, cv2, { corpo: exigidoCorpo, query: exigidoQuery })
  }

  return { corpoLido, queryLido, corpoDelegado, temCorpo, exigidoCorpo, exigidoQuery, respostaLiteral, respostaOpaca, rpcs }
}

// ---------------------------------------------------------------------------------------------- nomes alcançáveis (para o que a rota não mostra)
function tokensDe(sf: ts.SourceFile, alvo: Set<string>) {
  visitar(sf, (x) => {
    if (ts.isPropertyAssignment(x) || ts.isPropertySignature(x) || ts.isBindingElement(x)) { const n = nomeProp(ts.isBindingElement(x) ? (x.propertyName ?? x.name) : x.name); if (n) alvo.add(n) }
    else if (ts.isShorthandPropertyAssignment(x)) alvo.add(x.name.text)
    else if (ts.isPropertyAccessExpression(x)) alvo.add(x.name.text)
    else if (ts.isElementAccessExpression(x) && ts.isStringLiteralLike(x.argumentExpression)) alvo.add(x.argumentExpression.text)
  })
}

function nomesAlcancaveis(proj: Projeto, rel: string, rpcs: Set<string>): Set<string> {
  const nomes = new Set<string>()
  const vistos = new Set<string>()
  const fila: { rel: string; prof: number }[] = [{ rel, prof: 0 }]
  while (fila.length && vistos.size < 80) {
    const { rel: atual, prof } = fila.shift()!
    if (vistos.has(atual)) continue
    vistos.add(atual)
    const sf = proj.fonte(atual)
    if (!sf) continue
    tokensDe(sf, nomes)
    if (prof >= 3) continue
    for (const { spec } of importsDe(sf).values()) { const r = proj.resolver(atual, spec); if (r && !vistos.has(r)) fila.push({ rel: r, prof: prof + 1 }) }
    for (const st of sf.statements) if (ts.isImportDeclaration(st) && ts.isStringLiteral(st.moduleSpecifier) && !st.importClause?.namedBindings) { const r = proj.resolver(atual, st.moduleSpecifier.text); if (r && !vistos.has(r)) fila.push({ rel: r, prof: prof + 1 }) }
  }
  // RPCs do banco: o formato da resposta vive no SQL da função.
  if (rpcs.size) {
    for (const arq of proj.leitor.listar('supabase/migrations')) {
      if (!arq.endsWith('.sql')) continue
      const sql = proj.leitor.ler(arq) ?? ''
      if ([...rpcs].some((r) => new RegExp(`function\\s+(?:public\\.)?${r}\\s*\\(`, 'i').test(sql))) for (const m of sql.matchAll(/[A-Za-z_][A-Za-z0-9_]*/g)) nomes.add(m[0])
    }
  }
  return nomes
}

// ---------------------------------------------------------------------------------------------- conferência
const ultimo = (caminho: string) => caminho.split(/\.|\[\]\./).pop()!.replace(/\[\]$/, '')
const aninhado = (c: string) => /[.[]/.test(c)

function proxyLibera(proj: Projeto, rota: string): boolean | null {
  const txt = proj.leitor.ler('proxy.ts')
  if (txt === null) return null
  const prefixos: string[] = []
  for (const m of txt.matchAll(/(?:startsWith\(\s*|===\s*)['"`](\/[^'"`]*)['"`]/g)) prefixos.push(m[1])
  return prefixos.some((p) => rota === p || rota.startsWith(p.endsWith('/') ? p : `${p}`))
}

export function conferir(raiz: string, contrato: Contrato, opcoes: OpcoesConferir = {}): Achado[] {
  const proj = new Projeto(criarLeitor(raiz, opcoes.sobrepor))
  const achados: Achado[] = []
  const liberaProxy = new Map<string, boolean | null>()

  for (const ch of contrato.chamadas) {
    const base = { chamada: ch.id, rota: ch.rota, metodo: ch.metodo }
    const add = (tipo: TipoAchado, mensagem: string, campo?: string, gravidade: 'erro' | 'aviso' = 'erro') => achados.push({ ...base, tipo, campo, mensagem, gravidade })

    const rel = `app${ch.rota}/route.ts`
    const sf = proj.fonte(rel)
    if (!sf) { add('rota_sumiu', `${rel} não existe mais: o Vendas ${contrato.release} chama ${ch.metodo} ${ch.rota}`); continue }
    const metodos = metodosExportados(sf)
    const handler = metodos.get(ch.metodo)
    if (!handler) { add('metodo_mudou', `${rel} não exporta ${ch.metodo} (exporta: ${[...metodos.keys()].join(', ') || 'nenhum'})`); continue }

    // autenticação
    const txt = sf.getFullText()
    const leAuth = /headers\s*\.\s*get\(\s*['"]authorization['"]\s*\)/i.test(txt) && /Bearer\s/.test(txt)
    if (!leAuth) add('auth_mudou', `${rel} deixou de ler Authorization: Bearer; o Vendas manda a chave assim`)
    else if (ch.auth === 'bearer-bootstrap' && !txt.includes('CROSS_SYSTEM_BOOTSTRAP_KEY')) add('auth_mudou', `${rel} deixou de conferir a chave cross-sistema (CROSS_SYSTEM_BOOTSTRAP_KEY)`)

    // o proxy precisa deixar passar sem sessão
    if (!liberaProxy.has(ch.rota)) liberaProxy.set(ch.rota, proxyLibera(proj, ch.rota))
    const libera = liberaProxy.get(ch.rota)
    if (libera === false) add('proxy_bloqueia', `proxy.ts não libera ${ch.rota} sem sessão: o Vendas (sem cookie) cairia no /login`)
    else if (libera === null) add('proxy_bloqueia', 'proxy.ts não foi encontrado: não dá para confirmar que a rota fica liberada sem sessão', undefined, 'aviso')

    const a = analisarHandler(proj, rel, sf, handler)
    const nomes = nomesAlcancaveis(proj, rel, a.rpcs)

    // corpo que o Vendas manda
    for (const c of ch.corpo ?? []) {
      const topo = c.campo.split(/[.[]/)[0]
      const sobre = c.informativo ? 'aviso' : 'erro'
      if (aninhado(c.campo)) {
        if (!nomes.has(ultimo(c.campo)) && !c.informativo) add('campo_corpo_removido', `o campo ${c.campo} que o Vendas manda não aparece mais no código da rota`, c.campo, sobre)
        continue
      }
      const lido = a.corpoLido.has(topo) || (a.corpoDelegado && nomes.has(topo))
      if (!lido) add('campo_corpo_removido', `a rota deixou de ler o campo "${topo}" do corpo, que o Vendas manda${c.sempre ? ' em toda chamada' : ''}`, c.campo, sobre)
    }
    const corpoSempre = new Set((ch.corpo ?? []).filter((c) => !aninhado(c.campo) && c.sempre).map((c) => c.campo))
    for (const f of a.exigidoCorpo) {
      if (!corpoSempre.has(f)) add('campo_obrigatorio_novo', `a rota passou a exigir "${f}" no corpo, e o Vendas ${contrato.release} não manda esse campo em toda chamada (o app antigo receberia 400)`, f)
    }

    // consulta (?x=)
    for (const q of ch.query ?? []) if (!a.queryLido.has(q.campo)) add('campo_query_removido', `a rota deixou de ler "${q.campo}" da consulta, que o Vendas manda`, q.campo)
    const querySempre = new Set((ch.query ?? []).filter((q) => q.sempre).map((q) => q.campo))
    for (const f of a.exigidoQuery) if (!querySempre.has(f)) add('campo_obrigatorio_novo', `a rota passou a exigir "${f}" na consulta, e o Vendas ${contrato.release} não manda esse parâmetro em toda chamada`, f)

    // resposta que o Vendas lê
    const temLiteral = (caminho: string) => a.respostaLiteral.has(caminho)
    for (const r of ch.resposta ?? []) {
      const gravidade = r.leitura === 'opcional' ? 'aviso' : 'erro'
      let presente: boolean
      if (!aninhado(r.campo)) {
        presente = temLiteral(r.campo) || (a.respostaOpaca && nomes.has(r.campo))
      } else {
        const pai = r.campo.replace(/(\.|\[\]\.)[^.[]+$/, (m) => m.startsWith('[]') ? '[].' : '.')
        const paiLiteralExpandido = [...a.respostaLiteral.keys()].some((k) => k.startsWith(pai) && k !== r.campo) || temLiteral(r.campo)
        presente = paiLiteralExpandido ? temLiteral(r.campo) : (nomes.has(ultimo(r.campo)) && (a.respostaOpaca || temLiteral(r.campo.split(/[.[]/)[0])))
      }
      if (!presente) { add('campo_resposta_removido', `a resposta não produz mais "${r.campo}", que o Vendas lê${r.leitura === 'opcional' ? ' (opcional: ele tolera a falta)' : ''}`, r.campo, gravidade); continue }
      const vistos = a.respostaLiteral.get(r.campo)
      if (vistos && r.tipo && r.tipo !== 'any') {
        const aceitos = new Set(r.tipo.split('|'))
        const compativel = vistos.some((v) => v === 'desconhecido' || aceitos.has(v))
        if (!compativel) add('formato_resposta', `"${r.campo}" agora é ${[...new Set(vistos)].join('/')}; o Vendas espera ${r.tipo}`, r.campo, gravidade)
      }
    }
  }
  return achados
}

export function resumo(achados: Achado[]): { erros: number; avisos: number; passou: boolean } {
  const erros = achados.filter((a) => a.gravidade === 'erro').length
  return { erros, avisos: achados.length - erros, passou: erros === 0 }
}
