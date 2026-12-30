import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { saveNote } from '../../src/account-notes.mjs';
import { withDashboard } from './dashboard.mjs';

export const run = out => withDashboard(out, 'routes', check);

async function check({ cdp, until, js, reload: refresh, select, size, scheme, shot, text, widths, problems },
  { full, keys, others, allow, putRoutes, initialRoute, dataDir }) {
  const map = "document.querySelector('#now.route-map')";
  const includes = v => `${map}?.textContent.includes(${JSON.stringify(v)})`;
  const reload = (what, check) => refresh(what, `!document.querySelector('#refresh').disabled && (${check})`);
  const perms = { showNotes: true, activity: 'all' };
  await until(includes('최근 1분 완료 9건'), '첫 경로');
  // 로그인한 첫 화면부터 실제 재생 횟수를 센다. 변경된 자료는 이후 자동 갱신이 받아야 한다.
  await cdp('Page.addScriptToEvaluateOnNewDocument', { source: `window.routeFlashes=[];const play=Element.prototype.animate;
    Element.prototype.animate=function(...args){if(this.classList.contains('route-pulse'))routeFlashes.push(this.dataset.provider);return play.apply(this,args)}` });
  await cdp('Page.reload');
  await until(`Array.isArray(window.routeFlashes) && ${includes('최근 1분 완료 9건')}`, '새로 연 화면');
  assert.deepEqual(await js('routeFlashes'), []);
  assert.doesNotMatch(await text('#now'), /차례|Codex/, '실제로 지나간 경로만 나온다');
  assert.match(await text('.route-card.col-2'), /^업무9$/, '구독의 공급자는 색으로 구분한다');
  assert.equal(await js("document.querySelector('.route-card.col-2').title"), '업무 Claude');
  assert.equal(await text('.route-list .sr'), 'Claude', '화면 낭독기에는 공급자를 읽어 준다');
  assert.match(await text('.route-list'), /Claude Code → claude-opus-5-6 → 업무 Claude 9건/);
  assert.ok(await js(`document.querySelector('.route-plane svg').getAttribute('aria-hidden')==='true' &&
    !document.querySelector('#now [tabindex], #now [aria-live], #now button:not([hidden]), #now a')`));
  await select('f-provider', 'claude'); await select('f-sort', 'weekly');
  await js(`document.hasFocus=()=>true;const item=document.querySelector('.group .inactive');item.open=true;item.querySelector('summary').focus()`);
  await until("document.querySelector('.group .inactive').open", '펼침');
  await js(`window.keptRow=document.querySelector('.group .row');window.keptOption=document.querySelector('#f-provider option');
    window.keptSummary=document.activeElement`);
  const newer = { ...initialRoute, completed: 10, lastAt: new Date().toISOString() };
  putRoutes([newer]);
  await wait(6300);
  await until(includes('최근 1분 완료 10건'), '5초 자동 갱신');
  assert.deepEqual(await js('routeFlashes'), ['claude', 'claude'], '새 요청 하나에 두 구간을 한 번씩만 재생');
  assert.ok(await js(`document.querySelector('#f-provider').value==='claude' && document.querySelector('#f-sort').value==='weekly' &&
    document.activeElement===document.querySelector('.group .inactive[open] summary')`), '공급자·정렬·펼침·초점 유지');
  assert.ok(await js(`keptRow===document.querySelector('.group .row') && keptOption===document.querySelector('#f-provider option') &&
    keptSummary===document.activeElement`), '경로만 바뀌면 표·선택지·초점을 받은 요소를 교체하지 않는다');
  await js(`window.keptCard=document.querySelector('.route-card');window.reads=performance.getEntriesByType('resource').filter(e=>e.name.endsWith('/details')).length`);
  await wait(6300);
  assert.ok(await js(`performance.getEntriesByType('resource').filter(e=>e.name.endsWith('/details')).length>reads &&
    keptCard===document.querySelector('.route-card') && !document.querySelector('.route-pulse') && routeFlashes.length===2`));
  await js("window.keptLane=document.querySelector('.route-lane');window.keptLine=document.querySelector('.route-list li')");
  const sameCount = { ...newer, lastAt: new Date().toISOString() };
  putRoutes([sameCount]); await wait(1150);
  await reload('건수는 같고 새 요청이 끝남', 'routeFlashes.length===4');
  assert.ok(await js(`keptCard===document.querySelector('.route-card') && keptLane===document.querySelector('.route-lane') &&
    keptLine===document.querySelector('.route-list li')`), '마지막 시각만 바뀌면 기존 그림 위에 완료 표시만 더한다');
  await select('f-provider', '');
  putRoutes([{ ...sameCount, completed: 8 }]); await wait(1150);
  await reload('지난 요청이 창에서 빠짐', includes('최근 1분 완료 8건'));
  assert.equal(await js('routeFlashes.length'), 4, '마지막 시각이 같으면 건수가 달라져도 재생하지 않는다');
  // 기록은 요청이 끝난 뒤 늦게 도착하므로, 직전 화면보다 먼저 끝난 새 경로도 표시해야 한다.
  const late = { runtime: 'codex', model: 'gpt-6.2-astra', digest: full[4].digest, completed: 1, lastAt: new Date(Date.now() - 5000).toISOString() };
  putRoutes([{ ...sameCount, completed: 8 }, late]); await wait(1150);
  await reload('늦게 도착한 새 경로', includes('최근 1분 완료 9건'));
  assert.deepEqual(await js('routeFlashes.slice(4)'), ['codex', 'codex'], '새 경로의 두 구간만 재생');
  const at = new Date().toISOString();
  const many = [
    ['antigravity', 'claude-opus-5-6', 0, 17], ['antigravity', 'gpt-6.2-astra', 4, 4],
    ['claude-code', 'claude-opus-5-6', 1, 12], ['codex', 'gpt-6.2-astra', 4, 10],
    ['image-bridge', 'image-example', 5, 4], ['pi', 'small-model', 2, 3],
    [null, 'text-example', 3, 2], ['claude-code', null, 1, 1],
  ].map(([runtime, model, i, completed]) => ({ runtime, model, digest: full[i].digest, completed, lastAt: at }));
  await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' },
    { name: 'prefers-color-scheme', value: 'light' }] });
  putRoutes(many); await wait(1150);
  await reload('여섯 종류씩 연결된 여덟 경로', includes('최근 1분 완료 53건'));
  assert.equal(await js('routeFlashes.length'), 6, '움직임 줄이기');
  assert.deepEqual(await js(`[0,1,2].map(i=>document.querySelectorAll('.route-card.col-'+i).length)`), [4, 4, 4]);
  assert.equal(await js("document.querySelectorAll('.route-more').length"), 3);
  assert.match(await text('.route-more'), /외 3개/);
  assert.equal(await js("document.querySelectorAll('.route-list li').length"), 8);
  assert.match(await text('.route-list'), /알 수 없는 실행 환경 → text-example/);
  await js("window.orderedCard=document.querySelector('.route-card');window.orderedRow=document.querySelector('.group .row')");
  putRoutes(many.toReversed()); await wait(1150);
  await reload('같은 경로를 반대 순서로 받음', includes('최근 1분 완료 53건'));
  assert.ok(await js("orderedCard===document.querySelector('.route-card') && orderedRow===document.querySelector('.group .row')"),
    '입력 순서만 바뀌면 그림과 표를 모두 유지한다');
  const pointer = (name, type) => js(`[...document.querySelectorAll('.route-card.col-0')].find(c=>c.querySelector('.route-name').textContent===${JSON.stringify(name)})
    .dispatchEvent(new PointerEvent(${JSON.stringify(type)},{pointerType:'mouse'}))`);
  await pointer('Codex', 'pointerenter');
  assert.ok(await js(`document.querySelectorAll('.route-lane.route-on').length===2 &&
    document.querySelectorAll('.route-card.route-on').length===3 && !!document.querySelector('.route-lane:not(.route-on)')`));
  await pointer('Codex', 'pointerleave');
  await pointer('Antigravity', 'pointerenter');
  assert.ok(await js(`document.querySelectorAll('.route-lane.route-on').length===4 &&
    document.querySelectorAll('.route-card.route-on').length===5`), '한 실행 환경에서 갈라지는 두 공급자의 경로');
  await pointer('Antigravity', 'pointerleave');
  await shot('routes-desktop');
  // 묶인 경로는 단추로 모두 볼 수 있고, 자동 갱신이 와도 펼친 상태와 초점이 남는다.
  assert.equal(await text('.route-toggle'), '경로 8개 모두 보기');
  await js("document.querySelector('.route-toggle').focus();document.querySelector('.route-toggle').click()");
  assert.ok(await js("document.querySelector('.route-list').clientHeight>200 && document.querySelector('.route-toggle').getAttribute('aria-expanded')==='true'"));
  putRoutes(many.slice(0, 7)); await wait(1150); await reload('펼친 채 갱신', includes('최근 1분 완료 52건'));
  assert.ok(await js("document.activeElement===document.querySelector('.route-toggle') && document.querySelector('.route-list').clientHeight>200"));
  await shot('routes-open'); await js("document.querySelector('.route-toggle').click()");
  assert.ok(await js("document.querySelector('.route-list').classList.contains('sr')"));
  putRoutes(many); await wait(1150); await reload('다시 여덟 경로', includes('최근 1분 완료 53건'));
  await scheme('dark'); await shot('routes-dark');
  await widths(null, [320, 375, 520, 768, 1280]);
  await size(320, 760, true);
  await until("document.querySelector('#now.route-narrow') && document.querySelector('.route-plane').clientHeight===0", '좁은 화면의 목록');
  assert.equal(await js("[...document.querySelectorAll('.route-list li')].filter(n=>n.offsetHeight).length"), 4, '많이 쓴 네 경로부터');
  assert.match(await text('.route-list li'), /^Antigravity → claude-opus-5-6 → 업무 Claude 17건$/);
  await js("document.querySelector('.route-toggle').click()"); assert.equal(await js("[...document.querySelectorAll('.route-list li')].filter(n=>n.offsetHeight).length"), 8);
  await js("document.querySelector('.route-toggle').click()");
  await scheme('light'); await shot('routes-phone');
  // 구독이 아닌 연결도 유형 이름으로 같은 그림에 나온다.
  await size(1280, 860);
  const connections = [full[0], keys[0], ...others].map((a, i) => ({ runtime: 'pi', model: `model-${i}`, digest: a.digest, completed: 9 - i, lastAt: at }));
  putRoutes(connections.slice(0, 4)); await wait(1150);
  await reload('API 연결의 경로', includes('Muse API'));
  assert.deepEqual(await js("[...document.querySelectorAll('.route-card.col-2')].map(n=>n.textContent)"), ['업무9', 'Muse API6', 'OpenAI API 018', 'OpenAI 호환 API7']);
  assert.equal(await js("new Set([...document.querySelectorAll('.route-card.col-2 .route-mark')].map(n=>getComputedStyle(n).backgroundColor)).size"), 4, '유형마다 색이 다르다');
  saveNote(dataDir, 'openai-api-01', '썸네일'); await reload('메모가 있는 API', includes('썸네일'));
  assert.ok((await js("[...document.querySelectorAll('.route-card.col-2')].map(n=>n.textContent)")).includes('썸네일 OpenAI API8'), 'API는 유형을 함께 적는다');
  assert.ok(await js("[...document.querySelectorAll('.route-list li')].some(n=>n.textContent.includes('썸네일 OpenAI API')&&!n.querySelector('.sr'))"));
  await shot('routes-api'); saveNote(dataDir, 'openai-api-01', '');
  putRoutes(connections); await wait(1150); await reload('유형이 많은 경로', includes('외 3개'));
  assert.match(await text('.route-list'), /model-4 → Vertex API 5건.*model-5 → Claude API 4건/s);
  await shot('routes-api-many');
  putRoutes([]); await wait(1150); await reload('완료 없음', includes('최근 1분 안에 끝난 요청이 없습니다'));
  assert.ok(await js("document.querySelector('#now').offsetHeight<60"), '끝난 요청이 없으면 한 줄이다');
  await shot('routes-empty');
  putRoutes(null); await wait(1150); await reload('기록 확인 불가', `!${map}`);
  assert.doesNotMatch(await text('#now'), /완료|알 수 없는/);
  putRoutes(many); await wait(1150); allow({ ...perms, activity: 'off' });
  await reload('사용 현황 권한 없음', `!${map} && !document.querySelector('.tag.using')`);
  assert.ok(await js("document.querySelector('#now').hidden && !document.querySelector('#now').textContent"), '권한이 없으면 맨 위가 목록이다');
  await shot('routes-not-allowed');
  // 자기 API 키의 요청만 보는 토큰. 다른 사람의 요청은 건수에도 없고, 문구로 내 것임을 알린다.
  const own = { ...initialRoute, client: 'TEST', completed: 4, lastAt: new Date().toISOString() };
  const other = { ...late, client: 'Someone', completed: 30, lastAt: own.lastAt };
  allow({ ...perms, activity: 'own' }); putRoutes([own, other], [['TEST', [own]], ['Someone', [other]]]); await wait(1150);
  await reload('내 요청만', includes('내 사용 중 최근 1분 완료 4건'));
  assert.deepEqual(await js("[...document.querySelectorAll('.tag.using')].map(n=>n.textContent)"), ['내가 사용 중']);
  assert.doesNotMatch(await text('#app'), /Someone|gpt-6\.2-astra/);
  assert.ok(await js("document.querySelector('#own-notice').hidden"));
  await shot('routes-own');
  // 이름이 어긋나면 빈 화면 대신 이유와 누구에게 무엇을 전할지 적는다. 잔여량은 그대로 보인다.
  putRoutes([own, other], [['Test-PC', [own]], ['Someone', [other]]]); await wait(1150);
  await reload('이름이 어긋남', `!document.querySelector('#own-notice').hidden && !${map}`);
  assert.match(await text('#own-notice'), /이름이 같은 API 키가 없어 내 요청을 표시할 수 없습니다. 관리자에게 이 토큰의 이름\(Test\)/);
  assert.doesNotMatch(await text('#app'), /Test-PC|Someone|사용 중 /); assert.ok(await js("document.querySelectorAll('#rows .row').length>0"));
  await shot('routes-own-missing'); await widths(null, [320, 375, 768]); await size(320, 760, true); await scheme('dark'); await shot('routes-own-missing-phone'); await scheme('light'); await size(1280, 860);
  putRoutes([own], null); await wait(1150); await reload('이름을 확인하지 못함', `document.querySelector('#own-notice').textContent.includes('확인하지 못했습니다')`);
  putRoutes([], [['Test', []]]); await wait(1150); await reload('이름을 고침', `document.querySelector('#own-notice').hidden && ${includes('내 사용 중 최근 1분 안에 끝난 요청이 없습니다')}`);
  assert.deepEqual(problems, []);
  console.log('통과  첫 표시·자동 갱신·한 번만 재생·움직임 줄이기, 묶음과 낭독 목록, 권한·빈값, 내 요청만과 이름 어긋남 안내, 모바일·다크, 초점·필터·펼침 상태');
}
