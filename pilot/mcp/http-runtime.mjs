import { createServer } from 'node:http';
import { createHash, timingSafeEqual, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isIP } from 'node:net';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { buildServer } from './server.mjs';
import { installCaptureRejectionSafety } from './capture-process-safety.mjs';
import { answerQuestion } from './assistant-service.mjs';
import { normalizeFeedback, saveFeedback, summarizeFeedback } from './feedback-service.mjs';
import { sanitizeWidgetContext, sanitizeActor } from './real-state.mjs';
import { saveSessionEvent, pruneSessionEvents } from './session-events.mjs';
import { saveConversation, listConversations, pruneConversations, summarizeConversations } from './conversation-log.mjs';
import { adminPage, adminLoginPage } from './conversation-admin.mjs';
import { topicForQuestion, routerSelfCheck } from './closed-router.mjs';
import { budgetState } from './provider-budget.mjs';
import { actionForQuestion, issueForQuestion } from './gap-classification.mjs';
import { parseAssistantRequest } from '../architecture/conversation-v1.mjs';
import { publishedPathOrNull } from './published-paths.mjs';
import { opaqueId } from './opaque-id.mjs';
import { authenticate, requestIdentity } from './access-control.mjs';
import { conversationsRetentionDays, mcpCredentialsFromEnv, envCompatibility, productCheckoutRefreshHours } from './env-compat.mjs';
import { readProductCheckoutState, restoreProductCheckouts, initializeProductCheckouts } from './product-checkouts.mjs';
import { syncBusinessContext } from './business-context-sync.mjs';
import { widgetConfigFromEnv, widgetConfigFor, companyFromQuery } from './widget-config.mjs';

installCaptureRejectionSafety();
const credentials = mcpCredentialsFromEnv();
const widgetConfig = widgetConfigFromEnv();

