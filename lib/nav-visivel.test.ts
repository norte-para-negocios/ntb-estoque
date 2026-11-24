import { test } from 'node:test'
import assert from 'node:assert/strict'
import { navItemVisivel, type CtxVisibilidade } from './nav-visivel.ts'
import type { Acesso, ModuloId } from './plataforma/modulos-puro.ts'

const base: CtxVisibilidade = {
  isAdmin: false,
  isSuperAdmin: false,
  podeGerirUsuarios: false,
  rotasVisiveis: null,
  estoqueProprio: true,
  temEstoque: true,
  pedidosOmie: false,
  desktop: false,
}

const modulos = (cozinha: Acesso): Record<ModuloId, Acesso> =>
  ({ dashboard: 'abre', vendas: 'abre', erp: 'abre', cozinha, pacioli: 'abre' })

test('item de módulo em vitrine some do menu', () => {
  assert.equal(navItemVisivel({ href: '/cozinha' }, { ...base, modulos: modulos('vitrine') }), false)
})

test('item de módulo que abre aparece', () => {
  assert.equal(navItemVisivel({ href: '/cozinha' }, { ...base, modulos: modulos('abre') }), true)
})

test('item de módulo suspenso (consulta) continua no menu', () => {
  assert.equal(navItemVisivel({ href: '/cozinha' }, { ...base, modulos: modulos('consulta') }), true)
})

test('sem ctx.modulos o menu fica como hoje', () => {
  assert.equal(navItemVisivel({ href: '/cozinha' }, base), true)
})

test('rota livre nunca some pelo módulo', () => {
  const tudoVitrine = { dashboard: 'vitrine', vendas: 'vitrine', erp: 'vitrine', cozinha: 'vitrine', pacioli: 'vitrine' } as const
  assert.equal(navItemVisivel({ href: '/usuario' }, { ...base, modulos: tudoVitrine }), true)
  assert.equal(navItemVisivel({ href: '/estoque' }, { ...base, modulos: tudoVitrine }), false)
})

test('não admin sem /cozinha nas rotas: cozinha aberta aparece, vitrine/consulta seguem a regra de sempre', () => {
  const naoAdmin = { ...base, rotasVisiveis: ['/estoque'] }
  assert.equal(navItemVisivel({ href: '/cozinha' }, { ...naoAdmin, modulos: modulos('abre') }), true)
  assert.equal(navItemVisivel({ href: '/cozinha/eventos' }, { ...naoAdmin, modulos: modulos('abre') }), true)
  assert.equal(navItemVisivel({ href: '/cozinha' }, { ...naoAdmin, modulos: modulos('vitrine') }), false)
  assert.equal(navItemVisivel({ href: '/cozinha' }, { ...naoAdmin, modulos: modulos('consulta') }), false)
  // sem ctx.modulos (padrão de antes): continua escondido
  assert.equal(navItemVisivel({ href: '/cozinha' }, naoAdmin), false)
  // outras rotas não ganham o atalho
  assert.equal(navItemVisivel({ href: '/produto' }, { ...naoAdmin, modulos: modulos('abre') }), false)
  assert.equal(navItemVisivel({ href: '/estoque' }, { ...naoAdmin, modulos: modulos('abre') }), true)
})

// F-29: gerente e estoquista não gerem a Cozinha (o layout da /cozinha responde "não encontrada"): o link não pode aparecer.
test('Cozinha (soGestao): some para quem não gere, mesmo com o módulo aberto e a rota liberada', () => {
  const cozinha = { href: '/cozinha', soGestao: true }
  const gerente = { ...base, rotasVisiveis: ['/estoque', '/cozinha'], modulos: modulos('abre') }
  assert.equal(navItemVisivel(cozinha, gerente), false)
  assert.equal(navItemVisivel(cozinha, { ...gerente, rotasVisiveis: ['/estoque'] }), false)
})

test('Cozinha (soGestao): dono (Admin) e gerente de loja (AdminLoja) seguem com o link', () => {
  const cozinha = { href: '/cozinha', soGestao: true }
  const nav = { ...base, modulos: modulos('abre') }
  assert.equal(navItemVisivel(cozinha, { ...nav, isAdmin: true, isSuperAdmin: true }), true)
  assert.equal(navItemVisivel(cozinha, { ...nav, podeGerirUsuarios: true, rotasVisiveis: ['/estoque'] }), true)
})

test('item da Cozinha em NAV_ITEMS está marcado como soGestao', async () => {
  const { NAV_ITEMS } = await import('../components/shell/NavItems.ts')
  assert.equal(NAV_ITEMS.find((n) => n.href === '/cozinha')?.soGestao, true)
})

// Achado 12: AdminLoja sem loja vinculada não vê link que levaria a 404.
test('podeGerirNoMenu: alinhada ao layout da /cozinha (getAtorGestao().podeGerir)', async () => {
  const { podeGerirNoMenu } = await import('./nav-visivel.ts')
  assert.equal(podeGerirNoMenu('Admin', 0), true)
  assert.equal(podeGerirNoMenu('AdminLoja', 2), true)
  assert.equal(podeGerirNoMenu('AdminLoja', 0), false)
  assert.equal(podeGerirNoMenu('Gerente', 3), false)
  assert.equal(podeGerirNoMenu(null, 1), false)
})
