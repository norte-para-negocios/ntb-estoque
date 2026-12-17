-- 487 — Novo Finanças, Etapa 1, ticket 03: GERAÇÃO AUTOMÁTICA de vale, salário líquido e 13º dos funcionários + LANÇAMENTOS AVULSOS.
-- Depende da 285/286 (fin_*), 370 (fin_config, valor_a_confirmar, eventos) e 486 (fin_funcionarios, origem 'funcionario', funcionario_id,
-- categorias de pessoal). SÓ loja de estoque próprio; nunca a loja 4. Nada fala com Omie, SEFAZ ou banco.
--
-- 1. fin_funcionarios_gerar(p_loja, p_hoje, p_dias): mesma estrutura de fin_recorrentes_gerar (370). Para cada funcionário (ativo, ou demitido
--    com data), cria as contas a pagar que vencem entre hoje e hoje + janela (p_dias ou fin_config.recorrentes_dias da loja):
--      - VALE da competência M: no vale_dia do mês M (fixo ou % do salário). Não é "a confirmar" e desconta do salário da mesma competência.
--      - SALÁRIO da competência M: no dia_salario do mês M+1, valor = salário − vales da competência (vale automático + avulsos "desconta do
--        salário", todos os não cancelados), SEMPRE a confirmar (o contador manda o líquido final). Líquido zero ou negativo não gera conta.
--      - 13º: 1ª parcela (50%) vence 30/11, 2ª (o resto) 20/12, a confirmar, proporcional aos meses trabalhados no ano (mês com 15 dias
--        ou mais conta). Total = salário × meses/12.
--    Dia 29–31 em mês curto = último dia. Nada antes da admissão (vencimento nem competência) e nada depois da demissão: no vale e no 13º
--    o limite é o VENCIMENTO; no salário é a COMPETÊNCIA (só sai se for de mês ANTERIOR ao da demissão, mesmo vencendo depois dela: o salário
--      de dezembro vence em janeiro e sai com demissão em 02/01; o mês da própria demissão é saldo de salário, vai na rescisão avulsa).
--    VALE CONFIGURADO SEM CONTA: se o vale da competência não existe porque o vencimento dele já tinha passado quando a geração rodou
--      (cadastro tardio) e o funcionário estava apto naquela data, o salário desconta esse vale configurado do mesmo jeito e a observação diz
--      "vale de MM/AAAA descontado sem conta lançada (confira)"; o valor descontado fica em fin_titulos_pagar.vale_implicito (o recálculo
--      o mantém). Se há QUALQUER conta de vale automático da competência em fin_funcionarios_lancamentos (cancelada também), não se desconta
--      o configurado: vale cancelado não desconta e nada é descontado duas vezes. Idempotente pela
--    chave funcionario:<id>:<tipo>:<AAAA-MM> (tipo: vale | salario | decimo1 | decimo2) e pela tabela fin_funcionarios_lancamentos (conta
--    cancelada não volta). Falha num funcionário não para os outros (evento 'geracao_falha'/'geracao_ok' em fin_eventos, sem valores).
--    Espelho EXATO das regras puras de lib/financeiro/funcionarios-gerar-puro.ts: o teste SQL roda os MESMOS casos
--    (lib/financeiro/funcionarios-gerar-casos.json).
-- 2. fin_funcionario_avulso_registrar: vale avulso, empréstimo, férias, rescisão, gratificação, vale transporte e alimentação viram conta a
--    pagar do funcionário (origem 'funcionario'), com a categoria certa. Só vale avulso e empréstimo podem "descontar do salário".
-- 3. Salário já gerado + vale que entra depois: fin_funcionario_salario_recalcular refaz o valor SÓ se a conta está aberta (nada pago), ainda
--    a confirmar e não reprovada. Chamada quando um avulso que desconta é lançado e quando o gerador cria um vale novo. Conta paga, parcial,
--    confirmada ou cancelada nunca muda.
-- 4. fin_titulos_pagar ganha funcionario_tipo e desconta_salario (aditivo; fin_titulo_pagar_salvar NÃO muda: o funcionario_id e estes campos
--    são gravados por um update logo depois, na mesma transação). Tabela fin_funcionarios_lancamentos: um id por conta gerada/lançada, usado como
--    origem_id (o índice único de origem em fin_titulos_pagar exige um id diferente por conta).
--
-- Aditiva: colunas novas com padrão, tabela e funções novas. Nenhuma função existente muda de assinatura nem de corpo.
-- Aplicar (manual, com backup e OK do dono, de madrugada), depois da 486, numa transação:
--   docker exec -i supabase-db psql -v ON_ERROR_STOP=1 -U supabase_admin -d postgres < 487_fin_funcionarios_gerar.sql
-- Teste: bash scripts/testes-sql/487_rodar.sh (só em cópia local, BEGIN … ROLLBACK). Depois: desktop/scripts/gerar-schema.sh.

begin;
set lock_timeout = '5s';

-- ------------------------------------------------------------------------------------------------ conta a pagar do funcionário
alter table public.fin_titulos_pagar
  add column if not exists funcionario_tipo text,
  add column if not exists desconta_salario boolean not null default false,
  add column if not exists vale_implicito numeric(14,2) not null default 0 check (vale_implicito >= 0);
alter table public.fin_titulos_pagar drop constraint if exists fin_titulos_pagar_funcionario_tipo_check;
alter table public.fin_titulos_pagar add constraint fin_titulos_pagar_funcionario_tipo_check check (funcionario_tipo is null or funcionario_tipo in
  ('vale', 'salario', 'decimo1', 'decimo2', 'vale_avulso', 'emprestimo', 'ferias', 'rescisao', 'gratificacao', 'vale_transporte', 'alimentacao'));
create index if not exists fin_titulos_pagar_desconto on public.fin_titulos_pagar (funcionario_id, data_competencia)
  where desconta_salario and status <> 'cancelado';

create table if not exists public.fin_funcionarios_lancamentos (
  id             bigint generated always as identity primary key,
  loja_id        bigint not null references public.lojas(id),
  funcionario_id bigint not null,
  tipo           text not null,
  competencia    text,
  titulo_id      bigint,
  created_at     timestamptz not null default now(),
  unique (funcionario_id, tipo, competencia),
  foreign key (funcionario_id, loja_id) references public.fin_funcionarios (id, loja_id)
);
alter table public.fin_funcionarios_lancamentos enable row level security;
revoke all on public.fin_funcionarios_lancamentos from anon, authenticated;
grant all on public.fin_funcionarios_lancamentos to service_role;

-- ---------------------------------------------------------------------------------------------- regras (espelho do puro)
-- Dia do mês pedido na competência (p_comp = dia 1 do mês); 29–31 em mês curto = último dia. Espelho: dataNoMes.
create or replace function public.fin_func_data_no_mes(p_comp date, p_dia int) returns date
language sql immutable as $$
  select (p_comp + (least(p_dia, extract(day from (p_comp + interval '1 month - 1 day'))::int) - 1) * interval '1 day')::date
$$;

-- Meses do ano com 15 dias ou mais de trabalho (entre admissão e demissão). Espelho: mesesTrabalhados13.
create or replace function public.fin_func_meses_13(p_adm date, p_dem date, p_ano int) returns int
language sql immutable as $$
  select count(*)::int
  from generate_series(1, 12) m,
  lateral (select make_date(p_ano, m, 1) as ini, (make_date(p_ano, m, 1) + interval '1 month - 1 day')::date as fim) x,
  lateral (select greatest(x.ini, coalesce(p_adm, x.ini)) as de, least(x.fim, coalesce(p_dem, x.fim)) as ate) y
  where y.ate >= y.de and (y.ate - y.de) + 1 >= 15
$$;

-- Valor do vale: fixo ou % do salário. Espelho: valorDoVale.
create or replace function public.fin_func_vale_valor(p_salario numeric, p_tipo text, p_valor numeric) returns numeric
language sql immutable as $$
  select case p_tipo when 'valor' then p_valor when 'percentual' then round(p_salario * p_valor / 100, 2) else 0 end
$$;

-- Vencimento permitido (admissão, demissão, ativo). p_comp = dia 1 da competência (null no 13º). Espelho: vencimentoPermitido.
-- p_por_competencia (só o salário): o limite da demissão é a competência (de mês ANTERIOR ao da demissão), não o vencimento.
create or replace function public.fin_func_permitido(p_ativo boolean, p_adm date, p_dem date, p_venc date, p_comp date,
  p_por_competencia boolean default false) returns boolean
language sql immutable as $$
  select case
    when not p_ativo and p_dem is null then false
    when p_adm is not null and p_venc < p_adm then false
    when p_adm is not null and p_comp is not null and p_comp < date_trunc('month', p_adm)::date then false
    when p_dem is not null and p_por_competencia and p_comp is not null then p_comp < date_trunc('month', p_dem)::date
    when p_dem is not null and p_venc > p_dem then false
    else true end
$$;

-- 13º proporcional: total = salário × meses/12; 1ª parcela = metade; a 2ª leva o resto. Espelho: decimoTerceiro.
create or replace function public.fin_func_decimo_total(p_salario numeric, p_meses int) returns numeric
language sql immutable as $$ select round(p_salario * p_meses / 12, 2) $$;

create or replace function public.fin_func_categoria(p_loja bigint, p_padrao text) returns bigint
language sql stable security definer set search_path = public as $$
  select id from fin_categorias where loja_id = p_loja and padrao = p_padrao and ativa order by id limit 1
$$;

-- ----------------------------------------------------------------------------------- criar a conta (uso interno das duas pontas)
-- Cria UMA conta do funcionário. p_comp_chave null = lançamento avulso (sem trava por competência; a idempotência é a chave).
-- Devolve {ok, duplicado, id, numero}. Não recalcula nada (quem chama decide).
create or replace function public.fin_funcionario_titulo_criar(p_loja bigint, p_func bigint, p_tipo text, p_comp_chave text, p_venc date,
  p_valor numeric, p_a_confirmar boolean, p_desconta boolean, p_obs text, p_data_comp date, p_cat_padrao text, p_chave text,
  p_user text, p_user_nome text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare f fin_funcionarios%rowtype; v_l bigint; v_t jsonb; v_id bigint;
begin
  perform fin_exigir_loja_propria(p_loja);
  select * into f from fin_funcionarios where id = p_func and loja_id = p_loja;
  if not found then raise exception 'Funcionário não encontrado' using errcode = '22023'; end if;
  select id into v_id from fin_titulos_pagar where loja_id = p_loja and chave_idempotencia = p_chave;
  if found then return jsonb_build_object('ok', true, 'duplicado', true, 'id', v_id); end if;
  insert into fin_funcionarios_lancamentos (loja_id, funcionario_id, tipo, competencia) values (p_loja, f.id, p_tipo, p_comp_chave)
    on conflict (funcionario_id, tipo, competencia) do nothing returning id into v_l;
  if v_l is null then return jsonb_build_object('ok', true, 'duplicado', true); end if;
  v_t := fin_titulo_pagar_salvar(p_loja, null, jsonb_build_object('fornecedor_id', f.fornecedor_id, 'valor', p_valor::text,
      'data_vencimento', p_venc, 'data_competencia', to_char(p_data_comp, 'YYYY-MM'), 'categoria_id', fin_func_categoria(p_loja, p_cat_padrao),
      'observacao', p_obs, 'origem_tipo', 'funcionario', 'origem_id', v_l), p_user, p_user_nome, p_chave);
  v_id := (v_t->>'id')::bigint;
  update fin_titulos_pagar set funcionario_id = f.id, funcionario_tipo = p_tipo, desconta_salario = p_desconta,
      valor_a_confirmar = p_a_confirmar, updated_at = now() where id = v_id;
  update fin_funcionarios_lancamentos set titulo_id = v_id where id = v_l;
  return jsonb_build_object('ok', true, 'duplicado', false, 'id', v_id, 'numero', (v_t->>'numero')::int);
end $$;

-- ---------------------------------------------------------------------------------------------- recalcular o salário aberto
-- Refaz o valor do salário (aberto, a confirmar, não reprovado) = salário atual − vales da competência − vale implícito da geração. p_comp null = todas as abertas.
-- Devolve quantos mudaram. Líquido zero ou negativo não muda a conta (evento 'salario_recalculo_ignorado').
create or replace function public.fin_funcionario_salario_recalcular(p_loja bigint, p_func bigint, p_comp date default null,
  p_user text default null, p_user_nome text default null) returns int
language plpgsql security definer set search_path = public as $$
declare f fin_funcionarios%rowtype; t fin_titulos_pagar%rowtype; v_vales numeric; v_liq numeric; n int := 0;
begin
  perform fin_exigir_loja_propria(p_loja);
  select * into f from fin_funcionarios where id = p_func and loja_id = p_loja;
  if not found then return 0; end if;
  for t in select * from fin_titulos_pagar where loja_id = p_loja and funcionario_id = p_func and funcionario_tipo = 'salario'
      and status = 'aberto' and valor_a_confirmar and aprovacao <> 'reprovado' and (p_comp is null or data_competencia = p_comp)
      order by id for update loop
    select coalesce(sum(valor), 0) into v_vales from fin_titulos_pagar where loja_id = p_loja and funcionario_id = p_func
      and desconta_salario and data_competencia = t.data_competencia and status <> 'cancelado';
    v_liq := f.salario - v_vales - t.vale_implicito;    -- vale_implicito: vale configurado sem conta, descontado na geração (fica como foi)
    continue when v_liq = t.valor;
    if v_liq <= 0 then
      perform fin_registrar_evento(p_loja, 'titulo_pagar', t.id, 'salario_recalculo_ignorado',
        jsonb_build_object('motivo', 'vales passam do salário'), p_user, p_user_nome);
      continue;
    end if;
    begin
      update fin_titulos_pagar set valor = v_liq, status = fin_status_titulo(v_liq, t.valor_quitado), updated_at = now() where id = t.id;
      perform fin_registrar_evento(p_loja, 'titulo_pagar', t.id, 'salario_recalculado',
        jsonb_build_object('valor_antes', t.valor, 'valor', v_liq, 'competencia', to_char(t.data_competencia, 'YYYY-MM')), p_user, p_user_nome);
      n := n + 1;
    exception when others then
      perform fin_registrar_evento(p_loja, 'titulo_pagar', t.id, 'salario_recalculo_falha', jsonb_build_object('erro', left(sqlerrm, 200)), p_user, p_user_nome);
    end;
  end loop;
  return n;
end $$;

-- ------------------------------------------------------------------------------------------------------------- o gerador
-- p_loja null = todas as lojas próprias ativas (nunca a 4); p_hoje null = hoje na Bahia; p_dias null = recorrentes_dias da loja.
-- Retorno no mesmo formato de fin_recorrentes_gerar: {ok, hoje, lojas: [{loja_id, gerados, falhas, recalculados, dias}]}.
create or replace function public.fin_funcionarios_gerar(p_loja bigint default null, p_hoje date default null, p_dias int default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_hoje date := coalesce(p_hoje, fin_hoje()); l record; f fin_funcionarios%rowtype; v_dias int; v_fim date; mm date; v_comp date;
  v_venc date; v_valor numeric; v_vales numeric; v_ano int; v_meses int; v_total numeric; v_p1 numeric; v_chave text; v_r jsonb;
  v_ger int; v_falhas int; v_rec int; v_erro text; v_erro_f text; v_sem boolean; v_parc int; v_out jsonb := '[]'::jsonb;
  v_impl numeric; v_vvenc date; v_obs text;
begin
  if p_loja = 4 then raise exception 'Loja 4 fora do financeiro do Norte' using errcode = '22023'; end if;
  if p_loja is not null then perform fin_exigir_loja_propria(p_loja); end if;
  if p_dias is not null and p_dias not between 1 and 366 then raise exception 'Dias de 1 a 366' using errcode = '22023'; end if;
  for l in select id from lojas where modo_estoque = 'proprio' and ativo and id <> 4 and (p_loja is null or id = p_loja) order by id loop
    v_dias := coalesce(p_dias, (fin_config(l.id)).recorrentes_dias);
    v_fim := v_hoje + v_dias;
    v_ger := 0; v_falhas := 0; v_rec := 0; v_sem := false;
    for f in select * from fin_funcionarios where loja_id = l.id and (ativo or demissao is not null) order by id loop
      if not v_sem then perform fin_categorias_pessoal_semear(l.id); v_sem := true; end if;
      v_erro_f := null;

      -- 1) vales (primeiro: o salário da mesma competência desconta o que já existe)
      if f.vale_tipo <> 'nenhum' then
        for mm in select g::date from generate_series(date_trunc('month', v_hoje::timestamp), date_trunc('month', v_fim::timestamp), interval '1 month') g loop
          begin
            v_venc := fin_func_data_no_mes(mm, f.vale_dia);
            v_valor := fin_func_vale_valor(f.salario, f.vale_tipo, f.vale_valor);
            if v_valor > 0 and v_venc between v_hoje and v_fim and fin_func_permitido(f.ativo, f.admissao, f.demissao, v_venc, mm) then
              v_r := fin_funcionario_titulo_criar(l.id, f.id, 'vale', to_char(mm, 'YYYY-MM'), v_venc, v_valor, false, true,
                'Vale ' || to_char(mm, 'MM/YYYY'), mm, 'pessoal_adiantamento', 'funcionario:' || f.id || ':vale:' || to_char(mm, 'YYYY-MM'),
                null, 'Funcionários');
              if not (v_r->>'duplicado')::boolean then
                v_ger := v_ger + 1;
                -- vale novo depois do salário da mesma competência já gerado: o salário aberto desce
                v_rec := v_rec + fin_funcionario_salario_recalcular(l.id, f.id, mm, null, 'Funcionários');
              end if;
            end if;
          exception when others then
            get stacked diagnostics v_erro = message_text;
            v_falhas := v_falhas + 1; v_erro_f := coalesce(v_erro_f, left('vale ' || to_char(mm, 'MM/YYYY') || ': ' || v_erro, 300));
          end;
        end loop;
      end if;

      -- 2) salário líquido: vence no mês M+1 da competência M
      if f.salario > 0 then
        for mm in select g::date from generate_series(date_trunc('month', v_hoje::timestamp), date_trunc('month', v_fim::timestamp), interval '1 month') g loop
          begin
            v_comp := (mm - interval '1 month')::date;
            v_venc := fin_func_data_no_mes(mm, f.dia_salario);
            if v_venc between v_hoje and v_fim and fin_func_permitido(f.ativo, f.admissao, f.demissao, v_venc, v_comp, true) then
              select coalesce(sum(valor), 0) into v_vales from fin_titulos_pagar where loja_id = l.id and funcionario_id = f.id
                and desconta_salario and data_competencia = v_comp and status <> 'cancelado';
              -- vale configurado que nunca teve conta (vencimento já passado ao gerar, funcionário apto na data): desconta mesmo assim.
              -- Qualquer conta de vale da competência (cancelada também) em fin_funcionarios_lancamentos impede (vale cancelado não desconta).
              v_impl := 0;
              if f.vale_tipo <> 'nenhum' then
                v_vvenc := fin_func_data_no_mes(v_comp, f.vale_dia);
                if v_vvenc < v_hoje and fin_func_permitido(f.ativo, f.admissao, f.demissao, v_vvenc, v_comp)
                   and not exists (select 1 from fin_funcionarios_lancamentos x where x.funcionario_id = f.id and x.tipo = 'vale'
                     and x.competencia = to_char(v_comp, 'YYYY-MM')) then
                  v_impl := fin_func_vale_valor(f.salario, f.vale_tipo, f.vale_valor);
                end if;
              end if;
              v_valor := f.salario - v_vales - v_impl;
              if v_valor > 0 then
                v_obs := 'Salário ' || to_char(v_comp, 'MM/YYYY') || ' (valor líquido a confirmar)'
                  || case when v_impl > 0 then ' - vale de ' || to_char(v_comp, 'MM/YYYY') || ' descontado sem conta lançada (confira)' else '' end;
                v_r := fin_funcionario_titulo_criar(l.id, f.id, 'salario', to_char(v_comp, 'YYYY-MM'), v_venc, v_valor, true, false,
                  v_obs, v_comp, 'pessoal_salarios', 'funcionario:' || f.id || ':salario:' || to_char(v_comp, 'YYYY-MM'), null, 'Funcionários');
                if not (v_r->>'duplicado')::boolean then
                  v_ger := v_ger + 1;
                  if v_impl > 0 then update fin_titulos_pagar set vale_implicito = v_impl where id = (v_r->>'id')::bigint; end if;
                end if;
              end if;
            end if;
          exception when others then
            get stacked diagnostics v_erro = message_text;
            v_falhas := v_falhas + 1; v_erro_f := coalesce(v_erro_f, left('salário ' || to_char(mm, 'MM/YYYY') || ': ' || v_erro, 300));
          end;
        end loop;

        -- 3) 13º: 30/11 (1ª parcela) e 20/12 (2ª), proporcional aos meses trabalhados no ano
        for v_ano in extract(year from v_hoje)::int .. extract(year from v_fim)::int loop
          v_meses := fin_func_meses_13(f.admissao, f.demissao, v_ano);
          v_total := fin_func_decimo_total(f.salario, v_meses);
          v_p1 := round(v_total / 2, 2);
          for v_parc in 1..2 loop
            begin
              v_venc := case v_parc when 1 then make_date(v_ano, 11, 30) else make_date(v_ano, 12, 20) end;
              v_valor := case v_parc when 1 then v_p1 else v_total - v_p1 end;
              if v_valor > 0 and v_venc between v_hoje and v_fim and fin_func_permitido(f.ativo, f.admissao, f.demissao, v_venc, null) then
                v_r := fin_funcionario_titulo_criar(l.id, f.id, 'decimo' || v_parc, to_char(v_venc, 'YYYY-MM'), v_venc, v_valor, true, false,
                  '13º salário ' || v_ano || ' - ' || v_parc || 'ª parcela (valor a confirmar)', date_trunc('month', v_venc)::date, 'pessoal_13o',
                  'funcionario:' || f.id || ':decimo' || v_parc || ':' || to_char(v_venc, 'YYYY-MM'), null, 'Funcionários');
                if not (v_r->>'duplicado')::boolean then v_ger := v_ger + 1; end if;
              end if;
            exception when others then
              get stacked diagnostics v_erro = message_text;
              v_falhas := v_falhas + 1; v_erro_f := coalesce(v_erro_f, left('13º ' || v_ano || ': ' || v_erro, 300));
            end;
          end loop;
        end loop;
      end if;

      -- um evento por funcionário e rodada: o último diz se a geração está falhando (sem valores no texto)
      if v_erro_f is not null then
        perform fin_registrar_evento(l.id, 'funcionario', f.id, 'geracao_falha', jsonb_build_object('erro', v_erro_f, 'hoje', v_hoje), null, 'Funcionários');
      elsif (select e.tipo from fin_eventos e where e.loja_id = l.id and e.entidade = 'funcionario' and e.entidade_id = f.id
             and e.tipo in ('geracao_falha', 'geracao_ok') order by e.id desc limit 1) = 'geracao_falha' then
        perform fin_registrar_evento(l.id, 'funcionario', f.id, 'geracao_ok', jsonb_build_object('hoje', v_hoje), null, 'Funcionários');
      end if;
    end loop;
    v_out := v_out || jsonb_build_object('loja_id', l.id, 'gerados', v_ger, 'falhas', v_falhas, 'recalculados', v_rec, 'dias', v_dias);
  end loop;
  return jsonb_build_object('ok', true, 'hoje', v_hoje, 'lojas', v_out);
