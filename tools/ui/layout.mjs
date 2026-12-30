import assert from 'node:assert/strict';
import { withLive } from './live.mjs';

export function run(out) {
  return withLive(out, { check });
}

async function check({ size, js, shot }) {
  for (const [w, h] of [[390, 844], [320, 640], [768, 1024], [1024, 768], [1600, 900]]) {
    await size(w, h, w < 800);
    const o = await js(`document.documentElement.scrollWidth - innerWidth`);
    assert.ok(o <= 0, `${w}px 가로 넘침 ${o}`);
    // 페이지는 넘치지 않아도 카드가 오른쪽 여백을 침범할 수 있다.
    const right = await js(`Math.max(...[...document.querySelectorAll('.table, #rows .row, #rows .row *:not(.sr)')].map(n=>n.getBoundingClientRect().right))`);
    assert.ok(right <= w - 15, `${w}px 오른쪽 여백 침범 ${right}`);
    const inner = await js(`[...document.querySelectorAll('#rows .row')].every(r=>[...r.querySelectorAll('*:not(.sr)')].every(n=>n.getBoundingClientRect().right<=r.getBoundingClientRect().right-12))`);
    assert.ok(inner, `${w}px 카드 안쪽 여백 침범`);
    if (w === 390) await shot('mobile');
    if (w === 320) { await js(`document.querySelector('#rows').scrollIntoView()`); await shot('mobile-320-rows'); await js('scrollTo(0,0)'); }
    if (w === 768) await shot('tablet');
  }
  console.log('통과  320~1600px에서 가로 넘침 없음');
}
