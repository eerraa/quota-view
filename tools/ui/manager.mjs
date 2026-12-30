import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { digestOf } from '../../test/helpers.mjs';
import { readNotes } from '../../src/account-notes.mjs';
import { withBrowser } from './browser.mjs';
import { withManagerData } from './fixtures.mjs';

export function run(out) {
  return withBrowser(out, (browser) => withManagerData(browser.profile, (fixture) => check(browser, fixture)));
}

async function check({ navigate, cdp, js, until, size, scheme, shot, problems }, { root, registry, file, collect, nameKeys, base }) {
  await navigate(file, base);
  await until('document.querySelectorAll("article").length===3','관리 화면');
  await until('!document.getElementById("org-add").disabled','관리자 키 등록 가능');
  await until('!document.getElementById("autostart").disabled','자동 실행 상태');
  assert.equal(await js('document.getElementById("autostart").checked'),true);
  await js('document.getElementById("autostart").click()');
  await until('!document.getElementById("autostart").disabled && document.getElementById("notice").textContent.includes("자동 실행을 껐습니다")','자동 실행 끄기');
  await js('document.getElementById("refresh").click()');
  await until('!document.getElementById("refresh").disabled && document.getElementById("notice").textContent.includes("불러왔습니다")','새로고침');
  assert.equal(await js('document.getElementById("autostart").checked'),false,'다시 읽어도 꺼져 있다');
  await js('document.getElementById("autostart").click()');
  await until('document.getElementById("notice").textContent.includes("자동 실행을 켰습니다")','자동 실행 켜기');
  await js('document.getElementById("notice").hidden=true;document.activeElement.blur()');
  await shot('manager',true);
  const tab=(name)=>js(`document.getElementById('tab-${name}').click()`);
  await tab('org');
  assert.deepEqual(await js(`[...document.querySelectorAll('[role=tabpanel]')].map(n=>n.hidden)`),[true,true,false]);
  await js('document.getElementById("org-add").click()');
  await js('document.getElementById("org-note").value="배너 제작"');
  await shot('admin-add');
  const saveKey=async()=>{
    await js('document.getElementById("org-secret").value="sk-admin-"+"x".repeat(24);document.getElementById("org-save").click()');
    await until('!document.getElementById("org-dialog").open && document.querySelector(".org-row .status")?.textContent.endsWith("조회")','관리자 키 확인');
    assert.equal(await js('document.getElementById("org-secret").value.length'),0);
  };
  await saveKey();
  assert.equal(await js('document.getElementById("notice").textContent'),'관리자 키를 저장했습니다. 연결된 API 키: OpenAI API 01, OpenAI API 02');
  await js('document.querySelector(".org-row .query").click()');
  await until('document.querySelector(".org-row .status")?.textContent.endsWith("조회")','사용량 조회');
  await js('document.querySelector(".org-row .annotate").click()');
  assert.ok(await js('document.getElementById("org-secret").disabled'));
  const connected=['OpenAI API 01image-team-account@example.com','OpenAI API 02CPA Codex 2번째'];
  assert.deepEqual(await js('[...document.querySelectorAll("#org-connected li")].map(n=>n.textContent)'),connected,'무엇의 메모를 고치는지 보인다');
  await shot('admin-edit');
  await js('document.getElementById("org-note").value="제품 이미지 전용";const amount=document.getElementById("org-balance");amount.value="32.50";amount.dispatchEvent(new Event("input"));document.getElementById("org-save").click()');
  await until('document.querySelector(".org-row")?.textContent.includes("제품 이미지 전용")','메모 변경');
  assert.ok(await js('document.querySelector(".org-row").textContent.includes("$32.50")'));
  assert.deepEqual(await js('[...document.querySelectorAll(".org-row .org-links li")].map(n=>n.textContent)'),connected);
  // 닫힘 알림은 다음 화면 갱신 때 온다. 그 전에 다시 연 창의 입력을 지우면 메모가 사라진 채 저장된다.
  await js(`(async()=>{const d=document.getElementById("org-dialog"),open=name=>document.querySelector(".org-row ."+name).click();
    open("annotate");d.close();open("replace");await new Promise(r=>requestAnimationFrame(()=>setTimeout(r,50)))})()`);
  assert.deepEqual(await js('document.getElementById("org-note").value'),'제품 이미지 전용');
  await saveKey();
  assert.equal(await js('document.querySelector(".org-note .memo").textContent'),'제품 이미지 전용');
  await js('document.getElementById("notice").hidden=true');
  await shot('admin-ready',true);
  await size(360,780,true);
  assert.equal(await js('document.documentElement.scrollWidth - innerWidth'),0);
  await shot('admin-ready-mobile',true);
  await size(1280,860);
  await js('document.querySelector(".org-row .red").click()');
  assert.deepEqual(await js('[...document.querySelectorAll("#org-connected li")].map(n=>n.textContent)'),connected);
  await shot('admin-remove');
  await js('document.getElementById("org-save").click()');
  await until('!document.querySelector(".org-row")','관리자 키 삭제');
  // 계정 메모: 바로 저장, CPA 메모 가져오기, 키 거부.
  await tab('notes');
  assert.equal(await js(`document.querySelectorAll('#note-list > .note-row').length`),5);
  assert.deepEqual(await js(`[...document.querySelectorAll('.import:not([hidden])')].map(b=>b.textContent)`),['CPA 메모 가져오기: CPA에 쓴 메모','CPA 메모 가져오기: image-team-account@example.com','CPA 메모 가져오기: coralbricks'],'구독과 API 연결을 같은 방법으로 묻는다');
  assert.match(await js(`document.querySelector('.note-more').textContent`),/^비활성 2개.*OpenAI 호환 API 02.*40자를 넘어/,'꺼 둔 API 연결과 가져올 수 없는 이유');
  assert.match(await js(`document.getElementById('unsupported').textContent`),/다른 종류의 로그인 2개/);
  assert.match(await js(`document.getElementById('note-scope').textContent`),/표시하는 기기: MAIN-PC, Work-Mac \(Claude 전체\)$/);
  assert.match(await js(`document.querySelector('#note-list .left').textContent`),/1순위 · 주간 80%/);
  const memo=async(text)=>js(`{const i=document.querySelector('.note-row input');i.value=${JSON.stringify(text)};i.dispatchEvent(new Event('change'))}`);
  await memo('sk-proj-'+'a'.repeat(12)); await until(`document.querySelector('.note-row .red').textContent.includes('API 키')`,'키 거부'); assert.match(problems.pop()??'',/400/); // 일부러 거부시킨 요청
  assert.deepEqual(readNotes(path.join(root,'data')),{});
  await memo('someone@example.com'); await until(`document.getElementById('notice').textContent.includes('저장했습니다')`,'이메일 메모 저장'); assert.deepEqual(readNotes(path.join(root,'data')),{'claude-01':'someone@example.com'});
  await js('document.getElementById("notice").textContent=""');
  await memo('메인'); await until(`document.getElementById('notice').textContent.includes('저장했습니다')`,'메모 저장');
  await js(`document.querySelector('.note-row .import:not([hidden])').click()`); await until(`document.querySelectorAll('.note-row input')[1].value==='CPA에 쓴 메모' && document.querySelectorAll('.import:not([hidden])').length===2`,'가져오기');
  assert.deepEqual(readNotes(path.join(root,'data')),{'claude-01':'메인','claude-02':'CPA에 쓴 메모'});
  await js('document.getElementById("notice").hidden=true'); await shot('manager-notes');
  await size(360,780,true); assert.equal(await js('document.documentElement.scrollWidth - innerWidth'),0); await shot('manager-notes-mobile',true); await size(1280,860);
  assert.match(await js(`document.getElementById('org-scope').textContent`),/^$/);
  // 열어 두면 CPA에서 바꾼 내용이 저절로 나타나고, 하던 일은 그대로 남는다.
  const watched=5600, row=n=>`document.querySelectorAll('.note-row')[${n}]`, field=n=>row(n)+`.querySelector('input')`;
  await js(`window.kept=1;document.querySelector('.note-more').open=true;${field(1)}.focus();${field(1)}.setSelectionRange(3,3)`);
  await js(`window.sameRow=${row(0)}`); await wait(watched);
  assert.ok(await js(`sameRow===${row(0)}`),'바뀐 것이 없으면 다시 그리지 않는다');
  const added=plan=>({provider:'codex',digest:digestOf('codex',plan),plan,priority:0,signIn:true,disabled:false,windows:[]});
  await js('document.getElementById("notice").hidden=true');
  collect(d=>d.accounts.push(added('team')));
  await until(`[...document.querySelectorAll('.note-row')].some(n=>/Codex 01.*Team.*재로그인 필요/.test(n.textContent))`,'새 계정');
  assert.deepEqual(await js(`[document.querySelector('.note-more').open,document.activeElement.getAttribute('aria-label'),document.activeElement.selectionStart]`),[true,'Claude 02 메모',3]);
  await shot('manager-notes-watch');
  await js(`${field(1)}.value='적는 중'`); collect(d=>d.accounts.push(added('pro'))); await wait(watched);
  assert.deepEqual(await js(`[document.activeElement.value,document.querySelectorAll('.note-row').length]`),['적는 중',8],'적는 중인 메모');
  await js('document.activeElement.blur()'); await js(`${field(1)}.dispatchEvent(new Event('change'))`);
  await until(`document.querySelectorAll('.note-row').length===9 && ${field(1)}.value==='적는 중'`,'저장한 뒤 갱신');
  collect(d=>{d.accounts.find(a=>a.note).note='CPA에서 고친 메모';});
  await until(`${row(1)}.querySelector('.import').textContent==='CPA 메모로 바꾸기: CPA에서 고친 메모'`,'CPA에서 고친 메모');
  // 새로고침 단축키는 화면을 다시 열지 않고 목록만 읽는다.
  collect(d=>{d.accounts=d.accounts.filter(a=>a.plan!=='pro'||a.provider!=='codex');});
  for (const type of ['rawKeyDown','keyUp']) await cdp('Input.dispatchKeyEvent',{type,key:'F5',code:'F5',windowsVirtualKeyCode:116});
  await until(`document.getElementById('notice').textContent==='최신 내용을 불러왔습니다.'`,'F5');
  assert.deepEqual(await js(`[window.kept,document.querySelectorAll('.note-row').length]`),[1,8]);
  collect(d=>{d.apiKeysRead=false;});
  await until(`document.getElementById('banner').textContent.includes('API 키 목록을 읽지 못했습니다')`,'읽지 못한 API 키');
  collect(d=>{d.apiKeysRead=true;});
  collect(d=>{d.at=new Date(Date.now()-3600_000).toISOString();});
  await until(`!document.getElementById('banner').hidden && document.getElementById('banner').textContent.includes('수집이 멈춘')`,'멈춘 수집');
  await js('document.getElementById("notice").hidden=true'); await scheme('dark'); await shot('manager-stale'); await scheme('light');
  collect(()=>{}); await until(`document.getElementById('banner').hidden`,'다시 수집');
  await tab('tokens');
  // 시스템 클립보드 대신 브라우저 안의 모의 클립보드에 쓴다.
  await js(`Object.defineProperty(navigator,'clipboard',{value:{write:async items=>{
    const blob=await items[0].getType('text/plain');
    window.copyOK=(await blob.text()).startsWith('qv_');
  },writeText:async value=>{window.copyOK=value.startsWith('qv_')}}});
  document.querySelector('article .copy').click()`);
  await until('window.copyOK===true','복사');
  await js('document.getElementById("notice").hidden=true');
  const last='document.querySelector("article:last-child")', check=id=>js(`document.getElementById('${id}').checked`);
  const open=()=>js(last+'.querySelector(".actions button:nth-child(2)").click()'), save=()=>js('document.getElementById("save").click()');
  const pick=value=>js(`document.querySelector('#range input[value="${value}"]').click()`);
  const range=()=>js('document.querySelector("#range input:checked").value');
  const saved=async(text,what)=>{ await until(`!document.getElementById("edit").open && ${last}.textContent.includes(${JSON.stringify(text)})`,what); };
  // 목록 한 줄에 범위와 켠 정보, 인터넷 허용만 보인다.
  const rows=await js('[...document.querySelectorAll("article")].map(a=>[a.querySelector(".shows").textContent,!!a.querySelector(".tag.warn")])');
  assert.deepEqual(rows,[['모든 계정모든 사용 현황, 계정 메모, API 비용 표시',false],['Claude 전체계정 메모, API 비용 표시',false],['모든 계정내 사용 현황, API 비용 표시연결된 API 키: Public-PC',true]]);
  // 이름이 어긋난 토큰과 짝이 없는 키를 함께 알리고, 고치면 저절로 사라진다.
  assert.ok(await js('document.getElementById("unmatched").hidden'));
  nameKeys(['Main-PC','Public-Laptop']);
  await until('!document.getElementById("unmatched").hidden','이름 어긋남');
  assert.match(await js('document.getElementById("unmatched").textContent'),/보이지 않는 토큰: Public-PC\. 짝이 없는 API 키: Public-Laptop\./);
  assert.ok(await js('[...document.querySelectorAll("article")].some(a=>/Public-PC.*이름이 같은 API 키 없음/.test(a.textContent))'));
  await js('document.getElementById("notice").hidden=true'); await shot('manager-unmatched');
  nameKeys(null); await until('document.getElementById("unmatched").hidden && document.getElementById("rows").textContent.includes("API 키를 확인하지 못했습니다")','키 이름을 모름');
  nameKeys(['Main-PC','Public-PC']); await until('document.getElementById("rows").textContent.includes("연결된 API 키: Public-PC")','이름을 고침');
  await js('document.getElementById("new").click()');
  const match=()=>js('(n=>n.hidden?null:n.textContent)(document.getElementById("key-match"))'), type=name=>js(`{const i=document.getElementById('name');i.value=${JSON.stringify(name)};i.dispatchEvent(new Event('input'))}`);
  const level=value=>js(`document.querySelector('input[name=activity][value=${value}]').click()`), picked=()=>js('document.querySelector("input[name=activity]:checked").value');
  assert.match(await match(),/기기 이름을 적으면/);
  await type('main-pc'); assert.equal(await match(),'연결된 API 키: Main-PC');
  await type('Nobody'); assert.match(await match(),/이름이 같은 API 키가 없습니다.*있는 키: Main-PC, Public-PC$/);
  await shot('new');
  await level('all'); assert.equal(await match(),null,'모든 요청은 이름과 관계없다'); await level('own');
  assert.equal(await range(),'*'); assert.equal(await check('internet'),false,'인터넷 접속은 꺼짐이 기본');
  assert.equal(await picked(),'own'); for (const id of ['show-notes','api']) assert.equal(await check(id),true);
  await js('window.copyOK=false;document.getElementById("name").value="TestDevice"'); await save();
  await saved('TestDevice','새 토큰'); assert.equal(await js('document.querySelectorAll("article").length'),4);
  await until('window.copyOK===true && document.getElementById("notice").textContent==="TestDevice 토큰을 발급하고 복사했습니다."','발급하면서 복사');
  const kept=name=>path.join(root,'handoff',name+'.token.txt'), before=readFileSync(kept('TestDevice'),'utf8');
  await open(); await js('document.getElementById("name").value="Studio"'); await pick('claude');
  await level('off'); for (const id of ['show-notes','api']) await js(`document.getElementById('${id}').click()`);
  await save(); await saved('잔여량만 표시','이름과 권한 변경');
  assert.match(await js(last+'.textContent'),/^Studio.*Claude 전체/); assert.equal(readFileSync(kept('Studio'),'utf8'),before); assert.ok(!existsSync(kept('TestDevice')));
  await open(); assert.equal(await range(),'claude'); assert.equal(await js('document.getElementById("accounts").hidden'),true);
  await pick('pick'); assert.equal(await js('document.getElementById("accounts").hidden'),false);
  await save(); await until('document.getElementById("problem").textContent.includes("하나 이상")','빈 선택 거부');
  await js('[...document.querySelectorAll("#accounts input")].slice(0,2).forEach(b=>b.click());document.getElementById("internet").click()'); await level('all');
  await js('document.getElementById("problem").textContent=""'); await shot('manager-edit');
  // 다른 곳에서 목록이 바뀌면 최신 목록을 읽되, 창과 입력은 그대로 두고 다시 누르게 한다.
  registry.perform({action:'scope',name:'Work-Mac',scope:{internet:false,accounts:['claude'],activity: 'all',showNotes:true,showApi:true}});
  await save(); await until('document.getElementById("problem").textContent.includes("최신 목록을 불러왔으니")','목록 충돌'); assert.match(problems.pop()??'',/409/);
  assert.equal(await js('document.getElementById("edit").open && document.querySelectorAll("#accounts input:checked").length'),2);
  assert.ok(await js('[...document.querySelectorAll("article")].some(a=>/Work-Mac.*사용 현황/.test(a.textContent))'),'최신 목록');
  await size(360,780,true); assert.equal(await js('document.getElementById("edit").scrollWidth - document.getElementById("edit").clientWidth'),0); await shot('manager-edit-mobile'); await size(1280,860);
  await save(); await saved('계정 2개','계정 직접 선택'); assert.ok(await js(last+'.textContent.includes("인터넷 허용")'));
  await open(); assert.equal(await range(),'pick'); assert.equal(await js('document.querySelectorAll("#accounts input:checked").length'),2);
  assert.equal(await check('internet'),true); assert.equal(await check('api'),false);
  await js('document.querySelector("#edit [data-close]").click()');
  // 복사에 실패해도 재발급은 끝나고, 목록에서 복사하라고 알린다.
  await js('navigator.clipboard.write=navigator.clipboard.writeText=async()=>{throw Error("거부")}');
  await js(last+'.querySelector("summary").click();'+last+'.querySelector(".menu button").click();document.getElementById("apply").click()');
  await until('document.getElementById("notice").textContent.includes("재발급했습니다. 자동으로 복사하지 못했으니")','재발급');
  assert.notEqual(readFileSync(kept('Studio'),'utf8'),before);
  // 폐기를 보낸 뒤에는 취소나 Esc로 그만둔 것처럼 보이면 안 된다.
  assert.deepEqual(await js(`(()=>{${last}.querySelector("summary").click();${last}.querySelector(".menu .red").click();const b=document.getElementById("apply");b.click();
    const d=document.getElementById("confirm"),e=new Event("cancel",{cancelable:true});d.dispatchEvent(e);return [b.textContent,d.querySelector("[data-close]").disabled,e.defaultPrevented]})()`),['폐기 중…',true,true]);
  await until(last+'.textContent.includes("폐기됨")','폐기');
  await size(360,780,true);
  assert.equal(await js('document.documentElement.scrollWidth - innerWidth'),0);
  await shot('manager-mobile',true);
  // 창을 연 동안에는 목록을 바꾸지 않는다. 연 때의 목록으로 충돌을 확인해야 한다.
  await js(`document.querySelector('article .actions button:nth-child(2)').click()`);
  registry.perform({action:'create',name:'Elsewhere',scope:{accounts:'*',internet:false,activity: 'all',showNotes:true,showApi:true}});
  await wait(watched);
  assert.equal(await js('document.querySelectorAll("article").length'),4);
  await js('document.querySelector("#edit [data-close]").click()');
  await until('document.querySelectorAll("article").length===5','창을 닫은 뒤 갱신');
  registry.perform({action:'revoke',name:'Elsewhere'});
  await until('[...document.querySelectorAll("article")].some(n=>/Elsewhere.*폐기됨/.test(n.textContent))','다른 창에서 한 폐기');
  await js('document.getElementById("end").click()');
  await until('document.querySelector("main").textContent.includes("종료되었습니다")','종료');
  assert.deepEqual(problems.filter(p=>!p.includes('file:///')),[]);
  console.log('관리 화면, 탭, 계정 메모, 자동 갱신과 하던 일 유지, F5, 복사(모의 클립보드), 발급, 이름과 권한 변경, 재발급, 폐기, 모바일, 종료 통과');
}
