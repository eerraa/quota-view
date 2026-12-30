// 실행 중인 로컬 서비스를 실데이터로 검사한다. 토큰·식별자는 출력하지 않는다.
// 사용: node tools/verify-live.mjs
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { readViewers } from '../src/auth.mjs';
import { loadSettings } from '../src/settings.mjs';
import { readNotes } from '../src/account-notes.mjs';
import { readJson } from '../src/atomic-json.mjs';
import { FUNNEL, TAILNET, assertT3 } from '../test/helpers.mjs';

const home = process.env.QUOTA_VIEW_HOME ?? path.join(process.env.LOCALAPPDATA, 'QuotaView');
const settings = loadSettings(path.join(home, 'data'));
const tokenFile = (n) => path.join(home, 'handoff', `${n}.token.txt`);
const token = (n) => readFileSync(tokenFile(n), 'utf8').trim();
const viewers = Object.entries(readViewers(path.join(home, 'data'))).filter(([n, v]) => v.enabled && existsSync(tokenFile(n)));
const get = (p, headers = {}) => new Promise((ok, no) => http.get({ host: '127.0.0.1', port: settings.port, path: p, headers: { Host: `127.0.0.1:${settings.port}`, ...headers } }, (r) => {
  let text = ''; r.setEncoding('utf8'); r.on('data', (c) => { text += c; }); r.on('end', () => ok({ status: r.statusCode, text, json: () => JSON.parse(text) }));
}).on('error', no));
const auth = (n, h = {}) => ({ ...h, Authorization: `Bearer ${token(n)}` });
const pass = (m) => console.log(`통과  ${m}`);

const cpa = readJson(settings.collectorPath);
// CPA가 로그인 파일 이름에 적어 둔 이메일이 원본 식별 문자열이다. 이름만 읽고 내용은 열지 않는다.
const secrets = new Set();
for (const f of readdirSync(path.join(readJson(path.join(home, 'install.json')).cpaPath, 'oauth')).filter((f) => f.includes('@'))) {
  secrets.add(f.replace(/\.json(\.lock)?$/, ''));
  for (const mail of f.match(/[^\s_-][^\s_]*@[^\s-]+?\.[a-z]+/gi) ?? []) { secrets.add(mail); const [name] = mail.split('@'); if (name.length >= 8) secrets.add(name); }
}
assert.ok(secrets.size, '대조할 로그인 파일이 없습니다');
// 사용자가 직접 적은 메모에는 이메일이 있을 수 있다. 권한을 켠 토큰에 나가는 것은 유출이 아니므로 대조 전에 뺀다.
const mine = readViewers(path.join(home, 'data'))['MAIN-PC'], typed = [];
if (mine.showNotes === true) typed.push(...Object.values(readNotes(path.join(home, 'data'))));
const untyped = (text) => typed.filter((v) => typeof v === 'string' && v).sort((a, b) => b.length - a.length).reduce((t, v) => t.replaceAll(JSON.stringify(v).slice(1, -1), ''), text);
const clean = (raw, where) => { const text = untyped(raw); let n = 0; for (const s of secrets) if (text.includes(s)) n++; assert.equal(n, 0, `${where}: 원본 문자열 ${n}종 발견`); };

for (const p of ['/quota/api', '/quota/api/details']) { const r = await get(p); assert.equal(r.status, 401); clean(r.text, p); }
pass('미인증 요청은 401이고 데이터가 없음');

const t3 = await get('/quota/api', auth('MAIN-PC')); assert.equal(t3.status, 200);
const body = t3.json(); assertT3(body); assert.ok(t3.text.length < 1024 * 1024);
pass(`T3 v1 규격 충족 (계정 ${body.accounts.length}, 창 ${body.accounts.reduce((n, a) => n + a.windows.length, 0)}, ${t3.text.length}바이트)`);

