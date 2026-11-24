// Venda do ntb-vendas -> estoque no Omie (2026-09-28, virada do Sertao pra loja 4 real).
//
// Regra do dono: toda venda BAIXA estoque, com ou sem nota fiscal, e o que o Omie
// recusar por frequencia fica na fila e vai depois. Por item vendido:
//   1. Ordem de Producao criada+concluida (consome os insumos da ficha tecnica e
//      da entrada no produto pronto). Produto sem estrutura (revenda: cerveja,
//      refrigerante) o Omie recusa -- guardado em produto_sem_estrutura pra nao
//      tentar de novo a cada venda.
//   2. Saida (ajuste SAI) do produto vendido no mesmo local da OP, pelo mesmo
//      caminho dos ajustes manuais (tabela `movimentos`), que ja tem retry
//      automatico no cron retry-ajustes-movimentos. Venda COM nota vai pro Omie com
//      origem "PDV" (movimento do PDV); venda SEM nota e baixa comum ("AJU") -- regra 30/09.
// Falha TRANSITORIA na OP (ou na nota, ver app/api/integracao/nota-fiscal) vai
// pra vendas_integracao_fila e o cron retry-integracao-vendas reenvia.
import { comEsperaDeCmc, repetirSeCalculoPendente } from '@/lib/vendas/saida-com-espera'
import { cabeNoPrazo, decidirFilaJaExiste, ehRecusaPorConcorrencia, ESPERA_CONCORRENCIA_MS, esperasCmcDaSaida, jaEstaNaFila, linhaOPLocalSemConsulta, passouDoPrazo } from '@/lib/vendas/prazo-venda'
import { comPrazoOmie, prazoOmieAtual } from '@/lib/omie/contexto-prazo'
import { ehProdutoServico, resultadoServico } from '@/lib/vendas/servico-venda'
import { refDaFilaOp } from '@/lib/vendas/registro-pedido-venda'
import { escaparLike } from '@/lib/vendas/pedido-ref-puro'
import type { SupabaseClient } from '@supabase/supabase-js'
import { incluirOrdemProducao, concluirOrdemProducao, fetchOrdemProducao, consultarOPPorCodInt } from '@/lib/omie/ordem-producao'
import { codigoOPDaVenda, chaveSaidaVenda, classificarErroSaidaVenda, decidirOPVenda, patchOPNaoConcluida, type VinculoOP } from '@/lib/vendas/venda-idempotente'
import { incluirNfce, type IncluirNfcePayload } from '@/lib/omie/nota-fiscal-venda'
import { logIntegrationAttempt, type LojaOmie } from '@/lib/omie/client'
import { bloqueioDaResposta, ehRecusaDoDisjuntor, classificarErroOmie, proximaTentativa, statusFalhaConclusaoOP, type TipoErroOmie } from '@/lib/omie/erros-omie'
import { reenviarMovimentoManual } from '@/lib/movimentos/reenviar-manual'
import { dataCriacaoBahia, hojeBahiaISO } from '@/lib/data-bahia'
import { localDaVenda, obsDaBaixa, origemDaVenda, type LojaLocais } from '@/lib/vendas/local-venda'

export type LojaVenda = LojaOmie & LojaLocais

const MAX_TENTATIVAS_FILA = 60

async function localPadrao(supabase: SupabaseClient, lojaId: number): Promise<number | null> {
  const { data } = await supabase
    .from('local_estoques')
    .select('codigo_local_estoque')
    .eq('loja_id', lojaId)
    .eq('padrao', 'S')
    .limit(1)
    .maybeSingle<{ codigo_local_estoque: number }>()
  return data?.codigo_local_estoque ?? null
}

export type PayloadOp = {
  codigo: string
  codigo_produto: number
  quantidade: number
  cCodIntOP: string
  obs: string
  codigoLocalEstoque: number | null
  dData: string // d/m/Y
}

type ResultadoOp = { ok: boolean; nCodOP?: number; semEstrutura?: boolean; naFila?: boolean; erro?: string }

