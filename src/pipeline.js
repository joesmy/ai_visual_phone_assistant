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
    if (task === 'date' && deps.readLine) return readDate(frame, deps, o, m, verdict, timings);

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
    let edge = Q.textGuidance(readLines, sourceH, o.thresholds, readBounds).problems
      .filter((p) => p.startsWith('cut_') || p === 'too_close');
    // Text touching both sides of a zoomed-in region does not mean the user is
    // too close (the bug behind "Move back a little" with small print): it
    // only means that reading is incomplete.
    const fullWidth = readBounds.x <= 0.06 && readBounds.x + readBounds.w >= 0.94;
    const zoomSpan = edge.includes('too_close') && !fullWidth;
    if (zoomSpan) edge = edge.filter((p) => p !== 'too_close');
    const innerCut = zoomSpan || edge.some((p) => (p === 'cut_left' && readBounds.x > 0.06) ||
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
    const only = task === 'date' && onlyExcluded(reading.all || []);
    if (only) problems = verdict.soft.concat([only]);
    if (!problems.length) problems = [task === 'date' ? 'no_date' : 'unclear_text'];
    if (!o.photo && problems.length && m.sharpness < Q.THRESHOLDS.softBlur && !problems.includes('blurry')) problems.push('blurry');
    return guidanceResult(problems, m, timings, o, Object.assign(data, { all: reading.all }));
  }

  // ---- Dates: find the label, read the date beside or under it, and vote ----
  //
  // Dot-matrix dates (the inkjet print on most food packs) are often missed by
  // text detection, or read with one digit wrong. So the detection passes are
  // only used to find WHERE a date is: a date label (USE BY, BEST BEFORE, BB,
  // EXP) or something that looks like a date. That spot is then read directly
  // from the full-resolution frame, as a single line, several times: as it is,
  // and with the dots joined at two strengths. Each read votes for the date it
  // sees. A date is given only if at least two reads agree and no other date
  // gets as many votes; otherwise the app says it cannot read it clearly.
  const DATE_LABEL = /BEST|BEFORE|\bUSE\b|\bUSE ?BY|\bB\.?B\.?E?\b|\bEXP/i;
  const DATE_VOTES_NEEDED = 2;
  const JOIN = [0, 3, 5];        // dot joining strengths (pixels, at the line height below)
  const LINE_PX = 48;            // height each line is scaled to before reading
  const MAX_LINE_READS = 9;      // time limit: at most this many direct reads per frame

  async function readDate(frame, deps, o, m, verdict, timings) {
    const Q = VA.quality;
    const task = 'date';
    const sourceH = frame.sourceHeight || frame.height;
    const sourceW = frame.sourceWidth || frame.width;
    const region1 = PASS1_REGION.date;
    const scale1 = Math.min(1, PASS1_MAX_SIDE / Math.max(region1.w * sourceW, region1.h * sourceH));

    let t = now();
    const pass1 = await deps.ocr(frame, { psm: PSM.pass1, region: region1, scale: scale1 });
    timings.passes = 1;
    const lines1 = central(pass1.lines, FOCUS.date);
    let cands = dateCandidates(lines1);
    let lines = lines1;
    if (!cands.length) {
      // Nothing that looks like a date or a label yet: the print may be too
      // small to have been found. Enlarge the middle of the view and look again.
      const plan = zoomPlan(task, lines1, sourceW, sourceH);
      const pass2 = await deps.ocr(frame, { psm: PSM.zoom.date, region: plan.region, scale: plan.scale, autoInvert: true });
      timings.passes = 2;
      lines = central(pass2.lines, FOCUS.date);
      cands = dateCandidates(lines);
    }
    timings.ocrMs = round(now() - t);

    // Read each candidate several ways and vote.
    t = now();
    const tally = new Map(); // date key -> { votes, date, best confidence, plain (not repaired) }
    const shopDates = new Set(); // dates any read saw labelled sell-by / display-until / production
    const seen = [];         // what was read, for the "Read:" line on screen
    const excludedSeen = [];
    let reads = 0;
    const vote = (text, prefix, box, shop) => {
      if (!text) return;
      const all = VA.dates.extractDates((prefix ? prefix + '\n' : '') + text, { now: o.now, repair: true });
      const ex = VA.dates.excluded(all);
      excludedSeen.push(...ex);
      ex.forEach((d) => shopDates.add(VA.answer.dateKey(d)));
      // A line that only carries a shop or factory label ("DISPLAY UNTIL 05 FEB"):
      // a read that lost the label must not turn its date into "the date".
      if (shop && !all.some((d) => d.rank >= 3)) { all.forEach((d) => { shopDates.add(VA.answer.dateKey(d)); excludedSeen.push(Object.assign({}, d, { label: shop, rank: 0 })); }); return; }
      const d = VA.dates.pickPrimary(all);
      if (!d || d.confidence < 0.5) return;
      const k = VA.answer.dateKey(d);
      const e = tally.get(k) || { votes: 0, rivalOnly: 0, date: d, conf: 0, plain: false, box: box };
      // A weak read (e.g. "09-1-2027", a digit lost) is not a vote for its
      // date, but it still counts against any other date.
      // So is a day and month read the wrong way round (US order, or a misread).
      if ((d.confidence < 0.6 && !d.repaired) || d.ambiguous) { e.rivalOnly++; tally.set(k, e); return; }
      e.votes++;
      if (d.confidence > e.conf) { e.conf = d.confidence; if (!d.repaired) e.date = d; }
      if (!d.repaired && d.confidence >= VA.answer.POLICY.date.minConfidence) e.plain = true;
      tally.set(k, e);
    };
    const agreed = () => winner(tally, shopDates);
    const zoomRead = async (c, second) => {
      const plan = zoomPlan(task, [c.line], sourceW, sourceH);
      // The second look uses a clearly different size, so it is a genuinely
      // independent read (misreads depend on the size of the print).
      const scale = second ? (plan.scale >= 1.5 ? plan.scale * 0.7 : Math.min(3, plan.scale * 1.4)) : plan.scale;
      const res = await deps.ocr(frame, { psm: PSM.zoom.date, region: plan.region, scale: scale, autoInvert: true });
      timings.passes++;
      const zl = res.lines.filter((l) => l.text);
      zl.forEach((l) => seen.push(l.text));
      vote(zl.map((l) => l.text).join('\n'), c.prefix, c.line.bbox, c.shop);
    };
    for (const c of cands.slice(0, 2)) {
      seen.push(c.line.text);
      vote(c.line.text, c.prefix, c.line.bbox, c.shop);
      // Read 1: the area around it, enlarged (finds and straightens the line itself).
      await zoomRead(c, false);
      if (strongWin(agreed())) break;
      // Reads 2-4: the line (or the strip under a label) read directly, as
      // it is and with the dots joined: for dot-matrix print detection misses.
      for (const strip of strips(c, cands)) {
        if (reads >= MAX_LINE_READS) break;
        const rs = await deps.readLine(frame, { region: strip.region, height: LINE_PX, joins: JOIN });
        reads += rs.length;
        for (const r of rs) {
          if (r.text) seen.push(r.text);
          vote(r.text, strip.prefix, c.line.bbox, c.shop);
        }
      }
      if (strongWin(agreed())) break;
      // Read 5: the area again at a different size (misreads depend on size).
      await zoomRead(c, true);
      if (agreed()) break;
    }
    timings.readMs = round(now() - t);
    timings.lineReads = reads;
    timings.ocrMs = round(timings.ocrMs + timings.readMs);

    const shown = Array.from(new Set(seen.map((x) => x.trim()).filter(Boolean))).slice(0, 6);
    const data = { text: shown.join(' | '), zoomed: timings.passes > 1, candidates: cands.length };
    let win = winner(tally, shopDates);
    // Live camera: one clear, confident read that nothing contradicts is
    // passed on, but not as "strong": the app then answers only if the next
    // camera frames agree (two frames out of three). A still photo has no
    // next frame, so there it must be two agreeing reads within the photo.
    if (!win && !o.photo) {
      const list = Array.from(tally.entries()).filter(([k]) => !shopDates.has(k)).map(([, e]) => e);
      if (list.length === 1 && list[0].votes === 1 && list[0].rivalOnly === 0 && list[0].plain && list[0].conf >= 0.8) {
        win = Object.assign({}, list[0], { rival: 0, single: true });
      }
    }
    if (win) {
      const d = win.date;
      // A date with no year printed, at the very edge of the view: the year
      // may be cut off ("22 MAY 2" read as "22 MAY"). Not trusted.
      const lb = win.box;
      const atSide = lb && (lb.x0 <= 0.06 || lb.x1 >= 0.94);
      if (!(d.yearInferred && atSide)) {
        return { kind: 'reading', key: VA.answer.dateKey(d), message: VA.answer.dateAnswer(d, VA.dates.spoken(d)),
          strong: !win.single && strongWin(win),
          data: Object.assign(data, { date: d, votes: win.votes, all: Array.from(tally.values()).map((e) => e.date) }),
          problems: [], metrics: m, timings };
      }
    }

    // No agreed date. Say what was seen and what to do.
    let problems;
    const labelSeen = cands.some((c) => c.label);
    // Every date seen was a shop or factory date (some reads may have lost the label).
    const others = Array.from(tally.keys()).filter((k) => !shopDates.has(k));
    const only = !others.length && onlyExcluded(excludedSeen);
    if (only) problems = verdict.soft.concat([only]);
    else if (labelSeen || others.length) {
      problems = verdict.soft.concat(['date_unclear']);
    } else {
      // Nothing date-like at all. Position advice only from the block in the
      // middle of the view: other packs around it say nothing about distance.
      const block = nearestBlock(lines1.length ? lines1 : lines, 'read');
      const tg = Q.textGuidance(block, sourceH, o.thresholds, region1);
      problems = verdict.soft.concat(tg.problems.filter((p) => p === 'too_small' || p === 'no_text'));
      if (!problems.length) problems = [block.length || lines.length ? 'no_date' : 'no_text'];
    }
    if (!o.photo && m.sharpness < Q.THRESHOLDS.softBlur && !problems.includes('blurry')) problems.push('blurry');
    return guidanceResult(problems, m, timings, o, data);
  }

  // Lines that are, or are next to, a date: a label (USE BY, BEST BEFORE...)
  // or text shaped like a date. Nearest the centre first.
  function dateCandidates(lines) {
    const out = [];
    for (const l of lines) {
      const prep = VA.dates.prepare(l.text).text;
      const label = DATE_LABEL.test(prep);
      const datey = DATE_LIKE.test(prep);
      if (!label && !datey) continue;
      // A line with a shop or factory date (SELL BY, PROD) is still read: it
      // may hold the use-by date too, and the date rules never pick the shop date.
      // Shop-only line: a sell-by / display-until / production label and no
      // use-by, best-before or expiry label.
      const labels = VA.dates.LABELS.filter((x) => x.re.test(prep));
      const shopOnly = labels.length && labels.every((x) => x.rank <= 1) ? labels[0].label : null;
      out.push({ line: l, label: label && !shopOnly, shop: shopOnly, prefix: '' });
    }
    // A date printed on the line under its label ("USE BY" / "03 JAN 2027") is
    // read with that label in front, so the date rules know what kind it is.
    for (const c of out) {
      const b = c.line.bbox, h = b.y1 - b.y0;
      const above = out.find((o) => o !== c && o.label && o.line.bbox.y1 <= b.y0 + h * 0.5 &&
        o.line.bbox.y1 > b.y0 - h * 1.6 && o.line.bbox.x0 < b.x1 && o.line.bbox.x1 > b.x0);
      if (above) c.prefix = above.line.text;
    }
    const dist = (c) => Math.hypot((c.line.bbox.x0 + c.line.bbox.x1) / 2 - 0.5, (c.line.bbox.y0 + c.line.bbox.y1) / 2 - 0.5);
    return out.sort((a, b) => dist(a) - dist(b));
  }

  // The regions to read for one candidate line:
  //   - the line itself, a little wider (dates are often cut short by detection);
  //   - for a label with no date on its line, the strip just below it, where
  //     packs usually print the date (read with the label in front, so that
  //     "BEST BEFORE" + "12/06/27" is understood as a best-before date).
  function strips(c, all) {
    const b = c.line.bbox, h = b.y1 - b.y0, w = b.x1 - b.x0;
    const box = (x0, y0, x1, y1) => {
      x0 = clamp(x0, 0, 1); x1 = clamp(x1, 0, 1); y0 = clamp(y0, 0, 1); y1 = clamp(y1, 0, 1);
      return { x: x0, y: y0, w: Math.max(0.001, x1 - x0), h: Math.max(0.001, y1 - y0) };
    };
    const out = [{ region: box(b.x0 - h * 1.2, b.y0 - h * 0.3, b.x1 + h * 4, b.y1 + h * 0.3), prefix: c.prefix }];
    const hasDate = VA.dates.extractDates(VA.dates.prepare(c.line.text).text, {}).length > 0;
    // Another candidate directly below already holds the date line: read that instead.
    const below = all.some((o) => o !== c && o.line.bbox.y0 > b.y0 + h * 0.5 && o.line.bbox.y0 < b.y1 + h * 1.5 &&
      o.line.bbox.x0 < b.x1 && o.line.bbox.x1 > b.x0);
    if (c.label && !hasDate && !below) {
      const lab = c.line.text;
      out.push({ region: box(b.x0 - h, b.y1 - h * 0.05, b.x1 + Math.max(h * 4, w * 0.3), b.y1 + h * 1.6), prefix: lab });
      out.push({ region: box(b.x0 - h, b.y1 - h * 0.05, b.x1 + Math.max(h * 4, w * 0.3), b.y1 + h * 2.6), prefix: lab });
    }
    return out;
  }

  // The date the reads agree on, if any.
  // The winner needs at least two votes, at least one ordinary (unrepaired)
  // confident read, and a clear majority: more than twice the votes of all
  // other dates put together (2 to 1 is not enough; 3 to 1 is).
  // A date that any read saw as a sell-by or production date ("PROD 01/12/26"
  // misread as "FROD 01/12/26") can never win.
  function winner(tally, shopDates) {
    const list = Array.from(tally.entries()).filter(([k]) => !(shopDates && shopDates.has(k)))
      .map(([, e]) => e).sort((a, b) => b.votes - a.votes || b.conf - a.conf);
    if (!list.length) return null;
    const top = list[0];
    const rival = list.slice(1).reduce((n, e) => n + e.votes + e.rivalOnly, 0);
    if (top.votes < DATE_VOTES_NEEDED || top.votes <= 2 * rival || !top.plain) return null;
    return Object.assign({}, top, { rival });
  }

  // Agreed by at least two reads with no read disagreeing: safe to answer
  // straight away, without waiting for another camera frame.
  function strongWin(w) { return !!w && w.rival === 0; }

  // Only shop or factory dates were seen: name the kind for the guidance.
  function onlyExcluded(all) {
    const ex = VA.dates.excluded(all);
    if (!ex.length || VA.dates.pickPrimary(all)) return null;
    const l = ex[0].label;
    return l === 'sell by' ? 'only_sell_by' : l === 'display until' ? 'only_display_until' : 'only_production';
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

  const api = { analyse, PSM, FOCUS, central, zoomPlan, blocks, nearestBlock, dateCandidates, strips, winner };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else (root.VA = root.VA || {}).pipeline = api;
})(typeof window !== 'undefined' ? window : globalThis);
