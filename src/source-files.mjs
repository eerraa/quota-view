// 수집기가 쓴 세 파일의 변경 감지와 허용 필드. 여기서만 이전 수집본을 보관한다.
import { statSync } from 'node:fs';
import { isRecord, readJson } from './atomic-json.mjs';
import { publicText } from './private-text.mjs';

// 한도가 초기화된 몇 초 뒤에 새 값이 들어온다. 길게 붙들면 T3 Code가 15분에 한 번 읽을 때 이전 값을 받는다.
const READ_INTERVAL_MS = 1_000;
// 수집기가 15초마다 확인하므로 몇 차례 늦어도 CPA 기록으로 바뀌지 않는다.
const ACTIVITY_MAX_AGE_MS = 60_000;
// 두 프로그램이 시각을 재는 순간의 차이만 허용한다.
const ACTIVITY_CLOCK_SKEW_MS = 5_000;
const DIGEST = /^[0-9a-f]{64}$/;

// 이름이 맞아도 값에 다른 객체가 들어오면 보관하지 않는다. 세션, 연결 정보 등 나머지는 여기서 버린다.
const fields = (row, names) => Object.fromEntries(names.map(name => {
  const value = row?.[name];
  return [name, value !== null && typeof value === 'object' ? undefined : value];
}));
const windowsOf = rows => Array.isArray(rows)
  ? rows.map(w => fields(w, ['kind', 'family', 'observed_at', 'resets_at', 'used_percent'])) : [];

/** CPA에 적은 메모와, 가져올 수 없을 때의 이유. */
const noteOf = row => ({ note: publicText(row.note), noteIssue: ['long', 'private'].includes(row.noteIssue) ? row.noteIssue : null });

function collectorSnapshot(f) {
  if (!['string', 'number'].includes(typeof f?.at) || !Number.isFinite(Date.parse(f.at)) || !Array.isArray(f.accounts) ||
      !f.accounts.every(a => ['claude', 'codex'].includes(a?.provider) && DIGEST.test(a.digest) && Array.isArray(a.windows)) ||
      !Array.isArray(f.apiKeys) || !f.apiKeys.every(k => DIGEST.test(k?.digest) && typeof k.disabled === 'boolean')) {
    throw new Error('invalid snapshot');
  }
  return { at: f.at, accounts: f.accounts.map(a => ({
    ...fields(a, ['provider', 'digest', 'disabled', 'idle', 'signIn', 'cooldownUntil', 'priority', 'usedAt', 'plan']),
    ...noteOf(a), windows: windowsOf(a.windows),
  })), apiKeys: f.apiKeys.map(k => ({ ...fields(k, ['provider', 'digest', 'disabled', 'kind']), ...noteOf(k) })),
  // 관리 화면이 목록에 없는 것을 알리는 데만 쓴다.
  apiKeysRead: f.apiKeysRead !== false, unsupported: Number.isSafeInteger(f.unsupported) ? f.unsupported : 0 };
}

const isDigest = value => typeof value === 'string' && DIGEST.test(value);
const lastUses = raw => isRecord(raw) ? Object.fromEntries(Object.entries(raw).filter(([digest, time]) => isDigest(digest) && typeof time === 'string')) : null;

const RUNTIMES = new Set(['claude-code', 'codex', 'antigravity', 'pi', 'deepseek-harness', 'image-bridge']);
// 수집기의 route_model과 같다. 키처럼 보이는 이름은 거기서 걸러진다.
const MODEL = /^[a-z0-9][a-z0-9._:+()[\]-]{0,63}$/i;

// 수집기가 쓰는 형식만 받고, 읽은 문자열 대신 새로 만든 시각을 넘긴다.
function exactTime(value) {
  const ms = typeof value === 'string' ? Date.parse(value) : NaN;
  if (!Number.isFinite(ms)) return null;
  const time = new Date(ms).toISOString();
  return value.replace('+00:00', 'Z') === time ? time : null;
}

function routeRow(raw) {
  const row = fields(raw, ['runtime', 'model', 'digest', 'client', 'completed', 'lastAt']), lastAt = exactTime(row.lastAt);
  if (row.runtime === undefined || row.model === undefined || !DIGEST.test(row.digest) ||
      !Number.isSafeInteger(row.completed) || row.completed <= 0 || !lastAt) return [];
  return [{ runtime: RUNTIMES.has(row.runtime) ? row.runtime : null,
    model: typeof row.model === 'string' && MODEL.test(row.model) ? row.model : null,
    digest: row.digest, client: publicText(row.client), completed: row.completed, lastAt }];
}

