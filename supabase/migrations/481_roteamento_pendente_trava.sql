-- 481 — Trava da fila do roteamento: duas rodadas do cron (ou cron + chamada manual) pegavam a mesma nota.
-- A rodada agora marca a linha como 'Processando' antes de mexer; linha presa há mais de 15 min volta para a fila.
-- Volta: alter table ... drop constraint fin_roteamento_pendente_status_check; add check (status in ('Pendente','Concluido','Desistiu')).
alter table public.fin_roteamento_pendente drop constraint if exists fin_roteamento_pendente_status_check;
alter table public.fin_roteamento_pendente add constraint fin_roteamento_pendente_status_check
  check (status in ('Pendente', 'Processando', 'Concluido', 'Desistiu'));
