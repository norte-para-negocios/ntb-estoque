-- 485 — Novo Finanças liberado loja a loja (Etapa 1, ticket 01): ligar/desligar sem deploy.
-- Desligado por padrão: sem a flag, só desenvolvedores veem /financeiro (como antes; não dev continua com 404).
-- Só aditiva. Liga só a loja 19 (ZZ NORTE ERP LAB, estoque próprio, is_test). Nenhuma loja real muda.
-- Grant por coluna é obrigatório em `lojas` (ver AGENTS.md, "Lojas de Teste"): sem ele, a leitura pelo usuário falha.
-- Para ligar outra loja: update public.lojas set financas_novo = true where id = <loja>;
-- Volta: alter table public.lojas drop column financas_novo;
alter table public.lojas add column if not exists financas_novo boolean not null default false;
comment on column public.lojas.financas_novo is 'Novo Finanças (/financeiro) liberado para todos da loja que tenham a permissão (migration 485). Só vale com modo_estoque = proprio.';
update public.lojas set financas_novo = true where id = 19;
grant select (financas_novo) on public.lojas to anon, authenticated;
