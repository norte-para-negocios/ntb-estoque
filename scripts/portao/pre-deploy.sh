#!/usr/bin/env bash
# Portão de compatibilidade do ERP: recusa o deploy se o código das rotas quebra o que o Vendas em uso nas lojas chama.
# Só LÊ arquivos (sem banco, sem rede, sem Omie). Não mexe no horário (deploy do ERP só de madrugada) nem pede OK novo: é só mais uma trava.
#
# Ligação opcional ao deploy.sh do servidor (não versionado; fica em /opt/ntb-estoque). Colocar logo depois do `git pull`/`npm ci`,
# ANTES do `npm run build`:
#     bash scripts/portao/pre-deploy.sh || { echo "Deploy recusado pelo portão do contrato Vendas->ERP"; exit 1; }
# Contornar só com PORTAO_CONTRATO_IGNORAR=1 (fica avisado no log; usar só com OK do Joaquim).
set -euo pipefail
cd "$(dirname "$0")/../.."
if [ "${PORTAO_CONTRATO_IGNORAR:-0}" = "1" ]; then
  echo "AVISO: portão do contrato Vendas->ERP IGNORADO por PORTAO_CONTRATO_IGNORAR=1" >&2
  exit 0
fi
node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON scripts/portao/conferir-contrato-ponte.mjs "$@"
