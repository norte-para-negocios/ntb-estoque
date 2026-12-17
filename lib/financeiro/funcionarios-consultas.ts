// @ts-expect-error: o node --test exige a extensão .ts no import; o tsc do Next não a aceita
import { semMigration, type Db } from './consultas.ts'
// @ts-expect-error: idem
import { mascararValor, type Mascarado, type ValeTipo } from './funcionarios-puro.ts'

// Leitura dos funcionários (migration 486). Recebe o cliente por parâmetro (testável com cliente falso).
// SEGURANÇA DO SALÁRIO: sem `podeVerSalario`, as colunas `salario` e `vale_valor` NEM SÃO LIDAS do banco; o valor nunca chega ao
// componente nem ao navegador. A tela usa só o que sai daqui.

export type Funcionario = {
  id: number; nome: string; cpf: string | null; cargoTexto: string | null; admissao: string | null; demissao: string | null; ativo: boolean
  fornecedorId: number; diaSalario: number; valeTipo: ValeTipo; valeDia: number
  pixTipo: string | null; pixChave: string | null; banco: string | null; agencia: string | null; conta: string | null
  titular: string | null; observacao: string | null
  /** null = o usuário não pode ver salários (a tela mostra •••). */
  salario: number | null
  /** Valor fixo (R$) ou porcentagem do vale; null = oculto. */
  valeValor: number | null
  salarioOculto: boolean
}

const COLUNAS = 'id, nome, cpf, cargo_texto, admissao, demissao, ativo, fornecedor_id, dia_salario, vale_tipo, vale_dia, pix_tipo, pix_chave, banco, agencia, conta, titular, observacao'
const COLUNAS_SALARIO = `${COLUNAS}, salario, vale_valor`

type Linha = Record<string, unknown>
const n = (v: unknown) => Number(v ?? 0)
const t = (v: unknown) => (v == null || v === '' ? null : String(v))

export function montarFuncionario(l: Linha, podeVerSalario: boolean): Funcionario {
  return {
    id: n(l.id), nome: String(l.nome ?? ''), cpf: t(l.cpf), cargoTexto: t(l.cargo_texto), admissao: t(l.admissao), demissao: t(l.demissao), ativo: !!l.ativo,
    fornecedorId: n(l.fornecedor_id), diaSalario: n(l.dia_salario) || 5, valeTipo: (t(l.vale_tipo) ?? 'nenhum') as ValeTipo, valeDia: n(l.vale_dia) || 20,
    pixTipo: t(l.pix_tipo), pixChave: t(l.pix_chave), banco: t(l.banco), agencia: t(l.agencia), conta: t(l.conta), titular: t(l.titular),
    observacao: t(l.observacao),
    // defesa em profundidade: mesmo que a linha traga o valor, sem permissão ele é descartado aqui
    salario: podeVerSalario && l.salario != null ? n(l.salario) : null,
    valeValor: podeVerSalario && l.vale_valor != null ? n(l.vale_valor) : null,
    salarioOculto: !podeVerSalario,
  }
}

export async function listarFuncionarios(db: Db, lojaId: number, podeVerSalario: boolean): Promise<{ funcionarios: Funcionario[]; semMigration: boolean }> {
  const { data, error } = await db.from('fin_funcionarios').select(podeVerSalario ? COLUNAS_SALARIO : COLUNAS).eq('loja_id', lojaId)
    .order('ativo', { ascending: false }).order('nome', { ascending: true })
  if (error) {
    if (semMigration(error)) return { funcionarios: [], semMigration: true }
    throw new Error(`Não foi possível carregar os funcionários: ${error.message}`)
  }
  return { funcionarios: ((data ?? []) as unknown as Linha[]).map((l) => montarFuncionario(l, podeVerSalario)), semMigration: false }
}

export async function lerFuncionario(db: Db, lojaId: number, id: number, podeVerSalario: boolean): Promise<Funcionario | null> {
  const { data, error } = await db.from('fin_funcionarios').select(podeVerSalario ? COLUNAS_SALARIO : COLUNAS).eq('loja_id', lojaId).eq('id', id).maybeSingle()
  if (error) {
    if (semMigration(error)) return null
    throw new Error(`Não foi possível carregar o funcionário: ${error.message}`)
  }
  return data ? montarFuncionario(data as unknown as Linha, podeVerSalario) : null
}

export type ContaDoFuncionario = {
  id: number; numero: number; data_vencimento: string; status: string; origem_tipo: string; valor_a_confirmar: boolean; funcionario_tipo: string | null
  valor: number; valor_quitado: number; restante: number
}

/** Contas a pagar do funcionário, JÁ mascaradas: sem "Ver salarios" os valores saem null (a tela mostra •••). */
export async function contasDoFuncionario(db: Db, lojaId: number, id: number, podeVerSalario: boolean): Promise<Mascarado<ContaDoFuncionario>[]> {
  const { data, error } = await db.from('fin_titulos_pagar')
    .select('id, numero, data_vencimento, status, origem_tipo, valor_a_confirmar, funcionario_tipo, valor, valor_quitado')
    .eq('loja_id', lojaId).eq('funcionario_id', id).neq('status', 'cancelado').order('data_vencimento', { ascending: false }).limit(60)
  // coluna funcionario_id ainda não existe (486 não aplicada) = nenhuma conta; outro erro é real
  if (error) {
    if (semMigration(error) || error.code === '42703') return []
    throw new Error(`Não foi possível carregar as contas do funcionário: ${error.message}`)
  }
  return ((data ?? []) as unknown as Linha[]).map((l) => {
    const valor = n(l.valor), quitado = n(l.valor_quitado)
    const base: ContaDoFuncionario = {
      id: n(l.id), numero: n(l.numero), data_vencimento: String(l.data_vencimento), status: String(l.status), origem_tipo: String(l.origem_tipo ?? 'funcionario'),
      valor_a_confirmar: !!l.valor_a_confirmar, funcionario_tipo: t(l.funcionario_tipo), valor, valor_quitado: quitado, restante: Math.round((valor - quitado) * 100) / 100,
    }
    // conta ligada ao funcionário é sempre tratada como salário (mesmo que a origem venha diferente)
    return mascararValor(podeVerSalario, { ...base, origem_tipo: 'funcionario' })
  })
}
