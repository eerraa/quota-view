// 4단계: 계정 범위와 데이터 노출을 여기서 결정한다. 출력 모듈에는 허용한 값만 넘긴다.
import { OPENAI_API, isRecent, withNames } from './account-state.mjs';
import { sameName } from './permissions.mjs';
import { publicText } from './private-text.mjs';
import { parseTime } from './quota-windows.mjs';

/** 범위에는 계정 별칭과 공급자 이름을 함께 적을 수 있다. 공급자를 적으면 나중에 추가되는 계정도 들어간다. */
const inScope = ({ accounts }, a) => accounts === '*' || (Array.isArray(accounts) && (accounts.includes(a.id) || accounts.includes(a.provider)));
/** 계정 범위와 사용 시각, 메모 권한을 적용한 뒤 이름을 정한다. 활성 목록과 비활성 목록이 같은 규칙을 쓴다. */
const permitted = (accounts, viewer, notes) => withNames(accounts
  .filter((a) => inScope(viewer, a))
  // 언제 쓰는지 드러나므로 권한이 있을 때만 남긴다. '내 요청만'은 ownActivity가 자기 값으로 채운다.
  .map(({ lastUsedAt, inUse, ...a }) => (viewer.activity === 'all' ? { ...a, lastUsedAt, inUse } : a))
  // 메모는 여기서 처음 붙는다. 권한이 없으면 필드가 생기지 않는다.
  .map((a) => (viewer.showNotes === true ? { ...a, note: publicText(notes[a.id]) || null } : a)));

/** 조회자 표시 범위. CPA에서 비활성화한 계정은 넣지 않는다. 요약보다 먼저 적용해야 숨긴 계정 수가 새지 않는다. */
export function applyScope(accounts, viewer, notes = {}) {
  return permitted(accounts.filter((a) => a.availability.status !== 'disabled'), viewer, notes);
}

/** 비활성 구독의 개수와 목록. 범위 밖의 계정은 개수에도 넣지 않는다. API 키 연결은 구독이 아니므로 뺀다. */
export function disabledSubscriptions(accounts, viewer, notes = {}) {
  const list = permitted(accounts.filter((a) => a.availability.status === 'disabled' && a.type === 'subscription'), viewer, notes);
  return {
    count: list.length,
    // 비활성 계정은 한도를 수집하지 않으므로 창과 관측 시각은 보내지 않는다.
    accounts: list.map(({ id, name, label, provider, providerLabel, plan, planLabel, note }) => ({ id, name, label, provider, providerLabel, plan, planLabel, ...(note !== undefined ? { note } : {}) })),
  };
}

/** 비용은 OpenAI API에만 붙는다. 다른 유형에는 조회할 방법이 없으므로 필드도 만들지 않는다. */
function addApiFields(visible, viewer, { readUsage, aliases, now }) {
  if (viewer.showApi !== true) return visible;
  const allowed = new Set(visible.filter(a => a.provider === OPENAI_API).map(a => a.id));
  if (!allowed.size) return visible;
  const slots = readUsage();
  if (!slots) return visible; // 사용량 파일이 설정되지 않은 설치
  const byId = new Map();
  for (const slot of slots) {
    const ms = slot.at * 1000;
    const fresh = ms <= now && now - ms <= 3_600_000 && Math.floor(ms / 86_400_000) === Math.floor(now / 86_400_000);
    for (const { digest, today, month } of slot.rows) {
      const id = aliases[digest];
      if (!allowed.has(id)) continue;
      if (byId.has(id)) { byId.set(id, null); continue; }
      const { usd, recordedAt } = slot.balance;
      const balance = Number.isFinite(usd) && Number.isSafeInteger(recordedAt) && recordedAt > 0 && recordedAt * 1000 <= now
        ? { usd, recordedAt: new Date(recordedAt * 1000).toISOString() } : null;
      // 잔액은 사용자가 적은 값이라 비용이 오래되어도 남는다. 적은 날짜가 함께 나간다.
      byId.set(id, { usage: fresh && today && month ? { observedAt: new Date(ms).toISOString(), today, month } : null, balance });
    }
  }
  return visible.map(a => !allowed.has(a.id) ? a
    : { ...a, apiUsage: byId.get(a.id)?.usage ?? null, apiBalance: byId.get(a.id)?.balance ?? null });
}