/** Atualiza o vínculo venda→OP (migration 178). Sem vínculo (OP antiga, código por hora) não faz nada. */
async function marcarVinculo(supabase: SupabaseClient, lojaId: number, codIntOP: string, campos: { n_cod_op?: number; estado: VinculoOP['estado'] }) {
  const { error } = await supabase
    .from('venda_op_vinculo')
    .update({ ...campos, atualizado_em: new Date().toISOString() })
    .eq('loja_id', lojaId)
    .eq('cod_int_op', codIntOP)
  if (error) console.error('vendas-integracao: falha ao atualizar venda_op_vinculo', codIntOP, error.message)
}

async function lerVinculo(supabase: SupabaseClient, lojaId: number, codIntOP: string): Promise<VinculoOP | null> {
  const { data } = await supabase
    .from('venda_op_vinculo')
    .select('cod_int_op, n_cod_op, estado')
    .eq('loja_id', lojaId)
    .eq('cod_int_op', codIntOP)
    .maybeSingle<VinculoOP>()
  return data ?? null
}

/** Espera do cálculo pendente/Sem CMC só se terminar antes do prazo da rota (sem prazo: sempre). */
const cabeAgora = (ms: number) => cabeNoPrazo(prazoOmieAtual(), Date.now(), ms)

/**
 * Reflete a OP da venda em ordens_producao (03/11/2026). Consulta o Omie (fetchOrdemProducao) e marca a origem / a
 * falha de conclusão; se a consulta não rola (prazo da rota vencido: omieRequest nem chama; ou Omie falhou), grava a
 * linha mínima — sem ela o retry-op-conclusao, que lê ordens_producao.conclusao_status, nunca acharia a OP.
 */
async function registrarOPLocal(supabase: SupabaseClient, loja: LojaVenda, nCodOP: number, p: PayloadOp, erroConclusao?: string) {
  if (loja.is_test) return
  const agoraISO = new Date().toISOString()
  const status = erroConclusao ? statusFalhaConclusaoOP(erroConclusao) : undefined
  const consultou = await fetchOrdemProducao(loja, nCodOP).then(() => true, () => false)
  if (consultou) {
    const { data } = await supabase
      .from('ordens_producao')
      // Marca a origem ("Venda ntb-vendas #pedido [Produção]": a tela mostra "Norte Vendas"; o sync não sobrescreve
      // `observacao`) e, se a conclusão falhou, deixa a OP para o retry-op-conclusao.
      .update(erroConclusao ? { ...patchOPNaoConcluida(p.obs, erroConclusao, agoraISO), conclusao_status: status } : { observacao: p.obs })
      .eq('loja_id', loja.id)
      .eq('identificacao_n_cod_op', nCodOP)
      .select('id')
    if (data?.length) return
  }
  const { error } = await supabase
    .from('ordens_producao')
    .upsert(linhaOPLocalSemConsulta(loja.id, nCodOP, p, { concluida: !erroConclusao, erro: erroConclusao, status, agoraISO }), { onConflict: 'loja_id,identificacao_n_cod_op' })
  if (error) console.error('vendas-integracao: falha ao gravar OP local', nCodOP, error.message)
}

/** Conclui uma OP que já existe no Omie. Falha transitória: OP marcada para o retry-op-conclusao. */
async function concluirOPExistente(supabase: SupabaseClient, loja: LojaVenda, p: PayloadOp, nCodOP: number): Promise<ResultadoOp & { tipoErro?: TipoErroOmie }> {
  try {
    await repetirSeCalculoPendente(() => concluirOrdemProducao(loja, nCodOP, p.dData, p.quantidade, 'Concluída automaticamente (venda ntb-vendas)'), { podeEsperar: cabeAgora })
    await marcarVinculo(supabase, loja.id, p.cCodIntOP, { n_cod_op: nCodOP, estado: 'concluida' })
    await registrarOPLocal(supabase, loja, nCodOP, p)
    return { ok: true, nCodOP }
  } catch (e) {
    // A OP existe no Omie: não reenfileirar a criação (duplicaria).
    const msg = e instanceof Error ? e.message : String(e)
    await registrarOPLocal(supabase, loja, nCodOP, p, msg)
    const tipoErro = classificarErroOmie(msg) === 'transitorio' ? 'transitorio' : 'permanente'
    return { ok: false, nCodOP, naFila: tipoErro === 'transitorio', erro: msg, tipoErro }
  }
}

