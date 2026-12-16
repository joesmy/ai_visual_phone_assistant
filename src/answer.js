/*
 * Visual Assistant: result checking and cautious response rules
 * (step 7 of the process map).
 *
 * The pitch promised to "only report what it can read" and never guess.
 * This module enforces that:
 *  - Consensus: a date is only spoken once the same reading has been seen on
 *    several frames (default 2 of the last 3 attempts).
 *  - Give up honestly: after too many unclear attempts the app says so.
 *  - Answers are worded as readings ("appears to read"), not as facts.
 */
(function (root) {
  'use strict';

  // Per-task settings: dates matter for food safety, so they need agreement
  // across frames; text and signs answer on one confident reading.
  const POLICY = {
    date: { required: 2, window: 3, maxAttempts: 12, minConfidence: 0.65 },
    read: { required: 1, window: 1, maxAttempts: 12, minWordConfidence: 70 },
    sign: { required: 1, window: 1, maxAttempts: 12, minWordConfidence: 70 }
  };

  function Consensus(opts) {
    this.opts = Object.assign({ required: 2, window: 3, maxAttempts: 8 }, opts);
    this.history = []; // keys (or null for an attempt with no usable result)
    this.payloads = {};
    this.attempts = 0;
  }

  // Record one attempt. key: a comparable reading (e.g. "2026-09-18"), or null.
  Consensus.prototype.add = function (key, payload) {
    this.attempts++;
    this.history.push(key);
    if (this.history.length > this.opts.window) this.history.shift();
    if (key !== null && key !== undefined) this.payloads[key] = payload;

    if (key !== null && key !== undefined) {
      const votes = this.history.filter((k) => k === key).length;
      if (votes >= this.opts.required) {
        return { status: 'answer', key: key, payload: this.payloads[key], votes: votes, attempts: this.attempts };
      }
    }
    if (this.attempts >= this.opts.maxAttempts) return { status: 'give_up', attempts: this.attempts };
    return { status: 'pending', attempts: this.attempts };
  };

  Consensus.prototype.reset = function () {
    this.history = []; this.payloads = {}; this.attempts = 0;
  };

  function dateKey(d) { return d ? d.iso : null; }

  function dateAnswer(d, spokenDate) {
    let s;
    if (d.label === 'best before end') s = 'The label appears to say best before the end of ' + spokenDate.replace(/^the end of /, '') + '.';
    else if (d.label && d.rank <= 1) {
      s = 'I can only see a ' + d.label + ' date. It appears to read ' + spokenDate + '. I can\'t see a use-by or best-before date.';
    } else if (d.label) s = 'The ' + d.label + ' date appears to read ' + spokenDate + '.';
    else s = 'The printed date appears to read ' + spokenDate + '.';
    if (d.yearInferred) s += ' No year is printed.';
    if (d.ambiguous) s += ' The format is unusual, so please double-check it.';
    return s;
  }

  // Keep lines that look like real text; drop OCR noise from textures and edges.
  function cleanText(text, maxChars) {
    const max = maxChars || 300;
    const lines = String(text || '').split(/\n+/).map((l) => l.replace(/\s+/g, ' ').trim())
      .filter((l) => {
        if (l.length < 2) return false;
        const alnum = (l.match(/[A-Za-z0-9]/g) || []).length;
        return alnum >= 2 && alnum / l.length >= 0.6;
      });
    let out = lines.join('. ').replace(/\.\./g, '.');
    if (out.length > max) out = out.slice(0, max).replace(/\s+\S*$/, '') + '… and there is more text.';
    return out;
  }

  // Average confidence of the words OCR kept, 0-100.
  function textConfidence(words) {
    const real = (words || []).filter((w) => /[A-Za-z0-9]{2,}/.test(w.text));
    if (!real.length) return 0;
    return real.reduce((a, w) => a + w.confidence, 0) / real.length;
  }

  // Guard against reading noise as words: most of the text must come from
  // confidently read words of 2+ characters.
  function looksLikeText(words) {
    const real = (words || []).filter((w) => /[A-Za-z0-9]{2,}/.test(w.text));
    const total = real.reduce((a, w) => a + w.text.length, 0);
    if (total < 3) return false;
    const strong = real.filter((w) => w.confidence >= 80).reduce((a, w) => a + w.text.length, 0);
    return strong / total >= 0.6;
  }

  function readAnswer(text, task) {
    return (task === 'sign' ? 'The sign appears to say: ' : 'It says: ') + text;
  }

  const DECLINE = {
    date: "I can't read a date clearly enough to be sure, so I won't guess. Try moving closer or turning the item, then ask again.",
    read: "I can't read the text clearly enough to be sure. Try moving closer or improving the light, then ask again.",
    sign: "I can't read the sign clearly enough to be sure. Try moving closer, then ask again.",
    find: "I couldn't find it in view. Try slowly turning the phone around the room, then ask again.",
    identify: "I can't recognise anything I'm confident about. I'm best with everyday objects like cups, bottles, phones and books.",
    colour: "I couldn't make out a clear colour. Try holding the item closer, in better light."
  };

  const api = { POLICY, Consensus, dateKey, dateAnswer, cleanText, textConfidence, looksLikeText, readAnswer, DECLINE };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else (root.VA = root.VA || {}).answer = api;
})(typeof window !== 'undefined' ? window : globalThis);
