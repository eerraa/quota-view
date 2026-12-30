import { PERMISSIONS, newScope, permissionLabels, sameName } from './permissions.mjs';

const $ = id => document.getElementById(id);
const meta = document.querySelector('meta[name=manager]');
let session = meta.content, state, current, expire, toast, slots = [];
/** 보낸 작업의 차례와 진행 중인 수. 스스로 다시 읽은 목록이 그 사이에 한 작업을 되돌려 그리지 않게 한다. */
let turn = 0, busy = 0, watching = false;
meta.remove();
history.replaceState(null, '', '/');
const providers = {claude:'Claude',codex:'Codex'};
const actionLabels = {create:'발급',rotate:'재발급',revoke:'폐기',clear:'보관 원본 삭제'};
const node = (tag, text, cls) => {
  const n = document.createElement(tag);
  if (text) n.textContent=text;
  if (cls) n.className=cls;
  return n;
};
/** 권한 하나의 입력란. 켜고 끄는 것은 id로, 단계를 고르는 것은 name으로 찾는다. */
function permissionInput(type, label, hint) {
  const option = node('label', null, 'option'), input = node('input'), title = node('span', label);
  input.type = type;
  if (hint) title.append(node('small', hint));
  option.append(input, title);
  return {option, input};
}
for (const {id, label, hint, levels} of PERMISSIONS) {
  if (!levels) {
    const {option, input} = permissionInput('checkbox', label, hint);
    input.id = id; $('permissions').append(option);
    continue;
  }
  const group = node('div', null, 'levels'), title = node('b', label);
  title.id = id; group.setAttribute('role', 'radiogroup'); group.setAttribute('aria-labelledby', id);
  group.append(title);
  for (const level of levels) {
    const {option, input} = permissionInput('radio', level.label, level.hint);
    input.name = id; input.value = level.value; input.onchange = () => showMatch();
    group.append(option);
    if (level.value === 'own') { const match = node('small'); match.id = 'key-match'; match.setAttribute('role', 'status'); group.append(match); }
  }
  $('permissions').append(group);
}
const levelInputs = id => [...document.querySelectorAll('input[name="'+id+'"]')];
const readPermission = ({id, levels}) => levels ? levelInputs(id).find(b=>b.checked)?.value : $(id).checked;
function setPermission({id, levels}, value) {
  if (levels) for (const b of levelInputs(id)) b.checked=b.value===value;
  else $(id).checked=value;
}
function notice(text) {
  clearTimeout(toast);
  $('notice').textContent=text;
  $('notice').hidden=false;
  toast=setTimeout(()=>$('notice').hidden=true,4000);
}
function finish() {
  session=''; state=null;
  $('org-secret').value='';
  for (const d of document.querySelectorAll('dialog')) d.close();
  $('rows').replaceChildren();
  document.querySelector('main').replaceChildren(node('h1','관리 화면이 종료되었습니다.'),node('p','시작 메뉴의 ‘Quota View 토큰 관리’에서 다시 열 수 있습니다.'));
  $('end').hidden=$('refresh').hidden=true;
  $('notice').hidden=true;
}
async function send(action,data={}) {
  const r=await fetch('/action',{method:'POST',headers:{'Content-Type':'application/json','X-Quota-Session':session},
    credentials:'omit',redirect:'error',body:JSON.stringify({action,revision:state?.version,...data})});
  if (r.status===403) { finish(); throw Error('만료된 세션입니다.'); }
  const result=await r.json();
  if (r.status===409) {
    // 다른 창이나 명령이 먼저 바꿨다. 열어 둔 창의 입력은 그대로 두고 목록만 새로 읽는다.
    await refresh();
    throw Error(result.error+' 최신 목록을 불러왔으니 확인하고 다시 누르세요.');
  }
  if (!r.ok) throw Error(result.error || '처리에 실패했습니다.');
  return result;
}
/** 사용자가 시킨 요청. 스스로 다시 읽는 요청과 달리 관리 화면의 남은 시간을 늘린다. */
async function api(action,data) {
  turn++; busy++;
  try {
    const result=await send(action,data);
    clearTimeout(expire);
    expire=setTimeout(finish,900000);
    return result;
  } finally { busy--; }
}
function report(err) {
  if(!session) return;
  const text = err instanceof TypeError ? '관리 서버 연결이 끊겼습니다. 토큰 관리를 다시 실행하세요.' : err.message;
  if ($('edit').open) $('problem').textContent=text;
  else { $('error').textContent=text; $('error').hidden=false; }
}
/** 보낸 요청은 되돌릴 수 없다. 끝날 때까지 취소와 Esc를 막고 무엇을 하는 중인지 적는다. */
async function working(dialog,button,text,fn) {
  const close=dialog.querySelector('[data-close]'), label=button.textContent;
  const stay=e=>e.preventDefault();
  dialog.addEventListener('cancel',stay);
  button.disabled=close.disabled=true; button.textContent=text;
  try { return await fn(); }
  finally { dialog.removeEventListener('cancel',stay); button.disabled=close.disabled=false; button.textContent=label; }
}
const closeMenus=()=>document.querySelectorAll('.menu').forEach(d=>{d.open=false;});
function menu(name,...items) {
  const box=node('details',null,'menu'), summary=node('summary','⋯'), list=node('div');
  summary.setAttribute('aria-label',name+' 추가 작업');
  list.append(...items); box.append(summary,list);
  return box;
}
function button(label,cls,fn) {
  const b=node('button',label,cls);
  b.onclick=async()=>{
    b.disabled=true;
    closeMenus();
    try { await fn(); } catch(e){report(e);} finally {b.disabled=false;}
  };
  return b;
}
/** 누른 직후에만 클립보드를 쓸 수 있으므로 응답을 기다리지 않고 먼저 쓰기를 시작한다. */
async function toClipboard(answer) {
  if (!navigator.clipboard) throw Error('브라우저의 클립보드 접근을 허용하세요.');
  const value=answer.then(r=>r.token);
  try {
    if (window.ClipboardItem && navigator.clipboard.write) {
      await navigator.clipboard.write([new ClipboardItem({'text/plain':value.then(t=>new Blob([t],{type:'text/plain'}))})]);
    } else await navigator.clipboard.writeText(await value);
  } catch {
    await value;
    throw Error('복사할 수 없습니다. 클립보드 권한을 확인하세요.');
  }
}
async function copy(name) {
  await toClipboard(api('copy',{name}));
  notice(name+' 토큰을 복사했습니다.');
}
/** 발급한 토큰은 바로 기기에 넣으므로 복사까지 한다. 복사에 실패해도 발급은 끝난 것이다. */
async function issue(action,data) {
  const made=api(action,data), copied=toClipboard(made).then(()=>true,()=>false);
  await made;
  await refresh();
  return ' 토큰을 '+actionLabels[action]+(await copied?'하고 복사했습니다.':'했습니다. 자동으로 복사하지 못했으니 목록에서 복사하세요.');
}
const drawn = {};
/** 내용이 달라졌을 때만 그린다. 5초마다 다시 읽어도 누르던 버튼이 바뀌지 않는다. */
function draw(name,content,fn) {
  const key=JSON.stringify(content);
  if (drawn[name]===key) return;
  fn(); drawn[name]=key;
}
/** 목록을 바꿔도 초점, 펼친 메뉴와 묶음은 그대로 둔다. 줄은 data-key로 알아본다. */
function redraw(box,parts) {
  const keyOf=n=>n.closest('[data-key]')?.dataset.key, controls=row=>[...row.querySelectorAll('button,input,summary')];
  const active=box.contains(document.activeElement) ? document.activeElement : null, key=active && keyOf(active);
  const place=key ? controls(active.closest('[data-key]')).indexOf(active) : -1;
  const caret=active?.tagName==='INPUT' ? [active.selectionStart,active.selectionEnd] : null;
  const opened=[...box.querySelectorAll('details[open]')].map(keyOf);
  box.replaceChildren(...parts);
  for (const row of box.querySelectorAll('[data-key]')) {
    if (opened.includes(row.dataset.key)) (row.matches('details') ? row : row.querySelector('details'))?.setAttribute('open','');
    if (row.dataset.key!==key) continue;
    const next=controls(row)[place];
    next?.focus({preventScroll:true});
    if (caret && next?.tagName==='INPUT') next.setSelectionRange(...caret);
  }
}
const isProvider = id => !/-\d+$/.test(id);
const providerName = id => providers[id] || id;
function rangeText(accounts) {
  if (accounts==='*') return '모든 계정';
  const whole=accounts.filter(isProvider), single=accounts.length-whole.length;
  return [...whole.map(p=>providerName(p)+' 전체'), ...(single?['계정 '+single+'개']:[])].join(', ');
}
const clientKey = name => state.clientNames?.find(key=>sameName(key,name));
/** '내 요청만'은 이름이 같은 API 키가 있어야 보인다. 어긋나면 그 기기에 아무것도 나오지 않으므로 여기서 알린다. */
const unmatched = v => v.enabled && v.activity==='own' && !!state.clientNames && !clientKey(v.name);
function matchText(v) {
  if (!v.enabled || v.activity!=='own') return null;
  return !state.clientNames ? node('div','API 키를 확인하지 못했습니다')
    : clientKey(v.name) ? node('div','연결된 API 키: '+clientKey(v.name)) : node('div','이름이 같은 API 키 없음','miss');
}
/** 어느 이름을 고쳐야 하는지 알 수 있게 짝이 없는 API 키도 함께 적는다. */
function renderUnmatched() {
  const lost=state.rows.filter(unmatched).map(v=>v.name);
  const spare=(state.clientNames ?? []).filter(key=>!state.rows.some(v=>v.enabled && sameName(v.name,key)));
  const text=lost.length ? '이름이 같은 API 키가 없어 내 요청이 보이지 않는 토큰: '+lost.join(', ')+'. '
    +(spare.length ? '짝이 없는 API 키: '+spare.join(', ')+'. ' : '')+'토큰 이름이나 EasyCLIProxyAPI의 API 키 이름을 고쳐 같게 만드세요.' : '';
  if ($('unmatched').textContent!==text) $('unmatched').textContent=text;
  $('unmatched').hidden=!text;
}
function row(v) {
  const n=node('article',null,v.enabled?'':'off'); n.dataset.key=v.name;
  const left=node('div'), title=node('div',null,'device');
  title.append(node('b',v.name));
  // 정상인 토큰에는 표시를 붙이지 않는다.
  if (!v.enabled) title.append(node('span','폐기됨','tag'));
  else if (!v.canCopy) title.append(node('span','원본 삭제됨','tag'));
  if (v.enabled && v.internet) title.append(node('span','인터넷 허용','tag warn'));
  left.append(title,node('small',new Date(v.issuedAt).toLocaleDateString('ko-KR')+' 발급'));
  const scope=node('div',null,'shows'), shown=permissionLabels(v);
  scope.append(node('div',rangeText(v.accounts)),node('div',shown.length?shown.join(', ')+' 표시':'잔여량만 표시'));
  const match=matchText(v);
  if (match) scope.append(match);
  const actions=node('div',null,'actions');
  if (v.canCopy) actions.append(button('토큰 복사','copy',()=>copy(v.name)));
  else actions.append(button('재발급','copy',()=>confirmChange('rotate',v.name)));
  actions.append(button('권한 설정','',()=>edit(v)));
  if (v.enabled) actions.append(menu(v.name,...(v.canCopy?['rotate','clear'].map(key=>button(actionLabels[key]+'…','',()=>confirmChange(key,v.name))):[]),
    button('폐기…','red',()=>confirmChange('revoke',v.name))));
  n.append(left,scope,actions);
  return n;
}
document.addEventListener('click',e=>{
  document.querySelectorAll('.menu').forEach(d=>{if (!d.contains(e.target)) d.open=false;});
});
document.addEventListener('keydown',e=>{
  const open=e.key==='Escape' && document.querySelector('.menu[open]');
  if (open) { open.open=false; open.querySelector('summary').focus(); }
});
const tabs=[...document.querySelectorAll('[role=tab]')];
function show(tab) {
  for (const t of tabs) {
    const on=t===tab;
    t.setAttribute('aria-selected',String(on)); t.tabIndex=on?0:-1;
    $(t.getAttribute('aria-controls')).hidden=!on;
  }
  $('error').hidden=true;
}
tabs.forEach((t,i)=>{
  t.onclick=()=>show(t);
  t.onkeydown=e=>{
    const step={ArrowRight:1,ArrowLeft:-1}[e.key];
    if (!step) return;
    const next=tabs[(i+step+tabs.length)%tabs.length];
    show(next); next.focus();
  };
});
async function refresh() {
  render(await api('list'));
  $('error').hidden=true;
  await loadOrganizations();
  renderNotes();
}
function render(next) {
  state=next;
  $('new').disabled=false;
  $('dashboard').href='http://127.0.0.1:'+state.dashboardPort+'/quota';
  $('count').textContent=state.rows.filter(v=>v.enabled).length;
  banner(state.collected==='stale' ? '수집이 멈춘 것 같습니다. CPA에서 바꾼 내용이 여기에 없을 수 있습니다.'
    : state.collected==='unavailable' ? '수집 데이터를 읽을 수 없습니다. CPA와 수집기가 켜져 있는지 확인하세요.'
    : !state.apiKeysRead ? 'CPA에서 API 키 목록을 읽지 못했습니다. API 연결은 마지막으로 읽은 내용입니다.' : '');
  // 폐기한 토큰은 아래로 모은다.
  renderUnmatched();
  draw('rows',[state.rows,state.clientNames],()=>redraw($('rows'),state.rows.length ? state.rows.toSorted((a,b)=>b.enabled-a.enabled).map(row)
    : [node('p','발급한 토큰이 없습니다.','blank')]));
  renderNotes(); organizationScope();
}
function banner(text) {
  if ($('banner').textContent!==text) $('banner').textContent=text;
  $('banner').hidden=!text;
}
/** 창을 열었거나 작업 중이면 목록을 바꾸지 않는다. 열어 둔 창은 연 때의 목록을 기준으로 충돌을 확인한다. */
const occupied=()=>!session || busy>0 || document.hidden || !!document.querySelector('dialog[open]');
/** 5초마다 다시 읽는다. CPA에서 바꾼 계정, 다른 창에서 바꾼 토큰이 저절로 나타난다. */
async function watch() {
  if (occupied() || watching) return;
  watching=true;
  const started=turn, current=()=>turn===started && !occupied();
  try {
    const next=await send('list',{auto:true});
    if (!current()) return;
    render(next);
    if (organizationsKey()!==loaded) await loadOrganizations(current);
    if (current()) renderNotes();
  } catch(e) { if (session && e instanceof TypeError) banner('관리 서버 연결이 끊겼습니다. 토큰 관리를 다시 실행하세요.'); }
  finally { watching=false; }
}
setInterval(watch,5000);
document.addEventListener('visibilitychange',watch);
$('refresh').onclick=async()=>{
  if (busy || document.querySelector('dialog[open]')) return;
  $('refresh').disabled=true;
  try { await refresh(); await loadAutostart(); notice('최신 내용을 불러왔습니다.'); }
  catch(e) { report(e); }
  finally { $('refresh').disabled=false; }
};
// 브라우저가 화면을 다시 열면 관리 창이 끝난다. 새로고침 단축키는 목록만 다시 읽는다.
document.addEventListener('keydown',e=>{
  if (!session || !(e.key==='F5' || ((e.ctrlKey || e.metaKey) && e.code==='KeyR'))) return;
  e.preventDefault();
  if (!e.repeat) $('refresh').click();
});
/** 권한이 켜져 있고 해당 계정을 하나라도 볼 수 있는 기기. 일부만 보면 범위를 함께 적는다. */
const allowed = (key,accounts) => state.rows.filter(v=>v.enabled && v[key] &&
  (v.accounts==='*' || accounts.some(a=>v.accounts.includes(a.id) || v.accounts.includes(a.provider))))
  .map(v=>v.name+(v.accounts==='*'?'':' ('+rangeText(v.accounts)+')'));
