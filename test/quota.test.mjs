import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { applyScope, disabledSubscriptions } from '../src/viewer-access.mjs';
import { safeWord } from '../src/quota-windows.mjs';
import { summarize } from '../src/quota-details.mjs';
import { textBar, toT3 } from '../src/t3-quota.mjs';
import { checkServeChange } from '../src/serve-diff.mjs';
import { AliasBook, identifyAccounts } from '../src/alias-book.mjs';
import { QuotaReader } from '../src/quota-service.mjs';
import { loadSettings } from '../src/settings.mjs';
import { classifyAccounts, DEFAULT_THRESHOLDS, withNames } from '../src/account-state.mjs';
import { accountRows } from '../src/account-rows.mjs';
import { NOW, SECRETS, account, assertT3, at, fixture, win } from './helpers.mjs';

function norm({ accounts, apiKeys = [] }, now = NOW) {
  const n = {}; const map = {};
  const identified = identifyAccounts(accountRows({ cpa: { accounts, apiKeys } }), (p, id) => (map[p + id] ??= `${p}-${String((n[p] = (n[p] ?? 0) + 1)).padStart(2, '0')}`));
  return classifyAccounts(identified, { now });
}
const one = (windows, o) => norm({ accounts: [account(1, 'claude', windows, o)] })[0];
const w = (a, id) => a.windows.find((x) => x.id === id);

test('창 상태: 최신·오래됨·대기·만료·결측을 구분한다', () => {
  const a = norm(fixture());
  assert.equal(w(a.find((x) => x.id === 'claude-01'), 'five_hour').state, 'fresh');
  assert.equal(w(a.find((x) => x.id === 'claude-01'), 'five_hour').remainingPercent, 40);
  assert.equal(w(a.find((x) => x.id === 'claude-01'), 'weekly').remainingPercent, 76.54);
  const idle = a.find((x) => x.id === 'codex-01');
  assert.equal(w(idle, 'five_hour').state, 'expired');
  assert.equal(w(idle, 'weekly').state, 'stale');
  assert.equal(w(a.find((x) => x.id === 'codex-04'), 'five_hour').state, 'pending');
  assert.equal(w(a.find((x) => x.id === 'codex-03'), 'five_hour').state, 'missing');
});

test('요청이 없던 계정은 2시간마다 조회하므로 그때까지 최신으로 본다', () => {
  const at = (age, o) => w(one([win('weekly', 30, 5000, -age)], o), 'weekly').state;
  assert.deepEqual([at(119, { idle: true }), at(131, { idle: true }), at(31, { idle: false }), at(31, { idle: 'yes' }), at(31)], ['fresh', 'stale', 'stale', 'stale', 'stale']);
  assert.equal(w(one([win('five_hour', 30, -1, -100)], { idle: true }), 'five_hour').state, 'pending', '초기화가 지난 값은 그대로 치운다');
});

test('값을 모르는 창에는 어떤 비율도 넣지 않는다', () => {
  for (const a of norm(fixture())) for (const x of a.windows) {
    if (['pending', 'expired', 'missing'].includes(x.state)) assert.deepEqual([x.usedPercent, x.remainingPercent], [null, null]);
    else assert.equal(typeof x.remainingPercent, 'number');
  }
});

test('초기화 시각이 없으면 창 길이보다 오래된 관측을 만료로 본다', () => {
  assert.equal(w(one([win('five_hour', 0, undefined, -299)]), 'five_hour').state, 'stale');
  assert.equal(w(one([win('five_hour', 0, undefined, -301)]), 'five_hour').state, 'expired');
});

test('잘못된 값은 결측으로 처리하고 100 초과는 100으로 제한한다', () => {
  for (const bad of [null, '50', NaN, -1, undefined]) assert.equal(w(one([win('weekly', bad, 100, -1)]), 'weekly').state, 'missing');
  assert.equal(w(one([win('weekly', 130, 100, -1)]), 'weekly').remainingPercent, 0);
});