const dr = await get('/quota/api/details', auth('MAIN-PC')); const d = dr.json();
{
  const ids = (list) => list.map((a) => a.id).sort();
  const sent = ids(body.accounts.filter((a) => a.label.startsWith('🔑'))), expected = ids(d.accounts.filter((a) => a.provider === 'openai-api'));
  assert.deepEqual(sent, mine.showApi === true ? expected : []);
  pass(`T3 응답의 API 키가 권한과 일치 (${sent.length}개)`);
}
for (const [type, list] of [['subscription', cpa.accounts], ['api_key', cpa.apiKeys]]) assert.equal(d.accounts.filter((a) => a.type === type).length, list.filter((a) => !a.disabled).length);
// The internal pseudonyms are keys in the alias book by design, but must not appear on the wire.
for (const a of [...cpa.accounts, ...cpa.apiKeys]) assert.ok(!t3.text.includes(a.digest) && !dr.text.includes(a.digest));
// 사용자가 CPA에 적은 메모에는 이메일이 있을 수 있다. 관리 화면만 쓰므로 응답은 메모를 빼지 않고 대조한다.
clean(JSON.stringify(cpa, (key, value) => (key === 'note' ? undefined : value)), 'collector snapshot');
clean(t3.text, 'api'); clean(dr.text, 'details'); clean((await get('/quota')).text, 'html');
assert.ok(!/@/.test(untyped(t3.text + dr.text))); assert.ok(!/priority|cpaNote/i.test(t3.text + dr.text));
const uses = (v) => ['own', 'all'].includes(v.activity);
assert.equal('recentRoutes' in d, uses(mine), 'recentRoutes: 권한과 다름');
for (const [field, on] of [['lastUsedAt', uses(mine)], ['inUse', uses(mine)], ['note', mine.showNotes === true]]) assert.equal(d.accounts.some((a) => field in a), on, `${field}: 권한과 다름`);
pass(`사용 순서 ${d.accounts.filter((a) => a.usageOrder).map((a) => `${a.label}=${a.usageOrder.rank}${a.usageOrder.current ? '*' : ''}`).join(', ')}`);
pass(`응답에 원본 식별 문자열 없음 (로그인 파일 이름과 이메일 ${secrets.size}종 대조)`);

assert.ok(d.accounts.every((a) => a.availability.status !== 'disabled') && d.providers.every((p) => !p.counts.disabled));
const inactive = cpa.accounts.filter((a) => a.disabled).length;
pass(`활성 목록과 집계에서 비활성 계정 제외 (CPA 비활성 ${inactive}개)`);
// 실제 권한은 바꾸지 않고 현재 설정대로인지만 본다.
for (const [n, v] of viewers) {
  const r = await get('/quota/api/details', auth(n)); assert.equal(r.status, 200);
  const got = r.json();
  if (v.accounts === '*') assert.equal(got.disabledSubscriptions.count, inactive);
  else for (const a of [...got.accounts, ...got.disabledSubscriptions.accounts]) assert.ok(v.accounts.includes(a.id) || v.accounts.includes(a.provider), `${n}: 범위 밖의 계정이 나감`);
  for (const [field, on] of [['activity', uses(v)], ['recentRoutes', uses(v)], ['lastUsedAt', uses(v)], ['note', v.showNotes], ['apiUsage', v.showApi], ['apiBalance', v.showApi]])
    if (on !== true) assert.ok(!r.text.includes(`"${field}"`), `${n}: 권한 없이 ${field}가 나감`);
  if (v.showNotes !== true) assert.ok([...got.accounts, ...got.disabledSubscriptions.accounts].every((a) => a.name === a.label), `${n}: 권한 없이 메모가 이름으로 나감`);
  assert.equal(new Set(got.accounts.map((a) => `${a.provider} ${a.name}`)).size, got.accounts.length, `${n}: 이름이 같은 계정이 있음`);
  assert.equal(got.activity?.scope ?? 'off', v.activity, `${n}: 사용 현황 단계가 다름`);
  const clients = readJson(settings.activityPath).clients; assert.ok(Array.isArray(clients), 'API 키 이름을 읽지 못했습니다');
  const paired = clients.find((c) => c.name.toLowerCase() === n.toLowerCase());
  if (v.activity === 'own') assert.equal(got.activity.keyFound, !!paired, `${n}: 이름 대조가 다름`);
  // 다른 토큰과 짝인 키의 이름은 어느 응답에도 없어야 한다. 계정 메모에 같은 글이 있을 수 있어 필드 이름으로 본다.
  assert.ok(!/"clients?"/.test(r.text), `${n}: 키 이름이 나감`);
  pass(`${n}: 조회 범위와 권한대로 응답 (사용 현황 ${v.activity}, 이름이 같은 API 키 ${paired ? '있음' : '없음'})`);
}
// T3 Code처럼 허브 주소를 읽어 상세 응답과 대조한다.
const post = (p, headers, body) => new Promise((ok, no) => { const q = http.request({ host: '127.0.0.1', port: settings.port, path: p, method: 'POST', headers: { Host: `127.0.0.1:${settings.port}`, 'Content-Type': 'application/json', ...headers } }, (r) => { let text = ''; r.setEncoding('utf8'); r.on('data', (c) => { text += c; }); r.on('end', () => ok({ status: r.statusCode, text })); }); q.on('error', no); q.end(JSON.stringify(body)); });
const HUB = '/quota/hub/v0/management/';
assert.equal((await get(`${HUB}auth-files`)).status, 401);
const files = await get(`${HUB}auth-files`, auth('MAIN-PC')); assert.equal(files.status, 200); clean(files.text, 'hub'); assert.ok(!/@/.test(untyped(files.text)));
let bars = 0, empty = 0;
for (const f of files.json().files) {
  const url = f.provider === 'claude' ? 'https://api.anthropic.com/api/oauth/usage' : 'https://chatgpt.com/backend-api/wham/usage';
  const r = await post(`${HUB}api-call`, auth('MAIN-PC'), { auth_index: f.auth_index, method: 'GET', url }); assert.equal(r.status, 200); clean(r.text, 'hub usage');
  const { status_code: code, body } = JSON.parse(r.text), a = d.accounts.find((x) => x.id === f.auth_index);
  assert.ok(a.name === a.label ? f.id.includes(a.label.split(' ').at(-1)) : f.id.startsWith(`${a.name} · `)); if (code === 401) { assert.equal(a.availability.status, 'auth_error'); continue; }
  assert.equal(code, 200); const u = JSON.parse(body);
  const got = f.provider === 'claude' ? [u.five_hour, u.seven_day].filter(Boolean).map((x) => x.utilization).concat(u.limits.map((x) => x.percent)) : [u.rate_limit.primary_window, u.rate_limit.secondary_window].filter(Boolean).map((x) => x.used_percent);
  const known = a.windows.map((w) => w.usedPercent); assert.ok(got.every((v) => known.includes(v)), '허브 값이 상세 응답과 다릅니다. 갱신 중이면 다시 확인하세요.');
  bars += got.length; if (!got.length) empty++;
}
assert.equal(files.json().files.length, d.accounts.filter((a) => a.type === 'subscription' && ['claude', 'codex'].includes(a.provider)).length);
pass(`T3 Code 허브 형식: 계정 ${files.json().files.length}개, 막대 ${bars}개, 최근 값이 없는 계정 ${empty}개`);
const unknownPlan = d.accounts.filter((a) => a.planLabel === '요금제 미확인').length;
const subscriptions = d.accounts.filter((a) => a.type === 'subscription');
assert.ok(subscriptions.every((a) => a.planLabel)); assert.equal(unknownPlan, 0, `요금제 미확인 ${unknownPlan}개`);
pass(`모든 구독에 요금제 있음: ${subscriptions.map((a) => `${a.id}=${a.planLabel}`).join(', ')}`);
const connections = d.accounts.filter((a) => a.type === 'api_key');
assert.ok(connections.every((a) => a.provider.endsWith('-api') && a.provider !== 'other-api'), '유형을 모르는 API 연결이 있습니다');
pass(`모든 API 연결에 유형 있음: ${connections.map((a) => a.label).join(', ')}`);

