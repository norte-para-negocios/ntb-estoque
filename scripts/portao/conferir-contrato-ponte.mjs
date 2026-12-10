// Confere o código atual das rotas do ERP contra o contrato do Vendas em uso nas lojas.
// Uso: node scripts/portao/conferir-contrato-ponte.mjs [--contrato arquivo.json]... [--vendas DIR_DO_VENDAS] [--json]
// Sem --contrato confere todos os contratos/vendas-*-para-erp.json. Sai com 1 se reprovar. Só lê arquivos: sem rede, sem banco, sem deploy.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { carregarContrato, conferir, conferirOrigemVendas, resumo, validarContrato } from './contrato-ponte.ts'

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const args = process.argv.slice(2)
const contratos = []
let vendas = null
let json = false
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--contrato') contratos.push(path.resolve(args[++i]))
  else if (args[i] === '--vendas') vendas = path.resolve(args[++i])
  else if (args[i] === '--json') json = true
  else { console.error(`argumento desconhecido: ${args[i]}`); process.exit(2) }
}
if (!contratos.length) {
  const dir = path.join(raiz, 'contratos')
  for (const f of fs.existsSync(dir) ? fs.readdirSync(dir).sort() : []) if (/^vendas-.*-para-erp\.json$/.test(f)) contratos.push(path.join(dir, f))
}
if (!contratos.length) { console.error('REPROVADO: nenhum contrato em contratos/ (o portão não pode passar sem contrato)'); process.exit(1) }

let reprovou = false
const saida = []
for (const arq of contratos) {
  const c = carregarContrato(arq)
  const problemas = validarContrato(c)
  let achados = problemas.length ? [] : conferir(raiz, c)
  if (vendas) achados = achados.concat(conferirOrigemVendas(vendas, c))
  const r = resumo(achados)
  if (problemas.length || !r.passou) reprovou = true
  saida.push({ contrato: path.basename(arq), release: c.release, chamadas: c.chamadas?.length ?? 0, problemas, achados, ...r })
  if (json) continue
  console.log(`\nContrato ${path.basename(arq)} (Vendas ${c.release}, ${c.chamadas?.length ?? 0} chamadas)`)
  for (const p of problemas) console.log(`  CONTRATO INVÁLIDO: ${p}`)
  for (const a of achados) console.log(`  [${a.gravidade === 'erro' ? 'ERRO' : 'aviso'}] ${a.tipo} | ${a.chamada} (${a.metodo} ${a.rota})${a.campo ? ` | ${a.campo}` : ''}\n         ${a.mensagem}`)
  console.log(problemas.length || !r.passou ? `  REPROVADO: ${r.erros} erro(s), ${r.avisos} aviso(s)` : `  PASSOU: nenhuma rota, método ou campo usado pelo Vendas ${c.release} foi quebrado (${r.avisos} aviso(s))`)
}
if (json) console.log(JSON.stringify(saida, null, 2))
process.exit(reprovou ? 1 : 0)