function renderNotes() {
  const names=allowed('showNotes',state.catalog);
  $('note-scope').textContent=names.length ? '표시하는 기기: '+names.join(', ')
    : '아직 표시하는 기기가 없습니다. 조회 토큰의 권한 설정에서 계정 메모를 켜세요.';
  $('unsupported').textContent=state.unsupported ? 'CPA에 있는 다른 종류의 로그인 '+state.unsupported+'개는 지원하지 않아 표시하지 않습니다.' : '';
  // 적는 중이거나 저장하지 못한 메모가 있으면 그대로 둔다. 저장한 뒤 다시 그린다.
  if ([...$('note-list').querySelectorAll('input')].some(i=>i.value!==i.defaultValue)) return;
  draw('notes',notesContent(),noteList);
}
const notesContent=()=>[state.catalog,slots.map(s=>[s.note,s.connections])];
function noteList() {
  const all=state.catalog, off=all.filter(a=>a.disabled);
  const parts=all.filter(a=>!a.disabled).map(noteRow);
  if (off.length) {
    const more=node('details',null,'note-more'); more.dataset.key='off';
    more.append(node('summary','비활성 '+off.length+'개'),...off.map(noteRow));
    parts.push(more);
  }
  redraw($('note-list'),parts.length ? parts : [node('p','수집된 계정이 없습니다. 수집기가 실행 중인지 확인하세요.','blank')]);
}
const noteIssues={long:'CPA에 적은 메모가 40자를 넘어 가져올 수 없습니다. 줄이거나 여기에 직접 적으세요.',
  private:'CPA에 적은 메모에 키나 계정 ID로 보이는 값이 있어 가져오지 않습니다.'};
