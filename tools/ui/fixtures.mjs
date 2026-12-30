import { once } from 'node:events';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { launch } from '../../src/manager.mjs';
import { newScope } from '../../src/permissions.mjs';
import { createRegistry } from '../../src/viewer-ops.mjs';
import { createApp } from '../../src/server.mjs';
import { AliasBook } from '../../src/alias-book.mjs';
import { DEFAULT_SETTINGS } from '../../src/settings.mjs';
import { saveNote } from '../../src/account-notes.mjs';
import { digestOf } from '../../test/helpers.mjs';

async function closeServer(server) {
  await new Promise((ok, no) => {
    server.close((e) => e && e.code !== 'ERR_SERVER_NOT_RUNNING' ? no(e) : ok());
    server.closeAllConnections();
  });
}

export async function withManagerData(profile, check) {
  const root=path.join(profile,'sandbox');
  const registry=createRegistry(root);
  for(const [name,scope] of [['MAIN-PC',{activity:'all'}],['Work-Mac',{accounts:['claude'],activity: 'off'}],['Public-PC',{internet:true,showNotes:false}]]) {
    registry.perform({action:'create',name,scope:{...newScope(),...scope}});
  }
  let file;
  const book=new AliasBook(path.join(root,'data'), { writable: true });
  const apiKeys=[1,2].map(i=>{
    const id='demo'+i;
    const digest=digestOf('codex',id); book.aliasFor('openai-api',digest);
    return {provider:'codex',digest,disabled:false,kind:'openai',note:i===1?'image-team-account@example.com':null};
  });
  const compatible={provider:'openai-compatibility',digest:digestOf('openai-compatibility','demo'),disabled:false,kind:'openai-compatible',note:'coralbricks'};
  const resting={...compatible,digest:digestOf('openai-compatibility','resting'),disabled:true,note:null,noteIssue:'long'};
  for (const k of [compatible,resting]) book.aliasFor('openai-compatible-api',k.digest);
  book.flush();
  const dir=path.join(root,'collector'), now=Math.floor(Date.now()/1000);
  mkdirSync(dir);
  writeFileSync(path.join(dir,'quota.json'),JSON.stringify({at:new Date().toISOString(),unsupported:2,apiKeys:[...apiKeys,compatible,resting],accounts:['main','team','old'].map((n,i)=>{ book.aliasFor('claude',digestOf('claude',n)); book.flush();
    return {provider:'claude',digest:digestOf('claude',n),plan:i?'pro':'max_20x',priority:i?2:3,note:i===1?'CPA에 쓴 메모':null,disabled:i===2,
      windows:i===2?[]:[{kind:'weekly',used_percent:20+i*30,resets_at:new Date(Date.now()+9e7).toISOString(),observed_at:new Date().toISOString()}]}; })}));
  writeFileSync(path.join(dir,'usage.json'),JSON.stringify({1:{at:now,rows:Object.fromEntries(apiKeys.map(k=>[k.digest,{}]))}}));
  let registered=null, starts=true;
  const manager=await launch(root, async f=>{file=pathToFileURL(f).href;},async(_home,command)=>{
    if(['save','annotate'].includes(command.action)) registered={note:command.note,
      balance:command.balance ? {usd:Number(command.balance),recordedAt:now} : null};
    if(command.action==='remove') registered=null;
    return {ok:true,slots:registered ? [{slot:1,at:now,matched:2,modified:'123',...registered}] : []};
  },async(_home,enabled)=>{ // 실제 시작프로그램을 건드리지 않는다.
    if(enabled!==undefined) starts=enabled;
    return {enabled:starts};
  });
  try {
    /** ECPA에서 API 키 이름을 바꾼 뒤 수집기가 다시 쓴 것처럼 만든다. */
    const nameKeys = (names) => writeFileSync(path.join(dir,'activity.json'),JSON.stringify({at:new Date().toISOString(),accounts:{},routes:[],clients:names?.map(name=>({name,accounts:{}})) ?? null}));
    nameKeys(['Main-PC','Public-PC']);
    /** CPA에서 설정을 바꾼 뒤 수집기가 다시 쓴 것처럼 만든다. */
    const collect = (change) => {
      const target=path.join(dir,'quota.json'), data=JSON.parse(readFileSync(target,'utf8'));
      data.at=new Date().toISOString(); change(data);
      for (const a of data.accounts) book.aliasFor(a.provider,a.digest);
      book.flush(); writeFileSync(target,JSON.stringify(data));
    };
    await check({ root, registry, file, collect, nameKeys, base: 'http://127.0.0.1:' + manager.address().port });
  } finally { await closeServer(manager); }
}

