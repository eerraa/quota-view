// Shared by the local browser manager and CLI. Never imported by the quota HTTP listener.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import { PERMISSIONS, isPermission, readPermissions } from './permissions.mjs';
import { VIEWER_NAME, hashToken, newToken, readViewers, saveViewers } from './auth.mjs';
import { AliasBook, AliasBookError } from './alias-book.mjs';
import { writeAtomic } from './atomic-json.mjs';

export class InputError extends Error {}
/** 화면이 보던 목록이 그 사이 바뀌었다. 최신 목록을 다시 읽고 확인한 뒤에만 되풀이할 수 있다. */
export class ConflictError extends InputError {}
function check(ok, message) { if (!ok) throw new InputError(message); }
function validName(name) {
  check(typeof name === 'string' && VIEWER_NAME.test(name) &&
    !/^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i.test(name), '이름은 영문 또는 숫자로 시작하고 영문, 숫자, -와 _만 사용하세요. 최대 32자입니다.');
}

function validateScope(scope) {
  const { internet, accounts } = scope;
  check(typeof internet === 'boolean', '인터넷 접속 허용 설정을 확인하세요.');
  check(accounts === '*' || (Array.isArray(accounts) && accounts.length && accounts.length <= 1024 &&
    accounts.every(s => typeof s === 'string' && /^[a-z][a-z0-9 ._-]{0,79}$/.test(s))), '볼 수 있는 계정을 하나 이상 고르세요.');
  const flags = {};
  for (const p of PERMISSIONS) {
    check(isPermission(p, scope[p.field]), `${p.label} 표시 설정을 확인하세요.`);
    flags[p.field] = scope[p.field];
  }
  return { internet, accounts:accounts === '*' ? '*' : [...new Set(accounts)], ...flags };
}

export function createRegistry(home) {
  const dir = path.join(home,'data');
  const delivery = path.join(home,'handoff');
  const filename = name => path.join(delivery, name + '.token.txt');
  const read = () => readViewers(dir);
  function list() {
    const viewers = read();
    const accounts = new Set();
    try {
      const book = new AliasBook(dir).book;
      for (const id of Object.values(book.map)) if (/^[a-z][a-z0-9_-]*-\d+$/.test(id)) accounts.add(id);
    } catch { /* 장부를 읽을 수 없어도 기존 조회자를 관리할 수 있다. */ }
    const rows = Object.entries(viewers).map(([name,v]) => {
      validName(name);
      if (Array.isArray(v.accounts)) for (const id of v.accounts) if (/-\d+$/.test(id)) accounts.add(id);
      return {name, enabled:v.enabled, internet:v.internet === true, accounts:v.accounts,
        ...readPermissions(v), issuedAt:v.issuedAt, canCopy:v.enabled && existsSync(filename(name))};
    });
    return {version:hashToken(JSON.stringify(viewers)), rows, accounts:[...accounts].sort()};
  }
  /** scope의 to는 새 이름이다. 토큰과 로그인은 이름과 무관하므로 그대로 이어진다. */
  function perform({action, name, scope, to = name, revision}) {
    validName(name);
    const viewers = read();
    if (revision !== undefined && revision !== hashToken(JSON.stringify(viewers))) throw new ConflictError('그 사이 목록이 바뀌었습니다.');
    const v = Object.hasOwn(viewers,name) ? viewers[name] : null;
    // 전달 파일의 이름이 되므로 대소문자만 다른 이름도 같은 것으로 본다.
    const unused = wanted => check(!Object.keys(viewers).some(n => (action === 'create' || n !== name) && n.toLowerCase() === wanted.toLowerCase()),
      '이미 사용한 이름입니다. 다른 이름을 선택하세요.');
    if (action === 'create') unused(name);
    else check(v, '등록된 조회자가 없습니다.');
    const file = filename(name);
    if (action === 'copy') {
      check(v.enabled && existsSync(file),'보관된 토큰이 없습니다. 재발급해 주세요.');
      const token = readFileSync(file,'utf8').trim();
      check(hashToken(token) === v.tokenHash,'보관된 토큰과 현재 발급 정보가 다릅니다.');
      return {token};
    }
    if (action === 'clear') {
      rmSync(file,{force:true});
      return {ok:true};
    }
    if (action === 'create' || action === 'rotate') {
      const permissions = validateScope(scope ?? v ?? {});
      try {
        if (action === 'create') AliasBook.ensure(dir);
        else new AliasBook(dir);
      } catch (e) {
        if (e instanceof AliasBookError) throw new InputError(e.message);
        throw e;
      }
      mkdirSync(delivery, {recursive:true, mode:0o700});
      const token = newToken();
      const old = existsSync(file) ? readFileSync(file) : null;
      writeAtomic(file, token);
      viewers[name] = {...permissions, enabled:true, issuedAt:new Date().toISOString(),tokenHash:hashToken(token)};
      try { saveViewers(dir,viewers); }
      catch (err) {
        if (old) writeAtomic(file,old); else rmSync(file,{force:true});
        throw err;
      }
      return {token};
    }
    if (action === 'scope') {
      const permissions = validateScope(scope ?? {});
      validName(to);
      unused(to);
      const {enabled, issuedAt, tokenHash, revokedAt} = v;
      const saved = {...permissions, enabled, issuedAt, tokenHash, ...(revokedAt ? {revokedAt} : {})};
      const move = to !== name && existsSync(file);
      if (move) renameSync(file, filename(to));
      try { saveViewers(dir, Object.fromEntries(Object.entries(viewers).map(([n, old]) => n === name ? [to, saved] : [n, old]))); }
      catch (err) {
        if (move) renameSync(filename(to), file);
        throw err;
      }
      return {ok:true};
    }
    if (action === 'revoke') {
      Object.assign(v,{enabled:false,tokenHash:null,revokedAt:new Date().toISOString()});
      saveViewers(dir,viewers);
      rmSync(file,{force:true});
      return {ok:true};
    }
    throw new InputError('지원하지 않는 요청입니다.');
  }
  return {list,perform};
}
