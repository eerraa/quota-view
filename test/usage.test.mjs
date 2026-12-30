import test from 'node:test';
import assert from 'node:assert/strict';
import {writeFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {start,apiKey,assertT3} from './helpers.mjs';

test('키별 사용량은 권한과 계정 범위를 적용한 상세 응답과 T3 응답에만 추가한다',async t=>{
  const dir=mkdtempSync(path.join(tmpdir(),'qv-usage-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'usage.json');
  const now=Date.UTC(2026,11,2,0,20), apiKeys=[1,2].map(i=>apiKey(i)), [a,b]=apiKeys.map(k=>k.digest);
  const state={at:new Date(now).toISOString(),accounts:[],apiKeys};
  const s=await start(t,{state,settings:{usagePath:file},clock:()=>now,viewers:make=>({
    Old:make('Old'), First:make('First',{accounts:['openai-api-01'],showApi:true}),
    All:make('All',{showApi:true}), None:make('None',{accounts:['claude'],showApi:true})
  })});
  const period=usd=>({images:3,requests:2,usd,partial:false,privateNote:'do-not-emit'});
  const write=age=>writeFileSync(file,JSON.stringify({1:{at:now/1000-age,note:'관리 메모',balance:{usd:45.25,recordedAt:now/1000-120,extra:'private'},rows:{
    [a]:{today:period(1.23),month:{...period(null),partial:true,costThrough:'2026-12-01',reportedUsd:5}}
  }},2:{at:now/1000-age,note:'다른 메모',rows:{
    [b]:{today:period(28.95),month:period(98.11)}
  }}}));
  const get=async(name,route='/quota/api/details')=>(await s.req(route,{headers:s.bearer(name)})).json;
  write(1);
  const old=await get('Old'), first=await get('First');
  assert.ok(!JSON.stringify(old).includes('apiUsage'));
  assert.ok(!JSON.stringify(await get('None')).includes('apiUsage'));
  assert.equal(first.accounts.length,1);
  assert.equal(first.accounts[0].apiUsage.today.usd,1.23);
  assert.equal(first.accounts[0].apiUsage.month.reportedUsd,5);
  for (const r of [old, await get('None')]) assert.doesNotMatch(JSON.stringify(r),/apiBalance|메모|45\.25/);
  assert.deepEqual(first.accounts[0].apiBalance,{usd:45.25,recordedAt:new Date(now-120_000).toISOString()});
  assert.doesNotMatch(JSON.stringify(first),/메모|private/);
  assert.equal((await get('All')).accounts[1].apiUsage.month.usd,98.11);
  for(const v of [a,b,'do-not-emit','28.95','98.11']) assert.ok(!JSON.stringify(first).includes(v));
  assert.doesNotMatch(JSON.stringify(await get('All','/quota/hub/v0/management/auth-files')),/apiUsage|apiBalance|메모|45\.25/);
  const t3=async name=>{const body=await get(name,'/quota/api');assertT3(body);return body.accounts;};
  const entered=new Date(now-120_000), day=`${entered.getMonth()+1}/${entered.getDate()}`;
  assert.deepEqual(await t3('All'),[
    {id:'openai-api-01',label:`🔑 OpenAI API 01 · 이번 달 $5.00 (12/1까지) · 조직 잔액 $45.25 (${day} 입력)`,windows:[]},
    {id:'openai-api-02',label:'🔑 OpenAI API 02 · 이번 달 $98.11',windows:[]}]);
  assert.deepEqual((await t3('First')).map(a=>a.label),[`🔑 OpenAI API 01 · 이번 달 $5.00 (12/1까지) · 조직 잔액 $45.25 (${day} 입력)`]);
  for(const name of ['Old','None']) assert.deepEqual(await t3(name),[],'권한이 없으면 키가 있다는 사실도 알리지 않는다');
  write(1300);
  assert.equal((await get('First')).accounts[0].apiUsage,null);
  assert.deepEqual((await t3('First')).map(a=>a.label),[`🔑 OpenAI API 01 · 이번 달 비용 확인 불가 · 조직 잔액 $45.25 (${day} 입력)`],'모르는 비용을 0으로 적지 않고, 직접 적은 값은 남긴다');
  writeFileSync(file,JSON.stringify({1:{error:'network',checked:now/1000-1,linked:[a,'<b>'],note:'관리 메모',balance:{usd:45.25,recordedAt:now/1000-120}}}));
  const failed=(await get('First')).accounts[0];
  assert.deepEqual([failed.apiUsage,failed.apiBalance.usd],[null,45.25],'조회에 실패해도 잔액은 사라지지 않는다');
  rmSync(file);
  assert.equal((await get('First')).accounts[0].apiUsage,null);
});
