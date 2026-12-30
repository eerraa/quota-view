import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { LABEL_MAX, publicText } from '../src/private-text.mjs';

test('Python과 같은 예제로 공개 문구를 검사한다', () => {
  const examples = JSON.parse(readFileSync(new URL('./private-text.json', import.meta.url), 'utf8'));
  for (const [i, {text, private: blocked}] of examples.entries()) {
    assert.equal(publicText(text), blocked ? null : text.trim(), `공통 예제 ${i + 1}`);
  }
  assert.equal(publicText('  메모  '), '메모');
  assert.equal(publicText(null), null);
  assert.equal(publicText('가'.repeat(LABEL_MAX)), '가'.repeat(LABEL_MAX));
  assert.equal(publicText('가'.repeat(LABEL_MAX + 1)), null);
});
