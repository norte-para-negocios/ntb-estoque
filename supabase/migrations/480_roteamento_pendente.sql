-- 480 — Fila de nova tentativa do roteamento dos títulos da NFC-e (cartão/Pix para a conta certa do Omie).
-- O roteamento roda logo depois do ImportarNFCe e, na maioria das vezes, o título ainda não aparece no
-- ListarContasReceber ("não encontrado"): sem nova tentativa ele ficava na Caixinha (11/12/2026: 7 títulos
-- movidos em 383 notas em 15 dias). A nota com pendência entra aqui e o cron rotear-pendentes tenta de novo.
-- Só service role (sem policies). Aditiva: não muda nada do que já existe. Volta: drop table public.fin_roteamento_pendente;
create table if not exists public.fin_roteamento_pendente (
  id bigserial primary key,
  loja_id bigint not null references public.lojas(id) on delete cascade,
  ch_nfe text not null,
  payload jsonb not null,
  status text not null default 'Pendente' check (status in ('Pendente', 'Concluido', 'Desistiu')),
  tentativas int not null default 0,
  proximo_em timestamptz not null default now() + interval '3 minutes',
  ultimo_motivo text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (loja_id, ch_nfe)
);
create index if not exists fin_roteamento_pendente_fila on public.fin_roteamento_pendente (status, proximo_em) where status = 'Pendente';
alter table public.fin_roteamento_pendente enable row level security;
revoke all on public.fin_roteamento_pendente from anon, authenticated;
