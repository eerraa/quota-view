import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { withBrowser } from './browser.mjs';

// 실제 전달 파일은 flow와 layout만 사용한다. 브라우저를 열기 전에 읽는다.
export async function withLive(out, { beforeLogin, check }) {
  const home = process.env.QUOTA_VIEW_HOME ?? path.join(process.env.LOCALAPPDATA, 'QuotaView');
  const token = readFileSync(path.join(home, 'handoff', 'MAIN-PC.token.txt'), 'utf8').trim();
  const base = 'http://localhost:18320/quota';
  await withBrowser(out, async (browser) => {
    const { navigate, cdp, until, js, names, size, problems } = browser;
    await navigate(base);
    await until(`!!document.getElementById('login') && !document.getElementById('login').hidden`, '로그인 화면');
    const submit = async (t) => { await js(`document.getElementById('token').focus()`); await cdp('Input.insertText', { text: t }); await js(`document.querySelector('#login-form button').click()`); };
    if (beforeLogin) await beforeLogin(browser, submit);
    await submit(token); await until(`document.querySelectorAll('#rows .row').length>0`, '목록');
    assert.equal(await js(`location.href`), base); assert.equal(await js(`document.cookie`), ''); assert.equal(await js(`document.getElementById('token').value`), '');
    assert.equal(await js(`localStorage.length+sessionStorage.length`), 0);
    console.log('통과  로그인: URL·스크립트·저장소에 토큰 없음, 행', (await names()).length);
    const plans = await js(`[...document.querySelectorAll('#rows .row')].map(r=>r.querySelector('.tag.plan')?.textContent??'')`);
    assert.ok(plans.every(Boolean), '요금제가 없는 계정이 있음'); assert.ok(!/비활성/.test(await js(`[...document.querySelectorAll('#rows .row')].map(r=>r.textContent).join()`)));
    console.log('통과  모든 계정에 요금제 표시, 활성 목록에 비활성 계정 없음:', plans.join(', '));
    await js(`window.beforeReload=true`); await cdp('Page.reload'); await until(`!window.beforeReload && document.querySelectorAll('#rows .row').length>0`, '새로고침 후 로그인 유지');
    assert.ok(await js(`document.getElementById('login').hidden`)); console.log('통과  페이지를 다시 열어도 로그인 유지');
    await check(browser);
    await size(1280, 860);
    await js(`const b=document.getElementById('logout');b.click();b.click()`); await until(`!document.getElementById('login').hidden`, '로그아웃');
    assert.equal(await js(`document.querySelectorAll('#rows .row').length`), 0);
    console.log('통과  로그아웃 후 데이터 제거');
    assert.deepEqual(problems, []); console.log('통과  콘솔 오류·CSP 위반·외부 요청 없음');
  });
}
