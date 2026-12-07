// Conversa contínua offline: provider é fixture que conta chamadas; nenhuma rede.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { answerQuestion } from './assistant-service.mjs';

const root = new URL('../', import.meta.url).pathname;
const campaigns = '/docs/principais-motivos-de-suporte/campanhas';
const explanation = 'Disparo é o envio da mensagem da campanha para os contatos escolhidos.';

/** Fixture de provider. `mode`: ok (resposta gravada), down (erro) ou wrong (a triagem escolhe outro guia). */
function provider(mode = 'ok') {
  const calls = [];
  return { calls, client: { responses: { create: async (request) => {
    const router = request.text?.format?.name === 'triagem_fechada';
    calls.push(router ? 'router' : request.text?.format?.name);
    if (mode === 'down') throw Object.assign(new Error('fixture fora do ar'), { status: 503 });
    const body = router ? { choice: mode === 'wrong' ? 'humano' : 'sem guia' }
      : request.text?.format?.name === 'resposta_documentacao'
        ? { answer: explanation, sections: [], steps: [{ text: 'Passo inventado pelo modelo.', actionId: null, imagePath: null }], code: null, sources: [], suggestions: ['Quer que eu te guie?'], resolution: 'complete', found: true }
        : { mentionsSource: false, unsupportedAction: false };
    return { status: 'completed', model: 'fixture', output_text: JSON.stringify(body), usage: { input_tokens: 1, output_tokens: 1 } };
  } } } };
}

/** Mesmo formato de `historyOf` do FAQ (path) e do widget do app (URL completa). */
function conversation(origin) {
  const turns = [];
  const prefix = origin === 'app' ? 'https://faq.ihelpchat.com/ihelp-docs' : '';
  return {
    async ask(question, options = {}) {
      const reply = await answerQuestion(root, question, { history: turns.slice(-6), origin, ...options });
      turns.push({ role: 'user', content: question }, { role: 'assistant', content: [reply.answer,
        ...(reply.sections ?? []).flatMap((section) => [section.title, ...section.items.map((item) => `- ${item}`)]),
        ...reply.steps.map((step, index) => `${index + 1}. ${step.text}`),
        ...reply.sources.map((source) => `Fonte usada: ${prefix}${source.path}`)].join('\n') });
      return reply;
    },
  };
}

const all = (await answerQuestion(root, 'Quero todos os passos: Como criar uma campanha?', { client: provider().client })).steps.map(({ text }) => text);
const texts = (reply) => reply.steps.map(({ text }) => text);

const profiles = [
  { name: 'perfil 40 anos, direto', origin: 'faq', accept: 'Sim, me guie passo a passo', done: 'Concluí este passo', doubts: ['O que é um disparo?'] },
  { name: 'perfil 50 anos, cauteloso', origin: 'app', accept: 'sim por favor', done: 'pronto', doubts: ['Por que preciso de um template?', 'Como confirmo que deu certo?'] },
  { name: 'perfil 60 anos, informal e sem pontuação', origin: 'app', accept: 'pode sim', done: 'feito',
    doubts: ['não entendi', 'o que significa disparo', 'pra que serve isso', 'posso fazer isso depois'] },
];

for (const profile of profiles) {
  await test(`${profile.name}: aceite determinístico, dúvida não reinicia`, async () => {
    const chat = conversation(profile.origin);
    const fixture = provider();
    await chat.ask('Como criar uma campanha?', { client: fixture.client });

    const before = fixture.calls.length;
    const first = await chat.ask(profile.accept, { client: fixture.client });
    assert.equal(fixture.calls.length, before, 'o aceite não chama o provider');
    assert.deepEqual(texts(first), [all[0]]);
    assert.equal(first.sources[0].path, campaigns);

    assert.deepEqual(texts(await chat.ask(profile.done, { client: fixture.client })), [all[1]]);
    assert.deepEqual(texts(await chat.ask(profile.done, { client: fixture.client })), [all[2]]);
    for (const doubt of profile.doubts) {
      const reply = await chat.ask(doubt, { client: fixture.client });
      assert.equal(reply.answer, explanation, doubt);
      assert.deepEqual(texts(reply), [all[2]], `dúvida mantém o passo atual: ${doubt}`);
      assert.deepEqual(reply.sources.map(({ path }) => path), [campaigns]);
      assert.deepEqual(reply.suggestions, ['Concluí este passo', 'Preciso de ajuda']);
    }
    const calls = fixture.calls.length;
    assert.deepEqual(texts(await chat.ask(profile.done, { client: fixture.client })), [all[3]], 'segue do passo seguinte');
    assert.equal(fixture.calls.length, calls);
  });
}

