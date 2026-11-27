/* StikerSuara v1 — pembuat stiker WhatsApp bersuara, 100% lokal di browser.
   Alur export: canvas 512x512 direkam via MediaRecorder (WebM) -> ffmpeg.wasm
   (single-thread core, tanpa COOP/COEP) transcode ke MP4 H.264/AAC.
   Efek audio (volume, fade, offset, speed) diterapkan lewat Web Audio API
   saat preview & rekaman, jadi hasil export konsisten dengan preview.
*/

const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MAX_MB = 25;
const MAX_DUR = 5; // batas stiker WA
const CORE_URL = 'https://unpkg.com/@ffmpeg/core@0.12.6/dist/esm/ffmpeg-core.js';
const WASM_URL = 'https://unpkg.com/@ffmpeg/core@0.12.6/dist/esm/ffmpeg-core.wasm';

const S = {
  mediaType: null, // 'image' | 'gif' | 'video'
  mediaEl: null,
  mediaFile: null,
  mediaURL: null,
  mediaDuration: 0,
  audioBuffer: null,
  audioName: '',
  audioFromVideo: false,
  trimStart: 0,
  trimEnd: 5,
  text: '',
  textPos: 'bottom',
  textColor: '#ffffff',
  textSize: 48,
  fit: 'cover',
  zoom: 1,
  posX: 0,
  posY: 0,
  blur: 0,
  volume: 1,
  speed: 1,
  fadeIn: 0.05,
  fadeOut: 0.08,
  offset: 0,
};

const stage = $('stage');
const stageCtx = stage.getContext('2d');
let audioCtx = null;
let offlineCtx = null;
let playing = false;
let busy = false;
let raf = null;
let clockStart = 0;
let activeGraph = null;
let ffmpeg = null;
let micStream = null;
let micRec = null;
let micChunks = [];
let micTimer = null;
const historyItems = [];

// ---------- helpers ----------
const fmt1 = (n) => n.toFixed(1).replace('.', ',');
const fmt2 = (n) => n.toFixed(2).replace('.', ',');
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

function showStatus(type, msg) {
  const el = $('status');
  el.hidden = false;
  el.className = 'status ' + type;
  el.textContent = msg;
}
function hideStatus() { $('status').hidden = true; }

function getAudioCtx() {
  if (!audioCtx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    audioCtx = new AC();
  }
  return audioCtx;
}

// Resume dengan batas waktu: di browser headless / tanpa perangkat audio,
// resume() bisa menggantung — jangan blokir playback karenanya.
async function resumeAudio() {
  const ctx = getAudioCtx();
  try {
    await Promise.race([ctx.resume(), sleep(2000)]);
  } catch (_) {}
  return ctx;
}

function outputDuration() {
  return clamp(S.trimEnd - S.trimStart, 0.1, MAX_DUR);
}

