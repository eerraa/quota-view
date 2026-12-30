// 로컬 관리 창에서만 사용한다. 이 PC의 자동 실행을 보거나 바꾼다.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { InputError } from './viewer-ops.mjs';

/** @param {boolean} [enabled] 주지 않으면 상태만 읽는다. */
export function autostart(home, enabled) {
  const failed = () => new InputError(enabled === undefined ? '자동 실행 상태를 확인하지 못했습니다.' : '자동 실행을 바꾸지 못했습니다. Windows 설정의 시작프로그램을 확인하세요.');
  const script = fileURLToPath(new URL('../scripts/autostart.ps1', import.meta.url));
  let pwsh;
  try { pwsh = JSON.parse(readFileSync(path.join(home, 'install.json'), 'utf8')).pwshPath; } catch { /* 설치 정보가 없으면 아래에서 거부한다. */ }
  if (typeof pwsh !== 'string' || !path.isAbsolute(pwsh)) return Promise.reject(failed());
  const action = enabled === undefined ? 'status' : enabled ? 'on' : 'off';
  return new Promise((resolve, reject) => {
    const proc = spawn(pwsh, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, action, '-Json'], {
      env: { ...process.env, QUOTA_VIEW_HOME: home }, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], timeout: 20_000,
    });
    let out = '';
    proc.on('error', () => reject(failed()));
    proc.stdout.setEncoding('utf8').on('data', (chunk) => { out += chunk; });
    proc.on('close', (code) => {
      let now;
      try { now = JSON.parse(out).enabled; } catch { /* 아래에서 거부한다. */ }
      if (code !== 0 || typeof now !== 'boolean' || (enabled !== undefined && now !== enabled)) reject(failed());
      else resolve({ enabled: now });
    });
  });
}
