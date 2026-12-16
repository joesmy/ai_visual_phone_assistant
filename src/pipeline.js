/*
 * Visual Assistant: one pass of the pipeline on one camera frame.
 *
 * Shared by the app (called on frame after frame until an answer is agreed)
 * and the feasibility harness (called once per test image), so the harness
 * measures exactly the code the app runs.
 *
 *   quality check (ms) -> [stop with guidance] -> task-specific AI -> reading
 *
 * The heavy models are passed in as functions so this file stays testable:
 *   deps.ocr(canvas, { psm }) -> Promise<{ text, words: [{ text, confidence, bbox }] }>
 *   deps.detect(canvas) -> Promise<[{ class, score, bbox: [x, y, w, h] }]>
 */
(function (root) {
  'use strict';
  const VA = (typeof module !== 'undefined' && module.exports)
    ? {
        quality: require('./quality.js'), dates: require('./dates.js'),
        colour: require('./colour.js'), objects: require('./objects.js'), answer: require('./answer.js')
      }
    : root.VA;

  // Tesseract page-segmentation mode per task, chosen with the harness:
  // signs are one block of large text (6); labels have scattered lines (11).
  const PSM = { date: '11', read: '11', sign: '6' };

  const COLOUR_MIN_BRIGHTNESS = 75;

  const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

  // frame: { canvas, small: ImageData-like (about 320 px wide), width, height }
  // query: result of intent.classify()
  async function analyse(query, frame, deps, opts) {
    const o = opts || {};
    const Q = VA.quality;
    const timings = {};
    const task = query.task;

    let t = now();
    const m = Q.metrics(frame.small);
    const verdict = Q.assess(m, o.thresholds);
    timings.qualityMs = round(now() - t);

    // Colour: blur does not matter, but colours need more light than text
    // (the harness showed dim scenes turn pink into navy and white into grey).
    if (task === 'colour') {
      // Judge the light from the whole frame: a black T-shirt filling the
      // centre is dark, but that is the item, not the lighting.
      const g = Q.grey(frame.small);
      let sum = 0;
      for (let i = 0; i < g.length; i++) sum += g[i];
      const blocking = sum / g.length < COLOUR_MIN_BRIGHTNESS ? ['too_dark'] : [];
      if (blocking.length) return guidanceResult(blocking, m, timings);
      t = now();
      const c = VA.colour.analyse(frame.small);
      timings.taskMs = round(now() - t);
      return { kind: 'reading', key: c.colours[0] && c.colours[0].name, message: VA.colour.describe(c),
        data: c, metrics: m, timings };
    }

    if (task === 'find' || task === 'identify') {
      if (verdict.problems.includes('too_dark')) return guidanceResult(['too_dark'], m, timings);
      t = now();
      const dets = await deps.detect(frame.canvas);
      timings.taskMs = round(now() - t);
      if (task === 'find') {
        const r = VA.objects.find(dets, query.target, frame.width, frame.height);
        return r.found
          ? { kind: 'reading', key: query.target, message: r.sentence, data: r, metrics: m, timings }
          : { kind: 'none', data: { detections: dets }, metrics: m, timings };
      }
      const r = VA.objects.identify(dets, frame.width, frame.height);
      return r.found
        ? { kind: 'reading', key: r.items.map((d) => d.class).join('+'), message: r.sentence, data: r, metrics: m, timings }
        : { kind: 'none', data: { detections: dets }, metrics: m, timings };
    }

    // Text tasks: date | read | sign
    if (verdict.blocking.length) return guidanceResult(verdict.problems, m, timings);

    t = now();
    const ocr = await deps.ocr(frame.canvas, { psm: (o.psm && o.psm[task]) || PSM[task] });
    timings.ocrMs = round(now() - t);

    t = now();
    const tg = Q.textGuidance(ocr.words, frame.width, frame.height, o.thresholds);
    // Soft image problems (glare) come first: they explain why text is unreadable.
    const problems = verdict.soft.concat(tg.problems.filter((p) => !(verdict.soft.length && p === 'no_text')));
    const cutOff = tg.problems.some((p) => p.startsWith('cut_') || p === 'too_close');
    // A borderline-sharp frame plus another problem: "move closer and hold still".
    const blurLimit = (o.thresholds && o.thresholds.blur) || Q.THRESHOLDS.blur;
    const addHoldStill = () => {
      if (problems.length && m.sharpness < blurLimit * 2 && !problems.includes('blurry')) problems.push('blurry');
    };

    if (task === 'date') {
      const dates = VA.dates.extractDates(ocr.text, { now: o.now });
      const primary = VA.dates.pickPrimary(dates);
      timings.taskMs = round(now() - t);
      const minConf = VA.answer.POLICY.date.minConfidence;
      // If text runs off the edge, only answer when the date is clearly the
      // use-by / best-before date (otherwise the wanted date may be out of view).
      if (primary && primary.confidence >= minConf && (!cutOff || primary.rank >= 4)) {
        return { kind: 'reading', key: VA.answer.dateKey(primary),
          message: VA.answer.dateAnswer(primary, VA.dates.spoken(primary)),
          data: { date: primary, all: dates, text: ocr.text }, problems, metrics: m, timings };
      }
      // Text is visible and well framed but no confident date: keep looking.
      if (!problems.length) problems.push(primary ? 'blurry' : 'no_date');
      addHoldStill();
      return guidanceResult(problems, m, timings, { text: ocr.text, all: dates });
    }

    // read / sign
    const policy = VA.answer.POLICY[task];
    const cleaned = VA.answer.cleanText(ocr.text);
    const conf = VA.answer.textConfidence(ocr.words);
    timings.taskMs = round(now() - t);
    const blocking = tg.problems.filter((p) => p !== 'too_close');
    if (cleaned && conf >= policy.minWordConfidence && !blocking.length && VA.answer.looksLikeText(ocr.words)) {
      return { kind: 'reading', key: cleaned.toLowerCase(), message: VA.answer.readAnswer(cleaned, task),
        data: { text: cleaned, confidence: round(conf) }, problems, metrics: m, timings };
    }
    if (!problems.length) problems.push(cleaned ? 'blurry' : 'no_text');
    addHoldStill();
    return guidanceResult(problems, m, timings, { text: cleaned, confidence: round(conf) });
  }

  function guidanceResult(problems, m, timings, data) {
    return { kind: 'guidance', problems, message: VA.quality.guidance(problems), metrics: m, timings, data: data || {} };
  }

  function round(n) { return Math.round(n * 10) / 10; }

  const api = { analyse, PSM };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else (root.VA = root.VA || {}).pipeline = api;
})(typeof window !== 'undefined' ? window : globalThis);