// ---------- canvas drawing ----------
function drawFrame() {
  const W = 512, H = 512;
  const ctx = stageCtx;
  ctx.save();
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = '#111111';
  ctx.fillRect(0, 0, W, H);

  const el = S.mediaEl;
  if (el) {
    const iw = el.videoWidth || el.naturalWidth || 0;
    const ih = el.videoHeight || el.naturalHeight || 0;
    if (iw > 0 && ih > 0) {
      // latar blur (terlihat saat mode "contain" atau saat zoom kecil)
      if (S.blur > 0) {
        try { ctx.filter = `blur(${S.blur}px)`; } catch (_) { /* filter tidak didukung */ }
        drawCover(ctx, el, iw, ih, W, H, 1.15);
        ctx.filter = 'none';
      }
      const base = S.fit === 'cover' ? Math.max(W / iw, H / ih) : Math.min(W / iw, H / ih);
      const scale = base * S.zoom;
      const dw = iw * scale;
      const dh = ih * scale;
      const dx = (W - dw) / 2 + (S.posX / 100) * W;
      const dy = (H - dh) / 2 + (S.posY / 100) * H;
      try { ctx.drawImage(el, dx, dy, dw, dh); } catch (_) { /* frame belum siap */ }
    }
  } else {
    ctx.fillStyle = '#8a94a6';
    ctx.font = '20px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('Upload gambar / GIF / video dulu', W / 2, H / 2 - 10);
    ctx.fillStyle = '#5b6472';
    ctx.font = '15px system-ui, sans-serif';
    ctx.fillText('Preview stiker 512 × 512 akan tampil di sini', W / 2, H / 2 + 20);
  }

  // teks overlay
  const txt = S.text.trim();
  if (txt) {
    const size = S.textSize;
    ctx.font = `bold ${size}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const x = W / 2;
    const y = S.textPos === 'top' ? size : S.textPos === 'center' ? H / 2 : H - size;
    ctx.lineWidth = Math.max(4, Math.round(size / 8));
    ctx.strokeStyle = 'rgba(0,0,0,0.65)';
    ctx.lineJoin = 'round';
    ctx.strokeText(txt, x, y);
    ctx.fillStyle = S.textColor;
    ctx.fillText(txt, x, y);
  }
  ctx.restore();
}

function drawCover(ctx, el, iw, ih, W, H, extra) {
  const scale = Math.max(W / iw, H / ih) * (extra || 1);
  const dw = iw * scale, dh = ih * scale;
  ctx.drawImage(el, (W - dw) / 2, (H - dh) / 2, dw, dh);
}

// ---------- media loading ----------
function revokeMediaURL() {
  if (S.mediaURL) { URL.revokeObjectURL(S.mediaURL); S.mediaURL = null; }
}

function setMediaInfo(text) { $('mediaInfo').textContent = text; }

function handleMediaFile(file) {
  if (!file) return;
  if (file.size > MAX_MB * 1024 * 1024) {
    showStatus('error', `File terlalu besar (${(file.size / 1048576).toFixed(1)} MB). Maksimal ${MAX_MB} MB.`);
    return;
  }
  hideStatus();
  if (file.type.startsWith('image/')) loadImageFile(file);
  else if (file.type.startsWith('video/')) loadVideoFile(file);
  else if (file.type.startsWith('audio/')) loadAudioFile(file).catch((e) => showStatus('error', 'Audio tidak bisa dibaca: ' + (e.message || e)));
  else showStatus('error', 'Format tidak didukung. Pakai PNG, JPG, WebP, GIF, MP4, MOV, atau WebM.');
}

function loadImageFile(file) {
  revokeMediaURL();
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.onload = () => {
    S.mediaEl = img;
    S.mediaFile = file;
    S.mediaURL = url;
    S.mediaType = file.type === 'image/gif' ? 'gif' : 'image';
    S.mediaDuration = MAX_DUR;
    S.trimStart = 0;
    S.trimEnd = MAX_DUR;
    syncTrimUI();
    updateTrimMax();
    setMediaInfo(`🖼️ ${file.name} — ${img.naturalWidth}×${img.naturalHeight}${S.mediaType === 'gif' ? ' (GIF animasi)' : ''}`);
    $('playBtn').disabled = false;
    $('exportBtn').disabled = false;
    drawFrame();
  };
  img.onerror = () => showStatus('error', 'Gambar tidak bisa dibaca. Coba file lain.');
  img.src = url;
}

function loadVideoFile(file) {
  revokeMediaURL();
  const url = URL.createObjectURL(file);
  const v = document.createElement('video');
  v.muted = true;
  v.playsInline = true;
  v.preload = 'auto';
  v.onloadedmetadata = () => {
    S.mediaEl = v;
    S.mediaFile = file;
    S.mediaURL = url;
    S.mediaType = 'video';
    S.mediaDuration = isFinite(v.duration) && v.duration > 0 ? v.duration : MAX_DUR;
    S.trimStart = 0;
    S.trimEnd = Math.min(S.mediaDuration, MAX_DUR);
    syncTrimUI();
    updateTrimMax();
    setMediaInfo(`🎬 ${file.name} — ${v.videoWidth}×${v.videoHeight}, durasi ${fmt1(S.mediaDuration)} dtk`);
    $('playBtn').disabled = false;
    $('exportBtn').disabled = false;
    $('extractBtn').disabled = false;
    v.currentTime = 0;
  };
  v.onseeked = () => { if (!playing) drawFrame(); };
  v.onerror = () => showStatus('error', 'Video tidak bisa dibaca. Coba file MP4 / MOV / WebM lain.');
  v.src = url;
}

// ---------- audio ----------
function setAudio(buffer, name, fromVideo) {
  S.audioBuffer = buffer;
  S.audioName = name;
  S.audioFromVideo = !!fromVideo;
  $('audioInfo').textContent = `🔊 ${name} — durasi ${fmt1(buffer.duration)} dtk`;
  $('removeAudioBtn').disabled = false;
  $('wave').hidden = false;
  drawWave();
}

async function decodeAudio(arrayBuffer) {
  // Decode lewat OfflineAudioContext: tidak butuh perangkat audio,
  // jadi tetap jalan saat tab di-background / di browser headless.
  if (!offlineCtx) offlineCtx = new OfflineAudioContext(1, 1, 44100);
  const timeout = new Promise((_, rej) =>
    setTimeout(() => rej(new Error('decode audio timeout (20 dtk)')), 20000));
  return await Promise.race([
    offlineCtx.decodeAudioData(arrayBuffer.slice(0)),
    timeout,
  ]);
}

async function loadAudioFile(file) {
  if (file.size > MAX_MB * 1024 * 1024) {
    showStatus('error', `Audio terlalu besar (maks. ${MAX_MB} MB).`);
    return;
  }
  showStatus('info', 'Memuat audio…');
  try {
    const buf = await file.arrayBuffer();
    const ab = await decodeAudio(buf);
    setAudio(ab, file.name, false);
    hideStatus();
  } catch (e) {
    showStatus('error', 'Audio tidak bisa dibaca di browser ini. Coba MP3 / WAV / OGG / M4A lain.');
    throw e;
  }
}

async function extractAudioFromVideo() {
  if (!S.mediaFile || S.mediaType !== 'video') return;
  showStatus('info', 'Mengekstrak audio dari video…');
  try {
    const buf = await S.mediaFile.arrayBuffer();
    const ab = await decodeAudio(buf);
    setAudio(ab, S.mediaFile.name + ' (audio dari video)', true);
    showStatus('ok', 'Audio video berhasil diekstrak.');
  } catch (e) {
    showStatus('error', 'Audio video tidak bisa diekstrak di browser ini. Coba upload file audio terpisah.');
  }
}

function drawWave() {
  const c = $('wave');
  const x = c.getContext('2d');
  const W = c.width, H = c.height;
  x.clearRect(0, 0, W, H);
  x.fillStyle = '#f2f4f7';
  x.fillRect(0, 0, W, H);
  if (!S.audioBuffer) return;
  const data = S.audioBuffer.getChannelData(0);
  const bars = 160;
  const step = Math.floor(data.length / bars) || 1;
  x.fillStyle = '#1faa55';
  for (let i = 0; i < bars; i++) {
    let peak = 0;
    for (let j = i * step; j < (i + 1) * step; j += 4) {
      const v = Math.abs(data[j] || 0);
      if (v > peak) peak = v;
    }
    const h = Math.max(2, peak * H * 0.95);
    x.fillRect(i * (W / bars) + 1, (H - h) / 2, W / bars - 2, h);
  }
}

// rekam mic
async function startMicRecord() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    showStatus('error', 'Browser ini tidak mendukung rekam mic. Coba Chrome / Firefox terbaru.');
    return;
  }
  try {
    micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (e) {
    showStatus('error', 'Akses mic ditolak. Izinkan akses mikrofon di browser, lalu coba lagi.');
    return;
  }
  micChunks = [];
  micRec = new MediaRecorder(micStream);
  micRec.ondataavailable = (e) => { if (e.data && e.data.size) micChunks.push(e.data); };
  micRec.onstop = async () => {
    micStream.getTracks().forEach((t) => t.stop());
    $('recStatus').hidden = true;
    const blob = new Blob(micChunks, { type: micRec.mimeType || 'audio/webm' });
    showStatus('info', 'Memproses rekaman…');
    try {
      const ab = await decodeAudio(await blob.arrayBuffer());
      setAudio(ab, 'Rekaman mic', false);
      showStatus('ok', 'Rekaman mic dipakai sebagai suara stiker.');
    } catch (e) {
      showStatus('error', 'Rekaman tidak bisa dibaca. Coba lagi.');
    }
  };
  micRec.start(250);
  const t0 = Date.now();
  $('recStatus').hidden = false;
  $('recordBtn').disabled = true;
  micTimer = setInterval(() => {
    $('recTime').textContent = fmt1((Date.now() - t0) / 1000) + ' dtk';
    if ((Date.now() - t0) / 1000 >= MAX_DUR) stopMicRecord();
  }, 100);
}

function stopMicRecord() {
  if (micTimer) { clearInterval(micTimer); micTimer = null; }
  $('recordBtn').disabled = false;
  if (micRec && micRec.state !== 'inactive') micRec.stop();
}

// ---------- audio graph (preview & rekaman) ----------
function buildAudioGraph(destStream) {
  const ctx = getAudioCtx();
  const dur = outputDuration();
  const src = ctx.createBufferSource();
  src.buffer = S.audioBuffer;
  src.playbackRate.value = S.speed;
  const gain = ctx.createGain();
  const delay = ctx.createDelay(2.5);
  delay.delayTime.value = Math.max(0, S.offset);
  src.connect(gain);
  gain.connect(delay);
  delay.connect(ctx.destination);
  if (destStream) delay.connect(destStream);

  const vol = S.volume;
  const now = ctx.currentTime + 0.05;
  const fadeIn = clamp(S.fadeIn, 0, dur);
  const fadeOut = clamp(S.fadeOut, 0, dur);
  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.linearRampToValueAtTime(Math.max(0.0001, vol), now + Math.max(0.005, fadeIn));
  const fadeOutStart = now + Math.max(fadeIn, dur - fadeOut);
  gain.gain.setValueAtTime(Math.max(0.0001, vol), fadeOutStart);
  gain.gain.linearRampToValueAtTime(0.0001, now + dur);

  let startOffset = 0;
  if (S.offset < 0) startOffset += -S.offset;
  if (S.audioFromVideo) startOffset += S.trimStart;
  startOffset = Math.min(startOffset, Math.max(0, S.audioBuffer.duration - 0.05));
  src.start(now, startOffset, dur + 0.2);
  return { src, gain };
}

// ---------- playback ----------
function loop(now) {
  if (!playing) return;
  const dur = outputDuration();
  let t;
  if (S.mediaType === 'video' && S.mediaEl) {
    t = Math.max(0, S.mediaEl.currentTime - S.trimStart);
  } else {
    t = (now - clockStart) / 1000;
  }
  if (t >= dur) { stopPlayback(); return; }
  drawFrame();
  $('playProgress').style.width = ((t / dur) * 100).toFixed(1) + '%';
  raf = requestAnimationFrame(loop);
}

async function startPlayback() {
  if (!S.mediaEl) { showStatus('error', 'Upload gambar atau video dulu.'); return; }
  if (playing) return;
  await resumeAudio();
  playing = true;
  clockStart = performance.now();
  $('playBtn').disabled = true;
  $('stopBtn').disabled = false;
  if (S.mediaType === 'video' && S.mediaEl) {
    S.mediaEl.currentTime = Math.min(S.trimStart, Math.max(0, (S.mediaEl.duration || 99) - 0.05));
    S.mediaEl.play().catch(() => {});
  }
  if (S.audioBuffer) activeGraph = buildAudioGraph(null);
  raf = requestAnimationFrame(loop);
}

function stopPlayback() {
  playing = false;
  if (raf) { cancelAnimationFrame(raf); raf = null; }
  if (S.mediaEl && S.mediaType === 'video') {
    S.mediaEl.pause();
    S.mediaEl.currentTime = S.trimStart;
  }
  if (activeGraph) {
    try { activeGraph.src.stop(); } catch (_) {}
    activeGraph = null;
  }
  $('playBtn').disabled = !S.mediaEl;
  $('stopBtn').disabled = true;
  $('playProgress').style.width = '0%';
  drawFrame();
}

// ---------- trim ----------
function updateTrimMax() {
  const max = S.mediaType === 'video' ? S.mediaDuration : MAX_DUR;
  for (const id of ['trimStart', 'trimEnd']) $(id).max = String(Math.max(0.1, max));
  S.trimEnd = clamp(S.trimEnd, 0.1, max);
  S.trimStart = clamp(S.trimStart, 0, Math.max(0, S.trimEnd - 0.1));
  syncTrimUI();
}

function syncTrimUI() {
  $('trimStart').value = String(S.trimStart);
  $('trimEnd').value = String(S.trimEnd);
  $('trimStartVal').textContent = fmt1(S.trimStart) + ' dtk';
  $('trimEndVal').textContent = fmt1(S.trimEnd) + ' dtk';
  const dur = outputDuration();
  $('clipDurLabel').textContent = fmt1(dur) + ' dtk';
  $('outDurLabel').textContent = fmt2(dur) + ' dtk';
}

function onTrimInput() {
  let a = parseFloat($('trimStart').value);
  let b = parseFloat($('trimEnd').value);
  const max = parseFloat($('trimEnd').max) || MAX_DUR;
  if (b - a > MAX_DUR) {
    if (document.activeElement === $('trimStart')) b = a + MAX_DUR;
    else a = b - MAX_DUR;
  }
  a = clamp(a, 0, max);
  b = clamp(b, 0.1, max);
  if (b <= a) b = Math.min(max, a + 0.1);
  S.trimStart = a;
  S.trimEnd = b;
  syncTrimUI();
  if (S.mediaEl && S.mediaType === 'video' && !playing) S.mediaEl.currentTime = S.trimStart;
  else if (!playing) drawFrame();
}

// ---------- export ----------
function pickMime() {
  const cands = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
  for (const m of cands) {
    try { if (window.MediaRecorder && MediaRecorder.isTypeSupported(m)) return m; } catch (_) {}
  }
  return '';
}

function setExportProgress(pct, msg) {
  $('exportProgress').style.width = clamp(pct, 0, 100).toFixed(0) + '%';
  if (msg !== undefined) $('exportStatus').textContent = msg;
}

async function getFFmpeg(onProgress) {
  if (ffmpeg) return ffmpeg;
  const { FFmpeg } = await import('@ffmpeg/ffmpeg');
  ffmpeg = new FFmpeg();
  ffmpeg.on('progress', ({ progress }) => { if (onProgress) onProgress(progress); });
  await ffmpeg.load({ coreURL: CORE_URL, wasmURL: WASM_URL });
  return ffmpeg;
}

async function recordSticker() {
  const dur = outputDuration();
  const actx = await resumeAudio();
  const canvasStream = stage.captureStream(30);
  let audioDest = null;
  if (S.audioBuffer) audioDest = actx.createMediaStreamDestination();
  const tracks = [...canvasStream.getVideoTracks()];
  if (audioDest) tracks.push(...audioDest.stream.getAudioTracks());
  const stream = new MediaStream(tracks);
  const mime = pickMime();
  const rec = new MediaRecorder(stream, mime
    ? { mimeType: mime, videoBitsPerSecond: 8000000 }
    : { videoBitsPerSecond: 8000000 });
  const chunks = [];
  rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
  const stopped = new Promise((res) => { rec.onstop = res; });

  // mulai playback (video + audio) lalu rekam
  playing = true;
  clockStart = performance.now();
  if (S.mediaType === 'video' && S.mediaEl) {
    S.mediaEl.currentTime = Math.min(S.trimStart, Math.max(0, (S.mediaEl.duration || 99) - 0.05));
    S.mediaEl.play().catch(() => {});
  }
  if (S.audioBuffer) activeGraph = buildAudioGraph(audioDest);
  raf = requestAnimationFrame(loop);
  rec.start(250);
  // tunggu loop render selesai (playing=false saat t mencapai durasi),
  // dengan batas darurat supaya tidak menggantung bila video macet
  const deadline = Date.now() + dur * 1000 + 3000;
  while (playing && Date.now() < deadline) await sleep(50);
  await sleep(100); // grace kecil supaya recorder sempat flush frame terakhir
  if (rec.state !== 'inactive') rec.stop();
  await stopped;
  stopPlayback();
  return new Blob(chunks, { type: rec.mimeType || 'video/webm' });
}

function showResult(blob, mime, filename, isFallback, note) {
  const url = URL.createObjectURL(blob);
  const sizeMB = (blob.size / 1048576).toFixed(2).replace('.', ',');
  const res = $('result');
  res.hidden = false;
  res.innerHTML = '';
  const title = document.createElement('p');
  title.innerHTML = isFallback
    ? `<strong>File WebM (fallback)</strong> — ${sizeMB} MB`
    : `<strong>✅ MP4 siap!</strong> — ${sizeMB} MB, 512×512, durasi ${fmt2(outputDuration())} dtk`;
  res.appendChild(title);
  if (isFallback && note) {
    const p = document.createElement('p');
    p.className = 'muted small';
    p.textContent = 'Convert ke MP4 gagal (' + note + '). File WebM di bawah tetap bisa dipakai, tapi untuk stiker WA sebaiknya MP4 — coba export lagi saat koneksi internet stabil (mesin convert diunduh dari internet saat pertama kali dipakai).';
    res.appendChild(p);
  }
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.className = 'dl';
  a.textContent = '⬇ Download ' + filename;
  res.appendChild(a);
  return url;
}

function addHistory(blob, kind, filename) {
  const url = URL.createObjectURL(blob);
  historyItems.push({ url, kind, filename, size: blob.size });
  $('history').hidden = false;
  const li = document.createElement('li');
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.textContent = `${kind} — ${filename} (${(blob.size / 1048576).toFixed(2).replace('.', ',')} MB)`;
  li.appendChild(a);
  $('historyList').appendChild(li);
}

async function doExport() {
  if (!S.mediaEl) { showStatus('error', 'Upload gambar atau video dulu.'); return; }
  if (busy) return;
  busy = true;
  $('exportBtn').disabled = true;
  $('result').hidden = true;
  try {
    setExportProgress(5, 'Merekam stiker…');
    const webm = await recordSticker();
    setExportProgress(55, 'Memuat mesin convert MP4… (unduhan pertama ±30 MB, butuh internet)');
    let mp4 = null;
    let failNote = '';
    try {
      const ff = await getFFmpeg((p) => setExportProgress(55 + p * 40, 'Mengubah ke MP4… ' + Math.round(p * 100) + '%'));
      const { fetchFile } = await import('@ffmpeg/util');
      await ff.writeFile('in.webm', await fetchFile(webm));
      const args = ['-i', 'in.webm', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-r', '30'];
      if (S.audioBuffer) args.push('-c:a', 'aac', '-b:a', '128k');
      else args.push('-an');
      args.push('-movflags', '+faststart', 'out.mp4');
      await ff.exec(args);
      const data = await ff.readFile('out.mp4');
      if (!data || data.length === 0) throw new Error('hasil MP4 kosong');
      mp4 = new Blob([data], { type: 'video/mp4' });
      try { await ff.deleteFile('in.webm'); await ff.deleteFile('out.mp4'); } catch (_) {}
    } catch (e) {
      failNote = (e && e.message) ? e.message : String(e);
      console.warn('[StikerSuara] ffmpeg gagal:', e);
    }
    if (mp4) {
      showResult(mp4, 'video/mp4', 'stiker-wa.mp4', false);
      addHistory(mp4, 'MP4', 'stiker-wa.mp4');
      setExportProgress(100, 'Selesai! File MP4 siap diunduh.');
    } else {
      showResult(webm, 'video/webm', 'stiker-wa.webm', true, failNote);
      addHistory(webm, 'WebM', 'stiker-wa.webm');
      setExportProgress(100, 'Convert MP4 gagal — file WebM tetap bisa diunduh (lihat catatan).');
    }
  } catch (e) {
    console.error('[StikerSuara] export gagal:', e);
    showStatus('error', 'Export gagal: ' + (e && e.message ? e.message : e) + '. Coba muat ulang halaman lalu export lagi.');
    setExportProgress(0, '');
  } finally {
    busy = false;
    $('exportBtn').disabled = false;
  }
}

// ---------- wiring ----------
function bind() {
  const dz = $('dropzone');
  const fi = $('fileInput');
  dz.addEventListener('click', () => fi.click());
  dz.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fi.click(); } });
  fi.addEventListener('change', () => { handleMediaFile(fi.files[0]); fi.value = ''; });
  dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('drag'); });
  dz.addEventListener('dragleave', () => dz.classList.remove('drag'));
  dz.addEventListener('drop', (e) => {
    e.preventDefault();
    dz.classList.remove('drag');
    handleMediaFile(e.dataTransfer.files[0]);
  });
  window.addEventListener('paste', (e) => {
    const f = e.clipboardData && e.clipboardData.files && e.clipboardData.files[0];
    if (f) { handleMediaFile(f); showStatus('info', 'File dari clipboard diterima.'); }
  });

  $('audioInput').addEventListener('change', (e) => {
    const f = e.target.files[0];
    if (f) loadAudioFile(f);
    e.target.value = '';
  });
  $('extractBtn').addEventListener('click', extractAudioFromVideo);
  $('recordBtn').addEventListener('click', startMicRecord);
  $('stopRecBtn').addEventListener('click', stopMicRecord);
  $('removeAudioBtn').addEventListener('click', () => {
    S.audioBuffer = null;
    S.audioName = '';
    S.audioFromVideo = false;
    $('audioInfo').textContent = '';
    $('wave').hidden = true;
    $('removeAudioBtn').disabled = true;
  });

  $('playBtn').addEventListener('click', () => { hideStatus(); startPlayback(); });
  $('stopBtn').addEventListener('click', stopPlayback);
  $('trimStart').addEventListener('input', onTrimInput);
  $('trimEnd').addEventListener('input', onTrimInput);

  const live = (id, fn) => $(id).addEventListener('input', fn);
  live('overlayText', (e) => { S.text = e.target.value; drawFrame(); });
  live('textPos', (e) => { S.textPos = e.target.value; drawFrame(); });
  live('textColor', (e) => { S.textColor = e.target.value; drawFrame(); });
  live('textSize', (e) => { S.textSize = +e.target.value; $('textSizeVal').textContent = S.textSize + ' px'; drawFrame(); });
  live('fitMode', (e) => { S.fit = e.target.value; drawFrame(); });
  live('zoom', (e) => { S.zoom = +e.target.value / 100; $('zoomVal').textContent = e.target.value + '%'; drawFrame(); });
  live('posX', (e) => { S.posX = +e.target.value; $('posXVal').textContent = e.target.value + '%'; drawFrame(); });
  live('posY', (e) => { S.posY = +e.target.value; $('posYVal').textContent = e.target.value + '%'; drawFrame(); });
  live('blur', (e) => { S.blur = +e.target.value; $('blurVal').textContent = e.target.value + ' px'; drawFrame(); });
  live('volume', (e) => { S.volume = +e.target.value / 100; $('volVal').textContent = e.target.value + '%'; });
  live('speed', (e) => { S.speed = +e.target.value; $('speedVal').textContent = fmt2(S.speed) + '×'; });
  live('fadeIn', (e) => { S.fadeIn = +e.target.value; $('fadeInVal').textContent = fmt2(S.fadeIn) + ' dtk'; });
  live('fadeOut', (e) => { S.fadeOut = +e.target.value; $('fadeOutVal').textContent = fmt2(S.fadeOut) + ' dtk'; });
  live('offset', (e) => { S.offset = +e.target.value; $('offsetVal').textContent = fmt2(S.offset) + ' dtk'; });

  $('exportBtn').addEventListener('click', () => { hideStatus(); doExport(); });
}

bind();
drawFrame();
syncTrimUI();
window.__stikerSuara = { S, version: 1 };
