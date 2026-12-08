# MCP de documentação

## Mapa do produto

O workflow `product-map.yml` roda a fixture sem rede em todo PR para `integration/claricia-v2`. Se `PRODUCT_READ_TOKEN` estiver configurado como token com acesso **somente de leitura** a `ihelpchat/front-react` e `ihelpchat/olah-ihelp`, lê `master` nos dois repositórios por padrão. As repository variables `PRODUCT_FRONT_REF` e `PRODUCT_BACK_REF` permitem escolher outra branch ou tag para cada checkout. O token é usado no checkout com `persist-credentials: false`; nada é escrito nesses repositórios. Sem o segredo, o check informa a pendência e só valida a fixture.

O gate compara essas árvores com `product-map/approved.json`, versionado neste repo com os SHAs de origem. O primeiro approved foi gerado das árvores reais; uma mudança irrelevante aparece em `changes` sem bloquear. Alvos não verificáveis ficam em `informational`; um guia que depende de um marcador ou rota ausente, ou de uma autorização perdida, bloqueia o check. Para aceitar um novo estado do produto numa PR de docs, rode `npm run product-map:approve -- FRONT BACK REPORT`, confira a diferença impressa e versione o novo approved. O comando de aprovação atualiza o baseline mesmo com pendências, portanto a revisão dessa mudança decide a transição ou rollback dos guias afetados.

O relatório temporário inclui os SHAs, rotas, rótulos, marcadores, permissões e diferenças em relação ao commit anterior de cada produto. Só valores literais que passam pela varredura de dado sensível entram no manifest; expressões dinâmicas viram pendências. Marcador ou rota de ação usada por guia publicado que desaparecer bloqueia o check. O relatório não é publicado como artefato. Para uma transição, atualize e publique a nova versão do guia antes de remover o marcador; para rollback, restaure o marcador no front ou volte a versão do guia por PR revisável.

## Prova dos guias no navegador (M5.34)

`npm run qa:guide-proof` usa o Chrome do QA existente (`CHROME_PATH`, se necessário). Sem conta de teste, roda somente a fixture local e imprime `pendente: conta de teste de homologação (Bruno)`. Em homologação, o relatório e os prints com texto e imagens ocultados ficam em `pilot/.guide-proof/`, ignorado pelo Git. Nunca copie essa pasta para `public/` ou para uma PR; no CI, só publique como artifact privado de retenção curta. Os roteiros de prova privados ficam em `pilot/scripts/guide-proof/roteiros/`; um passo sem roteiro fica `manual_required`.

Para homologação, defina `GUIDE_QA_STAGING_URL` e `GUIDE_QA_ALLOWED_HOSTS` com o host exato, aprovado pela equipe, além de `GUIDE_QA_AUTHORIZED_EMAIL`, `GUIDE_QA_AUTHORIZED_PASSWORD`, `GUIDE_QA_DENIED_EMAIL`, `GUIDE_QA_DENIED_PASSWORD` e `GUIDE_QA_APP_SHA`. São contas fictícias criadas pela interface; não coloque valores no repositório. O runner recusa produção e outros hosts antes de abrir o navegador. A conta negada deve ter os controles de alteração desabilitados. A prova externa de QR fica `manual_required`.

Para concluir o aceite, a equipe precisa criar as duas contas fictícias, um departamento de teste chamado Demo e marcar os controles dos três guias no app de homologação. Até lá, a prova local não substitui a jornada real.
Para calcular propostas editoriais entre dois snapshots, rode `node scripts/guide-impact.mjs product-map/approved.json novo-report.json impacto.json` em `pilot/`. O índice usa ações dos passos do pacote publicado e referências explícitas `kind`, `key`, `file`, `line` quando disponíveis. O resultado contém apenas propostas `atualizar`, `criar` ou `avisar`; não escreve nos guias. Sem snapshot válido, registra pendência. Rótulos ou permissões sem referência explícita não são atribuídos por aproximação; as fontes arquivo:linha dos guias ainda dependem da etapa editorial M5.21.

