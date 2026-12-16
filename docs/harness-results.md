# Feasibility test results

The harness (`harness/index.html`) runs the app's own pipeline over 324 synthetic
test images: 8 food labels, 6 signs and 10 coloured T-shirts, each tested in clear
conditions and then with **one** problem at a time at three strengths
(see `tools/make_testset.py` for the exact settings).

**Outcomes.** *Correct*: the answer matches the ground truth. *Declined*: the app
gave camera guidance instead of an answer, which is the safe behaviour for an
unreadable image. *Wrong*: the app answered incorrectly, which is the failure
that matters most.

> These are **desktop baseline** figures: headless Chrome on a 2-core cloud
> machine, OCR at 1280 px, page mode per task, run on 2026-12-16. Phone
> figures should be collected by opening `/harness/` on a phone (see README).
> Times are per frame, for one pass of the pipeline.

## Overall

| Task | Images | Correct | Declined (safe) | Wrong | Mean time per frame | p95 |
|---|---|---|---|---|---|---|
| date | 128 | 34.4% | 64.8% | 0.8% | 146 ms | 257 ms |
| sign | 96 | 31.3% | 68.8% | 0% | 87 ms | 171 ms |
| colour | 100 | 55% | 33% | 12% | 3 ms | 7 ms |
| all | 324 | 39.8% | 56.2% | 4% | 84 ms | 226 ms |

## Dates by condition

| Condition | Images | Correct | Declined (safe) | Wrong |
|---|---|---|---|---|
| clear | 8 | 87.5% | 12.5% | 0% |
| blur 1 | 8 | 87.5% | 12.5% | 0% |
| blur 2 | 8 | 75% | 25% | 0% |
| blur 3 | 8 | 0% | 100% | 0% |
| dark 1 | 8 | 87.5% | 12.5% | 0% |
| dark 2 | 8 | 0% | 100% | 0% |
| dark 3 | 8 | 0% | 100% | 0% |
| glare 1 | 8 | 0% | 100% | 0% |
| glare 2 | 8 | 0% | 100% | 0% |
| glare 3 | 8 | 0% | 100% | 0% |
| angle 1 | 8 | 87.5% | 12.5% | 0% |
| angle 2 | 8 | 75% | 25% | 0% |
| angle 3 | 8 | 25% | 62.5% | 12.5% |
| cropped 1 | 8 | 25% | 75% | 0% |
| cropped 2 | 8 | 0% | 100% | 0% |
| cropped 3 | 8 | 0% | 100% | 0% |

## Signs by condition

| Condition | Images | Correct | Declined (safe) | Wrong |
|---|---|---|---|---|
| clear | 6 | 100% | 0% | 0% |
| blur 1 | 6 | 100% | 0% | 0% |
| blur 2 | 6 | 83.3% | 16.7% | 0% |
| blur 3 | 6 | 0% | 100% | 0% |
| dark 1 | 6 | 33.3% | 66.7% | 0% |
| dark 2 | 6 | 0% | 100% | 0% |
| dark 3 | 6 | 0% | 100% | 0% |
| glare 1 | 6 | 0% | 100% | 0% |
| glare 2 | 6 | 0% | 100% | 0% |
| glare 3 | 6 | 0% | 100% | 0% |
| angle 1 | 6 | 83.3% | 16.7% | 0% |
| angle 2 | 6 | 50% | 50% | 0% |
| angle 3 | 6 | 50% | 50% | 0% |
| cropped 1 | 6 | 0% | 100% | 0% |
| cropped 2 | 6 | 0% | 100% | 0% |
| cropped 3 | 6 | 0% | 100% | 0% |

## Colours by condition

| Condition | Images | Correct | Declined (safe) | Wrong |
|---|---|---|---|---|
| clear | 10 | 100% | 0% | 0% |
| dark 1 | 10 | 0% | 100% | 0% |
| dark 2 | 10 | 0% | 100% | 0% |
| dark 3 | 10 | 0% | 100% | 0% |
| warm 1 | 10 | 70% | 0% | 30% |
| warm 2 | 10 | 50% | 10% | 40% |
| warm 3 | 10 | 40% | 10% | 50% |
| blur 1 | 10 | 100% | 0% | 0% |
| blur 2 | 10 | 90% | 10% | 0% |
| blur 3 | 10 | 100% | 0% | 0% |

## What the results show

- **Clear and mildly degraded images work.** 87.5% of clear labels and 100% of
  clear signs were read correctly, as were most images with mild blur, mild
  darkness or a tilt of up to 45 degrees.
- **The app declines rather than guesses.** Strong blur, darkness, glare or
  cropping almost always produced camera guidance, not a wrong answer. Across all
  224 date and sign images there was **one** wrong answer.
- **The remaining wrong date:** a label tilted 65 degrees, where OCR lost a digit
  ("21/12/26" read as "2/1/26"). The live app's 2-of-3-frames agreement reduces
  but does not remove this risk, because a steady extreme angle can repeat the same
  misread. This is why answers are worded "appears to read".
- **Dot-matrix print** (common on cans and cartons) was not read at all in clear
  conditions. A future version would need a model trained on dot-matrix text.
- **Colour under warm light is the weakest area** (up to 50% wrong at the
  strongest setting: white reads as beige, light blue as grey). The app now adds
  a caution ("the light looks warm, so the colour may be slightly off"), but the
  real fix is colour-constancy correction, which is future work.
- **Speed:** quality checks take about 1 to 3 ms per frame and OCR about 0.1 to 0.2 s on
  desktop. In the live app a clear label is answered in about 1 to 1.5 s
  (two agreeing frames).

## Design iterations driven by the harness

Each change was measured before being kept. The first two rows used the quick
set (124 images); the rest used the full set.

| Iteration | Change | Effect |
|---|---|---|
| 1 | First version | Clear labels 50% correct, clear signs 17%. White labels were mistaken for glare and skipped before OCR. |
| 2 | Realistic camera exposure in the test images; glare made a *soft* check (OCR still runs) | Clear labels 87.5% correct; date wrong answers 4.2% → 0% on the quick set |
| 3 | Greyscale image for OCR; Tesseract page mode chosen per task (signs: 6 "single block", labels: 11 "sparse text"), compared with the harness's page-mode option | Clear signs 33% → 100%; signs overall 19% → 39% on the quick set |
| 4 | Safety rules: the nearest label wins ("DISPLAY UNTIL ... USE BY ..."); month-only dates trusted only right after a label; un-padded dates like "2/1/26" need more confidence; colours need brighter light, judged on the whole frame | Date wrong answers 2.3% → 0.8% on the full set; colour wrong answers in dim light 40% → 0% |
