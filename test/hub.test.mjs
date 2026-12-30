import assert from 'node:assert/strict';
import test from 'node:test';
import { saveNote } from '../src/account-notes.mjs';
import { FUNNEL, NOW, SECRETS, TAILNET, account, at, fixture, start, win } from './helpers.mjs';

const FILES = '/quota/hub/v0/management/auth-files', CALL = '/quota/hub/v0/management/api-call';
const CLAUDE = 'https://api.anthropic.com/api/oauth/usage', CODEX = 'https://chatgpt.com/backend-api/wham/usage';
const post = (s, name, body, headers = {}) => s.req(CALL, { method: 'POST', headers: { 'Content-Type': 'application/json', ...s.bearer(name), ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
/** T3 Code처럼 계정 목록을 받은 뒤 계정마다 사용량을 묻는다. 응답 규격도 함께 확인한다. */
async function readHub(s, name, headers = {}) {
  const r = await s.req(FILES, { headers: { ...s.bearer(name), ...headers } });
  assert.equal(r.status, 200);
  const out = {}, texts = [r.text];
  for (const f of r.json.files) {
    for (const k of ['id', 'auth_index', 'provider']) assert.equal(typeof f[k], 'string');
    assert.ok(!(f.id in out), '이름이 겹치면 T3 Code에서 한 계정으로 합쳐진다');
    const c = await post(s, name, { auth_index: f.auth_index, method: 'GET', url: f.provider === 'claude' ? CLAUDE : CODEX, header: { Authorization: 'Bearer $TOKEN$' } }, headers);
    assert.equal(c.status, 200); assert.equal(typeof c.json.status_code, 'number'); assert.equal(typeof c.json.body, 'string');
    texts.push(c.text);
    out[f.id] = { ...f, code: c.json.status_code, usage: c.json.body ? JSON.parse(c.json.body) : null };
  }
  return { out, text: texts.join('\n') };
}

test('허브: T3 Code가 읽는 형식으로 최근 값만 보내고 모르는 값은 비운다', async (t) => {
  const state = fixture();
  state.accounts.push(account(9, 'claude', [win('five_hour', 20, 100, -45), win('weekly', 30, 5000, -61)]),
    account(10, 'claude', [win('weekly', 40, 5000, -110)], { idle: true }));
  const s = await start(t, { state });
  const { out, text } = await readHub(s, 'Public-PC');
  assert.equal(Object.keys(out).length, 9, 'API 키 연결은 뺀다');
  const by = Object.fromEntries(Object.values(out).map((x) => [x.auth_index, x]));
  assert.equal(by['claude-01'].id, '01 Claude', '메모가 없으면 막대에 보이는 앞 글자가 번호다');
  assert.equal(by['claude-01'].usage.five_hour.utilization, 60);
  assert.equal(by['claude-01'].usage.seven_day.utilization, 23.46);
  assert.equal(new Date(by['claude-01'].usage.seven_day.resets_at).toISOString(), by['claude-01'].usage.seven_day.resets_at);
  assert.equal(by['claude-03'].usage.five_hour.resets_at, null, '시작 전인 5시간 창');
  assert.deepEqual(by['claude-03'].usage.limits.map((l) => [l.kind, l.percent, l.scope.model.display_name]), [['weekly_scoped', 100, 'Fable']]);
  assert.equal(by['claude-04'].usage.five_hour.utilization, 20, '45분 전 값은 보낸다');
  assert.equal(by['claude-04'].usage.seven_day, null, '한 시간이 넘은 값은 보내지 않는다');
  assert.equal(by['claude-05'].usage.seven_day.utilization, 40, '요청이 없던 계정은 2시간까지 보낸다');
  const pro = Object.values(out).find((x) => x.id_token?.plan_type === 'pro');
  assert.equal(pro.id, '01 Codex');
  assert.deepEqual(pro.usage.rate_limit.secondary_window, null);
  assert.deepEqual([pro.usage.rate_limit.primary_window.used_percent, pro.usage.rate_limit.primary_window.limit_window_seconds], [17, 604_800]);
  assert.ok(Math.abs(pro.usage.rate_limit.primary_window.reset_at * 1000 - (NOW + 9000 * 60_000)) < 1000);
  assert.deepEqual(by['codex-02'].usage.rate_limit, { primary_window: null, secondary_window: null }, '값이 없으면 0%로 꾸미지 않는다');
  for (const x of SECRETS) assert.ok(!text.includes(x), x);
});

test('허브: 인증, 접속 경로, 메서드가 다른 데이터 API와 같다', async (t) => {
  const s = await start(t);
  for (const [p, method] of [[FILES, 'GET'], [CALL, 'POST']]) {
    for (const headers of [{}, { Authorization: 'Bearer nope' }]) assert.equal((await s.req(p, { method, headers, body: method === 'POST' ? '{}' : undefined })).status, 401);
    assert.equal((await s.req(p, { method: method === 'GET' ? 'POST' : 'GET', headers: s.bearer('Public-PC') })).status, 405);
  }
  const login = await s.req('/quota/session', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${s.port}` }, body: JSON.stringify({ token: s.tokens['Public-PC'] }) });
  const Cookie = login.headers['set-cookie'][0].split(';')[0];
  assert.equal((await s.req('/quota/api', { headers: { Cookie } })).status, 200);
  assert.equal((await s.req(FILES, { headers: { Cookie } })).status, 401, '브라우저 세션은 받지 않는다');
  assert.equal((await s.req(FILES, { headers: { ...TAILNET, ...s.bearer('Work-Mac') } })).status, 200);
  assert.equal((await s.req(FILES, { headers: { ...FUNNEL, ...s.bearer('Work-Mac') } })).status, 401);
  assert.equal(Object.keys((await readHub(s, 'Public-PC', FUNNEL)).out).length, 7);
  for (const p of ['config', 'api-keys', 'reset-quota', 'auth-files/models?name=x', '']) assert.equal((await s.req(`/quota/hub/v0/management/${p}`, { headers: s.bearer('Public-PC') })).status, 404, p);
  assert.equal((await post(s, 'Public-PC', '{broken')).status, 400);
  assert.equal((await post(s, 'Public-PC', 'x'.repeat(5000))).status, 413);
});

test('허브: 다른 주소와 권한 밖의 계정은 구분 없이 404이고, 재로그인이 필요하면 401이다', async (t) => {
  const state = fixture();
  state.accounts[1].signIn = true;
  const s = await start(t, { state, viewers: (m) => ({ all: m('all'), one: m('one', { accounts: ['claude-01', 'claude-02'] }) }) });
  const ask = async (name, body) => (await post(s, name, body)).json;
  const none = { status_code: 404, body: '' }, ok = { auth_index: 'claude-01', method: 'GET', url: CLAUDE };
  assert.equal((await ask('one', ok)).status_code, 200);
  for (const body of [{ ...ok, auth_index: 'claude-03' }, { ...ok, auth_index: 'no-such' }, { ...ok, url: 'http://127.0.0.1:8317/v0/management/config' }, { ...ok, url: CODEX }, { ...ok, method: 'POST', data: '{}' }, {}, null, [], 5]) assert.deepEqual(await ask('one', body), none);
  assert.deepEqual(await ask('all', { auth_index: 'codex-04', method: 'POST', url: 'https://chatgpt.com/backend-api/wham/rate-limit-reset-credits/consume' }), none);
  assert.deepEqual(await ask('one', { ...ok, auth_index: 'claude-02' }), { status_code: 401, body: '' });
  const one = await readHub(s, 'one');
  assert.deepEqual(Object.values(one.out).map((x) => x.auth_index), ['claude-01', 'claude-02']);
});

test('허브: 비활성 계정은 나오지 않고, 이름이 겹쳐도 구분된다', async (t) => {
  const row = (n, disabled) => account(n, 'claude', disabled ? [] : [win('weekly', 30, 1000, -1)], { disabled, plan: 'pro' });
  const s = await start(t, { state: { at: at(0), accounts: [row(1, false), row(2, false), row(3, true)], apiKeys: [] },
    settings: { labels: { 'claude-01': '공용', 'claude-02': '공용' } }, viewers: (m) => ({ a: m('a') }) });
  assert.equal((await s.req('/quota/api/details', { headers: s.bearer('a') })).json.disabledSubscriptions.count, 1);
  const { out } = await readHub(s, 'a');
  assert.deepEqual(Object.keys(out).sort(), ['공용 · Pro (claude-01)', '공용 · Pro (claude-02)']);
  assert.deepEqual((await post(s, 'a', { auth_index: 'claude-03', method: 'GET', url: CLAUDE })).json, { status_code: 404, body: '' });
});

test('허브: 메모가 이름이면 번호를 빼고, 같은 공급자에서 메모가 겹칠 때만 번호를 붙인다', async (t) => {
  const row = (n, provider) => account(n, provider, [win('weekly', 30, 1000, -1)], { plan: 'pro' });
  const s = await start(t, { state: { at: at(0), accounts: [row(1, 'claude'), row(2, 'claude'), row(3, 'claude'), row(4, 'codex')], apiKeys: [] },
    viewers: (m) => ({ note: m('note', { showNotes: true }), plain: m('plain') }) });
  await readHub(s, 'plain'); // 별칭 장부가 만들어진다.
  for (const [id, text] of [['claude-01', '공용'], ['claude-02', '공용'], ['claude-03', '메인'], ['codex-01', '메인']]) saveNote(s.dataDir, id, text);
  assert.deepEqual(Object.keys((await readHub(s, 'note')).out).sort(), ['01 · 공용 · Claude Pro', '02 · 공용 · Claude Pro', '메인 · Claude Pro', '메인 · Codex'].sort());
  assert.deepEqual(Object.keys((await readHub(s, 'plain')).out).sort(), ['01 Claude Pro', '01 Codex', '02 Claude Pro', '03 Claude Pro'].sort(), '권한이 없으면 메모를 쓰지 않는다');
});

test('허브: 데이터 원본이 없으면 503이고 빈 목록으로 위장하지 않는다', async (t) => {
  const s = await start(t, { state: null });
  const r = await s.req(FILES, { headers: s.bearer('Public-PC') });
  assert.equal(r.status, 503); assert.ok(!('files' in r.json));
});