## Dados da Claricia

O `/assistant` remove padrões conhecidos de credenciais, email, CPF e telefone da pergunta e do histórico antes da chamada ao provider. A redaction não detecta nomes nem endereços e não é anonimização total. O `/feedback` guarda voto e caminhos, sem pergunta ou user agent. Caminhos com query ou fragmento são rejeitados.

Eventos de sessão em `SESSION_EVENTS_FILE` (padrão `/tmp/ihelp-docs-session-events.jsonl`) guardam somente `sessionId` opaco, origem (`faq` ou `app`), guia, passo, duração, resultado, caminho local e horário. IDs de sessão e feedback recebidos pelo HTTP são HMAC-SHA256 com `LOG_ID_KEY` e ficam como prefixo do tipo mais 16 hex. Sem `LOG_ID_KEY`, a chave aleatória é gerada ao subir o processo: a correlação nos registros vale só enquanto ele vive; para juntar dias diferentes, Bruno define `LOG_ID_KEY` no Railway. O schema rejeita campos extras e URL com query. `pruneSessionEvents` elimina registros com mais de 30 dias; o serviço chama essa limpeza no primeiro pedido e pelo menos uma vez a cada 24 horas enquanto recebe pedidos. `discardSessionEvents` remove todos os eventos de um `sessionId` opaco solicitado pelo operador. O arquivo padrão em `/tmp` não é persistente entre deploys.

O registro integral das perguntas fica separado, em `CONVERSATIONS_FILE` (padrão `/tmp/ihelp-docs-conversations.jsonl`; no Railway, configurar `/data/claricia-conversations.jsonl`). Cada resposta grava pergunta original, resposta, classificação, origem, empresa válida do app e `eventId` que liga a avaliação. `CONVERSATIONS_RETENTION_DAYS` é opcional: sem ela não há limpeza. A tela interna fica em `/admin/claricia` e usa `FEEDBACK_ADMIN_TOKEN`; o navegador mantém a credencial apenas em `sessionStorage`. O arquivo contém dados pessoais enviados pelos clientes; mantenha o volume e a credencial restritos ao serviço interno.

O servidor permite que uma IA consulte a base, valide conteúdo e envie um FAQ/tutorial como draft ou pull request. Ele nunca faz merge ou deploy.

O sync automático usa `PRODUCT_FRONT_REF` e `PRODUCT_BACK_REF` do ambiente, ambos com padrão `master` (valor vazio também usa o padrão). Os refs são lidos a cada sync; URLs e papéis dos repositórios permanecem fixos. Configure os overrides antes de iniciar o serviço; a atualização inicial e os refreshes usam esses refs. Se o clone de um ref falhar, o último par válido permanece disponível. `production-effectful-gets.json` é um inventário histórico auditado, com data e SHAs próprios; suas branches registram a origem daquela auditoria e não configuram os checkouts atuais.

Para gerar conteúdo com grounding de código, configure `PRODUCT_LOCAL_CHECKOUT` e `BACKEND_LOCAL_CHECKOUT` no servidor. O chamador escolhe somente `frontend` ou `backend`; o SHA vem do Git do checkout e não do pedido. A busca lê código fonte rastreado apenas em `src/components`, `src/pages`, `src/features` e `src/routes` no frontend; no backend, apenas em `Controllers`, `Comzada.Application/Controllers` e `ihelp.PublicApi`. Rejeita nomes com `key`, `secret`, `token`, `credential`, `password`, `env` ou `config`, symlinks em qualquer componente do caminho, pastas operacionais e arquivos que contenham qualquer marcador sensível. Limita arquivos, bytes e tempo, e devolve caminho, linha e SHA. Checkout ausente ou alterado mantém plano e pacote em `needs_information`; resposta sem citações verificáveis fica em `needs_evidence`.

## Ferramentas

