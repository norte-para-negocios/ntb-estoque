-- Teste da migration 487 (Novo Finanças, ticket 03: geração de vale, salário líquido e 13º + lançamentos avulsos).
-- Roda numa CÓPIA LOCAL (nunca em produção), TUDO dentro de BEGIN … ROLLBACK. Use scripts/testes-sql/487_rodar.sh: ele aplica a 486 e a 487
-- e antepõe a este arquivo o `\set casos '<json>'` com lib/financeiro/funcionarios-gerar-casos.json, os MESMOS casos do teste puro
-- (lib/financeiro/funcionarios-gerar-puro.test.ts): a geração SQL tem que dar exatamente o que a regra pura dá.
-- Espera: NOTICE "487 FIN FUNCIONARIOS GERAR OK".
begin;
\o /dev/null
select set_config('t487.casos', :'casos', true);
\o

insert into lojas (id, cnpj, nome, modo_estoque, is_test) overriding system value values (19, '99486000000119', 'ZZ LAB 487', 'proprio', true)
  on conflict (id) do nothing;
insert into lojas (id, cnpj, nome, modo_estoque) overriding system value values (2, '99486000000202', 'LOJA OMIE 487', 'omie')
  on conflict (id) do nothing;

create function pg_temp.erro487(sql text, padrao text) returns void language plpgsql as $$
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

-- ------------------------------------------------------------------------------------------- os casos do teste puro
do $$
declare
  L constant bigint := 19; c jsonb; i int := 0; r jsonb; fid bigint; k text; v text; j int; atual jsonb; n1 int; n2 int; ev int;
