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

> **Desktop baseline** figures: headless Chrome on a 2-core cloud machine, run on
> 2026-12-16. Phone figures: open `/harness/` on a phone (see README).
> Times are per image for one pass of the pipeline (pass 1, plus zoom passes if needed).

## Realistic set (phone-style images)

| Task | Images | Correct | Declined (safe) | Wrong | Mean time per image | p95 |
|---|---|---|---|---|---|---|
| date | 32 | 87.5% | 12.5% | 0% | 453 ms | 780 ms |
| sign | 8 | 50% | 50% | 0% | 761 ms | 2927 ms |
| all | 40 | 80% | 20% | 0% | 514 ms | 1155 ms |

| Condition | Images | Correct | Declined (safe) | Wrong |
|---|---|---|---|---|
| camera close | 8 | 87.5% | 12.5% | 0% |
| camera mid | 8 | 75% | 25% | 0% |
| camera far | 8 | 87.5% | 12.5% | 0% |
| photo mid | 8 | 100% | 0% | 0% |

## Controlled set: overall

| Task | Images | Correct | Declined (safe) | Wrong | Mean time per image | p95 |
|---|---|---|---|---|---|---|
| date | 128 | 34.4% | 65.6% | 0% | 223 ms | 394 ms |
| sign | 96 | 38.5% | 58.3% | 3.1% | 194 ms | 449 ms |
| colour | 100 | 56% | 33% | 11% | 4 ms | 9 ms |
| all | 324 | 42.3% | 53.4% | 4.3% | 147 ms | 391 ms |

## Controlled set: dates by condition

| Condition | Images | Correct | Declined (safe) | Wrong |
|---|---|---|---|---|
| clear | 8 | 87.5% | 12.5% | 0% |
| blur 1 | 8 | 100% | 0% | 0% |
| blur 2 | 8 | 75% | 25% | 0% |
| blur 3 | 8 | 0% | 100% | 0% |
| dark 1 | 8 | 87.5% | 12.5% | 0% |
| dark 2 | 8 | 0% | 100% | 0% |
| dark 3 | 8 | 0% | 100% | 0% |
| glare 1 | 8 | 12.5% | 87.5% | 0% |
| glare 2 | 8 | 12.5% | 87.5% | 0% |
| glare 3 | 8 | 0% | 100% | 0% |
| angle 1 | 8 | 87.5% | 12.5% | 0% |
| angle 2 | 8 | 87.5% | 12.5% | 0% |
| angle 3 | 8 | 0% | 100% | 0% |
| cropped 1 | 8 | 0% | 100% | 0% |
| cropped 2 | 8 | 0% | 100% | 0% |
| cropped 3 | 8 | 0% | 100% | 0% |

## Controlled set: signs by condition

| Condition | Images | Correct | Declined (safe) | Wrong |
|---|---|---|---|---|
| clear | 6 | 100% | 0% | 0% |
| blur 1 | 6 | 100% | 0% | 0% |
| blur 2 | 6 | 100% | 0% | 0% |
| blur 3 | 6 | 83.3% | 16.7% | 0% |
| dark 1 | 6 | 33.3% | 66.7% | 0% |
| dark 2 | 6 | 0% | 100% | 0% |
| dark 3 | 6 | 0% | 100% | 0% |
| glare 1 | 6 | 16.7% | 66.7% | 16.7% |
| glare 2 | 6 | 0% | 100% | 0% |
| glare 3 | 6 | 0% | 100% | 0% |
| angle 1 | 6 | 100% | 0% | 0% |
| angle 2 | 6 | 50% | 33.3% | 16.7% |
| angle 3 | 6 | 33.3% | 50% | 16.7% |
| cropped 1 | 6 | 0% | 100% | 0% |
| cropped 2 | 6 | 0% | 100% | 0% |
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

- **Dates: no wrong answers on either set.** On realistic images, 87.5% are read correctly
  (100% from photos); the rest get guidance. On the controlled set, unreadable images
  are declined, not guessed.
- **Signs** are read in 100% of clear cases. Three of 96 degraded signs were partly read
  ("STOP" for "BUS STOP" when tilted; "ENIT" for "EXIT" under glare). A partial
  sign is less harmful than a wrong date, but it is the main remaining accuracy risk
  for signs.
- **Dot-matrix print** (orange juice carton) is still often not read.
- **Colour under warm light** is the weakest area (up to 50% wrong at the strongest
  setting). The app warns when the light looks warm.
- **Speed:** a clear label is answered in about 1.4 s in the live app on desktop
  (two agreeing frames); small print that needs zooming takes longer per frame.

## Design iterations driven by the harness

| Iteration | Change | Effect |
|---|---|---|
| 1 | First version | Clear labels 50% correct, clear signs 17%. White labels were mistaken for glare. |
| 2 | Realistic exposure in test images; glare made a *soft* check | Clear labels 87.5% correct |
| 3 | Greyscale for OCR; page mode chosen per task | Clear signs 33% → 100% |
| 4 | Safety rules (nearest label wins, month-only dates need a label, un-padded dates need more confidence, colour needs more light) | Date wrong answers 2.3% → 0.8% |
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
