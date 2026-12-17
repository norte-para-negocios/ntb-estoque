-- 488 — Novo Finanças, Etapa 1, ticket 04: CONTAS A PAGAR NUMA TELA SÓ (banco que paga, forma, código de barras, Pix, lista com abas).
-- Depende da 285/286 (fin_*), 370 (fin_config_loja, aprovação, valor_a_confirmar), 486 (fin_funcionarios, funcionario_id) e 487
-- (desconta_salario, fin_funcionario_salario_recalcular). SÓ loja de estoque próprio. Nada fala com Omie, SEFAZ ou banco.
--
-- 1. fin_titulos_pagar ganha (todas opcionais): conta_prevista_id (o "banco que paga"), forma_prevista (pix | boleto | transferencia |
--    dinheiro | cartao | debito_automatico), codigo_barras (só dígitos: 44 do código de barras, 47 da linha digitável bancária ou 48 de
--    convênio; o dígito é conferido na tela, aqui só o formato) e pix_chave. fin_config_loja ganha conta_padrao_id (banco padrão da loja).
-- 2. Trigger BEFORE INSERT/UPDATE OF funcionario_id: conta nova sem banco recebe o banco padrão da loja (se ativo); conta de funcionário
--    puxa a chave Pix do cadastro (e a forma: pix, ou transferência quando só há banco). NÃO muda fin_titulo_pagar_salvar nem o 487.
-- 3. fin_titulo_pagar_dados_pagamento: grava só esses 4 campos de uma conta existente (parcial: só o que vier no jsonb). O evento guarda
--    apenas os NOMES dos campos mudados (Pix e código de barras nunca vão para o histórico).
--    fin_titulo_pagar_salvar_completo: chama a fin_titulo_pagar_salvar (assinatura intacta) e depois grava esses campos, na mesma transação.
-- 4. fin_conta_padrao_salvar: define (ou limpa) o banco padrão da loja.
-- 5. fin_titulos_pagar_lista: lista única com abas (hoje | atrasadas | a_aprovar | a_confirmar | abertas | pagas | todas), busca, período,
--    fornecedor, categoria, banco; devolve itens, totais, contadores de cada aba. Sem 'ver_salarios' no filtro, a conta de funcionário sai com
--    valor null (defesa em profundidade; a tela também mascara no servidor) e a observação dela não entra na busca.
-- 6. PENDÊNCIA DO 03: fin_titulo_pagar_cancelar (mesma assinatura, mesmo comportamento) agora recalcula o salário aberto, ainda a confirmar,
--    não pago e não reprovado da mesma competência quando a conta cancelada era vale/empréstimo que desconta do salário (mesma regra do 487).
--
-- Aditiva: colunas novas nullable, funções e trigger novos; a única função existente que muda é a cancelar (assinatura e retorno iguais, só
-- acrescenta o recálculo no fim). Aplicar (manual, com backup e OK do dono, de madrugada), depois da 487, numa transação:
--   docker exec -i supabase-db psql -v ON_ERROR_STOP=1 -U supabase_admin -d postgres < 488_fin_titulo_banco_forma.sql
-- Teste: bash scripts/testes-sql/488_rodar.sh (só em cópia local, BEGIN … ROLLBACK). Depois: desktop/scripts/gerar-schema.sh.

begin;
set lock_timeout = '5s';

-- --------------------------------------------------------------------------------------------------------------- colunas
alter table public.fin_titulos_pagar
  add column if not exists conta_prevista_id bigint references public.fin_contas_correntes(id),
  add column if not exists forma_prevista text,
  add column if not exists codigo_barras text,
  add column if not exists pix_chave text;
alter table public.fin_titulos_pagar drop constraint if exists fin_titulos_pagar_forma_prevista_check;
alter table public.fin_titulos_pagar add constraint fin_titulos_pagar_forma_prevista_check
  check (forma_prevista is null or forma_prevista in ('pix', 'boleto', 'transferencia', 'dinheiro', 'cartao', 'debito_automatico'));
