-- 482 — Conferência diária das contas das vendas no Omie (11/12/2026, pedido do Joaquim).
-- Uma linha por rodada e loja: cartão/Pix da NFC-e que ficou na Caixinha ou cartão sem a taxa da maquininha.
-- Alimenta a notificação "contas_omie_erradas" do sininho. Só o servidor (service role) lê e grava.
-- Volta: drop table public.fin_conferencia_contas;
create table if not exists public.fin_conferencia_contas (
  id             bigint generated always as identity primary key,
  loja_id        bigint not null references public.lojas(id) on delete cascade,
  conferido_em   timestamptz not null default now(),
  emissao_de     date not null,
  emissao_ate    date not null,
  titulos        int not null default 0,
  quantidade     int not null default 0,
  valor          numeric(14,2) not null default 0,
  reenfileiradas int not null default 0,
  itens          jsonb not null default '[]'::jsonb,
  erro           text
);
create index if not exists fin_conferencia_contas_loja on public.fin_conferencia_contas (loja_id, conferido_em desc);
alter table public.fin_conferencia_contas enable row level security;
revoke all on public.fin_conferencia_contas from public, anon, authenticated;
grant select, insert, update, delete on public.fin_conferencia_contas to service_role;
