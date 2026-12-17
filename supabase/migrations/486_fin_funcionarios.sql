-- 486 — Novo Finanças, Etapa 1, ticket 02: FUNCIONÁRIOS (cadastro, salário, vale por pessoa) e as permissões de salário.
-- Depende da 285/286 (fin_*), 370 (origem 'recorrente', check de origem) e 018 (fornecedores). SÓ loja de estoque próprio.
-- Esta migration NÃO gera contas a pagar: a geração automática (vale, salário, 13º) é o ticket 03.
--
-- 1. fin_funcionarios: loja, nome, CPF, cargo (texto), admissão/demissão, ativo, fornecedor_id (NOT NULL: o funcionário é sempre
--    um fornecedor pessoa física, para caber em fin_titulos_pagar), salário, dia do salário (padrão 5), vale por pessoa
--    (nenhum | valor fixo | % do salário; padrão dia 20), Pix e dados bancários. RLS ligada SEM policy e sem grant para
--    anon/authenticated: só o service role lê e grava (padrão do módulo), então o salário nunca sai por PostgREST/Realtime.
-- 2. fin_funcionario_salvar(loja, id, dados, user, nome): security definer, só service_role, recusa loja que não é de estoque
--    próprio. Cria o fornecedor pessoa física (nome + CPF) se fornecedor_id não vier (reaproveita o que já tem o mesmo CPF na
--    loja). Atualização PARCIAL: só muda o que veio em p_dados (quem não vê salário nunca manda o campo, e ele não é zerado).
--    O evento em fin_eventos guarda só os NOMES dos campos mudados, nunca salário, vale nem Pix.
--    Ao EDITAR o CPF, o fornecedor ligado acompanha (fornecedores.cnpj_cpf) quando ele é pessoa física de origem 'local' (criado aqui,
--    nunca o que veio do Omie). Ao mudar salário ou vale (tipo/valor), as contas de salário ABERTAS são recalculadas por
--    fin_funcionario_salario_recalcular (migration 487): como a 487 roda DEPOIS desta, a chamada é dinâmica e só acontece se a função
--    existir (sem a 487 não há contas de salário para recalcular). Conta paga, confirmada ou cancelada nunca muda (regra da 487).
-- 3. Permissões 'Financeiro - Funcionarios' (ver/editar cadastro) e 'Financeiro - Ver salarios' (ver os valores). Só
--    Admin/AdminLoja têm por padrão (como 'Financeiro - Contas a pagar - Pagar'); o dono libera pelos cargos. Nenhuma linha em
--    cargo_permissao aqui de propósito (lib/permissoes-cargos.test.ts: SO_ADMIN).
-- 4. fin_titulos_pagar: origem_tipo passa a aceitar 'funcionario' (check refeito COM todos os valores que já existiam) e ganha
--    funcionario_id (nullable). Quem preenche é o gerador do ticket 03.
-- 5. Categorias padrão de pessoal (Salários, Adiantamento de salário, 13º salário, Férias, Rescisões, Gratificação, Empréstimo a
--    funcionário, Vale transporte, Alimentação), grupo_dre = despesa_pessoal, em função nova fin_categorias_pessoal_semear
--    (idempotente por chave estável 'padrao'; não recria a que o usuário renomeou). A tela "Criar categorias padrão" chama as
--    duas (fin_categorias_semear continua como está). Já semeia as lojas de estoque próprio que existem.
--
-- Aditiva: tabela e funções novas, coluna nova nullable, check de origem ampliado. Nenhuma função existente muda.
-- Aplicar (manual, com backup e OK do dono, de madrugada), numa transação:
--   docker exec -i supabase-db psql -v ON_ERROR_STOP=1 -U supabase_admin -d postgres < 486_fin_funcionarios.sql
-- Teste: scripts/testes-sql/486_* (BEGIN … ROLLBACK, só em cópia local). Depois: desktop/scripts/gerar-schema.sh.

begin;
set lock_timeout = '5s';

insert into permissoes (nome) values
  ('Financeiro - Funcionarios'),
  ('Financeiro - Ver salarios')
on conflict (nome) do nothing;