const states = {}, avail = {};
for (const a of d.accounts) { avail[a.availability.status] = (avail[a.availability.status] ?? 0) + 1; for (const w of a.windows) {
  states[w.state] = (states[w.state] ?? 0) + 1;
  if (w.usedPercent === null) assert.equal(w.remainingPercent, null); else assert.ok(['fresh', 'stale'].includes(w.state) && Math.abs(w.usedPercent + w.remainingPercent - 100) < 0.01);
  if (w.resetsAt && Date.parse(w.resetsAt) <= Date.parse(d.generatedAt)) assert.equal(w.remainingPercent, null, '초기화가 지난 창에 잔여율이 있음');
} }
// 원본 (사용률, 관측 시각) 쌍이 응답에 그대로 있는지 대조한다. 그 사이 갱신된 값은 제외한다.
const key = (u, o) => `${Math.min(100, Math.round(u * 100) / 100)}|${new Date(o).toISOString()}`;
const source = new Set(cpa.accounts.flatMap((a) => a.windows.map((w) => key(w.used_percent, w.observed_at))));
const shown = d.accounts.flatMap((a) => a.windows).filter((w) => w.usedPercent !== null);
const match = shown.filter((w) => source.has(key(w.usedPercent, w.observedAt))).length;
assert.equal(match, shown.length, '표시된 관측값이 수집본에 없습니다. 갱신 중이면 다시 확인하세요.');
pass(`수집본의 값과 일치 ${match}/${shown.length}`);
console.log('      창 상태', states, '\n      계정 상태', avail, '\n      소스', d.source.status);

const [host] = settings.allowedHosts;
if (host) {
  for (const [n, v] of viewers) for (const [channel, h] of [['tailnet', TAILNET], ['funnel', FUNNEL]]) {
    const r = await get('/quota/api', auth(n, { ...h, Host: host, 'X-Forwarded-Host': host }));
    assert.equal(r.status, channel === 'tailnet' || v.internet === true ? 200 : 401, `${n} ${channel}`);
  }
  pass('인터넷 접속 제한 (Tailscale 헤더를 흉내 낸 로컬 요청)');
} else console.log('생략  인터넷 접속 제한: settings.json에 allowedHosts가 없음');

for (const f of ['logs/service.log', 'aliases.json', 'viewers.json']) {
  const p = path.join(home, 'data', f); if (!existsSync(p)) continue;
  const text = readFileSync(p, 'utf8'); clean(text, f);
  for (const [n] of viewers) assert.ok(!text.includes(token(n)), `${f}: 토큰 발견`);
}
pass('로그와 저장 파일에 토큰·원본 식별 문자열 없음');
