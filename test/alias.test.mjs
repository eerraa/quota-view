import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, existsSync, readFileSync, writeFileSync, rmSync, renameSync, readdirSync } from 'node:fs';
import { spawnSync, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AliasBook } from '../src/alias-book.mjs';
import { loadSettings } from '../src/settings.mjs';
import { createApp } from '../src/server.mjs';
import { newScope } from '../src/permissions.mjs';
import { createRegistry } from '../src/viewer-ops.mjs';
import { listenManager } from '../src/manager.mjs';
import { account, fixture, start } from './helpers.mjs';

const admin = fileURLToPath(new URL('../src/admin.mjs', import.meta.url));
const service = fileURLToPath(new URL('../src/server.mjs', import.meta.url));
const aliasModule = new URL('../src/alias-book.mjs', import.meta.url).href;
const scope = newScope();
const cli = (home, ...args) => spawnSync(process.execPath,[admin,...args],{
  env:{...process.env,QUOTA_VIEW_HOME:home},encoding:'utf8',timeout:5000,
});
function setup(t) {
  const home=mkdtempSync(path.join(os.tmpdir(),'qv-alias-')), data=path.join(home,'data');
  mkdirSync(data); t.after(()=>rmSync(home,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
  return {home,data,book:path.join(data,'aliases.json'),viewers:path.join(data,'viewers.json'),
    app:()=>createApp({dataDir:data,settings:loadSettings(data)}),registry:createRegistry(home)};
}

test('장부를 읽기 전용으로 열 때 파일이 없어도 만들지 않으며 저장하지 않는다',t=>{
  const s=setup(t);
  assert.throws(()=>new AliasBook(s.data),/aliases.json/);
  assert.equal(existsSync(s.book),false);
  const original=JSON.stringify({key:'0'.repeat(64),map:{},next:{}});
  writeFileSync(s.book,original);
  const b=new AliasBook(s.data);
  b.aliasFor('codex','example');
  b.flush();
  assert.equal(readFileSync(s.book,'utf8')===original,true);
});

test('설치 순서와 서버 먼저 시작하는 경우 모두 기존 장부를 보존한다',async t=>{
  for (const first of ['token','server']) {
    const s=setup(t);
    if (first==='server') {
      const app=s.app();
      await new Promise(r=>app.listen(0,'127.0.0.1',r));
      await new Promise(r=>app.close(r));
    } else assert.equal(cli(s.home,'issue','Main-PC').status,0);
    assert.equal(existsSync(s.book),true);
    const before=readFileSync(s.book,'utf8');
    if(first==='server') assert.equal(cli(s.home,'issue','Main-PC').status,0);
    else {
      const app=s.app();
      await new Promise(r=>app.listen(0,'127.0.0.1',r));
      await new Promise(r=>app.close(r));
    }
    assert.equal(cli(s.home,'issue','Desk').status,0);
    assert.equal(readFileSync(s.book,'utf8')===before,true);
  }
});

test('장부 유실: 기존·폐기된 조회자가 있으면 서버와 발급을 거부하고 조회·폐기·권한 변경·복사는 가능하다',async t=>{
  const s=setup(t);
  assert.equal(cli(s.home,'issue','Desk').status,0);
  rmSync(s.book,{force:true});
  assert.throws(s.app,/aliases.json/);
  assert.equal(existsSync(s.book),false);
  const r=cli(s.home,'accounts');
  assert.notEqual(r.status,0);
  assert.match(r.stderr,/aliases.json/);
  assert.equal(r.stderr.trim().split(/\r?\n/).length,1);
  assert.equal(existsSync(s.book),false);
  const {server,origin,ticket}=await listenManager(s.home);
  t.after(()=>{server.closeAllConnections();server.close();});
  const page=await fetch(origin+'/open',{method:'POST',body:new URLSearchParams({ticket})});
  assert.equal(page.status,200);
  const key=(await page.text()).match(/name="manager" content="([^"]+)"/)[1];
  const call=async(action,extra={})=>fetch(origin+'/action',{method:'POST',
    headers:{'Content-Type':'application/json','X-Quota-Session':key,Origin:origin},
    body:JSON.stringify({action,...extra})});
  const list=await (await call('list')).json();
  assert.deepEqual(list.names,[]); assert.deepEqual(list.catalog,[]); assert.equal(list.rows.length,1);
  assert.equal(existsSync(s.book),false);
  const saved=readFileSync(s.viewers,'utf8');
  for(const [action,name] of [['create','New'],['rotate','Desk']]) {
    const res=await call(action,{name,scope,revision:list.version});
    assert.equal(res.status,400);
    assert.match((await res.json()).error,/aliases.json/);
  }
  assert.notEqual(cli(s.home,'issue','New').status,0);
  assert.notEqual(cli(s.home,'issue','Desk').status,0);
  assert.equal(readFileSync(s.viewers,'utf8')===saved,true);
  assert.equal(existsSync(path.join(s.home,'handoff','New.token.txt')),false);
  assert.equal(existsSync(s.book),false);
  assert.equal(s.registry.perform({action:'copy',name:'Desk'}).token.startsWith('qv_'),true);
  assert.equal(s.registry.perform({action:'scope',name:'Desk',scope:{...scope,showNotes:false}}).ok,true);
  assert.equal(s.registry.perform({action:'revoke',name:'Desk'}).ok,true);
  assert.throws(s.app,/aliases.json/);
  assert.notEqual(cli(s.home,'issue','New').status,0);
  assert.equal(existsSync(s.book),false);
});

test('조회자 파일이 손상되었거나 장부가 손상된 경우 만들거나 덮어쓰지 않는다',t=>{
  for (const broken of ['{broken','{"viewers":null}','{"viewers":[]}']) {
    const s=setup(t);
    writeFileSync(s.viewers,broken);
    assert.throws(s.app,/viewers.json/); assert.equal(existsSync(s.book),false);
    assert.notEqual(cli(s.home,'issue','New').status,0);
    assert.equal(existsSync(s.book),false);
  }
  const s=setup(t);
  writeFileSync(s.book,'{broken');
  assert.throws(s.app,/손상/);
  assert.notEqual(cli(s.home,'issue','New').status,0);
  assert.equal(readFileSync(s.book,'utf8'),'{broken');
});

test('서버 시작 거부의 로그 코드는 한 줄이며 경로나 식별자를 기록하지 않는다',t=>{
  const s=setup(t);
  writeFileSync(s.viewers,JSON.stringify({viewers:{Desk:{enabled:false}}}));
  const r=spawnSync(process.execPath,['--permission','--allow-fs-read='+path.dirname(path.dirname(service)),
    '--allow-fs-read='+s.home,'--allow-fs-write='+s.data,service],
    {env:{...process.env,QUOTA_VIEW_DATA:s.data},encoding:'utf8',timeout:5000});
  assert.notEqual(r.status,0); assert.equal(r.error,undefined);
  assert.equal(existsSync(s.book),false);
  const lines=readFileSync(path.join(s.data,'logs','service.log'),'utf8').trim().split(/\r?\n/);
  assert.equal(lines.length,1);
  const entry=JSON.parse(lines[0]);
  assert.deepEqual(Object.keys(entry).sort(),['code','level','t']);
  assert.equal(entry.level,'fatal'); assert.equal(entry.code,'alias_book_missing');
});

test('두 프로세스가 초기화해도 하나의 완성된 장부만 남는다',async t=>{
  const s=setup(t);
  const run=promisify(execFile);
  const script=`import {AliasBook} from ${JSON.stringify(aliasModule)};
    const b=AliasBook.ensure(process.argv[1]);
    const seen=b.book.key;
    await new Promise(r=>setTimeout(r,100));
    if (new AliasBook(process.argv[1]).book.key!==seen) process.exitCode=1;`;
  await Promise.all([1,2].map(()=>run(process.execPath,['--input-type=module','-e',script,s.data],{timeout:5000})));
  assert.deepEqual(readdirSync(s.data),['aliases.json']);
});

test('백업에서 복원하거나 장부 없이 모든 이전 토큰을 폐기·격리한 뒤 새로 발급한다',t=>{
  const s=setup(t);
  assert.equal(cli(s.home,'issue','Desk').status,0);
  const original=readFileSync(s.book,'utf8');
  const backup=path.join(s.home,'backup'); mkdirSync(backup);
  renameSync(s.book,path.join(backup,'aliases.json'));
  assert.throws(s.app,/aliases.json/);
  writeFileSync(s.book,readFileSync(path.join(backup,'aliases.json')));
  s.app().close();
  assert.equal(readFileSync(s.book,'utf8')===original,true);
  rmSync(s.book);
  assert.equal(cli(s.home,'revoke','Desk').status,0);
  assert.notEqual(cli(s.home,'issue','Desk').status,0);
  renameSync(s.viewers,path.join(backup,'viewers.json'));
  assert.equal(cli(s.home,'issue','Desk').status,0);
  s.app().close();
  assert.equal(readFileSync(s.book,'utf8')!==original,true);
  assert.equal(existsSync(path.join(s.home,'handoff','Desk.token.txt')),true);
});

test('조회하는 기기가 없어도 새 계정에 번호를 매긴다', async (t) => {
  const { dataDir, collectorPath } = await start(t, { watchMs: 20 });
  const known = () => Object.keys(new AliasBook(dataDir).book.map).length;
  const until = async (n) => { for (let i = 0; i < 100 && known() < n; i++) await new Promise((r) => setTimeout(r, 20)); return known(); };
  const before = fixture().accounts.length + fixture().apiKeys.length;
  assert.equal(await until(before), before);
  const state = fixture();
  state.accounts.push(account(99, 'codex', []));
  writeFileSync(collectorPath, JSON.stringify(state));
  assert.equal(await until(before + 1), before + 1);
});
