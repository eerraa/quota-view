// 고정 별칭을 붙인 계정의 상태·사용 순서·표시 번호를 정한다.
import { classifyWindows, iso, parseTime, safeWord } from './quota-windows.mjs';

export const DEFAULT_THRESHOLDS = { freshMinutes: 30, pendingMinutes: 15, sourceStaleMinutes: 30 };

// 관측한 뒤로 요청이 없는 계정은 값이 그대로이므로 수집기가 2시간마다 조회한다. 순서를 기다리는 시간까지 여유를 둔다.
const IDLE_FRESH_MINUTES = 130;

const PROVIDERS = {
  claude: 'Claude', codex: 'Codex', gemini: 'Gemini', antigravity: 'Antigravity',
  qwen: 'Qwen', kimi: 'Kimi', xai: 'Grok', copilot: 'Copilot',
};

// CPA가 구분하는 API 유형. 구독과 과금 방식이 다르므로 공급자도 따로 둔다. 유형 이름이 곧 표시 이름이다.
const API_KINDS = {
  openai: 'OpenAI API', claude: 'Claude API', gemini: 'Gemini API', vertex: 'Vertex API', meta: 'Muse API', xai: 'Grok API',
  'openai-compatible': 'OpenAI 호환 API', 'claude-compatible': 'Claude 호환 API',
};
/** 비용을 조회할 수 있는 유일한 유형. 관리자 키를 등록하면 비용이 붙는다. */
export const OPENAI_API = 'openai-api';

const title = (s) => s.charAt(0).toUpperCase() + s.slice(1);

// 같은 코드도 공급자마다 뜻이 다르다. Codex의 pro는 Pro 200이고 Claude의 pro는 Pro다.
// Codex 이름은 openai/codex의 tui/src/subscription.rs를 따른다. team만 예전부터 쓰던 이름인 Team으로 둔다.
const PLANS = {
  codex: {
    free: 'Free', go: 'Go', plus: 'Plus',
    prolite: 'Pro 100', pro_lite: 'Pro 100', pro: 'Pro 200', promax: 'Pro 500', pro_max: 'Pro 500',
    team: 'Team', self_serve_business_usage_based: 'Business', self_serve_business_prolite: 'Business Premium',
    business: 'Enterprise', enterprise: 'Enterprise', hc: 'Enterprise', ent26: 'Enterprise',
    enterprise_cbp_usage_based: 'Enterprise', enterprise_cbp_automation: 'Enterprise (Automation)',
    edu: 'Edu', education: 'Edu', edu_plus: 'Edu Plus', edu_pro: 'Edu Pro',
  },
  // 2026-10-30부터 Max 20x의 이름은 Ultra이고, Max는 예전 Max 5x만 뜻한다.
  claude: {
    free: 'Free', pro: 'Pro', max: 'Max', max_5x: 'Max', max_20x: 'Ultra', ultra: 'Ultra',
    team: 'Team', enterprise: 'Enterprise',
  },
};
// 높은 요금제가 앞이다. 표시 번호와 기본 정렬이 이 순서를 따른다.
const PLAN_ORDER = {
  codex: ['Pro 500', 'Pro 200', 'Pro 100', 'Enterprise (Automation)', 'Enterprise', 'Business Premium', 'Business', 'Team',
    'Edu Pro', 'Edu Plus', 'Edu', 'Plus', 'Go', 'Free'],
  claude: ['Ultra', 'Max', 'Enterprise', 'Team', 'Pro', 'Free'],
};
/** 순서를 모르는 요금제는 아는 요금제 뒤, 요금제 미확인은 그 뒤, API 키는 맨 뒤다. 비활성 계정은 모든 활성 계정 뒤에서 같은 순서를 따른다. */
function orderOf(a) {
  if (a.availability.status === 'disabled') return 2000 + planOrderOf(a);
  return planOrderOf(a);
}
function planOrderOf(a) {
  if (a.type === 'api_key') return 1002;
  if (!a.plan) return 1001;
  const i = (PLAN_ORDER[a.provider] ?? []).indexOf(a.planLabel);
  return i < 0 ? 1000 : i;
}
const knownPlan = (provider, plan) => {
  const names = PLANS[provider], code = plan.trim().toLowerCase().replaceAll('-', '_');
  return names && Object.hasOwn(names, code) ? names[code] : null;
};
/** 모르는 코드도 코드 모양이면 그대로 둔다. 수집기의 plan_of와 같은 형식이라 받은 요금제를 '미확인'으로 바꾸지 않는다. */
const planOf = (value) => (typeof value === 'string' && /^[a-z][a-z0-9 _-]{0,39}$/i.test(value.trim()) && !/[0-9a-f]{12,}/i.test(value) ? value.trim().toLowerCase() : null);

