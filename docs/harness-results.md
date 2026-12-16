# Feasibility test results

The harness (`harness/index.html`) runs the app's own pipeline over two test sets:

- **Controlled set** (324 images, `tools/make_testset.py`): 8 food labels, 6 signs and
  10 T-shirts, each clear and then with **one** problem at a time (blur, darkness,
  glare, tilt, cropping, warm light) at three strengths. This isolates causes.
- **Realistic set** (40 images, `tools/make_realistic.py`): added after phone
  testing. Real-size print (a 3 mm date is 11 to 40 px tall, set by camera distance),
  real capture sizes (1080x1920 live frames, 3024x4032 photos), other packs with text
  around the item, uneven light and shadow, slight defocus and noise.

**Outcomes.** *Correct*: matches the ground truth. *Declined*: the app gave
guidance instead of an answer, which is the safe behaviour. *Wrong*: answered
incorrectly, which is the failure that matters most.

> All tables below use **PaddleOCR**, the app's text engine since iteration 6.
> **Desktop baseline** figures: headless Chrome on a 2-core cloud machine, run on
> 2026-12-16. Phone figures: open `/harness/` on a phone (see README).
> Times are per image for one pass of the pipeline (pass 1, plus zoom passes if needed).

## Realistic set (phone-style images)

| Task | Images | Correct | Declined (safe) | Wrong | Mean time per image | p95 |
|---|---|---|---|---|---|---|
| date | 32 | 90.6% | 9.4% | 0% | 3872 ms | 9822 ms |
| sign | 8 | 100% | 0% | 0% | 1461 ms | 2339 ms |
| all | 40 | 92.5% | 7.5% | 0% | 3389 ms | 9822 ms |

| Condition | Images | Correct | Declined (safe) | Wrong |
|---|---|---|---|---|
| camera close | 8 | 100% | 0% | 0% |
| camera mid | 8 | 87.5% | 12.5% | 0% |
| camera far | 8 | 75% | 25% | 0% |
| photo mid | 8 | 100% | 0% | 0% |

## Controlled set: overall

| Task | Images | Correct | Declined (safe) | Wrong | Mean time per image | p95 |
|---|---|---|---|---|---|---|
| date | 128 | 43.8% | 56.3% | 0% | 1699 ms | 4116 ms |
| sign | 96 | 49% | 47.9% | 3.1% | 712 ms | 1513 ms |
| colour | 100 | 56% | 33% | 11% | 5 ms | 13 ms |
| all | 324 | 49.1% | 46.6% | 4.3% | 884 ms | 2723 ms |

## Controlled set: dates by condition

| Condition | Images | Correct | Declined (safe) | Wrong |
|---|---|---|---|---|
| clear | 8 | 100% | 0% | 0% |
| blur 1 | 8 | 87.5% | 12.5% | 0% |
| blur 2 | 8 | 87.5% | 12.5% | 0% |
| blur 3 | 8 | 62.5% | 37.5% | 0% |
| dark 1 | 8 | 87.5% | 12.5% | 0% |
| dark 2 | 8 | 0% | 100% | 0% |
| dark 3 | 8 | 0% | 100% | 0% |
| glare 1 | 8 | 100% | 0% | 0% |
| glare 2 | 8 | 12.5% | 87.5% | 0% |
| glare 3 | 8 | 0% | 100% | 0% |
| angle 1 | 8 | 87.5% | 12.5% | 0% |
| angle 2 | 8 | 50% | 50% | 0% |
| angle 3 | 8 | 25% | 75% | 0% |
| cropped 1 | 8 | 0% | 100% | 0% |
| cropped 2 | 8 | 0% | 100% | 0% |
| cropped 3 | 8 | 0% | 100% | 0% |

## Controlled set: signs by condition