/**
 * O Omie disse que a OP deste cCodIntOP já existe (revisão 03/11/2026): confere pelo código e conclui se ainda não
 * estiver concluída. Nunca dá como feita uma OP só criada (antes a fila marcava Concluido sem conferir).
 */
async function confirmarOPJaExistente(supabase: SupabaseClient, loja: LojaVenda, p: PayloadOp): Promise<ResultadoOp & { tipoErro?: TipoErroOmie }> {
  let achada: { nCodOP: number; concluida: boolean } | null
  try {
    achada = await consultarOPPorCodInt(loja, p.cCodIntOP)
  } catch (e) {
    return { ok: false, erro: e instanceof Error ? e.message : String(e), tipoErro: 'transitorio' }
  }
  const decisao = decidirFilaJaExiste(achada)
  if (decisao === 'pendente' || !achada) return { ok: false, erro: 'O Omie diz que a OP já existe, mas a consulta pelo código não achou', tipoErro: 'transitorio' }
  await marcarVinculo(supabase, loja.id, p.cCodIntOP, { n_cod_op: achada.nCodOP, estado: achada.concluida ? 'concluida' : 'criada' })
  if (decisao === 'concluido') return { ok: true, nCodOP: achada.nCodOP }
  return concluirOPExistente(supabase, loja, p, achada.nCodOP)
}

/** Cria e conclui 1 OP. Nao grava fila: quem chama decide o que fazer com o erro. */
async function tentarOp(supabase: SupabaseClient, loja: LojaVenda, p: PayloadOp, opcoes: { semRepetir?: boolean } = {}): Promise<ResultadoOp & { tipoErro?: TipoErroOmie }> {
  let nCodOP: number | undefined
  let erroConclusao: string | undefined
  try {
    const criada = await incluirOrdemProducao(loja, {
      cCodIntOP: p.cCodIntOP,
      nCodProduto: p.codigo_produto,
      dData: p.dData,
      nQtde: p.quantidade,
      obs: p.obs,
      codigoLocalEstoque: p.codigoLocalEstoque ?? undefined,
    }, { semRepetir: opcoes.semRepetir })
    nCodOP = criada?.nCodOP
    if (!nCodOP) return { ok: false, erro: 'Omie não retornou a OP criada', tipoErro: 'transitorio' }
    await marcarVinculo(supabase, loja.id, p.cCodIntOP, { n_cod_op: nCodOP, estado: 'criada' })
    // "Movimentos pendentes de cálculo" logo após criar a OP é passageiro: espera e tenta de novo (ex.: ½ Portuguesa,
    // 29/09 — ficou criada e não concluída porque nada a reenviava).
    const opCriada = nCodOP
    await repetirSeCalculoPendente(() => concluirOrdemProducao(loja, opCriada, p.dData, p.quantidade, 'Concluída automaticamente (venda ntb-vendas)'), { podeEsperar: cabeAgora })
    await marcarVinculo(supabase, loja.id, p.cCodIntOP, { n_cod_op: opCriada, estado: 'concluida' })
    await logIntegrationAttempt({
      loja_id: loja.id,
      model: 'OrdemProducao',
      request: `venda codigo=${p.codigo} qtde=${p.quantidade} · ${p.obs ?? ''}`.slice(0, 500),
      // `code` é varchar(3): o nº da OP (10 dígitos) só vai no response, senão o insert do log falha em silêncio.
      response: `nCodOP=${nCodOP}`,
    })
    return { ok: true, nCodOP }
  } catch (e) {
    const msg = e instanceof Error ? e.message : 'Falha desconhecida na chamada Omie'
    if (nCodOP) erroConclusao = msg
    const tipoErro = classificarErroOmie(msg)
    if (tipoErro === 'sem_estrutura') {
      await supabase
        .from('produto_sem_estrutura')
        .upsert({ loja_id: loja.id, codigo_produto: p.codigo_produto, visto_em: new Date().toISOString() })
    }
    await logIntegrationAttempt({
      loja_id: loja.id,
      model: 'OrdemProducao',
      request: `venda codigo=${p.codigo} qtde=${p.quantidade} · ${p.obs ?? ''}`.slice(0, 500),
      error: tipoErro !== 'sem_estrutura',
      error_message: nCodOP ? `[OP ${nCodOP} criada, conclusão falhou] ${msg}` : msg,
    })
    // OP criada mas conclusao falhou: a OP existe no Omie; o retry-op-conclusao conclui (a OP local fica marcada no
    // finally). Nao reenfileirar (duplicaria a OP). Falha transitória (limite, tempo, prazo da rota) = "na fila".
    if (nCodOP) {
      const transitorio = tipoErro === 'transitorio'
      return { ok: false, nCodOP, naFila: transitorio, erro: msg, tipoErro: transitorio ? 'transitorio' : 'permanente' }
    }
    return { ok: false, semEstrutura: tipoErro === 'sem_estrutura', erro: msg, tipoErro }
  } finally {
    // Depois do prazo da rota a consulta nem sai (omieRequest lança na hora) e grava a linha mínima.
    if (nCodOP) await registrarOPLocal(supabase, loja, nCodOP, p, erroConclusao)
  }
}