/** 모르는 코드는 다른 요금제로 추측하지 않고 코드 자체를 읽기 좋게 적는다. */
export function planLabelOf(plan, provider) {
  if (!plan || plan.toLowerCase() === 'unknown') return '요금제 미확인';
  return knownPlan(provider, plan) ?? plan.split(/[ _-]+/).filter(Boolean).map(title).join(' ');
}

export function providerOf(raw) {
  const id = safeWord(raw)?.toLowerCase() ?? 'other';
  return { id, label: PROVIDERS[id] ?? (id === 'other' ? '기타' : title(id)) };
}

/** API 연결의 공급자는 유형이다. */
export function accountProvider(a) {
  if (a.type !== 'api_key') return providerOf(a.provider);
  return Object.hasOwn(API_KINDS, a.kind ?? '') ? { id: `${a.kind}-api`, label: API_KINDS[a.kind] } : { id: 'other-api', label: '유형을 모르는 API' };
}

// '사용 중'으로 볼 시간. 정확한 시각이 없으면 CPA 기록이 10분 단위이고 수집이 5분 주기라 넓게 잡는다.
const IN_USE_MS = 60_000, IN_USE_ROUGH_MS = 15 * 60_000;

function availabilityOf(a, windows, now) {
  if (a.disabled) return { status: 'disabled', until: null };
  if (a.type === 'api_key') return { status: 'not_applicable', until: null };
  if (a.signIn) return { status: 'auth_error', until: null };
  // CPA가 이 계정 전체를 쉬게 한 동안이다. 모델 하나만 막힌 것은 계정 상태가 아니다.
  const until = parseTime(a.cooldownUntil);
  if (until > now) return { status: 'limited', until: iso(until) };

  const shared = windows.filter((w) => w.shared && w.state !== 'missing');
  const spent = shared.filter((w) => w.usedPercent !== null && w.usedPercent >= 100);
  if (spent.length) {
    // 하나라도 초기화 시각을 모르면 언제 풀리는지 단정하지 않는다.
    const resets = spent.map((w) => w.resetsAt);
    return { status: 'exhausted', until: resets.includes(null) ? null : resets.sort().at(-1) };
  }
  if (!shared.length) return { status: 'unknown', until: null };
  return { status: shared.every((w) => w.state === 'fresh') ? 'available' : 'unverified', until: null };
}

/**
 * 사용 순서. CPA는 우선순위 숫자가 큰 계정부터 쓴다. 숫자는 내보내지 않고 공급자마다 1부터 매긴 순위로 바꾼다.
 * 조회 범위를 적용하기 전에 정하므로 모든 조회자가 같은 순위를 본다. current는 막히지 않은 계정이 있는 가장 앞 순위다.
 */
function addUsageOrder(accounts, priorities) {
  const groups = Map.groupBy(accounts.filter((a) => a.type === 'subscription' && a.availability.status !== 'disabled'), (a) => a.provider);
  for (const list of groups.values()) {
    // 하나라도 순서를 모르면 순위를 추측하지 않는다.
    if (!list.every((a) => Number.isSafeInteger(priorities.get(a)))) continue;
    const order = [...new Set(list.map((a) => priorities.get(a)))].sort((x, y) => y - x);
    const open = list.filter((a) => !BLOCKED.includes(a.availability.status)).map((a) => priorities.get(a));
    const current = open.length ? Math.max(...open) : null;
    for (const a of list) a.usageOrder = { rank: order.indexOf(priorities.get(a)) + 1, of: order.length, current: priorities.get(a) === current };
  }
}
const BLOCKED = ['limited', 'exhausted', 'auth_error'];