test('계정 상태 판정', () => {
  const s = Object.fromEntries(norm(fixture()).map((a) => [a.id, a.availability.status]));
  assert.deepEqual(s, {
    'claude-01': 'available', 'claude-02': 'exhausted', 'claude-03': 'available', // 모델 전용 한도 소진은 계정 소진이 아니다
    'codex-01': 'unverified', 'codex-02': 'unknown', 'codex-03': 'available', 'codex-04': 'unverified',
    'openai-api-01': 'not_applicable',
  });
  const ok = [win('weekly', 1, 100, -1)];
  assert.equal(one(ok, { signIn: true, cooldownUntil: at(9) }).availability.status, 'auth_error');
  assert.deepEqual(one(ok, { cooldownUntil: at(9) }).availability, { status: 'limited', until: at(9) });
  for (const cooldownUntil of [at(-1), null, undefined, 'soon', 5]) assert.equal(one(ok, { cooldownUntil }).availability.status, 'available');
  assert.equal(one([win('five_hour', 100, 10, -1), win('weekly', 100, 900, -1)]).availability.until, at(900));
});

test('T3 v1: 규격을 지키고 만료·결측 창과 비용 권한이 없는 API 키를 뺀다', () => {
  const out = toT3(withNames(norm(fixture())), NOW);
  assertT3(out);
  const get = (id) => out.accounts.find((a) => a.id === id);
  assert.equal(get('openai-api-01'), undefined);
  assert.deepEqual(get('codex-01'), { id: 'codex-01', label: '🟪 Codex 02 · Team · 5시간 최근 값 없음', windows: [{ id: 'weekly', kind: 'weekly', label: '▰▰▰▰▰▰▰▰▰▱ 주간 · 7시간 전 관측 ⚪', usedPercent: 10, resetsAt: at(9000) }] });
  assert.deepEqual(get('codex-02'), { id: 'codex-02', label: '🟪 Codex 03 · 요금제 미확인 (현재 값 없음)', windows: [] });
  assert.equal(get('claude-03').windows.find((x) => x.id === 'model_weekly_fable').kind, 'other');
  assert.ok(!('resetsAt' in get('claude-03').windows.find((x) => x.id === 'five_hour')));
});

test('T3 v1 라벨: 막대와 색 표시가 잔여율과 맞고, 남은 값과 빈 값을 혼동하지 않는다', () => {
  assert.deepEqual([0, 0.4, 1, 14, 50, 96, 99.9, 100].map((r) => [...textBar(r)].filter((c) => c === '▰').length), [0, 1, 1, 1, 5, 9, 9, 10]);
  for (const r of [0, 33.3, 100]) assert.equal([...textBar(r)].length, 10);
  const t3 = (used, ...more) => toT3(withNames([one([win('weekly', used, 100, -1), ...more])]), NOW).accounts[0];
  // 계정 앞에는 공급자만 적고, 한도 줄 끝의 색은 그 한도만 따른다.
  assert.deepEqual([0, 79, 80, 94, 95, 100].map((n) => /주간 ?(.*)$/u.exec(t3(n).windows[0].label)[1]), ['🟢', '🟢', '🟡', '🟡', '🔴', '🔴'], '한도 줄 끝의 색은 그 한도를 따른다');
  assert.equal(t3(40).label, '🟧 Claude 01 · 요금제 미확인');
  assert.equal(t3(100).label, '🟧 Claude 01 · 요금제 미확인 · 한도 소진');
  assert.equal(t3(40, win('five_hour', 100, 60, -1)).label, '🟧 Claude 01 · 요금제 미확인 · 한도 소진', '5시간 소진은 문구로만 알린다');
  assert.deepEqual(t3(40, win('five_hour', 96, 60, -1)).windows.map((x) => [x.kind, [...x.label].at(-1)]), [['session', '🔴'], ['weekly', '🟢']]);
  // 5시간 한도가 있는 계정은 초기화 직후에도 있다는 사실을 알린다. 원래 없는 계정에는 적지 않는다.
  assert.equal(t3(40, win('five_hour', 30, -1, -1)).label, '🟧 Claude 01 · 요금제 미확인 · 5시간 갱신 대기');
  assert.equal(t3(40, win('five_hour', 30, -1, -5)).label, '🟧 Claude 01 · 요금제 미확인', '주간만 새로 관측되면 5시간 한도가 없는 계정이다');
});

