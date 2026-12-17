-- Teste da migration 486 (Novo Finanças, ticket 02: funcionários, permissões, categorias de pessoal, origem 'funcionario').
-- Roda numa CÓPIA LOCAL (nunca em produção), TUDO dentro de BEGIN … ROLLBACK. Pressupõe a 486 já aplicada na cópia (scripts/testes-sql/486_rodar.sh faz isso).
-- Usa a loja 19 (estoque próprio) e a 2 (Omie); se a cópia não tiver essas lojas (schema sem dados), cria as duas só dentro da transação.
-- Espera: NOTICE "486 FIN FUNCIONARIOS OK".
begin;

insert into lojas (id, cnpj, nome, modo_estoque, is_test) overriding system value values (19, '99486000000119', 'ZZ LAB 486', 'proprio', true)
  on conflict (id) do nothing;
insert into lojas (id, cnpj, nome, modo_estoque) overriding system value values (2, '99486000000202', 'LOJA OMIE 486', 'omie')
  on conflict (id) do nothing;

create function pg_temp.erro486(sql text, padrao text) returns void language plpgsql as $$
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
  L constant bigint := 19; r jsonb; f1 bigint; f2 bigint; forn_ex bigint; forn1 bigint; x record; n int; ev jsonb; v_def text;
begin
  -- ---------------------------------------------------------------------------------------------- CPF
  assert fin_cpf_valido('529.982.247-25'), 'CPF válido com máscara';
  assert fin_cpf_valido('11144477735'), 'CPF válido sem máscara';
  assert not fin_cpf_valido('11111111111'), 'CPF repetido';
  assert not fin_cpf_valido('12345678900'), 'dígito errado';
  assert not fin_cpf_valido('123'), 'curto';
  assert not fin_cpf_valido(null), 'nulo';

  -- ------------------------------------------------------------------------------------- cadastrar (cria fornecedor PF)
  r := fin_funcionario_salvar(L, null, jsonb_build_object('nome', '  Maria da Silva ', 'cpf', '529.982.247-25', 'cargo_texto', 'Cozinheira',
        'admissao', '2026-03-10', 'salario', '2100.50', 'vale_tipo', 'percentual', 'vale_valor', '40', 'pix_tipo', 'cpf', 'pix_chave', '52998224725'),
        'u1', 'Autor 486');
  f1 := (r->>'id')::bigint; forn1 := (r->>'fornecedor_id')::bigint;
  assert (r->>'criado')::boolean and (r->>'fornecedor_criado')::boolean, 'cria funcionário e fornecedor';
  assert not (r ? 'salario'), 'retorno sem salário';
  select * into x from fin_funcionarios where id = f1;
  assert x.nome = 'Maria da Silva' and x.cpf = '52998224725' and x.salario = 2100.50 and x.dia_salario = 5 and x.vale_dia = 20
    and x.vale_tipo = 'percentual' and x.vale_valor = 40 and x.ativo and x.loja_id = L, 'campos e padrões (salário dia 5, vale dia 20)';
  select * into x from fornecedores where id = forn1;
  assert x.pessoa_fisica and x.cnpj_cpf = '52998224725' and x.razao_social = 'Maria da Silva' and x.loja_id = L, 'fornecedor pessoa física com CPF';

  -- ------------------------------------------------- reaproveita fornecedor existente do mesmo CPF (que ainda não é funcionário)
  insert into fornecedores (loja_id, razao_social, cnpj_cpf, pessoa_fisica) values (L, 'JOAO DE TAL', '111.444.777-35', true) returning id into forn_ex;
  r := fin_funcionario_salvar(L, null, jsonb_build_object('nome', 'João de Tal', 'cpf', '11144477735', 'salario', '1800', 'vale_tipo', 'valor', 'vale_valor', '500'), 'u1', 'Autor 486');
  f2 := (r->>'id')::bigint;
  assert (r->>'fornecedor_id')::bigint = forn_ex and not (r->>'fornecedor_criado')::boolean, 'reaproveita o fornecedor do mesmo CPF';
  select * into x from fin_funcionarios where id = f2;
  assert x.vale_tipo = 'valor' and x.vale_valor = 500, 'vale fixo';

  -- ----------------------------------------------------------------------------------------------- validações
  perform pg_temp.erro486(format($q$select fin_funcionario_salvar(%s, null, '{"nome":"Fulano","cpf":"12345678900"}', 'u', 'n')$q$, L), 'CPF inválido');
  perform pg_temp.erro486(format($q$select fin_funcionario_salvar(%s, null, '{"nome":"Outra","cpf":"529.982.247-25"}', 'u', 'n')$q$, L), 'mesmo CPF|esse CPF');
  perform pg_temp.erro486(format($q$select fin_funcionario_salvar(%s, null, '{"nome":"A"}', 'u', 'n')$q$, L), 'nome');
  perform pg_temp.erro486(format($q$select fin_funcionario_salvar(%s, null, '{"nome":"Fulano Ok","dia_salario":"32"}', 'u', 'n')$q$, L), 'dia do salário');
  perform pg_temp.erro486(format($q$select fin_funcionario_salvar(%s, null, '{"nome":"Fulano Ok","vale_dia":"0"}', 'u', 'n')$q$, L), 'dia do vale');
  perform pg_temp.erro486(format($q$select fin_funcionario_salvar(%s, null, '{"nome":"Fulano Ok","vale_tipo":"percentual","vale_valor":"150"}', 'u', 'n')$q$, L), 'percentual');
  perform pg_temp.erro486(format($q$select fin_funcionario_salvar(%s, null, '{"nome":"Fulano Ok","vale_tipo":"valor","vale_valor":"0"}', 'u', 'n')$q$, L), 'valor do vale');
  perform pg_temp.erro486(format($q$select fin_funcionario_salvar(%s, null, '{"nome":"Fulano Ok","vale_tipo":"quinzena"}', 'u', 'n')$q$, L), 'tipo de vale');
  perform pg_temp.erro486(format($q$select fin_funcionario_salvar(%s, null, '{"nome":"Fulano Ok","salario":"-5"}', 'u', 'n')$q$, L), 'negativo|inválido');
  perform pg_temp.erro486(format($q$select fin_funcionario_salvar(%s, null, '{"nome":"Fulano Ok","salario":"abc"}', 'u', 'n')$q$, L), 'inválido');
  perform pg_temp.erro486(format($q$select fin_funcionario_salvar(%s, null, '{"nome":"Fulano Ok","pix_tipo":"foto"}', 'u', 'n')$q$, L), 'Pix');
  perform pg_temp.erro486(format($q$select fin_funcionario_salvar(%s, null, '{"nome":"Fulano Ok","admissao":"2026-05-01","demissao":"2026-04-01"}', 'u', 'n')$q$, L), 'demissão');
  perform pg_temp.erro486(format($q$select fin_funcionario_salvar(%s, null, jsonb_build_object('nome','Fulano Ok','fornecedor_id',%s), 'u', 'n')$q$, L, forn1), 'outro funcionário');
  perform pg_temp.erro486(format($q$select fin_funcionario_salvar(%s, 999999999, '{"nome":"Fulano Ok"}', 'u', 'n')$q$, L), 'não encontrado');
  -- loja que não é de estoque próprio, e funcionário de outra loja
  perform pg_temp.erro486($q$select fin_funcionario_salvar(2, null, '{"nome":"Fulano Ok"}', 'u', 'n')$q$, 'estoque próprio');
  perform pg_temp.erro486($q$select fin_categorias_pessoal_semear(2)$q$, 'estoque próprio');
  -- fornecedor de outra loja
  insert into fornecedores (loja_id, razao_social) values (2, 'FORN OUTRA LOJA') returning id into n;
  perform pg_temp.erro486(format($q$select fin_funcionario_salvar(%s, null, jsonb_build_object('nome','Fulano Ok','fornecedor_id',%s), 'u', 'n')$q$, L, n), 'não é desta loja');
  -- vale 'nenhum' zera o valor
  r := fin_funcionario_salvar(L, null, '{"nome":"Sem Vale","vale_tipo":"nenhum","vale_valor":"300"}', 'u', 'n');
  select * into x from fin_funcionarios where id = (r->>'id')::bigint;
  assert x.vale_valor = 0 and x.vale_tipo = 'nenhum' and x.salario = 0 and x.cpf is null, 'vale nenhum zera o valor; CPF e salário opcionais';

  -- ----------------------------------------------------------------- atualização parcial: salário não some e não vai pro histórico
  r := fin_funcionario_salvar(L, f1, '{"cargo_texto":"Chef","pix_chave":"mariapix"}', 'u2', 'Editor 486');
  select * into x from fin_funcionarios where id = f1;
  assert x.salario = 2100.50 and x.vale_tipo = 'percentual' and x.vale_valor = 40 and x.cargo_texto = 'Chef' and x.pix_chave = 'mariapix' and x.cpf = '52998224725',
    'edição parcial mantém o que não veio (salário, vale, CPF)';
  r := fin_funcionario_salvar(L, f1, '{"salario":"2500"}', 'u2', 'Editor 486');
  select detalhe into ev from fin_eventos where loja_id = L and entidade = 'funcionario' and entidade_id = f1 order by id desc limit 1;
  assert ev->'campos' @> '"salario"'::jsonb, 'evento diz QUE o salário mudou';
  assert ev::text !~ '2500' and ev::text !~ '2100', 'evento nunca guarda o valor do salário';
  for x in select detalhe::text t from fin_eventos where loja_id = L and entidade = 'funcionario' loop
    assert x.t !~ '2100' and x.t !~ '2500' and x.t !~ 'mariapix' and x.t !~ '52998224725', 'nenhum evento guarda salário, Pix ou CPF';
  end loop;
  -- nome muda: acompanha o fornecedor que tinha o nome antigo
  perform fin_funcionario_salvar(L, f1, '{"nome":"Maria S. Souza"}', 'u2', 'Editor 486');
  assert (select razao_social from fornecedores where id = forn1) = 'Maria S. Souza', 'fornecedor acompanha o nome';
  -- CPF repetido na edição
  perform pg_temp.erro486(format($q$select fin_funcionario_salvar(%s, %s, '{"cpf":"11144477735"}', 'u', 'n')$q$, L, f1), 'esse CPF|mesmo CPF');

  -- CPF editado: o fornecedor pessoa física criado aqui (origem 'local') acompanha; o do Omie e o que não é pessoa física não mudam
  perform fin_funcionario_salvar(L, f1, '{"cpf":"390.533.447-05"}', 'u2', 'Editor 486');
  assert (select cnpj_cpf from fornecedores where id = forn1) = '39053344705' and (select cpf from fin_funcionarios where id = f1) = '39053344705',
    'editar o CPF atualiza o fornecedor local ligado';
  perform fin_funcionario_salvar(L, f1, '{"cpf":""}', 'u2', 'Editor 486');
  assert (select cnpj_cpf from fornecedores where id = forn1) is null, 'tirar o CPF limpa o do fornecedor local';
  perform fin_funcionario_salvar(L, f1, '{"cpf":"390.533.447-05"}', 'u2', 'Editor 486');
  insert into fornecedores (loja_id, razao_social, cnpj_cpf, pessoa_fisica, origem) values (L, 'ZE DO OMIE', '12345678909', true, 'omie') returning id into n;
  r := fin_funcionario_salvar(L, null, jsonb_build_object('nome', 'Ze do Omie', 'cpf', '12345678909', 'fornecedor_id', n), 'u', 'n');
  perform fin_funcionario_salvar(L, (r->>'id')::bigint, '{"cpf":"98765432100"}', 'u', 'n');
  assert (select cnpj_cpf from fornecedores where id = n) = '12345678909', 'fornecedor de origem omie nunca é mexido';
  insert into fornecedores (loja_id, razao_social, cnpj_cpf, pessoa_fisica, origem) values (L, 'EMPRESA LOCAL', '11222333000181', false, 'local') returning id into n;
  r := fin_funcionario_salvar(L, null, jsonb_build_object('nome', 'Pessoa Juridica', 'cpf', '11122233396', 'fornecedor_id', n), 'u', 'n');
  perform fin_funcionario_salvar(L, (r->>'id')::bigint, '{"cpf":"52998224725"}', 'u', 'n');
  assert (select cnpj_cpf from fornecedores where id = n) = '11222333000181', 'fornecedor que não é pessoa física nunca é mexido';

  -- ------------------------------------------------------------------------------------------ desativar e reativar
  perform fin_funcionario_salvar(L, f1, '{"ativo":false,"demissao":"2026-11-30"}', 'u2', 'Editor 486');
  select * into x from fin_funcionarios where id = f1;
  assert not x.ativo and x.demissao = '2026-11-30', 'desativado com data de demissão';
  assert (select tipo from fin_eventos where entidade = 'funcionario' and entidade_id = f1 order by id desc limit 1) = 'desativado', 'evento desativado';
  perform fin_funcionario_salvar(L, f1, '{"demissao":"2026-12-15"}', 'u2', 'Editor 486');
  assert (select demissao from fin_funcionarios where id = f1) = '2026-12-15' and not (select ativo from fin_funcionarios where id = f1), 'demissão mudada segue inativo';
  perform fin_funcionario_salvar(L, f1, '{"ativo":true}', 'u2', 'Editor 486');
  select * into x from fin_funcionarios where id = f1;
  assert x.ativo and x.demissao is null, 'reativar limpa a demissão';
  assert (select tipo from fin_eventos where entidade = 'funcionario' and entidade_id = f1 order by id desc limit 1) = 'reativado', 'evento reativado';
  -- demissão informada com ativo=true: demissão manda
  perform fin_funcionario_salvar(L, f1, '{"ativo":true,"demissao":"2026-12-20"}', 'u2', 'Editor 486');
  assert not (select ativo from fin_funcionarios where id = f1), 'demitido nunca fica ativo';

  -- -------------------------------------------------------------------- acesso: só service role, RLS ligada sem policy
  assert (select relrowsecurity from pg_class where oid = 'public.fin_funcionarios'::regclass), 'RLS ligada';
  assert not exists (select 1 from pg_policies where tablename = 'fin_funcionarios'), 'sem policy';
  assert not has_table_privilege('anon', 'public.fin_funcionarios', 'select'), 'anon não lê';
  assert not has_table_privilege('authenticated', 'public.fin_funcionarios', 'select'), 'authenticated não lê';
  assert not has_table_privilege('authenticated', 'public.fin_funcionarios', 'insert'), 'authenticated não grava';
  assert has_table_privilege('service_role', 'public.fin_funcionarios', 'select'), 'service_role lê';
  assert not has_function_privilege('anon', 'public.fin_funcionario_salvar(bigint,bigint,jsonb,text,text)', 'execute'), 'anon não executa';
  assert not has_function_privilege('authenticated', 'public.fin_funcionario_salvar(bigint,bigint,jsonb,text,text)', 'execute'), 'authenticated não executa';
  assert has_function_privilege('service_role', 'public.fin_funcionario_salvar(bigint,bigint,jsonb,text,text)', 'execute'), 'service_role executa';
  assert not has_function_privilege('authenticated', 'public.fin_categorias_pessoal_semear(bigint)', 'execute'), 'semear só service_role';

  -- -------------------------------------------------------------------------------------------- permissões (seed)
  assert (select count(*) from permissoes where nome in ('Financeiro - Funcionarios', 'Financeiro - Ver salarios')) = 2, 'duas permissões novas';
  assert not exists (select 1 from cargo_permissao cp join permissoes p on p.id = cp.permissao_id
    where p.nome in ('Financeiro - Funcionarios', 'Financeiro - Ver salarios')), 'nenhum cargo recebe por padrão (só Admin/AdminLoja)';

  -- ------------------------------------------------------------------------------ origem 'funcionario' em fin_titulos_pagar
  select pg_get_constraintdef(oid) into v_def from pg_constraint where conrelid = 'public.fin_titulos_pagar'::regclass and conname = 'fin_titulos_pagar_origem_tipo_check';
  assert v_def ~ 'manual' and v_def ~ 'nota_entrada' and v_def ~ 'pedido_compra' and v_def ~ 'importacao' and v_def ~ 'recorrente' and v_def ~ 'funcionario',
    'check de origem mantém os valores antigos e aceita funcionario: ' || v_def;
  r := fin_titulo_pagar_salvar(L, null, jsonb_build_object('fornecedor_id', forn1, 'valor', '100', 'data_vencimento', '2026-12-30',
        'origem_tipo', 'funcionario', 'origem_id', f1), 'u', 'n', 'chave-486-func');
  assert (r->>'id') is not null, 'conta com origem funcionario entra';
  update fin_titulos_pagar set funcionario_id = f1 where id = (r->>'id')::bigint;
  assert (select funcionario_id from fin_titulos_pagar where id = (r->>'id')::bigint) = f1, 'coluna funcionario_id grava';
  r := fin_titulo_pagar_salvar(L, null, jsonb_build_object('fornecedor_id', forn1, 'valor', '50', 'data_vencimento', '2026-12-30'), 'u', 'n', 'chave-486-manual');
  assert (r->>'id') is not null, 'origem manual segue valendo';
  begin
    perform fin_titulo_pagar_salvar(L, null, jsonb_build_object('fornecedor_id', forn1, 'valor', '50', 'data_vencimento', '2026-12-30',
      'origem_tipo', 'qualquer', 'origem_id', 1), 'u', 'n', 'chave-486-x');
    raise exception 'origem inventada devia ser recusada';
  exception when check_violation then null;
  end;
