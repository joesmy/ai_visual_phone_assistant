# Visual Assistant: Proof of Concept

A web app that runs on a phone. It uses the rear camera to detect objects that matter when walking around, and speaks them aloud with their position, for example *"Car ahead, close. Person on your left."*

**All detection runs on the device.** Camera frames are never uploaded.

The PoC tests the riskiest assumption from the 001 feedback: *can useful object detection run in real time on an ordinary phone?* It does this by:

1. **Narrowing the object set** to 14 navigation-relevant classes instead of "everything".
2. **Measuring** latency and frames per second on real devices with a built-in benchmark and CSV export.
3. **Comparing two models** (a fast one and an accurate one) to support the technology choice with evidence.

---

## Run it

The camera only works over **HTTPS** or on **localhost**.

**On your phone (recommended): GitHub Pages**
1. Create a public GitHub repo and push these files.
2. Go to *Settings → Pages → Deploy from branch → main / root*.
3. Open `https://<your-username>.github.io/<repo>/` on your phone and allow camera access.

**On a laptop**
```bash
python3 -m http.server 8000
# then open http://localhost:8000
```
Use **Test with a photo** if your laptop has no camera.

**Run the unit tests** (Node 18+):
```bash
node --test tests/logic.test.js
```

## How it works

```
Camera frame ─► COCO-SSD (TensorFlow.js, WebGL on the phone GPU)
            ─► filter: navigation classes, confidence ≥ 0.55
            ─► describe: left / ahead / right, close or not, priority
            ─► announcer: no repeats within 4 s, max 2 items, urgent interrupts
            ─► speech (Web Speech API) + vibration + on-screen log
```

| File | Purpose |
|---|---|
| `index.html` | Accessible UI: large targets, high contrast, skip link, live region |
| `app.js` | Camera, model loading, detection loop, speech, benchmark |
| `logic.js` | Pure decision logic (filtering, position, proximity, de-duplication), unit tested |
| `tests/logic.test.js` | 9 unit tests |
| `style.css` | High-contrast styling designed to meet WCAG 2.2 AA |

## Technical decisions and rationale

| Decision | Alternatives considered | Why |
|---|---|---|
| **TensorFlow.js in the browser** | Native Android app with TFLite; cloud vision API | One codebase works on Android and iPhone. Nothing to install from an app store. Inference stays on the device (privacy, works with a poor connection). Native TFLite is faster and is the logical next step. |
| **COCO-SSD, SSDLite MobileNetV2 by default** | SSD MobileNetV2; YOLO | Pre-trained, small, built for mobile. MobileNetV2 is offered as a toggle so the speed/accuracy trade-off can be **measured** rather than assumed. |
| **14-class navigation scope** | All 80 COCO classes | Responds to the 001 feedback. Fewer, relevant announcements mean less noise and fewer false alarms. Vehicles are prioritised over street furniture. |
| **Position in thirds, distance from box height** | Depth estimation model; LiDAR | A single camera can't measure distance. Box height is a cheap proxy, good enough to flag "close" and to test the user experience. |
| **Speech throttling (4 s cooldown, 2 items max, urgent interrupts)** | Speak every detection | Detection runs many times a second. Unthrottled speech would be unusable. |
| **Voice toggle hands output to the screen reader** | App speech only | Blind users often already run VoiceOver or TalkBack. Two voices at once is confusing. |

**An important finding to discuss in the report:** narrowing the classes **does not make COCO-SSD faster**, because the model still scores all 80 classes before filtering. The benefit of scoping today is *relevance and fewer false alarms*. The *speed* benefit only comes from training a smaller custom model on the target classes (see next steps).

## Collecting evidence for the report

1. Open the app on your phone, point it at a street or room, and press **Run benchmark** (100 frames) with each model.
2. Press **Download CSV**. The file includes the device's user agent, model, backend, and per-frame latency.
3. Repeat on a second, older phone if you can. Older devices are where the constraint really shows.
4. Screenshot the results table. Paste the CSV summary into an appendix.
5. **Privacy evidence:** open browser DevTools → *Network*, run detection for a minute, and screenshot it. After the model has loaded, no requests should carry image data.

Suggested results table for the report:

| Device | Model | Backend | Mean ms | p95 ms | FPS |
|---|---|---|---|---|---|
| *(your phone)* | SSDLite MobileNetV2 | webgl | | | |
| *(your phone)* | SSD MobileNetV2 | webgl | | | |

## Known limitations (be honest about these in the report)

- **COCO has no stairs, kerbs, doors, poles, bollards or road crossings**, which are the obstacles blind pedestrians most need warning about. A production version needs a custom dataset and a fine-tuned model.
- Distance is a heuristic: a small car far away and a toy car close up look the same.
- iOS Safari may need **one tap** before speech works (this is handled by the Start button).
- The model weights (several MB) download on first use. Offline caching is a next step.
- Not tested with blind or partially sighted users. That is the most important next step.

## Next steps (in priority order)

1. Test with blind and partially sighted users (for example through RNIB or Guide Dogs networks), using a short task-based protocol.
2. Build a custom dataset (stairs, kerbs, poles, crossings), fine-tune a small YOLO model, and export it to TFLite / Core ML.
3. Port to native Android with TFLite (GPU / NNAPI delegate) for higher FPS and lower battery use.
4. Add offline caching and a battery-use benchmark.

## Privacy and security notes

- Frames are processed in memory and immediately discarded. No storage and no upload.
- Camera access needs an explicit browser permission and a secure context (HTTPS).
- Third-party scripts are pinned to exact versions (`tfjs@4.22.0`, `coco-ssd@2.2.3`). Adding Subresource Integrity hashes is a recommended hardening step.
- The model output is treated as data: labels are written with `textContent`, never as HTML.

## AI use disclosure

This proof of concept was developed with help from an AI coding assistant (Claude, by Anthropic), which generated the initial code, tests and this README, under the author's direction. The author has reviewed, tested and is responsible for the code. *(Edit this section to describe exactly how you used AI and what you changed yourself, as the assessment brief requires.)*

## Licence

MIT. Third-party libraries: TensorFlow.js and COCO-SSD (Apache 2.0).
