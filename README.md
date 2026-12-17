# Visual Assistant: proof of concept

**Ask a question. Point the camera. Hear the answer.**

A phone web app for blind and low-vision people. You ask something specific,
like *"What's the best-before date on this?"*. The app tells you how to move
the camera ("Move slightly closer and hold still") until it can read the
answer, then says it aloud. If it can't read the answer clearly, it says so
rather than guessing.

**All image processing happens on the phone.** Camera images are never uploaded.

- **Live app:** https://joesmy.github.io/ai_visual_phone_assistant/
- **Feasibility test harness:** https://joesmy.github.io/ai_visual_phone_assistant/harness/

> Proof of concept for IOT6000U Assessment 002 (QMUL). It is an information
> tool. It is not a mobility aid and does not give food-safety or medical advice.

---

## What you can ask

| Question type | Example | How it is answered |
|---|---|---|
| Dates | "What's the best-before date?" | OCR + UK date parsing; answers only when 2 of 3 frames agree |
| Text | "Read the label" | OCR, cleaned of noise |
| Signs | "What does this sign say?" | OCR tuned for large single-block text |
| Colour | "What colour is this T-shirt?" | Colour science (CIELAB), no AI model needed |
| Find / identify | "Where is my mug?", "What is this?" | Object detection limited to everyday household items |

Ask by voice, tap a quick-question button, or type. Unsupported questions
("Where are my keys?") get an honest answer listing what the app can do.

## Using it

1. Open the live link on a phone and tap **Start** (allows camera, microphone and speech).
2. Tap **Ask a question**, or a quick question.
3. Point the camera and follow the spoken guidance.

**Screen reader users** (TalkBack or VoiceOver): open **Settings** and turn on
*"I use a screen reader"*. Answers then go to your screen reader instead of
the app's own voice, so you never hear two voices at once. Everyone else does
not need to change anything.

**On a laptop:** Settings > *Test with a photo instead of the camera*.

## How it works

```
 Spoken / typed question
        │  Web Speech API (speech to text)
        ▼
 Question classifier (src/intent.js): date | read | sign | colour | find | identify | help
        │
        ▼  loop over camera frames
 Image-quality check (src/quality.js, ~2 ms): too dark? blurred? glare?
        │ problem ──► spoken guidance: "Move slightly closer and hold still."
        ▼ OK
 Task-specific AI (src/pipeline.js)
        ├─ OCR: PaddleOCR PP-OCRv5 (ONNX Runtime, WebAssembly; Tesseract.js as
        │    fallback), focused on the middle of the view:
        │    pass 1 reads the view; signs and text zoom in if needed.
        │    Dates: find the label (USE BY, BEST BEFORE, EXP) or date-shaped
        │    text, read it several ways (enlarged at two sizes; the line read
        │    directly, straightened, with dots joined), and vote (src/ocr.js)
        │    ──► date parsing (src/dates.js): sell-by / production dates excluded
        ├─ Object detection: COCO-SSD (TensorFlow.js, WebGL), household classes
        └─ Colour naming: CIELAB colour space (src/colour.js)
        │
        ▼
 Result checking (src/answer.js): same reading on 2 of 3 frames? otherwise keep
 guiding, and after a time limit, decline honestly
        │
        ▼
 Spoken answer (Web Speech synthesis) or screen-reader live region
```

The same `pipeline.js` is used by the app and by the test harness, so the
harness measures exactly the code users run.

