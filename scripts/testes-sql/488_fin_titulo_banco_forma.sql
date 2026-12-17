-- Teste da migration 488 (Novo Finanças, ticket 04: banco que paga, forma, código de barras, Pix, lista com abas, cancelar recalcula salário).
-- Roda numa CÓPIA LOCAL (nunca em produção), TUDO dentro de BEGIN … ROLLBACK. Use scripts/testes-sql/488_rodar.sh (aplica 486, 487 e 488).
-- Espera: NOTICE "488 FIN TITULO BANCO FORMA OK".
begin;

insert into lojas (id, cnpj, nome, modo_estoque, is_test) overriding system value values (19, '99486000000119', 'ZZ LAB 488', 'proprio', true)
  on conflict (id) do nothing;
insert into lojas (id, cnpj, nome, modo_estoque) overriding system value values (2, '99486000000202', 'LOJA OMIE 488', 'omie')
  on conflict (id) do nothing;

create function pg_temp.erro488(sql text, padrao text) returns void language plpgsql as $$
declare m text;
begin
  begin
    execute sql;
  exception when sqlstate '22023' then
    get stacked diagnostics m = message_text;
    if m !~* padrao then raise exception 'mensagem inesperada para [%]: % (esperava %)', sql, m, padrao; end if;
    return;
  end;
  raise exception 'devia ter falhado: %', sql;
end $$;

do $$
declare
  L constant bigint := 19; c1 bigint; c2 bigint; c3 bigint; forn bigint; r jsonb; t1 bigint; t2 bigint; t3 bigint; x fin_titulos_pagar%rowtype;
  cod44 text := repeat('1', 44); cod47 text := repeat('2', 47); cod48 text := repeat('3', 48); fid bigint; lst jsonb; it jsonb; cat bigint;