test('T3 v1 API 키: 소액, 0, 누락을 구분하고 구독 뒤에 둔다', () => {
  const key = (id, month, extra) => ({ id, type: 'api_key', provider: 'openai-api', providerLabel: 'OpenAI API', label: id, apiUsage: { month }, ...extra });
  const labels = (...list) => toT3(withNames(list), NOW).accounts.map((a) => a.label);
  assert.deepEqual(labels(key('K1', { usd: 0, partial: false }), key('K2', { usd: 0.8421, partial: true }), key('K3', { usd: 0.00001 }), key('K4', { usd: null, partial: true }), key('K5', { usd: -1234.5 })), [
    '🔑 K1 · 이번 달 $0.00', '🔑 K2 · 이번 달 $0.8421 (일부 누락)', '🔑 K3 · 이번 달 $0.0001 미만', '🔑 K4 · 이번 달 비용 확인 불가', '🔑 K5 · 이번 달 -$1,234.50']);
  assert.deepEqual(labels(key('K1', { usd: 1 }, { apiBalance: null, note: '썸네일' }), key('K2', { usd: 2 }, { apiBalance: null })), ['🔑 썸네일 · OpenAI API · 이번 달 $1.00', '🔑 K2 · 이번 달 $2.00']);
  assert.deepEqual(labels({ id: 'K1', type: 'api_key', provider: 'openai-api', label: 'K1', note: '메모' }), [], '비용을 볼 수 없는 토큰에는 이름도 적지 않는다');
  const mixed = toT3(withNames([key('K1', { usd: 1 }), one([win('weekly', 10, 100, -1)])]), NOW);
  assertT3(mixed);
  assert.deepEqual(mixed.accounts.map((a) => a.id), ['claude-01', 'K1']);
});

test('원본 식별자가 결과에 남지 않는다', () => {
  const st = fixture();
  st.accounts[0].plan = 'secret.person1@example.com';
  st.accounts[0].windows[0].family = 'deadbeef00001111';
  const a = norm(st);
  const text = JSON.stringify([a, summarize(a), toT3(a, NOW)]);
  for (const s of SECRETS) assert.ok(!text.includes(s), s);
  for (const v of ['a@b.c', 'x/y', 'deadbeefdeadbeef', 'user.json', 'a'.repeat(30), 5, null]) assert.equal(safeWord(v), null);
});

test('표시 범위는 요약에도 적용되고, 범위가 없으면 아무것도 보이지 않는다', () => {
  const a = norm(fixture());
  const v = applyScope(a, { accounts: ['codex-01'] });
  assert.deepEqual(v.map((x) => x.id), ['codex-01']);
  assert.deepEqual(summarize(v).map((p) => [p.id, p.subscriptions]), [['codex', 1]]);
  // 공급자 이름은 그 공급자의 모든 계정이고, 계정 별칭과 섞어 쓸 수 있다.
  const ids = (accounts) => applyScope(a, { accounts }).map((x) => x.id).sort();
  assert.deepEqual(ids(['claude']), ['claude-01', 'claude-02', 'claude-03']);
  assert.deepEqual(ids(['claude', 'codex-02']), ['claude-01', 'claude-02', 'claude-03', 'codex-02']);
  for (const none of [[], ['claude-0'], ['clau'], 'claude', null]) assert.deepEqual(ids(none), []);
  assert.equal(applyScope(a, {}).length, 0);
});

