/*
 * Visual Assistant: the app.
 *
 * Ask (speech or typed) -> classify -> loop over camera frames:
 *   pipeline.analyse(frame) -> spoken guidance ... -> agreed reading -> spoken answer
 *
 * Everything that touches the camera image runs on this device.
 */
(function () {
  'use strict';
  const VA = window.VA;
  const $ = (id) => document.getElementById(id);
  const el = {
    intro: $('intro'), app: $('app'), start: $('startBtn'), video: $('video'), photo: $('photo'),
    overlay: $('overlay'), stage: $('stage'), pill: $('pill'), torch: $('torchBtn'), readOut: $('readOut'),
    card: $('card'), cardLabel: $('cardLabel'), cardText: $('cardText'), heard: $('heard'),
    ask: $('ask'), stop: $('stopBtn'), repeat: $('repeatBtn'), typeForm: $('typeForm'), typed: $('typed'),
    timing: $('timing'), liveAnswer: $('liveAnswer'), liveGuide: $('liveGuide'),
    settingsBtn: $('settingsBtn'), settings: $('settings'), srMode: $('srMode'), rate: $('rate'),
    showBoxes: $('showBoxes'), photoInput: $('photoInput'), close: $('closeBtn')
  };
  const octx = el.overlay.getContext('2d');

  // Generous limits for text: the user needs time to find the label and
  // position it (phone testing showed 20 s gave up too early).
  const TIME_LIMIT_MS = { date: 35000, read: 30000, sign: 30000, colour: 6000, find: 15000, identify: 8000 };
  const OPENERS = {
    date: 'Searching for a date. Point the camera at the label.',
    read: 'Point the camera at the text.',
    sign: 'Point the camera at the sign.',
    colour: 'Hold the item in front of the camera.',
    identify: 'Looking.'
  };

  const state = {
    stream: null, source: null, torchOn: false, torchSupported: false,
    ocr: null, ocrReady: null, detector: null, detectorReady: null,
    job: null,           // the question currently being answered
    lastAnswer: '',
    srMode: false, rate: 1, showBoxes: true,
    lastSpoken: { text: '', at: 0 }, audio: null, listening: null
  };

  // ---------------- settings (remembered on this phone only) ----------------
  function loadSettings() {
    try {
      state.srMode = localStorage.getItem('va.srMode') === '1';
      state.rate = parseFloat(localStorage.getItem('va.rate') || '1') || 1;
      state.showBoxes = localStorage.getItem('va.showBoxes') !== '0';
    } catch (e) { /* storage unavailable: use defaults */ }
    el.srMode.checked = state.srMode;
    el.rate.value = String(state.rate);
    el.showBoxes.checked = state.showBoxes;
  }
  function save(key, value) { try { localStorage.setItem(key, value); } catch (e) { /* ignore */ } }

  el.srMode.addEventListener('change', () => {
    state.srMode = el.srMode.checked; save('va.srMode', state.srMode ? '1' : '0');
    if (state.srMode && window.speechSynthesis) speechSynthesis.cancel();
  });
  el.rate.addEventListener('change', () => { state.rate = parseFloat(el.rate.value); save('va.rate', el.rate.value); });
  el.showBoxes.addEventListener('change', () => {
    state.showBoxes = el.showBoxes.checked; save('va.showBoxes', state.showBoxes ? '1' : '0');
    if (!state.showBoxes) { clearOverlay(); el.readOut.hidden = true; }
  });
  el.settingsBtn.addEventListener('click', () => el.settings.showModal());

  // ---------------- output: voice, screen reader, screen ----------------
  // kind: 'answer' | 'guidance' | 'info' | 'error'
  function say(text, kind) {
    kind = kind || 'info';
    showCard(text, kind);
    if (kind === 'answer') state.lastAnswer = text;

    if (state.srMode) {
      // Let TalkBack / VoiceOver speak it: no second voice.
      const region = kind === 'guidance' ? el.liveGuide : el.liveAnswer;
      region.textContent = '';
      setTimeout(() => { region.textContent = text; }, 60);
      return;
    }
    if (!window.speechSynthesis) return;
    try {
      const busy = speechSynthesis.speaking || speechSynthesis.pending;
      // Answers and errors always interrupt. Newer guidance replaces older guidance.
      if (busy && kind === 'guidance' && state.speakingKind === 'answer') return;
      if (busy) speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'en-GB';
      u.rate = state.rate;
      u.onend = () => { state.speakingKind = null; };
      state.speakingKind = kind;
      speechSynthesis.speak(u);
    } catch (e) { console.warn('Speech unavailable', e); }
  }

  const LABELS = { answer: 'Answer', guidance: 'Adjust the camera', working: 'Working', info: 'Assistant', error: 'Problem', idle: 'Ready' };
  function showCard(text, kind) {
    el.card.dataset.kind = kind === 'info' ? 'working' : kind;
    el.cardLabel.textContent = LABELS[kind] || 'Assistant';
    el.cardText.textContent = text;
    el.pill.hidden = !text;
    el.pill.textContent = text;
    el.pill.dataset.kind = kind;
  }

  // Guidance is throttled: frames arrive several times a second.
  function guide(text) {
    const now = performance.now();
    const same = text === state.lastSpoken.text;
    if ((same && now - state.lastSpoken.at < 3500) || (!same && now - state.lastSpoken.at < 1800)) {
      showCard(text, 'guidance');
      return;
    }
    state.lastSpoken = { text, at: now };
    say(text, 'guidance');
  }

  function beep(freq, ms) {
    try {
      if (!state.audio) state.audio = new (window.AudioContext || window.webkitAudioContext)();
      const ctx = state.audio, o = ctx.createOscillator(), g = ctx.createGain();
      o.frequency.value = freq || 880; g.gain.value = 0.08;
      o.connect(g); g.connect(ctx.destination);
      o.start(); o.stop(ctx.currentTime + (ms || 120) / 1000);
    } catch (e) { /* audio not available */ }
  }

  function vibrate(pattern) { if (navigator.vibrate) navigator.vibrate(pattern); }

  // ---------------- models (loaded once, kept warm) ----------------
  function loadOcr() {
    if (!state.ocrReady) {
      state.ocrReady = Tesseract.createWorker('eng', 1, {
        workerPath: 'vendor/tesseract/worker.min.js',
        corePath: 'vendor/tesseract/core',
        langPath: 'vendor/tesseract/lang',
        workerBlobURL: false // keeps the worker on this site, as the security policy requires
      }).then((w) => {
        state.ocr = w;
        return w;
      });
    }
    return state.ocrReady;
  }

  function loadDetector() {
    if (!state.detectorReady) {
      state.detectorReady = tf.ready()
        .then(() => cocoSsd.load({ base: 'lite_mobilenet_v2' }))
        .then((m) => { state.detector = m; return m; })
        .catch((e) => { state.detectorReady = null; throw e; }); // allow a retry later
    }
    return state.detectorReady;
  }

  // OCR reads crops of the full-resolution frame (see src/ocr.js).
  // PaddleOCR is the default engine; Tesseract takes over only if PaddleOCR
  // cannot start (e.g. a browser without WebAssembly SIMD).
  function loadPaddle() {
    if (!state.paddleReady) {
      state.paddleReady = VA.ocr.paddleService('')
        .then((svc) => { state.paddleLoaded = true; return svc; })
        .catch((e) => { state.paddleReady = null; throw e; });
    }
    return state.paddleReady;
  }
  const paddleOcr = VA.ocr.createPaddleOcr(loadPaddle);
  const tesseractOcr = VA.ocr.createOcr(loadOcr);
  let engine = null;
  async function runOcr(frame, opts) {
    if (engine !== 'tesseract') {
      try { const r = await paddleOcr(frame, opts); engine = 'paddle'; return r; } catch (e) {
        if (engine === 'paddle') throw e;
        console.warn('PaddleOCR unavailable, falling back to Tesseract.js', e);
        engine = 'tesseract';
      }
    }
    return tesseractOcr(frame, opts);
  }

  // Direct single-line reads, used to read dates (PaddleOCR only).
  const paddleLine = VA.ocr.createPaddleLineReader(loadPaddle);
  async function runReadLine(frame, opts) {
    if (engine === 'tesseract') return (opts.joins || [0]).map(() => ({ text: '', confidence: 0 }));
    return paddleLine(frame, opts);
  }

  async function runDetect(canvas) {
    const m = await loadDetector();
    return m.detect(canvas, 20, 0.3);
  }

  // ---------------- camera ----------------
  async function startCamera() {
    if (state.stream) return true;
    if (!window.isSecureContext || !navigator.mediaDevices) {
      say('The camera needs a secure (https) connection.', 'error');
      return false;
    }
    try {
      state.stream = await navigator.mediaDevices.getUserMedia({
        // Full HD where available: small print needs the extra detail.
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
        audio: false
      });
    } catch (e) {
      say("I couldn't open the camera. Please allow camera access, or test with a photo in Settings.", 'error');
      return false;
    }
    el.video.srcObject = state.stream;
    await el.video.play().catch(() => {});
    el.photo.hidden = true;
    el.video.hidden = false;
    state.source = el.video;
    const track = state.stream.getVideoTracks()[0];
    const caps = track.getCapabilities ? track.getCapabilities() : {};
    state.torchSupported = !!caps.torch;
    el.torch.hidden = !state.torchSupported;
    return true;
  }

  function stopCamera() {
    if (state.stream) state.stream.getTracks().forEach((t) => t.stop());
    state.stream = null;
    if (state.source === el.video) state.source = null;
    state.torchOn = false;
  }

  el.torch.addEventListener('click', async () => {
    if (!state.stream) return;
    state.torchOn = !state.torchOn;
    try {
      await state.stream.getVideoTracks()[0].applyConstraints({ advanced: [{ torch: state.torchOn }] });
    } catch (e) { state.torchOn = false; }
    el.torch.setAttribute('aria-pressed', String(state.torchOn));
    el.torch.textContent = state.torchOn ? 'Torch on' : 'Torch off';
  });

  // Save battery and privacy: release the camera when the app is in the background.
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { cancelJob(); stopCamera(); }
  });

  // Capture the current frame at full resolution (OCR zooms into it) plus a
  // small copy for the fast quality checks.
  const full = document.createElement('canvas');
  const small = document.createElement('canvas');
  const fctx = full.getContext('2d', { willReadFrequently: true });
  const sctx = small.getContext('2d', { willReadFrequently: true });

  function grabFrame() {
    const src = state.source;
    if (!src) return null;
    const sw = src === el.video ? src.videoWidth : src.naturalWidth;
    const sh = src === el.video ? src.videoHeight : src.naturalHeight;
    if (!sw || !sh) return null;
    if (full.width !== sw || full.height !== sh) { full.width = sw; full.height = sh; }
    fctx.drawImage(src, 0, 0, sw, sh);
    const ss = 320 / Math.max(sw, sh);
    small.width = Math.round(sw * ss); small.height = Math.round(sh * ss);
    sctx.drawImage(src, 0, 0, small.width, small.height);
    return { canvas: full, source: full, sourceWidth: sw, sourceHeight: sh,
      small: sctx.getImageData(0, 0, small.width, small.height), width: sw, height: sh };
  }

  // ---------------- overlay ----------------
  function clearOverlay() { octx.clearRect(0, 0, el.overlay.width, el.overlay.height); }
  function drawOverlay(frame, result) {
    if (!state.showBoxes || !frame) return;
    el.overlay.width = frame.width; el.overlay.height = frame.height;
    clearOverlay();
    const lw = Math.max(2, frame.width / 250);
    octx.lineWidth = lw;
    const d = result && result.data;
    const box = (x, y, w, h, colour) => { octx.strokeStyle = colour; octx.strokeRect(x, y, w, h); };
    if (d && d.detections) d.detections.forEach((x) => box(...x.bbox, 'rgba(255,255,255,.5)'));
    if (d && d.detection) box(...d.detection.bbox, '#4ade80');
    if (d && d.items) d.items.forEach((x) => box(...x.bbox, '#4ade80'));
    if (state.lastLines) { // text lines, in frame coordinates (0-1)
      const W = frame.width, H = frame.height;
      state.lastLines.forEach((l) => box(l.bbox.x0 * W, l.bbox.y0 * H, (l.bbox.x1 - l.bbox.x0) * W, (l.bbox.y1 - l.bbox.y0) * H,
        l.confidence >= 70 ? '#4ade80' : '#f08a4b'));
    }
  }

  // ---------------- the question loop ----------------
  async function ask(question) {
    cancelJob();
    const q = VA.intent.classify(question);
    el.heard.hidden = false;
    el.heard.textContent = 'You asked: "' + question + '"';

    if (q.task === 'help') return say(VA.intent.HELP_TEXT, 'answer');
    if (q.task === 'unknown') {
      return say("Sorry, I can't answer that yet. " + VA.intent.HELP_TEXT, 'answer');
    }
    if (q.task === 'find' && q.targetWord && !q.supported) {
      return say("I can't look for " + q.targetWord + " yet. I can find everyday things like cups, bottles, " +
        'bowls, phones, books, remote controls and fruit.', 'answer');
    }
    if (q.task === 'find' && !q.target) {
      return say('What should I look for? For example, ask "Where is my cup?"', 'answer');
    }

    if (!state.source) {
      const ok = await startCamera();
      if (!ok) return;
    }

    const photo = state.source === el.photo;
    let policy = VA.answer.POLICY[q.task] || { required: 2, window: 3, maxAttempts: 1e9 };
    // A still photo gives the same reading every time: one confident reading is enough.
    if (photo) policy = Object.assign({}, policy, { required: 1, window: 1 });
    const job = {
      query: q, startedAt: performance.now(), frames: 0, ocrFrames: 0, ocrMs: 0, photo,
      consensus: new VA.answer.Consensus(policy), cancelled: false, noneCount: 0
    };
    state.job = job;
    state.lastSpoken = { text: '', at: 0 };
    el.stop.hidden = false;
    el.repeat.hidden = true;
    // First use downloads the text reader (about 28 MB, then cached).
    const textTask = q.task === 'date' || q.task === 'read' || q.task === 'sign';
    if (textTask && !state.paddleLoaded) {
      say('Loading the text reader. The first time takes a few seconds.', 'info');
    } else say(photo ? 'Looking at the photo.' : q.task === 'find'
      ? 'Looking for your ' + VA.objects.spokenName(q.target) + '. Slowly move the phone around.' : OPENERS[q.task], 'info');

    // Make sure the model this task needs is loading.
    if (q.task === 'find' || q.task === 'identify') loadDetector().catch(modelError);
    else if (q.task !== 'colour') loadPaddle().catch(() => loadOcr().catch(modelError));

    loop(job);
  }

  async function loop(job) {
    while (state.job === job && !job.cancelled) {
      if (performance.now() - job.startedAt > TIME_LIMIT_MS[job.query.task]) {
        // If all it ever found was a sell-by, display-until or production
        // date, say that rather than the general "can't read a date".
        const only = job.last && (job.last.problems || []).find((p) => p.startsWith('only_'));
        finish(job, only ? job.last.message : VA.answer.DECLINE[job.query.task], 'answer', false);
        return;
      }
      const frame = grabFrame();
      if (!frame) { await sleep(100); continue; }
      let r;
      try {
        // The time limit also applies while a model is still loading.
        const remaining = TIME_LIMIT_MS[job.query.task] - (performance.now() - job.startedAt);
        r = await Promise.race([
          VA.pipeline.analyse(job.query, frame, Object.assign({ ocr: trackOcr(job), detect: runDetect },
            engine === 'tesseract' ? {} : { readLine: runReadLine }), { photo: job.photo }),
          sleep(Math.max(0, remaining)).then(() => ({ kind: 'timeout' }))
        ]);
      } catch (e) {
        console.error(e);
        const modelMissing = /fetch|load|network/i.test(String(e && e.message));
        finish(job, modelMissing
          ? "The object detector couldn't download. Check your internet connection and try again."
          : 'Something went wrong analysing the camera image. Please try again.', 'error', false);
        return;
      }
      if (r.kind === 'timeout') continue; // the loop's time check gives the honest decline
      if (state.job !== job || job.cancelled) return;
      job.frames++;
      job.last = r;
      if (r.timings && r.timings.passes) { job.ocrFrames++; job.ocrMs += r.timings.ocrMs; }
      drawOverlay(frame, r);
      showRead(job, r);
      handleResult(job, r);
      await sleep(state.source === el.photo ? 300 : 60); // let the screen and speech update
    }
  }

  // "Read: ..." under the camera: the raw text behind the answer or the
  // guidance, so a failed read can be seen (and screenshotted) for what it is.
  function showRead(job, r) {
    const text = ['date', 'read', 'sign'].includes(job.query.task) && r.data && r.data.text;
    el.readOut.hidden = !(state.showBoxes && text);
    if (!el.readOut.hidden) el.readOut.textContent = 'Read: ' + String(text).replace(/\s*\n\s*/g, ' / ').slice(0, 300);
  }

  function trackOcr(job) {
    return async (frame, opts) => {
      const res = await runOcr(frame, opts);
      if (state.job === job) state.lastLines = res.lines;
      return res;
    };
  }

  function handleResult(job, r) {
    const task = job.query.task;
    // A photo cannot be re-aimed: answer, or say what to change, after one look.
    if (job.photo && r.kind !== 'reading') {
      return finish(job, r.kind === 'guidance' ? r.message : VA.answer.DECLINE[task], 'answer', false);
    }
    if (r.kind === 'guidance') {
      let msg = r.message;
      if (!state.torchSupported) msg = msg.replace(', or try the torch button', '');
      // A frame that reached OCR but had no reading still counts as an attempt.
      if (r.timings.ocrMs !== undefined) {
        const c = job.consensus.add(null);
        if (c.status === 'give_up') return finish(job, VA.answer.DECLINE[task], 'answer', false);
      }
      return guide(msg);
    }
    if (r.kind === 'none') {
      job.noneCount++;
      if (task === 'find' && job.noneCount % 8 === 0) guide('Still looking. Keep moving the phone slowly.');
      return;
    }
    // A reading: only answer once it is confirmed (2 of 3 frames for dates),
    // unless this frame already confirmed it (two zoom sizes agreed, or a very
    // confident read): that saves a second slow OCR pass.
    if (r.strong) return finish(job, r.message, 'answer', true);
    const c = job.consensus.add(r.key, r);
    if (c.status === 'answer') return finish(job, c.payload.message, 'answer', true);
    if (c.status === 'give_up') return finish(job, VA.answer.DECLINE[task], 'answer', false);
    if (task === 'date') showCard('Checking the date…', 'working');
  }

  function finish(job, text, kind, success) {
    if (state.job !== job) return;
    job.cancelled = true;
    state.job = null;
    el.stop.hidden = true;
    el.repeat.hidden = false;
    say(text, kind);
    if (success) { vibrate([60, 60, 60]); beep(1175, 90); }
    const total = (performance.now() - job.startedAt) / 1000;
    let t = (success ? 'Answered' : 'Stopped') + ' in ' + total.toFixed(1) + ' s, ' + job.frames + ' frames';
    if (job.ocrFrames) t += ', text reading ' + (job.ocrMs / job.ocrFrames / 1000).toFixed(1) + ' s per frame on average';
    el.timing.textContent = t + '.';
  }

  function cancelJob() {
    if (state.job) state.job.cancelled = true;
    state.job = null;
    el.stop.hidden = true;
    state.lastLines = null;
    el.readOut.hidden = true;
  }

  function modelError(e) {
    console.error(e);
    if (state.job) finish(state.job, 'A model could not load. Check your connection and reload the page.', 'error', false);
  }

  function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

  // ---------------- input: speech, quick questions, typing ----------------
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;

  function listen() {
    if (state.listening) { state.listening.stop(); return; }
    if (!Recognition) {
      say('Voice questions are not supported in this browser. Type a question or use a quick question.', 'error');
      el.typed.focus();
      return;
    }
    cancelJob();
    if (window.speechSynthesis) speechSynthesis.cancel();
    const rec = new Recognition();
    rec.lang = 'en-GB';
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    let finalText = '';
    rec.onresult = (e) => {
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        if (e.results[i].isFinal) finalText += e.results[i][0].transcript;
        else interim += e.results[i][0].transcript;
      }
      el.heard.hidden = false;
      el.heard.textContent = 'Hearing: "' + (finalText || interim) + '"';
    };
    rec.onerror = (e) => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
        say('Microphone access was blocked. Type a question or use a quick question instead.', 'error');
      } else if (e.error === 'no-speech') {
        say("I didn't hear a question. Tap Ask and try again.", 'error');
      }
    };
    rec.onend = () => {
      state.listening = null;
      el.ask.setAttribute('aria-pressed', 'false');
      el.ask.textContent = 'Ask a question';
      if (finalText.trim()) ask(finalText.trim());
    };
    state.listening = rec;
    el.ask.setAttribute('aria-pressed', 'true');
    el.ask.textContent = 'Listening… tap to stop';
    showCard('Listening…', 'working');
    // With a screen reader, wait for it to finish announcing the button so the
    // microphone does not hear it; a short tone then marks "speak now".
    setTimeout(() => {
      if (state.listening !== rec) return;
      beep(880, 120);
      try { rec.start(); } catch (e) { state.listening = null; }
    }, state.srMode ? 900 : 150);
  }

  el.ask.addEventListener('click', async () => {
    if (!state.source && !state.listening) await startCamera();
    listen();
  });
  document.querySelectorAll('.chip').forEach((b) => b.addEventListener('click', () => ask(b.dataset.q)));
  el.typeForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const q = el.typed.value.trim();
    if (q) { el.typed.blur(); ask(q); }
  });
  el.stop.addEventListener('click', () => {
    cancelJob();
    if (window.speechSynthesis) speechSynthesis.cancel();
    showCard('Stopped. Ask another question when you are ready.', 'info');
    clearOverlay();
  });
  el.repeat.addEventListener('click', () => { if (state.lastAnswer) say(state.lastAnswer, 'answer'); });

  // Test mode: analyse a photo instead of the live camera (e.g. on a laptop).
  el.photoInput.addEventListener('change', () => {
    const f = el.photoInput.files && el.photoInput.files[0];
    if (!f) return;
    cancelJob(); stopCamera();
    el.photo.onload = () => {
      el.photo.hidden = false; el.video.hidden = true;
      state.source = el.photo;
      el.settings.close();
      showCard('Photo loaded. Ask a question about it.', 'info');
    };
    el.photo.src = URL.createObjectURL(f);
    showApp();
  });

  // ---------------- start ----------------
  function showApp() { el.intro.hidden = true; el.app.hidden = false; el.close.hidden = false; }

  // Close camera: stop everything and go back to the start screen.
  function closeApp() {
    cancelJob();
    if (state.listening) { try { state.listening.abort(); } catch (e) { /* ignore */ } state.listening = null; }
    if (window.speechSynthesis) speechSynthesis.cancel();
    stopCamera();
    el.video.srcObject = null;
    if (el.photo.src) { URL.revokeObjectURL(el.photo.src); el.photo.removeAttribute('src'); }
    el.photo.hidden = true;
    state.source = null;
    clearOverlay();
    el.photoInput.value = '';
    el.app.hidden = true; el.close.hidden = true; el.intro.hidden = false;
    el.repeat.hidden = true; el.heard.hidden = true; el.timing.textContent = '';
    showCard('', 'idle');
    el.cardText.textContent = 'Tap Ask a question, or choose one below.';
    el.start.focus();
  }
  el.close.addEventListener('click', closeApp);

  el.start.addEventListener('click', async () => {
    // This first tap also unlocks speech and audio on iPhone.
    if (window.speechSynthesis) { const u = new SpeechSynthesisUtterance(''); speechSynthesis.speak(u); }
    beep(660, 60);
    showApp();
    await startCamera();
    say('Ready. Tap Ask a question, or choose a quick question.', 'info');
    el.ask.focus();
    loadPaddle().catch((e) => { console.warn(e); loadOcr().catch((e2) => console.error(e2)); }); // warm up in the background
    loadDetector().catch((e) => console.error(e));
  });

  loadSettings();
  if (typeof Tesseract === 'undefined' || typeof tf === 'undefined') {
    el.start.textContent = 'Could not load. Please reload.';
  } else {
    el.start.disabled = false;
    el.start.textContent = 'Start';
  }

  // Exposed for automated browser tests only.
  window.VA.app = { ask, state, grabFrame };
})();
