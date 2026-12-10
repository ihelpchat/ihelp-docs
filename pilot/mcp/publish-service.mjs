import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { auditOperation, createReviewedPullRequest, githubRequest, isSafeRequestedBy, safeArticleList, SubmitArticleError } from './content-service.mjs';
import { assertPublicSubmit } from './public-submit-gate.mjs';
import { reconcileHumanUpdate } from './human-edits.mjs';

// Publicação direta de FAQ. O MCP nunca faz merge: abre a PR, que passa por revisão independente e lote.
// Depois do merge pelo lote, dispara o deploy de produção (site e assistente) e só marca "concluida"
// quando os dois servem um commit que contém o merge. A aprovação do environment production continua valendo.

const REVIEW_CONTEXT = 'lote/build-and-test'; // status que o lote grava no head da PR aprovada antes do merge
const AUTOMATIC_ACTOR = 'service:faq-publicador';
const PENDING = new Set(['aguardando_revisao', 'bloqueada', 'aguardando_deploy']);
const SAFE_ID = /^[a-f0-9]{32}$/u;
const SAFE_PAGE = /^(docs|api|blog|tutoriais)(?:\/[a-z0-9][a-z0-9-]*)+$/u;

const fail = (code, message) => { throw new SubmitArticleError(code, message); };
const stateRoot = (root) => process.env.MCP_STATE_DIR ?? root;
const directoryOf = (root) => join(stateRoot(root), '.publicacoes');
const repository = () => `/repos/${process.env.GITHUB_REPOSITORY ?? 'ihelpchat/ihelp-docs'}`;
const baseBranch = () => process.env.GITHUB_BASE_BRANCH ?? 'main';
const fileOf = (path) => `pilot/content/docs/${path}.mdx`;
const unmarked = (text) => text === null ? null : text.replace(/^mcpGeneratedSha:.*\n/mu, '');
const now = () => new Date().toISOString();

async function fileAt(path, ref) {
  const file = await githubRequest(`${repository()}/contents/${path}?ref=${encodeURIComponent(ref)}`, {}, true);
  return file ? Buffer.from(file.content.replaceAll('\n', ''), 'base64').toString('utf8') : null;
}