end $$;

-- ---------------------------------------------------------------------------------------------- categorias de pessoal
do $$
declare L constant bigint := 19; n int;
begin
  -- (numa cópia que já tinha a loja na hora da migration elas já existem: apaga só as 'pessoal_*' sem uso, dentro da transação)
  delete from fin_categorias where loja_id = L and padrao like 'pessoal\_%' and nome <> 'Folha de pagamento e encargos'
    and not exists (select 1 from fin_titulos_pagar t where t.categoria_id = fin_categorias.id);
  n := fin_categorias_pessoal_semear(L);
  assert n = 9, 'semeia as 9 categorias de pessoal, veio ' || n;
  assert fin_categorias_pessoal_semear(L) = 0, 'idempotente: segunda vez não cria nada';
  assert (select count(*) from fin_categorias where loja_id = L and padrao like 'pessoal\_%' and grupo_dre = 'despesa_pessoal' and tipo = 'despesa') >= 9,
    'todas despesa_pessoal / despesa';
  assert exists (select 1 from fin_categorias where loja_id = L and nome in ('Salários', '13º salário', 'Férias', 'Rescisões', 'Gratificação',
    'Empréstimo a funcionário', 'Vale transporte', 'Alimentação', 'Adiantamento de salário') group by loja_id having count(*) = 9), 'nomes do spec';
  -- renomeada pelo usuário não é recriada
  update fin_categorias set nome = 'Ordenado' where loja_id = L and padrao = 'pessoal_salarios';
  assert fin_categorias_pessoal_semear(L) = 0 and not exists (select 1 from fin_categorias where loja_id = L and nome = 'Salários'), 'renomeada não volta';
  -- a semente antiga continua como estava (cria só as dela, sem as de pessoal)
  assert fin_categorias_semear(L) >= 0, 'fin_categorias_semear segue funcionando';
end $$;

do $$ begin raise notice '486 FIN FUNCIONARIOS OK'; end $$;
rollback;