test('모든 구독에 요금제가 있고, 비활성 계정은 목록과 요약에서 빠진다', () => {
  const st = fixture();
  st.accounts[0].plan = 'max_20x'; st.accounts[1].disabled = true;
  const all = norm(st), full = { accounts: '*' };
  const v = applyScope(all, full);
  assert.ok(all.some((a) => a.id === 'claude-02') && !v.some((a) => a.id === 'claude-02'));
  assert.equal(summarize(v).find((p) => p.id === 'claude').subscriptions, 2);
  assert.ok(!toT3(v, NOW).accounts.some((a) => a.id === 'claude-02'));
  assert.ok(v.every((a) => (a.type === 'subscription') === (a.planLabel !== null)));
  const plan = Object.fromEntries(v.map((a) => [a.id, a.planLabel]));
  assert.deepEqual([plan['claude-01'], plan['claude-03'], plan['codex-01'], plan['openai-api-01']], ['Ultra', '요금제 미확인', 'Team', null]);
});

test('비활성 구독은 계정 범위 안에서만 세고 API 키는 뺀다', () => {
  const st = fixture();
  for (const a of [st.accounts[1], st.accounts[3], st.accounts[4], st.apiKeys[0]]) a.disabled = true; // claude-02, codex-01(Team), codex-02, API 키
  const all = norm(st), full = { accounts: '*' };
  const ids = (accounts) => disabledSubscriptions(all, { accounts }).accounts.map((a) => a.id);
  assert.deepEqual(ids('*'), ['claude-02', 'codex-01', 'codex-02']);
  assert.equal(disabledSubscriptions(all, full).count, 3);
  assert.deepEqual(ids(['claude']), ['claude-02']);
  assert.deepEqual(ids(['codex-02', 'codex-04']), ['codex-02']);
  assert.deepEqual(ids(undefined), []);
  assert.deepEqual(Object.keys(disabledSubscriptions(all, full).accounts[0]), ['id', 'name', 'label', 'provider', 'providerLabel', 'plan', 'planLabel']);
});

test('요금제 코드는 공급자별 현재 이름으로 표시한다', () => {
  const label = (provider, plan) => norm({ accounts: [account(1, provider, null, { plan })] })[0].planLabel;
  const check = (provider, names) => { for (const [code, name] of Object.entries(names)) assert.equal(label(provider, code), name, `${provider} ${code}`); };
  check('codex', { free: 'Free', go: 'Go', plus: 'Plus', prolite: 'Pro 100', 'pro-lite': 'Pro 100', pro: 'Pro 200', promax: 'Pro 500', team: 'Team',
    self_serve_business_usage_based: 'Business', self_serve_business_prolite: 'Business Premium', enterprise_cbp_automation: 'Enterprise (Automation)', edu_plus: 'Edu Plus' });
  check('claude', { free: 'Free', pro: 'Pro', max: 'Max', max_5x: 'Max', max_20x: 'Ultra', ultra: 'Ultra', team: 'Team' });
  // 모르는 코드는 아는 요금제로 바꾸지 않고 그대로 적는다. 코드 모양이 아니면 버린다.
  check('codex', { new_plan: 'New Plan', constructor: 'Constructor', unknown: '요금제 미확인', some_long_unlisted_business_plan: 'Some Long Unlisted Business Plan', ['x'.repeat(41)]: '요금제 미확인', 'a0b1c2d3e4f5a6': '요금제 미확인', 'a@b.com': '요금제 미확인' });
});

