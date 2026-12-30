import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { hashToken, newToken, saveViewers } from '../src/auth.mjs';
import { createApp } from '../src/server.mjs';
import { DEFAULT_SETTINGS } from '../src/settings.mjs';
import { FUNNEL, SECRETS, TAILNET, account, assertT3, at, start, win } from './helpers.mjs';

const DATA = ['/quota/api', '/quota/api/details'];
const noLeak = (text) => { for (const s of [...SECRETS, 'claude-0', 'codex-0']) assert.ok(!text.includes(s), `leak: ${s}`); };
const login = (s, name, headers = {}) => {
  const host = headers.Host ?? `127.0.0.1:${s.port}`;
  return s.req('/quota/session', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: `${headers['X-Forwarded-Proto'] ?? 'http'}://${host}`, ...headers }, body: JSON.stringify({ token: s.tokens[name] ?? name }) });
};
const cookieOf = (r) => r.headers['set-cookie'][0].split(';')[0];

test('미인증·잘못된 토큰은 401이고 데이터가 없다', async (t) => {
  const s = await start(t);
  for (const p of DATA) for (const headers of [{}, { Authorization: 'Bearer nope' }, { Authorization: `Bearer ${newToken()}` }, { Authorization: `Basic ${s.tokens['Public-PC']}` }, { Cookie: 'quota_sid=abc' }]) {
    const r = await s.req(p, { headers });
    assert.equal(r.status, 401); assert.match(r.headers['www-authenticate'], /^Bearer/); noLeak(r.text);
  }
  const html = await s.req('/quota'); assert.equal(html.status, 200); noLeak(html.text);
});

test('Bearer 인증: T3 응답 규격과 비식별', async (t) => {
  const s = await start(t);
  const r = await s.req('/quota/api', { headers: { ...s.bearer('Public-PC'), Accept: 'application/json' } });
  assert.equal(r.status, 200); assertT3(r.json); assert.equal(r.json.accounts.length, 7);
  assert.equal(r.headers['cache-control'], 'no-store'); assert.match(r.headers['content-type'], /^application\/json/);
  const d = await s.req('/quota/api/details', { headers: s.bearer('Public-PC') });
  assert.equal(d.json.metric, 'provider_subscription_quota'); assert.equal(d.json.accounts.length, 8);
  for (const x of SECRETS) { assert.ok(!r.text.includes(x)); assert.ok(!d.text.includes(x)); }
});

test('경로 보존: 슬래시 유무 모두 리다이렉트 없이 응답하고 정적 파일은 절대 경로다', async (t) => {
  const s = await start(t);
  for (const p of ['/quota', '/quota/', '/quota/assets/app.js', '/quota/assets/routes.js', '/quota/assets/app.css', '/quota/assets/icon.svg']) assert.equal((await s.req(p, { headers: TAILNET })).status, 200, p);
  assert.equal((await s.req('/quota/api/', { headers: s.bearer('Work-Mac') })).status, 200);
  const html = (await s.req('/quota')).text;
  for (const [, u] of html.matchAll(/(?:src|href|action)="([^"]+)"/g)) assert.ok(u.startsWith('/quota/'), u);
  for (const p of ['/', '/v1/models', '/quota/../src/auth.mjs', '/quota/assets/%2e%2e/index.html', '/quotax', '//evil.com/quota']) assert.equal((await s.req(p)).status, 404, p);
  const e = (await s.req('/quota/assets/app.js')).headers.etag;
  assert.equal((await s.req('/quota/assets/app.js', { headers: { 'If-None-Match': e } })).status, 304);
});

test('접속 경로 제한: Work-Mac 토큰은 공개 Funnel에서 거부된다', async (t) => {
  const s = await start(t);
  assert.equal((await s.req('/quota/api', { headers: { ...TAILNET, ...s.bearer('Work-Mac') } })).status, 200);
  assert.equal((await s.req('/quota/api', { headers: { ...FUNNEL, ...s.bearer('Work-Mac') } })).status, 401);
  assert.equal((await s.req('/quota/api', { headers: { ...FUNNEL, ...s.bearer('Public-PC') } })).status, 200);
  assert.equal((await login(s, 'Work-Mac', FUNNEL)).status, 401);
  // Host를 루프백으로 속여도 Tailscale이 붙인 헤더 때문에 local이 되지 않는다.
  assert.equal((await s.req('/quota/healthz', { headers: { ...FUNNEL, Host: '127.0.0.1' } })).status, 404);
});

