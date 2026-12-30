import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { saveNote } from '../src/account-notes.mjs';
import { PERMISSIONS } from '../src/permissions.mjs';
import { start } from './helpers.mjs';

test('상세 응답: 권한을 하나씩 끄면 그 데이터만 사라진다', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'quota-access-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const files = Object.fromEntries(['collector', 'activity', 'usage'].map(key => [key + 'Path', path.join(dir, key + '.json')]));
  const now = Date.UTC(2026, 5, 10, 12), at = new Date(now).toISOString();
  const key = 'c'.repeat(64), sub = 'a'.repeat(64), inactive = 'b'.repeat(64);
  const activeAndDisabled = body => [...body.accounts, ...body.disabledSubscriptions.accounts];
  const hide = {
    activity: body => { delete body.activity; delete body.recentRoutes; for (const a of body.accounts) { delete a.lastUsedAt; delete a.inUse; } },
    showNotes: body => { for (const a of activeAndDisabled(body)) { delete a.note; a.name = a.label; } },
    showApi: body => { for (const a of body.accounts) { delete a.apiUsage; delete a.apiBalance; } },
  };
  assert.deepEqual(Object.keys(hide).sort(), PERMISSIONS.map(p => p.field).sort());
  const all = { activity: 'all', showNotes: true, showApi: true };
  const s = await start(t, {
    state: null, clock: () => now, settings: files,
    viewers: make => ({ All: make('All', all), ...Object.fromEntries(Object.keys(hide).map(key =>
      [key, make(key, { ...all, [key]: key === 'activity' ? 'off' : false })])) }),
  });
  const write = (file, data) => writeFileSync(file, JSON.stringify(data));
  write(files.collectorPath, { at, accounts: [
    { provider: 'claude', digest: sub, plan: 'pro', windows: [] },
    { provider: 'claude', digest: inactive, plan: 'max_5x', disabled: true, windows: [] },
  ], apiKeys: [{ provider: 'codex', digest: key, disabled: false, kind: 'openai' }] });
  write(files.activityPath, { at, accounts: { [sub]: at }, routes: [
    { runtime: 'claude-code', model: 'sample-model', digest: sub, completed: 9, lastAt: at },
  ] });
  const period = { images: 2, requests: 1, usd: 1.25, partial: false };
  write(files.usagePath, { 1: { at: now / 1000, balance: { usd: 7, recordedAt: now / 1000 },
    rows: { [key]: { today: period, month: period } } } });
  saveNote(s.dataDir, 'claude-01', '활성 메모');
  saveNote(s.dataDir, 'claude-02', '비활성 메모');
  const details = async name => {
    const res = await s.req('/quota/api/details', { headers: s.bearer(name) });
    assert.equal(res.status, 200);
    return res.json;
  };
  const full = await details('All');
  const acct = full.accounts.find(a => a.type === 'subscription'), api = full.accounts.find(a => a.type === 'api_key');
  assert.deepEqual([acct.plan, acct.planLabel, acct.lastUsedAt, acct.inUse, acct.note], ['pro', 'Pro', at, true, '활성 메모']);
  assert.deepEqual([full.disabledSubscriptions.count, full.disabledSubscriptions.accounts[0].note], [1, '비활성 메모']);
  assert.deepEqual(api.apiUsage, { observedAt: at, today: period, month: period });
  assert.deepEqual(api.apiBalance, { usd: 7, recordedAt: at });
  for (const [permission, remove] of Object.entries(hide)) {
    const expected = structuredClone(full);
    expected.viewer.name = permission;
    remove(expected);
    assert.deepEqual(await details(permission), expected, permission);
  }
});

