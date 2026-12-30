// Quota View HTTP 서버. 127.0.0.1에만 바인딩하고 외부로 요청을 보내지 않는다.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import { isIPv6 } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Limiter, SESSION_MAX_AGE_S, Sessions, ViewerStore } from './auth.mjs';
import { toHubCall, toHubFiles } from './hub.mjs';
import { toDetails } from './quota-details.mjs';
import { openQuotaReader } from './quota-service.mjs';
import { runService } from './service-runtime.mjs';
import { toT3 } from './t3-quota.mjs';

const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const ASSETS = {
  '/quota': ['index.html', 'text/html; charset=utf-8'],
  '/quota/assets/theme.css': ['theme.css', 'text/css; charset=utf-8'],
  '/quota/assets/app.css': ['app.css', 'text/css; charset=utf-8'],
  '/quota/assets/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/quota/assets/routes.js': ['routes.js', 'text/javascript; charset=utf-8'],
  '/quota/assets/icon.svg': ['icon.svg', 'image/svg+xml'],
};
// T3 Code가 허브 주소 뒤에 v0/management/를 붙여 부른다. 이 둘 외의 관리 기능은 만들지 않는다.
const HUB_FILES = '/quota/hub/v0/management/auth-files';
const HUB_CALL = '/quota/hub/v0/management/api-call';
const METHODS = { '/quota/session': ['POST', 'DELETE'], [HUB_CALL]: ['POST'] };
const SECURITY_HEADERS = {
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'X-Robots-Tag': 'noindex, nofollow',
  // HSTS는 같은 호스트의 다른 포트 서비스에도 적용되므로 일부러 보내지 않는다.
};
const LOOPBACK_HOST = /^(127\.0\.0\.1|localhost)(:\d{1,5})?$/i;
const SECRET_PARAM = /token|key|secret|auth|password|session|bearer/i;