export async function withDashboardData(profile, part, check) {
  // 임시 데이터와 임시 토큰으로 권한을 켜고 끄며 확인한다. 실제 토큰의 권한은 건드리지 않는다.
  const root = path.join(profile, 'sandbox'), dataDir = path.join(root, 'data');
  const registry = createRegistry(root), all = { ...newScope(), activity: 'all' };
  const scope = { ...all, activity: 'off', showNotes: false, showApi: false };
  registry.perform({ action: 'create', name: 'Test', scope: ['routes', 'docs'].includes(part) ? all : scope });
  const at = Date.now(), collectorPath = path.join(root, 'quota.json'), usagePath = path.join(root, 'usage.json');
  const iso = (ms) => new Date(at + ms).toISOString(), H = 3_600_000;
  /** 창은 [종류, 사용률, 초기화까지 시간, 몇 분 전 관측, 모델]. */
  const sub = (provider, n, plan, priority, windows, o = {}) => ({ provider, digest: digestOf(provider, `t${n}`), plan, priority, disabled: false,
    windows: windows.map(([kind, used_percent, hours, age = 1, family]) => ({ kind, used_percent, ...(hours ? { resets_at: iso(hours * H) } : {}), observed_at: iso(-age * 60_000), ...(family ? { family } : {}) })), ...o });
  const off = (provider, n, plan) => ({ ...sub(provider, n, plan, 1, []), disabled: true });
  const put = (accounts, apiKeys = []) => writeFileSync(collectorPath, JSON.stringify({ at: iso(0), apiKeys, accounts }));
  const keys = [1, 2, 3].map((n) => ({ provider: 'codex', digest: digestOf('codex', `example${n}`), disabled: n === 3, kind: 'openai' }));
  const others = [['openai-compatible', 'coralbricks'], ['meta'], ['vertex'], ['claude']].map(([kind, note = null]) => ({ provider: kind, digest: digestOf(kind, 'example'), disabled: false, kind, note }));
  const yesterday = new Date(at - 24 * H).toISOString().slice(0, 10), sec = Math.floor(at / 1000);
  const usage = { 1: { at: sec - 240, balance: { usd: 42.25, recordedAt: sec - 500 }, rows: { [keys[0].digest]: {
    today: { images: 4, requests: 3, usd: null, partial: true }, month: { images: 235, requests: 162, usd: null, partial: true, reportedUsd: 12.44567, costThrough: yesterday } } } } };
  const second = (month, today) => ({ at: sec - 240, balance: null, rows: { [keys[1].digest]: { today, month } } });
  const full = [
    sub('claude', 1, 'max_20x', 3, [['five_hour', 21, .5], ['weekly', 6, 39], ['model_weekly', 0, 39, 1, 'fable']], { usedAt: iso(-60_000) }),
    sub('claude', 2, 'pro', 2, [['five_hour', 12, 2.5], ['weekly', 67, 113]], { usedAt: iso(-4 * 60_000) }),
    sub('claude', 3, 'pro', 2, [['five_hour', 0], ['weekly', 86, 51]]),
    sub('claude', 4, 'pro', 2, [['five_hour', 100, 3.2], ['weekly', 62, 88]], { usedAt: iso(-70 * 60_000) }),
    sub('codex', 5, 'pro', 3, [['weekly', 25, 156]], { usedAt: iso(-120_000) }),
    sub('codex', 6, 'team', 2, [['five_hour', 12, 4.9], ['weekly', 9, 167]])];
  const activityPath = path.join(root, 'activity.json');
  const initialRoute = { runtime: 'claude-code', model: 'claude-opus-5-6', digest: full[0].digest, completed: 9, lastAt: iso(-10_000) };
  /** clients는 [이름, 그 키로 보낸 요청]이다. */
  const putRoutes = (routes, clients = []) => {
    const accounts = {};
    for (const r of routes ?? []) if (!accounts[r.digest] || Date.parse(r.lastAt) > Date.parse(accounts[r.digest])) accounts[r.digest] = r.lastAt;
    writeFileSync(activityPath, JSON.stringify({ at: new Date().toISOString(), accounts, routes,
      clients: clients?.map(([name, own]) => ({ name, accounts: Object.fromEntries(own.map(r => [r.digest, r.lastAt])) })) ?? null }));
  };
  if (part === 'routes') {
    put([...full.map(a => ({ ...a, usedAt: null })), off('claude', 7, 'pro')], [...keys, ...others]);
    saveNote(dataDir, 'claude-01', '업무');
    putRoutes([initialRoute]);
  } else if (part === 'docs') {
    putRoutes([initialRoute, { ...initialRoute, model: 'claude-sonnet-5-6', digest: full[1].digest, completed: 3 }, { ...initialRoute, runtime: 'codex', model: 'gpt-5.6-codex', digest: full[4].digest, completed: 5 }, { ...initialRoute, runtime: 'image-bridge', model: 'image-example', digest: keys[1].digest, completed: 2 }]);
    put([...full, ...[7, 8, 9].map((n) => off('codex', n, 'team'))], [...keys, ...others.slice(0, 2)]);
    writeFileSync(usagePath, JSON.stringify({ ...usage, 1: { ...usage[1], balance: null }, 2: second({ images: 31, requests: 28, usd: null, partial: true, reportedUsd: .8421, costThrough: yesterday }, { images: 0, requests: 0, usd: null, partial: true }) }));
    [['claude-01', '메인'], ['claude-02', '회사 공용'], ['codex-01', '개발용'], ['openai-api-02', '썸네일'], ['openai-compatible-api-01', 'Coralbricks']].forEach(([id, text]) => saveNote(dataDir, id, text));
  } else if (part === 'keys') { put([full[0], full[4]], [...keys, ...others]); writeFileSync(usagePath, JSON.stringify(usage)); }
  else if (part === 'usage') put(full, keys);
  else put([sub('claude', 1, 'max_20x', 1, [['weekly', 30, 25]]), sub('codex', 2, 'pro', 1, [['weekly', 30, 25]]), ...Array.from({ length: 22 }, (_, i) => off('codex', 10 + i, 'team')), off('claude', 50, 'pro')]);
  const app = createApp({ dataDir, settings: { ...DEFAULT_SETTINGS, collectorPath, usagePath,
    ...(['routes', 'docs'].includes(part) ? { activityPath } : {}) } });
  app.prependListener('request', ({ headers }) => { for (const h of ['host', 'origin', 'referer']) if (headers[h]) headers[h] = headers[h].replace(`${part}.localhost`, 'localhost'); });
  try {
    await once(app.listen(0, '127.0.0.1'), 'listening');
    // 검사마다 주소를 달리해 동시에 돌려도 로그인 쿠키가 섞이지 않게 한다. 서버는 localhost만 받는다.
    const base = `http://${part}.localhost:${app.address().port}/quota`;
    const allow = (o) => registry.perform({ action: 'scope', name: 'Test', scope: { ...scope, ...o } });
    await check({ base, allow, registry, dataDir, usagePath, usage, sec, yesterday, second, put, sub, full, keys, others, putRoutes, initialRoute });
  } finally { await closeServer(app); }
}
