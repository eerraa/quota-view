import assert from 'node:assert/strict';
import { withBrowser } from './browser.mjs';
import { withDashboardData } from './fixtures.mjs';

export function withDashboard(out, part, check) {
  return withBrowser(out, (browser) => withDashboardData(browser.profile, part, async (fixture) => {
    const { base, registry } = fixture;
    const { navigate, js, until, size, shot } = browser;
    const reload = async (what, e) => { await until(`!document.getElementById('refresh').disabled`, '대기'); await js(`document.getElementById('refresh').click()`); await until(e, what); };
    const text = (sel) => js(`document.querySelector('${sel}').textContent`);
    const press = (key) => js(`document.querySelector('#status button[data-key="${key}"]').click()`);
    /** 추가 정보가 있든 없든 계정 줄의 높이가 같은지. 구독과 비용 표, 비용 없는 연결을 따로 비교한다. */
    const even = async (what) => { for (const q of ['#rows .row', '#api-rows .api-row:not(.api-head)', '#api-rest li']) {
      if (q.includes('api-rows') && await js('innerWidth<=760')) continue; // 좁은 화면은 칸을 쌓으므로 내용만큼 길다.
      const heights = await js(`[...document.querySelectorAll('${q}')].map(n=>Math.round(n.getBoundingClientRect().height*2)/2)`);
      assert.ok(new Set(heights).size <= 1, `${what}: ${q} 높이가 다름 ${heights}`);
    } };
    const widths = async (name, list = [320, 390, 620, 768, 960, 1024, 1600]) => { for (const w of list) {
      await size(w, 800, w < 800);
      assert.ok(await js('document.documentElement.scrollWidth <= innerWidth'), `${w}px 가로 넘침`); await even(`${w}px`);
      assert.ok(await js(`[...document.querySelectorAll('.table')].every(t=>[...t.querySelectorAll('*:not(.sr)')].every(n=>n.getBoundingClientRect().right<=t.getBoundingClientRect().right+.5))`), `${w}px 표 넘침`);
      if (name && [320, 390, 1600].includes(w)) await shot(`${name}-${w}`, true);
    } await size(1280, 860); };
    await navigate(base); await until(`!!document.getElementById('login') && !document.getElementById('login').hidden`, '로그인 화면');
    await js(`document.getElementById('token').value=${JSON.stringify(registry.perform({ action: 'copy', name: 'Test' }).token)};document.querySelector('#login-form button').click()`);
    await check({ ...browser, reload, text, press, widths, even }, fixture);
  }));
}
