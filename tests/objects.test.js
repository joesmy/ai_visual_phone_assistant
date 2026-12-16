const test = require('node:test');
const assert = require('node:assert/strict');
const O = require('../src/objects.js');
const W = 640, H = 480;
const det = (cls, x, y, w, h, score = 0.8) => ({ class: cls, score, bbox: [x, y, w, h] });

test('finds the requested object and says where it is', () => {
  const r = O.find([det('cup', 20, 200, 80, 80), det('bottle', 300, 200, 60, 120)], 'cup', W, H);
  assert.equal(r.found, true);
  assert.match(r.sentence, /^I can see a cup on your left/);
});
test('centred object is straight ahead', () => {
  assert.match(O.find([det('bottle', 290, 200, 60, 80)], 'bottle', W, H).sentence, /straight ahead/);
});
test('uses an before vowels', () => {
  assert.match(O.find([det('apple', 290, 200, 60, 60)], 'apple', W, H).sentence, /^I can see an apple/);
});
test('low-confidence detections are ignored', () => {
  assert.equal(O.find([det('cup', 290, 200, 60, 60, 0.3)], 'cup', W, H).found, false);
});
test('identify lists household objects, biggest and most central first', () => {
  const r = O.identify([det('book', 10, 10, 50, 50), det('laptop', 200, 120, 260, 220), det('car', 300, 0, 100, 50)], W, H);
  assert.equal(r.sentence, 'I can see a laptop and a book. The laptop is in the centre.');
});
test('identify ignores classes outside the household scope', () => {
  assert.equal(O.identify([det('car', 200, 120, 200, 200)], W, H).found, false);
});
