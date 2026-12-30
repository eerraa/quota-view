// ego-lite에서 실제 화면을 조작하고 캡처한다. 검사마다 작업 공간 하나를 만들고, 어떻게 끝나든 탭과 공간을 닫는다. 토큰은 출력하지 않는다.
// 사용: node tools/ui-check.mjs <flow|layout|manager|inactive|keys|usage|routes|docs> <캡처 폴더>
// manager, inactive, keys, usage, routes, docs는 임시 데이터만 쓴다. docs는 문서에 넣을 이미지를 만든다.
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const parts = ['flow', 'layout', 'manager', 'inactive', 'keys', 'usage', 'routes', 'docs'];
const part = process.argv[2] ?? 'flow';
const LIMIT_MS = 120_000;

/** ego-lite의 Node에서 스크립트를 돌린다. 브라우저 API는 그 안에만 있다. */
function ego(script, limit, stop) {
  return new Promise((done) => {
    const child = spawn(path.join(os.homedir(), '.local/share/ego/active_version_dir/ego-browser.exe'), ['nodejs', '-e', script], { stdio: ['ignore', 'pipe', 'inherit'], signal: stop });
    const timer = setTimeout(() => { console.error(`시간 초과: ${limit / 1000}초`); child.kill(); }, limit);
    let text = '';
    child.stdout.setEncoding('utf8').on('data', (c) => { text += c; });
    child.on('error', (e) => { if (e.name !== 'AbortError') console.error(`ego-lite를 실행하지 못했습니다: ${e.message}`); });
    child.on('close', (code) => { clearTimeout(timer); done({ ok: code === 0, text }); });
  });
}

if (!parts.includes(part)) {
  console.error(`사용법: node tools/ui-check.mjs <${parts.join('|')}> <캡처 폴더>`);
  process.exitCode = 1;
} else {
  const out = path.resolve(process.argv[3] ?? 'artifacts');
  mkdirSync(out, { recursive: true });
  const space = `quota-view ${part} ${process.pid}`, stop = new AbortController();
  for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(s, () => stop.abort());
  const module = new URL(`./ui/${part}.mjs`, import.meta.url).href;
  const run = await ego(`Error.stackTraceLimit=40;globalThis.uiSpace=${JSON.stringify(space)};const {run}=await import(${JSON.stringify(module)});await run(${JSON.stringify(out)});console.log('검사 끝')`, LIMIT_MS, stop.signal);
  // 마지막 줄은 ego-lite가 붙이는 작업 공간 상태다.
  const lines = run.text.trimEnd().split('\n').filter((l) => !/^\[\d+ "/.test(l));
  const passed = run.ok && lines.at(-1)?.trim() === '검사 끝';
  console.log((passed ? lines.slice(0, -1) : lines).join('\n'));
  // 오류, 시간 초과, 취소로 끝나도 여기까지 온다. 이 검사가 만든 공간만 이름으로 찾아 닫는다.
  const left = await ego(`const name=${JSON.stringify(space)},mine=async()=>(await listTaskSpaces()).some(s=>s.name===name);
    if(await mine()) await (await useTaskSpace(name)).finish({keep:[]});
    for(let i=0;i<20 && await mine();i++) await new Promise(r=>setTimeout(r,250)); // 닫힌 공간은 잠시 뒤 목록에서 빠진다.
    console.log(await mine()?'남음':'정리됨')`, 20_000);
  if (!left.text.includes('정리됨')) console.error(`작업 공간 "${space}"을 닫지 못했습니다. ego-lite에서 직접 닫으세요.`);
  if (!passed || !left.text.includes('정리됨')) process.exitCode = 1;
}