| Condition | Images | Correct | Declined (safe) | Wrong |
|---|---|---|---|---|
| clear | 6 | 100% | 0% | 0% |
| blur 1 | 6 | 100% | 0% | 0% |
| blur 2 | 6 | 100% | 0% | 0% |
| blur 3 | 6 | 66.7% | 33.3% | 0% |
| dark 1 | 6 | 33.3% | 66.7% | 0% |
| dark 2 | 6 | 0% | 100% | 0% |
| dark 3 | 6 | 0% | 100% | 0% |
| glare 1 | 6 | 83.3% | 16.7% | 0% |
| glare 2 | 6 | 0% | 100% | 0% |
| glare 3 | 6 | 0% | 100% | 0% |
| angle 1 | 6 | 100% | 0% | 0% |
| angle 2 | 6 | 100% | 0% | 0% |
| angle 3 | 6 | 100% | 0% | 0% |
| cropped 1 | 6 | 0% | 83.3% | 16.7% |
| cropped 2 | 6 | 0% | 66.7% | 33.3% |
| cropped 3 | 6 | 0% | 100% | 0% |

## Controlled set: colours by condition

| Condition | Images | Correct | Declined (safe) | Wrong |
|---|---|---|---|---|
| clear | 10 | 100% | 0% | 0% |
| dark 1 | 10 | 0% | 100% | 0% |
| dark 2 | 10 | 0% | 100% | 0% |
| dark 3 | 10 | 0% | 100% | 0% |
| warm 1 | 10 | 80% | 0% | 20% |
| warm 2 | 10 | 50% | 10% | 40% |
| warm 3 | 10 | 40% | 10% | 50% |
| blur 1 | 10 | 100% | 0% | 0% |
| blur 2 | 10 | 90% | 10% | 0% |
| blur 3 | 10 | 100% | 0% | 0% |

## What the results show

- **Dates: no wrong answers on any set.** Realistic images: 90.6% read correctly
  (100% from photos and close-ups). The author's real dot-matrix photos: 2 of 2.
- **Signs:** 100% of realistic and clear signs. Three of 96 degraded signs were read
  only in part when cropped by the frame edge ("BUS ST" for "BUS STOP"); signs seen
  through glare are refused, not guessed.
- **Text:** whole lines, top to bottom; unclear lines are skipped, not guessed.
- **Speed is the trade-off.** PaddleOCR is slower than Tesseract: about 0.6 to 0.8 s
  per real photo, but about 3.9 s per frame (p95 9.8 s) on cluttered 1080x1920
  scenes on a 2-core desktop machine. A confident or double-checked reading
  answers from one frame, which halves the live waiting time. Moving OCR to a
  Web Worker and using WebGPU where available are the next speed steps.
- **Colour under warm light** remains the weakest area (up to 50% wrong at the
  strongest setting); the app warns when the light looks warm.

## Design iterations driven by the harness

| Iteration | Change | Effect |
|---|---|---|
| 1 | First version | Clear labels 50% correct, clear signs 17%. White labels were mistaken for glare. |
| 2 | Realistic exposure in test images; glare made a *soft* check | Clear labels 87.5% correct |
| 3 | Greyscale for OCR; page mode chosen per task | Clear signs 33% → 100% |
| 4 | Safety rules (nearest label wins, month-only dates need a label, un-padded dates need more confidence, colour needs more light) | Date wrong answers 2.3% → 0.8% |
| 6 | **After the second phone test** (real dot-matrix photos): switched the text engine from Tesseract.js to **PaddleOCR PP-OCRv5** (ONNX Runtime, self-hosted); reading text returns every clear line instead of one block; a date is followed by a second zoom when the first finds only its label; dates with a cut-off year are refused | Real photos 0/2 → 2/2 dates; realistic signs 50% → 100%; realistic dates 87.5% → 90.6%; no wrong dates |
| 5 | **After phone testing** (see below): read only the text in the middle of the view; zoom into the date line at full camera resolution; accept a zoomed date only if two zoom sizes agree; sharpness measured on the strongest edges; invert light-on-dark signs; Close camera button; Settings fits phones | Realistic dates 46.9% → 87.5% correct, wrong 3.1% → 0%; realistic signs 0% → 50% correct, 0% wrong |

