import { kindOf, recentView } from './routes.js';

// 모든 값은 textContent로만 넣는다. HTML 문자열은 만들지 않는다.
const $ = (id) => document.getElementById(id);
const el = (tag, cls, ...kids) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  n.append(...kids.filter((k) => k !== null && k !== undefined));
  return n;
};
const withRole = (n, role) => { n.setAttribute('role', role); return n; };
const titled = (n, text) => { n.title = text; return n; };
// 지금 쓰는 창은 자주, 다른 창 뒤나 옆에 있으면 천천히 읽는다. 완전히 가려진 탭은 읽지 않고 돌아올 때 바로 읽는다.
const refreshMs = () => (document.hasFocus() ? 5_000 : 30_000);
const RESET_WAIT_MS = 5_000;
const LOW = 20, OUT = 5; // 남은 비율(%)의 경고 기준. T3 표시와 같다.

const STATUS = {
  available: { label: '사용 가능', dot: 'good', group: 'available', rank: 0 },
  unverified: { label: '오래된 값', dot: 'idle', group: 'unsure', rank: 1 },
  limited: { label: '일시 제한', dot: 'crit', tone: 'crit', group: 'blocked', rank: 2 },
  exhausted: { label: '한도 소진', dot: 'crit', tone: 'crit', group: 'blocked', rank: 3 },
  auth_error: { label: '재로그인 필요', dot: 'crit', tone: 'crit', group: 'blocked', rank: 4 },
  unknown: { label: '데이터 없음', dot: 'hollow', group: 'unsure', rank: 5 },
};
const statusOf = (a) => STATUS[a.availability.status] ?? STATUS.unknown;
// 방금 초기화되어 새 값만 기다리는 계정은 오래 방치된 계정과 구분한다.
const statusLabel = (a) => (a.availability.status === 'unverified' && a.windows.some((w) => w.state === 'pending')
  && !a.windows.some((w) => w.state === 'stale' || w.state === 'expired') ? '갱신 대기' : statusOf(a).label);
const isShared = (w) => !w.kind.startsWith('model_') && w.kind !== 'other';
const isLow = (a) => a.availability.status === 'available' && a.windows.some((w) => isShared(w) && w.remainingPercent !== null && w.remainingPercent <= LOW);
// 상태 버튼. '잔여 적음'은 사용 가능한 계정 가운데 일부다.
const FILTERS = [
  ['', '전체', null, () => true],
  ['available', '사용 가능', 'good', (a) => statusOf(a).group === 'available'],
  ['low', '잔여 적음', 'warn', isLow],
  ['blocked', '사용 불가', 'crit', (a) => statusOf(a).group === 'blocked'],
  ['unsure', '최근 값 없음', 'idle', (a) => statusOf(a).group === 'unsure'],
];

let data = null;
let filter = '';
let skew = 0; // 서버 시각 - 브라우저 시각
let offline = false;
let loading = false, again = false;
let session = 0; // 로그인하거나 나갈 때마다 바뀐다. 이전 로그인에서 보낸 요청의 응답은 버린다.
let drawn = '', drawnRoutes = ''; // 경로만 바뀔 때 구독 표와 필터는 그대로 둔다.
let lastLoad = 0;
const now = () => Date.now() + skew;

function ago(iso) {
  const m = Math.max(0, Math.floor((now() - Date.parse(iso)) / 60_000));
  if (m < 1) return '방금 전';
  if (m < 60) return `${m}분 전`;
  if (m < 2880) return `${Math.floor(m / 60)}시간 전`;
  return `${Math.floor(m / 1440)}일 전`;
}
/** 초 단위는 화면을 계속 흔들기만 하므로 분까지만 적는다. */
function left(ms) {
  const m = Math.max(0, Math.ceil(ms / 60_000));
  const d = Math.floor(m / 1440), h = Math.floor(m / 60) % 24;
  if (d) return h ? `${d}일 ${h}시간` : `${d}일`;
  if (h) return m % 60 ? `${h}시간 ${m % 60}분` : `${h}시간`;
  return m > 1 ? `${m}분` : '1분 이내';
}
const DAY = 86_400_000;
function clockText(iso) {
  const t = new Date(iso), base = new Date(now());
  const time = t.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false });
  const days = Math.round((new Date(t).setHours(0, 0, 0, 0) - base.setHours(0, 0, 0, 0)) / DAY);
  if (days === 0) return time;
  if (days === 1) return `내일 ${time}`;
  const week = t.toLocaleDateString('ko-KR', { weekday: 'short' });
  // 일주일 안이면 요일만으로 헷갈리지 않는다.
  return days > 1 && days < 7 ? `${week} ${time}` : `${t.getMonth() + 1}/${t.getDate()} (${week}) ${time}`;
}
/** 1초마다 확인하는 글자. 바뀔 때만 고쳐 쓴다. */
function live(cls, fn) {
  const n = el('span', cls);
  n.tick = () => { const t = fn(); if (n.textContent !== t) n.textContent = t; };
  n.dataset.live = '';
  n.tick();
  return n;
}

