// Tailscale serve 설정 비교. 지정한 경로 하나만 달라졌는지 확인한다.
// 사용: node serve-diff.mjs <before.json> <after.json> <port> <mount> <target|absent> [public|private]
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

/** @returns {string[]} 문제 목록. 비어 있으면 의도한 변경뿐이다. */
export function checkServeChange(before, after, port, mount, target, access) {
  const problems = [];
  const strip = (cfg) => {
    const c = structuredClone(cfg);
    for (const [hp, web] of Object.entries(c.Web ?? {})) {
      if (!hp.endsWith(`:${port}`)) continue;
      delete web.Handlers?.[mount];
      // 이 경로만 쓰던 포트라면 포트 설정이 함께 생기고 사라지는 것이 정상이다.
      if (!Object.keys(web.Handlers ?? {}).length) { delete c.Web[hp]; delete c.TCP?.[port]; delete c.AllowFunnel?.[hp]; }
    }
    for (const k of ['Web', 'TCP', 'AllowFunnel']) if (c[k] && !Object.keys(c[k]).length) delete c[k];
    return c;
  };
  const handler = Object.entries(after.Web ?? {}).find(([hp]) => hp.endsWith(`:${port}`))?.[1].Handlers?.[mount];
  if (target === 'absent' ? handler !== undefined : handler?.Proxy !== target) problems.push(`:${port}${mount} 경로가 예상과 다릅니다`);
  const isPublic = Object.entries(after.AllowFunnel ?? {}).some(([hp, on]) => on && hp.endsWith(`:${port}`));
  if (target !== 'absent' && access && isPublic !== (access === 'public')) problems.push(`:${port}의 공개 상태가 예상과 다릅니다`);
  const b = strip(before), a = strip(after);
  for (const key of new Set([...Object.keys(b), ...Object.keys(a)])) {
    if (!isDeepStrictEqual(b[key], a[key])) problems.push(`${key} 설정이 의도와 다르게 바뀌었습니다`);
  }
  return problems;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [before, after, port, mount, target, access] = process.argv.slice(2);
  const read = (f) => JSON.parse(readFileSync(f, 'utf8').replace(/^\uFEFF/, ''));
  const problems = checkServeChange(read(before), read(after), port, mount, target, access);
  problems.forEach((p) => console.error(p));
  process.exit(problems.length ? 1 : 0);
}