test('표시 대상 제한이 응답 전체에 적용된다', async (t) => {
  const s = await start(t, { viewers: (m) => ({ a: m('a', { accounts: ['claude-02'] }), b: m('b', { accounts: ['codex'] }) }) });
  const a = await s.req('/quota/api/details', { headers: s.bearer('a') });
  assert.deepEqual(a.json.accounts.map((x) => x.id), ['claude-02']);
  assert.deepEqual(a.json.providers.map((x) => [x.id, x.subscriptions]), [['claude', 1]]);
  const b = await s.req('/quota/api', { headers: s.bearer('b') });
  assert.ok(b.json.accounts.length && b.json.accounts.every((x) => x.id.startsWith('codex-')));
});

test('비활성 구독: 상세 API에만 있고 계정 범위 밖이면 개수에도 들어가지 않는다', async (t) => {
  const row = (n, provider, disabled) => account(n, provider, disabled ? [] : [win('weekly', 30, 1000, -1)], { disabled, plan: 'team' });
  const s = await start(t, { state: { at: at(0), accounts: [row(1, 'claude', false), row(2, 'codex', false), row(3, 'codex', true), row(4, 'codex', true)], apiKeys: [] },
    viewers: (m) => ({ all: m('all'), claude: m('claude', { accounts: ['claude'] }) }) });
  const get = async (p, name) => {
    const r = await s.req(p, { headers: s.bearer(name) });
    assert.doesNotMatch(r.text, /[0-9a-f]{64}/, '장부의 가명도 내보내지 않는다');
    return r.json;
  };
  const on = await get('/quota/api/details', 'all');
  assert.equal(on.disabledSubscriptions.count, 2);
  assert.ok(on.disabledSubscriptions.accounts.every((a) => a.provider === 'codex' && a.planLabel === 'Team' && !('windows' in a)));
  assert.deepEqual(on.accounts.map((a) => a.id), ['claude-01', 'codex-01']); assert.deepEqual(on.providers.map((p) => p.subscriptions), [1, 1]);
  assert.deepEqual((await get('/quota/api/details', 'claude')).disabledSubscriptions, { count: 0, accounts: [] });
  assert.deepEqual((await get('/quota/api', 'all')).accounts.map((a) => a.id), ['claude-01', 'codex-01']);
});

test('브라우저 세션: 쿠키 속성, 로그아웃, HTTPS/HTTP 분리', async (t) => {
  const s = await start(t);
  const r = await login(s, 'Work-Mac', TAILNET);
  assert.equal(r.status, 204);
  const c = r.headers['set-cookie'][0];
  assert.match(c, /^__Secure-quota_sid=/);
  for (const a of ['HttpOnly', 'SameSite=Strict', 'Path=/quota', 'Secure']) assert.ok(c.includes(a), a);
  assert.ok(!c.includes(s.tokens['Work-Mac']));
  const headers = { ...TAILNET, Cookie: cookieOf(r) };
  assert.equal((await s.req('/quota/api/details', { headers })).json.viewer.name, 'Work-Mac');
  // 훔친 세션을 Funnel에서 써도 경로 제한에 걸린다.
  assert.equal((await s.req('/quota/api/details', { headers: { ...FUNNEL, Cookie: cookieOf(r) } })).status, 401);
  // 잘못된 Bearer를 유효한 쿠키가 덮지 않는다.
  assert.equal((await s.req('/quota/api', { headers: { ...headers, Authorization: 'Bearer x' } })).status, 401);
  assert.equal((await s.req('/quota/session', { method: 'DELETE', headers: { ...headers, Origin: 'https://main.example.ts.net:9443' } })).status, 204);
  assert.equal((await s.req('/quota/api/details', { headers })).status, 401);
  assert.match((await login(s, 'Work-Mac')).headers['set-cookie'][0], /^quota_sid=/);
});