begin
  c1 := (fin_conta_salvar(L, null, '{"nome":"Banco A 488","tipo":"banco","saldo_inicial":"0","data_saldo_inicial":"2026-01-01"}', 'u', 'n')->>'id')::bigint;
  c2 := (fin_conta_salvar(L, null, '{"nome":"Banco B 488","tipo":"banco","saldo_inicial":"0","data_saldo_inicial":"2026-01-01"}', 'u', 'n')->>'id')::bigint;
  c3 := (fin_conta_salvar(L, null, '{"nome":"Banco C 488","tipo":"banco","saldo_inicial":"0","data_saldo_inicial":"2026-01-01","ativa":false}', 'u', 'n')->>'id')::bigint;
  update fin_contas_correntes set ativa = false where id = c3;
  insert into fornecedores (loja_id, razao_social, origem) values (L, 'Fornecedor 488', 'local') returning id into forn;

  -- ------------------------------------------------------------------------------------------ banco padrão da loja
  r := fin_titulo_pagar_salvar(L, null, jsonb_build_object('fornecedor_id', forn, 'valor', '100', 'data_vencimento', '2026-03-10'), 'u', 'n', 'k0');
  assert (select conta_prevista_id from fin_titulos_pagar where id = (r->>'id')::bigint) is null, 'sem banco padrão: sem conta prevista';
  perform pg_temp.erro488(format('select fin_conta_padrao_salvar(%s, %s)', L, c3), 'ativa');
  perform pg_temp.erro488(format('select fin_conta_padrao_salvar(%s, 999999999)', L), 'ativa');
  perform pg_temp.erro488(format('select fin_conta_padrao_salvar(2, %s)', c1), 'estoque próprio');
  r := fin_conta_padrao_salvar(L, c1, 'u', 'n');
  assert (r->>'mudou')::boolean and (select conta_padrao_id from fin_config_loja where loja_id = L) = c1, 'banco padrão gravado';
  assert not (fin_conta_padrao_salvar(L, c1, 'u', 'n')->>'mudou')::boolean, 'mesmo banco: não muda';
  -- configurar aprovação depois não apaga o banco padrão
  perform fin_config_salvar(L, '{"aprovacao_ativa":false}', 'u', 'n');
  assert (select conta_padrao_id from fin_config_loja where loja_id = L) = c1, 'fin_config_salvar preserva o banco padrão';

  -- conta nova sem banco herda o padrão; com banco escolhido usa o escolhido
  r := fin_titulo_pagar_salvar_completo(L, null, jsonb_build_object('fornecedor_id', forn, 'valor', '200', 'data_vencimento', '2026-03-11'), 'u', 'n', 'k1');
  t1 := (r->>'id')::bigint;
  assert (select conta_prevista_id from fin_titulos_pagar where id = t1) = c1, 'conta nova herda o banco padrão';
  r := fin_titulo_pagar_salvar_completo(L, null, jsonb_build_object('fornecedor_id', forn, 'valor', '300', 'data_vencimento', '2026-03-12',
      'conta_prevista_id', c2, 'forma_prevista', 'boleto', 'codigo_barras', cod47, 'pix_chave', 'a@b.com'), 'u', 'n', 'k2');
  t2 := (r->>'id')::bigint;
  select * into x from fin_titulos_pagar where id = t2;
  assert x.conta_prevista_id = c2 and x.forma_prevista = 'boleto' and x.codigo_barras = cod47 and x.pix_chave = 'a@b.com', 'campos novos gravados na inclusão';
  -- reenviar a mesma chave não duplica nem refaz
  r := fin_titulo_pagar_salvar_completo(L, null, jsonb_build_object('fornecedor_id', forn, 'valor', '300', 'data_vencimento', '2026-03-12',
      'conta_prevista_id', c2, 'forma_prevista', 'boleto', 'codigo_barras', cod47, 'pix_chave', 'a@b.com'), 'u', 'n', 'k2');
  assert (r->>'duplicado')::boolean and (r->>'id')::bigint = t2, 'mesma chave: duplicado';

  -- validações
  perform pg_temp.erro488(format($q$select fin_titulo_pagar_salvar_completo(%s, null, '{"fornecedor_id":%s,"valor":"10","data_vencimento":"2026-03-10","forma_prevista":"cheque"}', 'u','n','kv1')$q$, L, forn), 'Forma');
  perform pg_temp.erro488(format($q$select fin_titulo_pagar_salvar_completo(%s, null, '{"fornecedor_id":%s,"valor":"10","data_vencimento":"2026-03-10","codigo_barras":"123"}', 'u','n','kv2')$q$, L, forn), 'Código de barras');
  perform pg_temp.erro488(format($q$select fin_titulo_pagar_salvar_completo(%s, null, '{"fornecedor_id":%s,"valor":"10","data_vencimento":"2026-03-10","conta_prevista_id":%s}', 'u','n','kv3')$q$, L, forn, c3), 'ativa');
  assert not exists (select 1 from fin_titulos_pagar where chave_idempotencia in ('kv1', 'kv2', 'kv3')), 'conta inválida não nasce pela metade';
  perform pg_temp.erro488(format($q$select fin_titulo_pagar_dados_pagamento(%s, %s, '{"pix_chave":"%s"}')$q$, L, t1, repeat('x', 141)), '140');
  perform pg_temp.erro488(format($q$select fin_titulo_pagar_dados_pagamento(2, %s, '{}')$q$, t1), 'estoque próprio');
  assert exists (select 1 from pg_constraint where conname = 'fin_titulos_pagar_forma_prevista_check'), 'check de forma';
  begin
    update fin_titulos_pagar set codigo_barras = '12' where id = t1;
    raise exception 'check do código de barras não funcionou';
  exception when check_violation then null;
  end;

  -- dados de pagamento parcial: só muda o que vier; máscara do código é removida; limpar com ''
  r := fin_titulo_pagar_dados_pagamento(L, t1, jsonb_build_object('codigo_barras', substr(cod44, 1, 11) || '.' || substr(cod44, 12), 'forma_prevista', 'pix'), 'u', 'n');
  select * into x from fin_titulos_pagar where id = t1;
  assert (r->>'mudou')::boolean and x.codigo_barras = cod44 and x.forma_prevista = 'pix' and x.conta_prevista_id = c1, 'parcial: só os campos enviados';
  assert not (fin_titulo_pagar_dados_pagamento(L, t1, jsonb_build_object('forma_prevista', 'pix'), 'u', 'n')->>'mudou')::boolean, 'sem mudança: nada novo';
  perform fin_titulo_pagar_dados_pagamento(L, t1, '{"conta_prevista_id":null,"forma_prevista":"","pix_chave":""}', 'u', 'n');
  select * into x from fin_titulos_pagar where id = t1;
  assert x.conta_prevista_id is null and x.forma_prevista is null and x.pix_chave is null and x.codigo_barras = cod44, 'limpar com null e vazio';
  -- evento só com NOMES dos campos
  assert not exists (select 1 from fin_eventos where entidade = 'titulo_pagar' and tipo = 'dados_pagamento_alterados'
    and (detalhe::text like '%a@b.com%' or detalhe::text like '%' || cod44 || '%' or detalhe::text like '%' || cod47 || '%')), 'evento sem Pix nem código de barras';
  assert exists (select 1 from fin_eventos where entidade_id = t1 and tipo = 'dados_pagamento_alterados' and detalhe->'campos' ? 'forma_prevista'), 'evento com os nomes dos campos';
  -- cancelado não edita
  perform fin_titulo_pagar_cancelar(L, t1, 'teste', 'u', 'n');
  perform pg_temp.erro488(format($q$select fin_titulo_pagar_dados_pagamento(%s, %s, '{"forma_prevista":"pix"}')$q$, L, t1), 'cancelado');

  -- ------------------------------------------------------------------------------- funcionário puxa o Pix do cadastro
  r := fin_funcionario_salvar(L, null, '{"nome":"Func Pix","admissao":"2025-01-01","salario":"3000","dia_salario":"5","pix_tipo":"email","pix_chave":"func@x.com"}', 'u', 'n');
  fid := (r->>'id')::bigint;
  r := fin_funcionario_avulso_registrar(L, fid, '{"tipo":"ferias","valor":"500","data_vencimento":"2026-05-10"}', 'u', 'n', 'pix1');
  select * into x from fin_titulos_pagar where id = (r->>'id')::bigint;
  assert x.pix_chave = 'func@x.com' and x.forma_prevista = 'pix' and x.conta_prevista_id = c1, 'conta de funcionário: Pix do cadastro, forma pix e banco padrão';
  r := fin_funcionario_salvar(L, null, '{"nome":"Func Banco","admissao":"2025-01-01","salario":"2000","banco":"001","conta":"123"}', 'u', 'n');
  r := fin_funcionario_avulso_registrar(L, (r->>'id')::bigint, '{"tipo":"ferias","valor":"50","data_vencimento":"2026-05-10"}', 'u', 'n', 'pix2');
  assert (select forma_prevista from fin_titulos_pagar where id = (r->>'id')::bigint) = 'transferencia', 'só banco: transferência';

  -- ---------------------------------------------------------------------------------------------------- lista única
  -- cenário limpo: tudo da loja 19 cancelado para contar do zero
  for t1 in select id from fin_titulos_pagar where loja_id = L and status <> 'cancelado' loop
    perform fin_titulo_pagar_cancelar(L, t1, 'zerar teste', 'u', 'n');
  end loop;
  r := fin_titulo_pagar_salvar_completo(L, null, jsonb_build_object('fornecedor_id', forn, 'valor', '100', 'data_vencimento', '2026-06-10', 'documento', 'DOC-HOJE', 'conta_prevista_id', c1), 'u', 'n', 'l1');
  t1 := (r->>'id')::bigint;                                           -- vence hoje
  r := fin_titulo_pagar_salvar_completo(L, null, jsonb_build_object('fornecedor_id', forn, 'valor', '200', 'data_vencimento', '2026-06-01', 'conta_prevista_id', c2), 'u', 'n', 'l2');
  t2 := (r->>'id')::bigint;                                           -- atrasada
  r := fin_titulo_pagar_salvar_completo(L, null, jsonb_build_object('fornecedor_id', forn, 'valor', '300', 'data_vencimento', '2026-06-20', 'codigo_barras', cod48), 'u', 'n', 'l3');
  t3 := (r->>'id')::bigint;                                           -- futura, sem banco
  update fin_titulos_pagar set valor_a_confirmar = true where id = t3;
  r := fin_funcionario_avulso_registrar(L, fid, '{"tipo":"gratificacao","valor":"777.77","data_vencimento":"2026-06-10","observacao":"segredo 777"}', 'u', 'n', 'l4');
  -- fid é o "Func Pix": conta de funcionário vence hoje
  lst := fin_titulos_pagar_lista(L, '{"aba":"todas"}', 50, 0, '2026-06-10');
  assert (lst->'abas'->>'todas')::int > 4 and (lst->'abas'->>'hoje')::int = 2 and (lst->'abas'->>'atrasadas')::int = 1 and (lst->'abas'->>'abertas')::int = 4
    and (lst->'abas'->>'a_confirmar')::int = 1 and (lst->'abas'->>'a_aprovar')::int = 0 and (lst->'abas'->>'pagas')::int = 0, 'contadores das abas: ' || (lst->'abas')::text;
  lst := fin_titulos_pagar_lista(L, '{"aba":"hoje"}', 50, 0, '2026-06-10');
  assert jsonb_array_length(lst->'itens') = 2 and (lst->'totais'->>'quantidade')::int = 2, 'aba hoje: 2 contas';
  lst := fin_titulos_pagar_lista(L, '{"aba":"atrasadas"}', 50, 0, '2026-06-10');
  assert jsonb_array_length(lst->'itens') = 1 and (lst->'itens'->0->>'id')::bigint = t2 and (lst->'totais'->>'valor_atrasado')::numeric = 200, 'aba atrasadas';
  lst := fin_titulos_pagar_lista(L, '{"aba":"a_confirmar"}', 50, 0, '2026-06-10');
  assert jsonb_array_length(lst->'itens') = 1 and (lst->'itens'->0->>'id')::bigint = t3, 'aba a confirmar';
  -- máscara: sem ver_salarios o valor da conta de funcionário é null; totais seguem somando
  lst := fin_titulos_pagar_lista(L, '{"aba":"hoje"}', 50, 0, '2026-06-10');
  select i into it from jsonb_array_elements(lst->'itens') i where (i->>'funcionario_id') is not null;
  assert it->'valor' = 'null'::jsonb and it->'restante' = 'null'::jsonb and it->'valor_quitado' = 'null'::jsonb, 'sem ver_salarios: valor null';
  assert (lst->'totais'->>'valor_restante')::numeric = 100 and (lst->'totais'->>'valor_total')::numeric = 100 and (lst->'totais'->>'quantidade_funcionario')::int = 1, 'sem ver_salarios: totais SEM o salário (777.77) e informam que há funcionário: ' || (lst->'totais')::text;
  assert position('777' in lst::text) = 0, 'sem ver_salarios: o valor do salário não aparece em lugar nenhum do JSON';
  -- isolar o salário: filtrar só o fornecedor da conta de funcionário não pode revelar o valor (total 0, quantidade 1)
  lst := fin_titulos_pagar_lista(L, jsonb_build_object('aba', 'hoje', 'fornecedor_id', (select fornecedor_id from fin_titulos_pagar where funcionario_id is not null and loja_id = L order by id desc limit 1)), 50, 0, '2026-06-10');
  assert (lst->'totais'->>'quantidade')::int = 1 and (lst->'totais'->>'valor_restante')::numeric = 0 and (lst->'totais'->>'valor_total')::numeric = 0
    and (lst->'totais'->>'valor_pago')::numeric = 0 and (lst->'totais'->>'valor_atrasado')::numeric = 0 and position('777' in lst::text) = 0, 'só o salário no filtro: totais zerados: ' || (lst->'totais')::text;
  lst := fin_titulos_pagar_lista(L, '{"aba":"hoje","ver_salarios":true}', 50, 0, '2026-06-10');
  assert (lst->'totais'->>'valor_restante')::numeric = 877.77, 'com ver_salarios o total soma tudo';
  lst := fin_titulos_pagar_lista(L, '{"aba":"hoje"}', 50, 0, '2026-06-10');
  lst := fin_titulos_pagar_lista(L, '{"aba":"hoje","ver_salarios":true}', 50, 0, '2026-06-10');
  select i into it from jsonb_array_elements(lst->'itens') i where (i->>'funcionario_id') is not null;
  assert (it->>'valor')::numeric = 777.77, 'com ver_salarios: valor aparece';
  -- busca: observação de funcionário só entra na busca de quem vê salários; documento sempre
  assert (fin_titulos_pagar_lista(L, '{"aba":"abertas","q":"segredo"}', 50, 0, '2026-06-10')->'totais'->>'quantidade')::int = 0, 'busca na observação do funcionário escondida';
  assert (fin_titulos_pagar_lista(L, '{"aba":"abertas","q":"segredo","ver_salarios":true}', 50, 0, '2026-06-10')->'totais'->>'quantidade')::int = 1, 'quem vê salários acha pela observação';
  assert (fin_titulos_pagar_lista(L, '{"aba":"abertas","q":"doc-hoje"}', 50, 0, '2026-06-10')->'totais'->>'quantidade')::int = 1, 'busca por documento';
  assert (fin_titulos_pagar_lista(L, jsonb_build_object('aba', 'abertas', 'q', cod48), 50, 0, '2026-06-10')->'totais'->>'quantidade')::int = 1, 'busca pelo código de barras inteiro';
  -- filtros: banco (e 0 = sem banco), período, fornecedor
  assert (fin_titulos_pagar_lista(L, jsonb_build_object('aba', 'abertas', 'conta_prevista_id', c2), 50, 0, '2026-06-10')->'totais'->>'quantidade')::int = 1, 'filtro por banco';
  perform fin_titulo_pagar_dados_pagamento(L, t3, '{"conta_prevista_id":null}', 'u', 'n');
  assert (fin_titulos_pagar_lista(L, '{"aba":"abertas","conta_prevista_id":0}', 50, 0, '2026-06-10')->'totais'->>'quantidade')::int = 1, 'filtro sem banco';
  assert (fin_titulos_pagar_lista(L, '{"aba":"abertas","venc_de":"2026-06-15"}', 50, 0, '2026-06-10')->'totais'->>'quantidade')::int = 1, 'filtro de período';
  assert (fin_titulos_pagar_lista(L, jsonb_build_object('aba', 'abertas', 'fornecedor_id', forn), 50, 0, '2026-06-10')->'totais'->>'quantidade')::int = 3, 'filtro de fornecedor';
  -- contadores ignoram a aba mas respeitam os outros filtros
  assert (fin_titulos_pagar_lista(L, jsonb_build_object('aba', 'hoje', 'fornecedor_id', forn), 50, 0, '2026-06-10')->'abas'->>'abertas')::int = 3, 'contadores respeitam os filtros';
  perform pg_temp.erro488(format($q$select fin_titulos_pagar_lista(%s, '{"aba":"xyz"}')$q$, L), 'Aba');
  -- paga: vai para a aba pagas
  perform fin_pagamento_registrar(L, t1, jsonb_build_object('conta_id', c1, 'data_pagamento', '2026-06-01'), 'u', 'n', 'pg-l1');
  lst := fin_titulos_pagar_lista(L, '{"aba":"pagas"}', 50, 0, '2026-06-10');
  assert jsonb_array_length(lst->'itens') = 1 and (lst->'itens'->0->>'id')::bigint = t1 and (lst->'abas'->>'pagas')::int = 1, 'aba pagas';
  assert (lst->'itens'->0->>'tem_codigo_barras')::boolean is false and (lst->'itens'->0->>'conta_prevista_nome') = 'Banco A 488', 'nome do banco no item';
  -- aprovação pendente
  perform fin_config_salvar(L, '{"aprovacao_ativa":true,"aprovacao_ate":"50","aprovacao_alto_acima":"5000"}', 'u', 'n');
  r := fin_titulo_pagar_salvar_completo(L, null, jsonb_build_object('fornecedor_id', forn, 'valor', '900', 'data_vencimento', '2026-06-30'), 'u', 'n', 'l5');
  assert (fin_titulos_pagar_lista(L, '{"aba":"a_aprovar"}', 50, 0, '2026-06-10')->'totais'->>'quantidade')::int = 1, 'aba a aprovar';
  perform fin_config_salvar(L, '{"aprovacao_ativa":false}', 'u', 'n');
