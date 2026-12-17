/*
 * Visual Assistant: date pattern recognition.
 *
 * Finds dates in OCR text and works out which one the user wants
 * (use-by / best-before over a packing date). Handles the formats printed on
 * UK packaging (18 SEP 2026, 18/09/26, 18.09.2026, 18SEP26, BB END JUN 2027)
 * and common OCR misreads (O for 0, I or l for 1, S for 5, B for 8).
 *
 * UK convention: numeric dates are read day first.
 */
(function (root) {
  'use strict';

  const MONTHS = ['JANUARY', 'FEBRUARY', 'MARCH', 'APRIL', 'MAY', 'JUNE', 'JULY',
    'AUGUST', 'SEPTEMBER', 'OCTOBER', 'NOVEMBER', 'DECEMBER'];
  const MONTH_RE = 'JAN(?:UARY)?|FEB(?:RUARY)?|MAR(?:CH)?|APR(?:IL)?|MAY|JUNE?|JULY?|' +
    'AUG(?:UST)?|SEP(?:T(?:EMBER)?)?|OCT(?:OBER)?|NOV(?:EMBER)?|DEC(?:EMBER)?';

  // Ranked: what a user asking "what's the date on this?" most likely means.
  const LABELS = [
    { label: 'use by', rank: 5, re: /USE[\s.\-]*BY/ },
    { label: 'best before end', rank: 4, re: /BEST[\s.\-]*BEFORE[\s.\-]*END|\bBBE\b/ },
    { label: 'best before', rank: 4, re: /BEST[\s.\-]*BEFORE|BEST[\s.\-]*BY|\bB\.?\s?B\b|\bB\/B\b/ },
    { label: 'expiry', rank: 3, re: /\bEXP(IRY|IRES|IRATION|\.)?\b/ },
    // Shop labels tolerate common misreads ("DISFLAY UNTIL", "5ELL BY"), so a
    // misread label never turns a shop date into an unlabelled one.
    { label: 'sell by', rank: 1, re: /[S5]ELL[\s.\-]*[B8]Y/ },
    { label: 'display until', rank: 1, re: /DI[S5]?[PF]?LAY[\s.\-]*UN?T[I1L]?L|D[I1]SPLAY/ },
    { label: 'production', rank: 0, re: /PACKED\s*(ON|:)|\bPKD\b|PRODUCED\s*(ON|:)|\bMFG\b|\bMFD\b|\bPR[O0]D(UCTION)?\b|\bMANUF/ }
  ];
  // Sell-by, display-until and production dates are for the shop or the
  // factory, not the shopper: they are recognised only so that they are never
  // given as the answer to "what's the date?".
  const EXCLUDED_RANK = 1;

  function monthIndex(name) {
    const n = name.toUpperCase();
    for (let i = 0; i < 12; i++) if (MONTHS[i].startsWith(n.slice(0, 3))) return i;
    return -1;
  }

  function daysInMonth(y, m) { return new Date(Date.UTC(y, m + 1, 0)).getUTCDate(); }

  function fullYear(y) {
    const n = parseInt(y, 10);
    return y.length <= 2 ? 2000 + n : n;
  }

  // Fix characters OCR commonly confuses with digits, but only inside tokens
  // that already look numeric, so words like "BEST" are left alone.
  function fixDigits(token) {
    return token.replace(/[Oo]/g, '0').replace(/[Il|]/g, '1')
      .replace(/[Ss]/g, '5').replace(/B/g, '8').replace(/Z/g, '2');
  }

  function prepare(text) {
    let fixed = 0;
    let t = String(text || '').replace(/\r/g, '');
    // Separators misread on dot-matrix print: "2027,08.30", "09--10-2027".
    t = t.replace(/(\d)\s?,\s?(?=\d)/g, (m, a) => { fixed++; return a + '.'; })
      .replace(/(\d)\s?([\/.\-])\s?\2\s?(?=\d)/g, (m, a, sep) => { fixed++; return a + sep; });
    // Numeric-looking tokens: 18/O9/2O26, 1B.09.26
    t = t.replace(/[0-9OoIl|SBZ]{1,4}(?:\s?[\/.\-]\s?[0-9OoIl|SBZ]{1,4}){2}/g, (m) => {
      if (!/\d/.test(m)) return m;
      const f = fixDigits(m);
      if (f !== m) fixed++;
      return f;
    });
    t = t.toUpperCase();
    // Day before a month name: "1B SEP" -> "18 SEP"; month misreads "0CT" -> "OCT".
    t = t.replace(new RegExp('\\b([0-9OIlSB]{1,2})(?=\\s?(?:' + MONTH_RE + ')\\b)', 'g'), (m) => {
      if (!/\d/.test(m)) return m;
      const f = fixDigits(m);
      if (f !== m) fixed++;
      return f;
    });
    // Year after a month name: "SEP 2O26" -> "SEP 2026".
    t = t.replace(new RegExp('\\b(' + MONTH_RE + ')(\\.?[\\s\\-\\/]?)([0-9OISBZ]{2,4})\\b', 'g'),
      (m, mon, sep, yr) => {
        if (!/\d/.test(yr)) return m;
        const f = fixDigits(yr);
        if (f !== yr) fixed++;
        return mon + sep + f;
      });
    // Month misread inside compact dot-matrix dates: "185EP27" -> "18SEP27".
    const LETTER = { 0: 'O', 1: 'I', 5: 'S', 8: 'B', 6: 'G', 2: 'Z', 4: 'A' };
    t = t.replace(/\b(\d{1,2})([A-Z0-9]{3})(\d{2}|\d{4})\b/g, (m, d, mon, y) => {
      if (!/\d/.test(mon) || !/[A-Z]/.test(mon)) return m;
      const fixedMon = mon.replace(/\d/g, (c) => LETTER[c] || c);
      if (!new RegExp('^(' + MONTH_RE + ')$').test(fixedMon)) return m;
      fixed++;
      return d + fixedMon + y;
    });
    // One wrong letter in a month between a day and a year: "18 SKP 2026" -> SEP.
    // Only when exactly one month is one letter away (JUM could be JUN or JUL: left alone).
    const SHORT = MONTHS.map((x) => x.slice(0, 3));
    t = t.replace(/\b(\d{1,2})(\s?)([A-Z]{3})(\s?)(\d{4}|\d{2})\b/g, (m, d, s1, mon, s2, y) => {
      if (SHORT.includes(mon) || /^(SEPT?|JUNE|JULY)$/.test(mon)) return m;
      const close = SHORT.filter((x) => [0, 1, 2].filter((i) => x[i] !== mon[i]).length === 1);
      if (close.length !== 1) return m;
      fixed++;
      return d + s1 + close[0] + s2 + y;
    });
    t = t.replace(/\b0CT/g, 'OCT').replace(/\bN0V/g, 'NOV').replace(/\b0EC/g, 'DEC');
    return { text: t, fixed: fixed };
  }

  // The label nearest before the date wins ("DISPLAY UNTIL 08 JAN USE BY 10 JAN":
  // the second date belongs to USE BY, not to DISPLAY UNTIL).
  function labelBefore(text, index) {
    const before = text.slice(Math.max(0, index - 32), index);
    let best = null, bestEnd = -1;
    for (const l of LABELS) {
      const re = new RegExp(l.re.source, 'g');
      let m;
      while ((m = re.exec(before))) {
        const end = m.index + m[0].length;
        if (end > bestEnd || (end === bestEnd && l.rank > best.rank)) { best = l; bestEnd = end; }
        if (!m[0].length) re.lastIndex++;
      }
    }
    return best;
  }

  function plausibility(date, now) {
    const years = (date - now) / (365.25 * 24 * 3600 * 1000);
    return years >= -3 && years <= 6;
  }

  function make(y, m, d, precision, raw, index, baseConf, ctx) {
    if (y < 2000 || y > 2099 || m < 0 || m > 11) return null;
    if (precision === 'day' && (d < 1 || d > daysInMonth(y, m))) return null;
    const date = new Date(Date.UTC(y, m, precision === 'day' ? d : daysInMonth(y, m)));
    let confidence = baseConf;
    if (!plausibility(date, ctx.now)) confidence *= 0.5;
    const lab = labelBefore(ctx.text, index);
    if (lab) confidence = Math.min(1, confidence + 0.05);
    const iso = y + '-' + String(m + 1).padStart(2, '0') +
      (precision === 'day' ? '-' + String(d).padStart(2, '0') : '');
    return {
      iso: iso,
      precision: precision,
      year: y, month: m + 1, day: precision === 'day' ? d : null,
      raw: raw.trim(),
      label: lab ? lab.label : null,
      rank: lab ? lab.rank : 2,
      confidence: Math.round(confidence * 100) / 100,
      index: index
    };
  }

  function extractDates(text, opts) {
    const now = (opts && opts.now) ? new Date(opts.now) : new Date();
    const prep = prepare(text);
    const t = prep.text;
    const ctx = { text: t, now: now };
    const found = [];
    const taken = []; // character ranges already used by a match
    const overlaps = (s, e) => taken.some(([a, b]) => s < b && e > a);
    const add = (r, s, e) => { if (r && !overlaps(s, e)) { found.push(r); taken.push([s, e]); } };
    const penalty = prep.fixed ? 0.1 : 0;
    let m;

    // 1. ISO: 2026-09-18
    const iso = /\b(20\d{2})[\-\/.](\d{1,2})[\-\/.](\d{1,2})\b/g;
    while ((m = iso.exec(t))) {
      const short = m[2].length === 1 || m[3].length === 1 ? 0.3 : 0; // "2027.8.3": a digit lost
      add(make(+m[1], +m[2] - 1, +m[3], 'day', m[0], m.index, 0.85 - penalty - short, ctx),
        m.index, m.index + m[0].length);
    }

    // 2. Day + month name (+ optional year): 18 SEP 2026, 18SEP26, 18th September
    const dmy = new RegExp('\\b(\\d{1,2})(?:ST|ND|RD|TH)?[\\s.\\-\\/]{0,2}(' + MONTH_RE +
      ')\\b\\.?[\\s.\\-\\/,]{0,2}(\\d{4}|\\d{2}(?!\\d))?', 'g');
    const dmyCompact = new RegExp('\\b(\\d{1,2})(' + MONTH_RE + ')(\\d{2}|\\d{4})\\b', 'g');
    for (const re of [dmyCompact, dmy]) {
      while ((m = re.exec(t))) {
        const mi = monthIndex(m[2]);
        if (m[3]) {
          add(make(fullYear(m[3]), mi, +m[1], 'day', m[0], m.index, 0.9 - penalty, ctx),
            m.index, m.index + m[0].length);
        } else if (/^[\s.\-\/,]{0,2}\d{1,3}(?!\d)/.test(t.slice(m.index + m[0].length))) {
          // A stray digit or two after the month ("2 DEC 2"): the year was cut
          // off, so this is not a date "with no year printed". Not trusted.
          const r = make(now.getUTCFullYear(), mi, +m[1], 'day', m[0], m.index, 0.3, ctx);
          if (r) r.yearInferred = true;
          add(r, m.index, m.index + m[0].length);
        } else {
          // No year printed: assume the next occurrence (dates on food are recent/future).
          let y = now.getUTCFullYear();
          const candidate = new Date(Date.UTC(y, mi, +m[1]));
          if (candidate < new Date(now.getTime() - 183 * 864e5)) y += 1;
          // UK milk and many chilled foods print only "22 MAY": common, so trusted
          // a little more than before (still needs two agreeing reads).
          const r = make(y, mi, +m[1], 'day', m[0], m.index, 0.7 - penalty, ctx);
          if (r) r.yearInferred = true;
          add(r, m.index, m.index + m[0].length);
        }
      }
    }

    // 3. Numeric day first: 18/09/2026, 18.09.26, 18-9-26
    const num = /\b(\d{1,2})\s?([\/.\-])\s?(\d{1,2})\s?([\/.\-])\s?(\d{4}|\d{2})\b/g;
    while ((m = num.exec(t))) {
      const yr = m[5];
      let d = +m[1], mo = +m[3];
      let conf = (yr.length === 4 ? 0.85 : 0.75) - penalty;
      // Mixed separators ("27/12-24") mean a separator was misread: a little less trusted.
      if (m[2] !== m[4]) conf -= 0.1;
      // UK packs print 02/01/26; "2/1/26" usually means a digit was lost
      // ("09-1 -2027" for 09-10-2027), so it is never trusted on its own.
      if (m[1].length === 1 || m[3].length === 1) conf -= 0.35;
      let ambiguous = false;
      if (mo > 12 && d <= 12) { const x = d; d = mo; mo = x; ambiguous = true; conf -= 0.15; }
      const r = make(fullYear(yr), mo - 1, d, 'day', m[0], m.index, conf, ctx);
      if (r && ambiguous) r.ambiguous = true;
      add(r, m.index, m.index + m[0].length);
      // Claim the text even if invalid (31/02/2027), so "02/2027" is not reused.
      if (!r) taken.push([m.index, m.index + m[0].length]);
    }

    // 4. Month + year only: BEST BEFORE END JUN 2027, EXP 06/2027.
    // Only trusted straight after a label: "JAN 2027" alone may be a date whose
    // day was lost to blur, and reporting it would be misleading.
    // A digit just before the month means a day was there but misread
    // ("USE BY 0 JAN 2027"): not a month-only date.
    const labelled = (i) => !/\d\W{0,2}$/.test(t.slice(Math.max(0, i - 4), i)) &&
      (/(END|BEFORE|BBE|BB|EXP\.?|EXPIRY|EXPIRES|BY)[\s:.\-]{0,3}$/.test(t.slice(Math.max(0, i - 12), i)) ||
       !!labelBefore(t, i)); // tolerate a misread word in between ("BEST BEFORE ENp JUN 2027")
    const my = new RegExp('\\b(' + MONTH_RE + ')\\b\\.?[\\s.\\-\\/]{0,2}(\\d{4}|\\d{2})\\b', 'g');
    while ((m = my.exec(t))) {
      add(make(fullYear(m[2]), monthIndex(m[1]), null, 'month', m[0], m.index,
        (labelled(m.index) ? 0.8 : 0.45) - penalty, ctx), m.index, m.index + m[0].length);
    }
    const myNum = /\b(\d{1,2})\s?\/\s?(20\d{2})\b/g;
    while ((m = myNum.exec(t))) {
      add(make(+m[2], +m[1] - 1, null, 'month', m[0], m.index, (labelled(m.index) ? 0.7 : 0.45) - penalty, ctx),
        m.index, m.index + m[0].length);
    }

    if (opts && opts.repair) repairs(t, found, ctx);
    return found.sort((a, b) => a.index - b.index);
  }

  // Digits that dot-matrix print makes look alike.
  const CONFUSED = { 0: '869', 8: '063', 6: '508', 5: '63', 3: '85', 9: '08', 1: '7', 7: '1', 2: '7' };

  // A numeric date that cannot exist ("30/13/26", "2027.99.30") may be one
  // misread digit away from a real one. If exactly one single-digit change
  // gives a valid date, it is kept as a low-confidence candidate: it can only
  // become the answer if other, independent reads agree with it.
  function repairs(t, found, ctx) {
    const re = /\b(\d{2})([\/.\-])(\d{2})[\/.\-](\d{4}|\d{2})\b|\b(20\d{2})[\/.\-](\d{2})[\/.\-](\d{2})\b/g;
    let m;
    while ((m = re.exec(t))) {
      if (found.some((f) => f.index === m.index)) continue;
      const parts = m[5] ? [m[7], m[6], m[5]] : [m[1], m[3], m[4]]; // day, month, year
      const valid = (p) => { const y = fullYear(p[2]), mo = +p[1] - 1, d = +p[0];
        return mo >= 0 && mo < 12 && d >= 1 && y >= 2000 && d <= daysInMonth(y, mo); };
      if (valid(parts)) continue;
      const options = [];
      for (let i = 0; i < 3; i++) for (let j = 0; j < parts[i].length; j++) {
        for (const c of CONFUSED[parts[i][j]] || '') {
          const q = parts.slice(); q[i] = q[i].slice(0, j) + c + q[i].slice(j + 1);
          if (valid(q)) options.push(q);
        }
      }
      if (options.length !== 1) continue;
      const q = options[0];
      const r = make(fullYear(q[2]), +q[1] - 1, +q[0], 'day', m[0], m.index, 0.55, ctx);
      if (r) { r.repaired = true; found.push(r); }
    }
  }

  // The date the user most likely wants: highest label rank, then confidence.
  // Sell-by, display-until and production dates are never chosen.
  function pickPrimary(dates) {
    const usable = dates.filter((d) => d.rank > EXCLUDED_RANK);
    if (!usable.length) return null;
    return usable.sort((a, b) => b.rank - a.rank || b.confidence - a.confidence)[0];
  }

  // Dates that are only for the shop or factory (sell by, display until, production).
  function excluded(dates) { return dates.filter((d) => d.rank <= EXCLUDED_RANK); }

  function spoken(d) {
    if (!d) return '';
    const month = MONTHS[d.month - 1].charAt(0) + MONTHS[d.month - 1].slice(1).toLowerCase();
    if (d.precision === 'month') {
      return (d.label === 'best before end' ? 'the end of ' : '') + month + ' ' + d.year;
    }
    return d.day + ' ' + month + (d.yearInferred ? '' : ' ' + d.year);
  }

  const api = { extractDates, pickPrimary, excluded, spoken, prepare, MONTHS, LABELS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else (root.VA = root.VA || {}).dates = api;
})(typeof window !== 'undefined' ? window : globalThis);