await test('provider fora do ar: guia anda e a dúvida não despeja nem perde o procedimento', async () => {
  const chat = conversation('app');
  await chat.ask('Como criar uma campanha?', { client: provider().client });
  const down = provider('down');
  assert.deepEqual(texts(await chat.ask('Sim, me guie passo a passo', { client: down.client })), [all[0]]);
  assert.deepEqual(texts(await chat.ask('Concluí este passo', { client: down.client })), [all[1]]);
  const doubt = await chat.ask('O que é um disparo?', { client: down.client });
  assert.deepEqual(texts(doubt), [all[1]]);
  assert.match(doubt.answer, /mesmo passo/);
  assert.equal(doubt.fallbackReason, 'provider_failed');
  assert.ok(doubt.actions.some(({ destination }) => destination === 'support'));
  assert.deepEqual(texts(await chat.ask('Concluí este passo', { client: down.client })), [all[2]]);
});

await test('triagem que erraria não desvia o aceite; lista completa também vem da mesma fonte', async () => {
  const chat = conversation('faq');
  await chat.ask('Como criar uma campanha?', { client: provider().client });
  const wrong = provider('wrong');
  const list = await chat.ask('Quero ver todos os passos', { client: wrong.client });
  assert.deepEqual(texts(list), all);
  assert.deepEqual(texts(await chat.ask('Sim, me guie passo a passo', { client: wrong.client })), [all[0]]);
  assert.deepEqual(wrong.calls, []);
});

await test('pedido de outra tarefa continua passando pela triagem', async () => {
  const chat = conversation('faq');
  const fixture = provider();
  await chat.ask('Como criar uma campanha?', { client: fixture.client });
  await chat.ask('Sim, me guie passo a passo', { client: fixture.client });
  const before = fixture.calls.length;
  await chat.ask('me guie para reconectar o canal pelo QR', { client: fixture.client });
  assert.ok(fixture.calls.slice(before).includes('router'));
});

const published = { guideId: 'reconectar-canal-qr', version: 1, mode: 'real' };
for (const origin of ['faq', 'app']) {
  await test(`guia publicado (${origin}): dúvida no meio não reinicia nem avança`, async () => {
    const fixture = provider();
    const started = await answerQuestion(root, 'Recomeçar', { guide: { ...published, stepId: 'abrir-canais' } });
    const second = await answerQuestion(root, 'Concluí este passo', { guide: started.guide });
    assert.equal(second.guide.stepId, 'conectar');
    // O widget do app não guarda stateToken.
    const state = origin === 'app' ? { ...published, stepId: 'conectar' } : second.guide;
    for (const doubt of ['O que é esse quadrado com pontinhos?', 'Como confirmo que deu certo?', 'Como é feito o código?', 'não entendi']) {
      const reply = await answerQuestion(root, doubt, { guide: state, origin, client: fixture.client });
      assert.equal(reply.answer, explanation, doubt);
      assert.deepEqual(reply.steps, [], doubt);
      assert.equal(reply.found, true);
      if (origin === 'app') {
        // Com `guide` + in_progress o widget esconde o texto da resposta e oferece o guia de novo.
        assert.equal(reply.guide, undefined);
        assert.notEqual(reply.resolution, 'in_progress');
      } else {
        assert.equal(reply.resolution, 'in_progress');
        assert.equal(reply.guide.stepId, 'conectar');
        assert.equal(reply.guide.stateToken, state.stateToken);
        assert.deepEqual(reply.guideChoices.map(({ id }) => id), ['apareceu', 'nao-apareceu']);
      }
    }
    assert.ok(!fixture.calls.includes('router'), 'a dúvida não passa pela triagem');
  });
}

await test('guia publicado: sem token válido a dúvida não cria progresso, e provider fora do ar preserva o passo', async () => {
  const state = { ...published, stepId: 'conectar', stateToken: 'forjado' };
  const reply = await answerQuestion(root, 'O que é isso?', { guide: state, client: provider('down').client });
  assert.match(reply.answer, /mesmo passo/);
  assert.equal(reply.guide.stepId, 'conectar');
  assert.equal(reply.guide.stateToken, undefined);
  assert.equal(reply.fallbackReason, 'provider_failed');
});

await test('latência: turnos determinísticos não esperam um provider que não responde', async () => {
  const chat = conversation('app');
  await chat.ask('Como criar uma campanha?', { client: provider().client });
  const hung = { responses: { create: () => new Promise(() => {}) } };
  const timings = [];
  for (const question of ['Sim, me guie passo a passo', 'Concluí este passo', 'Concluí este passo']) {
    const started = performance.now();
    await chat.ask(question, { client: hung });
    timings.push(Math.round(performance.now() - started));
  }
  console.log(`latência local sem provider (ms): ${timings.join(', ')}`);
  assert.ok(timings.every((ms) => ms < 30_000), String(timings));
});