const percentText = (r) => (r > 0 && r < 1 ? '1% 미만' : `${Math.floor(r)}%`);
const levelOf = (w) => (w.state === 'stale' ? 'old' : w.remainingPercent <= OUT ? 'out' : w.remainingPercent <= LOW ? 'low' : '');
function meter(w) {
  const r = w.remainingPercent, bar = el('i');
  bar.style.width = `${r}%`;
  const m = withRole(el('div', `meter ${levelOf(w)}${r === 0 ? ' zero' : ''}`, bar), 'meter');
  for (const [k, v] of [['valuemin', 0], ['valuemax', 100], ['valuenow', r], ['label', `${w.label} 잔여`]]) m.setAttribute(`aria-${k}`, String(v));
  return m;
}
/** 응답을 받은 뒤 초기화 시각이 지났으면 이전 잔여율을 보여주지 않는다. */
const stateOf = (w) => (!w ? 'missing' : w.remainingPercent !== null && w.resetsAt && Date.parse(w.resetsAt) <= now() ? 'pending' : w.state);
const hasValue = (w) => ['fresh', 'stale'].includes(stateOf(w));
/** 남은 시간과 시각. 자리가 모자라면 뒤에 있는 시각부터 숨고, 전체는 title에 있다. */
const resetParts = (w) => {
  const full = `${new Date(w.resetsAt).toLocaleString('ko-KR')} 초기화`;
  return [titled(el('span', 'reset', el('span', 'sr', '초기화까지 '), live('', () => `↻ ${left(Date.parse(w.resetsAt) - now())}`)), full),
    titled(el('span', 'reset clock', clockText(w.resetsAt)), full)];
};

/** 어떤 상태든 높이가 같다. 덧붙일 것은 줄을 더하지 않고 정해진 줄 안에 넣는다. */
function windowCell(w, label, known, extras = []) {
  const state = stateOf(w), line = el('div', 'line'), box = el('div', '', el('span', 'cell-label', label), line);
  if (hasValue(w)) {
    line.append(el('span', `pct ${levelOf(w)}`, percentText(w.remainingPercent)));
    box.append(meter(w));
  } else if (state === 'missing' && known) line.append(titled(el('span', 'none', el('span', 'sr', '제공하지 않음'), withHidden('–')), '이 구독이 제공하지 않는 한도입니다'));
  else line.append(el('span', 'none', state === 'missing' ? '확인 불가' : state === 'pending' ? '갱신 대기' : '만료된 값'));
  if (extras.length) line.append(extraLimit(extras));
  if (hasValue(w)) line.append(...(w.resetsAt ? resetParts(w)
    // 창은 첫 요청 때 시작하므로 사용 전에는 초기화 시각이 없다.
    : w.usedPercent === 0 ? [el('span', 'reset', '사용 전')] : []));
  else if (w?.resetsAt) line.append(el('span', 'reset', `${clockText(w.resetsAt)} 초기화됨`));
  return box;
}
function withHidden(text) { const n = el('span', '', text); n.setAttribute('aria-hidden', 'true'); return n; }

/** 모델별 한도처럼 공통 창이 아닌 것. 주간 잔여율 옆에 가장 적게 남은 하나만 적고 나머지는 개수와 title로 알린다. */
function extraLimit(list) {
  const value = (w) => (hasValue(w) ? percentText(w.remainingPercent) : stateOf(w) === 'missing' ? '–' : '갱신 대기');
  const name = (w) => { const model = /\((.+)\)$/.exec(w.label)?.[1]; return !model ? w.label : w.kind === 'model_five_hour' ? `${model} 5시간` : model; };
  const [first, ...rest] = list.toSorted((a, b) => hasValue(b) - hasValue(a) || a.remainingPercent - b.remainingPercent);
  return titled(el('span', 'extra', name(first), el('b', hasValue(first) ? levelOf(first) : '', value(first)), rest.length ? `외 ${rest.length}개` : null),
    list.map((w) => `${w.label} 잔여 ${value(w)}${hasValue(w) && w.resetsAt ? `, ${clockText(w.resetsAt)} 초기화` : ''}`).join('\n'));
}

