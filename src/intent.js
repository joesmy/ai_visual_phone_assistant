/*
 * Visual Assistant: question understanding (step 3 of the process map).
 *
 * Classifies a spoken or typed question into one task so the right AI tool
 * can be chosen. Rules-based on purpose: it is fast, runs offline, is fully
 * explainable and can be unit tested. Anything it does not recognise is
 * reported as "unknown" rather than guessed.
 *
 * Tasks: date | read | sign | colour | find | identify | help | unknown
 */
(function (root) {
  'use strict';

  // COCO classes the "find" and "identify" tasks support (household / grocery
  // scope, per the 001 feedback: target a specific group of objects).
  // Map of spoken words -> COCO class name.
  const OBJECT_WORDS = {
    cup: 'cup', mug: 'cup', 'coffee cup': 'cup', 'tea cup': 'cup', teacup: 'cup',
    glass: 'wine glass', 'wine glass': 'wine glass',
    bottle: 'bottle', 'water bottle': 'bottle',
    bowl: 'bowl',
    phone: 'cell phone', mobile: 'cell phone', 'mobile phone': 'cell phone',
    'cell phone': 'cell phone', smartphone: 'cell phone',
    remote: 'remote', 'remote control': 'remote', 'tv remote': 'remote', controller: 'remote',
    book: 'book', notebook: 'book',
    laptop: 'laptop', computer: 'laptop',
    keyboard: 'keyboard', mouse: 'mouse',
    tv: 'tv', telly: 'tv', television: 'tv',
    scissors: 'scissors',
    knife: 'knife', fork: 'fork', spoon: 'spoon',
    banana: 'banana', apple: 'apple', orange: 'orange',
    carrot: 'carrot', broccoli: 'broccoli', sandwich: 'sandwich',
    pizza: 'pizza', cake: 'cake', donut: 'donut', doughnut: 'donut',
    chair: 'chair', sofa: 'couch', couch: 'couch', bed: 'bed', table: 'dining table',
    clock: 'clock', vase: 'vase', plant: 'potted plant',
    bag: 'backpack', backpack: 'backpack', rucksack: 'backpack', handbag: 'handbag',
    umbrella: 'umbrella', suitcase: 'suitcase', toothbrush: 'toothbrush',
    microwave: 'microwave', oven: 'oven', fridge: 'refrigerator', refrigerator: 'refrigerator',
    sink: 'sink', toaster: 'toaster',
    dog: 'dog', cat: 'cat', person: 'person', someone: 'person'
  };

  // Things people commonly ask for that the PoC model cannot detect. Listed so
  // the app can say so honestly instead of searching forever.
  const UNSUPPORTED_OBJECTS = ['keys', 'key', 'wallet', 'purse', 'glasses', 'sunglasses',
    'charger', 'pen', 'pill', 'pills', 'medicine', 'card', 'door', 'stairs', 'kerb', 'curb'];

  const RULES = [
    { task: 'help', re: /\b(what can you do|help( me)?$|how do (i|you) use|what can i ask)\b/ },
    { task: 'colour', re: /\b(colou?rs?|shade|hue)\b/ },
    { task: 'date', re: /\b(best[\s-]*before|use[\s-]*by|sell[\s-]*by|expir\w*|out of date|bb date|dates?|go(es)? off)\b/ },
    { task: 'find', re: /\b(where('?s| is| are)|find|locate|look(ing)? for|is there an?|can you see (my|the|a|an))\b/ },
    { task: 'sign', re: /\b(signs?|signpost|notice|platform|street name|road name|bus stop)\b/ },
    { task: 'read', re: /\b(read|say|says|saying|written|writing|text|label|ingredients|instructions|letter|document|words?)\b/ },
    { task: 'identify', re: /\b(what('?s| is) (this|that|it|in front( of me)?)|what am i (holding|looking at)|what can you see|describe|identify|what objects?)\b/ }
  ];

  function normalise(text) {
    return String(text || '')
      .toLowerCase()
      .replace(/[’']/g, "'")
      .replace(/[^a-z0-9' -]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  // Longest matching object phrase in the question, e.g. "coffee cup" over "cup".
  function findObjectWord(text) {
    const words = Object.keys(OBJECT_WORDS).sort((a, b) => b.length - a.length);
    for (const w of words) {
      const re = new RegExp('\\b' + w + 's?\\b');
      if (re.test(text)) return { word: w, cls: OBJECT_WORDS[w] };
    }
    for (const w of UNSUPPORTED_OBJECTS) {
      if (new RegExp('\\b' + w + '\\b').test(text)) return { word: w, cls: null };
    }
    return null;
  }

  function classify(question) {
    const text = normalise(question);
    if (!text) return { task: 'unknown', confidence: 0, text: text };

    let findWithoutObject = null;
    for (const rule of RULES) {
      const m = text.match(rule.re);
      if (!m) continue;
      const result = { task: rule.task, confidence: 0.9, matched: m[0], text: text };

      if (rule.task === 'find') {
        const obj = findObjectWord(text);
        if (!obj) {
          // "Is there a sign?" -> let a later rule (sign) claim it first.
          findWithoutObject = { task: 'find', confidence: 0.5, matched: m[0], text: text, target: null };
          continue;
        }
        result.target = obj.cls;
        result.targetWord = obj.word;
        result.supported = !!obj.cls;
      }
      return result;
    }
    if (findWithoutObject) return findWithoutObject;

    // No keyword, but the question names an object: "my cup?" -> find it.
    const obj = findObjectWord(text);
    if (obj) {
      return { task: 'find', confidence: 0.6, text: text, target: obj.cls,
        targetWord: obj.word, supported: !!obj.cls };
    }
    return { task: 'unknown', confidence: 0, text: text };
  }

  const HELP_TEXT = 'I can read best-before and use-by dates, read text and signs, ' +
    'tell you the colour of something, and find or identify everyday objects ' +
    'like a cup, bottle or phone. Ask a question, then point the camera.';

  const api = { classify, normalise, OBJECT_WORDS, UNSUPPORTED_OBJECTS, HELP_TEXT };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else (root.VA = root.VA || {}).intent = api;
})(typeof window !== 'undefined' ? window : globalThis);