-- ---------------------------------------------------------------------------------------------------------- tabela
create table if not exists public.fin_funcionarios (
  id               bigint generated always as identity primary key,
  loja_id          bigint not null references public.lojas(id),
  nome             text not null check (length(btrim(nome)) between 2 and 120),
  cpf              text check (cpf is null or cpf ~ '^[0-9]{11}$'),
  cargo_texto      text,
  admissao         date,
  demissao         date,
  ativo            boolean not null default true,
  fornecedor_id    bigint not null references public.fornecedores(id),
  salario          numeric(14,2) not null default 0 check (salario >= 0 and salario <> 'NaN'),
  dia_salario      smallint not null default 5 check (dia_salario between 1 and 31),
  vale_tipo        text not null default 'nenhum' check (vale_tipo in ('nenhum', 'valor', 'percentual')),
  vale_valor       numeric(14,2) not null default 0 check (vale_valor >= 0 and vale_valor <> 'NaN'),
  vale_dia         smallint not null default 20 check (vale_dia between 1 and 31),
  pix_tipo         text check (pix_tipo is null or pix_tipo in ('cpf', 'cnpj', 'email', 'telefone', 'aleatoria')),
  pix_chave        text,
  banco            text,
  agencia          text,
  conta            text,
  titular          text,
  observacao       text,
  criado_por       text,
  criado_por_nome  text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  check (vale_tipo <> 'percentual' or vale_valor <= 100),
  check (vale_tipo = 'nenhum' or vale_valor > 0),
  check (demissao is null or admissao is null or demissao >= admissao),
  unique (id, loja_id)
);
-- Uma pessoa por fornecedor e um CPF por loja (a mesma pessoa que volta a trabalhar é reativada, não duplicada).
create unique index if not exists fin_funcionarios_fornecedor on public.fin_funcionarios (fornecedor_id);
create unique index if not exists fin_funcionarios_cpf on public.fin_funcionarios (loja_id, cpf) where cpf is not null;
create index if not exists fin_funcionarios_loja on public.fin_funcionarios (loja_id, ativo, nome);

alter table public.fin_funcionarios enable row level security;
revoke all on public.fin_funcionarios from anon, authenticated;
grant all on public.fin_funcionarios to service_role;

-- ------------------------------------------------------------------------------ conta a pagar: origem e funcionário
-- Mantém TODOS os valores que o check já aceitava (370) e acrescenta 'funcionario'.
alter table public.fin_titulos_pagar drop constraint if exists fin_titulos_pagar_origem_tipo_check;
alter table public.fin_titulos_pagar add constraint fin_titulos_pagar_origem_tipo_check
  check (origem_tipo in ('manual', 'nota_entrada', 'pedido_compra', 'importacao', 'recorrente', 'funcionario'));
alter table public.fin_titulos_pagar add column if not exists funcionario_id bigint references public.fin_funcionarios(id);
create index if not exists fin_titulos_pagar_funcionario on public.fin_titulos_pagar (funcionario_id, data_vencimento)
  where funcionario_id is not null;

-- ---------------------------------------------------------------------------------------------------------- ajudantes
-- CPF válido (11 dígitos, dígitos verificadores, não repetido). Espelho: cpfValido (lib/financeiro/funcionarios-puro.ts).
create or replace function public.fin_cpf_valido(p text) returns boolean
language plpgsql immutable as $$
declare d text := regexp_replace(coalesce(p, ''), '\D', '', 'g'); s int; i int; dv1 int; dv2 int;
begin
  if length(d) <> 11 or d ~ '^(.)\1{10}$' then return false; end if;
  s := 0; for i in 1..9 loop s := s + substr(d, i, 1)::int * (11 - i); end loop;
  dv1 := (s * 10) % 11; if dv1 = 10 then dv1 := 0; end if;
  s := 0; for i in 1..10 loop s := s + substr(d, i, 1)::int * (12 - i); end loop;
  dv2 := (s * 10) % 11; if dv2 = 10 then dv2 := 0; end if;
  return dv1 = substr(d, 10, 1)::int and dv2 = substr(d, 11, 1)::int;
end $$;

-- Texto de campo livre: vazio vira null.
create or replace function public.fin_texto_ou_null(p text) returns text
language sql immutable as $$ select nullif(btrim(coalesce(p, '')), '') $$;

