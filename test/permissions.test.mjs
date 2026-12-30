import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import { ViewerStore, readViewers, saveViewers } from '../src/auth.mjs';
import { PERMISSIONS, newScope, permissionLabels } from '../src/permissions.mjs';
import { createRegistry, InputError } from '../src/viewer-ops.mjs';

function temporaryHome(t) {
  const home = mkdtempSync(path.join(os.tmpdir(), 'quota-permission-'));
  t.after(() => rmSync(home, {recursive:true, force:true}));
  return home;
}

test('빠지거나 잘못된 값은 저장을 거부하고, 저장된 기록에서 빠진 값은 꺼짐으로 읽는다', t => {
  const home = temporaryHome(t), data = path.join(home, 'data'), registry = createRegistry(home);
  const perform = (action, flags) => registry.perform({action, name:'Desk', scope:{...newScope(), ...flags}});
  for (const action of ['create', 'scope']) {
    for (const {field, label} of PERMISSIONS) for (const value of [undefined, null, 1, 'true', ...(field === 'activity' ? [true, false] : ['own'])]) {
      assert.throws(() => perform(action, {[field]:value}), e => e instanceof InputError && e.message === `${label} 표시 설정을 확인하세요.`);
    }
    assert.throws(() => perform(action, {internet:undefined}), e => e instanceof InputError && e.message === '인터넷 접속 허용 설정을 확인하세요.');
    if (action === 'create') perform('create', {});
  }
  const stored = readViewers(data), store = new ViewerStore(data), hash = stored.Desk.tokenHash;
  for (const change of [saved => { for (const {field} of PERMISSIONS) delete saved[field]; }, saved => { for (const {field} of PERMISSIONS) saved[field] = 1; }]) {
    change(stored.Desk); saveViewers(data, stored);
    for (const {field, levels} of PERMISSIONS) assert.equal(store.current(hash)[field], levels ? 'off' : false);
    assert.deepEqual(permissionLabels(registry.list().rows[0]), []);
  }
});

test('권한은 세 가지이고 새 토큰은 자기 요청만 보이며 인터넷이 막혀 있다', t => {
  const home = temporaryHome(t), data = path.join(home, 'data'), admin = fileURLToPath(new URL('../src/admin.mjs', import.meta.url));
  const cli = (...args) => spawnSync(process.execPath, [admin, ...args], { env: { ...process.env, QUOTA_VIEW_HOME: home }, encoding: 'utf8' });
  const ok = (...args) => { const r = cli(...args); assert.equal(r.status, 0, r.stderr); return r.stdout; };
  assert.deepEqual(PERMISSIONS.map(p => p.label), ['사용 현황', '계정 메모', 'API 비용']);
  ok('issue', 'Desk');
  const saved = () => { const { enabled, tokenHash, issuedAt, ...rest } = readViewers(data).Desk; return rest; };
  assert.deepEqual(saved(), { internet:false, accounts:'*', activity:'own', showNotes:true, showApi:true });
  ok('scope', 'Desk', '--accounts', 'claude,codex-01', '--internet', 'on', '--activity', 'off');
  assert.deepEqual(saved(), { internet:true, accounts:['claude', 'codex-01'], activity:'off', showNotes:true, showApi:true });
  for (const bad of [['scope', 'Desk', '--accounts', ''], ['scope', 'Desk', '--channels', 'local'], ['scope', 'Desk', '--internet', 'yes'], ['scope', 'Desk', '--activity', 'on'], ['rename', 'Desk'], ['rename', 'None', 'New'], ['scope', 'Desk', 'New']]) assert.notEqual(cli(...bad).status, 0, bad.join(' '));
  const cells = ok('list').split(/\r?\n/).find(line => line.includes('(index)')).split('│').map(c => c.trim()).filter(Boolean);
  assert.deepEqual(cells, ['(index)', '이름', '상태', '계정', '인터넷', ...PERMISSIONS.map(p => p.label), '발급']);
});

test('표에만 보탠 행이 CLI 발급·수정, 저장, 조회, 관리 목록에 반영된다', t => {
  const home = temporaryHome(t), data = path.join(home, 'data');
  const extra = {field:'showExample', option:'example', id:'example', label:'예시'};
  // 이 테스트 파일의 프로세스와 자식 CLI에만 행을 보탠다. 제품 파일은 고치지 않는다.
  PERMISSIONS.push(extra);
  t.after(() => PERMISSIONS.splice(PERMISSIONS.indexOf(extra), 1));
  const moduleUrl = new URL('../src/permissions.mjs', import.meta.url);
  const preload = path.join(home, 'extra.mjs');
  writeFileSync(preload, `import { PERMISSIONS } from ${JSON.stringify(moduleUrl.href)};\nPERMISSIONS.push(${JSON.stringify(extra)});\n`);
  const admin = fileURLToPath(new URL('../src/admin.mjs', import.meta.url));
  const child = (script, ...args) => spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, script, ...args],
    {env:{...process.env, QUOTA_VIEW_HOME:home}, encoding:'utf8'});
  const cli = (...args) => child(admin, ...args);
  const dom = fileURLToPath(new URL('./permissions-dom.mjs', import.meta.url));
  const success = (...args) => { const r = cli(...args); assert.equal(r.status, 0, r.stderr); return r.stdout; };
  const help = cli();
  assert.equal(help.status, 1);
  assert.match(help.stderr, /--example on\|off\s+예시/);
  const bad = cli('issue', 'Desk', '--example', 'maybe');
  assert.equal(bad.status, 1);
  assert.equal(bad.stderr.trim(), '--example 값은 on, off 중 하나입니다.');

  success('issue', 'Desk');
  const registry = createRegistry(home), store = new ViewerStore(data);
  function check(on) {
    const saved = readViewers(data).Desk;
    assert.equal(saved.showExample, on);
    assert.equal(store.current(saved.tokenHash).showExample, on === true);
    const row = registry.list().rows[0];
    assert.equal(row.showExample, on === true);
    const rendered = child(dom, home, extra.field, on ? 'on' : 'off');
    assert.equal(rendered.status, 0, rendered.stderr);
    const [head, desk] = success('list').split(/\r?\n/).filter(line => line.includes('(index)') || line.includes("'Desk'"));
    const cells = line => line.split('│').map(cell => cell.trim());
    const col = cells(head).indexOf(extra.label);
    assert.ok(col > 0);
    assert.equal(cells(desk)[col], on ? "'예'" : "'아니요'");
  }
  check(true);
  success('scope', 'Desk', '--example', 'off');
  check(false);
  success('scope', 'Desk', '--example', 'on');
  check(true);
  success('issue', 'Desk');
  check(true);

  const viewers = readViewers(data);
  delete viewers.Desk.showExample;
  saveViewers(data, viewers);
  check(undefined);
  success('scope', 'Desk', '--example', 'off');
  check(false);
  registry.perform({action:'create', name:'Other', scope:newScope()});
  assert.equal(readViewers(data).Other.showExample, true);
});
