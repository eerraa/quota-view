import { randomBytes } from 'node:crypto';
import { linkSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { isRecord, readJson, writeAtomic } from './atomic-json.mjs';
import { readViewers } from './auth.mjs';
import { accountProvider } from './account-state.mjs';

export class AliasBookError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

/** HMAC → 번호 장부. HMAC은 수집기가 이 장부의 key로 만든다. 원본 id는 저장하지 않으며 번호는 재사용하지 않는다. */
export class AliasBook {
  constructor(dataDir, { writable = false } = {}) {
    this.file = path.join(dataDir, 'aliases.json');
    this.writable = writable;
    this.dirty = false;
    try {
      const j = readJson(this.file);
      if (!/^[0-9a-f]{64}$/.test(j?.key) || !isRecord(j.map) || !isRecord(j.next)) throw new Error('bad format');
      this.book = j;
    } catch (e) {
      // 손상된 장부나 유실된 장부를 새로 만들면 별칭과 표시 범위가 엇갈린다.
      if (e.code === 'ENOENT') throw new AliasBookError('alias_book_missing', 'aliases.json이 없습니다. 백업에서 복원하세요');
      throw new AliasBookError('alias_book_invalid', 'aliases.json이 손상되었거나 읽을 수 없습니다. 백업에서 복원하세요');
    }
  }

  /** 새 설치에서만 빈 장부를 만든다. 서버와 첫 토큰 발급만 호출한다. */
  static ensure(dataDir, options) {
    const open = () => new AliasBook(dataDir, options);
    try { return open(); } catch (e) { if (e.code !== 'alias_book_missing') throw e; }
    let viewers;
    try { viewers = readViewers(dataDir); }
    catch { throw new AliasBookError('alias_book_viewers_unreadable', 'viewers.json을 읽을 수 없어 aliases.json을 만들 수 없습니다'); }
    // 다른 프로세스가 장부와 첫 조회자를 그 사이에 만든 경우에는 기존 장부를 연다.
    if (Object.keys(viewers).length) return open();
    const file = path.join(dataDir, 'aliases.json');
    const tmp = `${file}.${process.pid}.${randomBytes(8).toString('hex')}.tmp`;
    try {
      mkdirSync(dataDir, { recursive: true });
      writeFileSync(tmp, JSON.stringify({ key: randomBytes(32).toString('hex'), next: {}, map: {} }), { mode: 0o600, flag: 'wx' });
      // 완성된 파일을 한 번에 공개한다. 동시에 만들더라도 기존 장부를 덮어쓰지 않는다.
      try { linkSync(tmp, file); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    } catch {
      throw new AliasBookError('alias_book_create_failed', 'aliases.json을 만들 수 없습니다. 저장 폴더와 권한을 확인하세요');
    } finally {
      rmSync(tmp, { force: true });
    }
    return open();
  }

  aliasFor = (provider, digest) => {
    if (!Object.hasOwn(this.book.map, digest)) {
      const n = this.book.next[provider] ?? 1;
      this.book.next[provider] = n + 1;
      this.book.map[digest] = `${provider}-${String(n).padStart(2, '0')}`;
      this.dirty = true;
    }
    return this.book.map[digest];
  };

  flush() {
    if (!this.writable || !this.dirty) return;
    writeAtomic(this.file, JSON.stringify(this.book));
    this.dirty = false;
  }
}

/** 번호를 발급하는 단계는 판정과 분리한다. 입력 순서대로 발급하고, 정렬은 그 다음에 한다. */
export function identifyAccounts(rows, aliasFor) {
  return rows.map(row => ({ row, id: aliasFor(accountProvider(row).id, row.digest) }));
}