end $$;

-- ------------------------------------------------------------------------------------ cancelar vale recalcula o salário (pendência do 03)
do $$
declare
  L constant bigint := 19; r jsonb; fid bigint; sal bigint; vale bigint; av bigint; v numeric; rp numeric;
begin
  update fin_funcionarios set ativo = false where loja_id = L;
  r := fin_funcionario_salvar(L, null, '{"nome":"Cancela vale","admissao":"2025-01-01","salario":"3000","dia_salario":"5"}', 'u', 'n');
  fid := (r->>'id')::bigint;
  perform fin_funcionarios_gerar(L, '2026-03-15', 45);
  select id into sal from fin_titulos_pagar where funcionario_id = fid and funcionario_tipo = 'salario' and data_competencia = '2026-03-01';
  assert (select valor from fin_titulos_pagar where id = sal) = 3000, 'salário de março sem vale: 3000';
  r := fin_funcionario_avulso_registrar(L, fid, '{"tipo":"vale_avulso","valor":"200","data_vencimento":"2026-03-12","competencia":"2026-03"}', 'u', 'n', 'cv1');
  vale := (r->>'id')::bigint;
  r := fin_funcionario_avulso_registrar(L, fid, '{"tipo":"emprestimo","valor":"100","data_vencimento":"2026-03-13","competencia":"2026-03"}', 'u', 'n', 'cv2');
  av := (r->>'id')::bigint;
  assert (select valor from fin_titulos_pagar where id = sal) = 2700, 'dois descontos: 2700';

  -- cancelar o vale avulso: o salário aberto sobe
  r := fin_titulo_pagar_cancelar(L, vale, 'lançado errado', 'u', 'n');
  assert (r->>'ok')::boolean and not (r->>'duplicado')::boolean, 'cancelou';
  assert (select valor from fin_titulos_pagar where id = sal) = 2900, 'cancelar vale avulso recalcula o salário aberto: 2900';
  assert exists (select 1 from fin_eventos where entidade_id = sal and tipo = 'salario_recalculado'), 'evento do recálculo';
  -- cancelar de novo: duplicado, não mexe
  r := fin_titulo_pagar_cancelar(L, vale, 'de novo', 'u', 'n');
  assert (r->>'duplicado')::boolean and (select valor from fin_titulos_pagar where id = sal) = 2900, 'cancelar de novo não recalcula';
  -- conta que não desconta (férias) cancelada: não mexe no salário
  r := fin_funcionario_avulso_registrar(L, fid, '{"tipo":"ferias","valor":"800","data_vencimento":"2026-03-14","competencia":"2026-03"}', 'u', 'n', 'cv3');
  perform fin_titulo_pagar_cancelar(L, (r->>'id')::bigint, 'teste', 'u', 'n');
  assert (select valor from fin_titulos_pagar where id = sal) = 2900, 'cancelar férias não mexe no salário';
  -- vale de OUTRA competência cancelado: não mexe neste salário
  r := fin_funcionario_avulso_registrar(L, fid, '{"tipo":"vale_avulso","valor":"50","data_vencimento":"2026-02-20","competencia":"2026-02"}', 'u', 'n', 'cv4');
  perform fin_titulo_pagar_cancelar(L, (r->>'id')::bigint, 'teste', 'u', 'n');
  assert (select valor from fin_titulos_pagar where id = sal) = 2900, 'vale de outra competência não mexe neste salário';

  -- salário já confirmado: nunca muda
  perform fin_titulo_valor_confirmar(L, sal, '2850.00', 'u', 'n');
  perform fin_titulo_pagar_cancelar(L, av, 'cancelar empréstimo', 'u', 'n');
  assert (select valor from fin_titulos_pagar where id = sal) = 2850, 'salário confirmado não é recalculado ao cancelar vale';

  -- vale automático cancelado, salário aberto e a confirmar: sobe
  r := fin_funcionario_salvar(L, null, '{"nome":"Cancela vale auto","admissao":"2025-01-01","salario":"3000","dia_salario":"5","vale_tipo":"valor","vale_valor":"500","vale_dia":"20"}', 'u', 'n');
  fid := (r->>'id')::bigint;
  perform fin_funcionarios_gerar(L, '2026-03-15', 45);
  select id into vale from fin_titulos_pagar where funcionario_id = fid and funcionario_tipo = 'vale' and data_competencia = '2026-03-01';
  select id into sal from fin_titulos_pagar where funcionario_id = fid and funcionario_tipo = 'salario' and data_competencia = '2026-03-01';
  assert (select valor from fin_titulos_pagar where id = sal) = 2500, 'salário já nasce líquido do vale: 2500';
  perform fin_titulo_pagar_cancelar(L, vale, 'sem vale este mês', 'u', 'n');
  assert (select valor from fin_titulos_pagar where id = sal) = 3000, 'cancelar o vale automático devolve o salário a 3000';
  -- o gerador não recria o vale cancelado
  perform fin_funcionarios_gerar(L, '2026-03-15', 45);
  assert (select count(*) from fin_titulos_pagar where funcionario_id = fid and funcionario_tipo = 'vale' and data_competencia = '2026-03-01' and status <> 'cancelado') = 0, 'vale cancelado não volta';

  -- salário pago (estado forçado): cancelar vale não mexe
  r := fin_funcionario_avulso_registrar(L, fid, '{"tipo":"vale_avulso","valor":"100","data_vencimento":"2026-03-12","competencia":"2026-03"}', 'u', 'n', 'cv5');
  assert (select valor from fin_titulos_pagar where id = sal) = 2900, 'novo vale desce o salário: 2900';
  update fin_titulos_pagar set status = 'pago', valor_quitado = valor, data_quitacao = '2026-04-05' where id = sal;
  perform fin_titulo_pagar_cancelar(L, (r->>'id')::bigint, 'teste', 'u', 'n');
  assert (select valor from fin_titulos_pagar where id = sal) = 2900, 'salário pago não é recalculado ao cancelar vale';

  -- cancelar conta comum (sem funcionário) continua igual
  declare f bigint; t bigint; begin
    select id into f from fornecedores where loja_id = L order by id limit 1;
    t := (fin_titulo_pagar_salvar(L, null, jsonb_build_object('fornecedor_id', f, 'valor', '10', 'data_vencimento', '2026-03-10'), 'u', 'n', 'cc1')->>'id')::bigint;
    perform fin_titulo_pagar_cancelar(L, t, 'comum', 'u', 'n');
    assert (select status from fin_titulos_pagar where id = t) = 'cancelado', 'cancelar conta comum';
    perform pg_temp.erro488(format($q$select fin_titulo_pagar_cancelar(%s, %s, 'x')$q$, L, t), 'motivo');
  end;