begin
  for c in select x from jsonb_array_elements(current_setting('t487.casos')::jsonb->'casos') x loop
    i := i + 1;
    update fin_funcionarios set ativo = false where loja_id = L;          -- isola: só o funcionário deste caso gera
    r := fin_funcionario_salvar(L, null, jsonb_build_object('nome', 'Caso ' || i, 'admissao', c#>>'{func,admissao}', 'demissao', c#>>'{func,demissao}',
          'ativo', (c#>>'{func,ativo}')::boolean, 'salario', c#>>'{func,salario}', 'dia_salario', c#>>'{func,diaSalario}',
          'vale_tipo', c#>>'{func,valeTipo}', 'vale_valor', c#>>'{func,valeValor}', 'vale_dia', c#>>'{func,valeDia}'), 'u', 'n');
    fid := (r->>'id')::bigint;
    j := 0;
    for k in select jsonb_object_keys(c->'avulsos') loop
      for v in select jsonb_array_elements_text(c->'avulsos'->k) loop
        j := j + 1;
        perform fin_funcionario_avulso_registrar(L, fid, jsonb_build_object('tipo', 'vale_avulso', 'valor', v, 'data_vencimento', k || '-15',
          'competencia', k), 'u', 'n', 'caso' || i || '-' || j);
      end loop;
    end loop;

    r := fin_funcionarios_gerar(L, (c->>'hoje')::date, (c->>'dias')::int);
    assert (r->'lojas'->0->>'falhas')::int = 0, 'caso ' || i || ' (' || (c->>'nome') || '): falhas na geração: ' || r::text;
    select coalesce(jsonb_agg(jsonb_build_object('tipo', t.funcionario_tipo, 'competencia', to_char(t.data_competencia, 'YYYY-MM'),
        'vencimento', t.data_vencimento, 'valor', t.valor::text)
      order by t.data_vencimento, case t.funcionario_tipo when 'vale' then 0 when 'salario' then 1 when 'decimo1' then 2 else 3 end), '[]'::jsonb)
      into atual from fin_titulos_pagar t where t.loja_id = L and t.funcionario_id = fid and t.funcionario_tipo in ('vale', 'salario', 'decimo1', 'decimo2');
    assert atual = c->'esperado', 'caso ' || i || ' (' || (c->>'nome') || E'): SQL diferente do puro.\nSQL:      ' || atual::text || E'\nesperado: ' || (c->'esperado')::text;

    -- contas geradas: funcionário, origem, a confirmar só salário e 13º, categoria certa, fornecedor do funcionário
    assert not exists (select 1 from fin_titulos_pagar t where t.funcionario_id = fid and t.funcionario_tipo in ('vale', 'salario', 'decimo1', 'decimo2')
      and (t.origem_tipo <> 'funcionario' or t.fornecedor_id <> (select fornecedor_id from fin_funcionarios where id = fid)
           or t.valor_a_confirmar <> (t.funcionario_tipo <> 'vale') or t.desconta_salario <> (t.funcionario_tipo = 'vale')
           or t.chave_idempotencia <> 'funcionario:' || fid || ':' || t.funcionario_tipo || ':' || to_char(t.data_competencia, 'YYYY-MM')
           or t.categoria_id is distinct from fin_func_categoria(L, case t.funcionario_tipo when 'vale' then 'pessoal_adiantamento'
                when 'salario' then 'pessoal_salarios' else 'pessoal_13o' end))), 'caso ' || i || ': campos das contas geradas';

    -- segunda rodada: nada novo, nada duplicado
    select count(*) into n1 from fin_titulos_pagar where loja_id = L and funcionario_id = fid;
    r := fin_funcionarios_gerar(L, (c->>'hoje')::date, (c->>'dias')::int);
    select count(*) into n2 from fin_titulos_pagar where loja_id = L and funcionario_id = fid;
    assert n1 = n2 and (r->'lojas'->0->>'gerados')::int = 0 and (r->'lojas'->0->>'falhas')::int = 0, 'caso ' || i || ': segunda rodada não duplica';
    assert (select count(*) from (select 1 from fin_funcionarios_lancamentos where funcionario_id = fid and competencia is not null
      group by tipo, competencia having count(*) > 1) d) = 0, 'caso ' || i || ': um lançamento por tipo e competência';
  end loop;
  assert i = jsonb_array_length(current_setting('t487.casos')::jsonb->'casos') and i >= 10, 'rodou todos os casos';
end $$;

-- --------------------------------------------------------------------------------------------- recalcular o salário aberto
do $$
declare
  L constant bigint := 19; r jsonb; fid bigint; sal bigint; v numeric; n int; x record;
begin
  update fin_funcionarios set ativo = false where loja_id = L;
  r := fin_funcionario_salvar(L, null, '{"nome":"Recalc","admissao":"2025-01-01","salario":"3000","dia_salario":"5"}', 'u', 'n');
  fid := (r->>'id')::bigint;
  r := fin_funcionarios_gerar(L, '2026-03-15', 45);
  select id, valor into sal, v from fin_titulos_pagar where funcionario_id = fid and funcionario_tipo = 'salario';
  assert v = 3000 and (select valor_a_confirmar from fin_titulos_pagar where id = sal), 'salário gerado sem vale: 3000, a confirmar';

  -- vale avulso da mesma competência (desconta): o salário aberto desce
  r := fin_funcionario_avulso_registrar(L, fid, '{"tipo":"vale_avulso","valor":"200","data_vencimento":"2026-03-12","competencia":"2026-03"}', 'u', 'n', 'rc1');
  assert (r->>'recalculados')::int = 1 and (select valor from fin_titulos_pagar where id = sal) = 2800, 'vale avulso recalcula o salário aberto: 2800';
  -- reenviar a mesma chave: não duplica, não recalcula
  r := fin_funcionario_avulso_registrar(L, fid, '{"tipo":"vale_avulso","valor":"200","data_vencimento":"2026-03-12","competencia":"2026-03"}', 'u', 'n', 'rc1');
  assert (r->>'duplicado')::boolean and (select count(*) from fin_titulos_pagar where funcionario_id = fid and funcionario_tipo = 'vale_avulso') = 1, 'mesma chave não duplica';
  -- empréstimo desconta; férias e outra competência não
  perform fin_funcionario_avulso_registrar(L, fid, '{"tipo":"emprestimo","valor":"100","data_vencimento":"2026-03-20"}', 'u', 'n', 'rc2');
  assert (select valor from fin_titulos_pagar where id = sal) = 2700, 'empréstimo também desconta: 2700';
  r := fin_funcionario_avulso_registrar(L, fid, '{"tipo":"ferias","valor":"900","data_vencimento":"2026-03-20"}', 'u', 'n', 'rc3');
  assert (r->>'recalculados')::int = 0 and (select valor from fin_titulos_pagar where id = sal) = 2700, 'férias não desconta';
  r := fin_funcionario_avulso_registrar(L, fid, '{"tipo":"vale_avulso","valor":"50","data_vencimento":"2026-02-20"}', 'u', 'n', 'rc4');
  assert (select valor from fin_titulos_pagar where id = sal) = 2700, 'vale de outra competência não mexe neste salário';
  assert exists (select 1 from fin_eventos where entidade = 'titulo_pagar' and entidade_id = sal and tipo = 'salario_recalculado'), 'evento do recálculo';

  -- confirmado: não muda mais
  perform fin_titulo_valor_confirmar(L, sal, '2650.00', 'u', 'n');
  r := fin_funcionario_avulso_registrar(L, fid, '{"tipo":"vale_avulso","valor":"10","data_vencimento":"2026-03-25"}', 'u', 'n', 'rc5');
  assert (r->>'recalculados')::int = 0 and (select valor from fin_titulos_pagar where id = sal) = 2650, 'salário confirmado nunca é recalculado';
  -- paga: não muda (força o estado pago só para o teste)
  update fin_titulos_pagar set valor_a_confirmar = true where id = sal;
  update fin_titulos_pagar set status = 'pago', valor_quitado = valor, data_quitacao = '2026-04-05' where id = sal;
  r := fin_funcionario_avulso_registrar(L, fid, '{"tipo":"vale_avulso","valor":"10","data_vencimento":"2026-03-26"}', 'u', 'n', 'rc6');
  assert (r->>'recalculados')::int = 0 and (select valor from fin_titulos_pagar where id = sal) = 2650, 'salário pago nunca é recalculado';

  -- cancelado: não muda e a geração não recria
  update fin_titulos_pagar set status = 'aberto', valor_quitado = 0, data_quitacao = null where id = sal;
  perform fin_titulo_pagar_cancelar(L, sal, 'teste', 'u', 'n');
  r := fin_funcionario_avulso_registrar(L, fid, '{"tipo":"vale_avulso","valor":"10","data_vencimento":"2026-03-27"}', 'u', 'n', 'rc7');
  assert (r->>'recalculados')::int = 0, 'salário cancelado não é recalculado';
  r := fin_funcionarios_gerar(L, '2026-03-15', 45);
  assert (select count(*) from fin_titulos_pagar where funcionario_id = fid and funcionario_tipo = 'salario') = 1, 'conta cancelada não volta';
end $$;

-- ---------------------------------------------- vale configurado depois do salário já gerado: o gerador desce o salário aberto
do $$
declare
  L constant bigint := 19; r jsonb; fid bigint; sal bigint;
begin
  update fin_funcionarios set ativo = false where loja_id = L;
  r := fin_funcionario_salvar(L, null, '{"nome":"Vale depois","admissao":"2025-01-01","salario":"3000","dia_salario":"5"}', 'u', 'n');
  fid := (r->>'id')::bigint;
  perform fin_funcionarios_gerar(L, '2026-02-25', 45);                      -- até 11/04: o salário de março (05/04) já nasce, o vale de 20/03 ainda não existe
  select id into sal from fin_titulos_pagar where funcionario_id = fid and funcionario_tipo = 'salario' and data_competencia = '2026-03-01';
  assert (select valor from fin_titulos_pagar where id = sal) = 3000, 'salário de março nasceu inteiro';
  perform fin_funcionario_salvar(L, fid, '{"vale_tipo":"valor","vale_valor":"500","vale_dia":"20"}', 'u', 'n');
  r := fin_funcionarios_gerar(L, '2026-03-01', 45);
  assert (select valor from fin_titulos_pagar where id = sal) = 2500, 'vale novo desce o salário aberto da competência: 2500';
  assert (r->'lojas'->0->>'recalculados')::int >= 1, 'recalculados informado';
end $$;

-- ------------------------------------------------- vale configurado SEM conta (venc. já passado ao gerar): desconta, avisa, e não em dobro
do $$
declare
  L constant bigint := 19; r jsonb; fid bigint; sal bigint; sal2 bigint; vl bigint; t record;
begin
  update fin_funcionarios set ativo = false where loja_id = L;
  -- cadastro em 22/01: o vale de 20/01 nunca teve conta; o salário de janeiro (vence 05/02) desconta os 40% mesmo assim
  r := fin_funcionario_salvar(L, null, '{"nome":"Implicito","admissao":"2026-01-05","salario":"2000","vale_tipo":"percentual","vale_valor":"40","vale_dia":"20"}', 'u', 'n');
  fid := (r->>'id')::bigint;
  perform fin_funcionarios_gerar(L, '2026-01-22', 45);
  select * into t from fin_titulos_pagar where funcionario_id = fid and funcionario_tipo = 'salario' and data_competencia = '2026-01-01';
  sal := t.id;
  assert t.valor = 1200 and t.vale_implicito = 800 and t.valor_a_confirmar, 'salário de janeiro 60% (vale configurado descontado): 1200';
  assert t.observacao like '%vale de 01/2026 descontado sem conta lançada (confira)%', 'observação avisa do vale sem conta: ' || coalesce(t.observacao, '');
  assert not exists (select 1 from fin_titulos_pagar where funcionario_id = fid and funcionario_tipo = 'vale' and data_competencia = '2026-01-01'), 'nenhuma conta de vale de janeiro nasceu';
  select * into t from fin_titulos_pagar where funcionario_id = fid and funcionario_tipo = 'salario' and data_competencia = '2026-02-01';
  assert t.valor = 1200 and t.vale_implicito = 0 and t.observacao not like '%sem conta lançada%', 'fevereiro: vale existe (gerado em 20/02), desconto uma vez só';
  -- segunda rodada não muda nada
  r := fin_funcionarios_gerar(L, '2026-01-22', 45);
  assert (r->'lojas'->0->>'gerados')::int = 0 and (select valor from fin_titulos_pagar where id = sal) = 1200, 'segunda rodada não mexe';
  -- avulso que desconta recalcula e mantém o vale sem conta descontado (nunca volta a 2000 − 100)
  r := fin_funcionario_avulso_registrar(L, fid, '{"tipo":"vale_avulso","valor":"100","data_vencimento":"2026-01-25","competencia":"2026-01"}', 'u', 'n', 'imp1');
  assert (r->>'recalculados')::int = 1 and (select valor from fin_titulos_pagar where id = sal) = 1100, 'recálculo mantém o desconto do vale sem conta: 2000 − 800 − 100';

  -- vale CANCELADO não desconta: havia conta de vale na competência (cancelada), então o configurado não é descontado de novo
  r := fin_funcionario_salvar(L, null, '{"nome":"Vale cancelado","admissao":"2026-01-05","salario":"2000","vale_tipo":"percentual","vale_valor":"40","vale_dia":"20"}', 'u', 'n');
  fid := (r->>'id')::bigint;
  perform fin_funcionarios_gerar(L, '2026-01-10', 15);                      -- só o vale de 20/01 cabe na janela
  select id into vl from fin_titulos_pagar where funcionario_id = fid and funcionario_tipo = 'vale' and data_competencia = '2026-01-01';
  assert vl is not null and (select valor from fin_titulos_pagar where id = vl) = 800, 'vale de janeiro nasceu';
  assert not exists (select 1 from fin_titulos_pagar where funcionario_id = fid and funcionario_tipo = 'salario'), 'salário ainda fora da janela';
  perform fin_titulo_pagar_cancelar(L, vl, 'teste', 'u', 'n');
  perform fin_funcionarios_gerar(L, '2026-01-22', 45);
  select * into t from fin_titulos_pagar where funcionario_id = fid and funcionario_tipo = 'salario' and data_competencia = '2026-01-01';
  assert t.valor = 2000 and t.vale_implicito = 0 and t.observacao not like '%sem conta lançada%', 'vale cancelado: salário de janeiro inteiro (2000), sem desconto do configurado';

  -- funcionário admitido DEPOIS do dia do vale: não estava apto naquela data, não desconta
  r := fin_funcionario_salvar(L, null, '{"nome":"Admitido tarde","admissao":"2026-01-21","salario":"2000","vale_tipo":"percentual","vale_valor":"40","vale_dia":"20"}', 'u', 'n');
  fid := (r->>'id')::bigint;
  perform fin_funcionarios_gerar(L, '2026-01-22', 45);
  select * into t from fin_titulos_pagar where funcionario_id = fid and funcionario_tipo = 'salario' and data_competencia = '2026-01-01';
  assert t.valor = 2000 and t.vale_implicito = 0, 'admitido depois do vale: nada a descontar';
end $$;

-- ------------------------------------------------------------ mudar salário ou vale no cadastro recalcula o salário aberto
do $$
declare
  L constant bigint := 19; r jsonb; fid bigint; sal bigint;
begin
  update fin_funcionarios set ativo = false where loja_id = L;
  r := fin_funcionario_salvar(L, null, '{"nome":"Muda salario","admissao":"2025-01-01","salario":"3000","dia_salario":"5"}', 'u', 'n');
  fid := (r->>'id')::bigint;
  perform fin_funcionarios_gerar(L, '2026-03-15', 45);
  select id into sal from fin_titulos_pagar where funcionario_id = fid and funcionario_tipo = 'salario' and data_competencia = '2026-03-01';
  assert (select valor from fin_titulos_pagar where id = sal) = 3000, 'salário de março nasceu: 3000';
  perform fin_funcionario_salvar(L, fid, '{"salario":"3500"}', 'u', 'n');
  assert (select valor from fin_titulos_pagar where id = sal) = 3500, 'salário mudou no cadastro: a conta aberta recalcula (3500)';
  assert exists (select 1 from fin_eventos where entidade = 'titulo_pagar' and entidade_id = sal and tipo = 'salario_recalculado'), 'evento do recálculo';
  perform fin_funcionario_avulso_registrar(L, fid, '{"tipo":"vale_avulso","valor":"200","data_vencimento":"2026-03-12","competencia":"2026-03"}', 'u', 'n', 'ms1');
  perform fin_funcionario_salvar(L, fid, '{"salario":"3600"}', 'u', 'n');
  assert (select valor from fin_titulos_pagar where id = sal) = 3400, 'recálculo desconta o vale avulso existente: 3600 − 200';
  -- campo que não é salário nem vale não recalcula
  perform fin_funcionario_salvar(L, fid, '{"cargo_texto":"Chef"}', 'u', 'n');
  assert (select valor from fin_titulos_pagar where id = sal) = 3400, 'outro campo não mexe';
  -- vale mudou (tipo/valor): chama o recálculo (sem efeito no valor se não há vale de cadastro lançado, mas sem erro)
  perform fin_funcionario_salvar(L, fid, '{"vale_tipo":"valor","vale_valor":"500"}', 'u', 'n');
  assert (select valor from fin_titulos_pagar where id = sal) = 3400, 'vale novo no cadastro não reescreve conta sem vale lançado';
  -- confirmado: nunca muda
  perform fin_titulo_valor_confirmar(L, sal, '3300.00', 'u', 'n');
  perform fin_funcionario_salvar(L, fid, '{"salario":"4000"}', 'u', 'n');
  assert (select valor from fin_titulos_pagar where id = sal) = 3300, 'salário confirmado nunca é recalculado pelo cadastro';
end $$;

-- ------------------------------------------------------------------------------------------- falha não para os outros
do $$
declare
  L constant bigint := 19; r jsonb; f1 bigint; f2 bigint; forn1 bigint;
begin
  update fin_funcionarios set ativo = false where loja_id = L;
  r := fin_funcionario_salvar(L, null, '{"nome":"Falha Um","admissao":"2025-01-01","salario":"1000","vale_tipo":"valor","vale_valor":"100"}', 'u', 'n');
  f1 := (r->>'id')::bigint; forn1 := (r->>'fornecedor_id')::bigint;
  r := fin_funcionario_salvar(L, null, '{"nome":"Falha Dois","admissao":"2025-01-01","salario":"1000","vale_tipo":"valor","vale_valor":"100"}', 'u', 'n');
  f2 := (r->>'id')::bigint;
  update fornecedores set inativo = true where id = forn1;
  r := fin_funcionarios_gerar(L, '2026-03-15', 45);
  assert (r->'lojas'->0->>'falhas')::int > 0, 'conta a falha';
  assert not exists (select 1 from fin_titulos_pagar where funcionario_id = f1), 'o funcionário com fornecedor inativo não gerou';
  assert exists (select 1 from fin_titulos_pagar where funcionario_id = f2 and funcionario_tipo = 'vale'), 'o outro funcionário gerou normalmente';
  assert exists (select 1 from fin_eventos where entidade = 'funcionario' and entidade_id = f1 and tipo = 'geracao_falha'), 'evento geracao_falha';
  update fornecedores set inativo = false where id = forn1;
  r := fin_funcionarios_gerar(L, '2026-03-15', 45);
  assert (r->'lojas'->0->>'falhas')::int = 0 and exists (select 1 from fin_titulos_pagar where funcionario_id = f1 and funcionario_tipo = 'vale'), 'recuperou';
  assert exists (select 1 from fin_eventos where entidade = 'funcionario' and entidade_id = f1 and tipo = 'geracao_ok'), 'evento geracao_ok';
end $$;

-- -------------------------------------------------------------------------------------------------------------- avulsos
do $$
declare
  L constant bigint := 19; r jsonb; fid bigint; t record; ok text[] := array['vale_avulso','emprestimo','ferias','rescisao','gratificacao','vale_transporte','alimentacao'];
  cat text[] := array['pessoal_adiantamento','pessoal_emprestimo','pessoal_ferias','pessoal_rescisoes','pessoal_gratificacao','pessoal_vale_transporte','pessoal_alimentacao'];
  i int;
begin
  update fin_funcionarios set ativo = false where loja_id = L;
  r := fin_funcionario_salvar(L, null, '{"nome":"Avulsos","admissao":"2025-01-01","salario":"2000"}', 'u', 'n');
  fid := (r->>'id')::bigint;
  for i in 1..7 loop
    r := fin_funcionario_avulso_registrar(L, fid, jsonb_build_object('tipo', ok[i], 'valor', '123.45', 'data_vencimento', '2026-05-10', 'observacao', 'obs ' || i),
      'u', 'n', 'av' || i);
    select * into t from fin_titulos_pagar where id = (r->>'id')::bigint;
    assert t.funcionario_id = fid and t.funcionario_tipo = ok[i] and t.origem_tipo = 'funcionario' and t.valor = 123.45 and not t.valor_a_confirmar
      and t.categoria_id = fin_func_categoria(L, cat[i]) and t.data_vencimento = '2026-05-10' and t.data_competencia = '2026-05-01'
      and t.desconta_salario = (ok[i] in ('vale_avulso', 'emprestimo')) and t.fornecedor_id = (select fornecedor_id from fin_funcionarios where id = fid),
      'avulso ' || ok[i] || ': campos';
  end loop;
  -- funcionário desligado ainda recebe rescisão
  perform fin_funcionario_salvar(L, fid, '{"demissao":"2026-05-01"}', 'u', 'n');
  r := fin_funcionario_avulso_registrar(L, fid, '{"tipo":"rescisao","valor":"500","data_vencimento":"2026-05-15"}', 'u', 'n', 'av-resc');
  assert (r->>'ok')::boolean and not (r->>'duplicado')::boolean, 'rescisão depois da demissão';
  -- validações
  perform pg_temp.erro487(format($q$select fin_funcionario_avulso_registrar(%s, %s, '{"tipo":"ferias","valor":"10","data_vencimento":"2026-05-10","desconta_salario":true}', 'u', 'n', 'x1')$q$, L, fid), 'descontam');
  perform pg_temp.erro487(format($q$select fin_funcionario_avulso_registrar(%s, %s, '{"tipo":"foto","valor":"10","data_vencimento":"2026-05-10"}', 'u', 'n', 'x2')$q$, L, fid), 'Tipo');
  perform pg_temp.erro487(format($q$select fin_funcionario_avulso_registrar(%s, %s, '{"tipo":"ferias","valor":"0","data_vencimento":"2026-05-10"}', 'u', 'n', 'x3')$q$, L, fid), 'valor');
  perform pg_temp.erro487(format($q$select fin_funcionario_avulso_registrar(%s, %s, '{"tipo":"ferias","valor":"10"}', 'u', 'n', 'x4')$q$, L, fid), 'vencimento');
  perform pg_temp.erro487(format($q$select fin_funcionario_avulso_registrar(%s, %s, '{"tipo":"ferias","valor":"10","data_vencimento":"2026-05-10"}', 'u', 'n', null)$q$, L, fid), 'Chave');
  perform pg_temp.erro487(format($q$select fin_funcionario_avulso_registrar(%s, 999999999, '{"tipo":"ferias","valor":"10","data_vencimento":"2026-05-10"}', 'u', 'n', 'x5')$q$, L), 'não encontrado');
  perform pg_temp.erro487(format($q$select fin_funcionario_avulso_registrar(2, %s, '{"tipo":"ferias","valor":"10","data_vencimento":"2026-05-10"}', 'u', 'n', 'x6')$q$, fid), 'estoque próprio');
end $$;

-- ----------------------------------------------------------------------------------------------------- loja 4 e loja Omie
do $$ begin
  perform pg_temp.erro487($q$select fin_funcionarios_gerar(4)$q$, 'Loja 4');
  perform pg_temp.erro487($q$select fin_funcionarios_gerar(2)$q$, 'estoque próprio');
  perform pg_temp.erro487($q$select fin_funcionarios_gerar(19, '2026-03-15', 0)$q$, 'Dias');
  -- sem p_loja: só lojas próprias ativas (nunca a 4); a loja Omie não aparece
  assert not exists (select 1 from jsonb_array_elements(fin_funcionarios_gerar(null, '2026-03-15', 5)->'lojas') x where (x->>'loja_id')::bigint in (2, 4)), 'lojas 2 e 4 fora';
  -- permissões e grants
  assert not has_function_privilege('anon', 'fin_funcionarios_gerar(bigint,date,int)', 'execute')
     and not has_function_privilege('authenticated', 'fin_funcionario_avulso_registrar(bigint,bigint,jsonb,text,text,text)', 'execute')
     and has_function_privilege('service_role', 'fin_funcionarios_gerar(bigint,date,int)', 'execute'), 'só service_role executa';
  assert not has_table_privilege('authenticated', 'fin_funcionarios_lancamentos', 'select'), 'tabela de lançamentos fechada';
end $$;

do $$ begin raise notice '487 FIN FUNCIONARIOS GERAR OK'; end $$;
rollback;
