import assert from 'node:assert/strict';
import test from 'node:test';
import { copyFileSync, existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { saveViewers } from '../src/auth.mjs';
import { AliasBook } from '../src/alias-book.mjs';
import path from 'node:path';
import { listenManager, launch } from '../src/manager.mjs';
import { newScope } from '../src/permissions.mjs';
import { autostart } from '../src/autostart.mjs';
import { digestOf, fixture, start, TAILNET, FUNNEL } from './helpers.mjs';

async function open(t,runReport,runAutostart) {
  const viewer=await start(t);
  let now=Date.now();
  const {server,origin,ticket}=await listenManager(viewer.dir,{clock:()=>now,runReport,runAutostart});
  t.after(()=>{server.closeAllConnections();server.close();});
  const exchange=(value)=>fetch(origin+'/open',{method:'POST',body:new URLSearchParams({ticket:value})});
  const r=await exchange(ticket);
  assert.equal(r.status,200);
  const key=(await r.text()).match(/name="manager" content="([^"]+)"/)[1];
  const call=(action,data={},overrides={})=>fetch(origin+'/action',{method:'POST',
    headers:{'Content-Type':'application/json','X-Quota-Session':key,Origin:origin,...overrides},
    body:JSON.stringify({action,...data})});
  const list=async()=> (await call('list')).json();
  const run=async(action,name,scope,to)=>call(action,{name,scope,to,revision:(await list()).version});
  return {origin,exchange,ticket,viewer,call,list,run,advance:ms=>now+=ms};
}

test('관리자 키 관리는 로컬 세션으로만 실행하고 키와 원본 응답을 반환하지 않는다', async t=>{
  let calls=0;
  const secret='sk-admin-'+'x'.repeat(25);
  const {call,run,list,viewer}=await open(t,async (_home,d)=>{
    calls++;
    if (d.action==='save') assert.ok(d.secret===secret);
    return {ok:true,secret,slots:[{slot:1,matched:2,at:123,secret}]};
  });
  const input={slot:1,replace:false,secret,revision:(await list()).version};
  for (const denied of [{'X-Quota-Session':viewer.tokens['Public-PC']},FUNNEL,TAILNET,{Origin:'https://example.org'}])
    assert.equal((await call('openai-save',input,denied)).status,403);
  assert.equal((await call('openai-purge',input)).status,400);
  assert.equal((await call('openai-save',{...input,secret:'invalid'})).status,400);
  assert.equal(calls,0);
  assert.deepEqual(await (await call('openai-save',input)).json(),{ok:true});
  assert.deepEqual(await (await call('openai-list',input)).json(),{slots:[{slot:1,matched:2,at:123,checked:null,error:null,note:'',modified:null,balance:null}]});
  const name='Public-PC',scope={...newScope(),showApi:false};
  const enabled=async()=> (await list()).rows.find(v=>v.name===name).showApi;
  assert.equal(await enabled(),false);
  assert.equal((await run('scope',name,{...scope,showApi:1})).status,400);
  await run('scope',name,{...scope,showApi:true});
  await run('rotate',name);
  assert.equal(await enabled(),true);
});

test('자동 실행은 로컬 세션으로만 바꾸고 설치 정보가 없으면 거부한다',async t=>{
  const asked=[];
  const {call,list,viewer}=await open(t,undefined,async(_home,enabled)=>{ asked.push(enabled); return {enabled:enabled ?? true}; });
  const revision=(await list()).version;
  for (const denied of [{'X-Quota-Session':viewer.tokens['Public-PC']},FUNNEL,TAILNET,{Origin:'https://example.org'}])
    assert.equal((await call('autostart',{revision,enabled:false},denied)).status,403);
  assert.equal((await call('autostart',{revision,enabled:'false'})).status,400);
  assert.deepEqual(asked,[]);
  assert.deepEqual(await (await call('autostart',{revision})).json(),{enabled:true});
  assert.deepEqual(await (await call('autostart',{revision,enabled:false})).json(),{enabled:false});
  assert.deepEqual(asked,[undefined,false]);
  await assert.rejects(autostart(viewer.dir,true),/바꾸지 못했습니다/);
});

