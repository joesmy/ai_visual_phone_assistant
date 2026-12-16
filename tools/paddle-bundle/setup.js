// Runs before the OCR library loads: serve ONNX Runtime from this site, not a CDN.
import * as ort from 'onnxruntime-web';
const here = (document.currentScript && document.currentScript.src) || location.href;
ort.env.wasm.wasmPaths = new URL('ort/', here).href;
ort.env.wasm.numThreads = 1; // GitHub Pages is not cross-origin isolated
ort.env.wasm.proxy = false;
export { ort };
