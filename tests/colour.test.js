const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../src/colour.js');

function solid(r, g, b, w = 200, h = 200, second) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    const c = second && x > w * 0.5 + 10 ? second : [r, g, b];
    data[i] = c[0]; data[i + 1] = c[1]; data[i + 2] = c[2]; data[i + 3] = 255;
  }
  return { data, width: w, height: h };
}
const top = (img) => C.analyse(img).colours[0].name;

test('primary colours', () => {
  assert.equal(top(solid(210, 25, 30)), 'red');
  assert.equal(top(solid(35, 85, 210)), 'blue');
  assert.equal(top(solid(40, 150, 60)), 'green');
  assert.equal(top(solid(245, 215, 40)), 'yellow');
});
test('navy is not called black', () => assert.equal(top(solid(25, 35, 85)), 'navy blue'));
test('neutrals are named by lightness, not tint', () => {
  assert.equal(top(solid(250, 250, 250)), 'white');
  assert.equal(top(solid(130, 128, 132)), 'grey');
  assert.equal(top(solid(15, 15, 15)), 'black');
});
test('a slightly warm white is still white or light grey, never a colour', () => {
  assert.match(top(solid(250, 240, 228)), /white|light grey/);
});
test('two colours are described as a mix', () => {
  const r = C.analyse(solid(25, 35, 85, 200, 200, [250, 250, 250]));
  assert.match(C.describe(r), /^Mostly (navy blue|white), with some (white|navy blue)\.$/);
});
test('one dominant colour', () => assert.equal(C.describe(C.analyse(solid(210, 25, 30))), 'It looks red.'));