test('로그인은 서비스가 재시작되어도 유지되고, 교체·로그아웃·만료 시 끊긴다', async (t) => {
  let now = Date.now();
  const s = await start(t, { clock: () => now });
  const cookie = cookieOf(await login(s, 'Public-PC')), other = cookieOf(await login(s, 'Work-Mac'));
  const file = path.join(s.dataDir, 'sessions.json');
  const stored = readFileSync(file, 'utf8');
  for (const c of [cookie, other]) assert.ok(!stored.includes(c.split('=')[1]), '세션 원문을 저장하지 않는다');
  assert.ok(!stored.includes(s.tokens['Public-PC']));
  const restart = async () => {
    const app = createApp({ dataDir: s.dataDir, settings: { ...DEFAULT_SETTINGS, collectorPath: s.collectorPath }, clock: () => now });
    await new Promise((r) => { app.listen(0, '127.0.0.1', r); });
    t.after(() => { app.closeAllConnections(); app.close(); });
    const base = `http://127.0.0.1:${app.address().port}`;
    return { get: async (Cookie) => (await fetch(`${base}/quota/api/details`, { headers: { Cookie } })).status, base };
  };
  const day = 24 * 3600_000;
  now += 80 * day; assert.equal(await (await restart()).get(cookie), 200);
  now += 80 * day; const b = await restart();
  assert.equal(await b.get(cookie), 200, '사용할 때마다 유휴 기간이 연장된다');
  assert.equal(await b.get(other), 401, '90일 동안 쓰지 않으면 만료');
  assert.equal((await fetch(`${b.base}/quota/session`, { method: 'DELETE', headers: { Cookie: cookie, Origin: b.base } })).status, 204);
  assert.equal(await (await restart()).get(cookie), 401, '로그아웃은 재시작 후에도 유효');
  const again = cookieOf(await login(s, 'Public-PC'));
  s.viewers['Public-PC'].tokenHash = hashToken(newToken()); saveViewers(s.dataDir, s.viewers);
  assert.equal(await (await restart()).get(again), 401, '토큰을 교체하면 저장된 로그인도 무효');
  writeFileSync(file, '{broken'); assert.equal(await (await restart()).get(again), 401);
});

test('이름을 바꿔도 토큰과 로그인이 이어지고, 접속 허용 여부가 없는 기록은 거부한다', async (t) => {
  const s = await start(t);
  const Cookie = cookieOf(await login(s, 'Work-Mac')), bearer = s.bearer('Work-Mac');
  const ask = async (headers) => { const r = await s.req('/quota/api/details', { headers }); return r.status === 200 ? r.json.viewer.name : r.status; };
  const { 'Work-Mac': record, ...rest } = s.viewers;
  saveViewers(s.dataDir, { ...rest, Studio: record });
  assert.deepEqual([await ask({ Cookie }), await ask(bearer)], ['Studio', 'Studio']);
  // 예전 형식의 제한을 읽지 못한 채 모든 계정을 보여 주면 안 된다.
  for (const internet of [undefined, null, 1, 'false']) {
    saveViewers(s.dataDir, { ...rest, Studio: { ...record, internet, providers: ['claude'], channels: ['local'] } });
    assert.deepEqual([await ask({ Cookie }), await ask(bearer), (await login(s, 'Work-Mac')).status], [401, 401, 401]);
  }
});

test('다른 출처의 로그인·로그아웃 요청을 막는다', async (t) => {
  const s = await start(t);
  const body = JSON.stringify({ token: s.tokens['Public-PC'] });
  const post = (headers) => s.req('/quota/session', { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body });
  assert.equal((await post({})).status, 403);
  assert.equal((await post({ Origin: 'https://evil.example' })).status, 403);
  // 같은 호스트의 다른 포트(:443, :8443 서비스)도 다른 출처다.
  assert.equal((await post({ ...TAILNET, Origin: 'https://main.example.ts.net:8443' })).status, 403);
  assert.equal((await post({ Origin: `http://127.0.0.1:${s.port}`, 'Sec-Fetch-Site': 'same-site' })).status, 403);
  assert.equal((await post({ Origin: `http://127.0.0.1:${s.port}`, 'Content-Type': 'text/plain' })).status, 415);
});