end $$;

-- ------------------------------------------------------------------------------------------------------ lançamento avulso
-- p_dados: tipo (vale_avulso | emprestimo | ferias | rescisao | gratificacao | vale_transporte | alimentacao), valor, data_vencimento,
--   competencia ('AAAA-MM', de qual salário desconta; padrão = mês do vencimento), desconta_salario (padrão: sim para vale avulso e
--   empréstimo, não para o resto; só esses dois podem descontar), observacao. p_chave obrigatória (idempotência: reenviar não duplica).
-- Funciona para funcionário ativo ou não (rescisão vem depois da demissão). Não é "a confirmar": o valor é o digitado.
create or replace function public.fin_funcionario_avulso_registrar(p_loja bigint, p_func bigint, p_dados jsonb, p_user text default null,
  p_user_nome text default null, p_chave text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_chave text := nullif(btrim(coalesce(p_chave, '')), ''); v_tipo text := p_dados->>'tipo'; v_valor numeric; v_venc date; v_comp date;
  v_desc boolean; v_cat text; v_rotulo text; v_obs text; v_r jsonb; v_rec int := 0;
begin
  perform fin_exigir_loja_propria(p_loja);
  if v_chave is null then raise exception 'Chave de idempotência obrigatória' using errcode = '22023'; end if;
  if not exists (select 1 from fin_funcionarios where id = p_func and loja_id = p_loja) then
    raise exception 'Funcionário não encontrado' using errcode = '22023';
  end if;
  select c, r into v_cat, v_rotulo from (values
    ('vale_avulso', 'pessoal_adiantamento', 'Vale avulso'), ('emprestimo', 'pessoal_emprestimo', 'Empréstimo'), ('ferias', 'pessoal_ferias', 'Férias'),
    ('rescisao', 'pessoal_rescisoes', 'Rescisão'), ('gratificacao', 'pessoal_gratificacao', 'Gratificação'),
    ('vale_transporte', 'pessoal_vale_transporte', 'Vale transporte'), ('alimentacao', 'pessoal_alimentacao', 'Alimentação')
  ) as x(t, c, r) where x.t = v_tipo;
  if v_cat is null then raise exception 'Tipo de lançamento inválido' using errcode = '22023'; end if;
  v_valor := fin_numero(p_dados->>'valor', 0);
  if v_valor <= 0 then raise exception 'O valor precisa ser maior que zero' using errcode = '22023'; end if;
  v_venc := nullif(p_dados->>'data_vencimento', '')::date;
  if v_venc is null then raise exception 'Informe o vencimento' using errcode = '22023'; end if;
  v_comp := coalesce((nullif(p_dados->>'competencia', '') || '-01')::date, date_trunc('month', v_venc)::date);
  v_comp := date_trunc('month', v_comp)::date;
  v_desc := coalesce((p_dados->>'desconta_salario')::boolean, v_tipo in ('vale_avulso', 'emprestimo'));
  if v_desc and v_tipo not in ('vale_avulso', 'emprestimo') then
    raise exception 'Só vale avulso e empréstimo descontam do salário' using errcode = '22023';
  end if;
  v_obs := v_rotulo || coalesce(' - ' || nullif(btrim(coalesce(p_dados->>'observacao', '')), ''), '');
  v_r := fin_funcionario_titulo_criar(p_loja, p_func, v_tipo, null, v_venc, v_valor, false, v_desc, v_obs, v_comp, v_cat,
    'funcionario:' || p_func || ':avulso:' || v_chave, p_user, p_user_nome);
  if not (v_r->>'duplicado')::boolean then
    perform fin_registrar_evento(p_loja, 'funcionario', p_func, 'avulso_lancado',
      jsonb_build_object('tipo', v_tipo, 'titulo_id', (v_r->>'id')::bigint, 'desconta_salario', v_desc), p_user, p_user_nome);
    if v_desc then v_rec := fin_funcionario_salario_recalcular(p_loja, p_func, v_comp, p_user, p_user_nome); end if;
  end if;
  return v_r || jsonb_build_object('recalculados', v_rec);
end $$;

-- ---------------------------------------------------------------------------------------------------------------- grants
do $$ declare f text; begin
  foreach f in array array[
    'fin_func_data_no_mes(date,int)', 'fin_func_meses_13(date,date,int)', 'fin_func_vale_valor(numeric,text,numeric)',
    'fin_func_permitido(boolean,date,date,date,date,boolean)', 'fin_func_decimo_total(numeric,int)', 'fin_func_categoria(bigint,text)',
    'fin_funcionario_titulo_criar(bigint,bigint,text,text,date,numeric,boolean,boolean,text,date,text,text,text,text)',
    'fin_funcionario_salario_recalcular(bigint,bigint,date,text,text)', 'fin_funcionarios_gerar(bigint,date,int)',
    'fin_funcionario_avulso_registrar(bigint,bigint,jsonb,text,text,text)'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;

notify pgrst, 'reload schema';
commit;