test('관리 창에만 관리자 키의 메모와 연결된 API 키를 표시하며 수정에는 키가 필요 없다',async t=>{
  let state={at:150};
  const {viewer,call,list}=await open(t, async(_home,d)=>{
    if(d.action==='annotate') {
      assert.ok(!('secret' in d));
      assert.equal(d.note,'목업');
    }
    return {ok:true,slots:[{slot:1,matched:1,modified:'12',note:'제작팀',...state}]};
  });
  const aliases=new AliasBook(viewer.dataDir, { writable: true });
  const digest=digestOf('api','example');
  const internal=aliases.aliasFor('codex',digest);
  aliases.flush();
  writeFileSync(path.join(viewer.dataDir,'settings.json'),JSON.stringify({labels:{[internal]:'연결 A'}}));
  const dir=path.join(viewer.dir,'collector');
  mkdirSync(dir);
  writeFileSync(path.join(dir,'quota.json'),JSON.stringify({at:new Date().toISOString(),accounts:[],
    apiKeys:[{provider:'codex',digest:'c'.repeat(64),disabled:false,kind:'openai'},{provider:'codex',digest,disabled:false,kind:'openai',note:'배너'}]}));
  writeFileSync(path.join(dir,'usage.json'),JSON.stringify({1:{at:150,rows:{[digest]:{}}}}));
  const revision=(await list()).version;
  const get=async()=> (await (await call('openai-list',{revision})).json()).slots[0];
  const slot=await get();
  assert.equal(slot.note,'제작팀');
  assert.deepEqual(slot.connections,[{id:internal,name:'연결 A',position:2,cpaNote:'배너'}]);
  assert.ok(!JSON.stringify(slot).includes(digest));
  // 조회에 실패해도 어느 API 키의 것인지는 마지막으로 확인한 연결로 보여 준다.
  state={error:'network',checked:200};
  writeFileSync(path.join(dir,'usage.json'),JSON.stringify({1:{error:'network',checked:200,linked:[digest]}}));
  assert.deepEqual((await get()).connections,slot.connections);
  state={at:300,checked:300}; // 목록과 기록의 시각이 다르면 추정하지 않는다.
  assert.equal((await get()).connections,undefined);
  const edit={slot:1,replace:true,revision,modified:'12',note:'목업'};
  assert.equal((await call('openai-annotate',edit)).status,200);
  assert.equal((await call('openai-annotate',edit,FUNNEL)).status,403);
});

test('local manager requires a single use ticket, expires and ignores viewer tokens',async t=>{
  const {origin,exchange,ticket,viewer,call,advance}=await open(t);
  assert.equal((await exchange(ticket)).status,403);
  for(const h of [{'X-Quota-Session':viewer.tokens['Public-PC']},{Origin:'https://example.org'}, {'Tailscale-Funnel-Request':'?1'},{'X-Forwarded-For':'127.0.0.1'}]) {
    assert.equal((await call('list',{},h)).status,403);
  }
  const permissions=await fetch(origin+'/permissions.mjs');
  assert.equal(permissions.status,200);
  assert.match(permissions.headers.get('content-type'),/^text\/javascript/);
  assert.equal(await permissions.text(),readFileSync(new URL('../src/permissions.mjs',import.meta.url),'utf8'));
  assert.equal(permissions.headers.get('content-security-policy'),(await call('list')).headers.get('content-security-policy'));
  for(const route of ['/action','/quota/manage','/quota/manage.js','/open','/permissions.mjs','/quota/assets/permissions.mjs']) {
    assert.equal((await viewer.req(route,{headers:FUNNEL})).status,404);
  }
  assert.equal((await call('list')).headers.get('cache-control'),'no-store');
  advance(900001);
  assert.equal((await call('list')).status,403);
});

test('스스로 다시 읽는 요청은 남은 시간을 늘리지 않고, 목록은 수집 상태와 막힌 이유를 알린다',async t=>{
  const {viewer,call,list,advance}=await open(t,async()=>({ok:true,slots:[]}));
  assert.deepEqual([(await list()).collected,(await list()).reportedAt],['unavailable',null]);
  const state=fixture(), dir=path.join(viewer.dir,'collector'), book=new AliasBook(viewer.dataDir,{writable:true});
  state.accounts[5].signIn=true;
  for (const a of state.accounts) book.aliasFor(a.provider,a.digest);
  book.flush(); mkdirSync(dir);
  const put=at=>writeFileSync(path.join(dir,'quota.json'),JSON.stringify({...state,at}));
  put(new Date().toISOString()); writeFileSync(path.join(dir,'usage.json'),'{}');
  const now=await list();
  assert.equal(now.collected,'ok'); assert.equal(typeof now.reportedAt,'number');
  const blocked=Object.fromEntries(now.catalog.map(a=>[a.id,a.blocked]));
  assert.deepEqual([blocked['codex-03'],blocked['claude-02'],blocked['claude-01']],['재로그인 필요','한도 소진',null]);
  put(new Date(Date.now()-60*60_000).toISOString());
  assert.equal((await list()).collected,'stale');
  // 사용자가 시킨 요청만 시간을 늘린다. 다른 요청에 auto를 붙여도 소용없다.
  advance(600_000); assert.equal((await call('list',{auto:true})).status,200);
  assert.equal((await call('openai-list',{auto:true,revision:now.version})).status,200);
  advance(299_000); assert.equal((await call('copy',{auto:true,name:'없음',revision:now.version})).status,400);
  advance(899_000); assert.equal((await call('list',{auto:true})).status,200);
  advance(2_000); assert.equal((await call('list',{auto:true})).status,403);
});

test('저장된 값이 불리언 true일 때만 관리 목록과 조회 권한이 켜진다', async t=>{
  const {viewer,list}=await open(t);
  const name='Public-PC', stored=viewer.viewers[name];
  for (const value of [undefined,null,1,'true',false,true]) {
    if (value===undefined) delete stored.showNotes;
    else stored.showNotes=value;
    saveViewers(viewer.dataDir,viewer.viewers);
    const row=(await list()).rows.find(r=>r.name===name);
    assert.equal(row.showNotes,value===true);
    const details=await viewer.req('/quota/api/details',{headers:viewer.bearer(name)});
    assert.equal(details.status,200);
    assert.ok(details.json.accounts.length>0);
    assert.equal(details.json.accounts.some(a=>'note' in a),value===true);
  }
});

