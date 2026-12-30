import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { accountRows } from '../src/account-rows.mjs';
import { SourceFiles } from '../src/source-files.mjs';

test('파일 경계에서 중첩된 미사용 필드를 버리고 바뀌지 않은 관측은 다시 쓰지 않는다', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'quota-sources-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const paths = Object.fromEntries(['collector', 'activity', 'usage'].map(k => [k + 'Path', path.join(dir, k + '.json')]));
  const put = (file, data) => writeFileSync(file, JSON.stringify(data));
  const unused = '버려야 하는 값', now = Date.UTC(2026, 5, 10, 12), at = new Date(now).toISOString(), key = 'a'.repeat(64);
  const win = { kind: 'weekly', used_percent: 10, observed_at: at, extra: unused };
  put(paths.collectorPath, { at, accounts: [{ provider: 'codex', digest: key, windows: [win], extra: unused }],
    apiKeys: [{ provider: 'codex', digest: key, disabled: false, kind: 'openai', note: null, noteIssue: 'long', name: unused, extra: unused },
      ...['회사', 'sk-proj-aaaaaaaaaaaa', 5].map(note => ({ provider: 'openai-compatibility', digest: key, disabled: false, kind: 'openai-compatible', note }))], extra: unused });
  put(paths.activityPath, { at, accounts: { [key]: at, unexpected: unused }, extra: unused });
  const period = { images: 2, requests: 1, usd: 0, partial: false, extra: unused };
  put(paths.usagePath, { 1: { at: now / 1000, rows: { [key]: { today: period, month: period, extra: unused } },
    balance: { usd: 10, recordedAt: now / 1000, extra: unused }, extra: unused } });
  const files = new SourceFiles(paths), stale = 30 * 60_000;
  const first = files.read(now, stale), usage = files.readUsage();
  assert.equal(first.cpa.accounts[0].windows[0].used_percent, 10);
  assert.deepEqual(first.cpa.apiKeys.map(k => k.note), [null, '회사', null, null], '메모로 쓸 수 없는 값은 버린다');
  assert.deepEqual([first.cpa.apiKeys[0].noteIssue, first.cpa.apiKeys[1].noteIssue, first.cpa.apiKeysRead, first.cpa.unsupported], ['long', null, true, 0]);
  assert.equal(first.activity.accounts[key], at);
  assert.equal(usage[0].rows[0].today.usd, 0);
  assert.ok(!JSON.stringify({ first, usage }).includes(unused));
  const next = files.read(now + 2000, stale);
  assert.equal(next.cpa, first.cpa);
  assert.deepEqual(files.readUsage(), usage);
  put(paths.collectorPath, { at, accounts: [{ provider: 'other', digest: key, windows: [] }], apiKeys: [] });
  assert.equal(files.read(now + 4000, stale).cpa, first.cpa);
  rmSync(paths.usagePath);
  assert.deepEqual(files.readUsage(), []);
});

test('사용량 파일을 읽지 못하는 동안에는 지난 비용을 내보내지 않는다', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'quota-usage-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const usagePath = path.join(dir, 'usage.json');
  const digest = 'b'.repeat(64), period = { images: 0, requests: 1, usd: 2, partial: false };
  const good = JSON.stringify({ 1: { at: 1, rows: { [digest]: { today: period, month: period } } } });
  const files = new SourceFiles({ usagePath });
  writeFileSync(usagePath, good);
  assert.equal(files.readUsage()[0].rows[0].today.usd, 2);
  writeFileSync(usagePath, good.slice(0, 20));
  assert.deepEqual(files.readUsage(), []);
  writeFileSync(usagePath, good);
  assert.equal(files.readUsage()[0].rows[0].today.usd, 2);
});