test('표시 번호와 목록은 요금제 높은 순이고 id는 바뀌지 않는다', () => {
  const rows = [['a', 'team'], ['b', 'plus', true], ['c', 'prolite'], ['d', 'new_plan'], ['e', 'pro'], ['f', null], ['g', 'team'], ['h', 'promax']];
  const all = norm({ accounts: rows.map(([id, plan, disabled]) => account(id, 'codex', null, { plan, disabled })) });
  assert.deepEqual(all.map((a) => [a.label, a.id, a.planLabel]), [
    ['Codex 01', 'codex-08', 'Pro 500'], ['Codex 02', 'codex-05', 'Pro 200'], ['Codex 03', 'codex-03', 'Pro 100'], ['Codex 04', 'codex-01', 'Team'],
    ['Codex 05', 'codex-07', 'Team'], ['Codex 06', 'codex-04', 'New Plan'], ['Codex 07', 'codex-06', '요금제 미확인'], ['Codex 08', 'codex-02', 'Plus']]);
  // 일부 계정만 보는 조회자도 같은 번호를 본다.
  assert.deepEqual(applyScope(all, { accounts: ['codex-01'] }).map((a) => a.label), ['Codex 04']);
});

test('별칭은 재시작·순서 변경·삭제 뒤에도 유지된다', (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'quota-alias-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const b1 = AliasBook.ensure(dir, { writable: true });
  assert.equal(b1.aliasFor('claude', 'one'), 'claude-01');
  assert.equal(b1.aliasFor('claude', 'two'), 'claude-02');
  b1.flush();
  const b2 = new AliasBook(dir);
  assert.equal(b2.aliasFor('claude', 'new'), 'claude-03');
  assert.equal(b2.aliasFor('claude', 'two'), 'claude-02');
  writeFileSync(path.join(dir, 'aliases.json'), '{broken');
  assert.throws(() => new AliasBook(dir), /손상/);
});

test('소스 상태: 잠시 못 읽으면 직전 값, 길어지면 오래됨, 처음부터 없으면 사용 불가', (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'quota-src-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const collectorPath = path.join(dir, 'quota.json');
  let now = NOW;
  const r = new QuotaReader({ collectorPath, thresholds: DEFAULT_THRESHOLDS, labels: {}, aliases: AliasBook.ensure(dir, { writable: true }), clock: () => now });
  assert.deepEqual([r.read().source.status, r.read().accounts], ['unavailable', []]);
  writeFileSync(collectorPath, JSON.stringify(fixture()));
  now += 6_000; assert.equal(r.read().source.status, 'ok');
  for (const x of SECRETS) assert.ok(!JSON.stringify(r.files.collector).includes(x), '수집기가 쓰지 않는 필드를 메모리에 남기지 않는다');
  // 형식이 다른 수집본은 일부만 받지 않고 통째로 버린다.
  for (const broken of ['{"accounts": [{"id": "secret.pers', '{}', JSON.stringify({ ...fixture(), accounts: [null] }), JSON.stringify({ ...fixture(), apiKeys: undefined })]) {
    writeFileSync(collectorPath, broken);
    now += 6_000; const x = r.read();
    assert.equal(x.source.status, 'ok'); assert.equal(x.accounts.length, 8);
  }
  now += 31 * 60_000; assert.equal(r.read().source.status, 'stale');
  writeFileSync(collectorPath, JSON.stringify({ ...fixture(), at: new Date(now).toISOString() }));
  now += 6_000; assert.equal(r.read().source.status, 'ok');
});