/** Tailscale은 클라이언트가 보낸 아래 헤더를 지우고 직접 채우므로 경로 판정에 쓸 수 있다. */
function describeClient(req) {
  const h = req.headers;
  const host = (h.host ?? '').toLowerCase();
  const proxied = !LOOPBACK_HOST.test(host) || ['x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'tailscale-funnel-request', 'tailscale-user-login'].some((k) => h[k] !== undefined);
  const channel = h['tailscale-funnel-request'] !== undefined ? 'funnel' : proxied ? 'tailnet' : 'local';
  let ip = proxied ? (h['x-forwarded-for'] ?? 'unknown').split(',').at(-1).trim() : 'local';
  if (isIPv6(ip)) ip = ip.split(':').slice(0, 4).join(':');
  return { host, channel, secure: h['x-forwarded-proto'] === 'https', key: `${channel}|${ip.slice(0, 64)}` };
}

/** 이 PC와 내 Tailscale 기기는 언제나 되고, 공개 인터넷은 허용한 토큰만 된다. */
const reachable = (viewer, client) => client.channel !== 'funnel' || viewer.internet === true;

const cookieName = (secure) => (secure ? '__Secure-quota_sid' : 'quota_sid');
function readCookie(req, name) {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

async function readBody(req, limit = 2048) {
  const chunks = []; let n = 0;
  for await (const c of req) { n += c.length; if (n > limit) throw Object.assign(new Error('large'), { status: 413 }); chunks.push(c); }
  return Buffer.concat(chunks).toString('utf8');
}

export function createApp({ dataDir, settings, log = () => {}, clock = Date.now, limits = {}, watchMs = 5_000 }) {
  const viewers = new ViewerStore(dataDir);
  const sessions = new Sessions({ file: path.join(dataDir, 'sessions.json'), clock });
  const reader = openQuotaReader(dataDir, settings, clock);
  const allRequests = new Limiter(limits.requests ?? 240, 60_000, clock);
  const authFailures = new Limiter(limits.failures ?? 10, 10 * 60_000, clock);
  const allowedHosts = new Set(settings.allowedHosts.map((h) => h.toLowerCase()));
  const files = new Map(Object.entries(ASSETS).map(([route, [name, type]]) => {
    const body = readFileSync(path.join(PUBLIC, name));
    return [route, { body, type, etag: `"${createHash('sha256').update(body).digest('base64url').slice(0, 22)}"` }];
  }));

  function send(res, status, body, headers = {}) {
    const json = body !== null && typeof body === 'object' && !Buffer.isBuffer(body);
    const buf = body === null ? null : json ? Buffer.from(JSON.stringify(body)) : body;
    res.writeHead(status, {
      ...SECURITY_HEADERS, 'Cache-Control': 'no-store',
      ...(json ? { 'Content-Type': 'application/json; charset=utf-8' } : {}),
      ...(buf ? { 'Content-Length': buf.length } : {}), ...headers,
    });
    res.end(res.req.method === 'HEAD' ? undefined : buf ?? undefined);
  }
  const fail = (res, status, code, message, headers) => send(res, status, { error: { code, message } }, headers);

  /** Bearer가 있으면 Bearer만 본다. 잘못된 Bearer를 쿠키로 덮지 않는다. */
  function authenticate(req, client) {
    const header = req.headers.authorization;
    let viewer = null;
    if (header !== undefined) viewer = viewers.byToken(/^Bearer ([^\s]+)$/i.exec(header)?.[1]);
    else {
      const sid = readCookie(req, cookieName(client.secure));
      const s = sid ? sessions.get(sid) : null;
      viewer = s ? viewers.current(s.generation) : null;
    }
    if (viewer && !reachable(viewer, client)) viewer = null;
    if (!viewer && header !== undefined) authFailures.hit(client.key);
    return viewer;
  }

  const sameOrigin = (req, client) => {
    const site = req.headers['sec-fetch-site'];
    if (site !== undefined && site !== 'same-origin') return false;
    try {
      const o = new URL(req.headers.origin);
      return o.host.toLowerCase() === client.host && o.protocol === (client.secure ? 'https:' : 'http:');
    } catch { return false; }
  };

  async function handle(req, res, ctx) {
    const client = ctx.client = describeClient(req);
    if (!LOOPBACK_HOST.test(client.host) && !allowedHosts.has(client.host)) return fail(res, 421, 'host_not_allowed', '허용되지 않은 주소입니다.');

    const [rawPath, query = ''] = (req.url ?? '').split('?', 2);
    const route = rawPath.length > 1 && rawPath.endsWith('/') ? rawPath.slice(0, -1) : rawPath;
    const known = files.has(route) || ['/quota/api', '/quota/api/details', '/quota/session', '/quota/healthz', HUB_FILES, HUB_CALL].includes(route);
    ctx.route = known ? route : '(other)';

    const wait = allRequests.blockedFor(client.key);
    if (wait) return fail(res, 429, 'rate_limited', '요청이 너무 많습니다. 잠시 후 다시 시도하세요.', { 'Retry-After': String(wait) });
    allRequests.hit(client.key);
    if (!known) return fail(res, 404, 'not_found', '없는 경로입니다.');
    if ([...new URLSearchParams(query).keys()].some((k) => SECRET_PARAM.test(k))) return fail(res, 400, 'credentials_in_url', 'URL에 인증 정보를 넣을 수 없습니다. Authorization 헤더를 사용하세요.');

    const methods = METHODS[route] ?? ['GET', 'HEAD'];
    if (!methods.includes(req.method)) return fail(res, 405, 'method_not_allowed', '지원하지 않는 메서드입니다.', { Allow: methods.join(', ') });

    const file = files.get(route);
    if (file) {
      const headers = { 'Content-Type': file.type, ETag: file.etag, 'Cache-Control': 'no-cache' };
      return req.headers['if-none-match'] === file.etag ? send(res, 304, null, headers) : send(res, 200, file.body, headers);
    }
    if (route === '/quota/healthz') {
      if (client.channel !== 'local') return fail(res, 404, 'not_found', '없는 경로입니다.');
      return send(res, 200, { ok: true, source: reader.read().source.status });
    }

    if (route === '/quota/session') {
      if (!sameOrigin(req, client)) return fail(res, 403, 'bad_origin', '같은 주소에서 보낸 요청만 허용합니다.');
      const name = cookieName(client.secure);
      const attrs = `; Path=/quota; HttpOnly; SameSite=Strict${client.secure ? '; Secure' : ''}`;
      if (req.method === 'DELETE') {
        sessions.drop(readCookie(req, name));
        return send(res, 204, null, { 'Set-Cookie': `${name}=${attrs}; Max-Age=0` });
      }
      const blocked = authFailures.blockedFor(client.key);
      if (blocked) return fail(res, 429, 'too_many_failures', '인증 실패가 많아 잠시 차단했습니다.', { 'Retry-After': String(blocked) });
      if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) return fail(res, 415, 'json_required', 'JSON 요청만 허용합니다.');
      let token;
      try { token = JSON.parse(await readBody(req))?.token; } catch (e) {
        return fail(res, e.status ?? 400, 'bad_request', '요청 형식이 올바르지 않습니다.', e.status === 413 ? { Connection: 'close' } : {});
      }
      const viewer = viewers.byToken(typeof token === 'string' ? token.trim() : null);
      if (!viewer || !reachable(viewer, client)) {
        authFailures.hit(client.key);
        return fail(res, 401, 'invalid_token', '토큰이 올바르지 않거나 인터넷에서 쓸 수 없는 토큰입니다.');
      }
      ctx.viewer = viewer.name;
      return send(res, 204, null, { 'Set-Cookie': `${name}=${sessions.create(viewer)}${attrs}; Max-Age=${SESSION_MAX_AGE_S}` });
    }

    // 여기부터는 데이터 API. 인증 전에는 어떤 상태도 드러내지 않는다.
    if (req.headers.authorization !== undefined) {
      const blocked = authFailures.blockedFor(client.key);
      if (blocked) return fail(res, 429, 'too_many_failures', '인증 실패가 많아 잠시 차단했습니다.', { 'Retry-After': String(blocked) });
    }
    const hub = route === HUB_FILES || route === HUB_CALL;
    // 허브 주소는 프로그램용이라 브라우저 세션을 받지 않는다.
    const viewer = hub && req.headers.authorization === undefined ? null : authenticate(req, client);
    if (!viewer) return fail(res, 401, 'unauthorized', '인증이 필요합니다.', { 'WWW-Authenticate': 'Bearer realm="quota"' });
    ctx.viewer = viewer.name;

    let call = null;
    if (route === HUB_CALL) {
      try { call = JSON.parse(await readBody(req)); } catch (e) {
        return fail(res, e.status ?? 400, 'bad_request', '요청 형식이 올바르지 않습니다.', e.status === 413 ? { Connection: 'close' } : {});
      }
    }
    const view = reader.readFor(viewer, hub ? 'hub' : route === '/quota/api' ? 't3' : 'details');
    const { source, accounts: visible, now } = view;
    if (route === '/quota/api' || hub) {
      if (source.status === 'unavailable') return fail(res, 503, 'source_unavailable', '수집 데이터를 읽을 수 없습니다.', { 'Retry-After': '30' });
      return send(res, 200, route === HUB_FILES ? toHubFiles(visible) : route === HUB_CALL ? toHubCall(visible, call, now) : toT3(visible, now));
    }
    return send(res, source.status === 'unavailable' ? 503 : 200, toDetails(view));
  }

  const server = http.createServer({ maxHeaderSize: 8192, headersTimeout: 10_000, requestTimeout: 15_000, keepAliveTimeout: 5_000 }, (req, res) => {
    const started = clock();
    const ctx = { route: '-', client: null, viewer: null };
    res.on('close', () => log({ m: req.method, route: ctx.route, status: res.statusCode, ch: ctx.client?.channel, viewer: ctx.viewer ?? undefined, ms: clock() - started }));
    handle(req, res, ctx).catch((e) => {
      log({ level: 'error', route: ctx.route, code: e?.code ?? e?.name ?? 'Error' });
      if (!res.headersSent) fail(res, 500, 'internal', '내부 오류가 발생했습니다.'); else res.destroy();
    });
  });
  server.maxConnections = 200;
  // 새 계정의 번호는 이 서버만 매긴다. 조회하는 기기가 없어도 관리 화면에 바로 나오도록 수집 파일을 스스로 읽는다.
  const number = () => { try { reader.read(); } catch (e) { log({ level: 'error', code: e?.code ?? e?.name ?? 'Error' }); } };
  server.once('listening', () => {
    const timer = setInterval(number, watchMs).unref();
    server.once('close', () => clearInterval(timer));
  });
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) runService(createApp);
