const test = require('node:test');
const assert = require('node:assert/strict');
const { analyse } = require('../src/pipeline.js');
const { classify } = require('../src/intent.js');

function img(w, h, fn) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const v = fn(x, y), i = (y * w + x) * 4;
    data[i] = data[i + 1] = data[i + 2] = v; data[i + 3] = 255;
  }
  return { data, width: w, height: h };
}
const goodSmall = img(320, 240, (x, y) => ((x >> 2) + (y >> 2)) % 2 ? 230 : 30);
const darkSmall = img(320, 240, () => 10);
const frame = (small) => ({ canvas: {}, small, width: 1280, height: 960 });
const word = (text, x0, y0, x1, y1, confidence = 92) => ({ text, confidence, bbox: { x0, y0, x1, y1 } });
let ocrCalls = 0;
const deps = (text, words) => ({
  ocr: async () => { ocrCalls++; return { text, words }; },
  detect: async () => []
});

test('a dark frame gets guidance and never reaches OCR (saves time)', async () => {
  ocrCalls = 0;
  const r = await analyse(classify('best before date?'), frame(darkSmall), deps('', []));
  assert.equal(r.kind, 'guidance');
  assert.equal(ocrCalls, 0);
});

test('a clear label gives a date reading', async () => {
  const words = [word('USE', 400, 400, 470, 450), word('BY', 480, 400, 520, 450), word('18', 540, 400, 580, 450),
    word('SEP', 590, 400, 660, 450), word('2026', 670, 400, 760, 450)];
  const r = await analyse(classify('best before date?'), frame(goodSmall), deps('USE BY 18 SEP 2026', words), { now: '2026-12-16' });
  assert.equal(r.kind, 'reading');
  assert.equal(r.key, '2026-09-18');
  assert.equal(r.message, 'The use by date appears to read 18 September 2026.');
});

test('text with no date asks the user to turn the item', async () => {
  const r = await analyse(classify('best before date?'), frame(goodSmall),
    deps('BEEF MINCE', [word('BEEF', 400, 400, 520, 450), word('MINCE', 540, 400, 700, 450)]));
  assert.equal(r.kind, 'guidance');
  assert.deepEqual(r.problems, ['no_date']);
});

test('a date cut off at the edge gets a direction, not an answer', async () => {
  const r = await analyse(classify('read the sign'), frame(goodSmall),
    deps('HIGH STRE', [word('HIGH', 900, 400, 1100, 480), word('STRE', 1120, 400, 1280, 480)]));
  assert.equal(r.kind, 'guidance');
  assert.ok(r.problems.includes('cut_right'));
});

test('a readable sign is read', async () => {
  const r = await analyse(classify('what does this sign say'), frame(goodSmall),
    deps('HIGH STREET\nW1', [word('HIGH', 300, 400, 500, 480), word('STREET', 520, 400, 900, 480), word('W1', 600, 500, 660, 540)]));
  assert.equal(r.kind, 'reading');
  assert.equal(r.message, 'The sign appears to say: HIGH STREET. W1');
});
