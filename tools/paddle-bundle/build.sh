#!/bin/sh
# Rebuilds vendor/paddle/ (PaddleOCR + ONNX Runtime, self-hosted) from npm.
# Run from the repository root:  sh tools/paddle-bundle/build.sh
set -e
WORK=$(mktemp -d)
cp tools/paddle-bundle/setup.js tools/paddle-bundle/entry.js "$WORK/"
cd "$WORK"
npm init -y >/dev/null
npm install --silent ppu-paddle-ocr@6.12.0 onnxruntime-web@1.31.1 esbuild
# onnxruntime-web/wasm: CPU (WebAssembly) build only, no WebGPU, keeps the download smaller.
npx esbuild entry.js --bundle --format=iife --minify --target=es2020 \
  --alias:onnxruntime-web=onnxruntime-web/wasm --legal-comments=eof --outfile=paddle-ocr.min.js
cd - >/dev/null
mkdir -p vendor/paddle/ort vendor/paddle/models
cp "$WORK/paddle-ocr.min.js" vendor/paddle/
cp "$WORK"/node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.mjs \
   "$WORK"/node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm vendor/paddle/ort/
echo "Models: download PP-OCRv5_mobile_det_infer.ort, en_PP-OCRv5_mobile_rec_infer.ort and"
echo "ppocrv5_en_dict.txt from github.com/PT-Perkasa-Pilar-Utama/ppu-paddle-ocr-models into vendor/paddle/models/"
node tools/update_sri.js