async function enfileirar(
  supabase: SupabaseClient,
  lojaId: number,
  tipo: 'op' | 'nfce',
  ref: string | null,
  payload: unknown,
  erro: string
) {
  // Fila de OP: o pedido é gravado normalizado (trim + minúsculas), igual ao registro e ao GET de status (achado 5).
  // Linhas antigas gravadas cruas continuam achadas: a leitura compara sem diferenciar maiúsculas.
  if (tipo === 'op') ref = refDaFilaOp(ref)
  // F-15: reenvio do mesmo pedido/item com a linha ainda Pendente não cria outra (o retry já cuida dela).
  if (ref) {
    const base = supabase.from('vendas_integracao_fila').select('tipo, ref, payload').eq('loja_id', lojaId).eq('tipo', tipo)
    const { data: pendentes, error: erroLeitura } = await (tipo === 'op' ? base.ilike('ref', escaparLike(ref)) : base.eq('ref', ref)).eq('status', 'Pendente')
    // Erro de leitura não impede enfileirar (melhor linha repetida que venda perdida).
    const lidas = ((pendentes ?? []) as { tipo: 'op' | 'nfce'; ref: string | null; payload: unknown }[]).map((l) => (tipo === 'op' ? { ...l, ref: refDaFilaOp(l.ref) } : l))
    if (!erroLeitura && jaEstaNaFila(lidas, tipo, ref, payload)) return true
  }
  const { error } = await supabase.from('vendas_integracao_fila').insert({
    loja_id: lojaId,
    tipo,
    ref,
    payload,
    tentativas: 1,
    proximo_em: proximaTentativa(1),
    ultimo_erro: erro.slice(0, 1000),
  })
  if (error) console.error('vendas-integracao: falha ao enfileirar', tipo, error.message)
  return !error
}