const isUsing = (a) => a.inUse === true;
/** 이 토큰에 자기 API 키의 요청만 보이는지. 남의 사용은 모르므로 문구에도 '내'를 붙인다. */
const isOwn = () => data.activity?.scope === 'own';
const usedText = (a) => `${isOwn() ? '내가 ' : ''}${ago(a.lastUsedAt)} 사용`;
const usingTag = () => titled(el('span', 'tag using', isOwn() ? '내가 사용 중' : '사용 중'),
  isOwn() ? '방금 내 API 키로 이 계정에 보낸 요청이 있습니다' : '방금 이 계정으로 보낸 요청이 있습니다. 모든 기기의 요청을 합친 것입니다');

/** 메모이거나 자동 번호. 길면 줄여 적고 전체는 title에 남긴다. */
const nameNode = (a) => titled(el('span', 'name', a.name), a.name);
/** 이름 아래의 둘째 줄. 왼쪽은 요금제나 유형, 오른쪽 끝은 사용 현황이다. 내용이 없어도 자리를 남겨 줄 높이가 같다. */
function detail(a, tags, status = null) {
  const right = status ?? (isUsing(a) ? usingTag() : a.lastUsedAt ? live('sub', () => usedText(a)) : null);
  right?.classList.add('end');
  return el('div', 'detail', ...tags, right);
}

function row(a) {
  const s = statusOf(a), ok = a.availability.status === 'available';
  const dot = el('span', `dot ${isLow(a) ? 'warn' : s.dot}`);
  const label = isLow(a) ? '사용 가능, 잔여 적음' : statusLabel(a);
  // 쓰지 않는 계정은 2시간마다 조회하고, 값이 오래될 수도 있다. 언제 값인지 첫 줄 끝에 적는다.
  const oldest = Math.min(...a.windows.filter(hasValue).map((w) => Date.parse(w.observedAt)));
  const age = now() - oldest > data.thresholds.freshMinutes * 60_000 ? live('sub', () => `${ago(new Date(oldest).toISOString())} 확인`) : null;
  // 정상은 점으로 충분하다. 예외만 글자로 알린다.
  const tags = [el('span', 'tag plan', a.planLabel), ok ? el('span', 'sr', label) : el('span', `tag ${s.tone ?? ''}`, label)];
  const until = a.availability.status === 'limited' && a.availability.until ? Date.parse(a.availability.until) : null;
  const name = el('div', 'account', titled(dot, label), el('div', 'title', nameNode(a), age),
    detail(a, tags, until && live('sub', () => (until > now() ? `${left(until - now())} 후 해제 예정` : '해제 확인 중'))));
  if (a.lastObservedAt) name.title = `${new Date(a.lastObservedAt).toLocaleString('ko-KR')} 확인`;
  const pick = (id) => a.windows.find((w) => w.id === id);
  // 값을 받은 적이 있는 계정의 빈 창은 없는 한도이고, 그렇지 않으면 모르는 것이다.
  const known = a.lastObservedAt !== null && a.availability.status !== 'auth_error';
  const extras = a.windows.filter((w) => w.id !== 'five_hour' && w.id !== 'weekly');
  const r = withRole(el('div', 'row', ...[name, windowCell(pick('five_hour'), '5시간', known), windowCell(pick('weekly'), '주간', known, extras)].map((c) => withRole(c, 'cell'))), 'row');
  r.dataset.id = a.id;
  return r;
}

const inactiveOf = (id) => data.disabledSubscriptions.accounts.filter((a) => a.provider === id);
const openInactive = new Set(); // 펼쳐 둔 공급자. 자동 갱신 뒤에도 유지한다.
const subscriptions = () => data.accounts.filter((a) => a.type === 'subscription');
/** 활성 계정이 없는 공급자도 비활성 구독이 있으면 묶음을 만든다. */
function providerList() {
  const list = data.providers.filter((p) => p.subscriptions);
  for (const a of data.disabledSubscriptions.accounts) {
    if (!list.some((p) => p.id === a.provider)) list.push({ id: a.provider, label: a.providerLabel, subscriptions: 0, apiKeys: 0, counts: {} });
  }
  return list.sort((x, y) => x.id.localeCompare(y.id));
}