test('account choices use the same names and order as the dashboard',async t=>{
  const {viewer,list}=await open(t);
  mkdirSync(path.join(viewer.dir,'collector')); copyFileSync(viewer.collectorPath,path.join(viewer.dir,'collector','quota.json'));
  const r=await viewer.req('/quota/api/details',{headers:{Authorization:'Bearer '+viewer.tokens['Public-PC']}});
  const shown=r.json.accounts.map(a=>[a.id,[a.label,a.planLabel].filter(Boolean).join(' · ')]);
  assert.ok(shown.length);
  assert.deepEqual((await list()).names,shown);
});

test('new tokens, internet access, rotation, removal of local copy and revocation',async t=>{
  const {viewer,run,list,call}=await open(t);
  const scope=newScope();
  const name='Desk';
  const prev=await list();
  for (const n of ['public-pc','CON','../invalid','__proto__']) assert.equal((await run('create',n,scope)).status,400);
  const made=await run('create',name,scope);
  assert.equal(made.status,200);
  assert.equal((await call('revoke',{name,revision:prev.version})).status,409);
  const token=async()=> (await (await run('copy',name)).json()).token;
  const use=(value,h={})=>viewer.req('/quota/api',{headers:{...h,Authorization:'Bearer '+value}});
  const first=await token();
  assert.equal((await made.json()).token,first,'발급하면서 바로 복사할 수 있다');
  assert.ok(!JSON.stringify(await list()).includes(first));
  assert.equal((await use(first)).status,200);
  assert.equal((await use(first,TAILNET)).status,200);
  assert.equal((await use(first,FUNNEL)).status,401);
  for (const accounts of [[],null,'claude',['Claude']]) assert.equal((await run('scope',name,{...scope,accounts})).status,400);
  assert.equal((await run('scope',name,{...scope,internet:true,accounts:['claude-01']})).status,200);
  assert.equal((await use(first,FUNNEL)).status,200);
  assert.deepEqual((await use(first,TAILNET)).json.accounts.map(a=>a.id),['claude-01']);
  await run('rotate',name);
  assert.equal((await use(first,TAILNET)).status,401);
  const second=await token();
  assert.equal((await run('clear',name)).status,200);
  assert.equal((await run('copy',name)).status,400);
  assert.equal((await use(second,TAILNET)).status,200);
  assert.equal((await run('revoke',name)).status,200);
  assert.equal((await use(second,TAILNET)).status,401);
});
test('이름 변경은 토큰, 로그인, 권한과 목록 순서를 지키고 겹치는 이름을 거부한다',async t=>{
  const {viewer,run,list}=await open(t);
  const scope={...newScope(),showNotes:false};
  await run('create','Desk',scope);
  const token=async name=>(await (await run('copy',name)).json()).token;
  const first=await token('Desk'), before=(await list()).rows, file=n=>path.join(viewer.dir,'handoff',n+'.token.txt');
  const rename=(to,from='Desk',s=scope)=>run('scope',from,s,to);
  for (const bad of ['public-pc','CON','../x','',5]) assert.equal((await rename(bad)).status,400);
  assert.deepEqual((await list()).rows,before);
  assert.equal((await rename('Studio')).status,200);
  assert.deepEqual((await list()).rows,before.map(r=>r.name==='Desk'?{...r,name:'Studio'}:r));
  assert.equal(existsSync(file('Desk')),false);
  assert.equal(await token('Studio'),first);
  assert.equal((await viewer.req('/quota/api',{headers:{Authorization:'Bearer '+first}})).status,200);
  assert.equal((await rename('STUDIO','Studio')).status,200,'대소문자만 바꿀 수 있다');
  assert.equal(await token('STUDIO'),first);
  // 보관한 원본이 없어도 바꿀 수 있고, 예전 형식의 필드는 저장하면서 사라진다.
  const {readViewers}=await import('../src/auth.mjs');
  const stored=readViewers(viewer.dataDir);
  stored['Public-PC'].channels=['local']; stored['Public-PC'].showPlan=true;
  saveViewers(viewer.dataDir,stored);
  assert.equal((await rename('Phone','Public-PC')).status,200);
  assert.deepEqual(Object.keys(readViewers(viewer.dataDir).Phone).sort(),['accounts','activity','enabled','internet','showApi','showNotes','tokenHash']);
});

test('local bootstrap file is removed after launch',async t=>{
  const v=await start(t);
  let file;
  const server=await launch(v.dir,async path=>{file=path;});
  t.after(()=>{server.closeAllConnections();server.close();});
  const form=readFileSync(file,'utf8');
  const url=form.match(/action="([^"]+)"/)[1];
  const ticket=form.match(/name="ticket" value="([^"]+)"/)[1];
  const r=await fetch(url,{method:'POST',body:new URLSearchParams({ticket})});
  assert.equal(r.status,200);
  assert.ok(!existsSync(file));
});