test("'내 요청만'은 이름이 같은 API 키의 요청만 세고, 짝이 없거나 모르면 다른 값으로 대신하지 않는다", async t => {
  const now = Date.UTC(2026, 5, 10, 12), iso = s => new Date(now - s * 1000).toISOString();
  const [first, second, hidden] = ['a', 'b', 'c'].map(c => c.repeat(64));
  const s = await start(t, { clock: () => now,
    state: { at: iso(0), apiKeys: [], accounts: [first, second, hidden].map((digest, i) => ({ provider: i === 2 ? 'codex' : 'claude', digest, windows: [], usedAt: iso(1) })) },
    viewers: make => ({ All: make('All', { activity: 'all' }), DESK: make('DESK', { activity: 'own', accounts: ['claude'] }), Lost: make('Lost', { activity: 'own' }), Off: make('Off') }) });
  const route = { runtime: 'codex', model: 'shared-model', digest: first, completed: 2, lastAt: iso(5) };
  const put = change => writeFileSync(s.activityPath, JSON.stringify({ at: iso(0), accounts: { [first]: iso(5), [second]: iso(6), [hidden]: iso(7) },
    routes: [{ ...route, client: 'Desk' }, { ...route, client: 'Someone', completed: 40 }, { ...route, client: null, completed: 300 },
      { ...route, digest: second, client: 'Someone', model: 'private-model' }, { ...route, digest: hidden, client: 'Desk', model: 'out-of-scope' }],
    clients: [{ name: 'Desk', accounts: { [first]: iso(5), [second]: iso(600), [hidden]: iso(7) } }, { name: 'Someone', accounts: { [first]: iso(5), [second]: iso(6) } }], ...change }));
  const get = async (name, url = '/quota/api/details') => { const r = await s.req(url, { headers: s.bearer(name) }); assert.equal(r.status, 200); return r; };
  const uses = body => body.accounts.map(a => [a.id, a.lastUsedAt, a.inUse]);
  put({});
  const all = (await get('All')).json;
  assert.deepEqual([all.activity, all.recentRoutes.routes.map(r => r.completed)], [{ scope: 'all' }, [342, 2, 2]], '모든 요청은 키를 나누지 않고 합친다');
  const mine = await get('DESK');
  assert.deepEqual(mine.json.activity, { scope: 'own', keyFound: true }, '대소문자는 구분하지 않는다');
  assert.deepEqual(uses(mine.json), [['claude-01', iso(5), true], ['claude-02', iso(600), false]], '다른 키가 방금 쓴 계정도 내 시각만 나온다');
  assert.deepEqual(mine.json.recentRoutes.routes.map(r => [r.accountId, r.completed]), [['claude-01', 2]]);
  for (const name of ['All', 'DESK', 'Lost', 'Off']) for (const url of ['/quota/api/details', '/quota/api', '/quota/hub/v0/management/auth-files']) assert.doesNotMatch((await get(name, url)).text, /Someone|"client/, '다른 키의 이름은 어디에도 보내지 않는다');
  assert.doesNotMatch(mine.text, /private-model|out-of-scope/);
  const nothing = [['claude-01', null, null], ['claude-02', null, null], ['codex-01', null, null]];
  const check = async (name, keyFound) => { const { json } = await get(name); assert.deepEqual([json.activity, json.recentRoutes, uses(json).slice(0, json.accounts.length)], [{ scope: 'own', keyFound }, null, nothing.slice(0, json.accounts.length)]); };
  await check('Lost', false);
  assert.ok(!('activity' in (await get('Off')).json));
  put({ clients: [] }); await check('DESK', false);
  for (const clients of [null, undefined, {}]) { put({ clients }); await check('DESK', null); }
  put({ at: iso(61) }); await check('DESK', null);
  put({ routes: null }); const partial = (await get('DESK')).json;
  assert.deepEqual([partial.recentRoutes, partial.accounts[0].inUse], [null, true]);
  put({ clients: [{ name: 'Desk', accounts: { [first]: 'broken' } }] });
  assert.deepEqual(uses((await get('DESK')).json)[0], ['claude-01', null, false]);
});