-- ---------------------------------------------------------------------------------------------------- salvar funcionário
-- p_dados (todas as chaves opcionais; só muda o que vier): nome, cpf, cargo_texto, admissao, demissao, ativo, fornecedor_id, salario,
--   dia_salario, vale_tipo, vale_valor, vale_dia, pix_tipo, pix_chave, banco, agencia, conta, titular, observacao.
-- p_id null = cadastrar (nome obrigatório). Retorno SEM salário nem vale: {ok, id, criado, fornecedor_id, fornecedor_criado}.
create or replace function public.fin_funcionario_salvar(p_loja bigint, p_id bigint, p_dados jsonb, p_user text default null,
  p_user_nome text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  a fin_funcionarios%rowtype; d fin_funcionarios%rowtype; f fornecedores%rowtype; v_criar boolean := p_id is null;
  v_forn_criado boolean := false; v_cpf_txt text; v_campos text[] := '{}'; k text; v_rec int := 0;
begin
  perform fin_exigir_loja_propria(p_loja);
  p_dados := coalesce(p_dados, '{}'::jsonb);

  if v_criar then
    d.loja_id := p_loja; d.ativo := true; d.salario := 0; d.dia_salario := 5; d.vale_tipo := 'nenhum'; d.vale_valor := 0; d.vale_dia := 20;
  else
    select * into a from fin_funcionarios where id = p_id and loja_id = p_loja for update;
    if not found then raise exception 'Funcionário não encontrado' using errcode = '22023'; end if;
    d := a;
  end if;

  if p_dados ? 'nome' then d.nome := btrim(coalesce(p_dados->>'nome', '')); end if;
  if length(coalesce(d.nome, '')) < 2 then raise exception 'Informe o nome do funcionário' using errcode = '22023'; end if;
  if length(d.nome) > 120 then raise exception 'O nome passa de 120 letras' using errcode = '22023'; end if;

  if p_dados ? 'cpf' then
    v_cpf_txt := fin_texto_ou_null(p_dados->>'cpf');
    if v_cpf_txt is null then d.cpf := null;
    else
      if not fin_cpf_valido(v_cpf_txt) then raise exception 'CPF inválido' using errcode = '22023'; end if;
      d.cpf := regexp_replace(v_cpf_txt, '\D', '', 'g');
    end if;
  end if;
  if p_dados ? 'cargo_texto' then d.cargo_texto := fin_texto_ou_null(p_dados->>'cargo_texto'); end if;
  if p_dados ? 'admissao' then d.admissao := nullif(p_dados->>'admissao', '')::date; end if;
  if p_dados ? 'demissao' then d.demissao := nullif(p_dados->>'demissao', '')::date; end if;
  if p_dados ? 'ativo' then d.ativo := coalesce((p_dados->>'ativo')::boolean, d.ativo); end if;
  -- Demitido nunca fica ativo; reativar (ativo = true sem demissão nova) limpa a demissão antiga.
  if p_dados ? 'ativo' and d.ativo and not (p_dados ? 'demissao') then d.demissao := null; end if;
  if d.demissao is not null then d.ativo := false; end if;
  if d.admissao is not null and d.demissao is not null and d.demissao < d.admissao then
    raise exception 'A demissão não pode ser antes da admissão' using errcode = '22023';
  end if;

  if p_dados ? 'salario' then d.salario := fin_numero(p_dados->>'salario', 0); end if;
  if d.salario < 0 then raise exception 'O salário não pode ser negativo' using errcode = '22023'; end if;
  if p_dados ? 'dia_salario' then d.dia_salario := coalesce(nullif(p_dados->>'dia_salario', '')::smallint, 5); end if;
  if p_dados ? 'vale_tipo' then d.vale_tipo := coalesce(nullif(p_dados->>'vale_tipo', ''), 'nenhum'); end if;
  if p_dados ? 'vale_valor' then d.vale_valor := fin_numero(p_dados->>'vale_valor', 0); end if;
  if p_dados ? 'vale_dia' then d.vale_dia := coalesce(nullif(p_dados->>'vale_dia', '')::smallint, 20); end if;
  if d.dia_salario not between 1 and 31 then raise exception 'O dia do salário vai de 1 a 31' using errcode = '22023'; end if;
  if d.vale_dia not between 1 and 31 then raise exception 'O dia do vale vai de 1 a 31' using errcode = '22023'; end if;
  if d.vale_tipo not in ('nenhum', 'valor', 'percentual') then raise exception 'Tipo de vale inválido' using errcode = '22023'; end if;
  if d.vale_tipo = 'nenhum' then d.vale_valor := 0; end if;
  if d.vale_tipo <> 'nenhum' and d.vale_valor <= 0 then raise exception 'Informe o valor do vale' using errcode = '22023'; end if;
  if d.vale_tipo = 'percentual' and d.vale_valor > 100 then raise exception 'O vale em percentual vai de 0 a 100' using errcode = '22023'; end if;

  if p_dados ? 'pix_tipo' then d.pix_tipo := fin_texto_ou_null(p_dados->>'pix_tipo'); end if;
  if d.pix_tipo is not null and d.pix_tipo not in ('cpf', 'cnpj', 'email', 'telefone', 'aleatoria') then
    raise exception 'Tipo de chave Pix inválido' using errcode = '22023';
  end if;
  if p_dados ? 'pix_chave' then d.pix_chave := fin_texto_ou_null(p_dados->>'pix_chave'); end if;
  if p_dados ? 'banco' then d.banco := fin_texto_ou_null(p_dados->>'banco'); end if;
  if p_dados ? 'agencia' then d.agencia := fin_texto_ou_null(p_dados->>'agencia'); end if;
  if p_dados ? 'conta' then d.conta := fin_texto_ou_null(p_dados->>'conta'); end if;
  if p_dados ? 'titular' then d.titular := fin_texto_ou_null(p_dados->>'titular'); end if;
  if p_dados ? 'observacao' then d.observacao := fin_texto_ou_null(p_dados->>'observacao'); end if;

  -- Fornecedor pessoa física (sempre existe um, para caber em fin_titulos_pagar).
  if v_criar then
    if nullif(p_dados->>'fornecedor_id', '') is not null then
      select * into f from fornecedores where id = (p_dados->>'fornecedor_id')::bigint and loja_id = p_loja;
      if not found then raise exception 'O fornecedor escolhido não é desta loja' using errcode = '22023'; end if;
      if exists (select 1 from fin_funcionarios where fornecedor_id = f.id) then
        raise exception 'Esse fornecedor já é de outro funcionário' using errcode = '22023';
      end if;
    elsif d.cpf is not null then
      -- reaproveita o fornecedor da mesma pessoa (mesmo CPF) que ainda não é funcionário
      select * into f from fornecedores x where x.loja_id = p_loja and regexp_replace(coalesce(x.cnpj_cpf, ''), '\D', '', 'g') = d.cpf
        and not exists (select 1 from fin_funcionarios y where y.fornecedor_id = x.id) order by x.inativo, x.id limit 1;
    end if;
    if f.id is null then
      insert into fornecedores (loja_id, razao_social, cnpj_cpf, pessoa_fisica, origem)
      values (p_loja, d.nome, d.cpf, true, 'local') returning * into f;
      v_forn_criado := true;
    end if;
    d.fornecedor_id := f.id;
  else
    select * into f from fornecedores where id = d.fornecedor_id;
    -- nome mudou e o fornecedor ainda tem o nome antigo: acompanha (conta já lançada guarda o nome da época)
    if d.nome is distinct from a.nome and f.razao_social = a.nome then
      update fornecedores set razao_social = d.nome, updated_at = now() where id = f.id;
    end if;
  end if;

  begin
    if v_criar then
      insert into fin_funcionarios (loja_id, nome, cpf, cargo_texto, admissao, demissao, ativo, fornecedor_id, salario, dia_salario, vale_tipo,
          vale_valor, vale_dia, pix_tipo, pix_chave, banco, agencia, conta, titular, observacao, criado_por, criado_por_nome)
      values (p_loja, d.nome, d.cpf, d.cargo_texto, d.admissao, d.demissao, d.ativo, d.fornecedor_id, d.salario, d.dia_salario, d.vale_tipo,
          d.vale_valor, d.vale_dia, d.pix_tipo, d.pix_chave, d.banco, d.agencia, d.conta, d.titular, d.observacao, p_user, p_user_nome)
      returning * into d;
    else
      update fin_funcionarios set nome = d.nome, cpf = d.cpf, cargo_texto = d.cargo_texto, admissao = d.admissao, demissao = d.demissao,
          ativo = d.ativo, salario = d.salario, dia_salario = d.dia_salario, vale_tipo = d.vale_tipo, vale_valor = d.vale_valor,
          vale_dia = d.vale_dia, pix_tipo = d.pix_tipo, pix_chave = d.pix_chave, banco = d.banco, agencia = d.agencia, conta = d.conta,
          titular = d.titular, observacao = d.observacao, updated_at = now()
        where id = a.id returning * into d;
    end if;
  exception when unique_violation then
    raise exception 'Já existe um funcionário com esse CPF nesta loja' using errcode = '22023';
  end;

  if not v_criar then
    -- CPF editado: o fornecedor pessoa física criado aqui (origem 'local') acompanha; o do Omie nunca é mexido.
    if d.cpf is distinct from a.cpf and f.id is not null and f.pessoa_fisica and f.origem = 'local' then
      update fornecedores set cnpj_cpf = d.cpf, updated_at = now() where id = f.id;
    end if;
    -- Salário ou vale (tipo/valor) mudou: refaz o valor das contas de salário abertas (função da 487, chamada só se existir).
    if (d.salario is distinct from a.salario or d.vale_tipo is distinct from a.vale_tipo or d.vale_valor is distinct from a.vale_valor)
       and to_regprocedure('public.fin_funcionario_salario_recalcular(bigint,bigint,date,text,text)') is not null then
      execute 'select public.fin_funcionario_salario_recalcular($1, $2, null::date, $3, $4)' into v_rec using p_loja, d.id, p_user, p_user_nome;
    end if;
  end if;

  if v_criar then
    perform fin_registrar_evento(p_loja, 'funcionario', d.id, 'criado', jsonb_build_object('nome', d.nome, 'fornecedor_id', d.fornecedor_id,
        'fornecedor_criado', v_forn_criado), p_user, p_user_nome);
  else
    -- Só os NOMES dos campos que mudaram: salário, vale e Pix nunca vão para o histórico (quem lê o histórico pode não ver salário).
    foreach k in array array['nome', 'cpf', 'cargo_texto', 'admissao', 'demissao', 'ativo', 'salario', 'dia_salario', 'vale_tipo', 'vale_valor',
        'vale_dia', 'pix_tipo', 'pix_chave', 'banco', 'agencia', 'conta', 'titular', 'observacao'] loop
      if to_jsonb(d) -> k is distinct from to_jsonb(a) -> k then v_campos := v_campos || k; end if;
    end loop;
    perform fin_registrar_evento(p_loja, 'funcionario', d.id,
      case when a.ativo and not d.ativo then 'desativado' when not a.ativo and d.ativo then 'reativado' else 'editado' end,
      jsonb_build_object('campos', to_jsonb(v_campos), 'demissao', d.demissao), p_user, p_user_nome);
  end if;
  return jsonb_build_object('ok', true, 'id', d.id, 'criado', v_criar, 'fornecedor_id', d.fornecedor_id, 'fornecedor_criado', v_forn_criado);
end $$;

-- --------------------------------------------------------------------------------------- categorias padrão de pessoal
create or replace function public.fin_categorias_pessoal_semear(p_loja bigint) returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  perform fin_exigir_loja_propria(p_loja);
  -- Chave estável (padrao): reaplicar nunca recria a que o usuário renomeou ou inativou; nome já usado (unique loja+nome) é pulado.
  with ins as (
    insert into fin_categorias (loja_id, padrao, nome, tipo, grupo_dre)
    select p_loja, v.padrao, v.nome, 'despesa', 'despesa_pessoal' from (values
      ('pessoal_salarios', 'Salários'),
      ('pessoal_adiantamento', 'Adiantamento de salário'),
      ('pessoal_13o', '13º salário'),
      ('pessoal_ferias', 'Férias'),
      ('pessoal_rescisoes', 'Rescisões'),
      ('pessoal_gratificacao', 'Gratificação'),
      ('pessoal_emprestimo', 'Empréstimo a funcionário'),
      ('pessoal_vale_transporte', 'Vale transporte'),
      ('pessoal_alimentacao', 'Alimentação')
    ) as v(padrao, nome)
    on conflict do nothing returning 1
  ) select count(*) into n from ins;
  return n;
end $$;

do $$ declare l record; begin
  for l in select id from lojas where modo_estoque = 'proprio' loop
    perform fin_categorias_pessoal_semear(l.id);
  end loop;
end $$;

-- ---------------------------------------------------------------------------------------------------------------- grants
do $$ declare f text; begin
  foreach f in array array[
    'fin_cpf_valido(text)', 'fin_texto_ou_null(text)', 'fin_funcionario_salvar(bigint,bigint,jsonb,text,text)',
    'fin_categorias_pessoal_semear(bigint)'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;

notify pgrst, 'reload schema';
commit;
