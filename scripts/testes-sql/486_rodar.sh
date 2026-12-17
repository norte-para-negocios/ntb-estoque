#!/bin/bash
# Roda o teste da migration 486 SÓ NO POSTGRES LOCAL (container ntb-erp-local-db, Docker/colima): recria o banco descartável `t486`
# com o schema `public` do banco `postgres` do mesmo container (sem dados), aplica a 486 e roda scripts/testes-sql/486_fin_funcionarios.sql
# (BEGIN … ROLLBACK). Nunca toca produção (nenhum ssh). Espera: NOTICE "486 FIN FUNCIONARIOS OK".
# Antes: a cópia local precisa ter as migrations até a 485 aplicadas (a 486 depende da 285/286/370).
set -euo pipefail
cd "$(dirname "$0")/../.."
C=ntb-erp-local-db
: "${PGPASSWORD:?exporte PGPASSWORD do container local (env POSTGRES_PASSWORD)}"
P() { docker exec -i -e PGPASSWORD="$PGPASSWORD" "$C" psql -X -h 127.0.0.1 -U supabase_admin "$@"; }
P -d postgres -q -c 'drop database if exists t486' -c 'create database t486'
docker exec -e PGPASSWORD="$PGPASSWORD" "$C" sh -c "pg_dump -h 127.0.0.1 -U supabase_admin -s -n public postgres | psql -X -q -h 127.0.0.1 -U supabase_admin -d t486 >/dev/null 2>&1" || true
P -d t486 -q -v ON_ERROR_STOP=1 < supabase/migrations/486_fin_funcionarios.sql
P -d t486 -q -v ON_ERROR_STOP=1 < scripts/testes-sql/486_fin_funcionarios.sql
P -d postgres -q -c 'drop database if exists t486'
