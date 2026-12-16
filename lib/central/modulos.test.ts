import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { MODULOS, itensDoModulo, semQuery, moduloDoPath } from './modulos.ts'
import {
  ROTAS_SO_DEV_ESPELHO,
  itemSoDev,
  itemVisivel,
  navDoItem,
  modulosVisiveis,
  type CtxVisibilidade,
} from './visibilidade.ts'
import { NAV_ITEMS } from '../../components/shell/NavItems.ts'
import { ehRotaFinancas, menuNovoAtivo, menuNovoDisponivel, navItemVisivel } from '../nav-visivel.ts'

const raiz = join(import.meta.dirname, '..', '..')
const todosItens = MODULOS.flatMap((m) => itensDoModulo(m))

test('todo href de NAV_ITEMS aparece em algum módulo (nada se perde)', () => {
  const hrefs = new Set(todosItens.filter((i) => i.href).map((i) => semQuery(i.href!)))
  const faltando = NAV_ITEMS.filter((n) => !hrefs.has(n.href)).map((n) => n.href)
  assert.deepEqual(faltando, [])
})

test('nenhum href duplicado dentro de um módulo (comparando com a query)', () => {
  for (const m of MODULOS) {
    const hrefs = itensDoModulo(m).filter((i) => i.href).map((i) => i.href!)
    const repetidos = hrefs.filter((h, k) => hrefs.indexOf(h) !== k)
    assert.deepEqual(repetidos, [], `${m.id} repete href`)
    // "?criar=1" é outra ação (abre o formulário de criação) sobre a mesma tela da lista.
    const rotas = hrefs.filter((h) => !h.endsWith('?criar=1')).map(semQuery)
    assert.deepEqual(rotas.filter((h, k) => rotas.indexOf(h) !== k), [], `${m.id} repete a mesma rota com query diferente`)
  }
})

test('entre módulos, repetir a rota só é permitido com ref:true (dono único)', () => {
  const donos = new Map<string, string>()
  for (const m of MODULOS) {
    for (const i of itensDoModulo(m)) {
      if (!i.href || i.ref) continue
      const h = i.href
      assert.equal(donos.has(h), false, `${h} aparece sem ref em ${donos.get(h)} e em ${m.id}`)
      donos.set(h, m.id)
    }
  }
  // todo ref aponta para uma rota que tem dono
  for (const m of MODULOS) {
    for (const i of itensDoModulo(m)) {
      if (i.ref) assert.ok(donos.has(i.href!) || [...donos.keys()].some((d) => semQuery(d) === semQuery(i.href!)), `ref sem dono: ${i.href}`)
    }
  }
})

