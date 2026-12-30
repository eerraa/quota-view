// 최근에 끝난 요청만 그린다. 카드의 표시 번호나 묶인 칸은 경로의 식별자가 아니다.
const PITCH = 45, CARD = 37;
// 좁은 화면에서 처음부터 보이는 줄 수. CSS의 .route-list li:nth-child와 같다.
const LINES = 4;
const keyOf = ids => JSON.stringify(ids);
const cmp = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const byCount = (a, b) => b.completed - a.completed || cmp(keyOf(a.ids), keyOf(b.ids));

function column(rows, index, modelY) {
  const groups = new Map();
  for (const row of rows) {
    const id = row.ids[index];
    if (!groups.has(id)) groups.set(id, { ids: [id], label: row.labels[index], kind: index === 2 ? row.kind : '', api: index === 2 && row.api,
      providers: new Set(), completed: 0, weight: 0 });
    const group = groups.get(id);
    group.completed += row.completed;
    group.providers.add(row.provider);
    if (modelY) group.weight += modelY.get(row.ids[1]) * row.completed;
  }
  const all = [...groups.values()].sort(byCount);
  // 먼저 건수로 네 칸의 구성원을 고른 뒤, 보이는 칸끼리 선이 덜 교차하도록 정렬한다.
  const heads = all.length > 4 ? all.slice(0, 3) : all;
  const provider = g => g.providers.size === 1 ? [...g.providers][0] : '';
  heads.sort((a, b) => (modelY ? a.weight / a.completed - b.weight / b.completed :
    cmp(provider(a), provider(b))) || byCount(a, b));
  const cells = heads.map(g => ({ ids: g.ids, label: g.label, kind: g.kind, api: g.api, completed: g.completed, provider: provider(g) }));
  if (all.length > 4) {
    const rest = all.slice(3);
    cells.push({ ids: rest.flatMap(g => g.ids), label: '외 ' + rest.length + '개', more: true, provider: '',
      completed: rest.reduce((n, g) => n + g.completed, 0) });
  }
  return cells.map((cell, i) => ({ ...cell, y: (i - (cells.length - 1) / 2) * PITCH }));
}

/** 이름만으로 알 수 없는 공급자나 API 유형. 자동 번호에는 이미 들어 있으므로 메모가 이름일 때만 있다. */
export const kindOf = a => a.name === a.label ? '' : a.providerLabel;

/** 세 열의 구성원, 순서, 합계와 연결을 결정한다. 화면 크기나 DOM에 의존하지 않는다. 높이는 가장 긴 열에 맞추되 floor보다 줄이지 않는다. */
export function routeLayout(routes, accounts, floor = 0) {
  const visible = new Map(accounts.map(a => [a.id, a]));
  const rows = routes.flatMap(r => {
    const a = visible.get(r.accountId);
    if (!a) return [];
    const ids = [r.runtime, r.model, r.accountId];
    return [{ ids, key: keyOf(ids), labels: [r.runtimeLabel ?? '알 수 없는 실행 환경', r.model ?? '알 수 없는 모델', a.name],
      provider: a.provider, kind: kindOf(a), api: a.type === 'api_key', completed: r.completed, lastAt: r.lastAt }];
  }).sort((a, b) => cmp(a.key, b.key));
  const models = column(rows, 1);
  const members = (col, pick) => new Map(col.flatMap((c, i) => c.ids.map(id => [id, pick(c, i)])));
  const y = members(models, c => c.y);
  const cols = [column(rows, 0, y), models, column(rows, 2, y)];
  const height = rows.length ? Math.max(floor, Math.max(...cols.map(c => c.length)) * PITCH - (PITCH - CARD)) : 0;
  for (const cell of cols.flat()) cell.y += height / 2;
  const positions = cols.map(col => members(col, (_, i) => i));
  const lanes = new Map(), parallels = new Map();
  for (const row of rows) {
    row.hops = positions.map((col, i) => col.get(row.ids[i]));
    row.lanes = [0, 1].map(i => {
      const a = row.hops[i], b = row.hops[i + 1], ends = [i, a, b], key = keyOf([...ends, row.provider]);
      if (!lanes.has(key)) {
        const lane = { key, i, a, b, provider: row.provider, completed: 0 };
        lanes.set(key, lane);
        const pair = keyOf(ends);
        if (!parallels.has(pair)) parallels.set(pair, []);
        parallels.get(pair).push(lane);
      }
      lanes.get(key).completed += row.completed;
      return key;
    });
  }
  // 같은 두 칸을 두 공급자가 함께 쓴 경우 선이 겹쳐 한쪽 색이 사라지지 않게 한다.
  for (const group of parallels.values()) {
    group.sort((a, b) => cmp(a.provider, b.provider)).forEach((l, i) => { l.offset = (i - (group.length - 1) / 2) * 6; });
  }
  return { cols, rows, height, lanes: [...lanes.values()], total: rows.reduce((n, r) => n + r.completed, 0) };
}