async function save(root, record) {
  await mkdir(directoryOf(root), { recursive: true, mode: 0o700 });
  const target = join(directoryOf(root), `${record.id}.json`);
  await writeFile(`${target}.tmp`, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
  await rename(`${target}.tmp`, target);
}

async function load(root, id) {
  if (!SAFE_ID.test(id ?? '')) fail('PUBLICATION_NOT_FOUND', 'Publicação não encontrada');
  try { return JSON.parse(await readFile(join(directoryOf(root), `${id}.json`), 'utf8')); }
  catch (error) {
    if (error.code === 'ENOENT') fail('PUBLICATION_NOT_FOUND', 'Publicação não encontrada');
    throw error;
  }
}

async function records(root) {
  const names = await readdir(directoryOf(root)).catch((error) => { if (error.code === 'ENOENT') return []; throw error; });
  return Promise.all(names.filter((name) => name.endsWith('.json')).map((name) => load(root, name.slice(0, -5))));
}

// Uma operação por vez no processo: o intervalo automático e uma chamada manual não disparam dois deploys.
let queue = Promise.resolve();
const serialized = (work) => {
  const result = queue.then(work);
  queue = result.catch(() => {});
  return result;
};

async function note(root, record, actor, evento, detalhe) {
  record.eventos.push({ em: now(), ator: actor, evento, ...(detalhe ? { detalhe } : {}) });
  await save(root, record);
  await auditOperation(root, { actor, operation: `faq_${record.tipo}`, target: record.arquivos.map(({ path }) => path), result: evento, reference: record.pr?.branch });
}

// Reversão que ainda vale: nem cancelada nem, ela própria, desfeita.
const reversalOf = async (root, id) => (await records(root))
  .find((record) => record.reverteDe === id && !['cancelada', 'revertida'].includes(record.estado));

const view = ({ arquivos, ...record }) => ({ ...record, paginas: arquivos.map(({ path }) => path) });

function requireActor(actor) {
  if (!isSafeRequestedBy(actor)) fail('INVALID_REQUESTED_BY', 'requestedBy deve ser um ID opaco user: ou service: sem dados pessoais');
}
const requireSwitch = () => {
  if (process.env.PUBLISH_ENABLED !== 'true') fail('PUBLISH_DISABLED', 'Publicação desligada neste serviço (PUBLISH_ENABLED)');
  // Sem os dois endereços não há como provar que publicou.
  if (!process.env.PUBLISH_SITE_URL || !process.env.PUBLISH_ASSISTANT_URL) fail('PUBLISH_DISABLED', 'Configure PUBLISH_SITE_URL e PUBLISH_ASSISTANT_URL');
};

async function openPublication(root, { tipo, actor, changes, revisao, reverteDe, positions }) {
  requireSwitch();
  const items = changes.filter(({ depois }) => depois !== null).map(({ path, depois, article, restore }) =>
    ({ article: article ?? { path, title: basename(path), body: depois }, rendered: depois, restore }));
  const deletes = changes.filter(({ depois }) => depois === null).map(({ path }) => path);
  const arquivos = [];
  for (const { path, antes, depois } of changes) {
    let posicao;
    if (depois === null) {
      const meta = await fileAt(`pilot/content/docs/${dirname(path)}/meta.json`, baseBranch());
      const index = meta ? JSON.parse(meta).pages?.indexOf(basename(path)) : -1;
      if (index >= 0) posicao = index;
    }
    arquivos.push({ path, antes, depois, ...(posicao !== undefined ? { posicao } : {}) });
  }
  const id = randomBytes(16).toString('hex');
  const names = arquivos.map(({ path }) => path).join(', ');
  const pull = await createReviewedPullRequest(root, items, deletes, actor, async () => {}, {
    exact: true, expected: new Map(changes.map(({ path, antes }) => [path, antes])), positions,
    title: `docs: ${tipo} ${arquivos.length === 1 ? arquivos[0].path : `${arquivos.length} páginas`}`,
    body: `Publicação direta pelo MCP. Precisa de revisão independente e entra pelo lote; o merge dispara o deploy de site e assistente.\n\nPáginas: ${names}\n\nAudit MCP: actor=${actor}; at=${now()}; operation=faq_${tipo}; publicacao=${id}${reverteDe ? `; reverte=${reverteDe}` : ''}`,
  });
  const number = Number(/\/pull\/(\d+)$/u.exec(pull.url ?? '')?.[1]);
  if (!number) fail('SUBMIT_FAILED', 'GitHub não confirmou a PR');
  const record = { id, tipo, ator: actor, criadaEm: now(), estado: 'aguardando_revisao', ...(revisao ? { revisao } : {}),
    ...(reverteDe ? { reverteDe } : {}), base: baseBranch(), pr: { numero: number, url: pull.url, branch: pull.branch }, arquivos, eventos: [] };
  await note(root, record, actor, 'pr_aberta', pull.url);
  return view(record);
}

/** Sem revisao só valida; com a revisao exata do que foi validado, abre a PR. */
async function submit(root, tipo, actor, changes, revisao, extra = {}) {
  const current = createHash('sha256').update(JSON.stringify(changes.map(({ path, antes, depois }) => [path, antes, unmarked(depois)]))).digest('hex');
  if (!revisao) return { estado: 'validada', revisao: current,
    arquivos: changes.map(({ path, antes, depois }) => ({ path, operacao: depois === null ? 'remover' : antes === null ? 'criar' : 'atualizar', mdx: depois })) };
  const repeated = (await records(root)).find((record) => record.revisao === revisao && record.estado === 'aguardando_revisao');
  if (repeated) return view(repeated);
  if (revisao !== current) fail('REVISION_MISMATCH', 'A revisão não corresponde ao conteúdo validado ou a base mudou; valide de novo');
  return openPublication(root, { tipo, actor, changes, revisao, ...extra });
}

export function publish(root, { articles, revisao, requestedBy, confirmations }) {
  return serialized(async () => {
    requireActor(requestedBy);
    if (!articles?.length) fail('INVALID_PACKAGE', 'Envie ao menos um artigo');
    let items;
    let gate;
    try {
      items = safeArticleList(articles);
      gate = await assertPublicSubmit(root, items, [], { request: { confirmations } });
    } catch (error) {
      if (error instanceof SubmitArticleError) throw error;
      fail(error?.code === 'PUBLIC_GATE' ? 'PUBLIC_GATE' : 'INVALID_PACKAGE', error.message);
    }
    if (gate.status === 'needs_information') return gate;
    if (gate.reviewRequired) fail('PROOF_REQUIRED', 'Guia exige prova manual; use docs_submit_package');
    const changes = [];
    for (const { article, rendered } of items) {
      if (article.body.includes('<AConfirmar>')) fail('PENDING_CLAIMS', `Há frase a confirmar em ${article.path}`);
      const antes = await fileAt(fileOf(article.path), baseBranch());
      let depois = rendered;
      if (antes !== null) {
        const reconciled = await reconcileHumanUpdate(root, `content/docs/${article.path}.mdx`, rendered, antes);
        if (reconciled.status !== 'update') fail('HUMAN_EDIT', `Edição humana preservada em ${article.path}; revise por docs_submit_package`);
        depois = reconciled.content;
      }
      if (unmarked(depois) === unmarked(antes)) fail('NOTHING_TO_PUBLISH', `Nada muda em ${article.path}`);
      changes.push({ path: article.path, article, antes, depois });
    }
    return submit(root, 'publicar', requestedBy, changes, revisao);
  });
}

export function unpublish(root, { paths, revisao, requestedBy }) {
  return serialized(async () => {
    requireActor(requestedBy);
    if (!paths?.length || paths.length > 8 || new Set(paths).size !== paths.length || !paths.every((path) => SAFE_PAGE.test(path)))
      fail('INVALID_PACKAGE', 'Informe de 1 a 8 caminhos de página, sem repetir');
    const matrix = JSON.parse(await readFile(join(root, 'architecture/coverage-matrix.json'), 'utf8'));
    const covered = new Set(matrix.flatMap((row) => row.docs));
    const changes = [];
    for (const path of paths) {
      const antes = await fileAt(fileOf(path), baseBranch());
      if (antes === null) fail('ARTICLE_NOT_FOUND', `Artigo não encontrado: ${path}`);
      if (/^manual:\s*true\s*$/mu.test(antes) || /^guideId:/mu.test(antes)) fail('PROTECTED_PAGE', `Página manual ou de guia não sai pela publicação direta: ${path}`);
      if (covered.has(`/${path}`) || covered.has(`/${path.replace(/\/index$/u, '')}`))
        fail('IN_COVERAGE_MATRIX', `${path} está na matriz de cobertura; ajuste a matriz por PR antes de despublicar`);
      changes.push({ path, antes, depois: null });
    }
    try { await assertPublicSubmit(root, [], paths); }
    catch (error) { fail(error?.code === 'PUBLIC_GATE' ? 'PUBLIC_GATE' : 'INVALID_PACKAGE', error.message); }
    return submit(root, 'despublicar', requestedBy, changes, revisao);
  });
}

export function revert(root, { publicacao, requestedBy }) {
  return serialized(async () => {
    requireActor(requestedBy);
    requireSwitch();
    const original = await load(root, publicacao);
    await advance(root, original, requestedBy, { dispatch: false });
    if (original.estado === 'cancelada') fail('NOT_REVERSIBLE', 'A publicação já foi cancelada');
    if (original.estado === 'aguardando_revisao') {
      await githubRequest(`${repository()}/pulls/${original.pr.numero}`, { method: 'PATCH', body: JSON.stringify({ state: 'closed' }) });
      original.estado = 'cancelada';
      await note(root, original, requestedBy, 'cancelada', 'PR fechada antes do merge');
      return view(original);
    }
    const repeated = await reversalOf(root, original.id);
    if (repeated) return view(repeated);
    const changes = [];
    const positions = new Map();
    for (const { path, antes, depois, posicao } of original.arquivos) {
      const current = await fileAt(fileOf(path), baseBranch());
      if (current !== depois) fail('REVERT_CONFLICT', `${path} mudou depois da publicação; reverta por PR manual`);
      changes.push({ path, antes: current, depois: antes, restore: true });
      if (posicao !== undefined) positions.set(`${dirname(path)}/${basename(path)}`, posicao);
    }
    const result = await openPublication(root, { tipo: 'reverter', actor: requestedBy, changes, reverteDe: original.id, positions });
    await note(root, original, requestedBy, 'reversao_aberta', result.pr.url);
    return result;
  });
}

const dispatchDeploy = () => githubRequest(`${repository()}/actions/workflows/deploy.yml/dispatches`, {
  method: 'POST', body: JSON.stringify({ ref: baseBranch(), inputs: { target: 'production' } }),
});

async function servedSha(url) {
  try {
    const response = await fetch(url, { headers: { 'Cache-Control': 'no-cache' }, redirect: 'error', signal: AbortSignal.timeout(10_000) });
    const sha = response.ok ? (await response.json()).codeSha : null;
    return /^[a-f0-9]{40}$/u.test(sha ?? '') ? sha : null;
  } catch { return null; }
}

// Vale o próprio merge ou um commit que descende dele (outro merge pode ter entrado depois).
async function contains(served, mergeSha) {
  if (!served) return false;
  if (served === mergeSha) return true;
  const compared = await githubRequest(`${repository()}/compare/${mergeSha}...${served}`, {}, true);
  return ['ahead', 'identical'].includes(compared?.status);
}

async function live(record) {
  const site = process.env.PUBLISH_SITE_URL.replace(/\/$/u, '');
  return {
    site: await contains(await servedSha(`${site}/release.json`), record.mergeSha),
    assistente: await contains(await servedSha(new URL('/health', process.env.PUBLISH_ASSISTANT_URL)), record.mergeSha),
  };
}

async function advance(root, record, actor, { redisparar = false, dispatch = true } = {}) {
  if (!PENDING.has(record.estado)) return;
  if (record.estado !== 'aguardando_deploy') {
    const pull = await githubRequest(`${repository()}/pulls/${record.pr.numero}`);
    if (!pull.merged) {
      if (pull.state === 'closed') {
        record.estado = 'cancelada';
        await note(root, record, actor, 'cancelada', 'PR fechada sem merge');
      }
      return;
    }
    record.mergeSha = pull.merge_commit_sha;
    // A revisão pode ter ajustado o texto: a reversão compara com o que de fato entrou, mesmo bloqueada.
    for (const file of record.arquivos) file.depois = await fileAt(fileOf(file.path), record.mergeSha);
    const checks = await githubRequest(`${repository()}/commits/${pull.head.sha}/status`);
    if (pull.base.ref !== record.base || !checks.statuses?.some((check) => check.context === REVIEW_CONTEXT && check.state === 'success')) {
      if (record.estado !== 'bloqueada') {
        record.estado = 'bloqueada';
        await note(root, record, actor, 'bloqueada', `merge sem ${REVIEW_CONTEXT} verde no head ${pull.head.sha.slice(0, 7)}; deploy não disparado`);
      }
      return;
    }
    record.estado = 'aguardando_deploy';
    await note(root, record, actor, 'merge_pelo_lote', record.mergeSha);
  }
  // Com reversão aberta, não dispara deploy nem conclui: um commit descendente também contém o merge.
  const reversal = await reversalOf(root, record.id);
  if (reversal?.estado === 'concluida') {
    record.estado = 'revertida';
    await note(root, record, actor, 'revertida', `desfeita pela publicação ${reversal.id}`);
    return;
  }
  if (reversal) return save(root, record);
  if (!process.env.PUBLISH_SITE_URL || !process.env.PUBLISH_ASSISTANT_URL) return;
  record.noAr = await live(record);
  if (record.noAr.site && record.noAr.assistente) {
    record.estado = 'concluida';
    record.publicadaEm = now();
    await note(root, record, actor, 'concluida', 'site e assistente servem o merge');
    return;
  }
  await save(root, record);
  if (dispatch && process.env.PUBLISH_ENABLED === 'true' && (!record.deployEm || redisparar)) {
    await dispatchDeploy();
    record.deployEm = now();
    await note(root, record, actor, 'deploy_disparado', 'deploy.yml target=production; aguarda aprovação do environment');
  }
}

export function status(root, { publicacao, redisparar = false, requestedBy }) {
  return serialized(async () => {
    requireActor(requestedBy);
    if (!publicacao) return { publicacoes: (await records(root)).sort((a, b) => b.criadaEm.localeCompare(a.criadaEm)).slice(0, 50)
      .map(({ id, tipo, estado, ator, criadaEm, arquivos }) => ({ id, tipo, estado, ator, criadaEm, paginas: arquivos.map(({ path }) => path) })) };
    const record = await load(root, publicacao);
    await advance(root, record, requestedBy, { redisparar });
    return view(record);
  });
}

export function advancePending(root) {
  return serialized(async () => {
    for (const record of (await records(root)).filter(({ estado }) => PENDING.has(estado))) {
      try { await advance(root, record, AUTOMATIC_ACTOR); }
      catch { console.error(`Publicação ${record.id} não avançou`); }
    }
  });
}
