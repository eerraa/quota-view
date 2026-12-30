/* global createTaskSpace, uiSpace */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

/**
 * ui-check.mjs가 ego-lite 안에서 부른다. 작업 공간은 ui-check.mjs가 닫는다.
 * 공간은 사용자의 브라우저 프로필을 함께 쓰므로 화면은 localhost로 연다. 쿠키는 포트를 구분하지 않아, 127.0.0.1로 열면 사용자의 로그인이 바뀐다.
 * 관리 화면만 127.0.0.1에서 열린다. 쿠키를 쓰지 않으므로 끝나고 지울 때 쿠키는 뺀다.
 */
export async function withBrowser(out, check) {
  const profile = mkdtempSync(path.join(os.tmpdir(), `quota-ui-${process.pid}-`));
  const page = (await createTaskSpace(uiSpace)).page('p1');
  const origins = new Set(), problems = [], guests = new Set();
  let base;
  const cdp = (method, params = {}) => page.cdp(method, params);
  const collect = async () => {
    for (const e of await page.events()) {
      const { method, params } = e;
      // 사용자가 설치한 확장 프로그램도 화면마다 자기 스크립트를 돌린다. 그 오류는 이 화면의 것이 아니다.
      if (method === 'Runtime.executionContextCreated') guests[params.context.auxData?.isDefault ? 'delete' : 'add'](params.context.id);
      if (method === 'Runtime.exceptionThrown' && !guests.has(params.exceptionDetails.executionContextId)) { const d = params.exceptionDetails; problems.push(`exception: ${d.text} ${d.exception?.description ?? d.exception?.value ?? ''}`.slice(0, 400)); }
      if (method === 'Log.entryAdded' && params.entry.level === 'error' && !/401/.test(params.entry.text)) problems.push('log: ' + params.entry.text);
      if (method === 'Network.requestWillBeSent' && !(base && params.request.url.startsWith(base)) && !/^(about|data|chrome-extension):/.test(params.request.url)) problems.push('외부 요청: ' + params.request.url.slice(0, 60) + ' initiator=' + params.initiator?.type + ' type=' + params.type);
    }
  };
  try {
    const navigate = async (url, allowedBase = url) => { base = allowedBase; origins.add(new URL(base).origin); await cdp('Page.navigate', { url }); };
    const js = async (expression) => {
      const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      await collect();
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? 'eval');
      return r.result.value;
    };
    const until = async (e, what) => {
      const end = Date.now() + 8000;
      while (Date.now() < end) { if (await js(e)) return; await wait(50); }
      throw new Error(`시간 초과: ${what}`);
    };
    const size = (width, height, mobile) => cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: mobile ? 2 : 1, mobile: !!mobile });
    const scheme = (value) => cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value }] });
    const shot = async (name, full) => { const r = await cdp('Page.captureScreenshot', { format: 'png', captureBeyondViewport: !!full }); writeFileSync(path.join(out, `${name}.png`), Buffer.from(r.data, 'base64')); };
    const select = (sel, v) => js(`(()=>{const s=document.getElementById('${sel}');s.value='${v}';s.dispatchEvent(new Event('change'))})()`);
    const names = () => js(`[...document.querySelectorAll('#rows .name')].map(n=>n.textContent)`);

    await page.goto('about:blank'); // 새 탭 페이지가 스스로 보내는 요청을 섞지 않는다.
    await cdp('egoAutomated.disable'); // 이 화면의 오류를 받는다. 기본값은 자동화를 숨기려고 막아 둔다.
    for (const d of ['Page', 'Runtime', 'Log', 'Network']) await cdp(`${d}.enable`);
    await cdp('Emulation.setFocusEmulationEnabled', { enabled: true });
    await size(1280, 860); await scheme('light'); await page.events();
    await check({ profile, navigate, cdp, js, until, size, scheme, shot, select, names, problems });
  } finally {
    for (const origin of origins) {
      const storageTypes = new URL(origin).hostname === '127.0.0.1' ? 'local_storage,indexeddb,cache_storage,service_workers,file_systems' : 'all';
      await cdp('Storage.clearDataForOrigin', { origin, storageTypes }).catch(() => {});
    }
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}
