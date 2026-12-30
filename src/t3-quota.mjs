// T3 Code HTTP quota source 출력. 조회 범위를 거친 계정만 받는다.
const MIN = 60_000;
const T3_KIND = new Map([['five_hour', 'session'], ['weekly', 'weekly'], ['monthly', 'monthly']]);

export function agoText(isoTime, now) {
  const m = Math.max(0, Math.floor((now - Date.parse(isoTime)) / MIN));
  return m < 60 ? `${m}분 전` : m < 2880 ? `${Math.floor(m / 60)}시간 전` : `${Math.floor(m / 1440)}일 전`;
}

// T3 Code는 이 응답을 글자로만 그린다. 색을 넣을 수 있는 곳이 라벨의 이모지뿐이다.
// 계정 앞에는 공급자를, 한도 줄 끝에는 그 한도의 상태를 적는다. 막힌 계정은 이름 뒤 문구로 알린다.
/** 공급자 색은 대시보드와 같다. */
const PROVIDER_MARK = { claude: '🟧', codex: '🟪' };
/** 상태 색 기준은 대시보드의 막대와 같다. */
const levelMark = (w) => (w.state === 'stale' ? '⚪' : w.remainingPercent <= 5 ? '🔴' : w.remainingPercent <= 20 ? '🟡' : '🟢');
const BLOCKED = { limited: '일시 제한', exhausted: '한도 소진', auth_error: '재로그인 필요' };
/** 지금 쓸 수 없는 이유. 쓸 수 있으면 null이다. */
export const blockedText = (a) => BLOCKED[a.availability.status] ?? null;
/** 순서가 하나뿐이면 순위를 적지 않는다. */
export const orderText = (a) => (a.usageOrder?.of > 1 ? `${a.usageOrder.rank}순위` : null);
/**
 * 5시간 한도가 있는데 초기화된 뒤 새 값을 아직 모르면 알린다. T3 규격은 값 없는 창을 받지 않아 줄이 사라지기 때문이다.
 * 5시간과 주간은 함께 관측된다. 주간만 나중에 관측됐다면 5시간 한도가 없어진 계정이므로 적지 않는다.
 */
function sessionNote(a) {
  const w = a.windows.find((x) => x.kind === 'five_hour'), weekly = a.windows.find((x) => x.kind === 'weekly');
  if (!w || !['pending', 'expired'].includes(w.state)) return null;
  if (weekly?.observedAt && Date.parse(weekly.observedAt) - Date.parse(w.observedAt) >= MIN) return null;
  return w.state === 'pending' ? '5시간 갱신 대기' : '5시간 최근 값 없음';
}
/** 메모가 이름이면 어느 공급자의 계정인지 뒤에 적는다. 자동 번호에는 공급자 이름이 이미 있다. */
export const kindText = (a) => (a.name === a.label ? null : a.providerLabel);
/** 잔여율 막대. 조금이라도 남았으면 비우지 않고, 조금이라도 썼으면 가득 채우지 않는다. */
export function textBar(remaining) {
  const n = remaining <= 0 ? 0 : remaining >= 100 ? 10 : Math.min(9, Math.max(1, Math.round(remaining / 10)));
  return '▰'.repeat(n) + '▱'.repeat(10 - n);
}

const money = (usd) => {
  const abs = Math.abs(usd), sign = usd < 0 ? '-' : '';
  if (usd !== 0 && abs < 0.0001) return `${sign}$0.0001 미만`;
  return sign + abs.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: abs < 1 ? 4 : 2 });
};
const utcDay = (iso) => `${Number(iso.slice(5, 7))}/${Number(iso.slice(8, 10))}`;
const localDay = (iso) => { const t = new Date(iso); return `${t.getMonth() + 1}/${t.getDate()}`; };
/** 대시보드의 monthCost와 같은 규칙이다. 오늘 비용이 아직 없으면 전일까지의 누계를 쓰고, 모르면 0으로 적지 않는다. */
function monthText(usage) {
  const m = usage?.month;
  if (m?.costThrough) return `이번 달 ${money(m.reportedUsd)} (${utcDay(m.costThrough)}까지)`;
  return Number.isFinite(m?.usd) ? `이번 달 ${money(m.usd)}${m.partial ? ' (일부 누락)' : ''}` : '이번 달 비용 확인 불가';
}
/**
 * 종량제 API 키. T3 Code는 창마다 "% left"를 붙이므로 금액은 계정 이름에만 적을 수 있다.
 * API 비용 권한이 있는 OpenAI API만 적는다. 이름만 있는 줄은 만들지 않으며 Paseo 플러그인도 같은 규칙이다. 구독이 먼저 보이도록 맨 뒤에 둔다.
 */
function apiKeyRows(accounts) {
  return accounts.filter((a) => a.type === 'api_key' && 'apiUsage' in a).map((a) => {
    const balance = a.apiBalance;
    const parts = [a.name, kindText(a), monthText(a.apiUsage),
      balance ? `조직 잔액 ${money(balance.usd)} (${localDay(balance.recordedAt)} 입력)` : null];
    return { id: a.id, label: `🔑 ${parts.filter(Boolean).join(' · ')}`, windows: [] };
  });
}

/**
 * T3 Code HTTP quota source v1.
 * usedPercent가 필수라 "모름"을 표현할 수 없다. 값이 없는 창은 빼고, 오래된 창은 라벨에 관측 시점을 적는다.
 */
export function toT3(accounts, now) {
  return {
    version: 1,
    // 먼저 쓰는 계정이 위로 온다. 정렬은 안정적이라 같은 순위 안에서는 원래 순서를 지킨다.
    accounts: [...accounts.filter((a) => a.type === 'subscription').sort((x, y) => x.provider.localeCompare(y.provider) || (x.usageOrder?.rank ?? 0) - (y.usageOrder?.rank ?? 0)).map((a) => {
      const windows = a.windows.filter((w) => w.usedPercent !== null).map((w) => ({
        id: w.id,
        kind: T3_KIND.get(w.kind) ?? 'other',
        label: [textBar(w.remainingPercent), w.label, ...(w.state === 'stale' ? [`· ${agoText(w.observedAt, now)} 관측`] : []), levelMark(w)].join(' '),
        usedPercent: w.usedPercent,
        ...(w.resetsAt ? { resetsAt: w.resetsAt } : {}),
      }));
      const name = [a.name, kindText(a), a.planLabel, orderText(a), blockedText(a), sessionNote(a)].filter(Boolean).join(' · ');
      return { id: a.id, label: `${[PROVIDER_MARK[a.provider], name].filter(Boolean).join(' ')}${windows.length ? '' : ' (현재 값 없음)'}`, windows };
    }), ...apiKeyRows(accounts)],
  };
}
