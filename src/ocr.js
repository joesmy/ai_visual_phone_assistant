/*
 * Visual Assistant: OCR adapter (browser only).
 *
 * Two engines share one interface: PaddleOCR (default, below) and
 * Tesseract.js (fallback for browsers without WebAssembly SIMD).
 * Wraps a Tesseract.js worker. Each call reads one region of the
 * full-resolution frame, so the pipeline can "zoom in" on small print
 * without losing detail:
 *   crop region (0-1 frame coordinates) -> scale -> grey -> recognise
 * Word and line boxes come back in frame coordinates (0-1), whatever the zoom.
 *
 * Used by both the app and the harness, so both run identical OCR.
 */
(function (root) {
  'use strict';

  function createOcr(getWorker, options) {
    const maxSide = (options && options.maxSide) || 2000;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    let currentPsm = null;

    return async function ocr(frame, o) {
      const opts = o || {};
      const worker = await getWorker();
      const psm = opts.psm || '11';
      if (psm !== currentPsm) {
        await worker.setParameters({ tessedit_pageseg_mode: psm });
        currentPsm = psm;
      }
      const sw = frame.sourceWidth, sh = frame.sourceHeight;
      const r = opts.region || { x: 0, y: 0, w: 1, h: 1 };
      const px = {
        x: Math.round(r.x * sw), y: Math.round(r.y * sh),
        w: Math.max(1, Math.round(r.w * sw)), h: Math.max(1, Math.round(r.h * sh))
      };
      const scale = Math.min(opts.scale || 1, maxSide / Math.max(px.w, px.h));
      canvas.width = Math.max(1, Math.round(px.w * scale));
      canvas.height = Math.max(1, Math.round(px.h * scale));
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(frame.source, px.x, px.y, px.w, px.h, 0, 0, canvas.width, canvas.height);
      // Grey image: Tesseract reads coloured text more reliably. A zoomed crop
      // that is mostly dark (white lettering on a dark sign) is inverted,
      // because Tesseract expects dark text on a light background.
      const img = root.VA.quality.greyInPlace(ctx.getImageData(0, 0, canvas.width, canvas.height));
      if (opts.autoInvert) {
        let sum = 0;
        for (let j = 0; j < img.data.length; j += 16) sum += img.data[j];
        if (sum / (img.data.length / 16) < 110) {
          for (let j = 0; j < img.data.length; j += 4) img.data[j] = img.data[j + 1] = img.data[j + 2] = 255 - img.data[j];
        }
      }
      ctx.putImageData(img, 0, 0);

      const { data } = await worker.recognize(canvas, {}, { text: true, blocks: true });
      const map = (b) => ({
        x0: r.x + (b.x0 / canvas.width) * r.w, x1: r.x + (b.x1 / canvas.width) * r.w,
        y0: r.y + (b.y0 / canvas.height) * r.h, y1: r.y + (b.y1 / canvas.height) * r.h
      });
      const words = [], lines = [];
      for (const b of data.blocks || []) for (const p of b.paragraphs) for (const l of p.lines) {
        const lw = l.words.map((w) => ({ text: w.text, confidence: w.confidence, bbox: map(w.bbox) }));
        words.push(...lw);
        lines.push({ text: l.text.trim(), confidence: l.confidence, bbox: map(l.bbox), words: lw });
      }
      return { text: data.text || '', words, lines, region: r, scale, pixels: canvas.width * canvas.height };
    };
  }

  /*
   * PaddleOCR (PP-OCRv5, English) through ONNX Runtime: the default engine.
   * It finds text lines with a detection network, then reads each line with a
   * recognition network. Measured on real photos, it reads dot-matrix dates
   * and whole lines that Tesseract misses or breaks into fragments.
   * Same interface as the Tesseract adapter above.
   */
  function createPaddleOcr(getService, options) {
    const maxSide = (options && options.maxSide) || 2000;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });

    return async function ocr(frame, o) {
      const opts = o || {};
      const service = await getService();
      const sw = frame.sourceWidth, sh = frame.sourceHeight;
      const r = opts.region || { x: 0, y: 0, w: 1, h: 1 };
      const px = {
        x: Math.round(r.x * sw), y: Math.round(r.y * sh),
        w: Math.max(1, Math.round(r.w * sw)), h: Math.max(1, Math.round(r.h * sh))
      };
      const scale = Math.min(opts.scale || 1, maxSide / Math.max(px.w, px.h));
      canvas.width = Math.max(1, Math.round(px.w * scale));
      canvas.height = Math.max(1, Math.round(px.h * scale));
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(frame.source, px.x, px.y, px.w, px.h, 0, 0, canvas.width, canvas.height);

      // The full pipeline (detect, merge rows, pad, read) is used for every
      // call: reading only selected boxes was about 20% faster but clipped
      // characters, which the harness showed costs accuracy.
      // noCache: every frame is read afresh, so "two frames agree" is a genuine
      // second reading (the library otherwise reuses results for identical images).
      const res = await service.recognize(canvas, { noCache: true });
      const map = (b) => ({
        x0: r.x + (b.x / canvas.width) * r.w, x1: r.x + ((b.x + b.width) / canvas.width) * r.w,
        y0: r.y + (b.y / canvas.height) * r.h, y1: r.y + ((b.y + b.height) / canvas.height) * r.h
      });
      const lines = [], words = [];
      // PaddleOCR returns text in rows. A row can join text from different
      // items that happen to sit side by side ("BEST BEFORE" next to "NET WT"
      // on another pack), so a row is split wherever the gap between two
      // pieces is wider than about one and a half letter heights.
      const groups = [];
      for (const row of res.lines || []) {
        const segs = row.filter((sg) => sg.text && sg.text.trim()).sort((a, b) => a.box.x - b.box.x);
        let cur = [];
        for (const sg of segs) {
          const prev = cur[cur.length - 1];
          const h = prev ? Math.max(prev.box.height, sg.box.height) : 0;
          if (prev && sg.box.x - (prev.box.x + prev.box.width) > 1.5 * h) { groups.push(cur); cur = []; }
          cur.push(sg);
        }
        if (cur.length) groups.push(cur);
      }
      for (const segs of groups) {
        const boxes = segs.map((sg) => map(sg.box));
        const bbox = { x0: Math.min(...boxes.map((b) => b.x0)), x1: Math.max(...boxes.map((b) => b.x1)),
          y0: Math.min(...boxes.map((b) => b.y0)), y1: Math.max(...boxes.map((b) => b.y1)) };
        const conf = Math.round((segs.reduce((a, sg) => a + sg.confidence, 0) / segs.length) * 100);
        // Words: split each segment, sharing its box out by character count.
        const lw = [];
        segs.forEach((sg, i) => {
          const b = boxes[i], parts = sg.text.trim().split(/\s+/), total = sg.text.trim().length;
          let at = 0;
          for (const t of parts) {
            const start = sg.text.trim().indexOf(t, at);
            lw.push({ text: t, confidence: Math.round(sg.confidence * 100), bbox: {
              x0: b.x0 + (b.x1 - b.x0) * (start / total), x1: b.x0 + (b.x1 - b.x0) * ((start + t.length) / total),
              y0: b.y0, y1: b.y1 } });
            at = start + t.length;
          }
        });
        words.push(...lw);
        lines.push({ text: segs.map((sg) => sg.text.trim()).join(' '), confidence: conf, bbox, words: lw });
      }
      return { text: res.text || '', words, lines, region: r, scale, pixels: canvas.width * canvas.height };
    };
  }

  /*
   * Read one line of text directly, without the detection step: the region is
   * cropped from the full-resolution frame, scaled to a fixed height and given
   * to the recognition network as a single line. Used to read a date next to
   * or under its label, where detection often misses dot-matrix print.
   *
   * join > 0 "joins the dots": each dark dot is grown by a small minimum
   * filter, so dot-matrix characters become solid strokes the network knows.
   */
  function createPaddleLineReader(getService) {
    const work = document.createElement('canvas');
    const wctx = work.getContext('2d', { willReadFrequently: true });
    const turned = document.createElement('canvas');
    const tctx = turned.getContext('2d', { willReadFrequently: true });
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const WORK_H = 160;
    return async function readLine(frame, o) {
      const service = await getService();
      const sw = frame.sourceWidth, sh = frame.sourceHeight;
      const r = o.region;
      const px = { x: Math.round(r.x * sw), y: Math.round(r.y * sh),
        w: Math.max(1, Math.round(r.w * sw)), h: Math.max(1, Math.round(r.h * sh)) };
      // 1. Crop at a working size, in grey, dark text on light.
      const s = Math.min(WORK_H / px.h, 2000 / px.w);
      work.width = Math.max(8, Math.round(px.w * s)); work.height = Math.max(8, Math.round(px.h * s));
      wctx.imageSmoothingEnabled = true; wctx.imageSmoothingQuality = 'high';
      wctx.drawImage(frame.source, px.x, px.y, px.w, px.h, 0, 0, work.width, work.height);
      const g = root.VA.quality.greyInPlace(wctx.getImageData(0, 0, work.width, work.height));
      let mean = 0;
      for (let i = 0; i < g.data.length; i += 4) mean += g.data[i];
      mean /= g.data.length / 4;
      if (mean < 110) for (let i = 0; i < g.data.length; i += 4) g.data[i] = g.data[i + 1] = g.data[i + 2] = 255 - g.data[i];
      wctx.putImageData(g, 0, 0);
      // 2. Straighten: packs are rarely held level, and the reader expects a level line.
      const angle = skew(g);
      turned.width = work.width; turned.height = work.height;
      tctx.fillStyle = '#fff'; tctx.fillRect(0, 0, turned.width, turned.height);
      tctx.save();
      tctx.translate(turned.width / 2, turned.height / 2); tctx.rotate(-angle);
      tctx.drawImage(work, -work.width / 2, -work.height / 2);
      tctx.restore();
      const band = { x: 0, y: 0, w: turned.width, h: turned.height };
      // 3. Scale to a fixed line height, with a white margin on both
      //    sides (the reader drops the last letter when text touches the edge).
      const height = o.height || 48;
      const scale = height / band.h;
      const pad = Math.round(height * 0.5);
      canvas.width = Math.max(8, Math.min(1600, Math.round(band.w * scale))) + 2 * pad;
      canvas.height = height;
      ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(turned, band.x, band.y, band.w, band.h, pad, 0, canvas.width - 2 * pad, canvas.height);
      const base = ctx.getImageData(0, 0, canvas.width, canvas.height);
      // 4. Read it once per dot-joining strength.
      const results = [];
      for (const join of (o.joins || [o.join || 0])) {
        const img = new ImageData(new Uint8ClampedArray(base.data), base.width, base.height);
        if (join) joinDots(img, join);
        ctx.putImageData(img, 0, 0);
        const res = await service.recognizeBoxes(canvas, [{ x: 0, y: 0, width: canvas.width, height: canvas.height }]);
        const best = (res || []).filter((x) => x && x.text)[0];
        const out = best ? { text: best.text.trim(), confidence: Math.round(best.confidence * 100) } : { text: '', confidence: 0 };
        out.join = join; out.angle = Math.round(angle * 573) / 10;
        if (o.debug) out.image = canvas.toDataURL('image/png');
        results.push(out);
      }
      return o.joins ? results : results[0];
    };
  }

  // Ink: pixels clearly darker than their local background (the brightest
  // value nearby), so a darker pack or counter around the label is not ink.
  function inkMask(img) {
    const w = img.width, h = img.height, d = img.data, n = w * h;
    const v = new Uint8Array(n);
    for (let i = 0; i < n; i++) v[i] = d[i * 4];
    const r = Math.max(3, Math.round(h * 0.18));
    const bg = maxFilter(maxFilter(v, w, h, r, true), w, h, r, false);
    const m = new Uint8Array(n);
    for (let i = 0; i < n; i++) m[i] = bg[i] - v[i] > Math.max(35, bg[i] * 0.22) ? 1 : 0;
    // Long straight runs are the edges of packs and labels, not letters.
    const clear = (len, at) => {
      for (let l = 0, run = 0; l <= len; l++) {
        if (l < len && m[at(l)]) { run++; continue; }
        if (run > (len === w ? h * 0.6 : h * 0.75)) for (let k = l - run; k < l; k++) m[at(k)] = 0;
        run = 0;
      }
    };
    for (let y = 0; y < h; y++) clear(w, (x) => y * w + x);
    for (let x = 0; x < w; x++) clear(h, (y) => y * w + x);
    return m;
  }

  // Sliding maximum along rows (horiz) or columns, window 2r+1.
  function maxFilter(src, w, h, r, horiz) {
    const out = new Uint8Array(w * h);
    const len = horiz ? w : h, lines = horiz ? h : w;
    const idx = horiz ? (l, i) => l * w + i : (l, i) => i * w + l;
    const q = new Int32Array(len);
    for (let l = 0; l < lines; l++) {
      let head = 0, tail = 0;
      for (let i = 0; i < len + r; i++) {
        if (i < len) {
          const val = src[idx(l, i)];
          while (tail > head && src[idx(l, q[tail - 1])] <= val) tail--;
          q[tail++] = i;
        }
        const c = i - r;
        if (c < 0) continue;
        while (q[head] < c - r) head++;
        out[idx(l, c)] = src[idx(l, q[head])];
      }
    }
    return out;
  }

  // The slant of the text, in radians: the angle (within +-10 degrees) at
  // which the rows of ink are most sharply separated.
  function skew(img) {
    const w = img.width, h = img.height, m = inkMask(img);
    let best = 0, bestScore = -1;
    for (let deg = -10; deg <= 10; deg += 1) {
      const tan = Math.tan(deg * Math.PI / 180);
      const rows = new Float32Array(h * 2);
      for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 2) {
        if (!m[y * w + x]) continue;
        const yy = Math.round(y - (x - w / 2) * tan + h / 2);
        if (yy >= 0 && yy < rows.length) rows[yy]++;
      }
      let score = 0;
      for (let i = 0; i < rows.length; i++) score += rows[i] * rows[i];
      if (score > bestScore * 1.0001) { bestScore = score; best = deg; }
    }
    return Math.atan(Math.tan(best * Math.PI / 180));
  }

  // Minimum filter (k x k) on a grey image: dark dots grow until they touch.
  function joinDots(img, k) {
    const w = img.width, h = img.height, d = img.data;
    const a = new Uint8Array(w * h), b = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) a[i] = d[i * 4];
    const lo = Math.floor((k - 1) / 2), hi = k - 1 - lo;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let m = 255;
      for (let j = Math.max(0, x - lo); j <= Math.min(w - 1, x + hi); j++) m = Math.min(m, a[y * w + j]);
      b[y * w + x] = m;
    }
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let m = 255;
      for (let j = Math.max(0, y - lo); j <= Math.min(h - 1, y + hi); j++) m = Math.min(m, b[j * w + x]);
      d[(y * w + x) * 4] = d[(y * w + x) * 4 + 1] = d[(y * w + x) * 4 + 2] = m;
    }
    return img;
  }

  // Paths are relative to the page (the harness lives one folder down).
  function paddleService(base, opts) {
    const service = new root.VAPaddle.PaddleOcrService({
      model: {
        detection: base + 'vendor/paddle/models/PP-OCRv5_mobile_det_infer.ort',
        recognition: base + 'vendor/paddle/models/en_PP-OCRv5_mobile_rec_infer.ort',
        charactersDictionary: base + 'vendor/paddle/models/ppocrv5_en_dict.txt'
      },
      session: { executionProviders: ['wasm'] }
    });
    return service.initialize().then(() => service);
  }

  const api = { createOcr, createPaddleOcr, createPaddleLineReader, paddleService, joinDots, skew, inkMask };
  (root.VA = root.VA || {}).ocr = api;
})(typeof window !== 'undefined' ? window : globalThis);