alter table public.fin_titulos_pagar drop constraint if exists fin_titulos_pagar_codigo_barras_check;
alter table public.fin_titulos_pagar add constraint fin_titulos_pagar_codigo_barras_check
  check (codigo_barras is null or codigo_barras ~ '^([0-9]{44}|[0-9]{47}|[0-9]{48})$');
create index if not exists fin_titulos_pagar_conta_prevista on public.fin_titulos_pagar (loja_id, conta_prevista_id) where conta_prevista_id is not null;

alter table public.fin_config_loja add column if not exists conta_padrao_id bigint references public.fin_contas_correntes(id);

-- ---------------------------------------------------------------------------------------- trigger: banco padrão e Pix do cadastro
create or replace function public.trg_fin_titulo_banco_padrao() returns trigger
language plpgsql security definer set search_path = public as $$
declare f fin_funcionarios%rowtype;
begin
  if tg_op = 'INSERT' and new.conta_prevista_id is null and new.status <> 'cancelado' then
    select c.conta_padrao_id into new.conta_prevista_id from fin_config_loja c
      join fin_contas_correntes k on k.id = c.conta_padrao_id and k.loja_id = c.loja_id and k.ativa
      where c.loja_id = new.loja_id;
  end if;
  if new.funcionario_id is not null and (tg_op = 'INSERT' or old.funcionario_id is distinct from new.funcionario_id) then
    select * into f from fin_funcionarios where id = new.funcionario_id and loja_id = new.loja_id;
    if found then
      if new.pix_chave is null then new.pix_chave := f.pix_chave; end if;
      if new.forma_prevista is null then
        new.forma_prevista := case when f.pix_chave is not null then 'pix' when f.banco is not null or f.conta is not null then 'transferencia' end;
      end if;
    end if;
  end if;
  return new;
end $$;
drop trigger if exists fin_titulo_banco_padrao on public.fin_titulos_pagar;
create trigger fin_titulo_banco_padrao before insert or update of funcionario_id on public.fin_titulos_pagar
  for each row execute function public.trg_fin_titulo_banco_padrao();

