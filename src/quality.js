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
    blur: 45,          // variance of the Laplacian below this = blurred
    minContrast: 12,   // std dev below this = nothing to see (blank surface)
    textMinHeight: 0.022, // median word height / frame height below this = too small
    edgeMargin: 0.05   // word box within this share of an edge = cut off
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
  function metrics(img, opts) {
    const w = img.width, h = img.height;
    const g = grey(img);
    const cx0 = Math.floor(w * 0.15), cx1 = Math.ceil(w * 0.85);
    const cy0 = Math.floor(h * 0.15), cy1 = Math.ceil(h * 0.85);
    let sum = 0, sum2 = 0, n = 0, white = 0;
    let lapSum = 0, lapSum2 = 0, lapN = 0;
    for (let y = cy0; y < cy1; y++) {
      for (let x = cx0; x < cx1; x++) {
        const i = y * w + x;
        const v = g[i];
        sum += v; sum2 += v * v; n++;
        if (v >= 250) white++;
        if (x > 0 && y > 0 && x < w - 1 && y < h - 1) {
          const lap = 4 * v - g[i - 1] - g[i + 1] - g[i - w] - g[i + w];
          lapSum += lap; lapSum2 += lap * lap; lapN++;
        }
      }
    }
    const mean = sum / n;
    const lapMean = lapSum / lapN;
    return {
      brightness: round(mean),
      contrast: round(Math.sqrt(Math.max(0, sum2 / n - mean * mean))),
      sharpness: round(lapSum2 / lapN - lapMean * lapMean),
      glare: round(white / n, 3)
    };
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

  // Guidance from where OCR found text in the frame.
  // words: [{ text, confidence (0-100), bbox: { x0, y0, x1, y1 } }]
  function textGuidance(words, frameW, frameH, overrides) {
    const t = Object.assign({}, THRESHOLDS, overrides);
    const real = (words || []).filter((w) =>
      w.confidence >= 45 && /[A-Za-z0-9]{2,}/.test(w.text));
    if (!real.length) return { problems: ['no_text'] };

    const problems = [];
    const heights = real.map((w) => w.bbox.y1 - w.bbox.y0).sort((a, b) => a - b);
    const median = heights[Math.floor(heights.length / 2)];
    if (median / frameH < t.textMinHeight) problems.push('too_small');

    const mx = frameW * t.edgeMargin, my = frameH * t.edgeMargin;
    let left = false, right = false, top = false, bottom = false;
    for (const w of words) { // any word, even low confidence, touching an edge
      if (w.bbox.x0 <= mx) left = true;
      if (w.bbox.x1 >= frameW - mx) right = true;
      if (w.bbox.y0 <= my) top = true;
      if (w.bbox.y1 >= frameH - my) bottom = true;
    }
    if (left && right) problems.push('too_close');
    else if (left) problems.push('cut_left');
    else if (right) problems.push('cut_right');
    if (top && !bottom) problems.push('cut_top');
    else if (bottom && !top) problems.push('cut_bottom');
    return { problems: problems };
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
    no_text: { text: "I can't see any text yet. Slowly turn the item to find the label.", joinable: false },
    no_date: { text: 'I can see text, but no date yet. Slowly turn the item to find the date.', joinable: false }
  };

  function guidance(problems) {
    if (!problems || !problems.length) return '';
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
