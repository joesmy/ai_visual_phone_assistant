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

The COCO-SSD model weights are downloaded at runtime from Google's
`storage.googleapis.com/tfjs-models` (allowed by the security policy).
