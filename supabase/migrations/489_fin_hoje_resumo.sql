-- 489 — Novo Finanças, Etapa 1, ticket 05: RESUMO DA TELA "HOJE" e do aviso das 7h (sininho).
-- Depende da 285/286 (fin_titulos_pagar, fin_hoje, fin_exigir_loja_propria), 370 (aprovacao, valor_a_confirmar) e 486/488 (funcionario_id).
-- SÓ loja de estoque próprio. Nada fala com Omie, SEFAZ ou banco. Uma função nova, nenhuma coluna, nenhuma função existente muda.
--
-- fin_hoje_resumo(p_loja, p_hoje, p_ver_salarios) devolve, para cada bloco da tela Hoje, { quantidade, valor, salarios }:
--   hoje        aberto/parcial com vencimento = p_hoje
--   atrasadas   aberto/parcial com vencimento antes de p_hoje
--   a_aprovar   aprovacao = 'pendente' (não cancelada)
--   a_confirmar valor_a_confirmar e aberto/parcial
--   proximos    aberto/parcial com vencimento de p_hoje+1 até p_hoje+7
-- valor = o que FALTA pagar (valor - valor_quitado). Mesmos filtros das abas de fin_titulos_pagar_lista (488); os contadores batem.
-- SEGURANÇA DO SALÁRIO: sem p_ver_salarios, as contas de funcionário (funcionario_id ou origem 'funcionario') continuam CONTADAS, mas o
-- valor delas NUNCA entra em `valor`: o banco só avisa `salarios = true` ("e salários"). O aviso das 7h (por loja, não por usuário)
-- chama sempre com p_ver_salarios = false, então o texto da notificação nunca carrega valor de salário.
-- p_hoje null = hoje na Bahia (fin_hoje()), nunca current_date (o servidor está em Europe/Berlin).
--
-- Aditiva. Aplicar (manual, com backup e OK do dono, de madrugada), depois da 488, numa transação:
--   docker exec -i supabase-db psql -v ON_ERROR_STOP=1 -U supabase_admin -d postgres < 489_fin_hoje_resumo.sql
-- Teste: bash scripts/testes-sql/489_rodar.sh (só em cópia local, BEGIN … ROLLBACK). Depois: desktop/scripts/gerar-schema.sh.

begin;
set lock_timeout = '5s';

create or replace function public.fin_hoje_resumo(p_loja bigint, p_hoje date default null, p_ver_salarios boolean default false) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_hoje date := coalesce(p_hoje, fin_hoje()); v_ver boolean := coalesce(p_ver_salarios, false); r jsonb;
begin
  perform fin_exigir_loja_propria(p_loja);
  with t as (
    select t.status, t.data_vencimento, t.aprovacao, t.valor_a_confirmar, t.valor - t.valor_quitado as restante,
           (t.funcionario_id is not null or t.origem_tipo = 'funcionario') as eh_func
    from fin_titulos_pagar t
    where t.loja_id = p_loja and t.status <> 'cancelado'
  ), b as (
    select 'hoje' as bloco, * from t where status in ('aberto', 'parcial') and data_vencimento = v_hoje
    union all select 'atrasadas', * from t where status in ('aberto', 'parcial') and data_vencimento < v_hoje
    union all select 'a_aprovar', * from t where aprovacao = 'pendente'
    union all select 'a_confirmar', * from t where valor_a_confirmar and status in ('aberto', 'parcial')
    union all select 'proximos', * from t where status in ('aberto', 'parcial') and data_vencimento between v_hoje + 1 and v_hoje + 7
  ), s as (
    select bloco, count(*) as quantidade,
           coalesce(sum(restante) filter (where v_ver or not eh_func), 0) as valor,
           coalesce(bool_or(eh_func), false) as salarios
    from b group by bloco
  )
  select jsonb_build_object(
    'data', v_hoje, 'proximos_de', v_hoje + 1, 'proximos_ate', v_hoje + 7,
    'hoje', coalesce((select jsonb_build_object('quantidade', quantidade, 'valor', valor, 'salarios', salarios) from s where bloco = 'hoje'),
                           jsonb_build_object('quantidade', 0, 'valor', 0, 'salarios', false)),
    'atrasadas', coalesce((select jsonb_build_object('quantidade', quantidade, 'valor', valor, 'salarios', salarios) from s where bloco = 'atrasadas'),
                           jsonb_build_object('quantidade', 0, 'valor', 0, 'salarios', false)),
    'a_aprovar', coalesce((select jsonb_build_object('quantidade', quantidade, 'valor', valor, 'salarios', salarios) from s where bloco = 'a_aprovar'),
                           jsonb_build_object('quantidade', 0, 'valor', 0, 'salarios', false)),
    'a_confirmar', coalesce((select jsonb_build_object('quantidade', quantidade, 'valor', valor, 'salarios', salarios) from s where bloco = 'a_confirmar'),
                           jsonb_build_object('quantidade', 0, 'valor', 0, 'salarios', false)),
    'proximos', coalesce((select jsonb_build_object('quantidade', quantidade, 'valor', valor, 'salarios', salarios) from s where bloco = 'proximos'),
                           jsonb_build_object('quantidade', 0, 'valor', 0, 'salarios', false)))
  into r;
  return r;
end $$;

revoke all on function public.fin_hoje_resumo(bigint, date, boolean) from public, anon, authenticated;
grant execute on function public.fin_hoje_resumo(bigint, date, boolean) to service_role;

notify pgrst, 'reload schema';
commit;

-- Reverter: drop function public.fin_hoje_resumo(bigint, date, boolean);
