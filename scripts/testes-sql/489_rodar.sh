#!/bin/bash
# Roda o teste da migration 489 SÓ NO POSTGRES LOCAL (container ntb-erp-local-db): recria o banco descartável `t489` com o schema `public`
# do banco `postgres` do mesmo container (sem dados), aplica a 486 a 489 e roda scripts/testes-sql/489_fin_hoje_resumo.sql
# (BEGIN … ROLLBACK). Nunca toca produção (nenhum ssh). Espera: NOTICE "489 FIN HOJE RESUMO OK".
# Uso: PGPASSWORD=$(docker exec ntb-erp-local-db printenv POSTGRES_PASSWORD) bash scripts/testes-sql/489_rodar.sh
set -euo pipefail
cd "$(dirname "$0")/../.."
C=ntb-erp-local-db
: "${PGPASSWORD:?exporte PGPASSWORD do container local (env POSTGRES_PASSWORD)}"
P() { docker exec -i -e PGPASSWORD="$PGPASSWORD" "$C" psql -X -h 127.0.0.1 -U supabase_admin "$@"; }
P -d postgres -q -c 'drop database if exists t489' -c 'create database t489'
docker exec -e PGPASSWORD="$PGPASSWORD" "$C" sh -c "pg_dump -h 127.0.0.1 -U supabase_admin -s -n public postgres | psql -X -q -h 127.0.0.1 -U supabase_admin -d t489 >/dev/null 2>&1" || true
P -d t489 -q -v ON_ERROR_STOP=1 < supabase/migrations/486_fin_funcionarios.sql
P -d t489 -q -v ON_ERROR_STOP=1 < supabase/migrations/487_fin_funcionarios_gerar.sql
P -d t489 -q -v ON_ERROR_STOP=1 < supabase/migrations/488_fin_titulo_banco_forma.sql
P -d t489 -q -v ON_ERROR_STOP=1 < supabase/migrations/489_fin_hoje_resumo.sql
P -d t489 -q -v ON_ERROR_STOP=1 < scripts/testes-sql/489_fin_hoje_resumo.sql
P -d postgres -q -c 'drop database if exists t489'
