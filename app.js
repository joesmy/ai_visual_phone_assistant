/*
 * Visual Assistant PoC: browser app.
 * Camera -> COCO-SSD (TensorFlow.js, on device) -> VALogic -> speech + overlay.
 */
(function () {
  'use strict';
  const L = window.VALogic;
  const $ = (id) => document.getElementById(id);

  const els = {
    video: $('video'), photo: $('photo'), overlay: $('overlay'), placeholder: $('placeholder'),
    start: $('startBtn'), describe: $('describeBtn'), voice: $('voiceBtn'),
    photoInput: $('photoInput'), scope: $('scopeSel'), model: $('modelSel'),
    backend: $('statBackend'), load: $('statLoad'), latency: $('statLatency'),
    fps: $('statFps'), count: $('statCount'), status: $('status'),
    benchN: $('benchN'), bench: $('benchBtn'), csv: $('csvBtn'), benchTable: $('benchTable'),
    log: $('log'), live: $('live')
  };
  const ctx = els.overlay.getContext('2d');

  const state = {
    model: null,
    modelBase: els.model.value,
    stream: null,
    running: false,
    source: null,          // the video or photo element currently being analysed
    voiceOn: true,
    announcer: new L.Announcer(),
    recent: [],            // rolling per-frame latencies for the live stats
    lastDetections: [],
    inflight: null,        // the detect() call in progress, awaited before a model swap
    benchRows: [],
    benchmarking: false
  };

  // ---------- status helpers ----------
  function setStatus(msg, isError) {
    els.status.textContent = msg;
    els.status.classList.toggle('error', !!isError);
  }

  function setReady(ready) {
    els.start.disabled = !ready;
    els.start.textContent = state.running ? 'Stop camera' : 'Start camera';
    els.describe.disabled = !ready || !state.source;
    els.bench.disabled = !ready || !state.source || state.benchmarking;
  }

  // ---------- model ----------
  async function loadModel(base) {
    setReady(false);
    els.start.textContent = 'Loading model…';
    setStatus('Downloading and initialising ' + base + '…');
    if (state.inflight) await state.inflight.catch(() => {});
    if (state.model) { state.model.dispose(); state.model = null; }
    const t0 = performance.now();
    try {
      await tf.ready();
      state.model = await cocoSsd.load({ base: base });
      // Warm-up pass so the first real frame is not slowed by shader compilation.
      const zeros = tf.zeros([300, 300, 3], 'int32');
      await state.model.detect(zeros);
      zeros.dispose();
      state.modelBase = base;
      els.load.textContent = Math.round(performance.now() - t0) + ' ms';
      els.backend.textContent = tf.getBackend();
      setStatus('Model ready. Running entirely on this device.');
      setReady(true);
    } catch (err) {
      console.error(err);
      setStatus('Could not load the model: ' + err.message, true);
    }
  }

  // ---------- camera ----------
  async function startCamera() {
    if (!window.isSecureContext || !navigator.mediaDevices) {
      setStatus('Camera needs HTTPS or localhost. See README.', true);
      return;
    }
    try {
      state.stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 640 }, height: { ideal: 480 } },
        audio: false
      });
    } catch (err) {
      setStatus('Camera permission was refused or unavailable: ' + err.message, true);
      return;
    }
    els.video.srcObject = state.stream;
    await els.video.play();
    els.photo.hidden = true;
    els.placeholder.hidden = true;
    state.source = els.video;
    state.running = true;
    state.announcer.reset();
    speak('Visual Assistant started.', true); // also unlocks speech on iOS (needs a tap)
    setReady(true);
    loop();
  }

  function stopCamera() {
    state.running = false;
    if (state.stream) state.stream.getTracks().forEach((t) => t.stop());
    state.stream = null;
    state.source = null;
    els.video.srcObject = null;
    ctx.clearRect(0, 0, els.overlay.width, els.overlay.height);
    els.placeholder.hidden = false;
    speak('Stopped.', true);
    setReady(true);
  }

  // ---------- detection ----------
  function frameSize(src) {
    return src === els.video
      ? { w: src.videoWidth, h: src.videoHeight }
      : { w: src.naturalWidth, h: src.naturalHeight };
  }

  // Ask the model for everything above a low threshold; VALogic applies the
  // real confidence threshold and class scope, so raw vs scoped can be compared.
  async function detectOnce(src) {
    const t0 = performance.now();
    state.inflight = state.model.detect(src, 20, 0.3);
    const raw = await state.inflight;
    return { raw: raw, ms: performance.now() - t0 };
  }

  async function loop() {
    if (!state.running || state.benchmarking) return;
    const src = state.source;
    const { w, h } = frameSize(src);
    if (w && h && state.model) {
      try {
        const { raw, ms } = await detectOnce(src);
        if (!state.running) return;
        handleFrame(raw, ms, w, h, false);
      } catch (err) {
        console.error(err);
        setStatus('Detection error: ' + err.message, true);
      }
    }
    requestAnimationFrame(loop);
  }

  function handleFrame(raw, ms, w, h, forceAll) {
    const scoped = L.filterDetections(raw, { scope: els.scope.value });
    const described = L.describe(scoped, w, h);
    state.lastDetections = described;
    draw(raw, scoped, w, h);
    updateStats(ms, scoped.length, raw.length);

    if (forceAll) {
      // "Describe now": say everything in view, ignoring the cooldown.
      const once = new L.Announcer({ maxPerUtterance: 5 }).select(described, 0);
      announce(once.sentence || 'Nothing detected.', once.interrupt, true);
      return;
    }
    // Do not queue speech behind speech, unless something urgent appears.
    const speaking = window.speechSynthesis && speechSynthesis.speaking;
    if (speaking && !described.some((d) => d.urgent)) return;
    const pick = state.announcer.select(described, performance.now());
    if (pick.sentence) announce(pick.sentence, pick.interrupt, false);
  }

  function updateStats(ms, scopedCount, rawCount) {
    state.recent.push(ms);
    if (state.recent.length > 30) state.recent.shift();
    const avg = state.recent.reduce((a, b) => a + b, 0) / state.recent.length;
    els.latency.textContent = Math.round(avg) + ' ms';
    els.fps.textContent = (1000 / avg).toFixed(1);
    els.count.textContent = scopedCount + ' / ' + rawCount;
  }

  function draw(raw, scoped, w, h) {
    els.overlay.width = w;
    els.overlay.height = h;
    ctx.clearRect(0, 0, w, h);
    const kept = new Set(scoped);
    const lw = Math.max(2, Math.round(w / 160));
    ctx.font = 'bold ' + Math.max(14, Math.round(w / 32)) + 'px system-ui, sans-serif';
    for (const d of raw) {
      const inScope = kept.has(d);
      const [x, y, bw, bh] = d.bbox;
      ctx.lineWidth = lw;
      ctx.strokeStyle = inScope ? '#ffd60a' : 'rgba(255,255,255,0.35)';
      ctx.setLineDash(inScope ? [] : [6, 6]);
      ctx.strokeRect(x, y, bw, bh);
      if (!inScope) continue;
      const label = d.class + ' ' + Math.round(d.score * 100) + '%';
      const tw = ctx.measureText(label).width + 10;
      const th = parseInt(ctx.font.split(' ')[1], 10) + 8;
      const ly = y > th ? y - th : y;
      ctx.fillStyle = '#ffd60a';
      ctx.fillRect(x, ly, tw, th);
      ctx.fillStyle = '#000';
      ctx.fillText(label, x + 5, ly + th - 8);
    }
    ctx.setLineDash([]);
    // Thirds guides used for left / ahead / right.
    ctx.strokeStyle = 'rgba(255,255,255,0.15)';
    ctx.lineWidth = 1;
    [w / 3, (2 * w) / 3].forEach((gx) => {
      ctx.beginPath(); ctx.moveTo(gx, 0); ctx.lineTo(gx, h); ctx.stroke();
    });
  }

  // ---------- output: speech, haptics, log ----------
  function speak(text, interrupt) {
    if (!state.voiceOn || !window.speechSynthesis) return;
    try {
      if (interrupt) speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'en-GB';
      u.rate = 1.1;
      speechSynthesis.speak(u);
    } catch (err) {
      // Speech must never stop detection; the visual log and live region still work.
      console.warn('Speech unavailable:', err);
    }
  }

  function announce(sentence, urgent, userRequested) {
    if (state.voiceOn) speak(sentence, urgent || userRequested);
    else els.live.textContent = sentence; // screen reader reads it instead
    if (urgent && navigator.vibrate) navigator.vibrate([200, 100, 200]);
    const li = document.createElement('li');
    li.textContent = new Date().toLocaleTimeString() + '  ' + sentence;
    if (urgent) li.className = 'urgent';
    els.log.prepend(li);
    while (els.log.children.length > 30) els.log.lastChild.remove();
  }

  // ---------- photo test (works without a camera, e.g. on a laptop) ----------
  els.photoInput.addEventListener('change', () => {
    const file = els.photoInput.files && els.photoInput.files[0];
    if (!file) return;
    if (state.running) stopCamera();
    const url = URL.createObjectURL(file);
    els.photo.onload = async () => {
      els.photo.hidden = false;
      els.placeholder.hidden = true;
      state.source = els.photo;
      setReady(true);
      const { raw, ms } = await detectOnce(els.photo);
      handleFrame(raw, ms, els.photo.naturalWidth, els.photo.naturalHeight, true);
    };
    els.photo.src = url;
  });

  // ---------- benchmark ----------
  async function runBenchmark() {
    const n = Math.max(10, Math.min(500, parseInt(els.benchN.value, 10) || 100));
    const src = state.source;
    state.benchmarking = true;
    setReady(true);
    const warmup = 5;
    const lat = [];
    const backend = tf.getBackend();
    const startedAt = new Date().toISOString();
    for (let i = 0; i < n + warmup; i++) {
      const { raw, ms } = await detectOnce(src);
      if (i >= warmup) {
        lat.push(ms);
        const scoped = L.filterDetections(raw, { scope: els.scope.value });
        state.benchRows.push([startedAt, state.modelBase, backend, els.scope.value,
          i - warmup + 1, ms.toFixed(2), raw.length, scoped.length]);
      }
      setStatus('Benchmarking… frame ' + (i + 1) + ' of ' + (n + warmup));
      await new Promise((r) => setTimeout(r, 0)); // let the UI repaint
    }
    const s = L.summarise(lat);
    const tr = document.createElement('tr');
    [state.modelBase, backend, s.frames, s.meanMs, s.medianMs, s.p95Ms, s.fps].forEach((v) => {
      const td = document.createElement('td');
      td.textContent = v;
      tr.appendChild(td);
    });
    els.benchTable.tBodies[0].appendChild(tr);
    els.benchTable.hidden = false;
    els.csv.disabled = false;
    setStatus('Benchmark done: mean ' + s.meanMs + ' ms, p95 ' + s.p95Ms + ' ms, ' + s.fps + ' FPS.');
    state.benchmarking = false;
    setReady(true);
    if (state.running) loop();
  }

  function downloadCsv() {
    const header = [['started_at', 'model', 'backend', 'scope', 'frame', 'latency_ms',
      'detections_raw', 'detections_scoped']];
    const meta = [['# user_agent', navigator.userAgent]];
    const blob = new Blob([L.toCsv(meta.concat(header, state.benchRows))], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'visual-assistant-benchmark.csv';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  // ---------- wiring ----------
  els.start.addEventListener('click', () => (state.running ? stopCamera() : startCamera()));
  els.describe.addEventListener('click', async () => {
    if (!state.source) return;
    const { w, h } = frameSize(state.source);
    const { raw, ms } = await detectOnce(state.source);
    handleFrame(raw, ms, w, h, true);
  });
  els.voice.addEventListener('click', () => {
    state.voiceOn = !state.voiceOn;
    if (!state.voiceOn && window.speechSynthesis) speechSynthesis.cancel();
    els.voice.setAttribute('aria-pressed', String(state.voiceOn));
    els.voice.textContent = 'Voice: ' + (state.voiceOn ? 'on' : 'off');
    els.live.setAttribute('aria-live', state.voiceOn ? 'off' : 'assertive');
  });
  els.scope.addEventListener('change', () => state.announcer.reset());
  els.model.addEventListener('change', async () => {
    const wasRunning = state.running;
    state.running = false;
    await loadModel(els.model.value);
    if (wasRunning) { state.running = true; setReady(true); loop(); }
  });
  els.bench.addEventListener('click', runBenchmark);
  els.csv.addEventListener('click', downloadCsv);

  if (typeof tf === 'undefined' || typeof cocoSsd === 'undefined') {
    setStatus('Could not load TensorFlow.js from the CDN. Check your connection.', true);
  } else {
    loadModel(state.modelBase);
  }
})();
