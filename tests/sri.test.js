const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { hash } = require('../tools/update_sri.js');
const ROOT = path.join(__dirname, '..');

for (const page of ['index.html', 'harness/index.html']) {
  const html = fs.readFileSync(path.join(ROOT, page), 'utf8');
  const scripts = [...html.matchAll(/<script src="([^"]+)"(?: integrity="([^"]*)")?><\/script>/g)];

  test(`${page}: every script has an integrity hash that matches the file`, () => {
    assert.ok(scripts.length > 0);
    for (const [, src, integrity] of scripts) {
      assert.ok(integrity, `${src} has no integrity attribute`);
      assert.equal(integrity, hash(path.join(ROOT, path.dirname(page), src)), `${src} hash is out of date`);
    }
  });

  test(`${page}: no scripts from other sites and no inline scripts`, () => {
    for (const [, src] of scripts) assert.ok(!/^https?:/.test(src), `${src} is third-party`);
    assert.ok(!/<script(?![^>]*\ssrc=)[^>]*>/.test(html), 'inline <script> found');
  });

  test(`${page}: Content Security Policy is present and strict`, () => {
    const csp = (html.match(/Content-Security-Policy" content="([^"]+)"/) || [])[1] || '';
    assert.match(csp, /default-src 'self'/);
    assert.match(csp, /script-src 'self' 'wasm-unsafe-eval';/);
    assert.ok(!/unsafe-inline|'unsafe-eval'/.test(csp), 'CSP allows inline or eval');
    assert.match(csp, /object-src 'none'/);
  });
}
