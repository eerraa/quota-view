// 관측 창의 식별과 시간 판정. 파일 상태나 조회자 권한에 의존하지 않는다.
const MIN = 60_000;
const KINDS = {
  five_hour: { id: 'five_hour', label: '5시간', minutes: 300, shared: true, order: 0 },
  weekly: { id: 'weekly', label: '주간', minutes: 10_080, shared: true, order: 1 },
  monthly: { id: 'monthly', label: '월간', minutes: 44_640, shared: true, order: 2 },
  model_five_hour: { id: 'model_five_hour', label: '모델 5시간', minutes: 300, shared: false, order: 3 },
  model_weekly: { id: 'model_weekly', label: '모델 주간', minutes: 10_080, shared: false, order: 4 },
};

/** 짧은 열거값만 통과시킨다. 이메일·경로·긴 식별자 형태는 버린다. */
export function safeWord(value) {
  if (typeof value !== 'string') return null;
  const v = value.trim();
  return /^[a-z][a-z0-9 ._-]{0,23}$/i.test(v) && !/[0-9a-f]{12,}/i.test(v) && !/\.(json|com|net|org|kr)$/i.test(v) ? v : null;
}

/** ISO 시각 → ms. 잘못된 값은 null. */
export function parseTime(value) {
  if (typeof value !== 'string') return null;
  const t = Date.parse(value);
  return Number.isFinite(t) && t > 0 ? t : null;
}

export const iso = (t) => (t === null ? null : new Date(t).toISOString());
const title = (s) => s.charAt(0).toUpperCase() + s.slice(1);

function normalizeWindow(raw, now, thresholds) {
  const kindName = safeWord(raw?.kind)?.toLowerCase();
  if (!kindName) return null;
  const family = safeWord(raw.family)?.toLowerCase() ?? null;
  const id = family ? `${kindName}_${family.replace(/[^a-z0-9]+/g, '_')}` : kindName;
  const known = KINDS[kindName];
  const label = known
    ? family ? `${known.label} (${title(family)})` : known.label
    : family ? `기타 한도 (${title(family)})` : '기타 한도';
  const observedAt = parseTime(raw.observed_at);
  const resetsAt = parseTime(raw.resets_at);
  const used = typeof raw.used_percent === 'number' && Number.isFinite(raw.used_percent) && raw.used_percent >= 0
    ? Math.min(100, Math.round(raw.used_percent * 100) / 100) : null;

  let state;
  if (used === null || observedAt === null) state = 'missing';
  else if (resetsAt !== null && resetsAt <= now) {
    state = now - resetsAt <= thresholds.pendingMinutes * MIN ? 'pending' : 'expired';
  } else if (resetsAt === null && now - observedAt > (known?.minutes ?? 300) * MIN) state = 'expired';
  else state = now - observedAt > thresholds.freshMinutes * MIN ? 'stale' : 'fresh';

  const has = state === 'fresh' || state === 'stale';
  return {
    id, kind: known ? kindName : 'other', label, shared: known?.shared ?? false, order: known?.order ?? 9,
    state,
    usedPercent: has ? used : null,
    remainingPercent: has ? Math.round((100 - used) * 100) / 100 : null,
    resetsAt: iso(resetsAt), observedAt: iso(observedAt),
  };
}

const missingWindow = (kind) => ({
  id: kind, kind, label: KINDS[kind].label, shared: true, order: KINDS[kind].order, state: 'missing',
  usedPercent: null, remainingPercent: null, resetsAt: null, observedAt: null,
});

/** 없는 공통 창은 결측으로 둔다. 초기화 뒤의 비율을 추정하지 않는다. */
export function classifyWindows(rows, type, now, thresholds) {
  const windows = rows.map(w => normalizeWindow(w, now, thresholds)).filter(Boolean);
  const ids = new Set(windows.map(w => w.id));
  if (type === 'subscription') for (const kind of ['five_hour', 'weekly']) {
    if (!ids.has(kind)) windows.push(missingWindow(kind));
  }
  return windows.sort((x, y) => x.order - y.order || x.id.localeCompare(y.id));
}