test('nenhum href é página que só redireciona', () => {
  for (const i of todosItens) {
    if (!i.href) continue
    const arq = join(raiz, 'app', '(app)', semQuery(i.href).replace(/^\//, ''), 'page.tsx')
    const codigo = readFileSync(arq, 'utf8').replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '')
    const soRedireciona = /redirect\(/.test(codigo) && !/return\s*(\(|<)/.test(codigo)
    assert.equal(soRedireciona, false, `${i.href} só redireciona`)
  }
})

test('todo href existe como rota em app/(app)', () => {
  for (const i of todosItens) {
    if (!i.href) continue
    const caminho = semQuery(i.href).replace(/^\//, '')
    const pagina = join(raiz, 'app', '(app)', caminho, 'page.tsx')
    assert.ok(existsSync(pagina), `rota inexistente: ${i.href} (${pagina})`)
  }
})

test('itens "em breve" não têm href; itens com href não são "em breve"', () => {
  for (const i of todosItens) {
    if (i.emBreve) assert.equal(i.href, undefined, `"${i.label}" é em breve mas tem href`)
    else assert.ok(i.href, `"${i.label}" não tem href e não é em breve`)
  }
})

test('Finanças: 6 telas + Cadastros, só estoque próprio, só dev (ou loja com financas_novo); o resto segue "em breve"', () => {
  const fin = MODULOS.find((m) => m.id === 'financas')
  assert.ok(fin)
  const itens = itensDoModulo(fin)
  // Só o financeiro novo; os relatórios gerenciais (faturamento, margem…) moram aqui mas são do sistema atual.
  const reais = itens.filter((i) => !i.emBreve && i.href!.startsWith('/financeiro'))
  assert.deepEqual(
    reais.map((i) => i.href).sort(),
    [
      '/financeiro',
      '/financeiro/bancos',
      '/financeiro/cadastros',
      '/financeiro/categorias',
      '/financeiro/categorias?criar=1',
      '/financeiro/contas-correntes',
      '/financeiro/contas-correntes?criar=1',
      '/financeiro/contas-pagar',
      '/financeiro/contas-pagar/nova',
      '/financeiro/contas-receber',
      '/financeiro/funcionarios',
      '/financeiro/relatorios',
    ]
  )
  // As 6 telas + Cadastros, nesta ordem (as 13 entradas antigas viraram estas; as telas antigas abrem de dentro delas).
  assert.deepEqual(
    fin.telas.filter((i) => !i.emBreve && i.href!.startsWith('/financeiro')).map((i) => i.href),
    ['/financeiro', '/financeiro/contas-pagar', '/financeiro/funcionarios', '/financeiro/contas-receber', '/financeiro/bancos', '/financeiro/relatorios', '/financeiro/cadastros']
  )
  for (const i of reais) {
    assert.equal(i.soEstoqueProprio, true, `${i.href} precisa da flag de estoque próprio`)
    assert.equal(itemSoDev(i, NAV_ITEMS), true, `${i.href} precisa da etiqueta "só dev"`)
    assert.equal(itemVisivel(i, NAV_ITEMS, { ...dev, estoqueProprio: false }), false) // loja Omie não vê
    assert.equal(itemVisivel(i, NAV_ITEMS, { ...dev, estoqueProprio: true }), true)
    assert.equal(itemVisivel(i, NAV_ITEMS, { ...dev, estoqueProprio: true, isSuperAdmin: false }), false) // cliente de loja sem a flag não vê
    // Loja com financas_novo: o cliente passa a ver (as permissões de cada tela continuam valendo) e a etiqueta "só dev" some.
    const lojaLiberada: CtxVisibilidade = { ...dev, estoqueProprio: true, isSuperAdmin: false, financasNovo: true }
    assert.equal(itemVisivel(i, NAV_ITEMS, lojaLiberada), true, `${i.href} loja com financas_novo`)
    assert.equal(itemVisivel(i, NAV_ITEMS, { ...lojaLiberada, estoqueProprio: false }), false) // loja Omie continua fora, mesmo com a flag
    const pronto = modulosVisiveis([fin], NAV_ITEMS, lojaLiberada)[0]
    assert.ok(pronto.telas.some((t) => t.href === '/financeiro' && !t.soDev))
  }
  assert.ok(itens.some((i) => i.emBreve)) // OFX, relatórios etc. ainda não existem
})

test('financas_novo só libera /financeiro: o resto do só-dev continua escondido do cliente', () => {
  const ctx: CtxVisibilidade = { ...dev, estoqueProprio: true, temEstoque: true, isSuperAdmin: false, financasNovo: true }
  const compras = NAV_ITEMS.find((n) => n.href === '/requisicao-compra')!
  assert.equal(navItemVisivel(compras, ctx), false)
  assert.equal(navItemVisivel(compras, { ...ctx, financasNovo: false }), false)
  const hoje = NAV_ITEMS.find((n) => n.href === '/financeiro')!
  assert.equal(navItemVisivel(hoje, ctx), true)
  assert.equal(navItemVisivel(hoje, { ...ctx, financasNovo: false }), false) // sem a flag: nada muda
  assert.equal(navItemVisivel(hoje, { ...ctx, financasNovo: undefined }), false)
  // Com a flag, a permissão do menu continua mandando (sem 'Financeiro - Contas a pagar' o item some).
  assert.equal(navItemVisivel(hoje, { ...ctx, rotasVisiveis: ['/home'] }), false)
  assert.equal(navItemVisivel(hoje, { ...ctx, rotasVisiveis: ['/financeiro'] }), true)
})

test('ehRotaFinancas: só /financeiro e filhas', () => {
  assert.equal(ehRotaFinancas('/financeiro'), true)
  assert.equal(ehRotaFinancas('/financeiro/bancos?x=1'), true)
  assert.equal(ehRotaFinancas('/financeiro-antigo'), false)
  assert.equal(ehRotaFinancas('/relatorio-cmv'), false)
  assert.equal(ehRotaFinancas(undefined), false)
})

test('ids dos 7 módulos únicos, na ordem do menu', () => {
  assert.deepEqual(
    MODULOS.map((m) => m.id),
    ['inicio', 'estoque', 'compras', 'producao', 'fiscal', 'financas', 'administracao']
  )
})

test('ROTAS_SO_DEV do servidor e o espelho da central não se afastam', () => {
  const fonte = readFileSync(join(raiz, 'lib', 'recursos-dev.ts'), 'utf8')
  const bloco = /ROTAS_SO_DEV = \[([\s\S]*?)\] as const/.exec(fonte)?.[1] ?? ''
  const reais = [...bloco.matchAll(/'([^']+)'/g)].map((m) => m[1]).sort()
  assert.deepEqual([...ROTAS_SO_DEV_ESPELHO].sort(), reais)
})

test('toda rota de ROTAS_SO_DEV que está na central ganha a etiqueta "só dev"', () => {
  for (const i of todosItens) {
    if (!i.href) continue
    const h = semQuery(i.href)
    const emTeste = ROTAS_SO_DEV_ESPELHO.some((r) => h === r || h.startsWith(r + '/'))
    if (emTeste) assert.equal(itemSoDev(i, NAV_ITEMS), true, `${i.href} deveria ser "só dev"`)
  }
})

const dev: CtxVisibilidade = {
  desktop: false,
  isAdmin: false,
  isSuperAdmin: true,
  podeGerirUsuarios: false,
  rotasVisiveis: null,
  estoqueProprio: false,
  temEstoque: false,
  pedidosOmie: false,
}

test('visibilidade herda as regras do menu atual (loja, admin, superAdmin, permissão)', () => {
  const kardex = todosItens.find((i) => i.href === '/estoque/kardex')!
  assert.equal(itemVisivel(kardex, NAV_ITEMS, dev), false) // /estoque exige comEstoque
  assert.equal(itemVisivel(kardex, NAV_ITEMS, { ...dev, temEstoque: true }), true)

  const pedidos = todosItens.find((i) => i.href === '/pedido-compra')!
  assert.equal(itemVisivel(pedidos, NAV_ITEMS, dev), false) // soEstoqueProprio
  assert.equal(itemVisivel(pedidos, NAV_ITEMS, { ...dev, pedidosOmie: true }), true) // ouPedidosOmie (lista)
  const pedido = todosItens.find((i) => i.href === '/pedido-compra/novo')!
  // Criar pedido na loja Omie exige a gravação no Omie (C1, desligada): o botão é só de estoque próprio.
  assert.equal(itemVisivel(pedido, NAV_ITEMS, { ...dev, pedidosOmie: true }), false)
  assert.equal(itemVisivel(pedido, NAV_ITEMS, { ...dev, estoqueProprio: true }), true)
  assert.equal(itemVisivel(pedido, NAV_ITEMS, { ...dev, isSuperAdmin: false, estoqueProprio: true }), false)

  const log = todosItens.find((i) => i.href === '/log')!
  assert.equal(itemVisivel(log, NAV_ITEMS, dev), false) // admin
  assert.equal(itemVisivel(log, NAV_ITEMS, { ...dev, isAdmin: true }), true)

  const produtos = todosItens.find((i) => i.href === '/produto')!
  assert.equal(itemVisivel(produtos, NAV_ITEMS, { ...dev, rotasVisiveis: ['/home'] }), false) // permissão
  assert.equal(itemVisivel(produtos, NAV_ITEMS, { ...dev, rotasVisiveis: ['/produto'] }), true)
})

test('Finanças aparece sempre no menu; módulos sem nenhum item visível somem', () => {
  const ids = modulosVisiveis(MODULOS, NAV_ITEMS, dev).map((m) => m.id)
  assert.ok(ids.includes('financas'))
  assert.ok(ids.includes('inicio'))
  // sem nenhuma permissão e sem ser dev/admin: só sobra Finanças (itens "em breve" não dependem de permissão)
  const nada: CtxVisibilidade = { ...dev, isSuperAdmin: false, rotasVisiveis: [] }
  assert.deepEqual(modulosVisiveis(MODULOS, NAV_ITEMS, nada).map((m) => m.id), ['financas'])
  // com só /home liberado volta o Dashboard e nada mais
  const soHome: CtxVisibilidade = { ...nada, rotasVisiveis: ['/home'] }
  assert.deepEqual(modulosVisiveis(MODULOS, NAV_ITEMS, soHome).map((m) => m.id), ['inicio', 'financas'])
})

test('Estoque mínimo herda /sugestao-compra e pertence a Compras', () => {
  const minimo = todosItens.find((i) => i.href === '/sugestao-compra?ver=abaixo')!
  assert.equal(minimo.regra, '/sugestao-compra')
  assert.equal(minimo.ref, true)
  assert.equal(moduloDoPath('/sugestao-compra'), 'compras')
  assert.equal(itemVisivel(minimo, NAV_ITEMS, { ...dev, temEstoque: false }), false)
  assert.equal(itemVisivel(minimo, NAV_ITEMS, { ...dev, temEstoque: true }), true)
})

test('relatórios respeitam o modo da loja como a página /relatorios', () => {
  const ops = todosItens.find((i) => i.href === '/relatorio-ops')!
  const lucro = todosItens.find((i) => i.href === '/relatorio-lucro')!
  const gestor = { ...dev, isAdmin: true }
  assert.equal(itemVisivel(ops, NAV_ITEMS, gestor), false) // modo 'nenhum'
  assert.equal(itemVisivel(ops, NAV_ITEMS, { ...gestor, temEstoque: true }), true)
  assert.equal(itemVisivel(lucro, NAV_ITEMS, { ...gestor, temEstoque: true }), false) // só estoque próprio
  assert.equal(itemVisivel(lucro, NAV_ITEMS, { ...gestor, temEstoque: true, estoqueProprio: true }), true)
})

test('itens que a página só aceita em certo modo de loja carregam a flag', () => {
  const gestor = { ...dev, isAdmin: true }
  const achar = (h: string) => todosItens.find((i) => i.href === h)!
  const forn = achar('/relatorio-produtos-fornecedor')
  assert.equal(forn.comEstoque, true)
  assert.equal(itemVisivel(forn, NAV_ITEMS, gestor), false) // modo 'nenhum'
  assert.equal(itemVisivel(forn, NAV_ITEMS, { ...gestor, temEstoque: true }), true)
  for (const h of ['/produto/importar', '/fornecedor/importar', '/nota-fiscal/importar', '/nota-fiscal/nova', '/nota-fiscal/etapas', '/pedido-compra/importar']) {
    assert.equal(achar(h).soEstoqueProprio, true, h)
    assert.equal(itemVisivel(achar(h), NAV_ITEMS, { ...gestor, temEstoque: true, pedidosOmie: true }), false, `${h} em loja Omie`)
  }
  const kardex = achar('/estoque/kardex')
  assert.equal(itemVisivel(kardex, NAV_ITEMS, { ...gestor, temEstoque: true }), true) // Omie
  assert.equal(itemVisivel(kardex, NAV_ITEMS, { ...gestor, temEstoque: true, estoqueProprio: true }), false) // redireciona
})

test('Cargos herdam /usuario; Sincronização só no desktop; Produtos substitutos herdam /produto', () => {
  const cargos = todosItens.find((i) => i.href === '/cargo')!
  assert.equal(cargos.regra, '/usuario')
  assert.equal(itemVisivel(cargos, NAV_ITEMS, dev), false)
  assert.equal(itemVisivel(cargos, NAV_ITEMS, { ...dev, podeGerirUsuarios: true }), true)
  const sinc = todosItens.find((i) => i.href === '/sincronizacao')!
  assert.equal(itemVisivel(sinc, NAV_ITEMS, dev), false)
  assert.equal(itemVisivel(sinc, NAV_ITEMS, { ...dev, desktop: true }), true)
  const subst = todosItens.find((i) => i.href === '/produto-substituicao')!
  assert.equal(itemVisivel(subst, NAV_ITEMS, { ...dev, rotasVisiveis: ['/home'] }), false)
  assert.equal(itemVisivel(subst, NAV_ITEMS, { ...dev, rotasVisiveis: ['/produto'] }), true)
})

test('"Minha loja" mantém o cadeado para quem não é admin global', () => {
  const m = modulosVisiveis(MODULOS, NAV_ITEMS, { ...dev, podeGerirUsuarios: true }).find((x) => x.id === 'administracao')!
  const item = m.telas.find((i) => i.href === '/minha-loja')!
  assert.equal(item.cadeado, true)
})

test('navItemVisivel equivale ao filtro original do menu para todo NAV_ITEMS', () => {
  const original = (i: (typeof NAV_ITEMS)[number], c: CtxVisibilidade) => {
    const permitidas = c.rotasVisiveis ? new Set(c.rotasVisiveis) : null
    return (
      (!i.admin || c.isAdmin) &&
      (!i.gestaoUsuarios || c.isAdmin || c.podeGerirUsuarios) &&
      (!i.superAdmin || c.isSuperAdmin) &&
      (!i.soGestao || c.isAdmin || c.podeGerirUsuarios) &&
      (!i.soEstoqueProprio || c.estoqueProprio || (i.ouPedidosOmie && c.pedidosOmie)) &&
      (!i.comEstoque || c.temEstoque) &&
      (!i.soPacioli || !!c.pacioli) &&
      (permitidas === null || permitidas.has(i.href) || (!!i.soPacioli && !!c.pacioli))
    )
  }
  const bool = [false, true]
  for (const isAdmin of bool) for (const isSuperAdmin of bool) for (const podeGerirUsuarios of bool)
    for (const estoqueProprio of bool) for (const temEstoque of bool) for (const pedidosOmie of bool)
      for (const rotasVisiveis of [null, [], NAV_ITEMS.slice(0, 15).map((n) => n.href)]) {
        const c: CtxVisibilidade = { isAdmin, isSuperAdmin, podeGerirUsuarios, estoqueProprio, temEstoque, pedidosOmie, rotasVisiveis, desktop: false }
        for (const i of NAV_ITEMS) assert.equal(navItemVisivel(i, c), !!original(i, c), `${i.href} ${JSON.stringify(c)}`)
      }
})

test('menu novo: dev como antes; não-dev só com a loja liberada; "antigo" sempre vence', () => {
  // dev (loja liberada ou não)
  assert.equal(menuNovoAtivo(true, null), true)
  assert.equal(menuNovoAtivo(true, 'novo'), true)
  assert.equal(menuNovoAtivo(true, 'antigo'), false)
  assert.equal(menuNovoAtivo(true, null, true), true)
  // não-dev sem liberação: nunca (padrão do parâmetro = loja não liberada)
  assert.equal(menuNovoAtivo(false, null), false)
  assert.equal(menuNovoAtivo(false, 'novo'), false)
  assert.equal(menuNovoAtivo(false, null, false), false)
  assert.equal(menuNovoAtivo(false, 'novo', false), false)
  // não-dev com loja liberada: padrão novo; escolheu antigo, antigo
  assert.equal(menuNovoAtivo(false, null, true), true)
  assert.equal(menuNovoAtivo(false, 'novo', true), true)
  assert.equal(menuNovoAtivo(false, 'antigo', true), false)
  assert.equal(menuNovoDisponivel(false, false), false)
  assert.equal(menuNovoDisponivel(false, true), true)
  assert.equal(menuNovoDisponivel(true, false), true)
})

test('menu novo para não-dev: itens só-dev e Pacioli nunca aparecem; item sem permissão não aparece', () => {
  const base: CtxVisibilidade = {
    isAdmin: true, isSuperAdmin: false, podeGerirUsuarios: true, rotasVisiveis: null,
    estoqueProprio: true, temEstoque: true, pedidosOmie: true, desktop: true, pacioli: true,
  }
  const dev: CtxVisibilidade = { ...base, isSuperAdmin: true }
  const todos = MODULOS.flatMap((m) => itensDoModulo(m)).filter((i) => !i.emBreve && i.href)
  // Mesmo Admin com tudo ligado: não-dev não recebe item só-dev nem Pacioli.
  for (const i of todos) {
    const so = itemSoDev(i, NAV_ITEMS) || navDoItem(i, NAV_ITEMS)?.soPacioli
    if (so) {
      assert.equal(itemVisivel(i, NAV_ITEMS, base), false, `${i.href} deveria sumir para não-dev`)
      assert.equal(itemVisivel(i, NAV_ITEMS, dev), navDoItem(i, NAV_ITEMS) ? navItemVisivel(navDoItem(i, NAV_ITEMS)!, dev) : true, `${i.href} dev`)
    }
  }
  const pacioli = todos.find((i) => i.href === '/pacioli')!
  assert.equal(itemVisivel(pacioli, NAV_ITEMS, base), false)
  assert.equal(itemVisivel(pacioli, NAV_ITEMS, dev), true)
  assert.ok(todos.some((i) => itemSoDev(i, NAV_ITEMS)), 'existe ao menos um item só-dev para testar')
  // Para não-dev, o conjunto visível é exatamente o permitido (navItemVisivel) menos só-dev/Pacioli.
  const comum: CtxVisibilidade = { ...base, isAdmin: false, podeGerirUsuarios: false, rotasVisiveis: ['/estoque'] }
  for (const i of todos) {
    const n = navDoItem(i, NAV_ITEMS)
    const so = itemSoDev(i, NAV_ITEMS) || !!n?.soPacioli
    const flagsOk = !(i.soEstoqueProprio && !comum.estoqueProprio) && !(i.comEstoque && !comum.temEstoque) &&
      !(i.soOmie && (comum.estoqueProprio || !comum.temEstoque)) && !(i.soDesktop && !comum.desktop)
    const esperado = !so && flagsOk && (n ? navItemVisivel(n, comum) : true)
    assert.equal(itemVisivel(i, NAV_ITEMS, comum), esperado, i.href)
  }
  assert.equal(itemVisivel(todos.find((i) => i.href === '/estoque')!, NAV_ITEMS, comum), true)
  // Rota fora das permitidas some.
  const semPerm = todos.find((i) => { const n = navDoItem(i, NAV_ITEMS); return n && !n.admin && !n.superAdmin && !n.soPacioli && n.href !== '/estoque' && !itemSoDev(i, NAV_ITEMS) })
  assert.ok(semPerm)
  assert.equal(itemVisivel(semPerm, NAV_ITEMS, { ...comum, rotasVisiveis: [] }), false)
})

test('módulo ativo pelo pathname, inclusive rotas filhas', () => {
  assert.equal(moduloDoPath('/central/compras'), 'compras')
  assert.equal(moduloDoPath('/central/inexistente'), null)
  assert.equal(moduloDoPath('/pedido-compra/123/editar'), 'compras')
  assert.equal(moduloDoPath('/estoque/correcoes'), 'estoque')
  assert.equal(moduloDoPath('/estoque/produto/ABC'), 'estoque')
  assert.equal(moduloDoPath('/ordem-producao/nova'), 'producao')
  assert.equal(moduloDoPath('/home'), 'inicio')
  assert.equal(moduloDoPath('/sugestao-compra'), 'compras')
})

test('"+ Ordem de produção" aparece também na loja Omie (a tela cria a OP lá)', () => {
  const op = todosItens.find((i) => i.href === '/ordem-producao?criar=1')!
  assert.equal(itemVisivel(op, NAV_ITEMS, { ...dev, estoqueProprio: false }), true)
})
