import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { hashToken, newToken, saveViewers } from '../src/auth.mjs';
import { createApp } from '../src/server.mjs';
import { AliasBook } from '../src/alias-book.mjs';
import { DEFAULT_SETTINGS } from '../src/settings.mjs';

export const HOSTS = ['main.example.ts.net:9443', 'main.example.ts.net:10000'];
export const NOW = Date.now();
const MIN = 60_000;
export const at = (min) => new Date(NOW + min * MIN).toISOString();
export const win = (kind, used, reset, observed, extra = {}) => ({ kind, used_percent: used, ...(reset === undefined ? {} : { resets_at: at(reset) }), observed_at: at(observed), ...extra });
/** 수집기가 만드는 가명을 흉내 낸다. 화면과 응답은 이 값을 만들거나 풀지 않는다. */
export const digestOf = (...parts) => createHash('sha256').update(parts.join('\0')).digest('hex');
// 수집기가 쓰지 않는 필드를 일부러 넣는다. 파일을 읽는 경계에서 버려져야 한다.
const unexpected = (n) => ({ id: `secret.person${n}@example.com.json`, identity: `deadbeef0000${String(n).padStart(4, '0')}` });
export const account = (n, provider, windows, o = {}) => ({ provider, digest: digestOf(provider, n), disabled: false, windows: windows ?? [], ...unexpected(n), ...o });
export const apiKey = (n, kind = 'openai', o = {}) => ({ provider: 'codex', digest: digestOf('api', n), disabled: false, kind, name: null, ...unexpected(n), ...o });
/** 원본에만 있어야 하는 문자열. 응답·로그·파일 어디에도 나오면 안 된다. */
export const SECRETS = ['secret.person', 'example.com', 'deadbeef', 'sess-key-123', 'bind-abc', '.json'];

export const fixture = () => ({
  at: at(0),
  accounts: [
    account(1, 'claude', [win('five_hour', 60, 134, -1), win('weekly', 23.456, 8000, -1)]),
    account(2, 'claude', [win('five_hour', 100, 40, -1), win('weekly', 48, 4000, -1)]),
    account(3, 'claude', [win('five_hour', 0, undefined, -1), win('weekly', 78, 5000, -1), win('model_weekly', 100, 5000, -1, { family: 'fable' })]),
    account(4, 'codex', [win('five_hour', 0, -150, -450), win('weekly', 10, 9000, -450)], { plan: 'team' }),
    account(5, 'codex', null),
    account(7, 'codex', [win('weekly', 17, 9000, -1)], { plan: 'pro' }),
    account(8, 'codex', [win('five_hour', 90, -3, -10), win('weekly', 17, 9000, -1)]),
  ],
  apiKeys: [apiKey(6)],
  bindings: [{ key: 'bind-abc', session_key: 'sess-key-123', client: 'secret.person1@example.com' }],
});

export async function start(t, { state = fixture(), viewers, limits, settings, clock, watchMs } = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'quota-view-test-'));
  const dataDir = path.join(dir, 'data');
  mkdirSync(dataDir);
  const collectorPath = path.join(dir, 'quota.json'), activityPath = path.join(dir, 'activity.json');
  if (state !== null) writeFileSync(collectorPath, JSON.stringify(state));
  const tokens = {};
  const make = (name, o = {}) => {
    tokens[name] = newToken();
    return { enabled: true, tokenHash: hashToken(tokens[name]), internet: true, accounts: '*', ...o };
  };
  const all = viewers ? viewers(make) : { 'Public-PC': make('Public-PC'), 'Work-Mac': make('Work-Mac', { internet: false }) };
  AliasBook.ensure(dataDir);
  saveViewers(dataDir, all);
  const logs = [];
  const app = createApp({ dataDir, settings: { ...DEFAULT_SETTINGS, allowedHosts: HOSTS, collectorPath, activityPath, ...settings }, log: (e) => logs.push(e), limits, clock, watchMs });
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  const { port } = app.address();
  t.after(() => { app.closeAllConnections(); app.close(); rmSync(dir, { recursive: true, force: true }); });

  // fetch는 Host를 바꿀 수 없으므로 http를 직접 쓴다.
  const req = (p, { method = 'GET', headers = {}, body } = {}) => new Promise((resolve, reject) => {
    const r = http.request({ port, host: '127.0.0.1', path: p, method, headers: { Host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      let text = ''; res.setEncoding('utf8'); res.on('data', (c) => { text += c; });
      res.on('end', () => { let json; try { json = JSON.parse(text); } catch { /* HTML */ } resolve({ status: res.statusCode, headers: res.headers, text, json }); });
    });
    r.on('error', reject); r.end(body);
  });
  return { dir, dataDir, collectorPath, activityPath, port, tokens, viewers: all, logs, req, bearer: (n) => ({ Authorization: `Bearer ${tokens[n]}` }) };
}

export const FUNNEL = { Host: 'main.example.ts.net:10000', 'X-Forwarded-Host': 'main.example.ts.net:10000', 'X-Forwarded-Proto': 'https', 'X-Forwarded-For': '203.0.113.7', 'Tailscale-Funnel-Request': '?1' };
export const TAILNET = { Host: 'main.example.ts.net:9443', 'X-Forwarded-Host': 'main.example.ts.net:9443', 'X-Forwarded-Proto': 'https', 'X-Forwarded-For': '100.64.0.9' };

/** T3 Code packages/contracts HttpQuotaResponse와 같은 제약. */
export function assertT3(body) {
  const str = (v) => assert.ok(typeof v === 'string' && v.trim() === v && v.length > 0, `bad string: ${v}`);
  assert.deepEqual(Object.keys(body).sort(), ['accounts', 'version']);
  assert.equal(body.version, 1);
  const ids = new Set();
  for (const a of body.accounts) {
    str(a.id); str(a.label);
    assert.ok(!ids.has(a.id)); ids.add(a.id);
    assert.ok(Object.keys(a).every((k) => ['id', 'label', 'windows'].includes(k)));
    const w = new Set();
    for (const x of a.windows) {
      str(x.id); str(x.label);
      assert.ok(!w.has(x.id)); w.add(x.id);
      assert.ok(['session', 'weekly', 'monthly', 'other'].includes(x.kind));
      assert.ok(typeof x.usedPercent === 'number' && x.usedPercent >= 0 && x.usedPercent <= 100);
      if ('resetsAt' in x) assert.equal(new Date(x.resetsAt).toISOString(), x.resetsAt);
    }
  }
}
