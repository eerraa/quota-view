// Local, short-lived management UI, completely separate from the read-only server.
import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { ConflictError, createRegistry, InputError } from './viewer-ops.mjs';
import { AliasBook } from './alias-book.mjs';
import { QuotaReader } from './quota-service.mjs';
import { OPENAI_API, withNames } from './account-state.mjs';
import { loadSettings } from './settings.mjs';
import { readNotes, saveNote } from './account-notes.mjs';
import { blockedText, kindText, orderText } from './t3-quota.mjs';
import { LABEL_MAX, publicText } from './private-text.mjs';
import { reporting } from './reporting.mjs';
import { autostart } from './autostart.mjs';

const nonce = () => randomBytes(32).toString('base64url');
const headers = {
  'Cache-Control':'no-store', 'Referrer-Policy':'no-referrer',
  'X-Content-Type-Options':'nosniff', 'X-Frame-Options':'DENY',
  'Cross-Origin-Resource-Policy':'same-origin', 'Cross-Origin-Opener-Policy':'same-origin',
  'Permissions-Policy':'camera=(), microphone=(), geolocation=(), clipboard-read=()',
  'Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};
const asset = name => readFileSync(new URL('../public/' + name, import.meta.url),'utf8');
function send(res,status,data,type='application/json') {
  res.writeHead(status,{ ...headers, 'Content-Type':type + '; charset=utf-8' });
  res.end(typeof data === 'string' ? data : JSON.stringify(data));
}
async function read(req) {
  const chunks=[];
  let size=0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 32768) throw new InputError('요청이 너무 큽니다.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** 메모까지 볼 수 있는 대시보드와 같은 표시 이름. 활성 계정이 요금제 순서로 먼저 오고 비활성 계정이 뒤따른다. 읽지 못하면 비워 두고 내부 ID로 표시한다. */
function accountCatalog(home) {
  try {
    const data=path.join(home,'data'), aliases=new AliasBook(data);
    const known=new Set(Object.values(aliases.book.map));
    const reader=new QuotaReader({...loadSettings(data),aliases});
    const read=reader.read(), notes=readNotes(data);
    const accounts=read.accounts.filter(a=>known.has(a.id)).map(a=>({...a,note:publicText(notes[a.id]) ?? ''}));
    const isOff=a=>a.availability.status==='disabled';
    const active=withNames(accounts.filter(a=>!isOff(a))), off=withNames(accounts.filter(isOff));
    const text=a=>[a.name,kindText(a),a.planLabel].filter(Boolean).join(' · ');
    const names=[...active.map(a=>[a.id,text(a)]),...off.map(a=>[a.id,'비활성 · '+text(a)])];
    const apiNames=new Map(active.filter(a=>a.provider===OPENAI_API).map(a=>[a.id,a.name]));
    const keys=new Map();
    const inventory=reader.files.collector;
    // CPA 화면과 맞춰 볼 수 있게 CPA의 메모와 Codex 키 목록에서의 순서를 함께 준다.
    let order=0;
    for (const k of inventory?.apiKeys ?? []) {
      const id=aliases.book.map[k.digest], position=k.provider==='codex' ? ++order : null, name=apiNames.get(id);
      if (name && k.disabled===false) keys.set(k.digest,{id,name,position,cpaNote:k.note || null});
    }
    // 이메일을 보여 주지 않으므로 어느 계정인지 CPA 화면과 맞춰 볼 수 있게 현재 잔여율을 함께 준다.
    const typed=new Map([...inventory?.accounts ?? [],...inventory?.apiKeys ?? []].map(a=>[aliases.book.map[a.digest],a]));
    const catalog=accounts.map(a=>({id:a.id,label:a.label,provider:a.provider,plan:a.planLabel,order:orderText(a),api:a.type==='api_key',
      disabled:a.availability.status==='disabled',note:a.note,cpaNote:typed.get(a.id)?.note || null,cpaNoteIssue:typed.get(a.id)?.noteIssue ?? null,blocked:blockedText(a),
      left:a.windows.filter(w=>w.remainingPercent!==null).map(w=>({label:w.label,percent:w.remainingPercent}))}));
    return {names,keys,catalog,collected:read.source.status,unsupported:inventory?.unsupported ?? 0,apiKeysRead:inventory?.apiKeysRead ?? true,
      // 토큰과 이름으로 짝을 짓는 CPA 접속 키. 이름만 주고, 확인하지 못했으면 null이다.
      clientNames:read.clients?.map(c=>c.name) ?? null};
  } catch { return {names:[],keys:new Map(),catalog:[],collected:'unavailable',unsupported:0,apiKeysRead:true,clientNames:null}; }
}

/** 사용량 기록이 바뀐 때. 관리자 키 목록은 자격 증명 관리자까지 읽어야 하므로 이 값이 달라졌을 때만 다시 읽게 한다. */
function reportedAt(home) {
  try { return statSync(path.join(home,'collector','usage.json')).mtimeMs; } catch { return null; }
}

// 조직 키와 대시보드 이름의 대응은 이 관리 창에서만 보여 준다.
function addConnections(home, slots) {
  if (!slots.length) return;
  const {keys}=accountCatalog(home);
  try {
    const usage=JSON.parse(readFileSync(path.join(home,'collector','usage.json'),'utf8'));
    for (const s of slots) {
      const report=usage[s.slot];
      if (!report || (report.at ?? null)!==s.at || (report.checked ?? null)!==s.checked) continue;
      // 조회에 실패하면 마지막으로 확인한 연결을 보여 준다.
      const linked=new Set(s.error ? report.linked : Object.keys(report.rows ?? {}));
      s.connections=Array.from(keys).filter(([digest])=>linked.has(digest)).map(([,key])=>key);
    }
  } catch { /* 수집본이 없으면 연결 이름을 추정하지 않는다. */ }
}

export async function listenManager(home,{clock=Date.now, idle=15*60_000, onLaunch=()=>{}, runReport, runAutostart=autostart}={}) {
  const registry = createRegistry(home);
  const port = loadSettings(path.join(home,'data')).port;
  const ticket = nonce();
  const expires = clock()+90_000;
  let key=null, deadline=expires, origin;
  const page=asset('manage.html');
  const files = new Map([
    ['/theme.css',['text/css',asset('theme.css')]], ['/manage.css',['text/css',asset('manage.css')]],
    ['/manage.js',['text/javascript',asset('manage.js')]], ['/icon.svg',['image/svg+xml',asset('icon.svg')]],
    ['/permissions.mjs',['text/javascript',readFileSync(new URL('./permissions.mjs',import.meta.url),'utf8')]],
  ]);
  async function handle(req,res) {
    const h=req.headers;
    const deny=()=>send(res,403,{error:'관리 창이 만료되었습니다. 토큰 관리를 다시 실행하세요.'});
    if (req.socket.remoteAddress!=='127.0.0.1' || 'http://'+h.host!==origin ||
        Object.keys(h).some(k=>/^(forwarded$|x-forwarded-|tailscale-)/i.test(k)) || clock()>=deadline) return deny();
    if (req.method==='GET' && files.has(req.url)) {
      const [type,body]=files.get(req.url); return send(res,200,body,type);
    }
    if (req.method==='POST' && req.url==='/open' && h['content-type']?.startsWith('application/x-www-form-urlencoded')) {
      const body=new URLSearchParams(await read(req));
      if (key || clock()>=expires || body.get('ticket')!==ticket) return deny();
      key=nonce(); deadline=clock()+idle; onLaunch();
      return send(res,200,page.replace('SESSION_NONCE',key),'text/html');
    }
    if (req.method!=='POST' || req.url!=='/action') return send(res,404,'메인 PC에서 Quota View 토큰 관리를 다시 실행하세요.','text/plain');
    if (!key || h.origin!==origin || h['x-quota-session']!==key ||
        h['content-type']!=='application/json' || (h['sec-fetch-site'] && h['sec-fetch-site']!=='same-origin')) return deny();
    const text=await read(req);
    if (!key || clock()>=deadline) return deny();
    const input=JSON.parse(text);
    if (!input || typeof input!=='object') return deny();
    // 화면이 스스로 다시 읽는 것은 사용으로 치지 않는다. 열어 두기만 한 관리 화면도 끝나야 한다.
    if (!(input.auto===true && ['list','openai-list'].includes(input.action))) deadline=clock()+idle;
    if (input.action==='end') {
      key=null; deadline=0;
      send(res,200,{ok:true}); server.close(); return;
    }
    if (input.action==='list') {
      const {keys,...lists}=accountCatalog(home);
      return send(res,200,{...registry.list(),...lists,reportedAt:reportedAt(home),dashboardPort:port});
    }
    if (typeof input.revision!=='string') return deny();
    if (typeof input.action==='string' && input.action.startsWith('openai-')) {
      const result=await reporting(home,input,runReport);
      if (result.slots) addConnections(home,result.slots);
      return send(res,200,result);
    }
    if (input.action==='autostart') {
      if (!['undefined','boolean'].includes(typeof input.enabled)) throw new InputError('켜기와 끄기 가운데 하나를 고르세요.');
      return send(res,200,await runAutostart(home,input.enabled));
    }
    if (input.action==='note') {
      const text=publicText(input.text);
      if (text===null) throw new InputError(typeof input.text==='string' && input.text.trim().length>LABEL_MAX
        ? '메모는 '+LABEL_MAX+'자까지 쓸 수 있습니다.' : 'API 키나 토큰, 계정 ID로 보이는 값은 저장할 수 없습니다.');
      if (!accountCatalog(home).catalog.some(a=>a.id===input.id)) throw new InputError('목록에서 사라진 계정입니다. 시작 메뉴에서 토큰 관리를 다시 여세요.');
      saveNote(path.join(home,'data'),input.id,text);
      return send(res,200,{ok:true,note:text,names:accountCatalog(home).names});
    }
    const {action,name,to,revision,scope}=input;
    const result=registry.perform({action,name,to,revision,scope: ['scope','create'].includes(action)?scope:undefined});
    return send(res,200,result);
  }
  const server=http.createServer({requestTimeout:10000,headersTimeout:8000,keepAliveTimeout:2000},(req,res)=>{
    handle(req,res).catch(err=>{
      if (res.headersSent) return res.destroy();
      if (err instanceof InputError) send(res,err instanceof ConflictError ? 409 : 400,{error:err.message});
      else send(res,500,{error:'처리하지 못했습니다. 저장 폴더와 권한을 확인하세요.'});
    });
  });
  await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
  origin='http://127.0.0.1:'+server.address().port;
  const timer=setInterval(()=>{ if(clock()>=deadline) { server.close(); server.closeAllConnections(); } },2000);
  timer.unref();
  server.once('close',()=>clearInterval(timer));
  return {server,origin,ticket};
}

export async function launch(home,openBrowser,runReport,runAutostart) {
  const launchFile=path.join(home,'open-'+nonce().slice(0,16)+'.html');
  const cleanup=()=>rmSync(launchFile,{force:true});
  const {server,origin,ticket}=await listenManager(home,{onLaunch:cleanup,runReport,runAutostart});
  server.once('close',cleanup);
  try {
    // Local user only. No credential in the URL, command line, browser storage or cookie.
    writeFileSync(launchFile,'<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="referrer" content="no-referrer">'+
      '<title>Quota View</title><form method="post" action="'+origin+'/open"><input type="hidden" name="ticket" value="'+ticket+'">'+
      '<button>토큰 관리 열기</button></form><script>document.forms[0].submit()</script></html>',{mode:0o600,flag:'wx'});
    await openBrowser(launchFile);
    return server;
  } catch(e) {server.close();throw e;}
}

function browse(file) {
  const [cmd,args]=process.platform==='win32'
    ? [path.join(process.env.SystemRoot,'explorer.exe'),[file]]
    : process.platform==='darwin' ? ['open',[file]] : ['xdg-open',[file]];
  return new Promise((ok,no)=>{
    const proc=spawn(cmd,args,{stdio:'ignore',windowsHide:true});
    proc.once('error',no);
    proc.once('spawn',()=>{proc.unref();ok();});
  });
}

if (process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const {values}=parseArgs({options:{home:{type:'string'}}});
  const home=path.resolve(values.home || process.env.QUOTA_VIEW_HOME ||
    (process.platform==='win32' ? path.join(process.env.LOCALAPPDATA,'QuotaView') : path.join(os.homedir(),'.quota-view')));
  if (!existsSync(path.join(home,'data','viewers.json'))) {
    console.error('Quota View 데이터 위치를 --home 옵션으로 지정하세요.'); process.exitCode=1;
  } else {
    await launch(home,browse).catch(()=>{console.error('토큰 관리 창을 열지 못했습니다.');process.exitCode=1;});
  }
}
