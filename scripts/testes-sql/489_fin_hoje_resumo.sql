-- Teste da migration 489 (Novo Finanças, ticket 05: resumo da tela Hoje e do aviso das 7h; salário nunca entra no valor sem permissão).
-- Roda numa CÓPIA LOCAL (nunca em produção), TUDO dentro de BEGIN … ROLLBACK. Use scripts/testes-sql/489_rodar.sh (aplica 486 a 489).
-- Espera: NOTICE "489 FIN HOJE RESUMO OK".
begin;

insert into lojas (id, cnpj, nome, modo_estoque, is_test) overriding system value values (19, '99486000000119', 'ZZ LAB 489', 'proprio', true)
  on conflict (id) do nothing;
insert into lojas (id, cnpj, nome, modo_estoque) overriding system value values (2, '99486000000202', 'LOJA OMIE 489', 'omie')
  on conflict (id) do nothing;

do $$
declare
  L constant bigint := 19; H constant date := '2026-06-10'; forn bigint; fid bigint; r jsonb; rv jsonb; lst jsonb; t bigint; sal bigint;
begin
  insert into fornecedores (loja_id, razao_social, origem) values (L, 'Fornecedor 489', 'local') returning id into forn;

  -- Loja vazia: tudo zero, nenhum erro.
  r := fin_hoje_resumo(L, H, false);
  assert (r->'hoje'->>'quantidade')::int = 0 and (r->'hoje'->>'valor')::numeric = 0 and not (r->'hoje'->>'salarios')::boolean, 'loja vazia: hoje zerado';
  assert (r->>'data')::date = H and (r->>'proximos_de')::date = H + 1 and (r->>'proximos_ate')::date = H + 7, 'datas do resumo';

  -- Contas (todas de 100 salvo dito): 2 vencem hoje (uma é 100, outra 50), 1 atrasada, 1 vence amanhã, 1 em +7, 1 em +8 (fora), 1 paga hoje, 1 cancelada.
  perform fin_titulo_pagar_salvar(L, null, jsonb_build_object('fornecedor_id', forn, 'valor', '100', 'data_vencimento', H), 'u', 'n', 'h1');
  perform fin_titulo_pagar_salvar(L, null, jsonb_build_object('fornecedor_id', forn, 'valor', '50', 'data_vencimento', H), 'u', 'n', 'h2');
  perform fin_titulo_pagar_salvar(L, null, jsonb_build_object('fornecedor_id', forn, 'valor', '100', 'data_vencimento', H - 3), 'u', 'n', 'a1');
  perform fin_titulo_pagar_salvar(L, null, jsonb_build_object('fornecedor_id', forn, 'valor', '100', 'data_vencimento', H + 1), 'u', 'n', 'p1');
  perform fin_titulo_pagar_salvar(L, null, jsonb_build_object('fornecedor_id', forn, 'valor', '100', 'data_vencimento', H + 7), 'u', 'n', 'p7');
  perform fin_titulo_pagar_salvar(L, null, jsonb_build_object('fornecedor_id', forn, 'valor', '100', 'data_vencimento', H + 8), 'u', 'n', 'p8');
  r := fin_titulo_pagar_salvar(L, null, jsonb_build_object('fornecedor_id', forn, 'valor', '70', 'data_vencimento', H), 'u', 'n', 'pg');
  update fin_titulos_pagar set status = 'pago', valor_quitado = valor, data_quitacao = H where id = (r->>'id')::bigint;
  r := fin_titulo_pagar_salvar(L, null, jsonb_build_object('fornecedor_id', forn, 'valor', '60', 'data_vencimento', H), 'u', 'n', 'cc');
  perform fin_titulo_pagar_cancelar(L, (r->>'id')::bigint, 'teste cancelada', 'u', 'n');
  -- parcial vencida: 200, quitado 80 => restante 120
  r := fin_titulo_pagar_salvar(L, null, jsonb_build_object('fornecedor_id', forn, 'valor', '200', 'data_vencimento', H - 1), 'u', 'n', 'pa');
  update fin_titulos_pagar set status = 'parcial', valor_quitado = 80 where id = (r->>'id')::bigint;
  -- a aprovar (vence em +20, fora dos outros blocos) e a confirmar (vence em +3: também entra em próximos)
  r := fin_titulo_pagar_salvar(L, null, jsonb_build_object('fornecedor_id', forn, 'valor', '300', 'data_vencimento', H + 20), 'u', 'n', 'ap');
  update fin_titulos_pagar set aprovacao = 'pendente', aprovacao_nivel = 1 where id = (r->>'id')::bigint;
  r := fin_titulo_pagar_salvar(L, null, jsonb_build_object('fornecedor_id', forn, 'valor', '40', 'data_vencimento', H + 3), 'u', 'n', 'co');
  update fin_titulos_pagar set valor_a_confirmar = true where id = (r->>'id')::bigint;

  r := fin_hoje_resumo(L, H, false);
  assert (r->'hoje'->>'quantidade')::int = 2 and (r->'hoje'->>'valor')::numeric = 150, 'hoje: 2 contas, R$ 150 (a paga e a cancelada ficam fora): ' || (r->'hoje')::text;
  assert (r->'atrasadas'->>'quantidade')::int = 2 and (r->'atrasadas'->>'valor')::numeric = 220, 'atrasadas: 100 + restante de 120 da parcial: ' || (r->'atrasadas')::text;
  assert (r->'a_aprovar'->>'quantidade')::int = 1 and (r->'a_aprovar'->>'valor')::numeric = 300, 'a aprovar';
  assert (r->'a_confirmar'->>'quantidade')::int = 1 and (r->'a_confirmar'->>'valor')::numeric = 40, 'a confirmar';
  assert (r->'proximos'->>'quantidade')::int = 3 and (r->'proximos'->>'valor')::numeric = 240, 'próximos 7 dias: amanhã, +3 e +7 (o +8 fica fora, hoje não entra): ' || (r->'proximos')::text;
  assert not (r->'hoje'->>'salarios')::boolean, 'sem funcionário: sem aviso de salários';

  -- Bate com a lista única (488): mesmos filtros, mesmas contagens e mesmos restantes.
  lst := fin_titulos_pagar_lista(L, '{"aba":"hoje","ver_salarios":true}', 50, 0, H);
  assert (lst->'totais'->>'quantidade')::int = (r->'hoje'->>'quantidade')::int and (lst->'totais'->>'valor_restante')::numeric = (r->'hoje'->>'valor')::numeric, 'hoje = aba hoje';
  lst := fin_titulos_pagar_lista(L, '{"aba":"atrasadas","ver_salarios":true}', 50, 0, H);
  assert (lst->'totais'->>'quantidade')::int = (r->'atrasadas'->>'quantidade')::int and (lst->'totais'->>'valor_restante')::numeric = (r->'atrasadas'->>'valor')::numeric, 'atrasadas = aba atrasadas';
  lst := fin_titulos_pagar_lista(L, '{"aba":"a_aprovar","ver_salarios":true}', 50, 0, H);
  assert (lst->'totais'->>'quantidade')::int = (r->'a_aprovar'->>'quantidade')::int and (lst->'totais'->>'valor_restante')::numeric = (r->'a_aprovar'->>'valor')::numeric, 'a aprovar = aba';
  lst := fin_titulos_pagar_lista(L, '{"aba":"a_confirmar","ver_salarios":true}', 50, 0, H);
  assert (lst->'totais'->>'quantidade')::int = (r->'a_confirmar'->>'quantidade')::int and (lst->'totais'->>'valor_restante')::numeric = (r->'a_confirmar'->>'valor')::numeric, 'a confirmar = aba';
  lst := fin_titulos_pagar_lista(L, jsonb_build_object('aba', 'abertas', 'venc_de', H + 1, 'venc_ate', H + 7, 'ver_salarios', true), 50, 0, H);
  assert (lst->'totais'->>'quantidade')::int = (r->'proximos'->>'quantidade')::int and (lst->'totais'->>'valor_restante')::numeric = (r->'proximos'->>'valor')::numeric, 'próximos = abertas de amanhã a +7';

  -- Funcionário: salário 3000 (vence hoje) e um vale avulso 400 atrasado. Sem p_ver_salarios o VALOR nunca entra, só o aviso.
  r := fin_funcionario_salvar(L, null, '{"nome":"Func 489","admissao":"2025-01-01","salario":"3000","dia_salario":"5"}', 'u', 'n');
  fid := (r->>'id')::bigint;
  r := fin_funcionario_avulso_registrar(L, fid, jsonb_build_object('tipo', 'gratificacao', 'valor', '777.77', 'data_vencimento', H), 'u', 'n', 'g489');
  r := fin_funcionario_avulso_registrar(L, fid, jsonb_build_object('tipo', 'ferias', 'valor', '400', 'data_vencimento', H - 2), 'u', 'n', 'f489');
  rv := fin_hoje_resumo(L, H, true);
  r := fin_hoje_resumo(L, H, false);
  assert (rv->'hoje'->>'quantidade')::int = 3 and (rv->'hoje'->>'valor')::numeric = 150 + 777.77, 'com permissão: o salário soma: ' || (rv->'hoje')::text;
  assert (r->'hoje'->>'quantidade')::int = 3, 'sem permissão: a conta continua contada';
  assert (r->'hoje'->>'valor')::numeric = 150 and (r->'hoje'->>'salarios')::boolean, 'sem permissão: valor SEM o salário e salarios = true: ' || (r->'hoje')::text;
  assert (r->'atrasadas'->>'quantidade')::int = 3 and (r->'atrasadas'->>'valor')::numeric = 220 and (r->'atrasadas'->>'salarios')::boolean, 'atrasadas sem permissão: 400 fora do valor';
  assert position('777' in r::text) = 0 and position('400' in r::text) = 0, 'o JSON sem permissão não carrega o valor do salário em lugar nenhum';
  assert not (r->'proximos'->>'salarios')::boolean, 'bloco sem conta de funcionário: sem aviso';
  -- padrão do parâmetro é "sem ver salários"
  assert (fin_hoje_resumo(L, H)->'hoje'->>'valor')::numeric = 150, 'padrão = sem salário';
  -- p_hoje null = fin_hoje() (Bahia)
  assert (fin_hoje_resumo(L, null, false)->>'data')::date = fin_hoje(), 'p_hoje null usa fin_hoje()';

  -- Loja Omie recusa
  begin
    perform fin_hoje_resumo(2, H, false);
    raise exception 'devia recusar loja Omie';
  exception when sqlstate '22023' then null;
  end;
end $$;

do $$ begin
  assert not has_function_privilege('anon', 'fin_hoje_resumo(bigint,date,boolean)', 'execute'), 'anon sem acesso';
  assert not has_function_privilege('authenticated', 'fin_hoje_resumo(bigint,date,boolean)', 'execute'), 'authenticated sem acesso';
  assert has_function_privilege('service_role', 'fin_hoje_resumo(bigint,date,boolean)', 'execute'), 'service_role executa';
  raise notice '489 FIN HOJE RESUMO OK';
end $$;

rollback;
