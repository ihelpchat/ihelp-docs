// Exceção de restauração em createReviewedPullRequest: pergunta pendente só passa se tudo é restauração; bloqueio nunca.
import assert from 'node:assert/strict';
import { createReviewedPullRequest } from './content-service.mjs';

const root = new URL('../', import.meta.url).pathname;
const page = (path, body, restore) => ({ article: { path, title: 'Consultar contato', body }, rendered: `${body}\n`,
  ...(restore === undefined ? {} : { restore }) });
// Endpoint sem fatos do código: a revisão devolve needs_information.
const pending = '## Exemplo\n\n```http\nGET https://apiv3.ihelpchat.com/api/v2/rota-sem-fatos/id-exemplo-1\n```\n\nExemplo fictício.';
const blocked = `${pending}\n\nVeja https://10.0.0.5/internal`;

const calls = [];
const oldFetch = globalThis.fetch;
const oldToken = process.env.GITHUB_TOKEN;
process.env.GITHUB_TOKEN = 'fixture-token';
globalThis.fetch = async (url, init = {}) => {
  const { origin, pathname } = new URL(url);
  assert.equal(origin, 'https://api.github.com', 'o teste não pode sair para a rede');
  const method = init.method ?? 'GET';
  calls.push({ method, pathname });
  if (pathname.includes('/git/ref/heads/')) return { ok: true, json: async () => ({ object: { sha: 'a'.repeat(40) } }) };
  if (method === 'GET' && pathname.includes('/contents/')) return { ok: false, status: 404, json: async () => ({}) };
  if (pathname.endsWith('/pulls')) return { ok: true, json: async () => ({ html_url: 'https://github.com/ihelpchat/ihelp-docs/pull/7' }) };
  return { ok: true, json: async () => ({}) };
};
const open = (items) => createReviewedPullRequest(root, items, [], 'service:restore-test', async () => {}, { exact: true });
const pulls = () => calls.filter(({ method, pathname }) => method === 'POST' && pathname.endsWith('/pulls')).length;
const refused = async (items, message, label) => {
  calls.length = 0;
  await assert.rejects(open(items), (error) => {
    assert.equal(error.code, 'PUBLIC_GATE', `${label}: ${error.code} ${error.message}`);
    assert.match(error.message, message, label);
    return true;
  }, label);
  assert.equal(pulls(), 0, `${label}: não abre PR`);
  assert.deepEqual(calls.filter(({ method }) => method !== 'GET'), [], `${label}: nenhuma escrita`);
};

try {
  const asks = /pede informação/u;
  // 1. Pergunta pendente sem restore em todos os itens: recusa.
  await refused([page('api/teste/nova', pending)], asks, 'página nova');
  await refused([page('api/teste/nova', pending, false)], asks, 'restore false');
  await refused([page('api/teste/antiga', pending, true), page('api/teste/nova', pending)], asks, 'pacote misto');

  // 2. Pergunta pendente com restore em todos: abre a PR.
  calls.length = 0;
  const opened = await open([page('api/teste/antiga', pending, true), page('api/teste/outra', pending, true)]);
  assert.equal(opened.url, 'https://github.com/ihelpchat/ihelp-docs/pull/7');
  assert.equal(pulls(), 1);

  // 3. Bloqueio da revisão vence a restauração.
  await refused([page('api/teste/antiga', blocked, true)], /URL ou host fora da API pública/iu, 'bloqueio com restore');
  console.log('exceção de restauração: ok');
} finally {
  globalThis.fetch = oldFetch;
  if (oldToken === undefined) delete process.env.GITHUB_TOKEN;
  else process.env.GITHUB_TOKEN = oldToken;
}
