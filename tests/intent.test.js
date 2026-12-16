const test = require('node:test');
const assert = require('node:assert/strict');
const { classify } = require('../src/intent.js');

const cases = [
  ['What is the best-before date on this beef?', 'date'],
  ['When does this go off?', 'date'],
  ['Read me the use by date', 'date'],
  ['What does this sign say?', 'sign'],
  ['Is there a bus stop sign here?', 'sign'],
  ['Read the ingredients', 'read'],
  ['What does the label say?', 'read'],
  ['What colour is this t-shirt?', 'colour'],
  ['What color are these socks', 'colour'],
  ['What is this?', 'identify'],
  ['What am I holding?', 'identify'],
  ['Where is my mug?', 'find'],
  ['Help', 'help'],
  ['What is the weather like?', 'unknown'],
  ['', 'unknown']
];

for (const [q, task] of cases) {
  test(`"${q}" -> ${task}`, () => assert.equal(classify(q).task, task));
}

test('find maps synonyms to model classes', () => {
  assert.equal(classify('Where is my mug?').target, 'cup');
  assert.equal(classify('find my mobile phone').target, 'cell phone');
  assert.equal(classify('where is the telly remote').target, 'remote');
});

test('find reports objects the model cannot detect, instead of searching forever', () => {
  const r = classify('Can you find my keys?');
  assert.equal(r.task, 'find');
  assert.equal(r.supported, false);
});

test('a bare object name is treated as a find request', () => {
  const r = classify('my phone?');
  assert.equal(r.task, 'find');
  assert.equal(r.target, 'cell phone');
});

test('colour wins over other keywords ("what colour is this sign")', () => {
  assert.equal(classify('what colour is this sign').task, 'colour');
});
