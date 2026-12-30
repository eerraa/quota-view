import assert from 'node:assert/strict';
import { withLive } from './live.mjs';

export function run(out) {
  return withLive(out, { beforeLogin, check });
}

async function beforeLogin({ shot, until, js }, submit) {
  await shot('login');
  await submit('wrong-token'); await until(`!document.getElementById('login-error').hidden`, '오류 문구');
  console.log('통과  잘못된 토큰 안내:', await js(`document.getElementById('login-error').textContent`));
  await js(`document.getElementById('token').value=''`);
}

async function check({ shot, scheme, names, select, js, until }) {
  await shot('desktop-light');
  await scheme('dark'); await shot('desktop-dark'); await scheme('light');

  const all = (await names()).length;
  // 메모가 이름이면 이름만 보고 공급자를 알 수 없으므로 화면이 받은 응답과 대조한다.
  const sent = await js(`fetch('/quota/api/details').then(r=>r.json()).then(d=>d.accounts.filter(a=>a.type==='subscription').map(a=>[a.provider,a.name]))`);
  const namesOf = (p) => sent.filter((x) => x[0] === p).map((x) => x[1]).sort();
  await select('f-provider', 'claude'); const c = await names(); assert.ok(c.length); assert.deepEqual([...c].sort(), namesOf('claude'));
  await select('f-provider', '');
  const press = (key) => js(`document.querySelector('#status button[data-key="${key}"]').click()`);
  const states = await js(`[...document.querySelectorAll('#status button')].map(b=>[b.dataset.key,Number(b.querySelector('b').textContent)])`);
  for (const [key, count] of states) { await press(key); assert.equal((await names()).length, count); if (key) await press(key); }
  for (const s of ['status', 'five_hour', 'weekly', 'reset', 'observed', 'plan']) {
    await select('f-sort', s);
    const g = await js(`[...document.querySelectorAll('#rows .group')].map(n=>[n.dataset.provider,getComputedStyle(n.querySelector('.mark')).backgroundColor,[...n.querySelectorAll('.name')].map(x=>x.textContent)])`);
    assert.equal(new Set(g.map((x) => x[0])).size, g.length); assert.equal(new Set(g.map((x) => x[1])).size, g.length);
    for (const [p, , list] of g) { assert.ok(list.length); assert.deepEqual([...list].sort(), namesOf(p), `${s}: 공급자가 섞임`); }
    assert.equal(g.flatMap((x) => x[2]).length, all);
  }
  console.log('통과  모든 정렬에서 공급자별로 묶이고 색이 다름');
  console.log(`통과  필터·정렬 (전체 ${all}, Claude ${c.length}, 상태 ${states.length}종)`);
  // 페이지 시계를 2시간 앞당겨 카운트다운이 스스로 갱신되는지 본다.
  await js(`window.n0=document.querySelector('[data-live]');window.t0=n0.textContent;const real=Date.now;Date.now=()=>real()+7200000;`);
  await until(`n0.textContent!==t0`, '카운트다운 갱신'); console.log('통과  카운트다운 자동 갱신');
}
