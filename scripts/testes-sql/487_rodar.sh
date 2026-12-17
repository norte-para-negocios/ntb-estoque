#!/bin/bash
# Roda o teste da migration 487 SÓ NO POSTGRES LOCAL (container ntb-erp-local-db, Docker/colima): recria o banco descartável `t487`
# com o schema `public` do banco `postgres` do mesmo container (sem dados), aplica a 486 e a 487 e roda
# scripts/testes-sql/487_fin_funcionarios_gerar.sql (BEGIN … ROLLBACK) com os MESMOS casos do teste puro
# (lib/financeiro/funcionarios-gerar-casos.json, entregue ao SQL pela variável de sessão t487.casos). Nunca toca produção (nenhum ssh).
# Espera: NOTICE "487 FIN FUNCIONARIOS GERAR OK". Uso: PGPASSWORD=$(docker exec ntb-erp-local-db printenv POSTGRES_PASSWORD) bash scripts/testes-sql/487_rodar.sh
set -euo pipefail
cd "$(dirname "$0")/../.."
C=ntb-erp-local-db
: "${PGPASSWORD:?exporte PGPASSWORD do container local (env POSTGRES_PASSWORD)}"
P() { docker exec -i -e PGPASSWORD="$PGPASSWORD" "$C" psql -X -h 127.0.0.1 -U supabase_admin "$@"; }
P -d postgres -q -c 'drop database if exists t487' -c 'create database t487'
docker exec -e PGPASSWORD="$PGPASSWORD" "$C" sh -c "pg_dump -h 127.0.0.1 -U supabase_admin -s -n public postgres | psql -X -q -h 127.0.0.1 -U supabase_admin -d t487 >/dev/null 2>&1" || true
P -d t487 -q -v ON_ERROR_STOP=1 < supabase/migrations/486_fin_funcionarios.sql
P -d t487 -q -v ON_ERROR_STOP=1 < supabase/migrations/487_fin_funcionarios_gerar.sql
{
  printf "\\\\set casos '"
  tr -d '\n' < lib/financeiro/funcionarios-gerar-casos.json | sed "s/'/''/g"
  printf "'\n"
  cat scripts/testes-sql/487_fin_funcionarios_gerar.sql
} | P -d t487 -q -v ON_ERROR_STOP=1
P -d postgres -q -c 'drop database if exists t487'