const RUNTIME_LABELS = new Map([['claude-code', 'Claude Code'], ['codex', 'Codex'], ['antigravity', 'Antigravity'],
  ['pi', 'Pi'], ['deepseek-harness', 'DeepSeek Harness'], ['image-bridge', 'Image Bridge']]);

/** 토큰과 이름이 같은 API 키의 기록. 그런 키가 없으면 undefined, 확인하지 못했으면 null이다. */
const ownClient = (clients, viewer) => clients ? clients.find(c => sameName(c.name, viewer.name)) : null;

/**
 * '내 요청만'의 사용 시각. 다른 키의 요청이 섞인 값으로 대신하지 않으므로 모르면 null이다.
 * CPA의 10분 단위 기록은 키를 구분하지 않아 쓸 수 없다.
 */
function ownActivity(visible, client, aliases, now) {
  const used = new Map(Object.entries(client?.accounts ?? {}).map(([digest, at]) => [aliases[digest], at]));
  return visible.map(a => {
    const at = parseTime(used.get(a.id));
    return { ...a, lastUsedAt: at === null ? null : new Date(at).toISOString(), inUse: client ? at !== null && isRecent(at, now) : null };
  });
}

// 허용된 활성 계정만 남긴 뒤 묶는다. 고정 별칭 이외의 식별자는 출력에 옮기지 않는다.
function scopedRoutes(routes, visible, aliases) {
  if (!routes) return null;
  const allowed = new Set(visible.map(a => a.id)), groups = new Map();
  for (const { runtime, model, digest, completed, lastAt } of routes) {
    const accountId = aliases[digest];
    if (!allowed.has(accountId)) continue;
    const key = JSON.stringify([runtime, model, accountId]), previous = groups.get(key);
    if (previous) {
      previous.completed += completed;
      if (Date.parse(lastAt) > Date.parse(previous.lastAt)) previous.lastAt = lastAt;
    } else groups.set(key, { runtime, runtimeLabel: RUNTIME_LABELS.get(runtime) ?? null, model, accountId, completed, lastAt });
  }
  return { windowSeconds: 60, routes: [...groups.values()] };
}

/** 메모와 보고서는 필요한 조회자만 읽는다. API 비용·별칭은 적을 곳이 없는 허브에, 비활성 목록과 사용 경로는 상세 이외의 출력에 넘기지 않는다. */
export function authorizeAccounts(accounts, viewer, { output, readNotes, readUsage, aliases, routes, clients, now }) {
  const notes = viewer.showNotes === true ? readNotes() : {};
  const own = viewer.activity === 'own', client = own ? ownClient(clients, viewer) : null;
  const scoped = applyScope(accounts, viewer, notes), visible = own ? ownActivity(scoped, client, aliases, now) : scoped;
  if (output === 'hub') return { accounts: visible };
  const withApi = addApiFields(visible, viewer, { readUsage, aliases, now });
  if (output !== 'details') return { accounts: withApi };
  return {
    accounts: withApi,
    disabled: disabledSubscriptions(accounts, viewer, notes),
    ...(own ? {
      activity: { scope: 'own', keyFound: client === null ? null : client !== undefined },
      // 다른 키의 요청은 건수를 세기 전에 뺀다.
      recentRoutes: client ? scopedRoutes(routes?.filter(r => r.client === client.name), visible, aliases) : null,
    } : viewer.activity === 'all' ? { activity: { scope: 'all' }, recentRoutes: scopedRoutes(routes, visible, aliases) } : {}),
  };
}
