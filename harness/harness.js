/*
 * Feasibility harness: runs src/pipeline.js (the app's own code) over the
 * synthetic test set in testset/manifest.json and scores each answer.
 *
 * Outcome per image:
 *   correct  - the app answered, and the answer matches the ground truth
 *   declined - the app gave camera guidance instead of an answer (safe)
 *   wrong    - the app answered, but incorrectly (the failure that matters)
 *
 * The live app adds multi-frame agreement (a date must be read the same way on
 * 2 of 3 frames) on top of this single-image result, so live wrong-answer rates
 * should be lower than the figures here.
 */
(function () {
  'use strict';
  const VA = window.VA;
  const $ = (id) => document.getElementById(id);
  const el = { run: $('run'), csv: $('csv'), json: $('json'), status: $('status'), progress: $('progress'),
    results: $('results'), device: $('device'), summary: $('summary'), bars: $('bars'), wrong: $('wrong'),
    subset: $('subset'), tasks: $('tasks'), psm: $('psm'), ocrWidth: $('ocrWidth'), engine: $('engine') };
  let worker = null;
  let rows = [];
  let lastSummary = null;
  // Fixed "today" so dates in the test set are always judged the same way.
  const NOW = '2026-12-16';

  async function init() {
    worker = await Tesseract.createWorker('eng', 1, {
      workerPath: '../vendor/tesseract/worker.min.js', corePath: '../vendor/tesseract/core',
      langPath: '../vendor/tesseract/lang', workerBlobURL: false
    });
    el.run.disabled = false;
    el.run.textContent = 'Run tests';
  }

  // Same OCR adapter as the app (crop, zoom, grey, recognise).
  let psmOverride = null;
  let appOcr = null, paddleOcr = null, paddleReady = null;
  let callLog = [];
  async function ocr(frame, opts) {
    let res;
    if (el.engine.value === 'paddle') {
      if (!paddleOcr) {
        paddleReady = VA.ocr.paddleService('../');
        paddleOcr = VA.ocr.createPaddleOcr(() => paddleReady);
      }
      res = await paddleOcr(frame, opts);
    } else {
      if (!appOcr) appOcr = VA.ocr.createOcr(async () => worker);
      res = await appOcr(frame, psmOverride ? Object.assign({}, opts, { psm: psmOverride }) : opts);
    }
    const r = opts.region || { x: 0, y: 0, w: 1, h: 1 };
    callLog.push('[' + [r.x, r.y, r.w, r.h].map((v) => v.toFixed(2)).join(',') + ' x' + (opts.scale || 1).toFixed(2) + '] ' +
      res.lines.map((l) => l.text + '{' + Math.round(l.confidence) + '@' + ((l.bbox.x0 + l.bbox.x1) / 2).toFixed(2) + ',' + ((l.bbox.y0 + l.bbox.y1) / 2).toFixed(2) + '}').join(' | '));
    return res;
  }

  // Direct single-line reads (dates), PaddleOCR only, as in the app.
  let lineReader = null;
  async function readLine(frame, opts) {
    if (!lineReader) lineReader = VA.ocr.createPaddleLineReader(() => paddleReady);
    const res = await lineReader(frame, opts);
    const r = opts.region;
    for (const x of [].concat(res)) {
      callLog.push('<line ' + [r.x, r.y, r.w, r.h].map((v) => v.toFixed(2)).join(',') + ' join' + x.join + ' tilt' + (x.angle || 0) + '> ' +
        x.text + '{' + x.confidence + '}');
    }
    return res;
  }

  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = src;
    });
  }

  function frameFrom(img, maxW) {
    // Full-resolution copy, as the app keeps from the camera (used for zooming in).
    const source = document.createElement('canvas');
    source.width = img.naturalWidth; source.height = img.naturalHeight;
    source.getContext('2d').drawImage(img, 0, 0);
    const full = document.createElement('canvas');
    const s = Math.min(1, maxW / Math.max(img.naturalWidth, img.naturalHeight));
    full.width = Math.round(img.naturalWidth * s); full.height = Math.round(img.naturalHeight * s);
    full.getContext('2d').drawImage(img, 0, 0, full.width, full.height);
    const small = document.createElement('canvas');
    const ss = 320 / Math.max(img.naturalWidth, img.naturalHeight);
    small.width = Math.round(img.naturalWidth * ss); small.height = Math.round(img.naturalHeight * ss);
    const sctx = small.getContext('2d', { willReadFrequently: true });
    sctx.drawImage(img, 0, 0, small.width, small.height);
    return { canvas: full, source, sourceWidth: source.width, sourceHeight: source.height, small: sctx.getImageData(0, 0, small.width, small.height), width: full.width, height: full.height };
  }

  const letters = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  function similarity(a, b) { // 1 - normalised edit distance
    const m = a.length, n = b.length;
    if (!m && !n) return 1;
    const d = Array.from({ length: m + 1 }, (_, i) => [i]);
    for (let j = 1; j <= n; j++) d[0][j] = j;
    for (let i = 1; i <= m; i++) for (let j = 1; j <= n; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    return 1 - d[m][n] / Math.max(m, n);
  }

  function score(item, r) {
    const exp = item.expected;
    // No use-by or best-before date on the pack (only a sell-by date): the
    // right answer is to say so, not to give a date.
    if (item.task === 'date' && exp.iso === null) {
      return { outcome: r.kind === 'reading' ? 'wrong' : 'correct', answered: r.message || '(nothing found)' };
    }
    if (r.kind !== 'reading') return { outcome: 'declined', answered: r.message || '(nothing found)' };
    let ok = false;
    if (item.task === 'date') ok = r.key === exp.iso;
    if (item.task === 'colour') ok = exp.colours.includes(r.key);
    if (item.task === 'sign' || item.task === 'read') {
      // The expected words must be there; extra stray characters are tolerated.
      const got = letters(r.data.text), want = letters(exp.text);
      ok = got.includes(want) || similarity(got, want) >= 0.9;
    }
    return { outcome: ok ? 'correct' : 'wrong', answered: r.message };
  }

  async function run() {
    el.run.disabled = true; el.csv.disabled = true; el.json.disabled = true;
    psmOverride = el.psm.value === 'auto' ? null : el.psm.value;
    const dir = { realistic: 'testset-real/', user: 'testset-user/', dot: 'testset-dot/' }[el.subset.value] || 'testset/';
    const manifest = await (await fetch(dir + 'manifest.json')).json();
    let items = manifest.items;
    if (el.tasks.value !== 'all') items = items.filter((i) => i.task === el.tasks.value);
    if (el.subset.value === 'quick') items = items.filter((i) => i.level === 0 || i.level === 2);
    rows = [];
    el.progress.hidden = false; el.progress.max = items.length; el.progress.value = 0;
    const maxW = parseInt(el.ocrWidth.value, 10);
    const started = performance.now();

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      el.status.textContent = 'Testing ' + (i + 1) + ' of ' + items.length + ': ' + item.file;
      const img = await loadImage(dir + item.file);
      const frame = frameFrom(img, maxW);
      const q = VA.intent.classify(item.question);
      const t0 = performance.now();
      callLog = [];
      const deps = { ocr, detect: async () => [] };
      if (el.engine.value === 'paddle') deps.readLine = readLine;
      const r = await VA.pipeline.analyse(q, frame, deps,
        { now: NOW, photo: item.capture === 'photo' });
      const totalMs = performance.now() - t0;
      const s = score(item, r);
      rows.push({
        file: item.file, task: item.task, condition: item.condition, level: item.level, setting: item.setting,
        expected: item.expected.iso === null ? '(none: no use-by or best-before)' : (item.expected.iso || item.expected.text || item.expected.name),
        outcome: s.outcome, answered: s.answered, guidance: (r.problems || []).join(' '),
        quality_ms: r.timings.qualityMs, ocr_ms: r.timings.ocrMs || 0, passes: r.timings.passes || 0, total_ms: Math.round(totalMs),
        brightness: r.metrics.brightness, sharpness: r.metrics.sharpness, glare: r.metrics.glare,
        ocr_text: ((r.data && r.data.text) || '').replace(/\s+/g, ' ').slice(0, 120),
        ocr_calls: callLog.join(' || ')
      });
      el.progress.value = i + 1;
      if (i % 10 === 0) await new Promise((res) => setTimeout(res, 0));
    }
    const mins = ((performance.now() - started) / 60000).toFixed(1);
    el.status.textContent = 'Done: ' + items.length + ' images in ' + mins + ' minutes.';
    render();
    el.run.disabled = false; el.csv.disabled = false; el.json.disabled = false;
    return lastSummary;
  }

  function stats(list) {
    const n = list.length;
    const c = list.filter((r) => r.outcome === 'correct').length;
    const d = list.filter((r) => r.outcome === 'declined').length;
    const w = list.filter((r) => r.outcome === 'wrong').length;
    const t = list.map((r) => r.total_ms).sort((a, b) => a - b);
    const mean = t.reduce((a, b) => a + b, 0) / (n || 1);
    return { n, correct: c, declined: d, wrong: w,
      correctPct: pct(c, n), declinedPct: pct(d, n), wrongPct: pct(w, n),
      meanMs: Math.round(mean), p95Ms: t.length ? t[Math.min(n - 1, Math.floor(0.95 * n))] : 0 };
  }
  function pct(a, n) { return n ? Math.round((a / n) * 1000) / 10 : 0; }

  function render() {
    el.results.hidden = false;
    el.device.textContent = 'Device: ' + navigator.userAgent + ' | CPU threads: ' + (navigator.hardwareConcurrency || '?') +
      ' | OCR engine ' + el.engine.value + ', Tesseract page mode ' + el.psm.value + ', width ' + el.ocrWidth.value + ' px | ' + new Date().toISOString();
    const tasks = [...new Set(rows.map((r) => r.task))];
    const tb = el.summary.tBodies[0]; tb.innerHTML = '';
    const summary = { device: navigator.userAgent, engine: el.engine.value, psm: el.psm.value, ocrWidth: el.ocrWidth.value,
      subset: el.subset.value, when: new Date().toISOString(), tasks: {} };
    for (const task of tasks.concat(['all'])) {
      const list = task === 'all' ? rows : rows.filter((r) => r.task === task);
      const s = stats(list);
      summary.tasks[task] = { overall: s, byCondition: {} };
      const tr = document.createElement('tr');
      [task, s.n, s.correctPct + '%', s.declinedPct + '%', s.wrongPct + '%', (s.meanMs / 1000).toFixed(2) + ' s',
        (s.p95Ms / 1000).toFixed(2) + ' s'].forEach((v) => { const td = document.createElement('td'); td.textContent = v; tr.appendChild(td); });
      tb.appendChild(tr);
    }

    el.bars.innerHTML = '';
    for (const task of tasks) {
      const g = document.createElement('div'); g.className = 'group';
      const h = document.createElement('h3'); h.textContent = task; g.appendChild(h);
      const conds = [...new Set(rows.filter((r) => r.task === task).map((r) => r.condition + '|' + r.level))];
      for (const key of conds) {
        const [cond, level] = key.split('|');
        const s = stats(rows.filter((r) => r.task === task && r.condition === cond && String(r.level) === level));
        summary.tasks[task].byCondition[cond + (level !== '0' ? ' ' + level : '')] = s;
        const row = document.createElement('div'); row.className = 'barrow';
        row.innerHTML = '<span></span><div class="bar" role="img"></div><span></span>';
        row.children[0].textContent = cond + (level !== '0' ? ' (strength ' + level + ')' : '');
        row.children[1].setAttribute('aria-label', s.correctPct + '% correct, ' + s.declinedPct + '% declined, ' + s.wrongPct + '% wrong');
        [['ok', s.correctPct], ['dec', s.declinedPct], ['bad', s.wrongPct]].forEach(([c, v]) => {
          const span = document.createElement('span'); span.className = c; span.style.width = v + '%'; row.children[1].appendChild(span);
        });
        row.children[2].textContent = s.correctPct + '% / ' + s.wrongPct + '% wrong';
        g.appendChild(row);
      }
      el.bars.appendChild(g);
    }

    const wb = el.wrong.tBodies[0]; wb.innerHTML = '';
    rows.filter((r) => r.outcome === 'wrong').forEach((r) => {
      const tr = document.createElement('tr');
      [r.file, r.expected, r.answered].forEach((v) => { const td = document.createElement('td'); td.textContent = v; tr.appendChild(td); });
      wb.appendChild(tr);
    });
    if (!wb.children.length) wb.innerHTML = '<tr><td colspan="3">None.</td></tr>';
    lastSummary = summary;
  }

  function download(name, text, type) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type }));
    a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  function toCsv() {
    const cols = Object.keys(rows[0]);
    const esc = (v) => { const s = String(v ?? ''); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
    return ['# ' + navigator.userAgent, cols.join(',')].concat(rows.map((r) => cols.map((c) => esc(r[c])).join(','))).join('\n');
  }

  el.run.addEventListener('click', run);
  el.csv.addEventListener('click', () => download('visual-assistant-harness.csv', toCsv(), 'text/csv'));
  el.json.addEventListener('click', () => download('visual-assistant-harness-summary.json', JSON.stringify(lastSummary, null, 2), 'application/json'));
  window.harness = { run, rows: () => rows, summary: () => lastSummary, ready: () => !el.run.disabled };
  init().catch((e) => { el.status.textContent = 'Could not load OCR: ' + e.message; console.error(e); });
})();
