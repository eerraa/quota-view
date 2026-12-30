import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { routeLayout } from '../public/routes.js';
import { start } from './helpers.mjs';

test('상세 응답의 경로는 사용 현황 권한과 활성 계정 범위가 모두 맞아야 보인다', async t => {
  const home = mkdtempSync(path.join(tmpdir(), 'quota-routes-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const collectorPath = path.join(home, 'quota.json'), activityPath = path.join(home, 'activity.json');
  let now = Date.UTC(2026, 5, 10, 12);
  const at = () => new Date(now).toISOString();
  const digests = ['a', 'b', 'c', 'd'].map(c => c.repeat(64));
  writeFileSync(collectorPath, JSON.stringify({ at: at(), accounts: digests.map((digest, i) => ({
    provider: i === 3 ? 'codex' : 'claude', digest, disabled: i === 2, windows: [],
  })), apiKeys: [] }));
  const scope = { accounts: ['claude-01', 'claude-03'] };
  const s = await start(t, { state: null, settings: { collectorPath, activityPath }, clock: () => now,
    viewers: make => ({ On: make('On', { ...scope, activity: 'all' }), Off: make('Off', { ...scope, activity: 'off' }) }) });
  const get = async (name, url = '/quota/api/details') => {
    const r = await s.req(url, { headers: s.bearer(name) }); assert.equal(r.status, 200); return r;
  };
  const put = value => { now += 1100; writeFileSync(activityPath, JSON.stringify({ at: at(), accounts: {}, ...value })); };
  const one = { runtime: 'claude-code', model: 'route-example', digest: digests[0], completed: 7, lastAt: at() };
  const wire = r => JSON.stringify(r);
  assert.equal((await get('On')).json.recentRoutes, null);
  const baseline = {};
  for (const url of ['/quota/api', '/quota/hub/v0/management/auth-files']) baseline[url] = (await get('Off', url)).text;
  const ask = async name => (await s.req('/quota/hub/v0/management/api-call', { method: 'POST',
    headers: { ...s.bearer(name), 'Content-Type': 'application/json' },
    body: wire({ auth_index: 'claude-01', method: 'GET', url: 'https://api.anthropic.com/api/oauth/usage' }) })).text;
  const hubBefore = await ask('Off');

  const longModel = 'z'.repeat(64);
  put({ routes: [one, { ...one, runtime: 'surprise-name', model: 'not a model', completed: 2 },
    { ...one, runtime: null, model: null, completed: 3 }, { ...one, runtime: 'pi', model: longModel },
    ...digests.slice(1).map((digest, i) => ({ ...one, digest, runtime: 'image-bridge', model: 'hidden-' + i, completed: 99 })),
    ...[null, 'bad', [], { model: one.model }, { ...one, digest: ['a'.repeat(64)] }, { ...one, digest: 'short' },
      ...[0, -2, 2.7, '3', Number.MAX_SAFE_INTEGER + 1].map(completed => ({ ...one, completed })),
      ...['later', '2026-02-31T00:00:00Z', '2026-06-10', 1, {}].map(lastAt => ({ ...one, lastAt }))],
  ] });
  const allowed = (await get('On')).json;
  assert.deepEqual(allowed.recentRoutes, { windowSeconds: 60, routes: [
    { runtime: 'claude-code', runtimeLabel: 'Claude Code', model: 'route-example', completed: 7, lastAt: one.lastAt, accountId: 'claude-01' },
    { runtime: null, runtimeLabel: null, model: null, completed: 5, lastAt: one.lastAt, accountId: 'claude-01' },
    { runtime: 'pi', runtimeLabel: 'Pi', model: longModel, completed: 7, lastAt: one.lastAt, accountId: 'claude-01' },
  ] });
  assert.doesNotMatch(wire(allowed), /surprise-name|hidden-|image-bridge|not a model|digest|aaaaaaa/);
  const denied = await get('Off');
  assert.ok(!Object.hasOwn(denied.json, 'recentRoutes'));
  assert.doesNotMatch(denied.text, /recentRoutes|"activity"|lastUsedAt|inUse|claude-code|Claude Code|route-example|surprise-name|hidden-|image-bridge|zzzzzz/);
  for (const [url, before] of Object.entries(baseline)) assert.equal((await get('On', url)).text, before);
  assert.equal(await ask('On'), hubBefore);
  for (const value of [{}, { routes: null }, { routes: {} }, { routes: [] }, { routes: [{ ...one, digest: digests[1] }] }]) {
    put(value);
    assert.deepEqual((await get('On')).json.recentRoutes, Array.isArray(value.routes) ? { windowSeconds: 60, routes: [] } : null);
  }
});

test('각 열은 네 칸까지만 사용하며, 묶은 뒤에도 전체 경로와 가중치를 유지한다', () => {
  const accounts = Array.from({ length: 6 }, (_, i) => ({ id: 'a' + i, name: '표시 ' + i, label: '표시 ' + i, provider: i % 2 ? 'codex' : 'claude' }));
  const routes = accounts.map((a, i) => ({ runtime: 'r-' + i, runtimeLabel: '환경 ' + i, model: 'm-' + i, accountId: a.id,
    completed: i + 1, lastAt: '2026-06-10T12:00:00Z' }));
  for (const n of [0, 1, 2, 3, 4, 5, 6]) {
    const input = routes.slice(0, n), actual = routeLayout(input, accounts);
    assert.deepEqual(actual, routeLayout(input.toReversed(), accounts.toReversed()), '입력 순서와 무관하다');
    assert.equal(actual.rows.length, n); assert.equal(actual.total, n * (n + 1) / 2);
    assert.equal(actual.height, n ? Math.min(n, 4) * 45 - 8 : 0);
    assert.equal(routeLayout(input, accounts, 172).height, n ? 172 : 0, '요청이 끊기기 전에는 줄이지 않는다');
    for (const col of actual.cols) {
      assert.equal(col.length, Math.min(n, 4));
      assert.equal(col.reduce((s, c) => s + c.completed, 0), actual.total);
      assert.deepEqual(col.map(c => c.y), Array.from({ length: col.length }, (_, i) => actual.height / 2 + (i - (col.length - 1) / 2) * 45));
      if (n > 4) {
        assert.equal(col.at(-1).label, '외 ' + (n - 3) + '개');
        assert.equal(col.at(-1).ids.length, n - 3);
        assert.deepEqual(col.slice(0, -1).map(c => c.completed).sort((a, b) => b - a), [n, n - 1, n - 2]);
      } else assert.ok(!col.some(c => c.more));
    }
    for (const row of actual.rows) row.hops.forEach((h, i) => assert.ok(actual.cols[i][h].ids.includes(row.ids[i])));
  }
  const mixed = routeLayout([routes[0], { ...routes[1], runtime: routes[0].runtime, runtimeLabel: routes[0].runtimeLabel, model: routes[0].model },
    { ...routes[2], runtime: null, runtimeLabel: null, model: null }], accounts);
  assert.equal(mixed.cols[0].find(c => c.ids[0] === routes[0].runtime).completed, 3);
  assert.deepEqual(mixed.lanes.filter(l => l.i === 0 && l.a === mixed.rows[0].hops[0] && l.b === mixed.rows[0].hops[1])
    .map(l => l.provider).sort(), ['claude', 'codex']);
  assert.ok(mixed.cols[0].some(c => c.label === '알 수 없는 실행 환경'));
  assert.ok(mixed.cols[1].some(c => c.label === '알 수 없는 모델'));
});
