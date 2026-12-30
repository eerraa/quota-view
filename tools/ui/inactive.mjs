import assert from 'node:assert/strict';
import { withDashboard } from './dashboard.mjs';

export function run(out) {
  return withDashboard(out, 'inactive', check);
}

async function check({ cdp, until, text, names, js, shot, scheme, reload, select, press, widths, problems }, { allow, registry }) {
  await until(`document.querySelectorAll('#rows .row').length===2`, '목록');
  const codex = '.group[data-provider="codex"]', summary = `${codex} .inactive summary`;
  assert.equal(await js(`document.querySelectorAll('.inactive').length`), 2);
  assert.equal(await text(summary), '비활성 22개'); assert.equal(await text('.group[data-provider="claude"] .inactive summary'), '비활성 1개');
  assert.equal(await js(`document.querySelectorAll('.inactive[open]').length`), 0); assert.equal((await names()).length, 2);
  assert.match(await text(`${codex} h2`), /1 \/ 1 사용 가능/, '꺼 둔 구독은 분모에 넣지 않는다');
  await shot('inactive-closed', true);
  // 키보드로도 펼칠 수 있어야 한다.
  await js(`document.querySelector('${summary}').focus()`);
  for (const type of ['keyDown', 'keyUp']) await cdp('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, ...(type === 'keyDown' ? { text: '\r' } : {}) });
  await until(`document.querySelector('${codex} .inactive').open`, '펼치기');
  assert.equal(await js(`document.querySelectorAll('${codex} .inactive li').length`), 22);
  assert.ok(!/%/.test(await text(`${codex} .inactive`)), '비활성 목록에 잔여율이 있음');
  await shot('inactive-open', true); await scheme('dark'); await shot('inactive-open-dark', true); await scheme('light');
  await js(`document.querySelector('${codex} .inactive').dataset.old='1'`);
  allow({ activity: 'all' }); // 내용이 같으면 다시 그리지 않으므로 응답이 달라지게 한다.
  await reload('자동 갱신', `!document.querySelector('.inactive[data-old]')`);
  assert.deepEqual(await js(`[...document.querySelectorAll('.inactive')].map(n=>n.open)`), [false, true]);
  await js(`document.querySelector('${summary}').focus();document.getElementById('f-sort').dispatchEvent(new Event('change'))`);
  assert.ok(await js(`document.activeElement===document.querySelector('${summary}')`), '다시 그린 뒤 초점 유지');
  await js(`document.querySelector('#status button').focus();document.getElementById('f-sort').dispatchEvent(new Event('change'))`);
  assert.ok(await js(`document.activeElement.closest('#status')!==null`), '상태 버튼의 초점 유지');
  console.log('통과  공급자별 개수, 펼치기, 갱신 뒤에도 펼친 상태와 초점 유지');
  await select('f-provider', 'claude'); assert.equal(await js(`document.querySelectorAll('.inactive').length`), 1); await select('f-provider', '');
  await press('available'); assert.equal(await js(`document.querySelectorAll('.inactive').length`), 0); await press('');
  console.log('통과  필터와 함께 동작');
  await widths('inactive', [320, 390, 768, 1280]);
  // 활성 계정이 하나도 없는 공급자도 묶음이 있어야 한다.
  allow({ accounts: registry.list().accounts.filter((x) => x === 'claude-01' || (x.startsWith('codex-') && x !== 'codex-01')) });
  await reload('비활성만 있는 공급자', `document.querySelector('${codex} h2').textContent==='Codex'`);
  assert.equal(await js(`document.querySelectorAll('${codex} .row').length`), 0); assert.equal(await text(summary), '비활성 22개');
  allow({ accounts: ['claude-01'] });
  await reload('범위 밖의 비활성', `!document.querySelector('.inactive')`); assert.ok(!/비활성/.test(await text('#app')));
  assert.deepEqual(problems, []); console.log('통과  화면 폭, 볼 수 있는 계정만 셈, 콘솔 오류 없음');
}
