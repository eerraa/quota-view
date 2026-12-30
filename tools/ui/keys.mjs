import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { saveNote } from '../../src/account-notes.mjs';
import { withDashboard } from './dashboard.mjs';

export function run(out) {
  return withDashboard(out, 'keys', check);
}

async function check({ until, names, text, reload, js, shot, scheme, widths, problems }, { allow, dataDir, usagePath, usage, sec, second, yesterday }) {
  await until("document.querySelectorAll('#api-rest li').length===6", 'API 연결');
  assert.deepEqual(await js("[...document.querySelectorAll('#api-rest .name')].map(n=>n.textContent)"),
    ['Claude API', 'Muse API', 'OpenAI API 01', 'OpenAI API 02', 'OpenAI 호환 API', 'Vertex API']);
  assert.equal((await names()).length, 2, 'API 키는 구독 목록에 없다');
  assert.doesNotMatch(await js("document.querySelector('#api').innerText"), /비용|이미지|42\.25|Coralbricks/, '권한이 없으면 이름만');
  allow({ showApi: true });
  await reload('사용량 권한 적용', "document.querySelectorAll('.images').length===1");
  assert.deepEqual(await js("['#api-rows .api-row:not(.api-head)','#api-rest li'].map(q=>document.querySelectorAll(q).length)"), [2, 4], '비용 칸은 OpenAI API에만 있다');
  assert.match(await text('#api'), /\$12\.45/); assert.match(await text('#api'), /235장.*요청 162회.*4장.*요청 3회/); assert.match(await text('#api'), /최근 사용량을 확인하지 못했습니다/);
  assert.match(await text('.c-today'), /집계 전/); assert.doesNotMatch(await text('#api'), /\$0/, '미집계 비용을 0달러로 표시하지 않는다');
  assert.match(await js("document.querySelector('.c-month .money').title"), /12\.44567/);
  assert.match(await text('#api-total'), /^확인하지 못한 비용이 있어/, '모르는 키가 있으면 합계를 만들지 않는다'); assert.equal(await js("document.getElementById('api-rest-title').hidden"), false);
  assert.equal(await js("document.querySelectorAll('.balance').length"), 1);
  assert.equal(await text('#api .name'), 'OpenAI API 01');  assert.match(await text('.balance'), /조직 잔액 \$42\.25/);
  allow({ showApi: true, showNotes: true }); await reload('가져오지 않은 메모', "!!document.querySelector('#api-rest')"); assert.doesNotMatch(await text('#api'), /coralbricks/i);
  saveNote(dataDir, 'openai-compatible-api-01', 'Coralbricks'); await reload('연결의 메모', "document.querySelector('#api-rest').textContent.includes('CoralbricksOpenAI 호환 API')");
  await shot('api-keys', true);
  const write = (o) => writeFileSync(usagePath, JSON.stringify({ ...usage, ...o }));
  write({ 1: { ...usage[1], balance: { usd: 0, recordedAt: sec } } }); await reload('잔액 0달러 표시', "document.querySelector('.balance')?.textContent.includes('$0.00')");
  write({ 1: { ...usage[1], balance: null } }); await reload('잔액 숨김', "!document.querySelector('.balance')"); assert.doesNotMatch(await text('#api'), /잔액/);
  const day = { images: 1, requests: 1, usd: .00004, partial: false };
  write({ 2: second({ ...day, usd: .0312 }, day) }); await reload('소액 표시', "document.querySelectorAll('.images').length===2");
  assert.match(await text('#api'), /\$0\.0312/); assert.match(await text('#api'), /\$0\.0001 미만/);
  assert.match(await text('#api-total'), /^집계 기준일이 달라/, '기준일이 다르면 합계를 만들지 않는다');
  write({ 2: second({ images: 1, requests: 1, usd: null, partial: true, reportedUsd: 2, costThrough: yesterday }, { ...day, usd: 0 }) });
  await reload('합계', "document.getElementById('api-total').textContent.includes('$14.45')"); assert.match(await js("document.querySelectorAll('.c-today')[1].textContent"), /\$0\.00/, '확인된 0달러는 0달러로 표시한다');
  assert.match(await text('#api-total'), /^OpenAI API 2개 합계 \$14\.45 \(\d+\/\d+까지\)$/);
  await shot('api-keys-monthly', true); await scheme('dark'); await shot('api-keys-dark', true); await widths('api-keys');
  allow({ showApi: true, accounts: ['claude'] }); await reload('접근 범위 변경', "document.getElementById('api').hidden"); assert.equal((await names()).length, 1);
  assert.equal(await js("document.querySelectorAll('#api-rows *, #api-rest *').length"), 0);
  assert.deepEqual(problems, []); console.log('통과  API 비용, 소액과 미집계 구분, 합계 조건, 권한 변경, 화면 폭');
}
