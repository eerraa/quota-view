// 조회 전용 토큰, 브라우저 세션, 요청 제한.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { readPermissions } from './permissions.mjs';
import { isRecord, readJson, writeAtomic } from './atomic-json.mjs';

export const VIEWER_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/;
const TOKEN = /^qv_[A-Za-z0-9_-]{43}$/;

export const newToken = () => `qv_${randomBytes(32).toString('base64url')}`;
// 256비트 난수라 사전 공격이 성립하지 않는다. 느린 해시는 오히려 요청 폭주에 약해진다.
export const hashToken = (t) => createHash('sha256').update(t).digest('hex');

export const viewersFile = (dataDir) => path.join(dataDir, 'viewers.json');
export function readViewers(dataDir) {
  try {
    const j = readJson(viewersFile(dataDir));
    if (!isRecord(j?.viewers)) throw new Error('bad format');
    return j.viewers;
  } catch (e) {
    if (e.code === 'ENOENT') return {};
    throw new Error('viewers.json을 읽을 수 없습니다');
  }
}

export const saveViewers = (dataDir, viewers) => writeAtomic(viewersFile(dataDir), JSON.stringify({ version: 1, viewers }, null, 2));

/** 파일이 바뀌면 다시 읽는다. 읽지 못하면 아무도 통과시키지 않는다(fail closed). */
export class ViewerStore {
  constructor(dataDir) { this.dataDir = dataDir; this.stamp = null; this.viewers = {}; }

  #refresh() {
    try {
      const st = statSync(viewersFile(this.dataDir), { bigint: true });
      const stamp = `${st.mtimeNs}:${st.size}:${st.ino}`;
      if (stamp === this.stamp) return;
      this.viewers = readViewers(this.dataDir);
      this.stamp = stamp;
    } catch { this.viewers = {}; this.stamp = null; }
  }

  /** 접속 허용 여부가 없는 기록은 형식을 모르는 것이다. 제한을 잘못 읽어 넓히지 않도록 통과시키지 않는다. */
  #view(name, v) {
    if (v.enabled !== true || typeof v.internet !== 'boolean') return null;
    return { name, generation: v.tokenHash, internet: v.internet, accounts: v.accounts, ...readPermissions(v) };
  }

  byToken(token) {
    if (typeof token !== 'string' || !TOKEN.test(token)) return null;
    this.#refresh();
    const h = Buffer.from(hashToken(token), 'hex');
    let found = null;
    for (const [name, v] of Object.entries(this.viewers)) {
      if (!/^[0-9a-f]{64}$/.test(v?.tokenHash ?? '')) continue;
      if (timingSafeEqual(h, Buffer.from(v.tokenHash, 'hex'))) found = this.#view(name, v);
    }
    return found;
  }

  /** 세션이 만들어진 뒤 토큰이 교체·폐기됐으면 null. 이름이 바뀌어도 토큰이 같으면 이어진다. */
  current(generation) {
    this.#refresh();
    const found = Object.entries(this.viewers).find(([, v]) => v?.tokenHash === generation);
    return found ? this.#view(...found) : null;
  }
}

const DAY_MS = 24 * 3600_000;
const IDLE_MS = 90 * DAY_MS;
const ABSOLUTE_MS = 365 * DAY_MS;
const SEEN_SAVE_MS = 3600_000;
export const SESSION_MAX_AGE_S = ABSOLUTE_MS / 1000;

/**
 * 브라우저 로그인 유지. 파일에 저장해 서비스가 재시작되어도 이어진다.
 * 파일에는 세션 id의 해시만 두므로 유출되어도 쿠키를 만들 수 없다. 토큰을 교체·폐기하면 generation이 달라져 무효가 된다.
 */
export class Sessions {
  constructor({ file = null, clock = Date.now, perViewer = 20 } = {}) {
    Object.assign(this, { file, clock, perViewer });
    this.map = new Map();
    if (!file) return;
    try {
      for (const [k, s] of JSON.parse(readFileSync(file, 'utf8')).sessions) {
        const ok = /^[0-9a-f]{64}$/.test(k) && /^[0-9a-f]{64}$/.test(s?.generation)
          && Number.isFinite(s.created) && Number.isFinite(s.seen);
        if (ok && !this.#expired(s)) this.map.set(k, { generation: s.generation, created: s.created, seen: s.seen, saved: s.seen });
      }
    } catch { this.map.clear(); /* 없거나 손상되면 다시 로그인한다 */ }
  }

  #expired(s) { const now = this.clock(); return now - s.seen > IDLE_MS || now - s.created > ABSOLUTE_MS; }

  #save() {
    if (!this.file) return;
    try {
      writeAtomic(this.file, JSON.stringify({ version: 1, sessions: [...this.map].map(([k, { saved, ...s }]) => [k, s]) }));
      for (const s of this.map.values()) s.saved = s.seen;
    } catch { /* 저장에 실패해도 현재 실행 중에는 로그인이 유지된다 */ }
  }

  create(viewer) {
    const now = this.clock();
    for (const [k, s] of this.map) if (this.#expired(s)) this.map.delete(k);
    const own = [...this.map].filter(([, s]) => s.generation === viewer.generation);
    if (own.length >= this.perViewer) this.map.delete(own.sort((a, b) => a[1].seen - b[1].seen)[0][0]);
    const id = randomBytes(32).toString('base64url');
    this.map.set(hashToken(id), { generation: viewer.generation, created: now, seen: now, saved: now });
    this.#save();
    return id;
  }

  get(id) {
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(id)) return null;
    const k = hashToken(id);
    const s = this.map.get(k);
    if (!s) return null;
    const now = this.clock();
    if (this.#expired(s)) { this.map.delete(k); this.#save(); return null; }
    s.seen = now;
    if (now - s.saved > SEEN_SAVE_MS) this.#save();
    return s;
  }

  drop(id) { if (typeof id === 'string' && this.map.delete(hashToken(id))) this.#save(); }
}

/** 고정 창 카운터. 키 수를 제한해 메모리 고갈을 막는다. */
export class Limiter {
  constructor(max, windowMs, clock = Date.now, maxKeys = 5000) { Object.assign(this, { max, windowMs, clock, maxKeys }); this.map = new Map(); }

  #slot(key) {
    const now = this.clock();
    let s = this.map.get(key);
    if (!s || now >= s.resetAt) {
      this.map.delete(key);
      if (this.map.size >= this.maxKeys) this.map.delete(this.map.keys().next().value);
      this.map.set(key, s = { n: 0, resetAt: now + this.windowMs });
    }
    return s;
  }

  hit(key) { this.#slot(key).n++; }
  /** 초과했으면 남은 초, 아니면 0. */
  blockedFor(key) {
    const s = this.map.get(key);
    const now = this.clock();
    return s && now < s.resetAt && s.n >= this.max ? Math.max(1, Math.ceil((s.resetAt - now) / 1000)) : 0;
  }
}