const node = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};
const svg = tag => document.createElementNS('http://www.w3.org/2000/svg', tag);
const hide = n => { n.setAttribute('aria-hidden', 'true'); return n; };
const brand = (n, provider) => { n.dataset.provider = provider || 'other'; };

function draw(plane, list, map) {
  list.replaceChildren();
  plane.replaceChildren();
  plane.style.height = map.height + 'px';
  if (!map.rows.length) return null;
  const layer = hide(svg('svg')), paths = new Map(), cards = [[], [], []];
  plane.append(layer);
  const peak = map.lanes.reduce((n, l) => Math.max(n, l.completed), 1);
  for (const l of map.lanes) {
    const line = svg('path');
    line.setAttribute('class', 'route-lane');
    line.setAttribute('stroke-width', String(1.5 + 4.5 * l.completed / peak));
    brand(line, l.provider);
    layer.append(line);
    paths.set(l.key, { line });
  }
  const reset = () => {
    plane.classList.remove('route-hover');
    for (const n of plane.querySelectorAll('.route-on')) n.classList.remove('route-on');
  };
  map.cols.forEach((col, i) => col.forEach((cell, j) => {
    const card = node('div', 'route-card col-' + i + (cell.more ? ' route-more' : ''));
    card.style.setProperty('--route-top', (cell.y - CARD / 2) + 'px');
    if (i && !cell.more) { const mark = node('i', 'route-mark'); brand(mark, cell.provider); card.append(mark); }
    const name = node('span', 'route-name', cell.label);
    // 구독은 색 표시와 이어진 모델로 구분된다. API는 같은 모델을 구독으로 쓴 것과 헷갈리므로 유형을 적는다.
    if (cell.kind && cell.api) name.append(node('small', 'route-kind', ' ' + cell.kind));
    card.title = [cell.label, cell.kind].filter(Boolean).join(' ');
    card.append(name, node('span', 'route-count', String(cell.completed)));
    card.addEventListener('pointerenter', e => {
      if (e.pointerType === 'touch') return;
      reset();
      plane.classList.add('route-hover');
      for (const row of map.rows) if (row.hops[i] === j) {
        row.hops.forEach((j, k) => cards[k][j].classList.add('route-on'));
        row.lanes.forEach(k => paths.get(k).line.classList.add('route-on'));
      }
    });
    card.addEventListener('pointerleave', reset);
    cards[i].push(card); plane.append(card);
  }));
  for (const r of [...map.rows].sort(byCount)) {
    const [runtime, model, account] = r.labels, line = node('span'), mark = node('i', 'route-mark');
    brand(mark, r.provider);
    const last = node('span', 'route-account'); last.append(mark, node('b', '', account));
    line.append(runtime, ' ', hide(node('i', '', '→')), ' ', model, ' ', hide(node('i', '', '→')), ' ', last);
    if (r.kind) line.append(' ', node('span', r.api ? '' : 'sr', r.kind));
    const item = node('li');
    item.append(line, ' ', node('span', 'muted', r.completed + '건'));
    list.append(item);
  }
  // 크기 변경은 곡선의 좌표만 바꾼다. 완료 표시를 다시 재생하지 않는다.
  const geometry = (width, w) => {
    const x = [0, (width - w) / 2, width - w];
    for (const l of map.lanes) {
      const x0 = x[l.i] + w, x1 = x[l.i + 1], m = (x0 + x1) / 2;
      const y0 = map.cols[l.i][l.a].y + l.offset, y1 = map.cols[l.i + 1][l.b].y + l.offset;
      const d = 'M' + x0 + ' ' + y0 + ' C' + m + ' ' + y0 + ' ' + m + ' ' + y1 + ' ' + x1 + ' ' + y1;
      const p = paths.get(l.key);
      p.line.setAttribute('d', d);
      if (p.pulse?.isConnected) p.pulse.setAttribute('d', d);
    }
  };
  // 건수와 배치가 같아도 새 완료는 표시한다. 기존 카드와 낭독 목록은 교체하지 않는다.
  const flash = changed => {
    const keys = new Set();
    for (const r of map.rows) if (changed.has(r.key)) for (const k of r.lanes) keys.add(k);
    for (const l of map.lanes) {
      if (!keys.has(l.key)) continue;
      const path = paths.get(l.key), pulse = path.line.cloneNode(false);
      pulse.setAttribute('class', 'route-pulse');
      pulse.setAttribute('pathLength', '100');
      layer.append(pulse); path.pulse = pulse;
      const anim = pulse.animate([{ strokeDashoffset: 9, opacity: 0 }, { strokeDashoffset: 3, opacity: 1, offset: .08 },
        { strokeDashoffset: -93, opacity: 1, offset: .92 }, { strokeDashoffset: -101, opacity: 0 }],
      { duration: 460, delay: l.i * 460, iterations: 1, easing: 'ease-in-out' });
      anim.finished.then(() => pulse.remove(), () => pulse.remove());
    }
  };
  return { geometry, flash };
}

