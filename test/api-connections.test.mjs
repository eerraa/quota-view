import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { AliasBook } from '../src/alias-book.mjs';
import { DEFAULT_SETTINGS } from '../src/settings.mjs';
import { QuotaReader } from '../src/quota-service.mjs';
import { NOW, account, apiKey, at, start, win } from './helpers.mjs';
import { applyScope, authorizeAccounts, disabledSubscriptions } from '../src/viewer-access.mjs';
import { summarize } from '../src/quota-details.mjs';
import { toT3 } from '../src/t3-quota.mjs';

async function open(t, clock = () => NOW) {
  const s = await start(t, { state: null }), aliases = new AliasBook(s.dataDir);
  const write = (accounts, apiKeys) => writeFileSync(s.collectorPath, JSON.stringify({ at: at(0), accounts, apiKeys }));
  const reader = () => new QuotaReader({ ...DEFAULT_SETTINGS, aliases, collectorPath: s.collectorPath, activityPath: s.activityPath, clock });
  return { ...s, aliases, write, reader };
}

test('쓰기 전에도 켜진 API 연결을 보여 주고, 끄거나 지운 연결은 숨기며 다른 연결의 별칭은 그대로다', async t => {
  const s = await open(t), scope = { accounts: '*' }, [one, two] = [apiKey(1), apiKey(2)];
  const shown = (o = scope) => applyScope(s.reader().read().accounts, o);
  s.write([], [one, two, apiKey(3, 'openai', { disabled: true })]);
  const first = shown();
  assert.deepEqual(first.map(a => a.id), ['openai-api-01', 'openai-api-02']);
  assert.ok(first.every(a => a.type === 'api_key' && a.availability.status === 'not_applicable' && !a.windows.length));
  assert.ok(!JSON.stringify(first).includes(one.digest));
  assert.equal(toT3(first, NOW).accounts.length, 0);
  assert.deepEqual(summarize(first).map(p => [p.apiKeys, p.subscriptions]), [[2, 0]]);
  assert.deepEqual(shown({ accounts: ['claude'] }), []);
  assert.equal(shown({ accounts: [first[1].id] }).length, 1);
  s.write([], [{ ...one, disabled: true }, two]);
  assert.deepEqual(shown().map(a => a.id), ['openai-api-02']);
  // 꺼 둔 연결은 관리 화면에서 찾을 수 있게 남지만, 켜진 연결의 이름과 조회 화면에는 드러나지 않는다.
  assert.deepEqual(s.reader().read().accounts.map(a => [a.id, a.label, a.availability.status]), [['openai-api-02', 'OpenAI API', 'not_applicable'], ['openai-api-01', 'OpenAI API 02', 'disabled']]);
  assert.deepEqual(disabledSubscriptions(s.reader().read().accounts, scope), { count: 0, accounts: [] });
  s.write([], []);
  assert.deepEqual(shown(), []);
});

test('모델별 한도와 길이를 모르는 한도도 버리지 않고 이름을 붙인다', async t => {
  const s = await open(t);
  s.write([account(1, 'codex', [win('monthly', 40, 6000, -1), { ...win('model_five_hour', 10, 200, -1), family: 'gpt-spark' }, { ...win('model_weekly', 20, 6000, -1), family: 'fable 5' }, win('other', 30, 6000, -1)])], []);
  const [row] = s.reader().read().accounts;
  assert.deepEqual(row.windows.filter(w => w.state !== 'missing').map(w => [w.id, w.label, w.remainingPercent]),
    [['monthly', '월간', 60], ['model_five_hour_gpt_spark', '모델 5시간 (Gpt-spark)', 90], ['model_weekly_fable_5', '모델 주간 (Fable 5)', 80], ['other', '기타 한도', 70]]);
});