/** Saida (SAI) do produto vendido, pelo fluxo de `movimentos` (retry automatico no cron). */
async function darSaida(
  supabase: SupabaseClient,
  loja: LojaVenda,
  codigoProduto: number,
  quantidade: number,
  local: number,
  obs: string,
  origem: 'PDV' | 'AJU',
  marca: string | null = null,
  vendaChave: string | null = null,
  envio: { esperasMs?: number[]; ateMs?: number; semRepetir?: boolean; adiar?: boolean } = {}
): Promise<{ ok: boolean; status: string; erro?: string }> {
  const data = dataCriacaoBahia(hojeBahiaISO())!
  // Adiada (prazo da resposta ao Vendas, 03/11/2026): grava a saída como 'Erro' sem tentativa, sem chamar o Omie; o cron
  // retry-ajustes-movimentos pega primeiro quem nunca foi tentado (ultima_tentativa_em nula).
  const inicial = envio.adiar
    ? { status: 'Erro', descricao_status: 'Aguardando envio ao Omie (venda adiada para o reenvio automático)', tentativas: 0 }
    : { status: 'Processando' }
  const gravar = (comChave: boolean) => supabase
    .from('movimentos')
    .insert({
      loja_id: loja.id,
      tipo: 'SAI',
      origem,
      motivo: 'PDV',
      data,
      id_prod: codigoProduto,
      codigo_local_estoque: local,
      quan: -Math.abs(quantidade),
      obs,
      // Obs "Cupom N" (venda com nota): a marca da venda fica aqui para o estorno achar a saída.
      ...(marca ? { obs_item: marca } : {}),
      // Chave da saída desta venda (migration 178): o mesmo pedido reenviado não grava outra saída.
      ...(vendaChave && comChave ? { venda_chave: vendaChave } : {}),
      ...inicial,
    })
    .select('id, tentativas')
    .single<{ id: number; tentativas: number | null }>()
  let { data: mov, error } = await gravar(true)
  // Banco ainda sem a coluna venda_chave (código publicado antes da migration 178): grava como antes, sem a chave.
  if (classificarErroSaidaVenda(error, vendaChave) === 'sem_coluna') ({ data: mov, error } = await gravar(false))
  if (classificarErroSaidaVenda(error, vendaChave) === 'duplicada') {
    // Já existe a saída desta venda: devolve o estado dela sem enviar de novo (o cron retry-ajustes-movimentos cuida
    // da que não concluiu).
    const { data: jaTem } = await supabase
      .from('movimentos')
      .select('status')
      .eq('loja_id', loja.id)
      .eq('venda_chave', vendaChave)
      .maybeSingle<{ status: string }>()
    return { ok: jaTem?.status === 'Concluido', status: jaTem?.status ?? 'Concluido' }
  }
  if (error || !mov) return { ok: false, status: 'Erro', erro: error?.message ?? 'Falha ao gravar movimento' }
  if (envio.adiar) return { ok: false, status: 'Na fila' }
  // Logo após a OP o Omie ainda calcula o custo do que foi produzido ("Sem CMC" por alguns segundos): espera e tenta
  // de novo aqui mesmo em vez de deixar pro cron de 1 h. "Sem CMC" não lança nada no Omie, então repetir é seguro.
  let tentativas = mov.tentativas ?? 0
  const tentarComCmc = () => comEsperaDeCmc(async () => {
    const res = await reenviarMovimentoManual(
      { id: mov.id, codigo_local_estoque: local, id_prod: codigoProduto, quan: -Math.abs(quantidade), tipo: 'SAI', motivo: 'PDV', origem, obs, data, tentativas },
      loja,
      loja.id,
      { auditar: false, semRepetir: envio.semRepetir }
    )
    if (res.status === 'Sem CMC') tentativas++
    return res
  }, { esperasMs: envio.esperasMs ?? [6000, 12000, 20000], podeEsperar: (ms) => cabeNoPrazo(envio.ateMs, Date.now(), ms) })
  let r = await tentarComCmc()
  // Rota com prazo (sem repetição no omieRequest): outra requisição do mesmo método em andamento passa em segundos;
  // 1 repetição curta se couber no prazo. Senão fica 'Erro' para o retry-ajustes-movimentos.
  if (envio.ateMs !== undefined && r.status === 'Erro' && ehRecusaPorConcorrencia(r.erro) && cabeNoPrazo(envio.ateMs, Date.now(), ESPERA_CONCORRENCIA_MS)) {
    await new Promise((res) => setTimeout(res, ESPERA_CONCORRENCIA_MS))
    r = await tentarComCmc()
  }
  // 'Erro'/'Sem CMC' ficam em `movimentos` e o cron retry-ajustes-movimentos reenvia.
  return { ok: r.status === 'Concluido', status: r.status, erro: r.erro }
}

export type ItemVenda = { codigo: string; quantidade: number; destination?: 'kitchen' | 'bar' | null; setor?: string | null; localEstoque?: number | null; comNota?: boolean | null; cupom?: string | number | null }

export type ResultadoItemVenda = {
  codigo: string
  ok: boolean
  nCodOP?: number
  op: 'criada' | 'sem_estrutura' | 'na_fila' | 'erro' | 'pulada'
  baixa: string
  erro?: string
}

