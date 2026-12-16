const test = require('node:test');
const assert = require('node:assert/strict');
const Q = require('../src/quality.js');

// Synthetic frames: fill(r,g,b) or a checkerboard "text-like" pattern.
function frame(w, h, fn) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const v = fn(x, y), i = (y * w + x) * 4;
    data[i] = data[i + 1] = data[i + 2] = v; data[i + 3] = 255;
  }
  return { data, width: w, height: h };
}
const sharp = frame(320, 240, (x, y) => ((x >> 2) + (y >> 2)) % 2 ? 230 : 30);
const dark = frame(320, 240, (x, y) => ((x >> 2) + (y >> 2)) % 2 ? 30 : 5);
const blank = frame(320, 240, () => 128);
const smooth = frame(320, 240, (x) => 60 + Math.round(120 * (0.5 + 0.5 * Math.sin(x / 40))));
const glare = frame(320, 240, (x, y) => (x > 100 && x < 200 && y > 60 && y < 160) ? 255 : ((x >> 2) + (y >> 2)) % 2 ? 200 : 40);

test('a sharp, well-lit frame passes', () => assert.equal(Q.assess(Q.metrics(sharp)).ok, true));
test('a dark frame is flagged', () => assert.deepEqual(Q.assess(Q.metrics(dark)).problems, ['too_dark']));
test('a blank surface is flagged as nothing visible', () =>
  assert.ok(Q.assess(Q.metrics(blank)).problems.includes('nothing_visible')));
test('a soft, low-detail frame is flagged as blurry', () =>
  assert.ok(Q.assess(Q.metrics(smooth)).problems.includes('blurry')));
test('a bright reflection is flagged as glare', () =>
  assert.ok(Q.assess(Q.metrics(glare)).problems.includes('glare')));

const word = (x0, y0, x1, y1, text = 'BEEF', confidence = 90) => ({ text, confidence, bbox: { x0, y0, x1, y1 } });

test('no words -> no_text', () =>
  assert.deepEqual(Q.textGuidance([], 1280, 720).problems, ['no_text']));
test('tiny text -> move closer', () =>
  assert.ok(Q.textGuidance([word(500, 300, 540, 310)], 1280, 720).problems.includes('too_small')));
test('text touching the left edge -> move left', () =>
  assert.ok(Q.textGuidance([word(0, 300, 200, 360)], 1280, 720).problems.includes('cut_left')));
test('text touching both sides -> move back', () =>
  assert.ok(Q.textGuidance([word(0, 300, 1280, 360)], 1280, 720).problems.includes('too_close')));
test('well-framed text has no problems', () =>
  assert.deepEqual(Q.textGuidance([word(400, 300, 800, 360)], 1280, 720).problems, []));

test('guidance joins short instructions, like the pitch mock-up', () => {
  assert.equal(Q.guidance(['too_small', 'blurry']), 'Move slightly closer and hold still.');
});
test('long instructions are spoken alone', () => {
  assert.match(Q.guidance(['too_dark', 'blurry']), /^It's too dark/);
});
