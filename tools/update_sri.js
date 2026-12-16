/*
 * Subresource Integrity: writes a SHA-384 hash of every script into the
 * <script integrity="..."> attributes of index.html and harness/index.html.
 * If a script file is altered (e.g. a compromised host or a tampered
 * library), the browser refuses to run it. tests/sri.test.js fails if any
 * hash is out of date, so CI catches unreviewed changes.
 *
 *   node tools/update_sri.js
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const ROOT = path.join(__dirname, '..');

function hash(file) {
  return 'sha384-' + crypto.createHash('sha384').update(fs.readFileSync(file)).digest('base64');
}

function update(htmlFile) {
  const dir = path.dirname(htmlFile);
  let html = fs.readFileSync(htmlFile, 'utf8');
  html = html.replace(/<script src="([^"]+)"(?: integrity="[^"]*")?><\/script>/g, (m, src) =>
    `<script src="${src}" integrity="${hash(path.join(dir, src))}"></script>`);
  fs.writeFileSync(htmlFile, html);
}

if (require.main === module) {
  ['index.html', 'harness/index.html'].forEach((f) => update(path.join(ROOT, f)));
  console.log('Integrity hashes updated.');
}
module.exports = { hash };