## Phone testing round (iteration 5)

**What the author found on a real phone:** date and text reading never worked, from
the live camera or an uploaded photo; the app said "move closer" and "move back" at
the same time; it seemed to give up too quickly; there was no way to close the camera
and go back; the Settings Done button was off the bottom of the screen.

**Reproduced first.** The controlled set had drawn labels large on a plain table,
so it missed the problem. The realistic set was built to match real conditions, and
the old version failed on it the same way: dates 46.9% correct (3.1% wrong), signs
0%, with the contradictory "Move slightly closer and move back a little."

**Causes found** (from per-image OCR logs, `ocr_calls` column in the CSV):
1. **Other text in the scene.** OCR read every pack in view. Stray words at the
   frame edges triggered "move back" (text touching both sides) while their small
   size triggered "move closer", and they blocked sign answers completely.
2. **Real print is small.** The frame and uploaded photos were shrunk to 1280 px
   before OCR, turning 3 mm print into 8 to 15 px text, below what Tesseract can read.
3. **The blur check averaged over the whole view**, so a small sign on a plain wall
   counted as "blurred" and OCR was never tried.
4. **20 s time limit and 12 attempts** were too short for a person finding a label.

**Fixes** (each measured with the harness before being kept): read and give guidance
only from text near the centre; zoom pass at full camera resolution aimed at the
"BEST BEFORE / USE BY" line and sized from its height; two zoom sizes must agree on a
date; Full HD camera; photos read at full resolution with photo-specific advice;
percentile-based sharpness; 35 s and 40 attempts; Close camera; scrollable Settings
with Done always visible. Browser tests now check each reported problem.

## Second phone test: dot-matrix dates and text (iteration 6)

**What the author found:** dates printed in dot-matrix (most UK packs) were never
read, and "read text" gave half words or part of a sentence. The author shared two
real photos (a milk bottle, "22 MAY", and a drink bottle, "27/12/24").

**Options compared** (each run on the two real photos first):

| Option | Result | Decision |
|---|---|---|
| Image processing to join the dots, then Tesseract (blur, erosion, thresholding at 2x and 3x) | Partial: "22 My", the bottle date not read | Not enough on its own |
| Dot-matrix Tesseract models (Caltech OCR_Expiration_Date, listed in Tesseract's data contributions) | Not tested in the app: the repository is "all rights reserved"; commercial use must be negotiated | Not usable in an open-source app |
| **PaddleOCR PP-OCRv5** (Apache-2.0) via ppu-paddle-ocr (MIT) and ONNX Runtime Web | **Both dates and all main text read exactly** | **Adopted**, self-hosted, Tesseract kept as fallback |

**Engine comparison** (same pipeline, only the OCR engine changed):

| Test set | Task | Tesseract.js: correct / wrong | PaddleOCR: correct / wrong | Mean time: Tesseract → Paddle |
|---|---|---|---|---|
| Author's 2 real photos (dot-matrix dates) | date | 0 of 2 | **2 of 2** | 0.3 s → 0.8 s |
| Author's 2 real photos | read text | 0 of 2 (one read only "01:23 34446") | **2 of 2** (whole lines) | 0.5 s → 0.6 s |
| Realistic (40) | date | 87.5% / 0% | **90.6% / 0%** | 0.5 s → 3.9 s |
| Realistic (40) | sign | 50% / 0% | **100% / 0%** | 0.8 s → 1.5 s |
| Controlled (324) | date | 34.4% / 0% | **43.8% / 0%** | 0.2 s → 1.7 s |
| Controlled (324) | sign | 38.5% / 3.1% | **49% / 3.1%** | 0.2 s → 0.7 s |

**Costs accepted:** about 28 MB downloaded on first use (cached afterwards) and
slower reading on cluttered scenes. **Not changed:** privacy (all files served
from this site; the security policy still blocks any other connection) and the
safety rules (no wrong dates on any set).