const mcpHandler = createMcpHandler(() => buildServer());
const handler = toNodeHandler(mcpHandler);
const port = Number(process.env.PORT ?? 3100);
const root = process.env.DOCS_ROOT ?? new URL('../', import.meta.url).pathname;
const stateDir = process.env.MCP_STATE_DIR ?? '/data';
const hasExternalCheckouts = Boolean(process.env[envCompatibility.localCheckouts.frontend] || process.env[envCompatibility.localCheckouts.backend]);
const checkoutToken = process.env[envCompatibility.githubReadToken.current];
if (!process.env.BUSINESS_CONTEXT_DIR) {
  const businessDirectory = join(stateDir, 'business-context/current');
  // A cópia no volume continua disponível quando o token de leitura não está configurado.
  try {
    await readFile(join(businessDirectory, 'geral.md'));
    process.env.BUSINESS_CONTEXT_DIR = businessDirectory;
  } catch { /* ainda não há geração privada */ }
  if (checkoutToken && process.env.RAILWAY_ENVIRONMENT_NAME) {
    let syncingBusiness = false;
    const refreshBusiness = async () => {
      if (syncingBusiness) return;
      syncingBusiness = true;
      try {
        const result = await syncBusinessContext({ stateDir, token: checkoutToken, log: (line) => console.error(line) });
        if (result.status === 'available') process.env.BUSINESS_CONTEXT_DIR = result.directory;
      } catch { console.error('contexto de negócio: falhou'); }
      finally { syncingBusiness = false; }
    };
    await refreshBusiness();
    const refresh = setInterval(refreshBusiness, 36 * 60 * 60_000);
    refresh.unref();
  }
}
let productContext = { status: 'unavailable', reason: 'GITHUB_READ_TOKEN ausente' };
let syncingProduct = false;
async function refreshProductContext() {
  if (syncingProduct) return;
  syncingProduct = true;
  try {
    productContext = await initializeProductCheckouts({ stateDir, token: checkoutToken, log: (line) => console.error(line) });
    console.info(`checkout do produto: ok ${productContext.front.sha.slice(0, 7)}`);
  } catch (error) {
    console.error(`checkout do produto: falhou: ${error.stage ?? 'restauração'}`);
    productContext = { status: 'unavailable', reason: 'sync do código do produto falhou' };
  } finally { syncingProduct = false; }
}
if (hasExternalCheckouts) {
  try {
    productContext = await readProductCheckoutState({ paths: {
      front: process.env[envCompatibility.localCheckouts.frontend],
      back: process.env[envCompatibility.localCheckouts.backend],
    } });
  } catch { productContext = { status: 'unavailable', reason: 'checkout do produto indisponível' }; }
} else {
  try {
    productContext = { ...await restoreProductCheckouts(stateDir), ...(!checkoutToken ? { stale: true } : {}) };
  } catch {
    productContext = { status: 'unavailable', reason: checkoutToken ? 'checkout do produto indisponível' : 'GITHUB_READ_TOKEN ausente' };
  }
  if (checkoutToken) {
    await refreshProductContext();
    const refresh = setInterval(refreshProductContext, productCheckoutRefreshHours() * 60 * 60_000);
    refresh.unref();
  }
}
const feedbackFile = process.env.FEEDBACK_FILE ?? '/tmp/ihelp-docs-feedback.jsonl';
const sessionEventsFile = process.env.SESSION_EVENTS_FILE ?? '/tmp/ihelp-docs-session-events.jsonl';
const conversationsFile = process.env.CONVERSATIONS_FILE ?? '/tmp/ihelp-docs-conversations.jsonl';
const retentionDays = conversationsRetentionDays();
const feedbackAdminToken = process.env.FEEDBACK_ADMIN_TOKEN;
const allowedOrigins = new Set((process.env.ASSISTANT_ALLOWED_ORIGINS ?? 'http://127.0.0.1:4173,http://localhost:4173').split(',').map((value) => value.trim()).filter(Boolean));
let lastSessionPrune = 0;
let lastConversationPrune = 0;
const assistantSessions = new Map();
const assistantIps = new Map();
const feedbackIps = new Map();
const windowMs = 60_000;
const assistantSessionLimit = 10;
const assistantIpLimit = Math.max(10, Math.min(100, Number(process.env.ASSISTANT_IP_LIMIT) || 100));
const feedbackIpLimit = 30;
const trustedIpSource = process.env.TRUSTED_IP_SOURCE ?? (process.env.RAILWAY_ENVIRONMENT_NAME === 'production' ? 'x-real-ip' : 'xff-hops');
const configuredProxyHops = Number(process.env.TRUST_PROXY_HOPS ?? 1);
const trustProxyHops = Number.isInteger(configuredProxyHops) && configuredProxyHops >= 0 && configuredProxyHops <= 10 ? configuredProxyHops : 0;
let lastSweep = Date.now();

function cors(request, response) {
  const origin = request.headers.origin;
  if (origin && allowedOrigins.has(origin)) {
    response.setHeader('Access-Control-Allow-Origin', origin);
    response.setHeader('Vary', 'Origin');
    response.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    response.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    response.setHeader('Access-Control-Expose-Headers', 'Retry-After');
  }
}

function clientIp(request) {
  if (trustedIpSource === 'x-real-ip') {
    const candidate = request.headers['x-real-ip'];
    if (typeof candidate === 'string' && isIP(candidate.trim())) return candidate.trim();
  }
  const forwarded = trustedIpSource === 'xff-hops' ? request.headers['x-forwarded-for'] : undefined;
  if (trustProxyHops > 0 && typeof forwarded === 'string') {
    const hops = forwarded.split(',').map((value) => value.trim());
    const candidate = hops.at(-trustProxyHops);
    if (candidate && isIP(candidate)) return candidate;
  }
  return request.socket.remoteAddress ?? 'unknown';
}

function quota(map, key, limit, now) {
  if (now - lastSweep >= windowMs) {
    for (const bucket of [assistantSessions, assistantIps, feedbackIps]) {
      for (const [entry, times] of bucket) {
        const recent = times.filter((time) => now - time < windowMs);
        if (recent.length) bucket.set(entry, recent);
        else bucket.delete(entry);
      }
    }
    lastSweep = now;
  }
  const recent = (map.get(key) ?? []).filter((time) => now - time < windowMs);
  if (!recent.length) map.delete(key);
  else map.set(key, recent);
  return { map, key, recent, retryAfter: recent.length >= limit ? Math.ceil((windowMs - (now - recent[0])) / 1000) : 0 };
}