/** 정확한 종료 시각(밀리초)이 있을 때의 '사용 중'. */
export const isRecent = (ms, now) => now - ms <= IN_USE_MS;

/**
 * 화면에 적을 이름. 메모가 있으면 메모이고, 없으면 자동 번호(`Claude 01`)다. 같은 공급자에 같은 이름이 있으면 번호를 앞에 붙인다.
 * 겹치는지는 넘겨받은 목록 안에서만 보므로, 조회 범위와 메모 권한을 적용한 뒤에 불러야 숨긴 계정이 드러나지 않는다.
 */
export function withNames(accounts) {
  const key = (a) => JSON.stringify([a.provider, (a.note || a.label).toLowerCase()]), count = {};
  for (const a of accounts) count[key(a)] = (count[key(a)] ?? 0) + 1;
  return accounts.map((a) => {
    const number = a.label.startsWith(`${a.providerLabel} `) ? a.label.slice(a.providerLabel.length + 1) : a.label;
    return { ...a, name: !a.note ? a.label : count[key(a)] > 1 ? `${number} · ${a.note}` : a.note };
  });
}

/** 먼저 정한 별칭은 그대로 두고 현재 시각에 맞는 상태만 만든다. */
export function classifyAccounts(identified, { now, thresholds = DEFAULT_THRESHOLDS, labels = {} }) {
  const accounts = [], priorities = new Map();
  for (const { row: a, id } of identified) {
    const provider = accountProvider(a), { type } = a;
    const windows = classifyWindows(a.windows, type, now,
      a.idle === true ? { ...thresholds, freshMinutes: Math.max(thresholds.freshMinutes, IDLE_FRESH_MINUTES) } : thresholds);
    const observed = windows.map((w) => w.observedAt).filter(Boolean).sort();
    const plan = type === 'api_key' ? null : planOf(a.plan);
    accounts.push({
      id,
      label: '',
      provider: provider.id, providerLabel: provider.label,
      plan, planLabel: type === 'api_key' ? null : planLabelOf(plan, provider.id),
      type,
      availability: availabilityOf(a, windows, now),
      lastObservedAt: observed.at(-1) ?? null,
      usageOrder: null, lastUsedAt: iso(parseTime(a.usedAt)), inUse: now - (parseTime(a.usedAt) ?? 0) <= (a.usedExact ? IN_USE_MS : IN_USE_ROUGH_MS),
      windows: windows.map(({ shared, order, ...w }) => w),
    });
    priorities.set(accounts.at(-1), a.priority);
  }
  accounts.sort((x, y) => x.provider.localeCompare(y.provider) || orderOf(x) - orderOf(y) || x.id.localeCompare(y.id, 'en', { numeric: true }));
  addUsageOrder(accounts, priorities);
  // id는 고정이고 표시 번호만 요금제 순서로 매긴다. 조회 범위를 적용하기 전에 정해 모든 조회자가 같은 번호를 본다.
  const count = {}, active = Object.groupBy(accounts.filter((a) => a.availability.status !== 'disabled'), (a) => a.provider);
  for (const a of accounts) {
    const n = count[a.provider] = (count[a.provider] ?? 0) + 1, custom = labels[a.id];
    a.label = typeof custom === 'string' && custom.trim() ? custom.trim().slice(0, 40)
      // API는 유형이 이름이다. 켜진 것이 하나뿐이면 번호를 붙이지 않는다. 꺼 둔 연결은 관리 화면에만 나오므로 세지 않는다.
      : a.type === 'api_key' && n === 1 && (active[a.provider]?.length ?? 0) < 2 ? a.providerLabel : `${a.providerLabel} ${String(n).padStart(2, '0')}`;
  }
  return accounts;
}