test('폐기·교체는 재시작 없이 적용되고 기존 세션도 끊긴다', async (t) => {
  const s = await start(t);
  const br = { Cookie: cookieOf(await login(s, 'Public-PC')) }, dh = { Cookie: cookieOf(await login(s, 'Work-Mac')) };
  const old = s.bearer('Public-PC'), fresh = newToken();
  s.viewers['Public-PC'].tokenHash = hashToken(fresh); saveViewers(s.dataDir, s.viewers);
  assert.equal((await s.req('/quota/api', { headers: old })).status, 401);
  assert.equal((await s.req('/quota/api', { headers: br })).status, 401);
  assert.equal((await s.req('/quota/api', { headers: { Authorization: `Bearer ${fresh}` } })).status, 200);
  assert.equal((await s.req('/quota/api', { headers: dh })).status, 200, '다른 조회자는 영향이 없다');
  s.viewers['Work-Mac'].enabled = false; saveViewers(s.dataDir, s.viewers);
  assert.equal((await s.req('/quota/api', { headers: dh })).status, 401);
  assert.equal((await s.req('/quota/api', { headers: s.bearer('Work-Mac') })).status, 401);
  writeFileSync(path.join(s.dataDir, 'viewers.json'), '{broken');
  assert.equal((await s.req('/quota/api', { headers: { Authorization: `Bearer ${fresh}` } })).status, 401, '목록이 손상되면 모두 거부');
});

