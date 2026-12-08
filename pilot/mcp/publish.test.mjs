// Publicação direta ponta a ponta, sem rede: GitHub, site e assistente em memória; gate, PR e busca do widget reais.
import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { advancePending, publish, revert, status, unpublish } from './publish-service.mjs';
import { retrieveContext } from './assistant-service.mjs';

const source = new URL('../', import.meta.url).pathname;
const work = await mkdtemp(join(tmpdir(), 'faq-publicacao-'));
// "root" é a imagem em execução: o assistente só enxerga o que está nela até o próximo deploy.
const root = join(work, 'imagem');
await cp(join(source, 'content/docs'), join(root, 'content/docs'), { recursive: true });
await cp(join(source, 'architecture'), join(root, 'architecture'), { recursive: true });
await cp(join(source, 'public/img'), join(root, 'public/img'), { recursive: true });

// Prefixo com letra, como num SHA real; a ordem numérica continua valendo para o compare falso.
const sha = (n) => `a${n.toString(16).padStart(39, '0')}`;
let commits = 1;
const branches = new Map([['main', new Map()]]); // só diferenças sobre o disco original; null = removido
const pulls = [];
const checks = new Map();
const dispatches = [];
const served = { site: sha(1), assistant: sha(1) };
const read = async (branch, path) => {
  if (branches.get(branch).has(path)) return branches.get(branch).get(path);
  return readFile(join(source, path.replace(/^pilot\//u, '')), 'utf8').catch(() => null);
};
const reply = (body, status = 200) => ({ ok: status < 300, status, json: async () => body });
const oldFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  const { hostname, pathname, searchParams } = new URL(url);
  const method = init.method ?? 'GET';
  const sent = init.body ? JSON.parse(init.body) : null;
  if (hostname === 'site.example.test') return reply({ codeSha: served.site });
  if (hostname === 'assistant.example.test') return reply({ codeSha: served.assistant });
  assert.equal(hostname, 'api.github.com', 'o teste não pode sair para a rede');
  const rest = decodeURIComponent(pathname.replace('/repos/ihelpchat/ihelp-docs/', ''));
  assert.ok(!rest.endsWith('/merge'), 'o MCP nunca faz merge');
  if (rest.startsWith('git/ref/heads/')) return reply({ object: { sha: sha(commits) } });
  if (rest === 'git/refs' && method === 'POST') { branches.set(sent.ref.replace('refs/heads/', ''), new Map(branches.get('main'))); return reply({}); }
  if (rest.startsWith('contents/')) {
    const path = rest.slice('contents/'.length);
    if (method === 'GET') {
      const text = await read(searchParams.get('ref') ?? 'main', path);
      return text === null ? reply({}, 404) : reply({ sha: 'blob', content: Buffer.from(text).toString('base64') });
    }
    branches.get(sent.branch).set(path, method === 'DELETE' ? null : Buffer.from(sent.content, 'base64').toString('utf8'));
    return reply({});
  }
  if (rest === 'pulls' && method === 'POST') {
    const number = pulls.length + 1;
    pulls.push({ number, state: 'open', merged: false, base: { ref: sent.base }, head: { ref: sent.head, sha: sha(1000 + number) }, body: sent.body });
    return reply({ html_url: `https://github.com/ihelpchat/ihelp-docs/pull/${number}` });
  }
  if (rest.startsWith('pulls/')) {
    const pull = pulls[Number(rest.split('/')[1]) - 1];
    if (method === 'PATCH') Object.assign(pull, sent);
    return reply(pull);
  }
  if (rest.startsWith('commits/')) return reply({ statuses: checks.get(rest.split('/')[1]) ?? [] });
  if (rest.startsWith('compare/')) {
    const [from, to] = rest.slice('compare/'.length).split('...');
    return reply({ status: BigInt(`0x${to}`) >= BigInt(`0x${from}`) ? 'ahead' : 'behind' });
  }
  if (rest === 'actions/workflows/deploy.yml/dispatches') { dispatches.push(sent); return { ok: true, status: 204, json: async () => { throw new Error('204 sem corpo'); } }; }
  throw new Error(`GitHub inesperado: ${method} ${rest}`);
};
// Leitura por commit de merge (ref = sha) devolve a base.
const originalGet = branches.get.bind(branches);
branches.get = (name) => originalGet(/^[a-f0-9]{40}$/u.test(name) ? 'main' : name);

// Simula o lote: status verde no head aprovado e squash na base.
function mergeByLote(number, { green = true } = {}) {
  const pull = pulls[number - 1];
  if (green) checks.set(pull.head.sha, [{ context: 'lote/build-and-test', state: 'success' }]);
  const main = originalGet('main');
  for (const [path, text] of originalGet(pull.head.ref)) main.set(path, text);
  Object.assign(pull, { merged: true, state: 'closed', merge_commit_sha: sha(++commits) });
}
// Simula o deploy aprovado: o serviço do assistente ganha uma imagem nova com o content/ da base.
async function deploy(target) {
  served[target] = sha(commits);
  if (target !== 'assistant') return;
  for (const [path, text] of originalGet('main')) {
    const file = join(root, path.replace(/^pilot\//u, ''));
    if (text === null) await rm(file, { force: true });
    else { await mkdir(dirname(file), { recursive: true }); await writeFile(file, text); }
  }
}

const env = { PUBLISH_ENABLED: 'true', PUBLISH_SITE_URL: 'https://site.example.test/ihelp-docs', PUBLISH_ASSISTANT_URL: 'https://assistant.example.test/assistant',
  GITHUB_TOKEN: 'fixture-token', GITHUB_REPOSITORY: 'ihelpchat/ihelp-docs', GITHUB_BASE_BRANCH: 'main', MCP_STATE_DIR: join(work, 'estado') };
const oldEnv = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
Object.assign(process.env, env);

const requestedBy = 'user:autora';
const body = 'Abra Contatos no menu lateral. Confira a lista antes de continuar. Selecione a opção de importar. Revise o arquivo escolhido e confirme as colunas. Corrija as linhas inválidas antes de concluir. Aguarde o resultado aparecer na tela. Pesquise um contato recém cadastrado para confirmar o sucesso. Se o contato não aparecer, revise o número do girassolzinho e repita apenas a linha corrigida.';
const path = 'docs/principais-motivos-de-suporte/importar-girassolzinho';
const article = { path, title: 'Importar a planilha girassolzinho', description: 'Passo a passo público para importar a planilha girassolzinho no iHelp.', source: 'produto', contentType: 'tutorial', body };
const retrievable = async () => (await retrieveContext(root, 'como importar girassolzinho')).some((item) => item.path === `/${path}`);
const metaPath = `pilot/content/docs/${dirname(path)}/meta.json`;
const menu = async () => JSON.parse(await read('main', metaPath)).pages;
const code = (expected) => (error) => { assert.equal(error.code, expected, error.message); return true; };

try {
  // Inválido é recusado sem nenhuma escrita.
  for (const [bad, expected] of [
    [{ ...article, body: 'curto demais' }, 'INVALID_PACKAGE'],
    [{ ...article, body: `${body}\n\n<AConfirmar>talvez</AConfirmar>` }, 'PENDING_CLAIMS'],
    [{ ...article, body: `${body}\n\n[Veja](/docs/nao-existe).` }, 'PUBLIC_GATE'],
    [{ ...article, body: `${body}\n\nsenha: SuperSecreta123!` }, 'CREDENTIAL'],
  ]) {
    await assert.rejects(publish(root, { articles: [bad], requestedBy }), (error) => {
      assert.ok([expected, 'INVALID_PACKAGE', 'PUBLIC_GATE'].includes(error.code), `${expected}: ${error.code} ${error.message}`);
      return true;
    });
  }
  assert.equal(pulls.length, 0);

  const checked = await publish(root, { articles: [article], requestedBy });
  assert.equal(checked.estado, 'validada');
  assert.equal(checked.arquivos[0].operacao, 'criar');
  assert.equal(pulls.length, 0, 'validar não escreve');
  await assert.rejects(publish(root, { articles: [article], revisao: 'f'.repeat(64), requestedBy }), code('REVISION_MISMATCH'));
  process.env.PUBLISH_ENABLED = 'false';
  await assert.rejects(publish(root, { articles: [article], revisao: checked.revisao, requestedBy }), code('PUBLISH_DISABLED'));
  process.env.PUBLISH_ENABLED = 'true';

  // Publicar só abre a PR; sem revisão nada vai ao ar.
  const opened = await publish(root, { articles: [article], revisao: checked.revisao, requestedBy });
  assert.equal(opened.estado, 'aguardando_revisao');
  assert.equal((await publish(root, { articles: [article], revisao: checked.revisao, requestedBy })).id, opened.id, 'repetir não abre outra PR');
  assert.equal(pulls.length, 1);
  assert.equal((await status(root, { publicacao: opened.id, requestedBy })).estado, 'aguardando_revisao');
  assert.equal(dispatches.length, 0);
  assert.equal(await retrievable(), false);

  // Merge fora do lote não dispara deploy.
  mergeByLote(1, { green: false });
  assert.equal((await status(root, { publicacao: opened.id, requestedBy })).estado, 'bloqueada');
  assert.equal(dispatches.length, 0);
  // Mesmo bloqueada, dá para desfazer o que entrou (e a PR de reversão não dispara o deploy do que se quer tirar).
  const early = await revert(root, { publicacao: opened.id, requestedBy });
  assert.equal(early.reverteDe, opened.id);
  assert.equal(dispatches.length, 0);
  await revert(root, { publicacao: early.id, requestedBy });

  // Com o lote verde, o serviço dispara sozinho o deploy completo (uma vez).
  checks.set(pulls[0].head.sha, [{ context: 'lote/build-and-test', state: 'success' }]);
  await advancePending(root);
  await advancePending(root);
  assert.deepEqual(dispatches, [{ ref: 'main', inputs: { target: 'production' } }]);

  // Site no ar sem o assistente atualizado ainda não é publicação concluída.
  await deploy('site');
  const half = await status(root, { publicacao: opened.id, requestedBy });
  assert.equal(half.estado, 'aguardando_deploy');
  assert.deepEqual(half.noAr, { site: true, assistente: false });
  assert.equal(await retrievable(), false);
  await deploy('assistant');
  const done = await status(root, { publicacao: opened.id, requestedBy });
  assert.equal(done.estado, 'concluida');
  assert.equal(await retrievable(), true, 'o widget recupera o artigo publicado');
  assert.ok((await menu()).includes('importar-girassolzinho'), 'aparece no menu');
  // O build do site exige string: SHA só com dígitos seria lido como número pelo YAML.
  const [, frontmatter] = (await read('main', `pilot/content/docs/${path}.mdx`)).split('---\n');
  assert.equal(typeof parseYaml(frontmatter).mcpGeneratedSha, 'string', 'mcpGeneratedSha precisa ser string');
  // PUBLISH_PROOF_DIR guarda os arquivos que entraram na base, para a prova de layout (next build).
  if (process.env.PUBLISH_PROOF_DIR) for (const [file, text] of originalGet('main')) {
    await mkdir(dirname(join(process.env.PUBLISH_PROOF_DIR, file)), { recursive: true });
    await writeFile(join(process.env.PUBLISH_PROOF_DIR, file), text);
  }

  // Audit: quem, quando e o quê.
  assert.equal(done.ator, requestedBy);
  assert.deepEqual(done.eventos.map(({ evento }) => evento), ['pr_aberta', 'bloqueada', 'reversao_aberta', 'merge_pelo_lote', 'deploy_disparado', 'concluida']);
  assert.ok(done.eventos.every(({ em, ator }) => !Number.isNaN(Date.parse(em)) && ator));
  const audit = (await readFile(join(work, 'estado/.audit/docs-submissions.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
  assert.ok(audit.some((line) => line.operation === 'faq_publicar' && line.actor === requestedBy && line.result === 'pr_aberta' && line.at));
  assert.ok(audit.some((line) => line.actor === 'service:faq-publicador' && line.result === 'deploy_disparado'));

  // Despublicação: página sai do menu e do widget.
  await assert.rejects(unpublish(root, { paths: ['docs/sobre-o-sistema/crm/index'], requestedBy }), code('IN_COVERAGE_MATRIX'));
  await assert.rejects(unpublish(root, { paths: ['docs/nao-existe'], requestedBy }), code('ARTICLE_NOT_FOUND'));
  const published = await read('main', `pilot/content/docs/${path}.mdx`);
  // Põe outro item depois para provar que a reversão devolve a posição.
  originalGet('main').set(metaPath, `${JSON.stringify({ ...JSON.parse(await read('main', metaPath)), pages: [...await menu(), 'usuario-acesso-extra'] }, null, 2)}\n`);
  const order = await menu();
  const removal = await unpublish(root, { paths: [path], requestedBy });
  const removing = await unpublish(root, { paths: [path], revisao: removal.revisao, requestedBy });
  assert.equal(removing.estado, 'aguardando_revisao');
  mergeByLote(3);
  await advancePending(root);
  await deploy('site'); await deploy('assistant');
  assert.equal((await status(root, { publicacao: removing.id, requestedBy })).estado, 'concluida');
  assert.equal(await retrievable(), false, 'despublicado não é mais recuperado');
  assert.ok(!(await menu()).includes('importar-girassolzinho'));

  // Reversão: outra PR, com os mesmos bytes e a mesma posição, pelo mesmo fluxo.
  const undo = await revert(root, { publicacao: removing.id, requestedBy: 'user:revisora' });
  assert.equal(undo.reverteDe, removing.id);
  assert.equal(undo.ator, 'user:revisora');
  assert.equal((await revert(root, { publicacao: removing.id, requestedBy })).id, undo.id, 'reverter duas vezes não duplica');
  assert.equal(await retrievable(), false, 'reversão também espera revisão');
  mergeByLote(4);
  await advancePending(root);
  await deploy('site'); await deploy('assistant');
  await advancePending(root);
  assert.equal(await retrievable(), true);
  assert.equal(await read('main', `pilot/content/docs/${path}.mdx`), published);
  assert.deepEqual(await menu(), order);

  // Página mexida depois da publicação não é revertida por cima.
  originalGet('main').set(`pilot/content/docs/${path}.mdx`, `${published}\nAjuste humano.\n`);
  await assert.rejects(revert(root, { publicacao: opened.id, requestedBy }), code('REVERT_CONFLICT'));

  // Antes do merge, reverter só fecha a PR.
  const other = { ...article, path: `${path}-dois` };
  const draft = await publish(root, { articles: [other], requestedBy });
  const pending = await publish(root, { articles: [other], revisao: draft.revisao, requestedBy });
  assert.equal((await revert(root, { publicacao: pending.id, requestedBy })).estado, 'cancelada');
  assert.equal(pulls.at(-1).state, 'closed');

  // Reversão aberta segura o deploy e o estado da publicação já mergeada pelo lote.
  const open = async (suffix) => {
    const item = { ...article, path: `${path}-${suffix}` };
    const valid = await publish(root, { articles: [item], requestedBy });
    const record = await publish(root, { articles: [item], revisao: valid.revisao, requestedBy });
    mergeByLote(record.pr.numero);
    return record;
  };
  const state = async ({ id }, extra) => (await status(root, { publicacao: id, requestedBy, ...extra })).estado;
  await advancePending(root);
  const held = await open('retida');
  const holding = await revert(root, { publicacao: held.id, requestedBy });
  const before = dispatches.length;
  await advancePending(root);
  assert.equal(await state(held, { redisparar: true }), 'aguardando_deploy');
  assert.equal(dispatches.length, before, 'reversão aberta não dispara o deploy da publicação');
  await deploy('site'); await deploy('assistant'); // deploy de terceiros leva um descendente do merge
  await advancePending(root);
  assert.equal(await state(held), 'aguardando_deploy', 'não conclui com reversão aberta');
  // Reversão cancelada libera a publicação.
  pulls[holding.pr.numero - 1].state = 'closed';
  await advancePending(root); await advancePending(root);
  assert.equal(await state(held), 'concluida');
  // Reversão que vai ao ar encerra a original como revertida, sem passar por concluida.
  const undone = await open('revertida');
  const undoing = await revert(root, { publicacao: undone.id, requestedBy });
  mergeByLote(undoing.pr.numero);
  await advancePending(root);
  await deploy('site'); await deploy('assistant');
  await advancePending(root); await advancePending(root);
  assert.equal(await state(undoing), 'concluida');
  const final = await status(root, { publicacao: undone.id, requestedBy });
  assert.equal(final.estado, 'revertida');
  assert.ok(!final.eventos.some(({ evento }) => ['concluida', 'deploy_disparado'].includes(evento)));

  // Edição de página sem histórico do MCP continua protegida (M5.60).
  await assert.rejects(publish(root, { articles: [{ ...article, path: 'docs/principais-duvidas' }], requestedBy }), code('HUMAN_EDIT'));
  console.log('publicação direta: ok');
} finally {
  globalThis.fetch = oldFetch;
  for (const [key, value] of Object.entries(oldEnv)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  await rm(work, { recursive: true, force: true });
}
