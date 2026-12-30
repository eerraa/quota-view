import assert from 'node:assert/strict';
import { saveNote } from '../../src/account-notes.mjs';
import { withDashboard } from './dashboard.mjs';

export function run(out) {
  return withDashboard(out, 'usage', check);
}

async function check({ cdp, until, js, text, reload, names, press, select, even, shot, scheme, widths, problems }, { allow, dataDir, put, sub, full }) {
  await until(`document.querySelectorAll('#rows .row').length===6`, '목록');
  const order = () => js(`[...document.querySelectorAll('.group')].map(g=>[...g.querySelectorAll('.order-head,.row')].map(n=>n.dataset.rank?'#'+n.dataset.rank:n.dataset.id).join(' '))`);
  assert.deepEqual(await order(), ['#1 claude-01 #2 claude-02 claude-03 claude-04', '#1 codex-01 #2 codex-02']);
  assert.deepEqual(await js(`[...document.querySelectorAll('.order-head')].map(n=>n.textContent)`), ['1순위지금 차례', '2순위', '1순위지금 차례', '2순위']); assert.equal(await js(`document.querySelectorAll('.order-head.current .turn').length`), 2);
  assert.ok(await js(`document.querySelector('#now').hidden && !document.querySelector('#now').textContent`), '순위와 차례는 목록에만 있다'); assert.doesNotMatch(await text('#rows'), /사용 중|사용$|우선|priority/i, '권한이 없으면 최근 사용을 알리지 않는다');
  allow({ activity: 'all' }); await reload('최근 사용', `document.querySelectorAll('.tag.using').length===3`);
  assert.match(await text('#now'), /^사용 중Claude 01Claude 02Codex 01$/); assert.match(await text('[data-id="claude-04"]'), /1시간 전 사용/);
  console.log('통과  순위 묶음, 지금 차례, 권한이 있을 때만 사용 중 표시');
  const hits = () => js(`performance.getEntriesByType('resource').filter(e=>e.name.endsWith('/details')&&e.responseStatus===200).length`), rest = (ms) => new Promise((r) => { setTimeout(r, ms); });
  await js(`document.hasFocus=()=>true;document.querySelector('#rows .row').dataset.kept='1'`); let before = await hits(); await rest(6500);
  assert.ok(await hits() > before, '활성 창은 5초마다 읽는다'); assert.equal(await js(`document.querySelectorAll('[data-kept]').length`), 1, '내용이 같으면 다시 그리지 않는다');
  await js(`document.hasFocus=()=>false`); await rest(300); before = await hits(); await rest(6500); assert.equal(await hits(), before, '뒤에 있는 창은 천천히 읽는다');
  await js(`window.dispatchEvent(new Event('focus'))`); await rest(500); assert.equal(await hits(), before + 1, '창으로 돌아오면 바로 읽는다'); await js(`delete document.hasFocus`);
  console.log('통과  활성 창과 뒤에 있는 창의 갱신 간격, 같은 내용이면 화면 유지');
  saveNote(dataDir, 'claude-02', '회사 공용'); await reload('권한 없는 메모', `!document.getElementById('refresh').disabled`); assert.doesNotMatch(await text('#app'), /회사 공용/);
  allow({ activity: 'all', showNotes: true }); await reload('메모', `document.querySelector('[data-id="claude-02"] .name').textContent==='회사 공용'`); assert.match(await text('#now'), /^사용 중Claude 01회사 공용ClaudeCodex 01$/, '메모가 있으면 번호 대신 메모가 이름이다');
  saveNote(dataDir, 'claude-04', '회사 공용'); await reload('겹치는 메모', `document.querySelector('[data-id="claude-02"] .name').textContent==='02 · 회사 공용'`); assert.equal(await text('[data-id="claude-04"] .name'), '04 · 회사 공용'); saveNote(dataDir, 'claude-04', '');
  const counts = () => js(`Object.fromEntries([...document.querySelectorAll('#status button')].map(b=>[b.dataset.key,Number(b.querySelector('b').textContent)]))`);
  assert.deepEqual(await counts(), { '': 6, available: 5, low: 1, blocked: 1 }, '0개인 상태 버튼은 없다');
  await press('low'); assert.deepEqual(await names(), ['Claude 03']); await js(`document.querySelector('#status button[data-key="low"]').focus()`);
  await reload('필터 유지', `document.querySelector('#status [aria-pressed="true"]').dataset.key==='low'`); assert.deepEqual(await names(), ['Claude 03']);
  await press('blocked'); assert.deepEqual(await names(), ['Claude 04']); assert.match(await text('#rows .row'), /한도 소진/); await press('');
  await select('f-sort', 'weekly'); assert.deepEqual(await order(), ['#1 claude-01 #2 claude-02 claude-03 claude-04', '#1 codex-01 #2 codex-02'], '정렬해도 순위는 섞이지 않는다'); await select('f-sort', 'plan');
  console.log('통과  메모 권한, 상태 필터와 개수, 갱신 뒤 필터 유지, 순위 안 정렬');
  await shot('usage', true); await scheme('dark'); await shot('usage-dark', true);
  saveNote(dataDir, 'claude-03', 'someone.with.a.long.address@example.com'); await reload('긴 메모', `/^someone/.test(document.querySelector('[data-id="claude-03"] .name').textContent)`); await widths('usage');
  saveNote(dataDir, 'claude-03', ''); await reload('메모 지움', `document.querySelector('[data-id="claude-03"] .name').textContent==='Claude 03'`); await scheme('light');
  // 앞 순위가 모두 막히면 다음 순위가 차례다. 값이 오래됐거나 없는 계정도 구분한다.
  put([sub('claude', 1, 'max_20x', 3, [['five_hour', 100, 1], ['weekly', 40, 39]]), sub('claude', 2, 'pro', 2, [['five_hour', 12, 2.5, 95], ['weekly', 67, 113, 95]]), sub('claude', 3, 'pro', 2, [], { signIn: true }), sub('claude', 4, 'pro', 2, []), { ...sub('codex', 5, 'pro', 3, [['weekly', 25, 156, 95]]), idle: true, usedAt: full[4].usedAt }]);
  await new Promise((r) => { setTimeout(r, 1100); }); // 서버는 파일을 1초에 한 번 읽는다.
  await reload('순위 넘어감', `/모두 사용 불가/.test(document.getElementById('rows').textContent)`);
  assert.match(await text('.order-head[data-rank="2"]'), /지금 차례/); assert.match(await text('#now'), /^사용 중Codex 01$/); assert.match(await text('#rows'), /오래된 값.*88%.*재로그인 필요.*확인 불가.*데이터 없음.*확인 불가/);
  assert.equal(await js(`document.querySelectorAll('.group[data-provider="codex"] .order-head').length`), 0, '순서가 하나면 순위를 적지 않는다');
  assert.match(await text('[data-id="codex-01"]'), /1시간 전 확인/); assert.doesNotMatch(await text('[data-id="codex-01"]'), /오래된 값/, '요청이 없던 계정은 2시간까지 정상이고 언제 값인지 적는다');
  // 제한 해제 시각, 메모, 사용 시각, 오래된 값, 모델별 한도가 섞여도 줄 높이는 같다.
  await even('여러 상태'); await shot('usage-blocked', true); await widths(null);
  // 절전에서 깨어나 초기화 시각이 여러 시간 지났으면, 새 값을 받지 못해도 지난 잔여율을 치운다.
  await cdp('Network.enable'); await cdp('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await js(`const real=Date.now;Date.now=()=>real()+6*3600000;window.dispatchEvent(new Event('focus'))`);
  await until(`!/88%/.test(document.querySelector('[data-id="claude-02"]').textContent) && /초기화됨/.test(document.querySelector('[data-id="claude-02"]').textContent)`, '지난 값 치움');
  await until(`document.querySelector('.banner.crit:not([hidden])')`, '연결 끊김 안내');
  await cdp('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  problems.splice(0, problems.length, ...problems.filter((p) => !/ERR_INTERNET_DISCONNECTED/.test(p)));
  // 로그아웃은 두 번 눌러야 하고, 화면에 남는 값이 없어야 한다. 그 전에 보낸 요청이 늦게 와도 다시 열리지 않는다.
  await reload('다시 연결', `document.getElementById('banner').hidden`);
  await js(`document.getElementById('logout').click()`); assert.match(await text('#logout'), /한 번 더/); assert.equal(await js(`document.getElementById('app').hidden`), false);
  await js(`window.realFetch=fetch;window.fetch=(u,o)=>String(u).endsWith('/details')?realFetch(u,o).then(r=>new Promise(ok=>{window.release=()=>ok(r)})):realFetch(u,o);
    document.getElementById('refresh').click()`);
  await until(`!!window.release`, '붙잡은 응답'); await js(`document.getElementById('logout').click()`);
  await until(`!document.getElementById('login').hidden && document.getElementById('app').hidden`, '로그아웃');
  assert.equal(await js(`['rows','status','now','api-rows','api-rest','api-count','api-total','viewer','updated','banner','f-provider'].map(id=>document.getElementById(id).textContent).join('')`), '');
  await js(`release()`); await rest(300);
  assert.ok(await js(`document.getElementById('app').hidden && !document.querySelector('#rows *')`), '나간 뒤 도착한 응답은 버린다');
  assert.deepEqual(problems, []); console.log('통과  순위 전환, 오래된 값과 재로그인 구분, 화면 폭, 콘솔 오류 없음');
}
