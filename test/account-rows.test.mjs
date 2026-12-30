import assert from 'node:assert/strict';
import test from 'node:test';
import { accountRows } from '../src/account-rows.mjs';

const now = Date.UTC(2026, 5, 10, 12), minute = 60_000;
const at = minutes => new Date(now + minutes * minute).toISOString();
const a = 'a'.repeat(64), b = 'b'.repeat(64), k = 'c'.repeat(64);
const sub = (digest, extra = {}) => ({ provider: 'codex', digest, windows: [], ...extra });
const rows = (accounts, { apiKeys = [], ...activity } = {}) => accountRows({ cpa: { at: at(0), accounts, apiKeys }, activity: { accounts: activity.used } });

test('수집본의 구독과 API 연결을 꺼진 것까지 행으로 만들고 원본은 바꾸지 않는다', () => {
  const input = { cpa: { at: at(0), accounts: [sub(a, { note: 'CPA 메모' }), sub(b, { disabled: true, windows: [{ kind: 'weekly' }] })],
    apiKeys: [{ provider: 'codex', digest: k, disabled: false, kind: 'openai', name: null }, { provider: 'codex', digest: a, disabled: true, kind: 'openai' }] }, activity: null };
  const before = structuredClone(input), actual = accountRows(input);
  assert.deepEqual(actual.map(r => [r.type, r.digest, r.disabled ?? false, r.windows]), [['subscription', a, false, []], ['subscription', b, true, []], ['api_key', k, false, []], ['api_key', a, true, []]]);
  assert.doesNotMatch(JSON.stringify(actual), /CPA 메모/, 'CPA 메모는 관리 화면에서만 쓴다');
  assert.deepEqual(input, before);
  assert.deepEqual(accountRows({ cpa: null, activity: null }), []);
});

test('정확한 최근 사용 시각을 우선하고 구간 끝이 11분을 넘게 앞설 때만 바꾼다', () => {
  const exact = at(-15), bucket = at(-4);
  for (const [activity, usedAt, expected, usedExact] of [
    [exact, bucket, exact, true],
    [exact, new Date(Date.parse(bucket) + 1).toISOString(), new Date(Date.parse(bucket) + 1).toISOString(), undefined],
    [exact, null, exact, true], [null, bucket, bucket, undefined],
  ]) {
    const [row] = rows([sub(a, { usedAt })], { used: { [a]: activity } });
    assert.deepEqual([row.usedAt, row.usedExact], [expected, usedExact]);
  }
});