end $$;

-- ------------------------------------------------------------------------------------------------------- lote de 3 pagamentos (uma por vez, como a ação em lote)
do $$
declare
  L constant bigint := 19; cb bigint; forn bigint; ids bigint[] := '{}'; i int; tid bigint; n_pg int; sal numeric; soma numeric := 0;
begin
  cb := (fin_conta_salvar(L, null, '{"nome":"Banco Lote 488","tipo":"banco","saldo_inicial":"1000","data_saldo_inicial":"2026-01-01"}', 'u', 'n')->>'id')::bigint;
  insert into fornecedores (loja_id, razao_social, origem) values (L, 'Fornecedor Lote 488', 'local') returning id into forn;
  for i in 1..3 loop
    tid := (fin_titulo_pagar_salvar_completo(L, null, jsonb_build_object('fornecedor_id', forn, 'valor', (100*i)::text, 'data_vencimento', '2026-06-20'), 'u', 'n', 'lote-' || i)->>'id')::bigint;
    ids := ids || tid; soma := soma + 100*i;
  end loop;
  -- chave do lote: <lote>:<id>; repetir o lote não paga de novo
  for i in 1..2 loop
    foreach tid in array ids loop
      perform fin_pagamento_registrar(L, tid, jsonb_build_object('conta_id', cb, 'data_pagamento', '2026-06-10', 'forma', 'Pix'), 'u', 'n', 'lote-x:' || tid);
    end loop;
  end loop;
  select count(*) into n_pg from fin_pagamentos where titulo_id = any(ids) and estornado_em is null;
  assert n_pg = 3, 'o lote grava 3 pagamentos normais (e repetir não duplica): ' || n_pg;
  assert (select count(*) from fin_titulos_pagar where id = any(ids) and status = 'pago') = 3, 'as 3 contas ficam pagas';
  assert (select count(*) from fin_lancamentos where conta_id = cb and tipo = 'saida' and origem_tipo = 'pagamento') = 3, 'extrato: 3 saídas';
  assert (select sum(valor) from fin_lancamentos where conta_id = cb and tipo = 'saida') = soma, 'extrato: soma das saídas bate com as contas';
  sal := (select saldo_inicial from fin_contas_correntes where id = cb) + (select coalesce(sum(case when tipo = 'entrada' then valor else -valor end), 0) from fin_lancamentos where conta_id = cb);
  assert sal = 1000 - soma, 'saldo da conta = saldo inicial - pagamentos: ' || sal;
end $$;

-- ------------------------------------------------------------------------------------------------------- grants e loja
do $$ begin
  assert not has_function_privilege('anon', 'fin_titulos_pagar_lista(bigint,jsonb,int,int,date)', 'execute'), 'anon sem acesso à lista';
  assert not has_function_privilege('authenticated', 'fin_titulo_pagar_salvar_completo(bigint,bigint,jsonb,text,text,text)', 'execute'), 'authenticated sem acesso';
  assert has_function_privilege('service_role', 'fin_titulo_pagar_dados_pagamento(bigint,bigint,jsonb,text,text)', 'execute'), 'service_role executa';
  assert has_function_privilege('service_role', 'fin_titulo_pagar_cancelar(bigint,bigint,text,text,text)', 'execute'), 'cancelar segue com service_role';
  assert (select count(*) from pg_proc where proname = 'fin_titulo_pagar_salvar') = 1, 'fin_titulo_pagar_salvar: um overload, assinatura intacta';
  assert (select count(*) from pg_proc where proname = 'fin_titulo_pagar_cancelar') = 1, 'cancelar: um overload';
  raise notice '488 FIN TITULO BANCO FORMA OK';
end $$;

rollback;