test('URL 토큰, 허용되지 않은 Host·메서드·큰 본문을 거부한다', async (t) => {
  const s = await start(t);
  for (const q of ['token', 'access_token', 'api_key', 'Authorization']) assert.equal((await s.req(`/quota/api?${q}=${s.tokens['Public-PC']}`)).status, 400);
  assert.equal((await s.req('/quota/api', { headers: { Host: 'evil.example', ...s.bearer('Public-PC') } })).status, 421);
  for (const method of ['POST', 'PUT', 'DELETE', 'OPTIONS']) assert.equal((await s.req('/quota/api', { method, headers: s.bearer('Public-PC') })).status, 405);
  const big = await s.req('/quota/session', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${s.port}` }, body: 'x'.repeat(5000) });
  assert.equal(big.status, 413);
  const head = await s.req('/quota/api', { method: 'HEAD', headers: s.bearer('Public-PC') });
  assert.equal(head.status, 200); assert.equal(head.text, '');
});

test('인증 실패 제한은 클라이언트별이고 시간이 지나면 풀린다', async (t) => {
  let now = Date.now();
  const s = await start(t, { limits: { failures: 3 }, clock: () => now });
  const A = { ...FUNNEL, 'X-Forwarded-For': '203.0.113.1' }, B = { ...FUNNEL, 'X-Forwarded-For': '203.0.113.2' };
  for (let i = 0; i < 3; i++) assert.equal((await s.req('/quota/api', { headers: { ...A, Authorization: 'Bearer bad' } })).status, 401);
  const r = await s.req('/quota/api', { headers: { ...A, ...s.bearer('Public-PC') } });
  assert.equal(r.status, 429); assert.ok(Number(r.headers['retry-after']) > 0);
  assert.equal((await login(s, 'Public-PC', A)).status, 429);
  assert.equal((await s.req('/quota/api', { headers: { ...B, ...s.bearer('Public-PC') } })).status, 200);
  now += 11 * 60_000;
  assert.equal((await s.req('/quota/api', { headers: { ...A, ...s.bearer('Public-PC') } })).status, 200);
});

test('전체 요청 제한', async (t) => {
  const s = await start(t, { limits: { requests: 5 } });
  for (let i = 0; i < 5; i++) assert.equal((await s.req('/quota')).status, 200);
  assert.equal((await s.req('/quota')).status, 429);
});

test('데이터 원본이 없으면 인증된 요청에만 503, 빈 계정 목록으로 위장하지 않는다', async (t) => {
  const s = await start(t, { state: null });
  assert.equal((await s.req('/quota/api')).status, 401);
  const r = await s.req('/quota/api', { headers: s.bearer('Public-PC') });
  assert.equal(r.status, 503); assert.ok(!('accounts' in r.json));
  assert.equal((await s.req('/quota/api/details', { headers: s.bearer('Public-PC') })).json.source.status, 'unavailable');
});

test('보안 헤더와 로그', async (t) => {
  const s = await start(t);
  const r = await s.req('/quota');
  assert.match(r.headers['content-security-policy'], /default-src 'none'/); assert.ok(!/unsafe/.test(r.headers['content-security-policy']));
  assert.equal(r.headers['strict-transport-security'], undefined, '같은 호스트의 다른 포트에 영향을 주지 않는다');
  assert.equal(r.headers['access-control-allow-origin'], undefined);
  assert.ok(!/style=|<script>|onclick/.test(r.text));
  await s.req(`/quota/api?token=${s.tokens['Public-PC']}`); await s.req(`/x/${s.tokens['Public-PC']}`);
  await s.req('/quota/api', { headers: { ...FUNNEL, ...s.bearer('Public-PC') } });
  await new Promise((ok) => { setTimeout(ok, 30); });
  const text = JSON.stringify(s.logs);
  assert.ok(s.logs.length >= 4);
  for (const x of [...SECRETS, s.tokens['Public-PC'], '203.0.113.7']) assert.ok(!text.includes(x), x);
});

test('관리 CLI: 토큰을 출력하지 않고 발급·교체·폐기한다', async (t) => {
  const s = await start(t);
  const admin = fileURLToPath(new URL('../src/admin.mjs', import.meta.url));
  const run = (...a) => execFileSync(process.execPath, [admin, ...a], { env: { ...process.env, QUOTA_VIEW_HOME: s.dir }, encoding: 'utf8' });
  const file = path.join(s.dir, 'handoff', 'New.token.txt');
  const out1 = run('issue', 'New'); const t1 = readFileSync(file, 'utf8');
  assert.match(t1, /^qv_[\w-]{43}$/); assert.ok(!out1.includes(t1));
  const call = (tok, h = {}) => s.req('/quota/api', { headers: { ...h, Authorization: `Bearer ${tok}` } });
  assert.equal((await call(t1)).status, 200);
  assert.equal((await call(t1, TAILNET)).status, 200);
  assert.equal((await call(t1, FUNNEL)).status, 401, '새 조회자는 인터넷에서 쓸 수 없다');
  run('issue', 'New', '--internet', 'on'); const t2 = readFileSync(file, 'utf8');
  assert.equal((await call(t1)).status, 401); assert.equal((await call(t2, FUNNEL)).status, 200);
  run('scope', 'New', '--accounts', 'claude-01', '--notes', 'off');
  const saved = () => { const { internet, accounts, activity, showNotes, showApi } = JSON.parse(readFileSync(path.join(s.dataDir, 'viewers.json'), 'utf8')).viewers.New; return { internet, accounts, activity, showNotes, showApi }; };
  const base = { internet: true, accounts: ['claude-01'], activity: 'own', showNotes: false, showApi: true };
  assert.deepEqual(saved(), base); run('scope', 'New', '--api', 'off');
  assert.deepEqual(saved(), { ...base, showApi: false }, '다른 항목을 바꿔도 유지');
  assert.deepEqual((await call(t2, TAILNET)).json.accounts.map((a) => a.id), ['claude-01']);
  assert.ok(![run('list'), run('accounts')].join().includes(t2));
  const stored = readFileSync(path.join(s.dataDir, 'viewers.json'), 'utf8'); assert.ok(!stored.includes(t2));
  run('rename', 'New', 'Renamed'); assert.equal((await call(t2, TAILNET)).status, 200); assert.ok(!existsSync(file));
  const moved = path.join(s.dir, 'handoff', 'Renamed.token.txt'); assert.equal(readFileSync(moved, 'utf8'), t2);
  run('revoke', 'Renamed'); assert.equal((await call(t2, TAILNET)).status, 401); assert.ok(!existsSync(moved));
  assert.notEqual(spawnSync(process.execPath, [admin, 'scope', 'New', '--accounts', 'claude-01', 'codex-01'], { env: { ...process.env, QUOTA_VIEW_HOME: s.dir } }).status, 0, '쪼개진 목록을 조용히 받아들이지 않는다');
  assert.notEqual(spawnSync(process.execPath, [admin, 'issue', '..\\evil'], { env: { ...process.env, QUOTA_VIEW_HOME: s.dir } }).status, 0);
});
