-- 484 — Menu novo (por módulos) liberado loja a loja: ligar/desligar sem deploy.
-- Desligado por padrão: sem a coluna ligada, só desenvolvedores veem o menu novo (como antes).
-- Só aditiva. Para ligar uma loja: update public.lojas set menu_novo = true where id = <loja>;
-- Volta: alter table public.lojas drop column menu_novo;
alter table public.lojas add column if not exists menu_novo boolean not null default false;
