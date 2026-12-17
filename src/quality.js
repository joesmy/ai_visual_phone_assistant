/*
 * Visual Assistant: image-quality analysis and camera guidance
 * (steps 4 and 5 of the process map).
 *
 * Cheap pixel statistics run on a small copy of every camera frame (a few
 * milliseconds), so frames that clearly cannot be read never reach the slow
 * OCR step. Problems are turned into short spoken instructions, e.g.
 * "Move slightly closer and hold still."
 *
 * Input images are ImageData-like objects: { data: RGBA bytes, width, height }.
 */
(function (root) {
  'use strict';

  // Calibrated against the synthetic test set (see harness/ and README).
  const THRESHOLDS = {
    dark: 50,          // mean brightness (0-255) below this = too dark
    bright: 245,       // mean brightness above this = washed out
    glare: 0.04,       // share of clipped (>= 250) pixels in the centre
    blur: 14,          // edge strength below this = clearly blurred (OCR skipped)
    softBlur: 30,      // below this, "hold still" is added to other guidance
    minContrast: 15,   // darkest-to-brightest spread below this = nothing to see
    minTextPx: 12,     // text lines shorter than this (full-resolution pixels) = move closer
    edgeMargin: 0.035  // text this close (share of the frame) to the edge of the area read = cut off
  };

  function grey(img) {
    const n = img.width * img.height;
    const g = new Uint8Array(n);
    const d = img.data;
    for (let i = 0, j = 0; i < n; i++, j += 4) {
      g[i] = (d[j] * 77 + d[j + 1] * 150 + d[j + 2] * 29) >> 8; // ITU-R BT.601 luma
    }
    return g;
  }

  // Convert RGBA pixels to grey in place before OCR. Tesseract reads coloured
  // and light-on-dark signs far more reliably from a grey image (measured with
  // the harness), and it costs a few milliseconds.
  function greyInPlace(img) {
    const d = img.data;
    for (let j = 0; j < d.length; j += 4) {
      const v = (d[j] * 77 + d[j + 1] * 150 + d[j + 2] * 29) >> 8;
      d[j] = d[j + 1] = d[j + 2] = v;
    }
    return img;
  }

  // Statistics over the central region (where the user is aiming).
  // Sharpness is the strength of the strongest edges (99.5th percentile of the
  // Laplacian), not the average: a small sign on a plain wall is sharp even
  // though most of the view is flat. Contrast is the spread between the
  // darkest and brightest 1% of pixels.
  function metrics(img) {
    const w = img.width, h = img.height;
    const g = grey(img);
    const cx0 = Math.floor(w * 0.15), cx1 = Math.ceil(w * 0.85);
    const cy0 = Math.floor(h * 0.15), cy1 = Math.ceil(h * 0.85);
    const lum = new Uint32Array(256), lap = new Uint32Array(1021);
    let sum = 0, n = 0, ln = 0;
    for (let y = cy0; y < cy1; y++) {
      for (let x = cx0; x < cx1; x++) {
        const i = y * w + x;
        const v = g[i];
        sum += v; n++; lum[v]++;
        if (x > 0 && y > 0 && x < w - 1 && y < h - 1) {
          lap[Math.abs(4 * v - g[i - 1] - g[i + 1] - g[i - w] - g[i + w])]++; ln++;
        }
      }
    }
    return {
      brightness: round(sum / n),
      contrast: percentile(lum, n, 0.99) - percentile(lum, n, 0.01),
      sharpness: percentile(lap, ln, 0.995),
      glare: round(solidBright(g, w, h, cx0, cx1, cy0, cy1) / n, 3)
    };
  }

  // Glare is a solid patch of clipped white. White lettering (thin strokes on
  // a dark sign) is not: only pixels whose whole 7x7 neighbourhood is clipped
  // count (an erosion of the clipped mask, done as two 1-D passes).
  function solidBright(g, w, h, x0, x1, y0, y1) {
    const R = 3;
    const row = new Uint8Array(w * h);
    for (let y = y0; y < y1; y++) {
      let run = 0;
      for (let x = 0; x < w; x++) {
        run = g[y * w + x] >= 250 ? run + 1 : 0;
        if (run > 2 * R && x - R >= 0) row[y * w + x - R] = 1; // 7 clipped in a row, centred here
      }
    }
    let count = 0;
    for (let x = x0; x < x1; x++) {
      let run = 0;
      for (let y = Math.max(0, y0 - R); y < Math.min(h, y1 + R); y++) {
        run = row[y * w + x] ? run + 1 : 0;
        const cy = y - R;
        if (run > 2 * R && cy >= y0 && cy < y1) count++;
      }
    }
    return count;
  }

  function percentile(hist, total, q) {
    const target = total * q;
    let acc = 0;
    for (let i = 0; i < hist.length; i++) { acc += hist[i]; if (acc >= target) return i; }
    return hist.length - 1;
  }

  // Problems that make reading impossible: OCR is skipped (saves time).
  // Glare and brightness are "soft": OCR still runs, because a white label can
  // look like glare; if nothing is read, they become the guidance.
  const BLOCKING = ['too_dark', 'nothing_visible', 'blurry'];

  // Returns problems in priority order (the first is the one to fix first).
  function assess(m, overrides) {
    const t = Object.assign({}, THRESHOLDS, overrides);
    const problems = [];
    if (m.brightness < t.dark) problems.push('too_dark');
    else if (m.brightness > t.bright) problems.push('too_bright');
    if (m.glare > t.glare && m.brightness >= t.dark) problems.push('glare');
    if (m.contrast < t.minContrast && m.brightness >= t.dark) problems.push('nothing_visible');
    else if (m.sharpness < t.blur && m.brightness >= t.dark) problems.push('blurry');
    const blocking = problems.filter((p) => BLOCKING.includes(p));
    return { ok: problems.length === 0, problems: problems, blocking: blocking,
      soft: problems.filter((p) => !BLOCKING.includes(p)) };
  }

  // Guidance from the text OCR found near the centre of the view (where the
  // user is pointing). Text on other items around the edges is ignored: it
  // used to produce contradictory advice ("move closer and move back").
  // lines: [{ text, bbox: { x0, y0, x1, y1 } in frame coordinates 0-1, words }]
  // sourceH: height of the full-resolution frame in pixels.
  // bounds: the area OCR read (0-1); text reaching its edge is cut off.
  function textGuidance(lines, sourceH, overrides, bounds) {
    const b = bounds || { x: 0, y: 0, w: 1, h: 1 };
    const t = Object.assign({}, THRESHOLDS, overrides);
    const real = (lines || []).filter((l) => (l.words || []).some((w) =>
      w.confidence >= 50 && /[A-Za-z0-9]{2,}/.test(w.text)));
    if (!real.length) return { problems: ['no_text'], textHeightPx: 0 };

    const heights = real.map((l) => (l.bbox.y1 - l.bbox.y0) * sourceH).sort((a, b) => a - b);
    const median = heights[Math.floor(heights.length / 2)];
    const box = {
      x0: Math.min(...real.map((l) => l.bbox.x0)), x1: Math.max(...real.map((l) => l.bbox.x1)),
      y0: Math.min(...real.map((l) => l.bbox.y0)), y1: Math.max(...real.map((l) => l.bbox.y1))
    };
    const m = t.edgeMargin;
    const left = box.x0 <= b.x + m, right = box.x1 >= b.x + b.w - m;
    const top = box.y0 <= b.y + m, bottom = box.y1 >= b.y + b.h - m;
    const problems = [];
    if (left && right) problems.push('too_close'); // never also "move closer"
    else {
      if (median < t.minTextPx) problems.push('too_small');
      if (left) problems.push('cut_left');
      else if (right) problems.push('cut_right');
    }
    if (top && !bottom) problems.push('cut_top');
    else if (bottom && !top) problems.push('cut_bottom');
    return { problems, textHeightPx: Math.round(median), box };
  }

  // Short phrases can be joined ("Move slightly closer and hold still.").
  const PHRASES = {
    too_dark: { text: "It's too dark. Turn on a light, or try the torch button.", joinable: false },
    too_bright: { text: "It's too bright. Move out of direct light.", joinable: false },
    glare: { text: 'Tilt the item slightly to reduce the glare', joinable: true },
    nothing_visible: { text: "I can't see anything clearly yet. Point the camera at the item.", joinable: false },
    blurry: { text: 'Hold still', joinable: true },
    too_small: { text: 'Move slightly closer', joinable: true },
    too_close: { text: 'Move back a little', joinable: true },
    cut_left: { text: 'Move the phone slightly left', joinable: true },
    cut_right: { text: 'Move the phone slightly right', joinable: true },
    cut_top: { text: 'Move the phone slightly up', joinable: true },
    cut_bottom: { text: 'Move the phone slightly down', joinable: true },
    no_text: { text: "I can't see any text in the middle of the view yet. Point the camera at the label.", joinable: false },
    no_date: { text: 'I can see text, but no date yet. Slowly turn the item to find the date.', joinable: false },
    unclear_text: { text: "I can see text but can't read it clearly yet. Hold still", joinable: true },
    date_unclear: { text: "I can see where the date is, but I can't read it clearly yet. Hold still, or move slightly closer.", joinable: false },
    only_sell_by: { text: 'I can see a sell-by date, but no use-by or best-before date. Slowly turn the item to look for one.', joinable: false },
    only_display_until: { text: 'I can see a display-until date, but no use-by or best-before date. Slowly turn the item to look for one.', joinable: false },
    only_production: { text: 'I can see a production date, but no use-by or best-before date. Slowly turn the item to look for one.', joinable: false }
  };

  // For a still photo, "move the phone" makes no sense: say what to retake.
  const PHOTO = {
    too_dark: 'This photo is too dark to read. Try another photo in better light.',
    too_bright: 'This photo is too bright to read. Try another photo out of direct light.',
    glare: 'There is glare on the text in this photo. Try another photo at a slight angle.',
    nothing_visible: "I can't see anything clear in this photo. Try another photo.",
    blurry: 'This photo is blurred. Try another photo, holding the phone still.',
    too_small: 'The text in this photo is too small to read. Try a closer photo of the label.',
    too_close: 'The text runs off both sides of this photo. Try a photo from a little further away.',
    cut_left: 'The text is cut off at the edge of this photo. Try another photo with the whole label in view.',
    cut_right: 'The text is cut off at the edge of this photo. Try another photo with the whole label in view.',
    cut_top: 'The text is cut off at the edge of this photo. Try another photo with the whole label in view.',
    cut_bottom: 'The text is cut off at the edge of this photo. Try another photo with the whole label in view.',
    no_text: "I can't find any text in the middle of this photo. Try a closer photo of the label.",
    no_date: "I can read text in this photo, but I can't find a date. Try a photo of the side with the date.",
    unclear_text: "I can see text in this photo but can't read it clearly. Try a closer, sharper photo.",
    date_unclear: "I can see where the date is in this photo, but it isn't clear enough to read. Try a closer, sharper photo of the date.",
    only_sell_by: 'I can see a sell-by date in this photo, but no use-by or best-before date. Try a photo of another side of the item.',
    only_display_until: 'I can see a display-until date in this photo, but no use-by or best-before date. Try a photo of another side of the item.',
    only_production: 'I can see a production date in this photo, but no use-by or best-before date. Try a photo of another side of the item.'
  };

  function guidance(problems, opts) {
    if (!problems || !problems.length) return '';
    if (opts && opts.photo) return PHOTO[problems[0]] || PHOTO.no_text;
    const first = PHRASES[problems[0]];
    if (!first.joinable) return first.text;
    const parts = [first.text];
    for (const p of problems.slice(1)) {
      if (PHRASES[p].joinable && parts.length < 2) parts.push(PHRASES[p].text.toLowerCase());
    }
    return parts.join(' and ') + '.';
  }

  function round(n, dp) { const f = Math.pow(10, dp || 1); return Math.round(n * f) / f; }

  const api = { THRESHOLDS, BLOCKING, grey, greyInPlace, metrics, assess, textGuidance, guidance, PHRASES };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else (root.VA = root.VA || {}).quality = api;
})(typeof window !== 'undefined' ? window : globalThis);
