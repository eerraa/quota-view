import path from 'node:path';
import { readJson, writeAtomic } from './atomic-json.mjs';

const notesFile = (dataDir) => path.join(dataDir, 'notes.json');
/** 계정 메모. 고정 id로 찾는다. 읽지 못하면 메모만 비우고 잔여량은 그대로 보여 준다. */
export function readNotes(dataDir) {
  try {
    const { notes } = readJson(notesFile(dataDir));
    return notes && typeof notes === 'object' && !Array.isArray(notes) ? notes : {};
  } catch { return {}; }
}
/** 관리 화면에서만 부른다. 손상된 파일을 빈 값으로 덮어쓰지 않도록 여기서는 읽기 오류를 넘긴다. */
export function saveNote(dataDir, id, text) {
  let notes = {};
  try { notes = readJson(notesFile(dataDir)).notes ?? {}; } catch (e) { if (e.code !== 'ENOENT') throw new Error('notes.json을 읽을 수 없습니다'); }
  if (text) notes[id] = text; else delete notes[id];
  writeAtomic(notesFile(dataDir), JSON.stringify({ version: 1, notes }, null, 2));
}