/** 공급자 묶음 맨 아래의 비활성 구독. 잔여량을 수집하지 않으므로 이름과 요금제만 있다. */
function inactiveRow(id, accounts) {
  const box = el('details', 'inactive', el('summary', '', `비활성 ${accounts.length}개`),
    el('ul', '', ...accounts.map((a) => el('li', '', el('span', '', a.name), el('span', 'tag plan', a.planLabel)))));
  box.open = openInactive.has(id);
  box.addEventListener('toggle', () => { if (box.isConnected) openInactive[box.open ? 'add' : 'delete'](id); });
  return withRole(el('div', 'inactive-row', withRole(el('div', '', box), 'cell')), 'row');
}

/** CPA가 쓰는 순서대로 나눈 묶음. 숫자가 작은 순위를 먼저 쓴다. */
function orderHead(rank, all) {
  const current = all.some((a) => a.usageOrder.current);
  const blocked = all.every((a) => statusOf(a).group === 'blocked');
  // 지금 차례는 글자 대신 순위 옆의 점으로 알린다.
  const state = current ? titled(el('span', 'turn', el('span', 'sr', '지금 차례')), '지금 차례. 쓸 수 있는 계정이 있는 가장 앞 순위입니다') : blocked ? el('span', 'tag crit', '모두 사용 불가') : null; // 뒤 순위라는 것은 번호로 안다.
  const cell = withRole(el('div', '', el('b', '', `${rank}순위`), state), 'rowheader');
  const r = withRole(el('div', `order-head${current ? ' current' : ''}`, cell), 'row');
  r.dataset.rank = rank;
  return r;
}

/** 공급자 한 곳의 계정 묶음. 머리글이 요약을 겸한다. */
function providerGroup(p, accounts, inactive) {
  const head = withRole(el('div', 'group-head',
    withRole(el('h2', '', el('span', 'mark'), p.label,
      // 꺼 둔 구독은 막힌 것이 아니므로 세지 않는다. 개수는 묶음 아래의 '비활성'에 있다.
      p.subscriptions ? el('span', 'muted', `${p.counts.available ?? 0} / ${p.subscriptions} 사용 가능`) : null), 'rowheader'),
    withRole(el('span', '', '5시간 남음'), 'columnheader'), withRole(el('span', '', '주간 남음'), 'columnheader')), 'row');
  const g = withRole(el('div', 'group', head), 'rowgroup');
  if (accounts.some((a) => a.usageOrder?.of > 1)) {
    const mine = subscriptions().filter((a) => a.provider === p.id);
    for (const rank of [...new Set(accounts.map((a) => a.usageOrder?.rank ?? Infinity))].sort((x, y) => x - y)) {
      const of = (list) => list.filter((a) => (a.usageOrder?.rank ?? Infinity) === rank);
      if (rank !== Infinity) g.append(orderHead(rank, of(mine)));
      g.append(...of(accounts).map(row));
    }
  } else g.append(...accounts.map(row));
  if (inactive.length) g.append(inactiveRow(p.id, inactive));
  g.setAttribute('aria-label', p.label);
  g.dataset.provider = p.id;
  return g;
}

const remaining = (a, id) => a.windows.find((w) => w.id === id)?.remainingPercent ?? -1;
const freshRank = (a, id) => (a.windows.find((w) => w.id === id)?.state === 'fresh' ? 0 : 1);
const nextReset = (a) => Math.min(Infinity, ...a.windows.map((w) => Date.parse(w.resetsAt ?? '')).filter((t) => t > now()));
// Infinity - Infinity는 NaN이라 비교 함수로 쓸 수 없다.
const cmp = (x, y) => (x < y ? -1 : x > y ? 1 : 0);
// 쓸 수 없는 계정은 잔여율이 높아도 뒤로 보내고, 최신 값을 오래된 값보다 앞에 둔다.
const blockedRank = (a) => (statusOf(a).group === 'blocked' ? 1 : 0);
const byRemaining = (id) => (a, b) => blockedRank(a) - blockedRank(b) || freshRank(a, id) - freshRank(b, id) || remaining(b, id) - remaining(a, id);
const SORT = {
  status: (a, b) => statusOf(a).rank - statusOf(b).rank || byRemaining('five_hour')(a, b),
  plan: () => 0, // 서버가 요금제 높은 순으로 준다.
  five_hour: byRemaining('five_hour'),
  weekly: byRemaining('weekly'),
  reset: (a, b) => cmp(nextReset(a), nextReset(b)),
  observed: (a, b) => cmp(b.lastObservedAt ?? '', a.lastObservedAt ?? ''),
};

