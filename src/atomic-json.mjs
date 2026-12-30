// JSON 파일의 공통 읽기와 원자적 교체. 같은 폴더의 임시 파일을 완성한 뒤 이름을 바꾼다.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const readJson = (file) => JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
export const isRecord = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

export function writeAtomic(file, text) {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, text, { mode: 0o600 });
  renameSync(tmp, file);
}