/**
 * OP da venda com vínculo (migration 178): lê o que já foi feito para este cCodIntOP e só faz o que falta.
 * incluir → grava o vínculo e cria+conclui; consultar → procura a OP no Omie pelo código (criada por uma execução que
 * caiu no meio) e segue dali; concluir → só conclui; pronta → não chama o Omie.
 */
async function opDaVendaSemDuplicar(supabase: SupabaseClient, loja: LojaVenda, p: PayloadOp, pedidoRef: string, ocorrencia: number, opcoes: { semRepetir?: boolean } = {}): Promise<ResultadoOp & { tipoErro?: TipoErroOmie }> {
  let v = await lerVinculo(supabase, loja.id, p.cCodIntOP)
  let acao = decidirOPVenda(v)
  if (acao === 'incluir') {
    const { error } = await supabase.from('venda_op_vinculo').insert({
      loja_id: loja.id, pedido_ref: pedidoRef.trim().toLowerCase(), codigo_produto: p.codigo_produto, ocorrencia, cod_int_op: p.cCodIntOP,
    })
    if (error?.code === '23505') { v = await lerVinculo(supabase, loja.id, p.cCodIntOP); acao = v ? 'consultar' : 'incluir' }
    else if (error) console.error('vendas-integracao: falha ao gravar venda_op_vinculo', p.cCodIntOP, error.message)
  }
  if (acao === 'pronta') return { ok: true, nCodOP: v?.n_cod_op ?? undefined }
  if (acao === 'consultar') {
    try {
      const achada = await consultarOPPorCodInt(loja, p.cCodIntOP)
      if (achada) {
        await marcarVinculo(supabase, loja.id, p.cCodIntOP, { n_cod_op: achada.nCodOP, estado: achada.concluida ? 'concluida' : 'criada' })
        if (achada.concluida) return { ok: true, nCodOP: achada.nCodOP }
        v = { cod_int_op: p.cCodIntOP, n_cod_op: achada.nCodOP, estado: 'criada' }
        acao = 'concluir'
      } else acao = 'incluir'
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      return { ok: false, erro: msg, tipoErro: classificarErroOmie(msg) }
    }
  }
  if (acao === 'concluir' && v?.n_cod_op) return concluirOPExistente(supabase, loja, p, v.n_cod_op)
  const r = await tentarOp(supabase, loja, p, opcoes)
  if (!r.ok && r.tipoErro === 'ja_existe') return confirmarOPJaExistente(supabase, loja, p)
  return r
}

/** Processa 1 item vendido: OP (se o produto tem estrutura) + saida de estoque. */
export async function processarItemVenda(
  supabase: SupabaseClient,
  loja: LojaVenda,
  item: ItemVenda,
  ctx: Parameters<typeof processarItemVendaNoPrazo>[3]
): Promise<ResultadoItemVenda> {
  // Toda chamada ao Omie deste item respeita o prazo da rota (lib/omie/contexto-prazo.ts, pior caso em prazo-venda.ts).
  return comPrazoOmie(ctx.ateMs, () => processarItemVendaNoPrazo(supabase, loja, item, ctx))
}

