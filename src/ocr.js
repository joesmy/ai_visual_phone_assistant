/*
 * Visual Assistant: OCR adapter (browser only).
 *
 * Two engines share one interface: PaddleOCR (default, below) and
 * Tesseract.js (fallback for browsers without WebAssembly SIMD).
 * Wraps a Tesseract.js worker. Each call reads one region of the
 * full-resolution frame, so the pipeline can "zoom in" on small print
 * without losing detail:
 *   crop region (0-1 frame coordinates) -> scale -> grey -> recognise
 * Word and line boxes come back in frame coordinates (0-1), whatever the zoom.
 *
 * Used by both the app and the harness, so both run identical OCR.
 */
(function (root) {
  'use strict';

  function createOcr(getWorker, options) {
    const maxSide = (options && options.maxSide) || 2000;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    let currentPsm = null;

    return async function ocr(frame, o) {
      const opts = o || {};
      const worker = await getWorker();
      const psm = opts.psm || '11';
      if (psm !== currentPsm) {
        await worker.setParameters({ tessedit_pageseg_mode: psm });
        currentPsm = psm;
      }
      const sw = frame.sourceWidth, sh = frame.sourceHeight;
      const r = opts.region || { x: 0, y: 0, w: 1, h: 1 };
      const px = {
        x: Math.round(r.x * sw), y: Math.round(r.y * sh),
        w: Math.max(1, Math.round(r.w * sw)), h: Math.max(1, Math.round(r.h * sh))
      };
      const scale = Math.min(opts.scale || 1, maxSide / Math.max(px.w, px.h));
      canvas.width = Math.max(1, Math.round(px.w * scale));
      canvas.height = Math.max(1, Math.round(px.h * scale));
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(frame.source, px.x, px.y, px.w, px.h, 0, 0, canvas.width, canvas.height);
      // Grey image: Tesseract reads coloured text more reliably. A zoomed crop
      // that is mostly dark (white lettering on a dark sign) is inverted,
      // because Tesseract expects dark text on a light background.
      const img = root.VA.quality.greyInPlace(ctx.getImageData(0, 0, canvas.width, canvas.height));
      if (opts.autoInvert) {
        let sum = 0;
        for (let j = 0; j < img.data.length; j += 16) sum += img.data[j];
        if (sum / (img.data.length / 16) < 110) {
          for (let j = 0; j < img.data.length; j += 4) img.data[j] = img.data[j + 1] = img.data[j + 2] = 255 - img.data[j];
        }
      }
      ctx.putImageData(img, 0, 0);

      const { data } = await worker.recognize(canvas, {}, { text: true, blocks: true });
      const map = (b) => ({
        x0: r.x + (b.x0 / canvas.width) * r.w, x1: r.x + (b.x1 / canvas.width) * r.w,
        y0: r.y + (b.y0 / canvas.height) * r.h, y1: r.y + (b.y1 / canvas.height) * r.h
      });
      const words = [], lines = [];
      for (const b of data.blocks || []) for (const p of b.paragraphs) for (const l of p.lines) {
        const lw = l.words.map((w) => ({ text: w.text, confidence: w.confidence, bbox: map(w.bbox) }));
        words.push(...lw);
        lines.push({ text: l.text.trim(), confidence: l.confidence, bbox: map(l.bbox), words: lw });
      }
      return { text: data.text || '', words, lines, region: r, scale, pixels: canvas.width * canvas.height };
    };
  }

  /*
   * PaddleOCR (PP-OCRv5, English) through ONNX Runtime: the default engine.
   * It finds text lines with a detection network, then reads each line with a
   * recognition network. Measured on real photos, it reads dot-matrix dates
   * and whole lines that Tesseract misses or breaks into fragments.
   * Same interface as the Tesseract adapter above.
   */
  function createPaddleOcr(getService, options) {
    const maxSide = (options && options.maxSide) || 2000;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });

    return async function ocr(frame, o) {
      const opts = o || {};
      const service = await getService();
      const sw = frame.sourceWidth, sh = frame.sourceHeight;
      const r = opts.region || { x: 0, y: 0, w: 1, h: 1 };
      const px = {
        x: Math.round(r.x * sw), y: Math.round(r.y * sh),
        w: Math.max(1, Math.round(r.w * sw)), h: Math.max(1, Math.round(r.h * sh))
      };
      const scale = Math.min(opts.scale || 1, maxSide / Math.max(px.w, px.h));
      canvas.width = Math.max(1, Math.round(px.w * scale));
      canvas.height = Math.max(1, Math.round(px.h * scale));
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(frame.source, px.x, px.y, px.w, px.h, 0, 0, canvas.width, canvas.height);

      // The full pipeline (detect, merge rows, pad, read) is used for every
      // call: reading only selected boxes was about 20% faster but clipped
      // characters, which the harness showed costs accuracy.
      // noCache: every frame is read afresh, so "two frames agree" is a genuine
      // second reading (the library otherwise reuses results for identical images).
      const res = await service.recognize(canvas, { noCache: true });
      const map = (b) => ({
        x0: r.x + (b.x / canvas.width) * r.w, x1: r.x + ((b.x + b.width) / canvas.width) * r.w,
        y0: r.y + (b.y / canvas.height) * r.h, y1: r.y + ((b.y + b.height) / canvas.height) * r.h
      });
      const lines = [], words = [];
      for (const row of res.lines || []) {
        const segs = row.filter((sg) => sg.text && sg.text.trim());
        if (!segs.length) continue;
        const boxes = segs.map((sg) => map(sg.box));
        const bbox = { x0: Math.min(...boxes.map((b) => b.x0)), x1: Math.max(...boxes.map((b) => b.x1)),
          y0: Math.min(...boxes.map((b) => b.y0)), y1: Math.max(...boxes.map((b) => b.y1)) };
        const conf = Math.round((segs.reduce((a, sg) => a + sg.confidence, 0) / segs.length) * 100);
        // Words: split each segment, sharing its box out by character count.
        const lw = [];
        segs.forEach((sg, i) => {
          const b = boxes[i], parts = sg.text.trim().split(/\s+/), total = sg.text.trim().length;
          let at = 0;
          for (const t of parts) {
            const start = sg.text.trim().indexOf(t, at);
            lw.push({ text: t, confidence: Math.round(sg.confidence * 100), bbox: {
              x0: b.x0 + (b.x1 - b.x0) * (start / total), x1: b.x0 + (b.x1 - b.x0) * ((start + t.length) / total),
              y0: b.y0, y1: b.y1 } });
            at = start + t.length;
          }
        });
        words.push(...lw);
        lines.push({ text: segs.map((sg) => sg.text.trim()).join(' '), confidence: conf, bbox, words: lw });
      }
      return { text: res.text || '', words, lines, region: r, scale, pixels: canvas.width * canvas.height };
    };
  }

  // Paths are relative to the page (the harness lives one folder down).
  function paddleService(base, opts) {
    const service = new root.VAPaddle.PaddleOcrService({
      model: {
        detection: base + 'vendor/paddle/models/PP-OCRv5_mobile_det_infer.ort',
        recognition: base + 'vendor/paddle/models/en_PP-OCRv5_mobile_rec_infer.ort',
        charactersDictionary: base + 'vendor/paddle/models/ppocrv5_en_dict.txt'
      },
      session: { executionProviders: ['wasm'] }
    });
    return service.initialize().then(() => service);
  }

  const api = { createOcr, createPaddleOcr, paddleService };
  (root.VA = root.VA || {}).ocr = api;
})(typeof window !== 'undefined' ? window : globalThis);