function activitySnapshot(raw) {
  return {
    checkedAtMs: typeof raw?.at === 'string' ? Date.parse(raw.at) : NaN,
    accounts: lastUses(raw?.accounts),
    routes: Array.isArray(raw?.routes) ? raw.routes.flatMap(routeRow) : null,
    // 이름을 붙인 API 키 전체. 여기에 없는 이름은 그런 키가 없다는 뜻이고, null은 확인하지 못했다는 뜻이다.
    clients: Array.isArray(raw?.clients) ? raw.clients.flatMap(c => {
      const name = publicText(c?.name), accounts = lastUses(c?.accounts);
      return name && accounts ? [{ name, accounts }] : [];
    }) : null,
  };
}

// 파일 전체의 확인 시각을 기준으로 삼는다. 디스크를 다시 읽지 않는 요청에서도 최근 사용 시각과 경로가 함께 만료된다.
function freshActivity(snapshot, now) {
  const age = now - snapshot?.checkedAtMs;
  return age >= -ACTIVITY_CLOCK_SKEW_MS && age <= ACTIVITY_MAX_AGE_MS ? snapshot : null;
}

function usagePeriod(value) {
  if (!value || typeof value.partial !== 'boolean') return null;
  const {images,requests,usd,partial} = value;
  if (![images,requests].every(n=>n===null || (Number.isSafeInteger(n) && n>=0))) return null;
  if (usd!==null && !Number.isFinite(usd)) return null;
  const period={ images, requests, usd, partial };
  if (partial && usd===null && Number.isFinite(value.reportedUsd) && typeof value.costThrough==='string' &&
      /^\d{4}-\d\d-\d\d$/.test(value.costThrough)) {
    period.reportedUsd=value.reportedUsd;
    period.costThrough=value.costThrough;
  }
  return period;
}

function usageSlots(raw) {
  const slots = [];
  for (const slot of Object.values(raw)) {
    const at = slot?.error ? slot.checked : slot?.at;
    if (!Number.isSafeInteger(at)) continue;
    // 조회에 실패하면 비용만 비운다. 사용자가 적은 잔액은 마지막으로 연결된 키에 남긴다.
    const rows = slot.error && Array.isArray(slot.linked) ? slot.linked.filter(d => DIGEST.test(d)).map(digest => ({ digest, today: null, month: null })) : [];
    if (!slot.error) for (const [digest, row] of Object.entries(slot.rows ?? {})) {
      if (DIGEST.test(digest)) rows.push({ digest, today: usagePeriod(row?.today), month: usagePeriod(row?.month) });
    }
    slots.push({ at, balance: fields(slot.balance, ['usd', 'recordedAt']), rows });
  }
  return slots;
}

function changedFile(file, previous, select) {
  const st = statSync(file), stamp = `${st.mtimeMs}:${st.size}`;
  if (previous?.stamp === stamp) return previous;
  return { stamp, value: select(readJson(file)) };
}

export class SourceFiles {
  #collector;
  #activity;
  #lastTry = -Infinity;

  constructor({ collectorPath, activityPath, usagePath }) {
    Object.assign(this, { collectorPath, activityPath, usagePath });
  }

  get collector() { return this.#collector?.value ?? null; }

  #refreshActivity() {
    if (!this.activityPath) return;
    try { this.#activity = changedFile(this.activityPath, this.#activity, activitySnapshot); }
    catch {
      // 값과 확인 시각은 보관하되 같은 수정 시각·크기로 복원된 파일도 다시 읽는다.
      if (this.#activity) this.#activity.stamp = null;
    }
  }

  #refresh(now) {
    this.#refreshActivity();
    if (now - this.#lastTry < READ_INTERVAL_MS) return;
    this.#lastTry = now;
    try { this.#collector = changedFile(this.collectorPath, this.#collector, collectorSnapshot); }
    catch { /* 이전 수집본을 원래 시각 그대로 보관한다. 새 수집본이 없으면 시간이 지나 오래된 값이 된다. */ }
  }

  read(now, staleMs) {
    this.#refresh(now);
    const cpa = this.collector, activity = freshActivity(this.#activity?.value, now);
    if (!cpa) return { cpa, activity, source: { status: 'unavailable', updatedAt: null, ageSeconds: null } };
    const updated = Date.parse(cpa.at), age = Math.max(0, now - updated);
    return { cpa, activity, source: { status: age > staleMs ? 'stale' : 'ok',
      updatedAt: new Date(updated).toISOString(), ageSeconds: Math.floor(age / 1000) } };
  }

  // 비용은 요청할 때마다 읽는다. 한도 파일과 달리 바로 바뀌어야 하고, 읽지 못하면 예전 비용을 쓰면 안 된다.
  readUsage() {
    if (!this.usagePath) return null;
    try { return usageSlots(readJson(this.usagePath)); } catch { return []; }
  }
}