test('초기화 직후 화면이 먼저 읽었어도 몇 초 뒤 들어온 새 값을 다음 요청이 받는다', async t => {
  let tick = NOW;
  const s = await open(t, () => tick), reader = s.reader(), used = () => reader.read().accounts[0].windows[0].usedPercent;
  s.write([account(1, 'claude', [win('five_hour', 66, 25, -3)])], []);
  assert.equal(used(), 66);
  s.write([account(1, 'claude', [win('five_hour', 1, 300, 0)])], []);
  tick += 1000;
  assert.equal(used(), 1);
});

test('API 연결은 CPA가 구분하는 유형으로 표시하고, 이미 정한 별칭은 바꾸지 않는다', async t => {
  const s = await open(t), { aliases } = s;
  const key = (n, kind, note = null) => ({ provider: 'x', digest: String(n).repeat(64), disabled: false, kind, note });
  aliases.aliasFor('codex', '1'.repeat(64)); // 유형을 구분하기 전에 정한 별칭
  const apiKeys = [key(1, 'openai'), key(2, 'openai'), key(3, 'claude'), key(4, 'openai-compatible', 'coralbricks'),
    key(5, 'meta'), key(6, 'vertex'), key(7, '<b>'), key(8, 'openai-compatible', 'me@example.com')];
  s.write([{ provider: 'codex', digest: '9'.repeat(64), windows: [] }], apiKeys);
  writeFileSync(s.activityPath, JSON.stringify({ at: at(0), accounts: { ['4'.repeat(64)]: at(0) },
    routes: [{ runtime: 'codex', model: 'glm', digest: '4'.repeat(64), completed: 2, lastAt: at(0) }] }));
  const { accounts, routes } = s.reader().read(), all = { accounts: '*', showNotes: true, activity: 'all' };
  assert.deepEqual(accounts.map(a => [a.id, a.label]).sort(), [
    ['claude-api-01', 'Claude API'], ['codex-01', 'OpenAI API 01'], ['codex-02', 'Codex 01'], ['meta-api-01', 'Muse API'],
    ['openai-api-01', 'OpenAI API 02'], ['openai-compatible-api-01', 'OpenAI 호환 API 01'], ['openai-compatible-api-02', 'OpenAI 호환 API 02'],
    ['other-api-01', '유형을 모르는 API'], ['vertex-api-01', 'Vertex API']]);
  // CPA에 적은 메모는 관리 화면에서 가져오기 전까지 어디에도 보내지 않고, 메모 권한이 없으면 필드도 없다.
  const coral = (viewer, notes) => applyScope(accounts, viewer, notes).find(a => a.id === 'openai-compatible-api-01');
  assert.equal(coral(all).note, null);
  assert.equal(coral(all, { 'openai-compatible-api-01': '실험용' }).note, '실험용');
  assert.equal(coral(all).inUse, true);
  assert.doesNotMatch(JSON.stringify(coral({ accounts: '*' })), /note/);
  assert.doesNotMatch(JSON.stringify(accounts), /coralbricks|example\.com|<b>/i);
  // 'Codex만'은 구독만 뜻한다. API는 유형 이름으로 따로 고른다.
  const ids = accounts_ => applyScope(accounts, { accounts: accounts_ }).map(a => a.id);
  assert.deepEqual(ids(['codex']), ['codex-02']);
  assert.deepEqual(ids(['openai-api']), ['codex-01', 'openai-api-01']);
  const sent = viewer => authorizeAccounts(accounts, viewer, { output: 'details', readNotes: () => ({}), readUsage: () => [], aliases: aliases.book.map, routes, now: NOW });
  assert.deepEqual(sent({ ...all, showApi: true }).recentRoutes.routes.map(r => r.accountId), ['openai-compatible-api-01'], '경로에는 구독이 아닌 연결도 나온다');
  assert.deepEqual(sent({ ...all, accounts: ['codex'] }).recentRoutes.routes, []);
  assert.deepEqual(sent({ ...all, showApi: true }).accounts.filter(a => 'apiUsage' in a).map(a => a.provider), ['openai-api', 'openai-api']);
});
