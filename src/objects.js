/*
 * Visual Assistant: finding and identifying everyday objects.
 *
 * Uses COCO-SSD detections (TensorFlow.js, on the device). Following the 001
 * feedback, results are limited to a household / grocery set of classes
 * rather than everything the model knows: fewer, relevant answers and fewer
 * false alarms. Note the model still scores all 80 classes, so the scope
 * improves relevance, not speed (see README).
 *
 * detection: { class, score, bbox: [x, y, width, height] }
 */
(function (root) {
  'use strict';

  const HOUSEHOLD = new Set([
    'bottle', 'wine glass', 'cup', 'bowl', 'fork', 'knife', 'spoon',
    'banana', 'apple', 'orange', 'broccoli', 'carrot', 'sandwich', 'pizza', 'donut', 'cake', 'hot dog',
    'cell phone', 'remote', 'laptop', 'keyboard', 'mouse', 'tv', 'book', 'clock', 'scissors',
    'vase', 'potted plant', 'teddy bear', 'toothbrush', 'hair drier',
    'chair', 'couch', 'bed', 'dining table', 'toilet', 'sink', 'refrigerator', 'microwave', 'oven', 'toaster',
    'backpack', 'handbag', 'umbrella', 'suitcase', 'person', 'dog', 'cat'
  ]);

  const SPOKEN = { 'cell phone': 'phone', 'dining table': 'table', 'potted plant': 'plant',
    tv: 'TV', 'hair drier': 'hair dryer', remote: 'remote control' };

  const MIN_SCORE = 0.5;

  function spokenName(cls) { return SPOKEN[cls] || cls; }
  function article(n) { return (/^[aeiou]/i.test(n) ? 'an ' : 'a ') + n; }

  function position(bbox, w, h) {
    const cx = bbox[0] + bbox[2] / 2, cy = bbox[1] + bbox[3] / 2;
    const horiz = cx < w / 3 ? 'left' : cx > (2 * w) / 3 ? 'right' : 'centre';
    const vert = cy < h / 3 ? 'top' : cy > (2 * h) / 3 ? 'bottom' : 'middle';
    const areaShare = (bbox[2] * bbox[3]) / (w * h);
    return { horiz, vert, near: areaShare > 0.2 || bbox[3] / h > 0.5, areaShare };
  }

  function inScope(dets, scope) {
    return dets.filter((d) => d.score >= MIN_SCORE && (scope === 'all' || HOUSEHOLD.has(d.class)));
  }

  // "Where is my cup?" Returns a spoken answer plus a direction to turn.
  function find(dets, target, w, h) {
    const hits = dets.filter((d) => d.class === target && d.score >= MIN_SCORE)
      .sort((a, b) => b.score - a.score);
    if (!hits.length) return { found: false };
    const p = position(hits[0].bbox, w, h);
    const name = spokenName(target);
    let where;
    if (p.horiz === 'centre' && p.vert === 'middle') where = 'straight ahead';
    else if (p.horiz === 'centre') where = (p.vert === 'top' ? 'ahead, towards the top' : 'ahead, towards the bottom');
    else where = 'on your ' + p.horiz + (p.vert === 'middle' ? '' : ', towards the ' + p.vert);
    return {
      found: true,
      centred: p.horiz === 'centre',
      detection: hits[0],
      position: p,
      sentence: 'I can see ' + article(name) + ' ' + where + (p.near ? ', close to the camera.' : '.') +
        (hits.length > 1 ? ' There are ' + hits.length + ' in view.' : '')
    };
  }

  // "What is this?" The most prominent objects, largest and most central first.
  function identify(dets, w, h, scope) {
    const items = inScope(dets, scope || 'household').map((d) => {
      const p = position(d.bbox, w, h);
      const central = p.horiz === 'centre' ? 1 : 0;
      return { d, p, weight: p.areaShare + central * 0.15 + d.score * 0.1 };
    }).sort((a, b) => b.weight - a.weight);
    if (!items.length) return { found: false, sentence: '' };
    const names = [];
    for (const it of items) {
      const n = spokenName(it.d.class);
      if (!names.includes(n)) names.push(n);
      if (names.length === 3) break;
    }
    const main = items[0];
    const listed = names.map(article);
    let s = 'I can see ' + (listed.length === 1 ? listed[0]
      : listed.slice(0, -1).join(', ') + ' and ' + listed[listed.length - 1]);
    s += '. The ' + names[0] + ' is ' + (main.p.horiz === 'centre' ? 'in the centre' : 'on the ' + main.p.horiz) + '.';
    return { found: true, sentence: s, items: items.map((i) => i.d) };
  }

  const api = { HOUSEHOLD, MIN_SCORE, find, identify, position, inScope, spokenName };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else (root.VA = root.VA || {}).objects = api;
})(typeof window !== 'undefined' ? window : globalThis);
