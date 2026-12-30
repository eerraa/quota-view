import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { listenManager } from '../src/manager.mjs';
import { AliasBook } from '../src/alias-book.mjs';
import { readNotes, saveNote } from '../src/account-notes.mjs';
import { assertT3, digestOf, start } from './helpers.mjs';

const iso = (minutes) => new Date(Date.now() + minutes * 60_000).toISOString();
/** [번호, 우선순위, 사용률, 추가 필드]로 CPA 수집본을 만든다. */
const digest = (n) => digestOf('claude', `p${n}`);
const snapshot = (rows) => ({ at: iso(0), apiKeys: [], accounts: rows.map(([n, priority, used, o]) => ({
  provider: 'claude', digest: digest(n), plan: 'pro', disabled: false, priority,
  windows: [{ kind: 'weekly', used_percent: used, resets_at: iso(900), observed_at: iso(-1) }], ...o })) });
async function setup(t, rows, viewers) {
  const s = await start(t, { state: snapshot(rows), viewers });
  return { ...s, get: async (name, p = '/quota/api/details') => (await s.req(p, { headers: s.bearer(name) })).json };
}

test('우선순위 숫자는 내보내지 않고 큰 값부터 1순위, 2순위로 바꾼다', async (t) => {
  const s = await setup(t, [[1, 9731, 10], [2, 4417, 20], [3, 4417, 30], [4, 1, 0, { disabled: true, windows: [] }]],
    (m) => ({ All: m('All'), Part: m('Part', { accounts: ['claude-02'] }) }));
  const all = await s.get('All');
  assert.deepEqual(all.accounts.map((a) => a.usageOrder), [{ rank: 1, of: 2, current: true }, { rank: 2, of: 2, current: false }, { rank: 2, of: 2, current: false }], '비활성 계정은 순위를 만들지 않는다');
  const t3 = await s.get('All', '/quota/api'), hub = await s.get('All', '/quota/hub/v0/management/auth-files');
  assertT3(t3);
  assert.equal(t3.accounts[0].label, '🟧 Claude 01 · Pro · 1순위');
  assert.equal(hub.files[1].id, '02 2순위 · Claude Pro');
  for (const x of [all, t3, hub]) assert.doesNotMatch(JSON.stringify(x), /9731|4417|priority/i);
  assert.deepEqual((await s.get('Part')).accounts.map((a) => a.usageOrder.rank), [2], '범위가 좁아도 같은 순위를 본다');
});

test('앞 순위가 모두 막히면 다음 순위가 차례이고, 순서를 모르면 순위를 만들지 않는다', async (t) => {
  const s = await setup(t, [[1, 3, 100], [2, 2, 20], [3, 1, 30]], (m) => ({ All: m('All') }));
  assert.deepEqual((await s.get('All')).accounts.map((a) => a.usageOrder.current), [false, true, false]);
  const old = await setup(t, [[1, 3, 10], [2, undefined, 20]], (m) => ({ All: m('All') }));
  assert.deepEqual((await old.get('All')).accounts.map((a) => a.usageOrder), [null, null]);
});

test('사용 중은 ECPA 기록의 정확한 시각으로 정하고, 그 기록이 없거나 멈추면 CPA의 10분 단위 기록을 쓴다', async (t) => {
  const s = await setup(t, [[1, 1, 10, { usedAt: iso(0) }], [2, 1, 20, { usedAt: iso(-8) }], [3, 1, 30, { usedAt: iso(-1) }], [4, 1, 40, { usedAt: null }]],
    (m) => ({ Use: m('Use', { activity: 'all' }), Old: m('Old') }));
  const put = (accounts) => writeFileSync(s.activityPath, JSON.stringify({ at: iso(0), accounts: accounts && Object.fromEntries(accounts.map(([n, at]) => [digest(n), at])) }));
  const use = async () => (await s.get('Use')).accounts.map((a) => [a.inUse, a.lastUsedAt]);
  const exact = [iso(-.2), iso(-9), iso(-40), iso(-.5)];
  put(exact.map((at, i) => [i + 1, at]));
  const rows = await use();
  assert.deepEqual(rows[0], [true, exact[0]]);
  assert.deepEqual(rows[1], [false, exact[1]], '1분이 지나면 사용 중이 아니다');
  assert.equal(rows[2][0], true, 'ECPA가 놓친 요청은 CPA 기록으로 보인다'); assert.notEqual(rows[2][1], exact[2]);
  assert.deepEqual(rows[3], [true, exact[3]], 'CPA 목록보다 먼저 들어온 기록도 쓴다');
  assert.doesNotMatch(JSON.stringify(await s.get('Old')), /inUse|lastUsedAt/);
  assertT3(await s.get('Use', '/quota/api'));
  put(null); await new Promise((r) => { setTimeout(r, 1100); });
  assert.deepEqual((await use()).map((x) => x[0]), [true, true, true, false], 'ECPA 기록을 못 읽으면 CPA 기록만 쓴다');
});