-- ------------------------------------------------------------------------------------ gravar banco, forma, código de barras e Pix
-- p_dados (só muda o que vier): conta_prevista_id (null limpa), forma_prevista (null/'' limpa), codigo_barras (só dígitos; máscara é removida),
-- pix_chave. Conta cancelada não muda.
create or replace function public.fin_titulo_pagar_dados_pagamento(p_loja bigint, p_id bigint, p_dados jsonb, p_user text default null,
  p_user_nome text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  t fin_titulos_pagar%rowtype; v_conta bigint; v_forma text; v_cod text; v_pix text; v_campos text[] := '{}';
begin
  perform fin_exigir_loja_propria(p_loja);
  p_dados := coalesce(p_dados, '{}'::jsonb);
  select * into t from fin_titulos_pagar where id = p_id and loja_id = p_loja for update;
  if not found then raise exception 'Título não encontrado' using errcode = '22023'; end if;
  if t.status = 'cancelado' then raise exception 'Título cancelado não pode ser editado' using errcode = '22023'; end if;
  v_conta := t.conta_prevista_id; v_forma := t.forma_prevista; v_cod := t.codigo_barras; v_pix := t.pix_chave;

  if p_dados ? 'conta_prevista_id' then
    v_conta := nullif(p_dados->>'conta_prevista_id', '')::bigint;
    if v_conta is not null and not exists (select 1 from fin_contas_correntes where id = v_conta and loja_id = p_loja) then
      raise exception 'Escolha uma conta corrente desta loja' using errcode = '22023';
    end if;
    if v_conta is distinct from t.conta_prevista_id and v_conta is not null
       and not exists (select 1 from fin_contas_correntes where id = v_conta and ativa) then
      raise exception 'A conta corrente está inativa' using errcode = '22023';
    end if;
  end if;
  if p_dados ? 'forma_prevista' then
    v_forma := nullif(btrim(coalesce(p_dados->>'forma_prevista', '')), '');
    if v_forma is not null and v_forma not in ('pix', 'boleto', 'transferencia', 'dinheiro', 'cartao', 'debito_automatico') then
      raise exception 'Forma de pagamento inválida' using errcode = '22023';
    end if;
  end if;
  if p_dados ? 'codigo_barras' then
    v_cod := nullif(regexp_replace(coalesce(p_dados->>'codigo_barras', ''), '\D', '', 'g'), '');
    if v_cod is not null and length(v_cod) not in (44, 47, 48) then
      raise exception 'Código de barras inválido: use os 44 dígitos do código, os 47 da linha digitável ou os 48 de convênio' using errcode = '22023';
    end if;
  end if;
  if p_dados ? 'pix_chave' then
    v_pix := nullif(btrim(coalesce(p_dados->>'pix_chave', '')), '');
    if length(coalesce(v_pix, '')) > 140 then raise exception 'A chave Pix passa de 140 caracteres' using errcode = '22023'; end if;
  end if;

  if v_conta is distinct from t.conta_prevista_id then v_campos := array_append(v_campos, 'conta_prevista_id'); end if;
  if v_forma is distinct from t.forma_prevista then v_campos := array_append(v_campos, 'forma_prevista'); end if;
  if v_cod is distinct from t.codigo_barras then v_campos := array_append(v_campos, 'codigo_barras'); end if;
  if v_pix is distinct from t.pix_chave then v_campos := array_append(v_campos, 'pix_chave'); end if;
  if array_length(v_campos, 1) is null then return jsonb_build_object('ok', true, 'mudou', false, 'id', t.id); end if;

  update fin_titulos_pagar set conta_prevista_id = v_conta, forma_prevista = v_forma, codigo_barras = v_cod, pix_chave = v_pix, updated_at = now()
    where id = t.id;
  perform fin_registrar_evento(p_loja, 'titulo_pagar', t.id, 'dados_pagamento_alterados', jsonb_build_object('campos', to_jsonb(v_campos)), p_user, p_user_nome);
  return jsonb_build_object('ok', true, 'mudou', true, 'id', t.id);
end $$;

-- Incluir/editar com os campos novos: a fin_titulo_pagar_salvar (assinatura intacta) ignora as chaves que não conhece; depois grava estas.
-- Inclusão: só envia a chave quem quer sobrescrever o padrão (sem 'conta_prevista_id' vale o banco padrão da loja).
create or replace function public.fin_titulo_pagar_salvar_completo(p_loja bigint, p_id bigint, p_dados jsonb, p_user text default null,
  p_user_nome text default null, p_chave text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r jsonb; v_extra jsonb := '{}'::jsonb; k text;
begin
  perform fin_exigir_loja_propria(p_loja);
  foreach k in array array['conta_prevista_id', 'forma_prevista', 'codigo_barras', 'pix_chave'] loop
    if p_dados ? k then v_extra := v_extra || jsonb_build_object(k, p_dados->k); end if;
  end loop;
  -- valida os campos novos ANTES (uma conta nova não pode nascer e depois falhar na parte do banco)
  if v_extra ? 'conta_prevista_id' and nullif(v_extra->>'conta_prevista_id', '') is not null
     and not exists (select 1 from fin_contas_correntes where id = (v_extra->>'conta_prevista_id')::bigint and loja_id = p_loja and ativa) then
    raise exception 'Escolha uma conta corrente ativa desta loja' using errcode = '22023';
  end if;
  if v_extra ? 'forma_prevista' and nullif(btrim(coalesce(v_extra->>'forma_prevista', '')), '') is not null
     and (v_extra->>'forma_prevista') not in ('pix', 'boleto', 'transferencia', 'dinheiro', 'cartao', 'debito_automatico') then
    raise exception 'Forma de pagamento inválida' using errcode = '22023';
  end if;
  if v_extra ? 'codigo_barras' and nullif(regexp_replace(coalesce(v_extra->>'codigo_barras', ''), '\D', '', 'g'), '') is not null
     and length(regexp_replace(v_extra->>'codigo_barras', '\D', '', 'g')) not in (44, 47, 48) then
    raise exception 'Código de barras inválido: use os 44 dígitos do código, os 47 da linha digitável ou os 48 de convênio' using errcode = '22023';
  end if;
  r := fin_titulo_pagar_salvar(p_loja, p_id, p_dados, p_user, p_user_nome, p_chave);
  if coalesce((r->>'duplicado')::boolean, false) then return r; end if;
  if v_extra <> '{}'::jsonb then
    perform fin_titulo_pagar_dados_pagamento(p_loja, (r->>'id')::bigint, v_extra, p_user, p_user_nome);
  end if;
  return r;
end $$;

-- -------------------------------------------------------------------------------------------------------- banco padrão da loja
create or replace function public.fin_conta_padrao_salvar(p_loja bigint, p_conta bigint, p_user text default null, p_user_nome text default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_antes bigint;
begin
  perform fin_exigir_loja_propria(p_loja);
  if p_conta is not null and not exists (select 1 from fin_contas_correntes where id = p_conta and loja_id = p_loja and ativa) then
    raise exception 'Escolha uma conta corrente ativa desta loja' using errcode = '22023';
  end if;
  select conta_padrao_id into v_antes from fin_config_loja where loja_id = p_loja;
  insert into fin_config_loja (loja_id, conta_padrao_id, atualizado_por, atualizado_por_nome) values (p_loja, p_conta, p_user, p_user_nome)
    on conflict (loja_id) do update set conta_padrao_id = excluded.conta_padrao_id, atualizado_por = excluded.atualizado_por,
      atualizado_por_nome = excluded.atualizado_por_nome, updated_at = now();
  if v_antes is distinct from p_conta then
    perform fin_registrar_evento(p_loja, 'config', p_loja, 'conta_padrao_alterada', jsonb_build_object('antes', v_antes, 'depois', p_conta), p_user, p_user_nome);
  end if;
  return jsonb_build_object('ok', true, 'conta_padrao_id', p_conta, 'mudou', v_antes is distinct from p_conta);
end $$;

-- ------------------------------------------------------------------------------------------------------------- lista única
-- p_filtros: aba (hoje | atrasadas | a_aprovar | a_confirmar | abertas | pagas | todas; padrão abertas), venc_de, venc_ate, fornecedor_id,
-- categoria_id, conta_prevista_id (0 = sem banco), q, ver_salarios (boolean; ausente = false). Totais e contadores valem para TODAS as contas do
-- filtro (não só a página); os contadores ignoram só a aba. Conta de funcionário sem ver_salarios: valor/valor_quitado/restante null no JSON e o valor dela FICA FORA de todas as somas dos totais (valor_total, valor_pago, valor_restante, valor_atrasado); só `quantidade_funcionario` conta quantas são (a tela avisa "e salários (valor oculto)"). Contadores de aba são quantidades, não valores.
create or replace function public.fin_titulos_pagar_lista(p_loja bigint, p_filtros jsonb default '{}'::jsonb, p_limite int default 50,
  p_offset int default 0, p_hoje date default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_hoje date := coalesce(p_hoje, fin_hoje()); v_de date := nullif(p_filtros->>'venc_de', '')::date; v_ate date := nullif(p_filtros->>'venc_ate', '')::date;
  v_forn bigint := nullif(p_filtros->>'fornecedor_id', '')::bigint; v_cat bigint := nullif(p_filtros->>'categoria_id', '')::bigint;
  v_conta bigint := nullif(p_filtros->>'conta_prevista_id', '')::bigint; v_aba text := coalesce(nullif(p_filtros->>'aba', ''), 'abertas');
  v_ver boolean := coalesce((p_filtros->>'ver_salarios')::boolean, false);
  v_qtxt text := nullif(btrim(coalesce(p_filtros->>'q', '')), '');
  v_q text := replace(replace(replace(nullif(btrim(coalesce(p_filtros->>'q', '')), ''), '\', '\\'), '%', '\%'), '_', '\_');
  v_qdig text := nullif(regexp_replace(coalesce(p_filtros->>'q', ''), '\D', '', 'g'), '');
  v_itens jsonb; v_tot jsonb; v_abas jsonb;
begin
  if v_aba not in ('hoje', 'atrasadas', 'a_aprovar', 'a_confirmar', 'abertas', 'pagas', 'todas') then
    raise exception 'Aba inválida' using errcode = '22023';
  end if;
  with base as (
    select t.*, fin_situacao_titulo(t.status, t.data_vencimento, v_hoje) as situacao,
           (t.funcionario_id is not null or t.origem_tipo = 'funcionario') as eh_func
    from fin_titulos_pagar t
    where t.loja_id = p_loja
      and (v_de is null or t.data_vencimento >= v_de) and (v_ate is null or t.data_vencimento <= v_ate)
      and (v_forn is null or t.fornecedor_id = v_forn) and (v_cat is null or t.categoria_id = v_cat)
      and (v_conta is null or (v_conta = 0 and t.conta_prevista_id is null) or t.conta_prevista_id = v_conta)
      and (v_q is null or t.fornecedor_nome ilike '%' || v_q || '%' or coalesce(t.documento, '') ilike '%' || v_q || '%'
           or (coalesce(t.observacao, '') ilike '%' || v_q || '%' and (v_ver or not (t.funcionario_id is not null or t.origem_tipo = 'funcionario')))
           or t.numero::text = v_qtxt or (v_qdig is not null and length(v_qdig) >= 44 and t.codigo_barras = v_qdig))
  ), filtrado as (
    select * from base where case v_aba
      when 'hoje' then status in ('aberto', 'parcial') and data_vencimento = v_hoje
      when 'atrasadas' then status in ('aberto', 'parcial') and data_vencimento < v_hoje
      when 'a_aprovar' then aprovacao = 'pendente' and status <> 'cancelado'
      when 'a_confirmar' then valor_a_confirmar and status in ('aberto', 'parcial')
      when 'abertas' then status in ('aberto', 'parcial')
      when 'pagas' then status = 'pago'
      else true end
  )
  select
    coalesce((select jsonb_agg(jsonb_build_object(
        'id', x.id, 'numero', x.numero, 'fornecedor_id', x.fornecedor_id, 'fornecedor_nome', x.fornecedor_nome, 'documento', x.documento,
        'parcela', x.parcela, 'total_parcelas', x.total_parcelas,
        'valor', case when x.eh_func and not v_ver then null else x.valor end,
        'valor_quitado', case when x.eh_func and not v_ver then null else x.valor_quitado end,
        'restante', case when x.eh_func and not v_ver then null when x.status = 'cancelado' then 0 else x.valor - x.valor_quitado end,
        'data_vencimento', x.data_vencimento, 'data_competencia', x.data_competencia, 'categoria_id', x.categoria_id, 'categoria_nome', k.nome,
        'status', x.status, 'situacao', x.situacao, 'origem_tipo', x.origem_tipo, 'origem_id', x.origem_id, 'funcionario_id', x.funcionario_id,
        'funcionario_tipo', x.funcionario_tipo, 'aprovacao', x.aprovacao, 'aprovacao_nivel', x.aprovacao_nivel, 'valor_a_confirmar', x.valor_a_confirmar,
        'conta_prevista_id', x.conta_prevista_id, 'conta_prevista_nome', c.nome, 'forma_prevista', x.forma_prevista,
        'tem_codigo_barras', x.codigo_barras is not null, 'tem_pix', x.pix_chave is not null)
        order by case when v_aba = 'pagas' then null else x.data_vencimento end, case when v_aba = 'pagas' then x.data_quitacao end desc nulls last, x.id)
      from (select * from filtrado
            order by case when v_aba = 'pagas' then null else data_vencimento end, case when v_aba = 'pagas' then data_quitacao end desc nulls last, id
            limit greatest(p_limite, 1) offset greatest(p_offset, 0)) x
      left join fin_categorias k on k.id = x.categoria_id
      left join fin_contas_correntes c on c.id = x.conta_prevista_id), '[]'::jsonb),
    (select jsonb_build_object(
        'quantidade', count(*),
        'valor_total', coalesce(sum(valor) filter (where status <> 'cancelado' and (v_ver or not eh_func)), 0),
        'valor_pago', coalesce(sum(valor_quitado) filter (where v_ver or not eh_func), 0),
        'valor_restante', coalesce(sum(valor - valor_quitado) filter (where status <> 'cancelado' and (v_ver or not eh_func)), 0),
        'valor_atrasado', coalesce(sum(valor - valor_quitado) filter (where situacao = 'atrasado' and (v_ver or not eh_func)), 0),
        'quantidade_atrasada', count(*) filter (where situacao = 'atrasado'),
        'quantidade_funcionario', count(*) filter (where eh_func))
     from filtrado),
    (select jsonb_build_object(
        'hoje', count(*) filter (where status in ('aberto', 'parcial') and data_vencimento = v_hoje),
        'atrasadas', count(*) filter (where status in ('aberto', 'parcial') and data_vencimento < v_hoje),
        'a_aprovar', count(*) filter (where aprovacao = 'pendente' and status <> 'cancelado'),
        'a_confirmar', count(*) filter (where valor_a_confirmar and status in ('aberto', 'parcial')),
        'abertas', count(*) filter (where status in ('aberto', 'parcial')),
        'pagas', count(*) filter (where status = 'pago'),
        'todas', count(*))
     from base)
  into v_itens, v_tot, v_abas;
  return jsonb_build_object('itens', v_itens, 'totais', v_tot, 'abas', v_abas);
end $$;

-- ----------------------------------------------------------------- cancelar conta (pendência do 03): recalcula o salário aberto
-- Mesma assinatura e mesmo retorno da 286. Acrescenta: vale/empréstimo que desconta do salário cancelado => o salário aberto, a confirmar,
-- não pago e não reprovado da MESMA competência é recalculado (fin_funcionario_salario_recalcular, 487). Pago/parcial/confirmado nunca muda.
create or replace function public.fin_titulo_pagar_cancelar(p_loja bigint, p_id bigint, p_motivo text, p_user text default null,
  p_user_nome text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare t fin_titulos_pagar%rowtype; v_rec int := 0;
begin
  perform fin_exigir_loja_propria(p_loja);
  if length(btrim(coalesce(p_motivo, ''))) < 3 then raise exception 'Informe o motivo do cancelamento' using errcode = '22023'; end if;
  select * into t from fin_titulos_pagar where id = p_id and loja_id = p_loja for update;
  if not found then raise exception 'Título não encontrado' using errcode = '22023'; end if;
  if t.status = 'cancelado' then return jsonb_build_object('ok', true, 'duplicado', true, 'id', t.id); end if;
  if t.valor_quitado > 0 then
    raise exception 'O título tem pagamento registrado: estorne os pagamentos antes de cancelar' using errcode = '22023';
  end if;
  update fin_titulos_pagar set status = 'cancelado', cancelado_em = now(), cancelado_por = p_user, cancelado_por_nome = p_user_nome,
      motivo_cancelamento = btrim(p_motivo), updated_at = now() where id = t.id;
  perform fin_registrar_evento(p_loja, 'titulo_pagar', t.id, 'cancelado', jsonb_build_object('motivo', btrim(p_motivo)), p_user, p_user_nome);
  if t.desconta_salario and t.funcionario_id is not null then
    v_rec := fin_funcionario_salario_recalcular(p_loja, t.funcionario_id, t.data_competencia, p_user, p_user_nome);
  end if;
  return jsonb_build_object('ok', true, 'duplicado', false, 'id', t.id);
end $$;

-- ---------------------------------------------------------------------------------------------------------------- grants
do $$ declare f text; begin
  foreach f in array array[
    'fin_titulo_pagar_dados_pagamento(bigint,bigint,jsonb,text,text)', 'fin_titulo_pagar_salvar_completo(bigint,bigint,jsonb,text,text,text)',
    'fin_conta_padrao_salvar(bigint,bigint,text,text)', 'fin_titulos_pagar_lista(bigint,jsonb,int,int,date)',
    'fin_titulo_pagar_cancelar(bigint,bigint,text,text,text)'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
  revoke all on function public.trg_fin_titulo_banco_padrao() from public, anon, authenticated;
end $$;

notify pgrst, 'reload schema';
commit;
