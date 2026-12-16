const test = require('node:test');
const assert = require('node:assert/strict');
const A = require('../src/answer.js');

test('answers only after 2 matching readings out of 3', () => {
  const c = new A.Consensus({ required: 2, window: 3, maxAttempts: 8 });
  assert.equal(c.add('2026-09-18', 'x').status, 'pending');
  assert.equal(c.add('2026-08-18', 'y').status, 'pending'); // a misread
  const r = c.add('2026-09-18', 'x');
  assert.equal(r.status, 'answer');
  assert.equal(r.key, '2026-09-18');
});
test('old readings fall out of the window', () => {
  const c = new A.Consensus({ required: 2, window: 2, maxAttempts: 8 });
  c.add('a'); c.add(null);
  assert.equal(c.add('a').status, 'pending'); // window is [null, a]
});
test('gives up honestly instead of guessing', () => {
  const c = new A.Consensus({ required: 2, window: 3, maxAttempts: 3 });
  c.add('a'); c.add('b');
  assert.equal(c.add(null).status, 'give_up');
});
test('date answers are worded as readings', () => {
  const d = { label: 'use by', iso: '2026-09-18' };
  assert.equal(A.dateAnswer(d, '18 September 2026'), 'The use by date appears to read 18 September 2026.');
  assert.equal(A.dateAnswer({ label: null }, '18 September 2026'), 'The printed date appears to read 18 September 2026.');
});
test('cleanText drops OCR noise lines', () => {
  assert.equal(A.cleanText('HIGH STREET\n~;/|\\ -\nW1'), 'HIGH STREET. W1');
});
test('cleanText shortens long text', () => {
  const t = A.cleanText('word '.repeat(200), 50);
  assert.ok(t.length < 90 && t.endsWith('there is more text.'));
});