test('최근 사용과 메모는 권한이 있는 토큰에만 필드가 생긴다', async (t) => {
  const used = iso(-3);
  const s = await setup(t, [[1, 1, 10, { usedAt: used, note: 'CPA 원본 메모' }], [2, 1, 0, { disabled: true, windows: [] }]], (m) => ({
    Old: m('Old'), Use: m('Use', { activity: 'all' }), Note: m('Note', { showNotes: true }), Other: m('Other', { showNotes: true, accounts: ['codex'] }) }));
  await s.get('Old'); // 별칭 장부가 만들어진다.
  saveNote(s.dataDir, 'claude-01', '회사 공용'); saveNote(s.dataDir, 'claude-02', '예비');
  for (const p of ['/quota/api/details', '/quota/api', '/quota/hub/v0/management/auth-files']) {
    assert.doesNotMatch(JSON.stringify(await s.get('Old', p)), /lastUsedAt|inUse|"note"|회사 공용|예비/);
    for (const name of ['Old', 'Use', 'Note']) assert.doesNotMatch(JSON.stringify(await s.get(name, p)), /CPA 원본 메모/, 'CPA 메모는 관리 화면에만 있다');
  }
  assert.equal((await s.get('Use')).accounts[0].lastUsedAt, used);
  const note = await s.get('Note');
  assert.equal(note.accounts[0].note, '회사 공용'); assert.deepEqual([note.accounts[0].name, note.disabledSubscriptions.accounts[0].name, (await s.get('Use')).accounts[0].name], ['회사 공용', '예비', 'Claude 01'], '권한이 없으면 번호가 이름이다'); assert.equal(note.disabledSubscriptions.accounts[0].note, '예비'); assert.ok(!('lastUsedAt' in note.accounts[0]));
  assert.match((await s.get('Note', '/quota/api')).accounts[0].label, /^🟧 회사 공용 · Claude · Pro/);
  assert.equal((await s.get('Note', '/quota/hub/v0/management/auth-files')).files[0].id, '회사 공용 · Claude Pro', '메모가 이름이면 번호를 붙이지 않는다');
  assert.doesNotMatch(JSON.stringify(await s.get('Other')), /회사 공용|예비/);
  // 직접 적은 이메일은 권한을 켠 토큰에만 나간다.
  writeFileSync(path.join(s.dataDir, 'notes.json'), JSON.stringify({ notes: { 'claude-01': 'me@example.com' } }));
  assert.equal((await s.get('Note')).accounts[0].note, 'me@example.com');
  for (const p of ['/quota/api/details', '/quota/api', '/quota/hub/v0/management/auth-files']) assert.doesNotMatch(JSON.stringify(await s.get('Other', p)), /@/);
  // 파일을 직접 고쳐 넣은 키나 손상된 파일이 응답을 망치지 않는다.
  writeFileSync(path.join(s.dataDir, 'notes.json'), JSON.stringify({ notes: { 'claude-01': `org-${'a'.repeat(12)}` } }));
  assert.equal((await s.get('Note')).accounts[0].note, null);
  writeFileSync(path.join(s.dataDir, 'notes.json'), '{broken');
  assert.equal((await s.get('Note')).accounts[0].note, null);
  assert.throws(() => saveNote(s.dataDir, 'claude-01', 'x'), /notes.json/);
  assert.equal(readFileSync(path.join(s.dataDir, 'notes.json'), 'utf8'), '{broken', '손상된 파일을 덮어쓰지 않는다');
});

test('관리 화면: 메모를 저장하고 CPA 메모를 제안하며, 새 권한은 꺼짐이 기본이다', async (t) => {
  const s = await setup(t, [], (m) => ({ Desk: m('Desk') }));
  const aliases = new AliasBook(s.dataDir, { writable: true }); aliases.aliasFor('claude', digest(1)); aliases.flush();
  mkdirSync(path.join(s.dir, 'collector')); writeFileSync(path.join(s.dir, 'collector', 'quota.json'), JSON.stringify(snapshot([[1, 88, 25, { note: '업무', noteIssue: 'other' }]])));
  const { server, origin, ticket } = await listenManager(s.dir);
  t.after(() => { server.closeAllConnections(); server.close(); });
  const page = await (await fetch(`${origin}/open`, { method: 'POST', body: new URLSearchParams({ ticket }) })).text();
  const key = /name="manager" content="([^"]+)"/.exec(page)[1];
  const call = (action, data = {}, headers = {}) => fetch(`${origin}/action`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Quota-Session': key, Origin: origin, ...headers }, body: JSON.stringify({ action, revision: 'x', ...data }) });
  const list = await (await call('list')).json();
  assert.deepEqual(list.catalog, [{ id: 'claude-01', label: 'Claude 01', provider: 'claude', plan: 'Pro', order: null, api: false, disabled: false, note: '', cpaNote: '업무', cpaNoteIssue: null, blocked: null, left: [{ label: '주간', percent: 75 }] }]);
  assert.deepEqual([list.rows[0].showNotes, list.rows[0].activity, list.clientNames], [false, 'off', null]);
  assert.deepEqual([list.unsupported, list.apiKeysRead, 'keys' in list], [0, true, false]);
  for (const [id, text] of [['claude-01', `sk-proj-${'a'.repeat(12)}`], ['claude-01', 'x'.repeat(41)], ['claude-01', 5], ['claude-99', '없음'], ['__proto__', 'x']]) assert.equal((await call('note', { id, text })).status, 400);
  assert.equal((await call('note', { id: 'claude-01', text: '회사' }, { Origin: 'https://example.org' })).status, 403);
  assert.deepEqual(readNotes(s.dataDir), {});
  assert.equal((await call('note', { id: 'claude-01', text: ' 회사 ' })).status, 200); assert.deepEqual(readNotes(s.dataDir), { 'claude-01': '회사' });
  for (const text of ['me@example.com', 'user-longname@example.com', 'task-force-team']) assert.equal((await (await call('note', { id: 'claude-01', text })).json()).note, text);
  assert.equal((await call('note', { id: 'claude-01', text: '' })).status, 200); assert.deepEqual(readNotes(s.dataDir), {});
});