const routeView = recentView($('now'));

/** 지금 무엇을 쓰는지 맨 위에 적는다. 경로를 모르면 쓰는 계정만 적고, 쓰는 것이 없으면 비운다. 순위와 차례는 아래 목록에만 있다. */
function renderNow() {
  renderOwnNotice();
  if (routeView.show(data.recentRoutes, data.accounts, isOwn())) return;
  const using = subscriptions().filter(isUsing).map((a) => {
    const n = el('span', 'who', el('span', 'mark'), el('b', '', a.name), kindOf(a) ? el('span', 'sr', kindOf(a)) : null);
    n.title = [a.name, kindOf(a)].filter(Boolean).join(' '); n.dataset.provider = a.provider; return n;
  });
  $('now').replaceChildren(...(using.length ? [el('span', 'muted', isOwn() ? '내 사용 중' : '사용 중'), ...using] : []));
  $('now').hidden = !using.length;
}

/** 내 요청을 보여 줄 수 없는 이유. 보는 사람이 고칠 수 없으므로 누구에게 무엇을 전할지 적는다. */
function renderOwnNotice() {
  const { scope, keyFound } = data.activity ?? {}, box = $('own-notice');
  const text = scope !== 'own' || keyFound === true ? ''
    : keyFound === false ? `이 토큰과 이름이 같은 API 키가 없어 내 요청을 표시할 수 없습니다. 관리자에게 이 토큰의 이름(${data.viewer.name})을 알려 주고 API 키 이름을 확인해 달라고 하세요. 잔여량은 그대로 볼 수 있습니다.`
    : '내 요청 기록을 확인하지 못했습니다. 계속되면 관리자에게 알려 주세요. 잔여량은 그대로 볼 수 있습니다.';
  if (box.textContent !== text) box.textContent = text;
  box.hidden = !text;
}

function renderStatus() {
  const provider = $('f-provider').value, list = subscriptions().filter((a) => !provider || a.provider === provider);
  const focused = document.activeElement?.closest?.('#status button')?.dataset.key;
  const buttons = FILTERS.map(([key, label, dot, test]) => {
    const count = list.filter(test).length;
    if (key && !count && filter !== key) return null; // 0개인 상태는 알릴 것이 없다.
    const b = el('button', '', dot ? el('span', `dot ${dot}`) : null, label, el('b', '', String(count)));
    b.type = 'button'; b.dataset.key = key;
    b.setAttribute('aria-pressed', String(filter === key));
    b.addEventListener('click', () => { filter = filter === key ? '' : key; renderList(); });
    return b;
  }).filter(Boolean);
  $('status').replaceChildren(...buttons);
  if (focused !== undefined) (buttons.find((b) => b.dataset.key === focused) ?? buttons[0]).focus({ preventScroll: true });
}

/** 받은 값 가운데 초기화 시각이 지난 창. 마지막으로 그린 뒤 달라졌으면 이전 잔여율이 화면에 남아 있다는 뜻이다. */
let drawnResets = '';
const passedResets = () => data.accounts.flatMap((a) => a.windows.filter((w) => w.remainingPercent !== null && w.resetsAt && Date.parse(w.resetsAt) <= now()).map((w) => `${a.id}/${w.id}`)).join();