| File | Purpose |
|---|---|
| `index.html`, `style.css` | Accessible, high-contrast mobile UI with a strict security policy |
| `src/app.js` | Camera, speech in and out, the question loop, screen-reader mode |
| `src/intent.js` | Question to task classifier (rules-based, offline, explainable) |
| `src/quality.js` | Brightness, blur, glare and text-position checks, plus guidance phrases |
| `src/dates.js` | Finds dates in OCR text, UK formats, fixes OCR misreads; recognises sell-by, display-until and production dates only to exclude them |
| `src/colour.js` | Colour naming in CIELAB, with low-light and warm-light caution |
| `src/objects.js` | Find and identify, limited to a household object set |
| `src/answer.js` | Multi-frame agreement, answer wording, honest decline messages |
| `src/pipeline.js` | One pass of the pipeline on one frame (shared with the harness): centre focus, zoom pass, date voting, safety checks |
| `src/ocr.js` | OCR adapters (PaddleOCR default, Tesseract fallback): crop and enlarge any part of the full-resolution frame; direct single-line reader with straightening and dot joining |
| `tools/paddle-bundle/` | Reproducible build of the self-hosted PaddleOCR bundle |
| `src/csp-shim.js` | Lets TensorFlow.js run under the strict security policy without `eval` |
| `harness/` | Feasibility test harness and the synthetic test set |
| `tools/make_testset.py` | Generates the controlled test set (labels, signs, T-shirts; blur, dark, glare, angle, cropped) |
| `tools/make_realistic.py` | Generates the realistic set: real-size print, clutter, phone frame and photo sizes |
| `tools/make_dotmatrix.py` | Generates the dot-matrix set: inkjet-style dotted dates, sell-by and production dates as distractors |
| `tools/update_sri.js` | Writes integrity hashes for every script |
| `tests/*.test.js` | 103 unit tests (Node's built-in test runner) |
| `tests/browser/e2e.py` | Browser tests: real app, fake camera, privacy, security policy, accessibility |
| `vendor/` | Self-hosted, pinned third-party libraries |
| `docs/` | Results, privacy and security evidence, checklists, investigations |

## Technical decisions

| Decision | Alternatives considered | Rationale |
|---|---|---|
| Web app (HTML/JS) running in the phone browser | Native Android/iOS app; Python server | One codebase for Android and iPhone, nothing to install, and on-device processing. A server would mean uploading camera frames. |
| Pipeline of small specialised models plus rules | One vision language model (VLM) | A VLM large enough to be reliable runs in the cloud (privacy), costs money per question, and can invent plausible answers. The pipeline runs on the phone and can refuse to answer when unsure. A VLM is future work, as an opt-in feature with a clear warning. |
| PaddleOCR PP-OCRv5 for OCR, self-hosted (Tesseract.js fallback) | Tesseract alone; dot-joining image processing; a dot-matrix Tesseract model; cloud OCR APIs; ML Kit (native only) | On the author's real photos, only PaddleOCR read the dot-matrix dates (2/2 vs 0/2) and whole lines of text. The dot-matrix Tesseract model is "all rights reserved". Runs in the browser via WebAssembly; Apache 2.0 / MIT. Costs: about 28 MB on first use and slower reading (`docs/harness-results.md`, iteration 6). |
| Dates found from their label, read several ways, and voted on | Trust one read; correct digits freely; a cloud vision model | One read of dot-matrix print can be a digit out. Several independent reads that must agree turned 16.7% wrong into 6.7% on the dot-matrix set and 0% elsewhere, on the device. Repairs are only candidates, never answers on their own (`docs/harness-results.md`, iteration 7). |
| Sell-by, display-until and production dates recognised only to be excluded | Ignore them; report them as the date | Ignoring them would make them look like unlabelled dates and be read out; they are for the shop or factory, not the shopper. |
| Greyscale image and page mode per task | One setting for everything | Measured with the harness: signs went from 33% to 100% correct in clear conditions (`docs/harness-results.md`) |
| Cheap quality checks before OCR | Run OCR on every frame | Dark or blurred frames are rejected in about 2 ms instead of spending about 0.2 s (desktop) on OCR that will fail |
| 2-of-3 frame agreement for dates | Answer from the first reading | A wrong date is a food-safety risk; agreement filters out one-off misreads. Signs and text answer on one confident read. |
| Household object set for find and identify (about 50 COCO classes) | All 80 classes; kerbs and stairs | 001 feedback: target specific groups of objects. Kerbs and stairs are not in COCO and are safety-critical (`docs/kerb-stairs-investigation.md`). |
| Rules-based question classifier | An NLP model | Five question types do not need a model; rules are instant, offline, explainable and unit tested |
| Browser speech recognition (PoC only) | On-device Whisper | Keeps the PoC small. In Chrome, voice audio goes to Google; this is disclosed in the app, with typed and button alternatives (`docs/privacy-security.md`). |

## Testing and evidence

| What | How to run | Where results go |
|---|---|---|
| 103 unit tests | `npm test` (Node 18+) | Console, and CI on every push |
| 25 browser tests (answers incl. small print, 12 MP photos and dot-matrix dates, display-until never given as the date and explained, the "Read:" line, no uploads, Close camera, Settings on a small screen, security policy, axe-core WCAG audit) | `python -m http.server 8765 &` then `python tests/browser/e2e.py` | `docs/evidence/e2e-results.json`, and CI |
| Feasibility harness (324 controlled + 40 realistic + 30 dot-matrix images) | Open `/harness/` (works on a phone), pick a set, press **Run tests** | On screen, plus CSV and JSON downloads |
| Screen reader check | `docs/screen-reader-checklist.md` | Your notes and recordings |

**Desktop baseline results** (`docs/harness-results.md`):
- **The author's real dot-matrix photos:** both dates and all main text read correctly
  (Tesseract: neither).
- **Realistic phone-style images:** 96.9% of dates and 100% of signs read correctly,
  **no wrong dates**.
- **Dot-matrix dates:** 70% read correctly, 23% declined, **6.7% wrong** (2 of 30: the
  model consistently reads a dotted 6 as 5 and 08 as 09). The weakest area.
- **Controlled set:** no wrong dates; unreadable images are declined, not guessed.
- **Speed:** a real photo takes about 0.6 to 0.8 s; a cluttered live frame about 4 s on a
  2-core desktop machine. The first use downloads the text reader (about 28 MB).

### Collecting phone results for the report

1. On your phone, open https://joesmy.github.io/ai_visual_phone_assistant/harness/
2. Choose **Full** and press **Run tests**, then do the same with **Realistic** and **Dot-matrix**. Keep the screen on (a few minutes).
3. Download the CSV and JSON and take screenshots of the summary.
4. Repeat on an older phone if you can: that is where speed limits show.

## Known limitations

- **Synthetic test images** are not real packaging. They change one condition
  at a time, which makes causes clear, but real-world accuracy must be measured
  with real photos and real users.
- **Colour under warm light** is often wrong (white reads as beige). The app warns
  when the light looks warm; proper colour correction is future work.
- **Partial sign readings:** a tilted or partly cropped sign can be read in part
  ("STOP" for "BUS STOP"); 3 of 96 degraded signs in the controlled set.
- **Dot-matrix dates** are the weakest area: 2 of 30 test images get a wrong date
  because the recognition network repeats the same digit mistake, which voting
  cannot catch. A dot-matrix-trained recognition model is the fix.
- **UK date formats only:** numeric dates are read day first. Month-first or
  year-first formats on imported products may be misread or declined.
- **Small print far away:** 3 mm print needs the phone within about 20 cm; the app
  says "move slightly closer" when text is too small.
- **Speed:** PaddleOCR runs on the main thread in WebAssembly. Cluttered scenes take
  several seconds per frame. Next steps: a Web Worker, and WebGPU where available.
- **Download size:** about 28 MB for the text reader on first use (then cached).
- **Object detection** uses the general COCO model: no keys, wallets, kerbs or
  stairs. Its weights download from Google's model storage on first use.
- **Not yet tested with blind or partially sighted users.** This is the most
  important next step.

## Phone-testing round

The first phone test found that dates and text were never read in real scenes, that
guidance contradicted itself, that there was no way to close the camera, and that
Settings did not fit the screen. The fixes, how the problem was reproduced first, and
before-and-after measurements are in `docs/harness-results.md` (iteration 5). A second
phone test with real dot-matrix photos led to switching the text engine to PaddleOCR
(iteration 6). A third found dot-matrix dates still failing and a wrong "Move back";
dates are now found from their label and read several ways with a vote, and
sell-by and production dates are never given (iteration 7).

## Next steps (priority order)

1. Task-based testing with blind and low-vision users (for example via RNIB or
   Guide Dogs networks), using the screen-reader checklist as a starting point.
2. On-device speech recognition, so no audio leaves the phone.
3. Self-host the object-detection weights and add offline caching (service worker).
4. A dot-matrix recognition model (for example trained on the Roboflow DateOCR
   dataset), and a real-photo test set of 20 to 30 dated packs.
5. Colour constancy (white-balance correction) for warm and coloured light.
6. Opt-in vision language model for open questions, with a clear privacy warning.

## Project process

- **Version control:** feature branches, one pull request per feature, each
  linked to a GitHub issue. The first prototype (a navigation object detector) is
  kept on the branch `v0-navigation-prototype`.
- **Task tracking:** GitHub Issues with labels and a milestone.
- **CI:** GitHub Actions runs the unit tests and the browser tests on every push.

## AI use disclosure

This proof of concept was built with **Claude (Anthropic)** used as an agentic
coding assistant, working under the author's direction: requirements, scope
and design decisions came from the author's 001 pitch, feedback and
instructions in conversation. Claude wrote the code, tests, test-set
generator and documentation, ran the harness, and opened the issues and pull
requests (commits are authored as Claude). The author reviewed the work and
tested it on a phone.
*(Author: add how you reviewed and tested the work, and anything you changed yourself.)*

## Licence

MIT. Third-party libraries in `vendor/` keep their own licences: TensorFlow.js
and COCO-SSD (Apache 2.0), PaddleOCR models (Apache 2.0), ppu-paddle-ocr and ONNX
Runtime Web (MIT), Tesseract.js and tesseract.js-core (Apache 2.0),
axe-core in `tests/browser/` (MPL 2.0).
