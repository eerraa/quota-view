// 조회자 관리 CLI. 토큰 값은 화면에 출력하지 않고 handoff 폴더의 파일로만 전달한다.
import { createRegistry, InputError } from './viewer-ops.mjs';
import { PERMISSIONS, newScope, readPermissions } from './permissions.mjs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { VIEWER_NAME, readViewers } from './auth.mjs';
import { AliasBook, AliasBookError } from './alias-book.mjs';
import { QuotaReader } from './quota-service.mjs';
import { loadSettings } from './settings.mjs';

const choices = ({levels}) => levels ? levels.map(l => l.value) : ['on', 'off'];
const USAGE = `사용법: token.ps1 <명령> [이름] [옵션]
  list                      조회자와 권한 보기
  accounts                  익명 별칭과 현재 상태 보기
  issue <이름>              새 토큰 발급 (이미 있으면 교체, 이전 토큰과 세션은 즉시 무효)
  revoke <이름>             토큰 폐기 (세션도 즉시 끊김)
  scope <이름> [옵션]       볼 수 있는 범위 변경
  rename <이름> <새 이름>   이름 변경 (토큰과 로그인은 그대로)
  copy <이름>               전달 파일의 토큰을 클립보드로 복사
  clear <이름>              전달 파일 삭제
옵션 (issue, scope)
  --accounts '*' | claude | claude-01,...   볼 수 있는 계정. 공급자 이름은 그 공급자의 모든 계정
  --internet on|off                         공개 인터넷 접속 허용. 이 PC와 내 Tailscale 기기는 언제나 허용
${PERMISSIONS.map(p => (`  --${p.option} ${choices(p).join('|')}`).padEnd(44) + p.label
  + (p.levels ? ': ' + p.levels.map(l => l.label).join(', ') : '') + (p.hint ? '. ' + p.hint : '')).join('\n')}`;

const fail = (m) => { console.error(m); process.exit(1); };
const root = process.env.QUOTA_VIEW_HOME;
if (!root) fail('QUOTA_VIEW_HOME이 필요합니다. scripts\\token.ps1로 실행하세요.');
const dataDir = path.join(root, 'data');

let parsed;
try {
  const options = Object.fromEntries(['accounts','internet', ...PERMISSIONS.map(p => p.option)].map(k=>[k,{type:'string'}]));
  parsed = parseArgs({ allowPositionals: true, options });
} catch { fail(USAGE); }
const { values: opt, positionals: [cmd, name, to] } = parsed;
if (parsed.positionals.length > (cmd === 'rename' ? 3 : 2)) fail(`인자가 너무 많습니다.\n${USAGE}`);

const list = (v) => v.split(',').map((s) => s.trim()).filter(Boolean);
function applyOptions(v) {
  if (opt.accounts !== undefined) {
    const items = list(opt.accounts);
    if (!items.length || items.some((x) => x !== '*' && !/^[a-z][a-z0-9 ._-]*$/.test(x))) fail('--accounts 값이 올바르지 않습니다.');
    v.accounts = items.includes('*') ? '*' : items;
  }
  for (const p of [{option:'internet', field:'internet'}, ...PERMISSIONS]) {
    const value = opt[p.option], allowed = choices(p);
    if (value === undefined) continue;
    if (!allowed.includes(value)) fail(`--${p.option} 값은 ${allowed.join(', ')} 중 하나입니다.`);
    v[p.field] = p.levels ? value : value === 'on';
  }
}
const handoff = (n) => path.join(root, 'handoff', `${n}.token.txt`);
const needName = () => { if (!name || !VIEWER_NAME.test(name)) fail('조회자 이름은 영문, 숫자, -, _ 로 32자까지입니다.'); };
const show = (x) => (x === '*' ? '전체' : Array.isArray(x) ? x.join(', ') || '없음' : '없음');

let viewers;
try { viewers = readViewers(dataDir); } catch (e) { fail(e.message); }
const existing = name && Object.hasOwn(viewers, name) ? viewers[name] : null;

switch (cmd) {
  case 'list': {
    console.table(Object.entries(viewers).map(([n, v]) => {
      const allowed = readPermissions(v);
      return { 이름:n, 상태:v.enabled ? '사용 중' : '폐기됨', 계정:show(v.accounts), 인터넷:v.internet === true ? '예' : '아니요',
        ...Object.fromEntries(PERMISSIONS.map(({label, field, levels}) => [label, levels ? levels.find(l => l.value === allowed[field]).label : allowed[field] ? '예' : '아니요'])), 발급:v.issuedAt };
    }));
    break;
  }
  case 'accounts': {
    const s = loadSettings(dataDir);
    let aliases;
    try { aliases = new AliasBook(dataDir); }
    catch (e) { fail(e instanceof AliasBookError ? e.message : '별칭 장부를 읽을 수 없습니다.'); }
    const before = new Set(Object.values(aliases.book.map));
    const { source, accounts } = new QuotaReader({ ...s, aliases }).read();
    console.log(`수집 상태: ${source.status}`);
    console.table(accounts.filter((a) => before.has(a.id)).map((a) => ({ 별칭: a.id, 표시이름: a.label, 요금제: a.planLabel, 상태: a.availability.status })));
    break;
  }
  case 'issue':
  case 'scope':
  case 'rename':
  case 'clear':
  case 'revoke': {
    needName();
    if (cmd === 'rename' && !to) fail('새 이름을 적으세요.');
    const scope = existing ?? newScope();
    if (cmd === 'issue' || cmd === 'scope') applyOptions(scope);
    const action = cmd === 'issue' ? (existing ? 'rotate' : 'create') : cmd === 'rename' ? 'scope' : cmd;
    try {
      createRegistry(root).perform({action,name,to,scope});
    } catch (e) { fail(e instanceof InputError ? e.message : '권한 파일을 확인하세요.'); }
    const message = { create:'발급', rotate:'교체', scope:'권한 수정', revoke:'폐기', clear:'보관 원본 삭제' }[action];
    console.log(cmd === 'rename' ? `${name} → ${to} 이름 변경 완료` : name + ' ' + message + ' 완료' + (cmd === 'issue' ? ' · ' + handoff(name) : ''));
    break;
  }
  default:
    fail(USAGE);
}