- `docs_inventory`: mostra módulos cobertos e gaps.
- `docs_search`: evita duplicação de conteúdo.
- `docs_get_article`: entrega o artigo completo para revisão ou reaproveitamento.
- `docs_audit_content`: verifica toda a base contra o padrão editorial.
- `docs_validate_article`: valida schema, caminhos, Tango e possíveis segredos.
- `docs_submit_article`: cria draft local ou pull request; no HTTP, o ator vem da credencial.
- `docs_product_context`: consulta frontend e backend no GitHub, além de sinais agregados de suporte e cobertura editorial.
- `docs_plan_content` e `docs_generate_package`: planejam e geram FAQ, tutorial e ações guiadas sem vídeo.
- `faq_publicar`, `faq_despublicar`, `faq_reverter` e `faq_publicacao`: publicação direta (ver [Publicação direta](#publicação-direta)).
- `criar_guia`: writer informa `guideId`, `topic`, `module` e `description`; recebe `planId`, `plan`, `questions` e `questionIds`. Na retomada reenvia o pedido original, esses três campos e `answers` na mesma ordem. O estado em `MCP_STATE_DIR/.guide-plans` guarda hashes do pedido, plano, respostas e guia anterior, ids das perguntas, ator, fonte e expiração; não guarda texto livre do pedido ou das perguntas. Qualquer diferença exige refazer o plano. Fontes alteradas também exigem novo plano; repetição das mesmas respostas devolve o mesmo draft. O resultado passa por `docs_submit_package` em modo `draft`, retorna `reviewRequired: true` e exige revisão humana para publicar.
- `docs_submit_package`: aceita `articles` para create/update e `deletes` para remoção, com `mode: dry_run | draft | pull_request`; na PR atualiza MDX e os `meta.json` afetados.
- `docs_update_article` e `docs_delete_article`: atualizam ou removem por PR revisável.

## Identidade dos clientes de escrita

No HTTP, o servidor deriva `requestedBy` da credencial. O cliente pode omitir o campo; se o enviar, deve coincidir com o ator da chave. Divergência é recusada e registrada sem o valor enviado. Use atores opacos `user:<id>` ou `service:<id>` na configuração, nunca nome ou email. Clientes locais por stdio continuam informando `requestedBy` nas ferramentas de IA e escrita.

Exemplo de argumentos para escrita via HTTP (junto dos demais campos obrigatórios do artigo):

```json
{"mode":"draft"}
```

## Audit log local

O servidor grava JSONL append-only em `<DOCS_ROOT>/.audit/docs-submissions.jsonl` (`pilot/.audit/` por padrão), fora do Git. O diretório exige permissão `0700` e o arquivo `0600`; se não puder gravar a tentativa, a escrita não começa. Cada tentativa com ator validado gera eventos `attempt` e `success` ou `failure`, com data UTC (`at`), `actor`, `operation`, `mode`, `target` e `result`. Um caminho inválido aparece como `target: null`. O log nunca inclui body, prompt, token, IP, detalhe de erro ou campos livres do artigo. Chamadas rejeitadas pelo schema antes do handler (inclusive sem ator) não chegam ao log.

Antes do POST que cria uma PR, o log grava `external_request` com a branch de correlação. A descrição da própria PR recebe ator opaco, data UTC, operação e alvo: se o audit local ficar indisponível após a criação, o erro devolve a URL da PR criada, e a PR preserva a evidência do resultado externo. O evento prévio não significa sucesso. Drafts são criados somente em diretórios reais sob `.drafts`, sem symlink ou diretório gravável por grupo/outros, e com arquivo exclusivo `0600`.

Retenção operacional: manter os eventos por 90 dias; o operador deve rotacionar/arquivar o arquivo e eliminar cópias vencidas segundo a política interna. Não há limpeza automática. Proteja também os arquivos arquivados com acesso restrito.

## Execução local

```bash
npm run mcp:start
```

## HTTP remoto e assistente GPT

Configure `DOCS_MCP_CREDENTIALS` como JSON de credenciais individuais: `[{"actor":"user:operador-1","role":"reader","key":"<chave aleatória com 24+ caracteres>"},{"actor":"service:docs-writer","role":"writer","key":"<outra chave aleatória com 24+ caracteres>"}]`. Cada ator e chave devem ser únicos. O HTTP deriva o ator da chave e rejeita `requestedBy` diferente no pedido. Remover uma entrada e reiniciar o serviço revoga a chave. O reader acessa contexto do front e back, mas não envia artigos; o writer envia artigos, mas não consulta código privado. O limite é de 30 chamadas por ator por minuto.

### Migração da chave no Railway

1. Confira quais clientes usam `DOCS_MCP_API_KEY` e prepare uma chave individual para cada pessoa ou serviço. Guarde os valores apenas nas variáveis privadas do Railway e nos clientes correspondentes.
2. Configure `DOCS_MCP_CREDENTIALS` no serviço do Railway com o JSON acima. No próximo restart, a configuração nova prevalece; `DOCS_MCP_API_KEY` é ignorada e um aviso aparece no log sem revelar a chave.
3. Configure `GITHUB_READ_TOKEN` com acesso de leitura a `front-react` e `olah-ihelp`; confirme que `docs_product_context` retorna ambos os repositórios como `available: true`. Enquanto ela faltar, o MCP usa `GITHUB_TOKEN` para leitura e registra um aviso de descontinuação sem mostrar o valor. Mantenha `GITHUB_TOKEN` para escrita em `ihelp-docs` até concluir a separação.
4. Atualize cada cliente para a própria chave, confirme leitura e escrita conforme o papel e remova `DOCS_MCP_API_KEY` do Railway e dos clientes antigos. Reinicie e confirme que a chave antiga recebe HTTP 401.

Enquanto somente `DOCS_MCP_API_KEY` estiver configurada, o serviço continua aceitando a chave antiga como ator `service:legado`, com acesso às mesmas ferramentas de antes, e registra um aviso de descontinuação. Sem nenhuma das duas variáveis, o processo falha na subida. Configure também `MCP_STATE_DIR` no volume persistente antes de migrar os drafts e o audit.

Use `GITHUB_READ_TOKEN` com acesso de leitura apenas a `front-react` e `olah-ihelp`. Use `GITHUB_TOKEN` separado, com acesso de escrita apenas a `ihelp-docs`, para abrir pull requests; configure `GITHUB_REPOSITORY=ihelpchat/ihelp-docs` e `GITHUB_BASE_BRANCH`. Para ativar o assistente, configure `OPENAI_API_KEY`; o modelo da resposta final é `OPENAI_MODEL` (padrão `gpt-6-luna`). Configure `ASSISTANT_ROUTER_MODEL` com um modelo pequeno para a triagem. Se essa variável faltar, a triagem usa `OPENAI_MODEL` e registra um aviso uma vez na subida. O timeout da triagem é de 2 s e aborta a chamada antes do fallback lexical.

```bash
DOCS_MCP_CREDENTIALS='[...]' OPENAI_API_KEY=... ASSISTANT_ALLOWED_ORIGINS=https://docs.exemplo.com npm run mcp:http
```

O endpoint `/mcp` exige `Authorization: Bearer <chave individual>`. O endpoint público `/assistant` aceita somente perguntas curtas, aplica rate limit, envia apenas trechos recuperados da documentação e chama a OpenAI com `store: false`. As chaves permanecem exclusivamente no servidor.

Defina `MCP_STATE_DIR` para um volume persistente separado de `/app` (a imagem usa `/data`). Monte o volume antes de iniciar o serviço. Para migrar, pare o serviço, copie `.audit/` e `.drafts/` do diretório antigo para o volume preservando permissões, confira arquivos e proprietário, configure as novas credenciais e reinicie. Não altere o conteúdo imutável para restaurar drafts; backup e rollback devem incluir o volume. A ativação e migração em produção exigem operação controlada.

### Decisões por padrão: conteúdo interno

Conteúdo público é barrado por marcador, não pela palavra em prosa: bolinhas 🟡 e 🔴, `INTERNO` ou `CONFIDENCIAL` em maiúsculas como palavra, ou `interno:` e `confidencial:` como rótulos. A inspeção normaliza homóglifos e remove caracteres invisíveis antes da comparação; não faz casefold do marcador em maiúsculas. Assim, "canal interno de comunicação" continua publicável. O corpus do MCP é percorrido no teste M5.19 r3; falhas editoriais anteriores constam no baseline exato até serem resolvidas em tarefa própria.

### Orçamento da Claricia

`ASSISTANT_BUDGET_FILE` deve apontar para armazenamento persistente compartilhado por todas as instâncias (padrão Railway: `/data/claricia-budget.json`). Se o volume não for compartilhado, rode uma instância até haver um ledger comum. A reserva é gravada antes de cada chamada e reconciliada com `usage`; timeout ou `usage` ausente consomem a reserva inteira. Uma resposta `incomplete` recebe só mais uma tentativa. Com orçamento esgotado, a resposta usa passos documentados e oferece “Falar com uma pessoa”.

`ASSISTANT_DAILY_LIMIT_USD` define o teto diário, com virada em 00:00 UTC. Em Railway, o padrão provisório é US$ 1/dia e `ASSISTANT_RESERVE_USD` é US$ 1/chamada. `ASSISTANT_INPUT_USD_PER_MILLION` e `ASSISTANT_OUTPUT_USD_PER_MILLION` começam em US$ 10 por milhão de tokens cada; ajuste ambos conforme o preço contratado antes de produção. Fora do Railway, o desenvolvimento usa arquivo temporário por processo e teto de US$ 100 para não interferir nos testes. O teto de produção definitivo e o fuso ainda dependem da decisão do Bruno.

### Decisões por padrão: IP usado nos limites

Conversa contínua: o aceite da sugestão ("sim", "pode sim", "me guie passo a passo") e o avanço de um guia aberto ("concluí", "pronto") saem direto do FAQ, sem triagem nem modelo. Uma dúvida conceitual ("o que é…", "por que…", "não entendi") é respondida sem reiniciar nem avançar o guia; se o provider falhar, o passo é preservado. Para um guia publicado, o servidor usa `origin: app` para devolver só o texto, porque o widget mantém o passo localmente. Prova offline: `node mcp/widget-conversation-continuity.test.mjs`.

O guia devolve `stateToken` assinado para cada passo. Avançar, escolher ramo ou concluir exige o token do passo atual; uma versão, passo ou token inválido oferece recomeçar ou falar com uma pessoa. **Reinício do serviço invalida guias em andamento, e a pessoa recomeça**: o token inclui um identificador aleatório da instância, mesmo quando `LOG_ID_KEY` é persistente.

`TRUSTED_IP_SOURCE` aceita `x-real-ip`, `xff-hops` ou `socket`. Em `RAILWAY_ENVIRONMENT_NAME=production`, o padrão é `x-real-ip`, conforme o header de cliente documentado pelo Railway. Fora desse ambiente, o padrão mantém `xff-hops`; `TRUST_PROXY_HOPS` (1 por padrão) escolhe o salto contado da direita. `socket` ignora headers de IP. Valor ausente ou inválido na fonte escolhida usa o endereço do socket. Configure `TRUSTED_IP_SOURCE=socket` quando o serviço for acessado diretamente, sem proxy confiável. **`x-real-ip` e `xff-hops` só são seguros atrás de um proxy que sobrescreva o header escolhido**; se o cliente puder fornecê-lo, poderá trocar o IP usado na cota.

Antes de produção, confira em staging que o tráfego público passa pelo proxy esperado e que ele **sobrescreve** `X-Real-IP` ou `X-Forwarded-For` (conforme o modo), inclusive quando o cliente envia um valor forjado. Envie 10 perguntas com o mesmo `sessionId` a partir de cada uma de duas redes distintas: a 11ª de cada rede deve receber 429 com `Retry-After` próximo do tempo restante da janela, enquanto uma sessão nova da outra rede ainda recebe 200. Confira no DevTools do FAQ em origem diferente que `Retry-After` está disponível para o JavaScript. Se a topologia não garantir a sobrescrita do header escolhido, use `socket` ou ajuste o proxy e repita a prova antes de publicar. Esta conferência de staging/deploy fica com o Bruno.

### Exibição do widget do app

O widget do iHelp consulta `GET /assistant/config?company=<id numérico>` antes de aparecer. A resposta é `{"schemaVersion":1,"widget":{"enabled":true,"pilotGuides":[]}}`, sem cache (`no-store`), sem chamada ao provider, sem leitura de disco e sem log por pedido. Esta é a fonte de verdade da exibição; o front não tem variável de build nem chave local que a substitua.

| Variável | Efeito |
| --- | --- |
| `ASSISTANT_WIDGET_ENABLED` | `true` liga o widget. Ausente, `false` ou valor inválido mantêm o widget oculto (padrão fechado; valor inválido só gera aviso na subida). |
| `ASSISTANT_WIDGET_COMPANY_IDS` | Opcional. IDs de empresa separados por vírgula. Presente, só essas empresas veem o widget; ausente, vale para todas. |
| `ASSISTANT_WIDGET_PILOT_GUIDES` | Opcional. IDs dos roteiros de `architecture/widget-guides-drafts/` oferecidos como piloto. |
| `ASSISTANT_WIDGET_PILOT_COMPANY_IDS` | Obrigatória para o piloto: só as empresas listadas recebem os roteiros acima. Não há como liberar roteiro de piloto para todas as empresas. |

Para desligar: `ASSISTANT_WIDGET_ENABLED=false` (ou remover a variável) e reiniciar o serviço. O front revalida ao voltar para a aba, ao reconectar e no uso do widget, com prazo de 5 minutos por navegador; não há polling. Com o widget desligado, `POST /assistant` com `origin: "app"` responde 403 `{"code":"widget_disabled"}` antes da cota e do provider, e o front oculta o widget na hora. O FAQ (`origin: "faq"`) não é afetado. As listas de empresas não saem do servidor: cada pedido recebe só a própria decisão.

A origem do app precisa estar em `ASSISTANT_ALLOWED_ORIGINS` para ler a configuração. `company` é informado pelo cliente e serve apenas para decidir exibição: não autentica o tenant nem autoriza operação.

### Contexto opcional do widget

`POST /assistant` aceita `widgetContext` além de `question`, `history`, `scope` e `page`. Clientes antigos podem omiti-lo. Exemplo:

```json
{"question":"como criar um chatbot?","widgetContext":{"surface":"app","route":"/bot","module":"robots","screen":"list","role":"agent","permissions":["robots.read"],"plan":"trial","channels":[{"kind":"whatsapp","state":"connected"}],"credit":"available","templates":"none","incidents":[]}}
```

O contrato usa somente enums em `mcp/real-state.mjs`: `surface` (`faq`, `app`), `module`, `screen`, `role`, `permissions`, `plan`, `channels` (`kind`, `state`), `credit`, `templates` e `incidents`. `route` aceita apenas rotas do catálogo de ProductActions. Campos desconhecidos, texto livre, URL com query, telefone, identificadores e tokens invalidam o contexto inteiro; ele é ignorado, e a pergunta continua funcionando. Há limites de 1.500 caracteres serializados, 12 permissões, 5 canais e 5 incidentes. O contexto é uma indicação read-only fornecida pelo cliente, sem autoridade para liberar ações ou confirmar estado de backend.

A resposta inclui `diagnosis.cause` e, após tentativa guiada sem resolução, `escalation` com `intent`, `diagnosis`, `state` validado e `attempts` em enums. A interface monta o CTA de atendimento com esses campos, sem copiar a pergunta ou o histórico. A integração no widget do iHelp deve enviar apenas os estados já presentes na UI; esta entrega não altera o widget.
O estado enviado pelo cliente serve apenas como hint relacionado à intenção: não suprime passos, screenshots, fontes ou ProductActions autorizadas e não comprova plano, permissão ou incidente. Apenas uma ação do usuário ou confirmação por fonte confiável poderia justificar um bloqueio futuro.

Antes de revisar um conteúdo, a IA deve buscar duplicidades com `docs_search`, carregar a versão integral com `docs_get_article`, validar o resultado e enviá-lo como draft ou pull request. `npm run content:audit` aplica as mesmas regras à base completa; `npm run content:migrate` importa o legado e já executa a normalização editorial.

Em produção, a próxima evolução do MCP é trocar a chave compartilhada por OAuth e identidade por usuário.

## Publicação direta

O MCP **nunca faz merge**. O fluxo é: validar → PR → revisão independente → lote → deploy → conferência.

1. `faq_publicar` recebe `articles` (1 a 8, mesmo contrato de `docs_validate_article`) e, sem `revisao`, só valida: gate público completo, sem `<AConfirmar>`, sem guia que exija prova manual e sem sobrescrever edição humana. Devolve o MDX final e a `revisao`.
2. Com a mesma `revisao`, abre a PR na `GITHUB_BASE_BRANCH` (MDX e `meta.json`). Se o conteúdo ou a base mudou, recusa. Repetir a chamada não abre outra PR.
3. A PR espera revisão independente e entra pelo lote. O serviço só aceita o merge se o head da PR tiver o status `lote/build-and-test` verde (gravado pelo `lote.sh mergear`, que confere a aprovação de cada head). Merge sem esse status deixa a publicação `bloqueada`. Quem tem escrita no repositório consegue gravar o status à mão: a garantia é de processo, não contra um colaborador mal-intencionado.
4. Depois do merge, o serviço dispara `deploy.yml` com `target=production` (a cada `PUBLISH_POLL_MS`, padrão 5 min, ou ao chamar `faq_publicacao`). É o deploy completo: site **e** imagem nova do assistente, que é de onde vem o corpus em `content/docs`. A aprovação do environment `production` continua exigida. Como o deploy é completo, ele leva também o restante que estiver na branch base.
5. A publicação só vira `concluida` quando `release.json` do site e `/health` do assistente apontam para um commit que contém o merge. `redisparar: true` repete um deploy que falhou ou foi recusado.

Estados: `aguardando_revisao` → `aguardando_deploy` → `concluida`; ou `bloqueada`, `cancelada` e `revertida`.

- **Despublicação** (`faq_despublicar`): remove o arquivo e a entrada do menu. Recusa página `manual: true`, página de guia (`guideId`), página citada na matriz de cobertura e remoção que quebraria link de outra página.
- **Reversão** (`faq_reverter`): antes do merge, fecha a PR; depois, abre outra PR que restaura bytes e posição no menu, pelo mesmo fluxo. Recusa se a página mudou depois da publicação. Enquanto a reversão não for cancelada, a original não dispara deploy nem vira `concluida`; quando a reversão conclui, a original vira `revertida`. Um deploy já disparado não é cancelado (recuse-o na aprovação do environment), e o deploy de outra publicação leva a branch base inteira, inclusive o merge ainda não revertido.
- **Audit:** cada publicação fica em `MCP_STATE_DIR/.publicacoes/<id>.json` (ator, datas, eventos, conteúdo antes e depois) e cada evento vai para `.audit/docs-submissions.jsonl`. Eventos automáticos usam o ator `service:faq-publicador`.
- **Limite conhecido:** atualizar página existente segue a proteção de edição humana (M5.60), que lê o histórico Git em `DOCS_ROOT`. A imagem `Dockerfile.mcp` não leva `.git`, então ali só páginas novas passam; atualização é recusada com `HUMAN_EDIT` e segue por `docs_submit_package`.

Configuração no serviço (desligado por padrão): `PUBLISH_ENABLED=true`, `PUBLISH_SITE_URL`, `PUBLISH_ASSISTANT_URL`, opcional `PUBLISH_POLL_MS`, além de `GITHUB_TOKEN` (Contents, Pull requests e Actions de escrita; Commit statuses de leitura), `GITHUB_REPOSITORY`, `GITHUB_BASE_BRANCH` e `MCP_STATE_DIR` em volume persistente. No GitHub, o deploy depende de `CLARICIA_DEPLOY_ENABLED=true` e das variáveis e secrets da seção abaixo, mais `VERCEL_TOKEN`, `VERCEL_PROJECT_ID` e `VERCEL_SCOPE` no environment `production`.

## Release por Git (M5.29)

O workflow `deploy.yml` valida PRs sem publicar. Push em `main` publica staging e `workflow_dispatch` pode publicar staging ou production somente quando a variável de repositório `CLARICIA_DEPLOY_ENABLED=true`. Sem ela, o build valida e informa que o deploy está desativado. O job de cada ambiente usa GitHub Environment; configure aprovação obrigatória para `production` antes de ativar a flag. Deploy real depende do Bruno.

Configure `CLARICIA_DEPLOY_ENABLED` no repositório para ativar a publicação. Em cada GitHub Environment (`staging` e `production`), configure `NEXT_PUBLIC_ASSISTANT_URL` (HTTPS, terminada em `/assistant`), `CLARICIA_DOCS_ORIGIN` (origem HTTPS do site), `CLARICIA_DOCS_URL` (URL do site publicado), `RAILWAY_PROJECT_ID` e `RAILWAY_SERVICE_ID`. Em `staging`, configure também `RAILWAY_DOCS_SERVICE_ID`. `RAILWAY_TOKEN` fica apenas nos Environment secrets. O health é consultado em `/health` na mesma origem da URL embutida no artifact. No Railway, escolha `Dockerfile.mcp` para o serviço Claricia e `Dockerfile.docs` para o site staging, ambos com raiz de build em `pilot/`. Monte volume persistente em `/data` no serviço Claricia e configure `MCP_STATE_DIR=/data`; mantenha `ASSISTANT_BUDGET_FILE`, `FEEDBACK_FILE` e `SESSION_EVENTS_FILE` nesse volume. Configure `ASSISTANT_ALLOWED_ORIGINS` com as origens HTTPS exatas do staging e do GitHub Pages. As demais credenciais do MCP ficam só em variáveis privadas do Railway.

O build grava `release.json` público com SHA do commit, SHA do pacote imutável de guias e endereço público da Claricia; não coloque token nesses campos. O smoke falha se o endereço não estiver realmente no JS/HTML, se `/health` do serviço apontar para outra versão, ou se o site staging não servir o SHA esperado em `/ihelp-docs/release.json`. O site staging é publicado só depois do serviço compatível. O `/health` não expõe credenciais.

Para rollback, identifique no histórico do GitHub Actions a execução anterior com SHAs compatíveis. Restaure primeiro o deployment anterior do serviço Claricia e depois o deployment anterior do site staging no Railway; para GitHub Pages, reexecute o job de Pages daquela execução. Confira `/health` e `/ihelp-docs/release.json` contra o par de SHAs anterior. Não apague nem restaure `/data` automaticamente: o volume com drafts, audit, feedback e eventos sobrevive a restart e rollback de imagem. O pacote anterior permanece em `public/guides/<sha12>/`; confira também o `manifest.json` da versão restaurada. Faça backup do volume antes de uma recuperação que precise alterar estado.
