/*
 * Visual Assistant: colour identification.
 *
 * No machine-learning model is needed: pixels in the centre of the frame are
 * converted to the CIELAB colour space (which matches human perception better
 * than RGB) and matched to everyday colour names. Runs in milliseconds and
 * entirely on the device.
 *
 * Known limitation: lighting shifts colour (white under warm light can read as
 * cream), so answers are worded cautiously.
 */
(function (root) {
  'use strict';

  // Everyday chromatic colour names with representative sRGB values.
  const PALETTE = [
    ['red', 200, 30, 35], ['dark red', 120, 20, 30], ['pink', 240, 140, 170],
    ['orange', 240, 130, 30], ['brown', 120, 75, 40], ['beige', 220, 200, 160],
    ['yellow', 245, 215, 40], ['olive green', 120, 120, 40], ['green', 40, 150, 60],
    ['dark green', 20, 80, 40], ['light green', 150, 210, 120], ['teal', 20, 130, 130],
    ['light blue', 130, 180, 230], ['blue', 40, 90, 200], ['navy blue', 25, 35, 80],
    ['purple', 110, 50, 150], ['lilac', 190, 160, 220]
  ].map(([name, r, g, b]) => ({ name, lab: rgbToLab(r, g, b) }));

  function srgbToLinear(c) {
    c /= 255;
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  }

  function rgbToLab(r, g, b) {
    const R = srgbToLinear(r), G = srgbToLinear(g), B = srgbToLinear(b);
    // sRGB (D65) -> XYZ
    const X = (R * 0.4124 + G * 0.3576 + B * 0.1805) / 0.95047;
    const Y = (R * 0.2126 + G * 0.7152 + B * 0.0722);
    const Z = (R * 0.0193 + G * 0.1192 + B * 0.9505) / 1.08883;
    const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
    const fx = f(X), fy = f(Y), fz = f(Z);
    return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
  }

  // Name one pixel. Low-chroma pixels are neutrals named by lightness only,
  // so a grey shirt is not called "light blue" because of a slight tint.
  function nameLab(lab) {
    const [L, a, b] = lab;
    const chroma = Math.sqrt(a * a + b * b);
    if (chroma < 12 || L < 12) {
      if (L < 22) return 'black';
      if (L < 45) return 'dark grey';
      if (L < 70) return 'grey';
      if (L < 88) return 'light grey';
      return 'white';
    }
    let best = null, bestD = Infinity;
    for (const p of PALETTE) {
      // Lightness is weighted down: it changes most with lighting.
      const dL = (L - p.lab[0]) * 0.5, da = a - p.lab[1], db = b - p.lab[2];
      const d = dL * dL + da * da + db * db;
      if (d < bestD) { bestD = d; best = p.name; }
    }
    return best;
  }

  // img: { data, width, height }. Looks at the central 40% of the frame.
  function analyse(img, opts) {
    const o = Object.assign({ region: 0.4, samples: 4000 }, opts);
    const w = img.width, h = img.height, d = img.data;
    const x0 = Math.floor(w * (0.5 - o.region / 2)), x1 = Math.ceil(w * (0.5 + o.region / 2));
    const y0 = Math.floor(h * (0.5 - o.region / 2)), y1 = Math.ceil(h * (0.5 + o.region / 2));
    const area = (x1 - x0) * (y1 - y0);
    const step = Math.max(1, Math.floor(Math.sqrt(area / o.samples)));
    const counts = {};
    let n = 0, lum = 0;
    for (let y = y0; y < y1; y += step) {
      for (let x = x0; x < x1; x += step) {
        const i = (y * w + x) * 4;
        const lab = rgbToLab(d[i], d[i + 1], d[i + 2]);
        const name = nameLab(lab);
        counts[name] = (counts[name] || 0) + 1;
        lum += lab[0];
        n++;
      }
    }
    // Warm indoor light turns near-neutral surfaces (walls, paper, tables)
    // yellowish. If those are clearly tinted, warn that colours may be off.
    let sb = 0, sn = 0, total = 0, frameL = 0;
    const fstep = Math.max(1, Math.floor(Math.sqrt((w * h) / 2000)));
    for (let y = 0; y < h; y += fstep) for (let x = 0; x < w; x += fstep) {
      const i = (y * w + x) * 4;
      const lab = rgbToLab(d[i], d[i + 1], d[i + 2]);
      total++; frameL += lab[0];
      if (lab[0] > 40 && Math.sqrt(lab[1] * lab[1] + lab[2] * lab[2]) < 30) { sb += lab[2]; sn++; }
    }
    const colours = Object.keys(counts)
      .map((k) => ({ name: k, share: Math.round((counts[k] / n) * 100) / 100 }))
      .sort((a, b) => b.share - a.share);
    return { colours: colours, lightness: Math.round(lum / n), sceneLightness: Math.round(frameL / total),
      warmLight: sn > total * 0.1 && sb / sn > 9 };
  }

  function describe(result) {
    const c = result.colours.filter((x) => x.share >= 0.12);
    if (!c.length) return "I couldn't make out a clear colour. Hold the item closer to the camera.";
    let s;
    if (c[0].share >= 0.7 || c.length === 1) s = 'It looks ' + c[0].name + '.';
    else if (c.length >= 3 && c[2].share >= 0.18) {
      s = 'It looks like a mix of ' + c[0].name + ', ' + c[1].name + ' and ' + c[2].name + '.';
    } else s = 'Mostly ' + c[0].name + ', with some ' + c[1].name + '.';
    if (result.sceneLightness < 30) s += ' The light is low, so colours may look darker than they are.';
    else if (result.warmLight) s += ' The light looks warm, so the colour may be slightly off.';
    return s;
  }

  const api = { analyse, describe, nameLab, rgbToLab, PALETTE };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else (root.VA = root.VA || {}).colour = api;
})(typeof window !== 'undefined' ? window : globalThis);
