#!/bin/bash
# Roda no Contabo via crontab do sistema, a cada 10 min de verdade (o GitHub
# Actions, que fazia esse papel antes, so disparava a cada ~60-240min na
# pratica -- GH nao garante schedule preciso, so "melhor esforco"). Bate
# direto em localhost:3002 (mesma porta do systemd ntb-estoque.service),
# sem depender de rede externa nem do Vercel. Mesma logica de "bloco" de
# 10min que o .github/workflows/sync-omie.yml (desativado) tinha.
set -euo pipefail
cd /opt/ntb-estoque

SECRET=$(grep '^CRON_SECRET=' .env.local | head -1 | cut -d'=' -f2- | tr -d '"')
BASE="http://127.0.0.1:3002"
LOG=/opt/ntb-estoque/sync-cron.log

# -m 120 -> -m 240 (Important #3, auditoria 2026-08-09/10): os 3 crons novos de
# retry/sync-ajustes estouravam o timeout de 120s EM TODO CICLO desde o deploy
# (log sempre "000ERR", indistinguivel de falha real -- cegava o log e quase
# colidia com o proximo ciclo de 10 min). `hit()` usa um -m fixo pra todas as
# chamadas deste script; diferenciar por endpoint exigiria reescrever a funcao
# (ex.: um segundo parametro de timeout) so pra 3 das ~20 chamadas -- optou-se por
# subir o timeout global em vez disso (mitigacao complementar a reducao de
# limitePorLoja 30->10 nos 2 crons de retry, que ja deve encurtar a maioria dos
# ciclos bem abaixo de 120s de qualquer forma).
hit() {
  local codigo
  codigo=$(curl -s -m 240 -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $SECRET" "$BASE$1" || echo "ERR")
  echo "$(date -u '+%Y-%m-%dT%H:%M:%SZ') $1 -> $codigo" >> "$LOG"
}

min=$(date -u +%M)
bloco=$(( 10#$min / 10 ))

hit /api/cron/sync-nfs
# Lojas de estoque proprio: puxa as notas de entrada da SEFAZ (distribuicao por NSU, so leitura; a espera de 1h fica no banco)
hit /api/cron/sync-sefaz
hit /api/cron/sync-ops
hit /api/cron/retry-op-conclusao
# Retry automatico de ajuste de estoque (inventario/movimentacao/transferencia)
# sem estourar cota da Omie -- achado real (auditoria 2026-08-09): as 3
# chamadas de IncluirAjusteEstoque nao tinham retry nenhum, so reenvio manual.
hit /api/cron/retry-ajustes-inventario
hit /api/cron/retry-ajustes-movimentos
# Fila da integracao com o ntb-vendas (2026-09-28): OP/NFC-e de venda que o
# Omie recusou por frequencia/rede na hora -- ver lib/vendas-integracao.ts.
hit /api/cron/retry-integracao-vendas
# Titulo da NFC-e que ainda nao tinha aparecido no Omie na hora da venda: nova tentativa de por o
# cartao/Pix na conta certa (2026-12-11, Ramon corrigindo na mao) -- ver lib/omie/roteamento-pendente.ts.
hit /api/cron/rotear-pendentes
# Achado real (Task 17 da auditoria 2026-08-09): sync-ajustes nunca foi
# migrado pro crontab do Contabo -- so existia no vercel.json (inativo desde
# que producao saiu do Vercel), morto ha 7+ dias sem nenhum sinal de erro.
hit /api/cron/sync-ajustes
# "Nosso Omie" (espelho completo: sync-kardex, sync-ops-abertas, sync-fichas) saiu daqui no D5 (20/10/2026): roda
# em scripts/sync-espelho.sh, com trava, horario (minuto 5 de cada 10) e log proprios -- este ciclo ja leva ~7 min.
hit /api/cron/sync-posicao
hit /api/cron/projetar-posicao-proprio
# Achado real (usuario reportou 01/08: ficava excluindo OP direto no Omie e o
# NTB Estoque nao sumia com ela) -- reconciliarOPsFantasmas agora tambem cobre
# a fatia "recente" (created_at desc, sem exigir 3+ dias de atraso), entao
# precisa rodar a cada 10min (nao mais 1x/hora) pra dar feedback rapido pra
# quem esta testando/limpando OPs ao vivo no Omie. E leve (Promise.allSettled
# entre lojas, ~16s de parede no total mesmo com 6 lojas em paralelo).
hit /api/cron/sync-reconciliar-op
# Achado real (30/07): todos os jobs "1x/hora" abaixo caiam juntos no mesmo
# bloco 0 (:00-:09 de cada hora), empilhando 7 syncs pesados de uma vez em
# cima dos 4 que ja rodam a cada 10min -- pico real de CPU/DB medido ao vivo
# (load average do servidor saltando pra 5+ em 6 nucleos nesse instante).
# Sem mudar a frequencia de nenhum (continuam 1x/hora), so espalhados por
# bloco diferente pra nao competir entre si pelo mesmo minuto.
if [ "$bloco" -eq 0 ] || [ "$bloco" -eq 3 ]; then hit /api/cron/sync-locais; fi
if [ "$bloco" -eq 0 ]; then hit /api/cron/sync-produtos; fi
if [ "$bloco" -eq 1 ]; then hit /api/cron/sync-previsao; fi
if [ "$bloco" -eq 2 ]; then hit /api/cron/sync-movimentos; fi
# Achado real (usuario reportou "Importado em 18/07" ao vivo, hoje e' 26/07):
# /api/cron/sync-faturamento existe desde 06/07 mas nunca foi incluido aqui --
# ficou de fora silenciosamente quando o cron migrou do GitHub Actions pra
# este script (commit d9e0373). 5 das 6 lojas ativas nao atualizavam
# faturamento_importado ha mais de uma semana. Roda a cada hora.
if [ "$bloco" -eq 3 ]; then hit /api/cron/sync-faturamento; fi
# Achado real (usuario reportou "Movimentacao so ate abril" 27/07): a RPC
# relatorio_movimentacao_matriz calculava "preco mais recente por produto" ao
# vivo (CTE cara, estourava timeout de 8s ocasionalmente e a tela caia em
# silencio pro historico frio). Migration 090 tirou isso do caminho de leitura
# pra uma tabela cache (produto_preco_recente) -- esse endpoint mantem ela
# atualizada. E so um refresh local (nao chama o Omie), roda rapido.
if [ "$bloco" -eq 4 ]; then hit /api/cron/sync-preco-movimentacao; fi
# Familias de produto (PesquisarFamilias, 1-2 paginas por loja): existia a rota mas nunca entrou aqui.
if [ "$bloco" -eq 4 ]; then hit /api/cron/sync-familias; fi
# Fase G (migration 222): notificacoes do sininho (validade, estoque minimo, nota parada, erros do Omie/Vendas, pedido
# aguardando aprovacao). So le o banco, nao chama o Omie nem envia nada; 2x por hora (blocos 1 e 4).
if [ "$bloco" -eq 1 ] || [ "$bloco" -eq 4 ]; then hit /api/cron/gerar-notificacoes; fi
# Reenvia ao Contabo o faturamento das lojas de estoque proprio que nao chegou no fechamento (so local, sem Omie).
if [ "$bloco" -eq 5 ]; then hit /api/cron/sync-fechamentos-frio; fi
# Contas a receber das vendas do Norte Vendas (migration 380, Fase 4 passo 3): so lojas de estoque proprio com
# lojas.fin_cr_vendas_ativo ligada (nunca a 4). Um titulo por dia x forma nos ultimos 7 dias (FIN_CR_DIAS); so o banco.
# 1x por hora (bloco 5, depois do reenvio do faturamento).
if [ "$bloco" -eq 5 ]; then hit /api/cron/gerar-receber-vendas; fi

# Catalogo unificado Vendas <-> Estoque (migration 141): so age em lojas modo 'proprio' (liga a loja ao Vendas,
# reconcilia os catalogos e entrega o outbox). Roda a cada ciclo; sem loja 'proprio' responde 200 sem fazer nada.
hit /api/cron/sync-catalogo

# Snapshot diario de CMC/margem (migration 101) -- precisa rodar so 1x/DIA
# (arquivo append-only, uma linha por produto/dia; rodar a cada 10min como os
# outros jobs so reescreveria a mesma data_snapshot repetidas vezes por nada).
# Nao ha precedente de "1x/dia" dentro deste script (o unico outro job diario,
# o backup do Postgres, roda via systemd timer separado, fora daqui -- ver
# AGENTS.md). Resolvido com hora UTC: casa "bloco 0" (min 00-09) com hora 06
# (03h em America/Sao_Paulo, fora do horario de pico de sync) pra disparar 1x
# por dia de verdade, sem depender de infra nova so pra este job.
hora=$(date -u +%H)
if [ "$bloco" -eq 0 ] && [ "$hora" = "06" ]; then hit /api/cron/snapshot-margem-diario; fi

# Snapshot do PLANEJADO das OPs abertas (migration 103). Mesma logica de 1x/dia
# do job acima, meia hora depois (bloco 3 = min 30-39) so pra nao empilhar os
# dois no mesmo minuto. Precisa rodar antes das conclusoes do dia comecarem:
# ao concluir, a Omie sobrescreve nQtde com o produzido e o planejado se perde
# pra sempre -- e a Omie nao guarda os dois (confirmado ao vivo na API).
if [ "$bloco" -eq 3 ] && [ "$hora" = "06" ]; then hit /api/cron/snapshot-op-planejada; fi

# Fase G (migration 220, revisao I2): retencao de 400 dias do historico de alteracoes, 1x por dia (bloco 2 = min 20-29,
# 03h de Brasilia), em lotes; so o banco.
if [ "$bloco" -eq 2 ] && [ "$hora" = "06" ]; then hit /api/cron/podar-historico; fi

# Contas recorrentes do financeiro proprio (migration 370, 05/11/2026): cria as contas a pagar dos proximos 45 dias (aluguel,
# energia...). Idempotente e so o banco; 1x por dia (bloco 4 = min 40-49, 06 UTC = 03h40 em Brasilia).
if [ "$bloco" -eq 4 ] && [ "$hora" = "06" ]; then hit /api/cron/fin-recorrentes; fi

# Poda de logs (Fase 1, B2, 03/11/2026): a rota /api/cron/prune existia mas so estava no vercel.json (inativo), entao NADA era
# podado desde 03/09: 209 mil webhooks (244 MB) e 281 mil tentativas de integracao (72 MB). 1x por dia (bloco 5 = min 50-59,
# 06 UTC = 03h50 em Brasilia, bloco que so tem o sync-fechamentos-frio). Apaga SO webhooks e integration_attempts, em lotes e
# com teto de 50 mil linhas por rodada (as duas tabelas alimentam o outbox); NAO apaga avisos RecebimentoProduto.* nem log de
# NFC-e/cupom/OP (ver lib/cron/prune-regras.ts) e nunca toca em NF, OP ou movimento. O /api/cron/arquivar (que apaga NF e OP
# antigas do banco quente depois de mandar ao Storage) NAO esta agendado de proposito: precisa de decisao do dono.
if [ "$bloco" -eq 5 ] && [ "$hora" = "06" ]; then hit /api/cron/prune; fi

# Conferencia diaria das contas das vendas no Omie (migration 482, 11/12/2026): cartao/Pix da NFC-e que ficou na Caixinha ou
# cartao sem taxa, ultimos 3 dias. So LE o Omie; o que ainda esta na Caixinha volta para a fila do rotear-pendentes. 1x por
# dia (bloco 1 = min 10-19, 11 UTC = 08h10 na Bahia, fora da madrugada). O aviso sai no sininho (gerar-notificacoes, bloco 1).
if [ "$bloco" -eq 1 ] && [ "$hora" = "11" ]; then hit /api/cron/conferir-contas-omie; fi

# Mantem o log enxuto (ultimas ~2000 linhas, uns poucos dias).
tail -n 2000 "$LOG" > "$LOG.tmp" && mv "$LOG.tmp" "$LOG"