function activityFixture(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'quota-activity-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const activityPath = path.join(dir, 'activity.json'), collectorPath = path.join(dir, 'quota.json');
  const base = Date.UTC(2026, 5, 10, 12), iso = ms => new Date(base + ms).toISOString();
  const key = 'a'.repeat(64), exact = iso(-60_000), bucket = iso(0), stale = 30 * 60_000;
  writeFileSync(collectorPath, JSON.stringify({ at: iso(0), accounts: [
    { provider: 'codex', digest: key, windows: [], usedAt: bucket },
  ], apiKeys: [] }));
  const files = new SourceFiles({ collectorPath, activityPath });
  let revision = 0;
  function put(at, lastUse = exact) {
    writeFileSync(activityPath, JSON.stringify({ at, accounts: { [key]: lastUse },
      routes: [{ runtime: 'codex', model: 'example', digest: key, completed: 1, lastAt: lastUse }] }));
    // 같은 밀리초에 같은 길이로 덮어써도 파일 교체가 감지되게 한다.
    const mtime = new Date(base + (++revision) * 1000);
    utimesSync(activityPath, mtime, mtime);
  }
  function read(ms) {
    const input = files.read(base + ms, stale), rows = accountRows(input), routes = input.activity?.routes;
    // 경로는 최근 사용 시각과 같은 기준으로 함께 나타나고 함께 사라진다.
    assert.deepEqual(routes?.map(r => r.lastAt) ?? null, rows[0].usedExact ? [rows[0].usedAt] : null);
    return rows[0].usedAt;
  }
  return { activityPath, iso, exact, bucket, put, read };
}

for (const [name, interrupt] of [
  ['지워진', file => rmSync(file)], ['깨진', file => writeFileSync(file, '{')],
]) {
  test(`활동 파일이 ${name} 동안 마지막 정상 값은 60초까지만 쓰고 새 파일은 바로 반영한다`, t => {
    const f = activityFixture(t);
    f.put(f.iso(0));
    assert.equal(f.read(0), f.exact);
    interrupt(f.activityPath);
    assert.equal(f.read(59_999), f.exact);
    assert.equal(f.read(60_000), f.exact);
    assert.equal(f.read(60_001), f.bucket);
    const next = f.iso(60_002);
    f.put(next, next);
    assert.equal(f.read(60_002), next, '다른 수집본의 다음 읽기 주기까지 기다리지 않는다');
    assert.equal(f.read(61_000), next);
  });
}

test('읽기 실패 뒤 같은 수정 시각과 크기로 복원된 파일도 다시 읽는다', t => {
  const f = activityFixture(t);
  f.put(f.iso(0));
  const { mtime, size } = statSync(f.activityPath);
  assert.equal(f.read(0), f.exact);
  rmSync(f.activityPath);
  assert.equal(f.read(60_001), f.bucket);
  const next = f.iso(62_000);
  f.put(next, next);
  utimesSync(f.activityPath, mtime, mtime);
  assert.equal(statSync(f.activityPath).size, size);
  assert.equal(f.read(62_000), next);
});

test('정상 파일도 새로 확인하지 않으면 60초를 넘긴 순간 CPA 기록으로 돌아간다', t => {
  const f = activityFixture(t);
  f.put(f.iso(0));
  assert.equal(f.read(0), f.exact);
  assert.equal(f.read(60_000), f.exact);
  assert.equal(f.read(60_001), f.bucket);
});

for (const [name, stamp, allowed] of [
  ['없음', () => undefined, false], ['잘못된 문자열', () => '확인 불가', false],
  ['null', () => null, false], ['배열', iso => [iso(1000)], false],
  ['5초 앞섬', iso => iso(1000 + 5000), true], ['5초 초과', iso => iso(1000 + 5001), false],
]) {
  test(`활동 확인 시각: ${name}`, t => {
    const f = activityFixture(t);
    f.put(f.iso(0));
    assert.equal(f.read(0), f.exact);
    f.put(stamp(f.iso));
    assert.equal(f.read(1000), allowed ? f.exact : f.bucket);
  });
}
