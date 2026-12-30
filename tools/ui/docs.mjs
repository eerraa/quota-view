import { saveNote } from '../../src/account-notes.mjs';
import { withDashboard } from './dashboard.mjs';

export function run(out) {
  return withDashboard(out, 'docs', check);
}

async function check({ until, js, size, shot, reload }, { dataDir }) {
  await until(`document.querySelectorAll('#rows .row').length===6`, '목록');
  saveNote(dataDir, 'openai-api-01', '제작팀'); saveNote(dataDir, 'openai-api-02', '개인 작업');
  await reload('메모', `document.querySelector('#api').textContent.includes('개인 작업')`); await js(`document.activeElement.blur()`);
  await size(1160, 700); await shot('dashboard', true); console.log('문서 이미지 생성');
}