function renderList() {
  const provider = $('f-provider').value, test = FILTERS.find(([key]) => key === filter)[3];
  const list = subscriptions().filter((a) => (!provider || a.provider === provider) && test(a))
    .sort(SORT[$('f-sort').value] ?? SORT.plan);
  // 정렬은 같은 공급자, 같은 순위 안에서만 적용한다.
  // 비활성 구독에는 상태 값이 없으므로 상태로 거를 때는 보여주지 않는다.
  const groups = providerList().filter((p) => !provider || p.id === provider)
    .map((p) => [p, list.filter((a) => a.provider === p.id), filter ? [] : inactiveOf(p.id)])
    .filter(([, accounts, inactive]) => accounts.length || inactive.length);
  const focused = document.activeElement?.closest?.('.inactive')?.closest('.group').dataset.provider;
  $('rows').replaceChildren(...groups.map((g) => providerGroup(...g)));
  if (focused) document.querySelector(`.group[data-provider="${CSS.escape(focused)}"] .inactive summary`)?.focus({ preventScroll: true });
  renderStatus(); renderNow();
  drawnResets = passedResets();
  $('rows').hidden = groups.length === 0;
  $('empty').hidden = groups.length > 0 || (!subscriptions().length && !$('api').hidden);
  $('empty').textContent = data.source.status === 'unavailable' ? '표시할 수집 데이터가 없습니다.'
    : data.accounts.length ? '조건에 맞는 계정이 없습니다.' : '이 토큰으로 볼 수 있는 활성 계정이 없습니다.';
}

/** 1달러 미만은 넷째 자리까지 적어 소액이 0달러로 보이지 않게 한다. 정확한 값은 title에 남긴다. */
function money(usd) {
  const abs = Math.abs(usd);
  if (usd !== 0 && abs < .0001) return `${usd < 0 ? '-' : ''}$0.0001 미만`;
  return usd.toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: abs < 1 ? 4 : 2 });
}
const moneyNode = (cls, usd) => titled(el('div', `money ${cls}`, money(usd)), `US$ ${usd}`);
const dayText = (day) => { const [, m, d] = day.split('-'); return `${Number(m)}/${Number(d)}`; };
/** 월 누계와 그 값이 덮는 마지막 날. 오늘 비용이 아직 없으면 전일까지의 확정 누계를 쓴다. */
const monthCost = (u) => (!u ? null : u.month.costThrough ? { usd: u.month.reportedUsd, through: u.month.costThrough }
  : u.month.usd !== null ? { usd: u.month.usd, through: null } : null);

/** 메모가 이름이면 유형을 둘째 줄에 적는다. 사용 현황은 구독과 같은 자리에 둔다. 메모와 사용 현황을 볼 권한이 모두 없으면 둘째 줄도 없다. */
function apiName(a, age = null) {
  const mark = el('span', 'mark'); mark.dataset.provider = a.provider;
  return [el('div', 'title', mark, nameNode(a), age), 'note' in a || 'lastUsedAt' in a ? detail(a, [kindOf(a) ? el('span', 'sub', kindOf(a)) : null]) : null];
}
/** 비용을 조회할 수 있는 OpenAI API 한 줄. */
function costRow(a) {
  const u = a.apiUsage, balance = a.apiBalance;
  const cells = [el('div', '', ...apiName(a, u ? live('sub', () => `${ago(u.observedAt)} 조회`) : null))];
  const balanceNode = balance ? el('div', 'sub balance', `조직 잔액 ${money(balance.usd)} (${clockDate(balance.recordedAt)} 입력)`) : null;
  if (!u) cells.push(el('div', 'wide', '최근 사용량을 확인하지 못했습니다.', balanceNode));
  else {
    const month = monthCost(u), num = (n, unit) => (n === null ? '미확인' : n.toLocaleString('ko-KR') + unit);
    cells.push(el('div', 'c-month', el('span', 'cell-label', '이번 달 비용'), month ? moneyNode('', month.usd) : el('div', 'money none', '확인 불가'),
      month?.through ? el('div', 'sub', `${dayText(month.through)}까지 집계`) : u.month.partial ? titled(el('div', 'sub', '일부 누락'), '키에 배정되지 않았거나 빠진 내역이 있습니다') : null, balanceNode));
    cells.push(el('div', 'c-today', el('span', 'cell-label', '오늘 비용'), u.today.usd !== null ? moneyNode('day', u.today.usd)
      : el('div', 'money none', u.month.costThrough ? '집계 전' : '확인 불가'), u.today.usd !== null && u.today.partial ? el('div', 'sub', '일부 누락') : null));
    cells.push(el('div', 'c-images', el('span', 'cell-label', '이미지'), el('dl', 'images', ...[['이번 달', u.month], ['오늘', u.today]].map(([label, p]) =>
      el('div', '', el('dt', '', label), el('dd', '', num(p.images, '장')), el('dd', '', `요청 ${num(p.requests, '회')}`))))));
  }
  return withRole(el('div', 'api-row', ...cells.map((c) => withRole(c, 'cell'))), 'row');
}
const clockDate = (iso) => { const t = new Date(iso); return `${t.getMonth() + 1}/${t.getDate()}`; };

