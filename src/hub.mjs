// T3 Code가 CLIProxyAPI 허브에서 읽는 응답 중 계정 목록과 사용량만 같은 형식으로 만든다. 순수 함수만 둔다.
// 요청에 적힌 주소로 실제 요청을 보내지 않는다. 아래 두 주소는 어느 형식으로 답할지 고르는 이름일 뿐이다.

import { orderText } from './t3-quota.mjs';

const CLAUDE_USAGE = 'https://api.anthropic.com/api/oauth/usage';
const CODEX_USAGE = 'https://chatgpt.com/backend-api/wham/usage';
const USAGE = { claude: [CLAUDE_USAGE, claudeUsage], codex: [CODEX_USAGE, codexUsage] };
// T3 Code는 길이로 세션·주간·월간을 구분한다. 30일 이상이 월간이다.
const CODEX_WINDOWS = [['five_hour', 18_000], ['weekly', 604_800], ['monthly', 2_678_400]];

// 조회가 늦어진 계정이 그 사이에 사라지지 않도록 여유를 둔다. 쓰지 않는 계정은 2시간까지 fresh다.
const MAX_AGE_MS = 60 * 60_000;

const readable = (a) => a.type === 'subscription' && Object.hasOwn(USAGE, a.provider);

/**
 * T3 Code의 막대에는 이름의 앞 대여섯 글자만 보인다. 메모가 이름이면 그대로 앞에 두고, 자동 번호가 이름이면 공급자 이름보다 번호를 앞에 둔다.
 * Claude 요금제는 이 형식에 적을 곳이 없어 이름에 넣는다. Codex 요금제는 T3 Code가 plan_type으로 따로 보여 준다.
 */
function hubName(a) {
  const planName = a.provider === 'claude' && a.plan ? a.planLabel : null;
  const kind = [orderText(a), [a.providerLabel, planName].filter(Boolean).join(' ')].filter(Boolean).join(' · ');
  if (a.name !== a.label) return `${a.name} · ${kind}`;
  const number = a.label.startsWith(`${a.providerLabel} `) ? a.label.slice(a.providerLabel.length + 1) : '';
  return /^\d+$/.test(number) ? `${number} ${kind}` : [a.label, orderText(a), planName].filter(Boolean).join(' · ');
}

/** T3 Code는 id를 화면 이름으로 쓰고, 사용량을 물을 때는 auth_index를 돌려준다. 그래서 바뀔 수 있는 이름은 id에, 고정 별칭은 auth_index에 넣는다. */
export function toHubFiles(accounts) {
  const list = accounts.filter(readable), names = list.map(hubName), count = {};
  for (const n of names) count[n] = (count[n] ?? 0) + 1;
  return {
    files: list.map((a, i) => ({
      id: count[names[i]] > 1 ? `${names[i]} (${a.id})` : names[i],
      auth_index: a.id, provider: a.provider, disabled: false,
      ...(a.provider === 'codex' && a.plan ? { id_token: { plan_type: a.plan } } : {}),
    })),
  };
}

/**
 * 형식에 관측 시각을 적을 곳이 없어 fresh이거나 최근 1시간 안에 관측한 창만 보낸다. 나머지는 0%나 100%로 꾸미지 않고 뺀다.
 * @returns {{status_code: number, body: string}} 허브가 공급자의 응답을 감싸는 형식
 */
export function toHubCall(accounts, request, now) {
  const account = accounts.find((a) => readable(a) && a.id === request?.auth_index);
  const [url, build] = account ? USAGE[account.provider] : [];
  // 권한 밖의 계정과 없는 계정을 구분할 수 없게 같은 답을 준다. 초기화 크레딧 같은 다른 기능도 없다고 답한다.
  if (!account || request.method !== 'GET' || request.url !== url) return { status_code: 404, body: '' };
  if (account.availability.status === 'auth_error') return { status_code: 401, body: '' };
  const windows = account.windows.filter((w) => w.usedPercent !== null && (w.state === 'fresh' || now - Date.parse(w.observedAt) <= MAX_AGE_MS));
  return { status_code: 200, body: JSON.stringify(build(account, windows)) };
}

function claudeUsage(account, windows) {
  const pick = (id) => {
    const w = windows.find((x) => x.id === id);
    return w ? { utilization: w.usedPercent, resets_at: w.resetsAt } : null;
  };
  return {
    five_hour: pick('five_hour'), seven_day: pick('weekly'),
    limits: windows.filter((w) => w.kind === 'model_weekly').map((w) => ({
      kind: 'weekly_scoped', percent: w.usedPercent, resets_at: w.resetsAt, scope: { model: { display_name: /\((.+)\)$/.exec(w.label)?.[1] ?? w.label } },
    })),
  };
}

function codexUsage(account, windows) {
  const [primary = null, secondary = null] = CODEX_WINDOWS.flatMap(([id, seconds]) => {
    const w = windows.find((x) => x.id === id);
    return w ? [{ used_percent: w.usedPercent, reset_at: w.resetsAt ? Math.round(Date.parse(w.resetsAt) / 1000) : null, limit_window_seconds: seconds }] : [];
  });
  return { ...(account.plan ? { plan_type: account.plan } : {}), rate_limit: { primary_window: primary, secondary_window: secondary } };
}
