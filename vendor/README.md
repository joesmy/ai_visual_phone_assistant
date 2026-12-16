# Third-party libraries (self-hosted)

Copied unmodified from npm at pinned versions, so the app does not depend on a
CDN at runtime. Every `<script>` that loads them carries a Subresource
Integrity hash (`tools/update_sri.js`).

| Path | Package | Version | Licence |
|---|---|---|---|
| `tfjs/tf.min.js` | @tensorflow/tfjs | 4.22.0 | Apache 2.0 |
| `tfjs/coco-ssd.min.js` | @tensorflow-models/coco-ssd | 2.2.3 | Apache 2.0 |
| `tesseract/tesseract.min.js`, `worker.min.js` | tesseract.js | 7.0.0 | Apache 2.0 |
| `tesseract/core/*` | tesseract.js-core (LSTM builds only) | 7.0.0 | Apache 2.0 |
| `tesseract/lang/eng.traineddata.gz` | @tesseract.js-data/eng (4.0.0_best_int) | 1.0.0 | Apache 2.0 |
| `paddle/paddle-ocr.min.js` | ppu-paddle-ocr (+ ppu-ocv), bundled with esbuild (`tools/paddle-bundle/`) | 6.12.0 | MIT |
| `paddle/ort/*` | onnxruntime-web (WebAssembly CPU build) | 1.31.1 | MIT |
| `paddle/models/*` | PaddleOCR PP-OCRv5 mobile detection + English recognition, ONNX Runtime format (from ppu-paddle-ocr-models) | | Apache 2.0 |

PaddleOCR is the default text reader (about 28 MB on first use, then cached by
the browser). Tesseract.js is kept as a fallback for browsers that cannot run it.

The COCO-SSD model weights are downloaded at runtime from Google's
`storage.googleapis.com/tfjs-models` (allowed by the security policy).
