/*
 * Visual Assistant PoC: decision logic.
 *
 * Pure functions with no DOM, camera or model dependencies, so they can be
 * unit tested in Node (see tests/logic.test.js) and reused if the app is later
 * ported to a native Android/iOS build.
 *
 * Pipeline per frame:
 *   raw detections -> filterDetections (scope + confidence)
 *                  -> describe (zone, proximity, priority)
 *                  -> Announcer.select (de-duplicate + rate-limit)
 *                  -> buildSentence (what is spoken)
 */
(function (root) {
  'use strict';

  // Scoped class set: the COCO classes most relevant to safe pedestrian
  // navigation. Priority 3 = could cause serious harm, 1 = useful context.
  const NAVIGATION_CLASSES = {
    car: 3, bus: 3, truck: 3, motorcycle: 3, bicycle: 3,
    person: 2, dog: 2, 'traffic light': 2, 'stop sign': 2,
    bench: 1, chair: 1, 'fire hydrant': 1, 'parking meter': 1, suitcase: 1
  };

  const DEFAULTS = {
    minScore: 0.55,        // below this, detections are ignored (false-alarm control)
    nearHeightRatio: 0.45, // box taller than 45% of the frame = "close"
    cooldownMs: 4000,      // do not repeat the same object+zone within this window
    maxPerUtterance: 2     // keep speech short so the user is not overloaded
  };

  function filterDetections(detections, opts) {
    const o = Object.assign({}, DEFAULTS, opts);
    return detections.filter(function (d) {
      if (d.score < o.minScore) return false;
      if (o.scope === 'all') return true;
      return Object.prototype.hasOwnProperty.call(NAVIGATION_CLASSES, d.class);
    });
  }

  // Horizontal position in thirds of the frame.
  function zoneOf(bbox, frameWidth) {
    const centreX = bbox[0] + bbox[2] / 2;
    if (centreX < frameWidth / 3) return 'left';
    if (centreX > (2 * frameWidth) / 3) return 'right';
    return 'ahead';
  }

  // Proximity heuristic: a monocular camera cannot measure distance, so box
  // height relative to the frame is used as a cheap proxy (see README).
  function isNear(bbox, frameHeight, opts) {
    const o = Object.assign({}, DEFAULTS, opts);
    return bbox[3] / frameHeight >= o.nearHeightRatio;
  }

  function describe(detections, frameWidth, frameHeight, opts) {
    return detections
      .map(function (d) {
        const near = isNear(d.bbox, frameHeight, opts);
        const base = NAVIGATION_CLASSES[d.class] || 0;
        return {
          label: d.class,
          score: d.score,
          zone: zoneOf(d.bbox, frameWidth),
          near: near,
          // Anything close is bumped up; close vehicles become urgent.
          priority: base + (near ? 2 : 0),
          urgent: near && base === 3,
          bbox: d.bbox
        };
      })
      .sort(function (a, b) { return b.priority - a.priority || b.score - a.score; });
  }

  function phrase(item) {
    const where = item.zone === 'ahead' ? 'ahead' : 'on your ' + item.zone;
    const label = item.label.charAt(0).toUpperCase() + item.label.slice(1);
    return label + ' ' + where + (item.near ? ', close' : '');
  }

  function buildSentence(items) {
    return items.map(phrase).join('. ') + (items.length ? '.' : '');
  }

  // Remembers what was said recently so the same object is not announced
  // every frame (roughly 10+ times a second), which would be unusable.
  function Announcer(opts) {
    this.opts = Object.assign({}, DEFAULTS, opts);
    this.lastSpoken = new Map(); // key -> { at, near }
  }

  Announcer.prototype.select = function (described, now) {
    const o = this.opts;
    const fresh = [];
    const seen = new Set();
    for (const item of described) {
      const key = item.label + '|' + item.zone;
      if (seen.has(key)) continue; // two people on the left = one announcement
      seen.add(key);
      const prev = this.lastSpoken.get(key);
      const expired = !prev || now - prev.at >= o.cooldownMs;
      const becameNear = prev && item.near && !prev.near;
      if (expired || becameNear) fresh.push(item);
    }
    const chosen = fresh.slice(0, o.maxPerUtterance);
    for (const item of chosen) {
      this.lastSpoken.set(item.label + '|' + item.zone, { at: now, near: item.near });
    }
    return {
      items: chosen,
      sentence: buildSentence(chosen),
      interrupt: chosen.some(function (i) { return i.urgent; })
    };
  };

  Announcer.prototype.reset = function () { this.lastSpoken.clear(); };

  // Benchmark statistics over per-frame latencies (ms).
  function summarise(latencies) {
    if (!latencies.length) return null;
    const s = latencies.slice().sort(function (a, b) { return a - b; });
    const pick = function (p) { return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
    const mean = s.reduce(function (a, b) { return a + b; }, 0) / s.length;
    return {
      frames: s.length,
      meanMs: round(mean),
      medianMs: round(pick(0.5)),
      p95Ms: round(pick(0.95)),
      minMs: round(s[0]),
      maxMs: round(s[s.length - 1]),
      fps: round(1000 / mean)
    };
  }

  function round(n) { return Math.round(n * 10) / 10; }

  function toCsv(rows) {
    const esc = function (v) {
      const t = String(v);
      return /[",\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t;
    };
    return rows.map(function (r) { return r.map(esc).join(','); }).join('\n');
  }

  const api = {
    NAVIGATION_CLASSES: NAVIGATION_CLASSES,
    DEFAULTS: DEFAULTS,
    filterDetections: filterDetections,
    zoneOf: zoneOf,
    isNear: isNear,
    describe: describe,
    buildSentence: buildSentence,
    Announcer: Announcer,
    summarise: summarise,
    toCsv: toCsv
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.VALogic = api;
})(typeof window !== 'undefined' ? window : globalThis);