export function recentView(host) {
  let parts, observer, drawing, signature, times, height = 0, lines = 0, grouped = false, open = false;
  function clear() {
    observer?.disconnect();
    if (parts) host.replaceChildren();
    parts = observer = drawing = signature = times = null;
    height = lines = 0; grouped = open = false;
    host.classList.remove('route-map', 'route-narrow', 'route-all');
  }
  function size() {
    const width = parts.head.getBoundingClientRect().width;
    const narrow = width < 520;
    const w = Math.max(0, Math.min(280, (width - 90) / 3));
    host.classList.toggle('route-narrow', narrow);
    host.classList.toggle('route-all', open);
    host.style.setProperty('--route-w', w + 'px');
    parts.plane.hidden = parts.cols.hidden = parts.list.hidden = !lines;
    // 넓은 화면에서 접혀 있을 때는 그림이 대신하므로 낭독기에만 읽어 준다.
    parts.list.classList.toggle('sr', !narrow && !open);
    parts.toggle.hidden = !(narrow ? lines > LINES : grouped);
    parts.toggle.textContent = open ? '접기' : '경로 ' + lines + '개 모두 보기';
    parts.toggle.setAttribute('aria-expanded', String(open));
    if (!narrow) drawing?.geometry(width, w);
  }
  function mount() {
    host.classList.add('route-map');
    const head = node('div', 'route-head'), title = node('b'), count = node('span', 'muted');
    head.append(title, count);
    const cols = hide(node('div', 'route-heads'));
    for (const name of ['실행 환경', '모델', '계정']) cols.append(node('span', '', name));
    const plane = hide(node('div', 'route-plane')), list = node('ul', 'route-list'), toggle = node('button', 'quiet route-toggle');
    list.setAttribute('aria-label', '최근 1분 완료 경로');
    list.id = 'route-list'; toggle.type = 'button'; toggle.setAttribute('aria-controls', list.id);
    toggle.addEventListener('click', () => { open = !open; size(); });
    host.replaceChildren(head, cols, plane, list, toggle);
    parts = { head, title, cols, count, plane, list, toggle };
    observer = new ResizeObserver(size);
    observer.observe(head);
  }
  function show(recent, accounts, own) {
    if (!recent) { if (parts) clear(); return false; }
    host.hidden = false;
    if (!parts) mount();
    const title = own ? '내 사용 중' : '사용 중';
    if (parts.title.textContent !== title) parts.title.textContent = title;
    // 요청이 들고 날 때마다 아래 표가 움직이지 않도록, 요청이 끊기기 전에는 높이를 줄이지 않는다.
    const map = routeLayout(recent.routes, accounts, height);
    height = map.height;
    const changed = new Set(), current = new Map(map.rows.map(r => [r.key, Date.parse(r.lastAt)]));
    if (times && !matchMedia('(prefers-reduced-motion: reduce)').matches) for (const [key, at] of current) {
      // 기록은 끝난 뒤 조금 늦게 도착한다. 처음 보는 경로는 끝난 시각과 관계없이 새 완료다.
      if (!times.has(key) || at > times.get(key)) changed.add(key);
    }
    times = current;
    const next = JSON.stringify(map.rows.map(({ lastAt, ...visible }) => visible));
    if (signature !== next) {
      signature = next;
      lines = map.rows.length; grouped = map.cols.some(col => col.some(c => c.more));
      parts.count.textContent = lines ? ' 최근 1분 완료 ' + map.total + '건' : ' 최근 1분 안에 끝난 요청이 없습니다';
      drawing = draw(parts.plane, parts.list, map);
      size();
    }
    if (changed.size && !host.classList.contains('route-narrow')) drawing?.flash(changed);
    return true;
  }
  return { show, clear };
}