test('Tailscale 비교: /quota 추가만 통과시키고 Funnel 꺼짐·/v1 손실을 잡는다', () => {
  const v1 = { '/v1': { Proxy: 'http://127.0.0.1:8317/v1' } };
  const before = { TCP: { 9443: { HTTPS: true }, 10000: { HTTPS: true } }, Web: { 'h:10000': { Handlers: { ...v1 } }, 'h:9443': { Handlers: { ...v1 } } }, AllowFunnel: { 'h:10000': true } };
  const P = 'http://127.0.0.1:18320/quota';
  const good = structuredClone(before); good.Web['h:10000'].Handlers['/quota'] = { Proxy: P };
  assert.deepEqual(checkServeChange(before, good, 10000, '/quota', P), []);
  assert.deepEqual(checkServeChange(good, before, 10000, '/quota', 'absent'), []);
  const noFunnel = structuredClone(good); delete noFunnel.AllowFunnel;
  assert.equal(checkServeChange(before, noFunnel, 10000, '/quota', P).length, 1);
  const noV1 = structuredClone(good); delete noV1.Web['h:9443'].Handlers['/v1'];
  assert.equal(checkServeChange(before, noV1, 10000, '/quota', P).length, 1);
  assert.equal(checkServeChange(before, before, 10000, '/quota', P).length, 1);
  assert.deepEqual(checkServeChange(before, good, 10000, '/quota', P, 'public'), []);
  assert.equal(checkServeChange(before, good, 10000, '/quota', P, 'private').length, 1);
  // 쓰지 않던 포트는 포트 설정이 함께 생긴다. 다른 포트의 변화는 여전히 잡는다.
  const fresh = structuredClone(before); fresh.TCP[8443] = { HTTPS: true }; fresh.Web['h:8443'] = { Handlers: { '/quota': { Proxy: P } } };
  assert.deepEqual(checkServeChange(before, fresh, 8443, '/quota', P, 'private'), []);
  assert.deepEqual(checkServeChange({}, { TCP: { 8443: { HTTPS: true } }, Web: { 'h:8443': { Handlers: { '/quota': { Proxy: P } } } } }, 8443, '/quota', P, 'private'), []);
  assert.equal(checkServeChange(before, fresh, 8443, '/quota', P, 'public').length, 1);
  delete fresh.TCP[9443]; assert.equal(checkServeChange(before, fresh, 8443, '/quota', P, 'private').length, 1);
});

test('설정: 기본값에 특정 PC의 경로나 주소가 없고 수집본이 없어도 열린다', (t) => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'quota-set-')), data = path.join(home, 'data');
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(data);
  assert.deepEqual(loadSettings(data).allowedHosts, []);
  const r = new QuotaReader({ ...loadSettings(data), aliases: AliasBook.ensure(data, { writable: true }) });
  assert.equal(r.read().source.status, 'unavailable', '경로가 없어도 멈추지 않는다');
  writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ allowedHosts: ['a.example.ts.net:9443'] }));
  assert.deepEqual(loadSettings(data).allowedHosts, ['a.example.ts.net:9443']);
});

test('이름: 메모가 있으면 메모이고, 번호는 메모가 없거나 볼 수 있는 이름이 겹칠 때만 쓴다', () => {
  const all = [['claude', 'Claude 01'], ['claude', 'Claude 02'], ['claude', 'Claude 03'], ['claude', '메인'], ['codex', 'Codex 01'], ['openai-api', 'OpenAI API']]
    .map(([provider, label], i) => ({ id: `a${i}`, provider, label, providerLabel: { claude: 'Claude', codex: 'Codex', 'openai-api': 'OpenAI API' }[provider], availability: { status: 'available' } }));
  const names = (accounts, notes, showNotes = true) => applyScope(all, { accounts, showNotes }, notes).map((a) => a.name);
  assert.deepEqual(names('*', {}), all.map((a) => a.label));
  assert.deepEqual(names('*', { a0: '업무', a4: '업무', a5: '업무' }), ['업무', 'Claude 02', 'Claude 03', '메인', '업무', '업무'], '다른 공급자의 같은 메모는 겹치지 않는다');
  const same = { a0: 'Work', a1: 'work', a3: 'work', a4: '개인' };
  assert.deepEqual(names('*', same), ['01 · Work', '02 · work', 'Claude 03', '메인 · work', '개인', 'OpenAI API']);
  assert.deepEqual(names(['a0', 'a2'], same), ['Work', 'Claude 03'], '볼 수 없는 계정과 겹친다는 사실은 알리지 않는다');
  assert.deepEqual(names('*', same, false), all.map((a) => a.label), '메모 권한이 없으면 번호만 쓴다');
  assert.deepEqual(names('*', { a0: 'Claude 02' }).slice(0, 2), ['01 · Claude 02', 'Claude 02'], '다른 계정의 번호를 메모로 적어도 구분된다');
});
