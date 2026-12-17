#!/bin/bash
# Roda o teste da migration 488 SÓ NO POSTGRES LOCAL (container ntb-erp-local-db): recria o banco descartável `t488` com o schema `public`
# do banco `postgres` do mesmo container (sem dados), aplica a 486, a 487 e a 488 e roda scripts/testes-sql/488_fin_titulo_banco_forma.sql
# (BEGIN … ROLLBACK). Nunca toca produção (nenhum ssh). Espera: NOTICE "488 FIN TITULO BANCO FORMA OK".
# Uso: PGPASSWORD=$(docker exec ntb-erp-local-db printenv POSTGRES_PASSWORD) bash scripts/testes-sql/488_rodar.sh
set -euo pipefail
cd "$(dirname "$0")/../.."
C=ntb-erp-local-db
: "${PGPASSWORD:?exporte PGPASSWORD do container local (env POSTGRES_PASSWORD)}"
P() { docker exec -i -e PGPASSWORD="$PGPASSWORD" "$C" psql -X -h 127.0.0.1 -U supabase_admin "$@"; }
P -d postgres -q -c 'drop database if exists t488' -c 'create database t488'
docker exec -e PGPASSWORD="$PGPASSWORD" "$C" sh -c "pg_dump -h 127.0.0.1 -U supabase_admin -s -n public postgres | psql -X -q -h 127.0.0.1 -U supabase_admin -d t488 >/dev/null 2>&1" || true
P -d t488 -q -v ON_ERROR_STOP=1 < supabase/migrations/486_fin_funcionarios.sql
P -d t488 -q -v ON_ERROR_STOP=1 < supabase/migrations/487_fin_funcionarios_gerar.sql
P -d t488 -q -v ON_ERROR_STOP=1 < supabase/migrations/488_fin_titulo_banco_forma.sql
P -d t488 -q -v ON_ERROR_STOP=1 < scripts/testes-sql/488_fin_titulo_banco_forma.sql
P -d postgres -q -c 'drop database if exists t488'