/** 이메일을 보여 주지 않으므로 어느 계정인지 CPA 화면과 맞춰 볼 수 있게 순서와 잔여율을 함께 적는다. */
function noteRow(a) {
  const n=node('div',null,'note-row'); n.dataset.key=a.id;
  const title=node('div',null,'device'), edit=node('div',null,'note-edit'), input=node('input'), hint=node('small',null,'red');
  const admin=a.api && slots.find(s=>s.connections?.some(c=>c.id===a.id))?.note;
  title.append(node('b',a.label));
  if (a.plan) title.append(node('span',a.plan,'tag'));
  if (a.blocked) title.append(node('span',a.blocked,'tag crit'));
  const left=a.api ? (admin ? '관리자 키 메모: '+admin : '') : [a.order,...a.left.map(w=>w.label+' '+Math.floor(w.percent)+'%')].filter(Boolean).join(' · ');
  input.defaultValue=a.note; input.maxLength=40; input.placeholder='메모 없음'; input.autocomplete='off';
  input.setAttribute('aria-label',a.label+' 메모');
  const save=async()=>{
    const text=input.value.trim();
    hint.textContent='';
    if (text===a.note) { input.value=text; return; }
    try { const saved=await api('note',{id:a.id,text}); a.note=input.defaultValue=saved.note; state.names=saved.names; if (input.value.trim()===text) input.value=a.note; offer();
      if (state.catalog.includes(a)) drawn.notes=JSON.stringify(notesContent()); // 이 줄은 이미 고쳤으니 다시 그리지 않는다.
      notice(a.label+(a.note?' 메모를 저장했습니다.':' 메모를 지웠습니다.')); }
    catch(e) { if (session) hint.textContent=e instanceof TypeError ? '저장하지 못했습니다. 관리 화면을 다시 여세요.' : e.message; }
  };
  input.onchange=save;
  input.onkeydown=e=>{ if (e.key==='Enter') input.blur(); };
  const bring=button('','import',()=>{ input.value=a.cpaNote; return save(); });
  // CPA에서 메모를 고친 것도 알 수 있게, 여기 적은 것과 다르면 계속 보여 준다.
  const offer=()=>{ bring.textContent=(a.note ? 'CPA 메모로 바꾸기: ' : 'CPA 메모 가져오기: ')+a.cpaNote; bring.hidden=!a.cpaNote || a.cpaNote===a.note; };
  offer();
  edit.append(input,bring,hint);
  if (a.cpaNoteIssue && !a.note) edit.append(node('small',noteIssues[a.cpaNoteIssue]));
  n.append(title,node('div',left,'left'),edit);
  return n;
}
function organizationScope() {
  const cost=allowed('showApi',state.catalog.filter(a=>a.provider==='openai-api'));
  $('org-scope').textContent=!slots.length ? '' : cost.length ? '비용을 표시하는 기기: '+cost.join(', ')
    : '아직 비용을 표시하는 기기가 없습니다. 조회 토큰의 권한 설정에서 API 비용을 켜세요.';
}
let loaded;
/** 관리자 키 목록을 다시 읽어야 하는지 알려 주는 값. 읽을 때마다 프로그램을 하나 띄우므로 5초마다 읽지 않는다. */
const organizationsKey=()=>JSON.stringify([state.reportedAt,state.catalog.filter(a=>a.provider==='openai-api').map(a=>[a.id,a.label,a.note,a.disabled])]);
/** @param current 스스로 다시 읽을 때만 준다. 그 사이에 다른 작업을 했으면 받은 목록을 버린다. */
async function loadOrganizations(current) {
  const add=$('org-add'), box=$('org-list'), key=organizationsKey();
  if (!current) add.disabled=true;
  try {
    const result=await (current ? send('openai-list',{auto:true}) : api('openai-list'));
    if (current && !current()) return;
    ({slots}=result); loaded=key;
    const free=Array.from({length:8},(_,i)=>i+1).find(n=>!slots.some(s=>s.slot===n));
    add.disabled=!free;
    add.onclick=()=>editOrganization({slot:free},'add');
    $('org-count').textContent=slots.length||'';
    organizationScope();
    if (!current) delete drawn.org; // '조회 중…'처럼 화면에만 적은 글을 지운다.
    draw('org',slots,()=>redraw(box,slots.length ? slots.map(organization) : [node('p','등록한 관리자 키가 없습니다.','blank')]));
  } catch(e) {
    loaded=key; // 계속 실패해도 5초마다 되풀이하지 않는다.
    if (current) return;
    delete drawn.org;
    slots=[];
    box.replaceChildren(node('p',e.message,'blank red'));
  }
}
/** 관리자 키는 다시 보여 주지 않으므로, 어느 것인지는 연결된 API 키로 알아본다. */
const organizationName=item=>item.connections?.length ? item.connections.map(c=>c.name).join(', ')+' 관리자 키' : '관리자 키 '+item.slot;
function connectedKeys(item) {
  if(!item.connections?.length) return node('p',item.at || item.error ? '연결된 API 키 없음' : '연결을 확인하는 중','org-none');
  const list=node('ul',null,'org-links');
  list.setAttribute('aria-label','연결된 API 키');
  for(const c of item.connections) {
    const line=node('li'), hint=c.cpaNote ? (c.cpaNote===c.name ? '' : c.cpaNote) : c.position ? 'CPA Codex '+c.position+'번째' : '';
    line.append(node('b',c.name));
    if(hint) line.append(node('span',hint));
    list.append(line);
  }
  return list;
}
function organization(item) {
  const name=organizationName(item);
  const line=node('div',null,'org-row'); line.dataset.key=String(item.slot);
  const info=node('div'), actions=node('div',null,'actions'), title=node('div',null,'org-title');
  title.append(connectedKeys(item));
  // 정상과 대기는 아래 조회 시각으로 안다.
  if(item.error) title.append(node('span','조회 실패','tag crit'));
  info.append(node('small','연결된 API 키'),title);
  if(item.note) {
    const memo=node('p',null,'org-note');
    memo.append(node('span','메모 '),node('span',item.note,'memo'));
    info.append(memo);
  }
  if(item.balance) {
    const amount=item.balance.usd.toLocaleString('en-US',{style:'currency',currency:'USD',maximumFractionDigits:6});
    info.append(node('p','조직 잔액 '+amount+' ('+new Date(item.balance.recordedAt*1000).toLocaleDateString('ko-KR')+' 입력)','org-note'));
  }
  const missing=item.matched-(item.connections?.length??0);
  const status=node('small',item.error ? item.error+(item.connections?.length?' 위의 연결은 마지막으로 확인한 것입니다.':'') : (item.at ? new Date(item.at*1000).toLocaleString('ko-KR')+' 조회'+(missing>0?' · 이름을 확인하지 못한 연결 '+missing+'개':'') : '곧 조회합니다'),item.error?'red':'status');
  info.append(status);
  actions.append(button('지금 조회','query',async()=>{
    status.textContent='조회 중…';
    try { await api('openai-refresh',{slot:item.slot,replace:true}); }
    finally { await loadOrganizations(); }
  }),button('정보 수정','annotate',()=>editOrganization(item,'annotate')),
    menu(name,button('키 교체…','replace',()=>editOrganization(item,'replace')),button('삭제…','red',()=>editOrganization(item,'remove'))));
  line.append(info,actions);
  return line;
}
function editOrganization(item,mode) {
  const {slot,modified}=item;
  const replace=mode!=='add', remove=mode==='remove', annotate=mode==='annotate';
  const dialog=$('org-dialog'), secret=$('org-secret'), save=$('org-save'), status=$('org-status');
  $('org-heading').textContent='관리자 키 '+({add:'등록',annotate:'정보 수정',replace:'교체',remove:'삭제'})[mode];
  $('org-connected').hidden=!replace;
  $('org-connected').replaceChildren(...(replace?[node('small','연결된 API 키'),connectedKeys(item)]:[]));
  $('org-field').hidden=secret.disabled=remove || annotate;
  $('org-details').hidden=remove;
  $('org-note').value=item.note || '';
  const balance=$('org-balance');
  balance.value=annotate && item.balance ? String(item.balance.usd) : '';
  let balanceEdited=false;
  balance.oninput=()=>{balanceEdited=true;};
  save.textContent=remove?'이 PC에서 삭제':annotate?'저장':'확인 후 저장';
  save.className=remove?'danger':'primary';
  secret.value='';
  status.textContent=remove?'이 PC에 저장한 키와 사용량 기록을 지웁니다. 대시보드에서 위 API 키의 비용이 사라집니다. OpenAI에서 발급한 키는 계속 유효합니다.':mode==='replace'?'교체하면 입력해 둔 잔액은 지워집니다.':'';
  dialog.onclose=()=>{if(dialog.open)return;secret.value='';$('org-note').value='';balance.value='';};
  dialog.oncancel=e=>{if(save.disabled)e.preventDefault();};
  $('org-form').onsubmit=async e=>{
    e.preventDefault();
    save.disabled=dialog.querySelector('[data-close]').disabled=true;
    status.textContent=remove?'삭제 중…':annotate?'저장 중…':'OpenAI 권한과 연결을 확인하고 있습니다…';
    try {
      const data={slot,replace,modified};
      if(!remove) data.note=$('org-note').value.trim();
      if(!remove && balanceEdited) data.balance=balance.value.trim();
      if(!secret.disabled) data.secret=secret.value.trim();
      const req=api(remove?'openai-remove':annotate?'openai-annotate':'openai-save',data);
      secret.value='';
      await req;
      dialog.close();
      await loadOrganizations(); renderNotes();
      const linked=slots.find(s=>s.slot===slot)?.connections?.map(c=>c.name).join(', ');
      notice(remove?'저장된 관리자 키를 삭제했습니다.':annotate?'메모와 잔액을 저장했습니다.':'관리자 키를 저장했습니다.'+(linked?' 연결된 API 키: '+linked:''));
    } catch(err){status.textContent=err.message;}
    finally{save.disabled=dialog.querySelector('[data-close]').disabled=false;}
  };
  dialog.showModal();
}
function choice(parent,type,value,label,checked) {
  const l=node('label',null,'option'), b=node('input');
  b.type=type; b.value=value; b.checked=checked;
  if (type==='radio') b.name='range';
  l.append(b,node('span',label)); $(parent).append(l);
}
const selected=id=>Array.from($(id).querySelectorAll('input:checked'),b=>b.value);
const showAccounts=()=>{
  const [range]=selected('range');
  $('accounts').hidden=range!=='pick';
  $('range-help').hidden=!Object.hasOwn(providers,range);
};
$('range').onchange=showAccounts;
/** 저장하기 전에 이름이 맞는지 알려 준다. 이름을 고치는 동안에도 바뀐다. */
function showMatch() {
  const name=$('name').value.trim(), help=$('key-match'), key=name && clientKey(name);
  const own=PERMISSIONS.some(p=>p.levels && readPermission(p)==='own');
  help.hidden=!own;
  help.className=own && name && state.clientNames && !key ? 'miss' : '';
  const text=!own ? '' : !state.clientNames ? 'API 키 이름을 확인하지 못했습니다.' : !name ? '기기 이름을 적으면 같은 이름의 API 키를 찾습니다.'
    : key ? '연결된 API 키: '+key : '이름이 같은 API 키가 없습니다. 이대로 저장하면 내 요청이 보이지 않습니다.'
      +(state.clientNames.length ? ' 있는 키: '+state.clientNames.join(', ') : '');
  if (help.textContent!==text) help.textContent=text;
}
$('name').oninput=showMatch;
function edit(v) {
  current=v;
  const scope=v ?? newScope(), saved=scope.accounts==='*' ? [] : scope.accounts;
  $('problem').textContent='';
  $('edit-title').textContent=v?v.name+' 권한 설정':'새 토큰';
  $('save').textContent=v?'저장':'발급하고 복사';
  $('name').value=v?.name||'';
  $('name-help').textContent='영문, 숫자, -, _만 쓸 수 있습니다.'+(v?' 바꿔도 토큰과 로그인은 그대로입니다.':'');
  $('internet').checked=scope.internet;
  for (const p of PERMISSIONS) setPermission(p,scope[p.field]);
  showMatch();
  const whole=new Set(Object.keys(providers));
  const range=scope.accounts==='*' ? '*' : saved.length===1 && whole.has(saved[0]) ? saved[0] : 'pick';
  $('range').replaceChildren(); $('accounts').replaceChildren();
  choice('range','radio','*','모두',range==='*');
  for (const p of whole) choice('range','radio',p,providerName(p)+' 구독만',range===p);
  choice('range','radio','pick','직접 선택',range==='pick');
  const names=new Map(state.names);
  if (range==='pick') for (const p of saved.filter(isProvider)) choice('accounts','checkbox',p,providerName(p)+' 전체',true);
  const gone=state.collected==='unavailable' ? '이름 확인 불가 · ' : 'CPA에 없음 · ';
  for (const id of new Set([...names.keys(),...state.accounts])) {
    choice('accounts','checkbox',id,names.get(id)??gone+id,saved.includes(id));
  }
  showAccounts();
  $('edit').showModal();
}
$('editor').onsubmit=async e=>{
  e.preventDefault();
  const name=$('name').value, [range]=selected('range'), accounts=range==='*' ? '*' : range==='pick' ? selected('accounts') : [range];
  if (!accounts.length) return report(Error('볼 수 있는 계정을 하나 이상 고르세요.'));
  const scope={accounts,internet:$('internet').checked,...Object.fromEntries(PERMISSIONS.map(p=>[p.field,readPermission(p)]))};
  $('problem').textContent='';
  try {
    let done=' 권한을 저장했습니다.';
    await working($('edit'),$('save'),current?'저장 중…':'발급 중…',async()=>{
      if (current) { await api('scope',{name:current.name,to:name,scope}); await refresh(); }
      else done=await issue('create',{name,scope});
    });
    $('edit').close();
    notice(name+done);
  } catch(e){report(e);}
};
function confirmChange(action,name) {
  const label=action==='rotate'?'재발급하고 복사':actionLabels[action];
  $('confirm-title').textContent=name+' · '+actionLabels[action];
  $('warning').textContent=({rotate:'지금 쓰는 토큰과 로그인이 바로 끊깁니다. 그 기기에 새 토큰을 다시 넣어야 합니다.',
    revoke:'이 기기에서 바로 볼 수 없게 되고, 보관한 토큰 원본도 지워집니다.',
    clear:'이 PC에 보관한 원본만 지웁니다. 토큰은 계속 쓸 수 있지만 다시 복사할 수 없습니다.'})[action];
  $('apply').textContent=label;
  $('apply').onclick=async()=>{
    try {
      await working($('confirm'),$('apply'),({rotate:'재발급',revoke:'폐기',clear:'삭제'})[action]+' 중…',async()=>{
        if (action==='rotate') notice(name+await issue(action,{name}));
        else { await api(action,{name}); await refresh(); notice(name+' '+actionLabels[action]+' 완료'); }
      });
    }
    catch(e){report(e);} finally {$('confirm').close();}
  };
  $('confirm').showModal();
}
document.querySelectorAll('[data-close]').forEach(b=>b.onclick=()=>b.closest('dialog').close());
$('new').onclick=()=>edit(null);
$('end').onclick=async()=>{try{await api('end');}catch{}finally{finish();}};
window.addEventListener('pageshow',e=>{if(e.persisted) finish();});
const autostartHelp='꺼도 지금 실행 중인 Quota View는 계속 실행됩니다';
/** 읽을 때마다 PowerShell을 하나 띄우므로 화면을 열 때와 새로고침을 누를 때만 읽는다. */
async function loadAutostart() {
  const box=$('autostart'), help=$('autostart-help');
  try {
    const {enabled}=await send('autostart');
    box.checked=enabled; box.disabled=false; help.textContent=autostartHelp;
  } catch(e) { if (session) { box.disabled=true; help.textContent=e instanceof TypeError ? '자동 실행 상태를 확인하지 못했습니다.' : e.message; } }
}
$('autostart').onchange=async()=>{
  const box=$('autostart'), help=$('autostart-help'), enabled=box.checked;
  box.disabled=true; help.textContent=enabled?'켜는 중…':'끄는 중…';
  try { await api('autostart',{enabled}); notice(enabled?'자동 실행을 켰습니다.':'자동 실행을 껐습니다.'); }
  catch(e) { box.checked=!enabled; report(e); }
  finally { if (session) { box.disabled=false; help.textContent=autostartHelp; box.focus({preventScroll:true}); } }
};
refresh().then(loadAutostart).catch(report);
