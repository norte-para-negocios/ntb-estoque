# Diff exato do `deploy.sh` do ERP (NÃO aplicado no servidor)

Servidor: Contabo, `/opt/ntb-estoque`. Nada foi lido nem alterado no servidor. O `deploy.sh` não é versionado. O AGENTS.md (seção "Deploy: manual, `deploy.sh` não versionado") só diz que ele faz, nesta ordem, `git pull`, `npm ci`, `npm run build` e reinício do serviço `ntb-estoque`, e que não roda migrations. **O conteúdo literal é "a conferir no servidor": rodar `cat /opt/ntb-estoque/deploy.sh` e me mandar, para refazer o diff com `diff -u`.** Este ERP NÃO usa o `deploy-seguro.sh` do Vendas (compila no próprio diretório, sem pasta `-build`, sem troca por renomeação). Deploy só de madrugada e com OK do Joaquim, como antes.

## Conteúdo atual (reconstruído do AGENTS.md, a conferir)

```bash
cd /opt/ntb-estoque
git pull
npm ci
npm run build
systemctl restart ntb-estoque
```

## Mudança proposta

Troca só a linha do `git pull`. A conferência roda sobre o commit que VAI subir, numa cópia temporária (`git worktree`), antes de mexer na árvore, no `node_modules` e no serviço. Se reprova, nada muda: o serviço segue no commit e nas dependências de hoje.

```diff
--- a/opt/ntb-estoque/deploy.sh
+++ b/opt/ntb-estoque/deploy.sh
@@ cd /opt/ntb-estoque
-git pull
+git fetch origin || { echo "RECUSADO: git fetch falhou"; exit 1; }
+ALVO="$(git rev-parse -q --verify '@{u}^{commit}')" || { echo "RECUSADO: a branch não tem upstream"; exit 1; }
+# Portão do contrato Vendas->ERP (Regra nº 1): confere o commit que vai subir, numa cópia, antes de tocar em qualquer coisa.
+GATE_DIR="$(mktemp -d)"
+git worktree add -q --detach "$GATE_DIR/src" "$ALVO" || { echo "RECUSADO: não consegui preparar o commit ${ALVO:0:10} para conferir"; rm -rf "$GATE_DIR"; exit 1; }
+ln -s "$PWD/node_modules" "$GATE_DIR/src/node_modules"   # só leitura: usa o typescript já instalado
+( cd "$GATE_DIR/src" && bash scripts/portao/pre-deploy.sh )
+GATE_RC=$?
+rm -f "$GATE_DIR/src/node_modules"; git worktree remove --force "$GATE_DIR/src"; rm -rf "$GATE_DIR"
+[ "$GATE_RC" -eq 0 ] || { echo "RECUSADO pelo portão do contrato Vendas->ERP no commit ${ALVO:0:10}. Nada foi alterado: o serviço segue no commit atual."; exit 1; }
+git merge --ff-only "$ALVO"      # sobe exatamente o commit conferido
 npm ci
 npm run build
 systemctl restart ntb-estoque
```

## Por que mudou em relação ao comentário antigo do `pre-deploy.sh`

O comentário antigo mandava chamar `pre-deploy.sh` depois do `git pull` e do `npm ci`. Isso deixava a árvore e o `node_modules` já trocados quando o portão reprovava (o serviço roda do `.next` já compilado, mas lê o `node_modules` ao vivo, então trocar as dependências e recusar depois pode quebrar o que está no ar). Agora o portão roda antes, sobre uma cópia do commit novo. Também passa a subir exatamente o commit conferido (`merge --ff-only`), não o que estiver no topo depois.

Pontos a conferir no servidor antes de aplicar:
1. O texto real do `deploy.sh` (o `git pull` pode estar com flags, haver `cd`, `set -e`, logs).
2. `node --version` precisa rodar `.ts` direto (Node 22.18 ou mais novo, ou 23.6+): o `pre-deploy.sh` usa `node scripts/portao/conferir-contrato-ponte.mjs`, que importa `contrato-ponte.ts`. Hoje a prova foi com Node 26.
3. A primeira vez que o portão roda é neste mesmo deploy (o `pre-deploy.sh` e `contratos/vendas-1.2.121-para-erp.json` chegam com o commit; por isso a conferência é sobre a cópia do commit novo, e não sobre o que já está no servidor).
4. Contornar só com `PORTAO_CONTRATO_IGNORAR=1` (avisa no log, só com OK do Joaquim): vale também no bloco acima, pois o `pre-deploy.sh` lê a variável.

Limite honesto: é análise estática (ver `scripts/portao/contrato-ponte.ts`); não prova o comportamento das rotas, só que rota, método, autenticação e campos que o Vendas 1.2.121 usa não sumiram.

## Prova (clone descartável, sem servidor)

O bloco foi executado num clone com o repositório em `36fc1f46` e o candidato em `daf445e6`: com o candidato bom, `pre-deploy.sh` PASSOU e o `HEAD` foi para `daf445e6`. Com um candidato que apaga `app/api/integracao/nota-fiscal/cancelar` (rota que o Vendas chama), saiu `REPROVADO: 1 erro(s)`, a mensagem `RECUSADO pelo portão...` e o `HEAD` seguiu em `36fc1f46`, sem worktree sobrando.
