const test = require('node:test');
const assert = require('node:assert/strict');
const { extractDates, pickPrimary, spoken } = require('../src/dates.js');
const D = require('../src/dates.js');
const NOW = '2026-12-16';
const primary = (t) => pickPrimary(extractDates(t, { now: NOW }));

const formats = [
  ['USE BY 18 SEP 2026', '2026-09-18'],
  ['BB 18/09/26', '2026-09-18'],
  ['Best before 18.09.2026', '2026-09-18'],
  ['18SEP26', '2026-09-18'],
  ['18th September 2026', '2026-09-18'],
  ['EXP 2027-03-01', '2027-03-01'],
  ['use by 3-1-27', '2027-01-03']
];
for (const [text, iso] of formats) {
  test(`reads "${text}"`, () => assert.equal(primary(text).iso, iso));
}

test('UK order: 05/06/27 is 5 June, not May 6', () => {
  assert.equal(primary('BB 05/06/27').iso, '2027-06-05');
});

test('corrects common OCR misreads (O for 0, B for 8)', () => {
  assert.equal(primary('BB 18/O9/2O26').iso, '2026-09-18');
  assert.equal(primary('USE BY 1B SEP 2O26').iso, '2026-09-18');
});

test('misread corrections lower the confidence', () => {
  assert.ok(primary('BB 18/O9/2O26').confidence < primary('BB 18/09/2026').confidence);
});

test('month-only dates (best before end)', () => {
  const d = primary('BEST BEFORE END JUN 2027');
  assert.equal(d.precision, 'month');
  assert.equal(d.label, 'best before end');
  assert.equal(spoken(d), 'the end of June 2027');
});

test('prefers use-by over display-until and packed-on dates', () => {
  assert.equal(primary('DISPLAY UNTIL 20/12/26 USE BY 22/12/26').iso, '2026-12-22');
  assert.equal(primary('PACKED ON 10/09/26 BEST BEFORE 18/09/26').iso, '2026-09-18');
});

test('rejects impossible dates', () => {
  assert.equal(primary('31/02/2027'), null);
  assert.equal(primary('13/25/2026'), null);
});

test('ignores prices and times', () => {
  assert.equal(primary('Price £3.50 at 12:30'), null);
});

test('no year printed: next occurrence, and flagged', () => {
  const d = primary('BEST BEFORE 9 JAN');
  assert.equal(d.iso, '2027-01-09');
  assert.equal(d.yearInferred, true);
  assert.equal(spoken(d), '9 January');
});

test('implausibly distant dates get low confidence', () => {
  assert.ok(primary('USE BY 18/09/2061').confidence < 0.6);
});

test('spoken form', () => {
  assert.equal(spoken(primary('USE BY 18 SEP 2026')), '18 September 2026');
});

test('one misread letter in a month is corrected when unambiguous', () => {
  assert.equal(primary('USE BY 18 SKP 2026').iso, '2026-09-18');
  assert.equal(primary('18 JUM 2026'), null); // JUN or JUL? left alone
});

test('month-only date after a slightly misread label', () => {
  assert.equal(primary('BEST BEFORE ENp JUN 2027').iso, '2027-06');
});

test('a misread day before the month is not turned into a month-only date', () => {
  const d = primary('USE BY 0 JAN 2027');
  assert.ok(!d || d.confidence < 0.65);
});

test('a year cut off after the month is not read as "no year printed"', () => {
  const d = primary('USE BY 2 DEC 2');
  assert.ok(!d || d.confidence < 0.65);
  assert.ok(primary('22 MAY L8045410').confidence >= 0.65); // milk: genuinely no year
});

test('sell-by, display-until and production dates are recognised but never chosen', () => {
  const now = '2026-12-16';
  for (const t of ['SELL BY 10 JAN 2027', 'DISPLAY UNTIL 05 FEB 2027', 'PROD 01/12/26', 'MFG 01/12/26']) {
    const all = D.extractDates(t, { now });
    assert.equal(D.pickPrimary(all), null, t);
    assert.equal(D.excluded(all).length, 1, t);
  }
  assert.equal(D.pickPrimary(D.extractDates('PROD 01/12/26\nEXP 01/12/27', { now })).iso, '2027-12-01');
  assert.equal(D.pickPrimary(D.extractDates('SELL BY 10 JAN\nUSE BY 12 JAN 2027', { now })).iso, '2027-01-12');
});

test('separators misread on dot-matrix print are accepted', () => {
  const now = '2026-12-16';
  assert.equal(D.pickPrimary(D.extractDates('27/12-24', { now })).iso, '2024-12-27');
  assert.equal(D.pickPrimary(D.extractDates('EXP 2027,08.30', { now })).iso, '2027-08-30');
  assert.equal(D.pickPrimary(D.extractDates('BEST BEFORE 09--10-2027', { now })).iso, '2027-10-09');
});

test('a date with a lost digit is never trusted on its own', () => {
  const d = D.pickPrimary(D.extractDates('BEST BEFORE 09-1 -2027', { now: '2026-12-16' }));
  assert.ok(d.confidence < 0.6);
});

test('repair: an impossible date one dot-matrix misread away from exactly one real date', () => {
  const d = D.pickPrimary(D.extractDates('2027.09.38', { now: '2026-12-16', repair: true }));
  assert.equal(d.iso, '2027-09-30');
  assert.ok(d.repaired && d.confidence < 0.6, 'a repair is only a low-confidence candidate');
  assert.equal(D.pickPrimary(D.extractDates('2027.09.38', { now: '2026-12-16' })), null, 'no repair unless asked');
  assert.equal(D.pickPrimary(D.extractDates('30/13/27', { now: '2026-12-16', repair: true })), null, 'no single-digit repair exists: none');
});

test('misread shop labels are still recognised (so their dates are never the answer)', () => {
  const now = '2026-12-16';
  for (const t of ['DISFLAY UNTIL 05 FEB 2027', 'DISPLAY UNTL 05 FEB 2027', '5ELL BY 10 JAN 2027']) {
    assert.equal(D.pickPrimary(D.extractDates(t, { now })), null, t);
  }
});
