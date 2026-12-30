// 웹 서비스 시작과 종료, 파일 로그. 요청 처리에는 관여하지 않는다.
import { appendFileSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { AliasBookError } from './alias-book.mjs';
import { loadSettings } from './settings.mjs';

/** 크기 제한이 있는 JSONL 로그. 토큰·URL 쿼리·IP·계정 정보는 넣지 않는다. */
function fileLogger(dataDir) {
  const file = path.join(dataDir, 'logs', 'service.log');
  mkdirSync(path.dirname(file), { recursive: true });
  let size = 0;
  try { size = statSync(file).size; } catch { /* 새 파일 */ }
  return (entry) => {
    try {
      if (size > 1_000_000) { rmSync(`${file}.1`, { force: true }); renameSync(file, `${file}.1`); size = 0; }
      const line = `${JSON.stringify({ t: new Date().toISOString(), ...entry })}\n`;
      appendFileSync(file, line); size += Buffer.byteLength(line);
    } catch { /* 로그 실패가 서비스를 멈추게 하지 않는다 */ }
  };
}

export function runService(createApp) {
  const dataDir = process.env.QUOTA_VIEW_DATA;
  if (!dataDir) { console.error('QUOTA_VIEW_DATA가 필요합니다. scripts\\start.ps1로 실행하세요.'); process.exit(2); }
  const settings = loadSettings(dataDir);
  const log = fileLogger(dataDir);
  let server;
  try { server = createApp({ dataDir, settings, log }); }
  catch (e) {
    if (!(e instanceof AliasBookError)) throw e;
    log({ level: 'fatal', code: e.code });
    console.error(e.message);
    process.exit(1);
  }
  const pidFile = path.join(dataDir, 'service.pid');
  const stop = (code) => { try { rmSync(pidFile, { force: true }); } catch { /* 무시 */ } process.exit(code); };
  server.on('error', (e) => { log({ level: 'fatal', code: e.code }); process.exit(1); });
  server.listen(settings.port, '127.0.0.1', () => {
    writeFileSync(pidFile, String(process.pid));
    log({ level: 'info', event: 'listening', port: settings.port });
  });
  for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, () => stop(0));
}