/** 종량제 API 키. 구독 한도와 단위가 달라 따로 둔다. */
function renderApi() {
  const keys = data.accounts.filter((a) => a.type === 'api_key');
  $('api').hidden = !keys.length;
  $('api-count').textContent = keys.length ? `${keys.length}개` : '';
  const paid = keys.filter((a) => 'apiUsage' in a), rest = keys.filter((a) => !('apiUsage' in a));
  const costs = paid.map((a) => monthCost(a.apiUsage));
  // 하나라도 모르거나 기준일이 다르면 합계를 만들지 않는다.
  const whole = costs.length > 1 && costs.every((c) => c && c.through === costs[0].through);
  const sum = whole ? costs.reduce((n, c) => n + c.usd, 0) : 0;
  const partial = paid.some((a) => a.apiUsage?.month.partial && !a.apiUsage.month.costThrough);
  $('api-total').replaceChildren(...(whole ? [`${paid[0].providerLabel} ${paid.length}개 합계 `, el('b', '', money(Math.round(sum * 1e6) / 1e6)),
    costs[0].through ? ` (${dayText(costs[0].through)}까지)` : '', partial ? ' · 일부 누락' : '']
    : costs.length > 1 ? [costs.every(Boolean) ? '집계 기준일이 달라 합계를 내지 않습니다' : '확인하지 못한 비용이 있어 합계를 내지 않습니다'] : []));
  const head = withRole(el('div', 'api-row api-head', ...['연결', '이번 달 비용', '오늘 비용', '이미지'].map((t) => withRole(el('span', '', t), 'columnheader'))), 'row');
  $('api-rows').replaceChildren(...(paid.length ? [head, ...paid.map(costRow)] : []));
  $('api-rows').hidden = !paid.length;
  // 비용을 조회할 수 없는 연결은 표의 빈칸을 늘리지 않고 이름만 모아 둔다.
  $('api-rest').replaceChildren(...rest.map((a) => el('li', '', ...apiName(a))));
  $('api-rest').hidden = !rest.length;
  $('api-rest-title').hidden = !paid.length || !rest.length;
}

function renderBanner() {
  const s = data?.source.status;
  const text = offline ? `서비스에 연결할 수 없습니다. ${data ? '마지막으로 받은 값입니다.' : '15초마다 다시 연결합니다.'}`
    : s === 'unavailable' ? '수집 데이터를 읽을 수 없습니다. 메인 PC에서 CPA와 수집기가 켜져 있는지 확인하세요.'
    : s === 'stale' ? '수집이 멈춘 것 같습니다. 아래 값은 지금과 다를 수 있습니다.' : '';
  $('banner').textContent = text;
  $('banner').hidden = !text;
  $('banner').classList.toggle('crit', offline || s === 'unavailable');
}
function renderUpdated() {
  if (!data) return;
  const at = data.source.updatedAt;
  $('updated').textContent = at ? `${ago(at)} 확인` : '수집 데이터 없음';
  $('updated').title = at ? `${new Date(at).toLocaleString('ko-KR')} 수집` : '';
}

function render() {
  $('viewer').textContent = data.viewer.name;
  const providers = providerList(), sel = $('f-provider'), keep = sel.value;
  sel.replaceChildren(new Option('모든 공급자', ''), ...providers.map((p) => new Option(p.label, p.id)));
  sel.value = providers.some((p) => p.id === keep) ? keep : '';
  sel.hidden = providers.length < 2;
  document.querySelector('.toolbar').hidden = !providers.length;
  renderApi(); renderList();
}
/** 화면에 보이는 내용만 비교한다. 같으면 다시 그리지 않아야 선택한 글자와 초점이 남는다. */
const shape = ({ recentRoutes, ...b }) => JSON.stringify({ ...b, generatedAt: 0, source: 0, accounts: b.accounts.map((a) => (a.inUse ? { ...a, lastUsedAt: 0 } : a)) });

