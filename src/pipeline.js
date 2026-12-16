/*
 * Visual Assistant: one pass of the pipeline on one camera frame.
 *
 * Shared by the app (called on frame after frame until an answer is agreed)
 * and the feasibility harness (called once per test image), so the harness
 * measures exactly the code the app runs.
 *
 *   quality check (ms) -> [stop with guidance] -> task-specific AI -> reading
 *
 * Reading text (dates, labels, signs) focuses on what the user is pointing
 * at, because real scenes are full of other text:
 *   pass 1  read the central area of the frame; keep only text near the centre
 *   pass 2  if no answer: zoom into the most promising text (e.g. the line that
 *           says "BEST BEFORE") at full camera resolution, enlarged, and read again
 *
 * The heavy models are passed in as functions so this file stays testable:
 *   deps.ocr(frame, { psm, region: {x,y,w,h} (0-1), scale })
 *       -> Promise<{ text, words, lines: [{ text, confidence, bbox (0-1), words }] }>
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

  // Tesseract page-segmentation modes, chosen with the harness: "sparse text"
  // (11) copes with a cluttered scene; once zoomed on one sign, "single block" (6).
  const PSM = { pass1: '11', zoom: { date: '11', read: '11', sign: '6' } };

  // Where to look. Text whose centre lies outside this box is treated as
  // belonging to other items. Reading a document uses nearly the whole frame.
  const FOCUS = { date: [0.1, 0.9, 0.1, 0.9], sign: [0.1, 0.9, 0.1, 0.9], read: [0.04, 0.96, 0.04, 0.96] };
  // Pass 1 reads all but a thin border (keeps small print larger for OCR).
  // Text reaching the edge of this area counts as cut off.
  const PASS1_REGION = { date: { x: 0.05, y: 0.05, w: 0.9, h: 0.9 }, sign: { x: 0.05, y: 0.05, w: 0.9, h: 0.9 },
    read: { x: 0, y: 0, w: 1, h: 1 } };
  const PASS1_MAX_SIDE = 1400; // pixels sent to OCR in pass 1 (speed)
  const ZOOM_TARGET_PX = 36;   // enlarge small text to about this height
  // Lines that announce a date. Zooming is aimed at, and sized from, these.
  const DATE_ANCHOR = /BEST|BEFORE|\bUSE|\bBB|\bEXP|DISPLAY|UNTIL|SELL/i;
  const DATE_LIKE = /\d{1,2}\s?[\/.\-]\s?\d{1,2}|\d{1,2}\s?[A-Z]{3}\s?\d{2}|(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)/i;

  const COLOUR_MIN_BRIGHTNESS = 75;

  const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

  // frame: { canvas, source, sourceWidth, sourceHeight, small: ImageData-like (~320 px), width, height }
  // query: result of intent.classify()
  // opts: { now, photo (still photo, not live camera), thresholds }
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
      if (blocking.length) return guidanceResult(blocking, m, timings, o);
      t = now();
      const c = VA.colour.analyse(frame.small);
      timings.taskMs = round(now() - t);
      return { kind: 'reading', key: c.colours[0] && c.colours[0].name, message: VA.colour.describe(c),
        data: c, metrics: m, timings };
    }

    if (task === 'find' || task === 'identify') {
      if (verdict.problems.includes('too_dark')) return guidanceResult(['too_dark'], m, timings, o);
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

    // ---- Text tasks: date | read | sign ----
    if (verdict.blocking.length) return guidanceResult(verdict.problems, m, timings, o);

    const sourceH = frame.sourceHeight || frame.height;
    const sourceW = frame.sourceWidth || frame.width;
    const region1 = PASS1_REGION[task];
    const scale1 = Math.min(1, PASS1_MAX_SIDE / Math.max(region1.w * sourceW, region1.h * sourceH));

    t = now();
    const pass1 = await deps.ocr(frame, { psm: PSM.pass1, region: region1, scale: scale1 });
    timings.ocrMs = round(now() - t);
    timings.passes = 1;
    let lines = central(pass1.lines, FOCUS[task]);
    const lines1 = lines;
    let reading = readTask(task, lines, o, true);
    const firstReading = reading;
    let usedZoom = false;
    let readBounds = region1;

    if (!reading.ok) {
      const plan = zoomPlan(task, lines, sourceW, sourceH);
      t = now();
      let pass2 = await deps.ocr(frame, { psm: PSM.zoom[task], region: plan.region, scale: plan.scale, autoInvert: true });
      let lines2 = central(pass2.lines, FOCUS[task]);
      timings.passes = 2;
      if (task === 'sign' && !lines.length && !confidentWords(lines2)) {
        // Still nothing: the lettering may instead be small. Enlarge the centre.
        plan.region = { x: 0.2, y: 0.25, w: 0.6, h: 0.5 }; plan.scale = 2;
        pass2 = await deps.ocr(frame, { psm: PSM.zoom[task], region: plan.region, scale: plan.scale, autoInvert: true });
        lines2 = central(pass2.lines, FOCUS[task]);
        timings.passes = 3;
      }
      let reading2 = readTask(task, lines2, o);
      // The centre zoom found a date label but not a whole date (it ran past
      // the zoom edge): zoom again, this time on that label line.
      if (task === 'date' && !reading2.ok && plan.centre &&
          lines2.some((l) => DATE_ANCHOR.test(l.text) || DATE_LIKE.test(l.text))) {
        const plan2 = zoomPlan(task, lines2, sourceW, sourceH);
        if (!plan2.centre) {
          Object.assign(plan, plan2);
          pass2 = await deps.ocr(frame, { psm: PSM.zoom[task], region: plan.region, scale: plan.scale, autoInvert: true });
          lines2 = central(pass2.lines, FOCUS[task]);
          reading2 = readTask(task, lines2, o);
          timings.passes = 3;
        }
      }
      // Dates are safety-relevant and enlarged text can be misread (18 -> 13),
      // so a zoomed date is only accepted if a second read at a different size agrees.
      if (task === 'date' && reading2.ok) {
        const scale3 = plan.scale >= 2 ? plan.scale * 0.75 : plan.scale * 1.35;
        const pass3 = await deps.ocr(frame, { psm: PSM.zoom[task], region: plan.region, scale: scale3, autoInvert: true });
        const reading3 = readTask(task, central(pass3.lines, FOCUS[task]), o);
        timings.passes = 3;
        if (!reading3.ok || reading3.date.iso !== reading2.date.iso) {
          reading2 = Object.assign({}, reading2, { ok: false, disagreed: true });
        } else reading2 = Object.assign({}, reading2, { confirmed: true });
      }
      // Signs and text: two independent reads giving the same words are trusted
      // even if each was slightly below the confidence bar ("EXIT" 72% and 79%).
      if (task !== 'date' && !reading2.ok && reading2.text && reading2.text === firstReading.text &&
          /[A-Za-z]{3,}/.test(reading2.text)) {
        reading2 = Object.assign({}, reading2, { ok: true, agreed: true });
      }
      timings.zoomMs = round(now() - t);
      // Keep whichever pass saw more readable text, for guidance and debugging.
      if (reading2.ok || confidentWords(lines2) > confidentWords(lines)) {
        reading = reading2; lines = lines2; usedZoom = true; readBounds = plan.region;
      }
      if (!reading.ok && firstReading.weakOk) reading = Object.assign({}, firstReading, { ok: true });
    }
    timings.ocrMs = round(timings.ocrMs + (timings.zoomMs || 0));

    t = now();
    // Position and size advice come from pass 1, which saw the whole view.
    const gLines = lines1.length ? lines1 : lines;
    const bounds = lines1.length ? region1 : { x: 0, y: 0, w: 1, h: 1 };
    const focusLines = nearestBlock(gLines, task === 'sign' ? 'sign' : 'read');
    const tg = Q.textGuidance(focusLines.length ? focusLines : gLines, sourceH, o.thresholds, bounds);
    timings.taskMs = round(now() - t);
    const data = { text: lines.map((l) => l.text).join('\n'), zoomed: usedZoom, textHeightPx: tg.textHeightPx };

    // Is the text being answered from cut off by the edge of the area read?
    // At a frame edge the user should move; at an inner crop edge (zoom) the
    // reading is incomplete and must not be trusted.
    const readLines = task === 'date' ? lines : task === 'read' ? (reading.lines || lines) : nearestBlock(lines, task);
    const edge = Q.textGuidance(readLines, sourceH, o.thresholds, readBounds).problems
      .filter((p) => p.startsWith('cut_') || p === 'too_close');
    const innerCut = edge.some((p) => (p === 'cut_left' && readBounds.x > 0.06) ||
      (p === 'cut_right' && readBounds.x + readBounds.w < 0.94) ||
      (p === 'cut_top' && readBounds.y > 0.06) || (p === 'cut_bottom' && readBounds.y + readBounds.h < 0.94));
    if (reading.ok && innerCut && task === 'sign') reading = Object.assign({}, reading, { ok: false });
    // Glare wipes out letters but leaves confident fragments ("HIGH REET"):
    // a sign seen through glare is not trusted; the user is asked to tilt it.
    if (reading.ok && task === 'sign' && verdict.soft.includes('glare')) reading = Object.assign({}, reading, { ok: false });

    if (reading.ok) {
      if (task === 'date') {
        const d = reading.date;
        // A date with no year may be one whose year is cut off at the edge:
        // only accept it when no text runs off the side of the view.
        // Judge the line the date is on: a cut-off heading elsewhere is irrelevant.
        const dateLine = lines.find((l) => VA.dates.prepare(l.text).text.includes(d.raw));
        const lineEdge = dateLine ? Q.textGuidance([dateLine], sourceH, o.thresholds, readBounds).problems : edge;
        const sideCut = lineEdge.some((p) => p === 'cut_left' || p === 'cut_right' || p === 'too_close');
        // A weak date (no year, or only "display until") next to text that runs
        // off the side: the rest of the label may hold the date that matters.
        if (!((d.yearInferred || d.rank <= 1) && sideCut)) {
          // Strong: already confirmed twice within this frame, or read with high
          // confidence. The app may then answer without waiting for a second frame.
          const dl = lines.find((l) => VA.dates.prepare(l.text).text.includes(d.raw));
          const strong = !!reading.confirmed || (d.confidence >= 0.8 && !!dl && dl.confidence >= 90 && !d.yearInferred);
          return { kind: 'reading', key: VA.answer.dateKey(d), message: VA.answer.dateAnswer(d, VA.dates.spoken(d)), strong,
            data: Object.assign(data, { date: d, all: reading.all }), problems: tg.problems, metrics: m, timings };
        }
      } else if (task === 'read') {
        const more = edge.some((p) => p.startsWith('cut_') || p === 'too_close')
          ? (o.photo ? ' Some text runs off the edge of the photo.' : ' Some text continues off the edge of the view.') : '';
        const said = VA.answer.readAnswer(reading.text, task);
        return { kind: 'reading', key: reading.text.toLowerCase(), message: said + (more && !/[.!?]$/.test(said) ? '.' : '') + more, strong: true,
          data: Object.assign(data, { text: reading.text, confidence: reading.confidence }), problems: tg.problems, metrics: m, timings };
      } else if (!edge.some((p) => p.startsWith('cut_'))) {
        return { kind: 'reading', key: reading.text.toLowerCase(), message: VA.answer.readAnswer(reading.text, task),
          data: Object.assign(data, { text: reading.text, confidence: reading.confidence }), problems: tg.problems, metrics: m, timings };
      }
    }

    // No answer: say what to change. Soft image problems (glare) explain unreadable text best.
    let tgProblems = tg.problems;
    if (!innerCut && edge.length && !tgProblems.some((p) => p.startsWith('cut_') || p === 'too_close')) {
      tgProblems = tgProblems.filter((p) => p !== 'no_text').concat(edge);
    }
    let problems = verdict.soft.concat(tgProblems.filter((p) => !(verdict.soft.length && p === 'no_text')));
    if (!problems.length) problems = [task === 'date' ? 'no_date' : 'unclear_text'];
    if (!o.photo && problems.length && m.sharpness < Q.THRESHOLDS.softBlur && !problems.includes('blurry')) problems.push('blurry');
    return guidanceResult(problems, m, timings, o, Object.assign(data, { all: reading.all }));
  }

  // Lines whose centre lies inside the focus box, in reading order.
  function central(lines, focus) {
    return (lines || []).filter((l) => {
      const cx = (l.bbox.x0 + l.bbox.x1) / 2, cy = (l.bbox.y0 + l.bbox.y1) / 2;
      return cx >= focus[0] && cx <= focus[1] && cy >= focus[2] && cy <= focus[3] && l.text;
    });
  }

  // Group lines into blocks of text (a sign, a label, a paragraph): lines
  // belong together when they are close and of similar size. Signs and text
  // are read from the block nearest the centre, so other items are left out.
  function blocks(lines) {
    const groups = lines.map((l) => [l]);
    const box = (g) => ({
      x0: Math.min(...g.map((l) => l.bbox.x0)), x1: Math.max(...g.map((l) => l.bbox.x1)),
      y0: Math.min(...g.map((l) => l.bbox.y0)), y1: Math.max(...g.map((l) => l.bbox.y1)),
      lh: Math.max(...g.map((l) => l.bbox.y1 - l.bbox.y0))
    });
    const near = (a, b) => {
      const A = box(a), B = box(b);
      const lh = Math.max(A.lh, B.lh);
      const similar = Math.min(A.lh, B.lh) / lh > 0.65;
      const gapY = Math.max(0, Math.max(A.y0, B.y0) - Math.min(A.y1, B.y1));
      const gapX = Math.max(0, Math.max(A.x0, B.x0) - Math.min(A.x1, B.x1));
      return similar && gapY < lh * 1.3 && gapX < lh * 1.5;
    };
    let merged = true;
    while (merged) {
      merged = false;
      outer: for (let i = 0; i < groups.length; i++) for (let j = i + 1; j < groups.length; j++) {
        if (near(groups[i], groups[j])) { groups[i] = groups[i].concat(groups[j]); groups.splice(j, 1); merged = true; break outer; }
      }
    }
    return groups.map((g) => ({ lines: g.sort((a, b) => a.bbox.y0 - b.bbox.y0 || a.bbox.x0 - b.bbox.x0), box: box(g) }));
  }

  // The block the user is pointing at: it must reach into the middle of the
  // view, otherwise it belongs to something else and we zoom in instead.
  // For signs, big lettering near the centre wins over small print that
  // happens to be closer to it.
  function nearestBlock(lines, task) {
    const inMiddle = (b) => b.box.x1 > 0.3 && b.box.x0 < 0.7 && b.box.y1 > 0.3 && b.box.y0 < 0.7;
    lines = lines.filter((l) => l.confidence >= 50); // noise around a sign is not part of it
    const withText = blocks(lines).filter((b) => confidentWords(b.lines) > 0 && inMiddle(b));
    if (!withText.length) return [];
    const dist = (b) => {
      const dx = Math.max(b.box.x0 - 0.5, 0, 0.5 - b.box.x1), dy = Math.max(b.box.y0 - 0.5, 0, 0.5 - b.box.y1);
      return Math.hypot(dx, dy);
    };
    const score = task === 'sign' ? (b) => b.box.lh / (1 + 6 * dist(b)) : (b) => -dist(b);
    return withText.sort((a, b) => score(b) - score(a))[0].lines;
  }

  function confidentWords(lines) {
    return lines.reduce((n, l) => n + (l.words || []).filter((w) => w.confidence >= 70 && w.text.length >= 2).length, 0);
  }

  // Try to answer from a set of central lines. On the first pass a weak date
  // (only "display until") is not accepted yet: the zoom pass may find the use-by.
  function readTask(task, lines, o, firstPass) {
    const text = lines.map((l) => l.text).join('\n');
    if (task === 'date') {
      const all = VA.dates.extractDates(text, { now: o.now });
      const d = VA.dates.pickPrimary(all);
      const ok = !!d && d.confidence >= VA.answer.POLICY.date.minConfidence;
      return { ok: ok && !(firstPass && d.rank <= 1), weakOk: ok, date: d, all };
    }
    if (task === 'read') {
      // Read everything that was read clearly, top to bottom. Unclear lines
      // (tiny print, texture) are skipped rather than spoiling the whole answer.
      const clear = lines.filter((l) => l.confidence >= 70 && /[A-Za-z0-9]{2,}/.test(l.text))
        .sort((a, b) => a.bbox.y0 - b.bbox.y0 || a.bbox.x0 - b.bbox.x0);
      const text = VA.answer.cleanText(clear.map((l) => l.text).join('\n'), 400);
      const strongLine = clear.some((l) => l.confidence >= 80 && /[A-Za-z0-9]{3,}/.test(l.text));
      return { ok: !!text && strongLine, text, confidence: round(clear.reduce((a, l) => a + l.confidence, 0) / (clear.length || 1)), lines: clear };
    }
    lines = nearestBlock(lines, task);
    const words = [].concat(...lines.map((l) => l.words || []));
    const good = lines.filter((l) => l.confidence >= 55);
    const cleaned = VA.answer.cleanText(good.map((l) => l.text).join('\n'));
    const conf = VA.answer.textConfidence(words);
    const ok = !!cleaned && conf >= VA.answer.POLICY[task].minWordConfidence && VA.answer.looksLikeText(words);
    return { ok, text: cleaned, confidence: round(conf) };
  }

  // Where to zoom for pass 2, and how much.
  function zoomPlan(task, lines, sourceW, sourceH) {
    let target, centre = false;
    if (task === 'date') {
      target = lines.filter((l) => DATE_ANCHOR.test(l.text));
      if (!target.length) target = lines.filter((l) => DATE_LIKE.test(l.text));
      // No sign of a date yet: the label may be too small to have been found
      // at all, so enlarge the middle of the view (where the user is aiming)
      // rather than the nearest other text.
      if (!target.length) target = [];
    } else {
      target = nearestBlock(lines, task);
      if (!target.length) target = lines;
    }
    let box, scale;
    if (target.length) {
      // Size the zoom from the smallest target line: date print is usually small.
      const hs = target.map((l) => l.bbox.y1 - l.bbox.y0).sort((a, b) => a - b);
      const lh = task === 'date' ? hs[0] : hs[Math.floor(hs.length / 2)];
      box = {
        x0: Math.min(...target.map((l) => l.bbox.x0)), x1: Math.max(...target.map((l) => l.bbox.x1)),
        y0: Math.min(...target.map((l) => l.bbox.y0)), y1: Math.max(...target.map((l) => l.bbox.y1))
      };
      // Generous margins: pass 1 may have missed the first or last letters.
      const padX = (box.x1 - box.x0) * 0.3 + 0.06, padY = lh * 3 + 0.02;
      box = { x0: box.x0 - padX, x1: box.x1 + padX, y0: box.y0 - padY, y1: box.y1 + padY };
      scale = clamp(ZOOM_TARGET_PX / Math.max(1, lh * sourceH), 1, 3);
    } else if (task === 'sign') {
      // Nothing found: sign lettering may be too big for OCR. Read the whole
      // view, shrunk.
      box = { x0: 0, x1: 1, y0: 0, y1: 1 };
      scale = Math.min(1, 900 / Math.max(sourceW, sourceH));
    } else {
      // Nothing readable yet: the print may be too small. Enlarge the centre.
      box = { x0: 0.2, x1: 0.8, y0: 0.25, y1: 0.75 };
      scale = 2;
      centre = true;
    }
    box = { x0: clamp(box.x0, 0, 1), x1: clamp(box.x1, 0, 1), y0: clamp(box.y0, 0, 1), y1: clamp(box.y1, 0, 1) };
    return { region: { x: box.x0, y: box.y0, w: box.x1 - box.x0, h: box.y1 - box.y0 }, scale, centre };
  }

  function guidanceResult(problems, m, timings, o, data) {
    return { kind: 'guidance', problems, message: VA.quality.guidance(problems, { photo: o && o.photo }),
      metrics: m, timings, data: data || {} };
  }

  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function round(n) { return Math.round(n * 10) / 10; }

  const api = { analyse, PSM, FOCUS, central, zoomPlan, blocks, nearestBlock };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else (root.VA = root.VA || {}).pipeline = api;
})(typeof window !== 'undefined' ? window : globalThis);
