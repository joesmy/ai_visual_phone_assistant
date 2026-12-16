const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../src/pipeline.js');
const { classify } = require('../src/intent.js');

function img(w, h, fn) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const v = fn(x, y), i = (y * w + x) * 4;
    data[i] = data[i + 1] = data[i + 2] = v; data[i + 3] = 255;
  }
  return { data, width: w, height: h };
}
const goodSmall = img(180, 320, (x, y) => ((x >> 2) + (y >> 2)) % 2 ? 230 : 30);
const darkSmall = img(180, 320, () => 10);
const frame = (small) => ({ canvas: {}, source: {}, sourceWidth: 1080, sourceHeight: 1920, small, width: 1080, height: 1920 });
// A line of text in frame coordinates (0-1); 0.02 of 1920 px = 38 px tall.
const L = (text, x0, y0, x1, y1 = y0 + 0.02, confidence = 92) =>
  ({ text, confidence, bbox: { x0, y0, x1, y1 }, words: text.split(' ').map((t) => ({ text: t, confidence, bbox: { x0, y0, x1, y1 } })) });

// Fake OCR: returns pass-1 lines, then (if asked to zoom) zoom lines. Records calls.
function fakeOcr(pass1, zoom) {
  const calls = [];
  return { calls, ocr: async (f, o) => { calls.push(o); return { lines: calls.length === 1 ? pass1 : (zoom || []) }; } };
}
const date = classify('best before date?');

test('a dark frame gets guidance and never reaches OCR (saves time)', async () => {
  const f = fakeOcr([]);
  const r = await P.analyse(date, frame(darkSmall), { ocr: f.ocr, detect: async () => [] });
  assert.equal(r.kind, 'guidance');
  assert.equal(f.calls.length, 0);
});

test('a clear label is answered from the first pass', async () => {
  const f = fakeOcr([L('BEEF MINCE', 0.3, 0.4, 0.7), L('USE BY 18 SEP 2026', 0.3, 0.5, 0.7)]);
  const r = await P.analyse(date, frame(goodSmall), { ocr: f.ocr }, { now: '2026-12-16' });
  assert.equal(r.kind, 'reading');
  assert.equal(r.message, 'The use by date appears to read 18 September 2026.');
  assert.equal(f.calls.length, 1);
});

test('text on other items at the edges is ignored (bug from phone testing)', async () => {
  const f = fakeOcr([L('BEST BEFORE 01/01/27', 0.0, 0.02, 0.3), L('USE BY 18 SEP 2026', 0.35, 0.5, 0.65)]);
  const r = await P.analyse(date, frame(goodSmall), { ocr: f.ocr }, { now: '2026-12-16' });
  assert.equal(r.key, '2026-09-18');
});

test('small print: zooms in on the "BEST BEFORE" line and reads it', async () => {
  const f = fakeOcr([L('SEMI SKIMMED MILK', 0.4, 0.45, 0.6, 0.456), L('BEST BEFORE 2l/I2', 0.4, 0.5, 0.55, 0.505, 40)],
    [L('BEST BEFORE 21/12/26', 0.4, 0.5, 0.55, 0.505)]);
  const r = await P.analyse(date, frame(goodSmall), { ocr: f.ocr }, { now: '2026-12-16' });
  assert.equal(r.kind, 'reading');
  assert.equal(r.key, '2026-12-21');
  assert.equal(f.calls.length, 3, 'pass 1, zoom, and a second zoom size to confirm');
  const z = f.calls[1];
  assert.ok(z.scale > 1, 'zoom pass enlarges the text');
  assert.ok(z.region.y < 0.5 && z.region.y + z.region.h > 0.505, 'zoom region covers the date line');
});

test('a zoomed date is refused if the two zoom sizes disagree (misread digit)', async () => {
  const calls = [];
  const replies = [[L('BEST BEFORE 2l/I2', 0.4, 0.5, 0.55, 0.505, 40)], [L('BEST BEFORE 21/12/26', 0.4, 0.5, 0.55, 0.505)],
    [L('BEST BEFORE 27/12/26', 0.4, 0.5, 0.55, 0.505)]];
  const ocr = async (f, o) => { calls.push(o); return { lines: replies[calls.length - 1] }; };
  const r = await P.analyse(date, frame(goodSmall), { ocr }, { now: '2026-12-16' });
  assert.equal(r.kind, 'guidance');
});

test('text with no date asks the user to turn the item', async () => {
  const f = fakeOcr([L('BEEF MINCE', 0.3, 0.5, 0.7)], [L('BEEF MINCE', 0.3, 0.5, 0.7)]);
  const r = await P.analyse(date, frame(goodSmall), { ocr: f.ocr });
  assert.equal(r.kind, 'guidance');
  assert.deepEqual(r.problems, ['no_date']);
});

test('a still photo gets photo wording', async () => {
  const f = fakeOcr([], []);
  const r = await P.analyse(date, frame(goodSmall), { ocr: f.ocr }, { photo: true });
  assert.match(r.message, /photo/);
});

test('a sign is read from the block in the middle, not the poster beside it', async () => {
  const f = fakeOcr([L('FRESH OFFERS', 0.0, 0.1, 0.25, 0.13), L('TOILETS', 0.35, 0.48, 0.65, 0.53)]);
  const r = await P.analyse(classify('what does this sign say'), frame(goodSmall), { ocr: f.ocr });
  assert.equal(r.kind, 'reading');
  assert.equal(r.message, 'The sign appears to say: TOILETS');
});

test('a sign running off the edge gets a direction, not an answer', async () => {
  const f = fakeOcr([L('HIGH STRE', 0.5, 0.5, 1.0, 0.54)], [L('HIGH STRE', 0.5, 0.5, 1.0, 0.54)]);
  const r = await P.analyse(classify('read the sign'), frame(goodSmall), { ocr: f.ocr });
  assert.equal(r.kind, 'guidance');
  assert.ok(r.problems.includes('cut_right'));
});

test('lines close together form one block; distant lines do not', () => {
  const b = P.blocks([L('HIGH', 0.4, 0.5, 0.6), L('STREET', 0.4, 0.52, 0.6), L('OTHER', 0.0, 0.9, 0.1)]);
  assert.equal(b.length, 2);
});

test('a date with no year is answered when only a heading runs off the edge', async () => {
  const f = fakeOcr([L('BRITISH MILK', 0.3, 0.3, 0.95), L('22 MAY L8045410', 0.3, 0.55, 0.7)]);
  const r = await P.analyse(date, frame(goodSmall), { ocr: f.ocr }, { now: '2026-12-16' });
  assert.equal(r.kind, 'reading');
  assert.equal(r.message, 'The printed date appears to read 22 May. No year is printed.');
});

test('read text: every clear line, top to bottom; unclear lines skipped (bug from phone testing)', async () => {
  const f = fakeOcr([L('WHOLE', 0.3, 0.2, 0.7), L('BRITISH MILK', 0.3, 0.3, 0.98), L('thse byb iep', 0.3, 0.45, 0.6, 0.47, 55),
    L('22 MAY L8045410', 0.3, 0.55, 0.7)]);
  const r = await P.analyse(classify('read the text'), frame(goodSmall), { ocr: f.ocr });
  assert.equal(r.kind, 'reading');
  assert.equal(r.message, 'It says: WHOLE. BRITISH MILK. 22 MAY L8045410. Some text continues off the edge of the view.');
});