/** 이전 로그인에서 본 것을 화면과 메모리에 남기지 않는다. */
function showLogin() {
  session++; data = null; offline = false; drawn = drawnRoutes = drawnResets = ''; routeView.clear();
  for (const id of ['rows', 'status', 'now', 'api-rows', 'api-rest', 'api-count', 'api-total', 'viewer', 'updated', 'empty', 'banner', 'own-notice', 'f-provider']) $(id).replaceChildren();
  for (const id of ['now', 'api', 'empty', 'banner', 'own-notice']) $(id).hidden = true;
  $('updated').title = '';
  openInactive.clear(); filter = '';
  $('app').hidden = true; $('login').hidden = false;
  $('token').focus();
}

async function load(manual = false) {
  if (manual) $('refresh').disabled = true;
  if (loading) { again ||= manual; return; }
  loading = true; lastLoad = Date.now();
  const mine = session;
  try {
    const res = await fetch('/quota/api/details', { cache: 'no-store', credentials: 'same-origin', signal: AbortSignal.timeout(15_000) });
    if (mine !== session) return;
    if (res.status === 401) return showLogin();
    const body = await res.json();
    if (mine !== session) return;
    if (!Array.isArray(body.accounts)) throw new Error('unexpected');
    data = body; offline = false;
    skew = Date.parse(body.generatedAt) - Date.now();
    $('login').hidden = true; $('app').hidden = false; $('app').classList.remove('no-data');
    const next = shape(body), nextRoutes = JSON.stringify(body.recentRoutes ?? null);
    if (next !== drawn) { render(); drawn = next; }
    else if (nextRoutes !== drawnRoutes) renderNow();
    drawnRoutes = nextRoutes;
    renderBanner(); renderUpdated();
  } catch {
    if (mine !== session) return;
    offline = true;
    $('login').hidden = true; $('app').hidden = false; $('app').classList.toggle('no-data', !data);
    if (!data) $('updated').textContent = '아직 데이터를 받지 못했습니다';
    renderBanner();
  } finally {
    loading = false;
    if (again) { again = false; load(true); } else $('refresh').disabled = false;
  }
}

$('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = $('token'), err = $('login-error'), btn = e.submitter ?? e.target.querySelector('button');
  err.hidden = true; btn.disabled = true;
  let message = '';
  try {
    const res = await fetch('/quota/session', {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: input.value }),
    });
    if (res.ok) input.value = '';
    else message = (await res.json()).error?.message ?? '로그인하지 못했습니다.';
  } catch { message = '서비스에 연결할 수 없습니다.'; }
  btn.disabled = false;
  if (message) { err.textContent = message; err.hidden = false; input.focus(); } else { session++; load(true); }
});
let sure;
$('logout').addEventListener('click', async () => {
  // 다시 로그인하려면 메인 PC에서 토큰을 복사해야 하므로 한 번 더 묻는다.
  if (!sure) {
    $('logout').textContent = '한 번 더 누르면 로그아웃';
    sure = setTimeout(() => { sure = null; $('logout').textContent = '로그아웃'; }, 4000);
    return;
  }
  clearTimeout(sure); sure = null; $('logout').textContent = '로그아웃';
  try {
    const res = await fetch('/quota/session', { method: 'DELETE', credentials: 'same-origin' });
    if (!res.ok) throw new Error('failed');
    showLogin();
  } catch { $('banner').textContent = '로그아웃하지 못했습니다. 다시 시도하세요.'; $('banner').hidden = false; }
});
$('refresh').addEventListener('click', () => load(true));
for (const id of ['f-provider', 'f-sort']) $(id).addEventListener('change', () => data && renderList());

function tick() {
  if (document.hidden) return;
  if (!data) { if (offline && Date.now() - lastLoad > 15_000) load(); return; }
  for (const n of document.querySelectorAll('[data-live]')) n.tick();
  renderUpdated();
  const since = Date.now() - lastLoad;
  // 초기화된 값은 바로 숨기고, 수집기가 새 값을 받을 시간을 준 뒤 다시 읽는다.
  if (passedResets() !== drawnResets) renderList();
  const waited = data.accounts.some((a) => a.windows.some((w) => w.remainingPercent !== null && w.resetsAt && now() - Date.parse(w.resetsAt) >= RESET_WAIT_MS));
  if (waited && !offline && since > 5_000) load(); else if (since >= refreshMs()) load();
}
setInterval(tick, 1000);
// 절전에서 깨어나면 새 값을 받기 전에 지난 값부터 치운다.
const wake = () => { tick(); if (!document.hidden && data && Date.now() - lastLoad > 5_000) load(); };
document.addEventListener('visibilitychange', wake);
window.addEventListener('focus', wake);

load();