function rateLimit(response, limits) {
  const retryAfter = Math.max(...limits.map((item) => item.retryAfter));
  if (retryAfter) {
    response.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': String(retryAfter) })
      .end(JSON.stringify({ error: 'Só um instante, já te respondo. Tente novamente em breve.' }));
    return true;
  }
  const now = Date.now();
  for (const item of limits) {
    item.recent.push(now);
    item.map.set(item.key, item.recent);
  }
  return false;
}

async function readJson(request) {
  let raw = '';
  for await (const chunk of request) {
    raw += chunk;
    if (raw.length > 32_000) throw new Error('payload muito grande');
  }
  return JSON.parse(raw || '{}');
}

function adminAuthorized(authorization) {
  if (!feedbackAdminToken || typeof authorization !== 'string' || !authorization.startsWith('Bearer ')) return false;
  const expected = createHash('sha256').update(feedbackAdminToken).digest();
  const actual = createHash('sha256').update(authorization.slice(7)).digest();
  return timingSafeEqual(expected, actual);
}

export const httpServer = createServer(async (request, response) => {
  const pathname = new URL(request.url ?? '/', 'http://localhost').pathname;
  if (pathname === '/admin/claricia' || pathname === '/admin/claricia/data') {
    response.setHeader('X-Robots-Tag', 'noindex');
    response.setHeader('Cache-Control', 'no-store');
    if (!adminAuthorized(request.headers.authorization)) {
      if (pathname === '/admin/claricia' && request.method === 'GET') response.writeHead(401, { 'Content-Type': 'text/html; charset=utf-8' }).end(adminLoginPage);
      else response.writeHead(401, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'unauthorized' }));
      return;
    }
    if (request.method !== 'GET') { response.writeHead(405).end(); return; }
    if (pathname === '/admin/claricia') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(adminPage);
      return;
    }
    try {
      const params = new URL(request.url, 'http://localhost').searchParams;
      const rows = await listConversations(conversationsFile);
      const summary = summarizeConversations(rows, Object.fromEntries(params));
      response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(summary));
    } catch {
      response.writeHead(500, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'Não foi possível carregar as conversas.' }));
    }
    return;
  }
  cors(request, response);
  if (pathname === '/health' && request.method === 'GET') {
    try {
      const manifest = JSON.parse(await readFile(join(root, 'public/guides/manifest.json'), 'utf8'));
      const catalog = JSON.parse(await readFile(join(root, 'public/guides', manifest.current, 'catalog.json'), 'utf8'));
      const release = JSON.parse(await readFile(join(root, 'public/release.json'), 'utf8'));
      const codeSha = release.codeSha;
      if (!/^[a-f0-9]{40}$/u.test(codeSha ?? '') || manifest.current !== catalog.contentSha256?.slice(0, 12)) throw new Error('versão indisponível');
      const check = await routerSelfCheck();
      if (!check.ok) {
        response.writeHead(503, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
          .end(JSON.stringify({ error: 'triagem rejeitada pelo provider', reason: check.reason }));
        return;
      }
      const budget = await budgetState();
      response.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
        .end(JSON.stringify({ codeSha, contentSha256: catalog.contentSha256, budget, productContext }));
    } catch {
      response.writeHead(503, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify({ error: 'versão indisponível' }));
    }
    return;
  }
  if (request.method === 'OPTIONS') {
    response.writeHead(204).end();
    return;
  }
  if (pathname === '/assistant/config' && request.method === 'GET') {
    // Leitura de configuração: tempo constante, sem provider, sem disco e sem log por pedido.
    const company = companyFromQuery(new URL(request.url ?? '/', 'http://localhost').searchParams);
    if (!company.ok) {
      response.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
        .end(JSON.stringify({ error: 'Pedido inválido.' }));
      return;
    }
    response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
      .end(JSON.stringify(widgetConfigFor(widgetConfig, company.companyId)));
    return;
  }
  if (pathname === '/assistant' && request.method === 'POST') {
    try {
      const startedAt = Date.now();
      const rawBody = await readJson(request);
      const body = parseAssistantRequest(rawBody);
      const question = typeof body.question === 'string' ? body.question.trim() : '';
      if (question.length < 1 || question.length > 500) throw new Error('A pergunta deve ter entre 1 e 500 caracteres.');
      // Widget do app desligado: a pergunta para antes da cota e do provider. O FAQ (origin faq) não muda.
      if (body.origin === 'app' && !widgetConfigFor(widgetConfig, body.companyId).widget.enabled) {
        response.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
          .end(JSON.stringify({ error: 'Assistente indisponível.', code: 'widget_disabled' }));
        return;
      }
      const ip = clientIp(request);
      const sessionId = typeof body.sessionId === 'string' && /^[a-zA-Z0-9_-]{8,128}$/.test(body.sessionId)
        ? body.sessionId : 'anonymous';
      const now = Date.now();
      if (rateLimit(response, [
        quota(assistantSessions, `${ip}:${sessionId}`, assistantSessionLimit, now),
        quota(assistantIps, ip, assistantIpLimit, now),
      ])) return;
      const history = Array.isArray(body.history) ? body.history.slice(-6) : [];
      const scope = typeof body.scope === 'string' ? body.scope : 'Tudo';
      const pagePath = publishedPathOrNull(body.page?.path);
      const page = pagePath
        ? { path: pagePath, title: body.page.title }
        : undefined;
      const widgetContext = sanitizeWidgetContext(body.widgetContext);
      const actor = sanitizeActor(body.actor);
      const withoutActorIdentity = (text) => {
        let safe = String(text).normalize('NFC');
        for (const value of [actor?.firstName, actor?.idRef].filter(Boolean)) {
          const escaped = value.normalize('NFC').replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
          safe = safe.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'giu'), '[identidade removida]');
        }
        return safe;
      };
      let resolvedStep;
      const result = await answerQuestion(root, question, {
        history, scope, page, guide: body.guide, widgetContext, actor, origin: body.origin,
        onResolvedStep: (step) => { resolvedStep = step; },
      });
      const topic = topicForQuestion(question);
      const issue = issueForQuestion(question, widgetContext);
      const action = issue === 'usage' ? actionForQuestion(question) : undefined;
      const recordedAt = Date.now();
      const eventId = opaqueId('event', randomUUID());
      const sessionOpaqueId = opaqueId('session', body.sessionId ?? randomUUID());
      const origin = body.origin === 'app' ? 'app' : 'faq';
      const resolution = result.resolution ?? 'not_found';
      try {
        await saveConversation(conversationsFile, {
          at: new Date(recordedAt).toISOString(), eventId, sessionId: sessionOpaqueId, origin,
          ...(body.companyId ? { companyId: body.companyId } : {}), path: pagePath ?? '/assistente',
          question: withoutActorIdentity(rawBody.question), answer: withoutActorIdentity([result.answer, ...(result.steps ?? []).map((step) => step.text)].join('\n')),
          resolution, guideId: resolvedStep?.guideId ?? result.guide?.guideId,
          stepId: resolvedStep?.stepId ?? result.guide?.stepId,
          topic, action, issue, businessContextUsed: result.businessContextUsed === true,
          offeredHuman: Boolean(result.actions?.some((item) => item.destination === 'support') || result.escalation),
          latencyMs: recordedAt - startedAt, model: result.fallbackReason ? 'fixed' : result.model ?? process.env.OPENAI_MODEL ?? 'fixed',
          ...(result.fallbackReason ? { fallbackReason: result.fallbackReason } : {}),
        });
      } catch {
        console.error('Falha ao registrar conversa');
      }
      try {
        if (retentionDays !== undefined && recordedAt - lastConversationPrune > 24 * 60 * 60_000) {
          await pruneConversations(conversationsFile, { now: recordedAt, retentionDays });
          lastConversationPrune = recordedAt;
        }
      } catch {
        console.error('Falha ao limpar conversas antigas');
      }
      try {
        const now = recordedAt;
        if (now - lastSessionPrune > 24 * 60 * 60_000) {
          await pruneSessionEvents(sessionEventsFile, { now });
          lastSessionPrune = now;
        }
        await saveSessionEvent(sessionEventsFile, {
          sessionId: sessionOpaqueId,
          origin,
          ...(body.companyId ? { companyId: body.companyId, ...(actor?.idRef ? { actorId: opaqueId('actor', JSON.stringify([body.companyId, actor.idRef])) } : {}) } : {}),
          ...resolvedStep,
          durationMs: Math.min(now - startedAt, 300_000),
          result: ['complete', 'partial', 'not_found', 'in_progress'].includes(result.resolution) ? result.resolution : 'not_found',
          ...(topic ? { topic } : {}),
          ...(action ? { action } : {}),
          issue,
          path: pagePath ?? '/assistente',
        }, { now });
      } catch {
        console.error('Falha ao registrar evento de sessão');
      }
      response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }).end(JSON.stringify({ ...result, eventId }));
    } catch (error) {
      const unavailable = /OPENAI_API_KEY/.test(error.message);
      const invalid = error.name === 'ZodError' || /pergunta|payload|JSON/i.test(error.message);
      const status = unavailable ? 503 : invalid ? 400 : 502;
      const message = unavailable || !invalid ? 'Assistente temporariamente indisponível.' : error.name === 'ZodError' ? 'Pedido inválido.' : error.message;
      response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({ error: message }));
    }
    return;
  }
  if (pathname === '/feedback' && request.method === 'POST') {
    try {
      const body = await readJson(request);
      const localPath = (path) => typeof path === 'string' && /^\/(?!\/)[a-z0-9/_-]*$/iu.test(path);
      if (!localPath(body.path) || (body.sources !== undefined
        && (!Array.isArray(body.sources) || body.sources.some((path) => !localPath(path))))) {
        throw new Error('Feedback inválido.');
      }
      const normalized = {
        ...body,
        ...(body.eventId === undefined ? {} : { eventId: /^event-[a-f0-9]{16}$/u.test(body.eventId) ? body.eventId : opaqueId('event', body.eventId) }),
        path: publishedPathOrNull(body.path),
        ...(body.sources === undefined ? {} : { sources: body.sources.map(publishedPathOrNull).filter(Boolean) }),
      };
      normalizeFeedback(normalized);
      const ip = clientIp(request);
      if (rateLimit(response, [quota(feedbackIps, ip, feedbackIpLimit, Date.now())])) return;
      const event = await saveFeedback(feedbackFile, normalized, { userAgent: request.headers['user-agent'] });
      response.writeHead(201, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }).end(JSON.stringify({ saved: true, id: event.id }));
    } catch (error) {
      const invalid = /Feedback|payload|JSON/i.test(error.message);
      response.writeHead(invalid ? 400 : 500, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({ error: invalid ? error.message : 'Não foi possível salvar a avaliação.' }));
    }
    return;
  }
  if (pathname === '/feedback/summary' && request.method === 'GET') {
    if (!feedbackAdminToken || request.headers.authorization !== `Bearer ${feedbackAdminToken}`) {
      response.writeHead(401, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'unauthorized' }));
      return;
    }
    const summary = await summarizeFeedback(feedbackFile);
    response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }).end(JSON.stringify(summary));
    return;
  }
  if (pathname !== '/mcp') {
    response.writeHead(404).end();
    return;
  }
  const identity = authenticate(credentials, request.headers.authorization);
  if (!identity) {
    response.writeHead(401, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'unauthorized' }));
    return;
  }
  await requestIdentity.run(identity, () => handler(request, response));
});

httpServer.listen(port, '0.0.0.0', () => console.error(`iHelp Docs MCP ouvindo na porta ${port}`));

// Depois do merge pelo lote, ninguém precisa chamar o MCP: o serviço dispara o deploy e confirma.
if (process.env.PUBLISH_ENABLED === 'true') {
  const { advancePending } = await import('./publish-service.mjs');
  setInterval(() => advancePending(root).catch(() => console.error('Falha ao avançar publicações')),
    Number(process.env.PUBLISH_POLL_MS) || 5 * 60_000).unref();
}

process.on('SIGINT', async () => {
  await mcpHandler.close();
  httpServer.close(() => process.exit(0));
});