async function processarItemVendaNoPrazo(
  supabase: SupabaseClient,
  loja: LojaVenda,
  item: ItemVenda,
  // ateMs (03/11/2026): prazo da resposta ao Vendas (lib/vendas/prazo-venda.ts). Depois dele nada mais chama o Omie
  // nesta requisição: a OP vai para a fila e a saída fica para o cron, e a resposta diz isso (o Vendas trata como ok).
  ctx: { pedidoRef: string | null; obs: string; dData: string; indice: number; ocorrencia?: number; cupom?: string | number | null; ateMs?: number }
): Promise<ResultadoItemVenda> {
  const comPrazo = ctx.ateMs !== undefined
  const { data: produto } = await supabase
    .from('produtos')
    .select('codigo_produto, tipo_item')
    .eq('loja_id', loja.id)
    .eq('codigo', item.codigo)
    .maybeSingle<{ codigo_produto: number; tipo_item: string | null }>()
  if (!produto) return { codigo: item.codigo, ok: false, op: 'pulada', baixa: 'pulada', erro: 'Produto sem cadastro correspondente no ntb-estoque' }
  // Serviço (tipo_item 09): sem OP e sem saída, sem chamar o Omie (decisão do dono 03/11/2026, igual ao modo próprio).
  if (ehProdutoServico(produto.tipo_item)) return resultadoServico(item.codigo)

  // Setor (ex.: Pizzaria -> PIZZA) > cozinha/bar > local padrão da loja.
  const localMapeado = localDaVenda(loja, item)
  const local = localMapeado ?? (await localPadrao(supabase, loja.id))

  const { data: sem } = await supabase
    .from('produto_sem_estrutura')
    .select('codigo_produto')
    .eq('loja_id', loja.id)
    .eq('codigo_produto', produto.codigo_produto)
    .maybeSingle()

  let op: ResultadoItemVenda['op'] = 'sem_estrutura'
  let nCodOP: number | undefined
  let erroOp: string | undefined
  if (!sem) {
    // Com pedidoRef o código da OP sai do pedido (reenvio do mesmo pedido = mesmo código, migration 178); sem ele não
    // há como reconhecer o reenvio e fica o código por hora de sempre.
    const { cCodIntOP, protegido } = codigoOPDaVenda(ctx.pedidoRef, produto.codigo_produto, ctx.ocorrencia ?? 0, Date.now(), ctx.indice)
    if (!protegido) console.warn('vendas-integracao: venda sem pedidoRef: sem proteção contra reenvio', item.codigo)
    const payload: PayloadOp = {
      codigo: item.codigo,
      codigo_produto: produto.codigo_produto,
      quantidade: item.quantidade,
      cCodIntOP,
      obs: ctx.obs,
      codigoLocalEstoque: localMapeado ?? null,
      dData: ctx.dData,
    }
    // Prazo vencido: a OP vai direto para a fila (mesmo cCodIntOP, derivado do pedido: o Omie recusa o 2º com o mesmo
    // código, e o cron trata "já existe" como feito). Se a fila falhar, segue o caminho normal.
    const adiada = passouDoPrazo(ctx.ateMs) && (await enfileirar(supabase, loja.id, 'op', ctx.pedidoRef, payload, 'Adiada: prazo da resposta ao Norte Vendas'))
    const r: ResultadoOp & { tipoErro?: TipoErroOmie } = adiada
      ? { ok: false, naFila: true }
      : ctx.pedidoRef
        ? await opDaVendaSemDuplicar(supabase, loja, payload, ctx.pedidoRef, ctx.ocorrencia ?? 0, { semRepetir: comPrazo })
        : await tentarOp(supabase, loja, payload, { semRepetir: comPrazo })
    nCodOP = r.nCodOP
    if (r.naFila) op = 'na_fila'
    else if (r.ok) op = 'criada'
    else if (r.semEstrutura) op = 'sem_estrutura'
    else if (r.tipoErro === 'transitorio' && (await enfileirar(supabase, loja.id, 'op', ctx.pedidoRef, payload, r.erro ?? ''))) op = 'na_fila'
    else {
      op = 'erro'
      erroOp = r.erro
    }
  }

  let baixa = 'sem local de estoque'
  if (local) {
    const o = obsDaBaixa(ctx.obs, item.comNota, item.cupom ?? ctx.cupom)
    const chave = ctx.pedidoRef ? chaveSaidaVenda(ctx.pedidoRef, produto.codigo_produto, ctx.ocorrencia ?? 0) : null
    const envio = comPrazo
      ? { esperasMs: esperasCmcDaSaida(op === 'criada'), ateMs: ctx.ateMs, semRepetir: true, adiar: passouDoPrazo(ctx.ateMs) }
      : {}
    const s = await darSaida(supabase, loja, produto.codigo_produto, item.quantidade, local, o.obs, origemDaVenda(item.comNota), o.marca, chave, envio)
    baixa = s.status
  }

  return { codigo: item.codigo, ok: op !== 'erro', nCodOP, op, baixa, erro: erroOp }
}

/** Envia a NFC-e pro Omie; falha transitoria vai pra fila. */
export async function enviarNfceOuEnfileirar(supabase: SupabaseClient, loja: LojaOmie, payload: IncluirNfcePayload) {
  try {
    const resultado = await incluirNfce(loja, payload)
    return { ok: true as const, resultado }
  } catch (e) {
    const msg = e instanceof Error ? e.message : 'Falha desconhecida na chamada Omie'
    if (classificarErroOmie(msg) === 'transitorio' && (await enfileirar(supabase, loja.id, 'nfce', payload.chNFe, payload, msg))) {
      return { ok: false as const, naFila: true, reason: msg }
    }
    return { ok: false as const, naFila: false, reason: msg }
  }
}

type LinhaFila = { id: number; loja_id: number; tipo: 'op' | 'nfce'; payload: unknown; tentativas: number }

/** Cron: reenvia o que esta na fila e ja passou da hora. Sequencial, respeita bloqueio do Omie. */
export async function processarFilaVendas(supabase: SupabaseClient, limitePorLoja = 10) {
  const { data: lojas } = await supabase
    .from('lojas')
    .select('id, omie_app_key, omie_app_secret, is_test, local_estoque_cozinha_codigo, local_estoque_bar_codigo, local_estoque_por_setor, local_estoque_por_produto')
    .eq('ativo', true)
    .returns<LojaVenda[]>()
  const resumo: { loja_id: number; tentadas: number; sucesso: number; falhas: number }[] = []
  for (const loja of lojas ?? []) {
    if (!loja.omie_app_key) continue
    const { data: linhas } = await supabase
      .from('vendas_integracao_fila')
      .select('id, loja_id, tipo, payload, tentativas')
      .eq('loja_id', loja.id)
      .eq('status', 'Pendente')
      .lte('proximo_em', new Date().toISOString())
      .order('proximo_em', { ascending: true })
      .limit(limitePorLoja)
      .returns<LinhaFila[]>()
    if (!linhas?.length) continue
    const r = { loja_id: loja.id, tentadas: 0, sucesso: 0, falhas: 0 }
    for (const linha of linhas) {
      r.tentadas++
      let ok = false
      let erro = ''
      let resultado: unknown = null
      let definitivo = false
      if (linha.tipo === 'op') {
        const payloadOp = linha.payload as PayloadOp
        let t = await tentarOp(supabase, loja, payloadOp)
        // "Já cadastrada" (revisão 03/11/2026): confere pelo código e conclui se preciso; só é Concluido com a OP
        // concluída no Omie. Conclusão que falha deixa a OP marcada para o retry-op-conclusao e a linha Pendente.
        const jaExistia = !t.ok && t.tipoErro === 'ja_existe'
        if (jaExistia) t = await confirmarOPJaExistente(supabase, loja, payloadOp)
        if (t.ok || t.semEstrutura) {
          ok = true
          resultado = { nCodOP: t.nCodOP ?? null, semEstrutura: !!t.semEstrutura, jaExistia }
        } else {
          erro = t.erro ?? 'Falha'
          definitivo = t.tipoErro === 'permanente'
        }
      } else {
        try {
          resultado = await incluirNfce(loja, linha.payload as IncluirNfcePayload)
          ok = true
        } catch (e) {
          erro = e instanceof Error ? e.message : String(e)
          definitivo = classificarErroOmie(erro) !== 'transitorio'
        }
      }
      // Recusa do disjuntor não chegou no Omie: não gasta tentativa da fila.
      const tentativas = linha.tentativas + (!ok && ehRecusaDoDisjuntor(erro) ? 0 : 1)
      if (ok) r.sucesso++
      else r.falhas++
      await supabase
        .from('vendas_integracao_fila')
        .update({
          status: ok ? 'Concluido' : definitivo || tentativas >= MAX_TENTATIVAS_FILA ? 'Erro' : 'Pendente',
          tentativas,
          proximo_em: proximaTentativa(tentativas),
          ultimo_erro: ok ? null : erro.slice(0, 1000),
          resultado,
          updated_at: new Date().toISOString(),
        })
        .eq('id', linha.id)
      // Bloqueio do Omie (real ou do disjuntor, que agora é por método): para a loja neste ciclo, sem gastar a fila.
      if (!ok && (ehRecusaDoDisjuntor(erro) || bloqueioDaResposta(erro, undefined) != null)) break
    }
    resumo.push(r)
  }
  return resumo
}
