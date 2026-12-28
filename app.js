const WINDOW_SEC = 30; // BPM과 같은 곡 비교에 쓰는 최근 구간 (키는 곡 전체를 누적해 분석한다)
const MIN_SEC = 6; // 첫 결과를 내기 전 최소 수집 시간
const ANALYZE_EVERY_MS = 1000; // 코드 표시는 1초마다
const FULL_EVERY_MS = 2000; // 키·BPM 판정은 2초마다
const REC_MAX_MIN = 30; // 녹음 한 번의 최대 길이
const MP3_RATE = 44100;
const MP3_KBPS = { 1: 128, 2: 192 }; // 채널 수별 mp3 음질
const FILE_MAX_MB = 80; // 압축 음원은 풀면 수십 배로 커져서, 너무 큰 파일은 브라우저가 감당하지 못한다
const SILENCE_RMS = 0.003;
const SILENCE_RESET_SEC = 2.5; // 이만큼 조용하면 곡이 바뀐 것으로 보고 초기화

const $ = (id) => document.getElementById(id);
const el = {
  mic: $('btn-mic'), tab: $('btn-tab'), stop: $('btn-stop'), reset: $('btn-reset'),
  status: $('status'), key: $('key'), scale: $('scale'), keyKo: $('key-ko'),
  wheel: $('wheel'), wheelSvg: $('wheel-svg'),
  conf: $('conf'), confBar: $('conf-fill'), alt: $('alt'), tuning: $('tuning'),
  relative: $('relative'), bpm: $('bpm'), camelot: $('camelot'), signature: $('signature'),
  keyInfo: $('key-info'), scaleNotes: $('scale-notes'), chords: $('chords'), toneRow: $('tone-row'), tone: $('btn-tone'),
  result: $('result'), tabHelp: $('tab-help'),
  regions: $('regions'), regionBar: $('region-bar'), regionText: $('region-text'),
  liveRow: $('live-row'), liveChords: $('live-chords'),
  shiftRow: $('shift-row'), shiftDown: $('shift-down'), shiftUp: $('shift-up'), shiftValue: $('shift-value'),
  shiftText: $('shift-text'), shiftChords: $('shift-chords'), toneLabel: $('tone-label'),
  rec: $('btn-rec'), recLabel: $('rec-label'), recFormat: $('rec-format'), recFormatRow: $('rec-format-row'), recNote: $('rec-note'),
  recOnly: $('btn-rec-only'), recMic: $('btn-rec-mic'), recTab: $('btn-rec-tab'), recCancel: $('btn-rec-cancel'),
  file: $('btn-file'), audioFile: $('audio-file'),
};

Music.buildWheel(el.wheelSvg);
let shownKey = null; // 지금 화면에 보이는 키
let shownCents = 0; // 지금 화면에 보이는 음원의 튜닝 어긋남 (센트)
let shift = 0; // 키 옮기기: 반음 몇 개를 올리거나 내려 볼지
let lastFullAt = 0; // 마지막으로 키·BPM 판정을 요청한 시각
let wakeLock = null;

let ctx = null, stream = null, node = null, source = null;
let ring = null, writePos = 0, filled = 0;
let silentSamples = 0, timer = null, busy = false, epoch = 0;
let pending = [], songSamples = 0; // 아직 분석 엔진에 보내지 않은 소리, 이번 곡에서 모은 전체 길이
let drift = 0; // 최근 구간의 키가 곡 전체 결과와 연속으로 어긋난 횟수
let workerReady = false, workerFailed = false;
let audioStartedAt = 0, audioFallback = false, recovering = false; // 오디오 장치가 응답하지 않을 때의 복구 상태
let beginSeq = 0; // 시작 요청 번호. 권한을 묻는 사이 취소하거나 다시 누르면 앞선 요청을 버린다.

const worker = new Worker('worker.js?v=10');
worker.onmessage = (e) => {
  const m = e.data;
  if (m.type === 'ready') { workerReady = true; return; }
  if (m.type === 'error' && m.source === 'init') { engineFailed(m.message); return; }
  if (m.type === 'compared') { finishGuide(m); return; }
  if (m.type === 'error' && m.source === 'compare') { failGuide(m.message); return; }
  if (m.type === 'analyzed') { finishFile(m); return; }
  if (m.type === 'error' && m.source === 'analyze') { failFile(m.message); return; }
  busy = false;
  if (m.type === 'error') { console.error(m.message); return; }
  if (m.type === 'result' && m.id === epoch && ctx) showResult(m);
  if (m.type === 'chords' && m.id === epoch && ctx) showChords(m.chords);
};
worker.onerror = (e) => engineFailed(e.message);

// 분석 엔진을 불러오지 못하면 듣기를 멈추고 알린다. 그대로 두면 소리만 쌓이고 결과가 나오지 않는다.
function engineFailed(message) {
  if (workerReady) { console.error(message); return; } // 실행 중의 오류는 요청별로 처리한다
  workerFailed = true;
  fileJob = null;
  if (document.body.classList.contains('reconly')) return; // 녹음만 할 때는 엔진이 필요 없다
  if (guide) closeGuide();
  stop().then(sayFailed);
}
const sayFailed = () => setStatus('분석 엔진을 불러오지 못했습니다. 페이지를 새로 고쳐 주세요.', 'error');

if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
  el.tab.disabled = true;
  el.tabHelp.textContent = '이 브라우저는 탭 소리 캡처를 지원하지 않습니다. Chrome이나 Edge에서 열어 주세요.';
}

el.mic.onclick = () => begin('mic');
el.tab.onclick = () => begin('tab');
el.stop.onclick = () => stop('멈췄습니다.');
el.reset.onclick = () => { clearBuffer(); setStatus('새로 듣는 중…'); };
el.tone.onclick = () => { if (shownKey) Music.playTonic(Music.transpose(shownKey, shift), shownCents); };
el.shiftDown.onclick = () => { shift = Math.max(-6, shift - 1); renderShift(); };
el.shiftUp.onclick = () => { shift = Math.min(6, shift + 1); renderShift(); };

// 듣거나 부르거나 MR을 만드는 동안 휴대폰 화면이 꺼지지 않게 한다. 지원하지 않는 브라우저에서는 그냥 넘어간다.
const awake = new Set(); // 화면을 켜 두어야 하는 일들
async function holdScreen(what) {
  if (what) awake.add(what);
  if (!navigator.wakeLock || wakeLock) return;
  try {
    const lock = await navigator.wakeLock.request('screen');
    if (wakeLock || !awake.size) { lock.release(); return; } // 기다리는 사이 끝났다
    wakeLock = lock;
    lock.addEventListener('release', () => { if (wakeLock === lock) wakeLock = null; }); // 다른 창으로 가면 브라우저가 푼다
  } catch (_) {}
}
function freeScreen(what) {
  awake.delete(what);
  if (wakeLock && !awake.size) wakeLock.release().catch(() => {});
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  if (awake.size) holdScreen();
  if (ctx && ctx.state !== 'running') ctx.resume().catch(() => {}); // 휴대폰은 다른 앱에 갔다 오면 소리 처리가 멈춰 있을 수 있다
});

// 원판 바깥 테두리가 입력 음량에 따라 밝아진다.
function setLevel(v) {
  el.wheel.style.setProperty('--level', Math.max(0, Math.min(1, v)).toFixed(2));
}

async function begin(kind) {
  if (workerFailed) { sayFailed(); return; }
  const s = await askInput(kind);
  if (!s) return;
  try {
    if ((await start(s)) && guide) { guide.step = 1; renderGuide(); setStatus('원곡을 듣는 중입니다.'); }
  } catch (err) {
    beginFailed(err);
  }
}

const INPUT_ERRORS = {
  NotAllowedError: '권한이 허용되지 않아 시작하지 못했습니다.',
  NotFoundError: '마이크를 찾지 못했습니다. 연결되어 있는지 확인해 주세요.',
  NotReadableError: '소리를 받지 못했습니다. 다른 프로그램이 마이크를 쓰고 있지 않은지 확인해 주세요.',
};
function beginFailed(err) {
  setStatus(INPUT_ERRORS[err && err.name] || '시작하지 못했습니다: ' + (err && err.message ? err.message : err), 'error');
}

// 마이크나 탭 소리를 연다. 권한을 기다리는 사이 취소했거나 다시 눌렀으면 그 소리는 쓰지 않고 null을 돌려준다.
async function askInput(kind) {
  const seq = ++beginSeq;
  try {
    const s = await openInput(kind);
    if (!s || seq === beginSeq) return s;
    s.getTracks().forEach((t) => t.stop());
  } catch (err) {
    if (seq === beginSeq) beginFailed(err);
  }
  return null;
}

// 탭을 공유했는데 소리가 빠졌으면 알리고 null을 돌려준다.
async function openInput(kind) {
  if (!navigator.mediaDevices) throw new Error('이 브라우저에서는 마이크를 쓸 수 없습니다. Safari나 Chrome에서 열어 주세요.');
  if (kind === 'mic') {
    return navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
  }
  const s = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
  if (s.getAudioTracks().length > 0) return s;
  s.getTracks().forEach((t) => t.stop());
  setStatus('소리가 공유되지 않았습니다. Chrome이나 Edge에서 공유 창의 "Chrome 탭"을 고르고 "탭 오디오도 공유"를 켜 주세요.', 'error');
  return null;
}

const isTab = (s) => s.getVideoTracks().length > 0;

// MediaStream 하나를 받아 수집과 분석을 시작한다. 준비하는 사이 멈추거나 다른 것을 시작했으면 false를 돌려준다.
async function start(s) {
  const stopped = stop(), seq = beginSeq;
  await stopped;
  if (seq !== beginSeq) { s.getTracks().forEach((t) => t.stop()); return false; }
  stream = s;
  s.getAudioTracks()[0].addEventListener('ended', () => { if (stream === s) stop(isTab(s) ? '공유가 끝났습니다.' : '마이크 연결이 끊겼습니다.'); });
  try {
    await openAudio(false);
  } catch (err) {
    if (seq !== beginSeq) return false;
    await stop(); // 마이크와 오디오 장치를 켜 둔 채로 남기지 않는다
    throw err;
  }

  timer = setInterval(analyze, ANALYZE_EVERY_MS);
  document.body.classList.add('listening');
  holdScreen('listen');
  setStatus('듣는 중… 음악을 틀어 주세요.');
  return true;
}

// 소리를 받아 적는 부품을 불러온다. 노래 연습(sing.js)도 쓴다.
// 브라우저는 한 번 받지 못한 주소를 같은 AudioContext에서 다시 받지 않으므로, 실패한 만큼 주소 끝에 &를 붙인다
const addRecorder = (c) => c.audioWorklet.addModule('recorder-worklet.js?v=10' + '&'.repeat(c.failed || 0)).catch(() => {
  c.failed = (c.failed || 0) + 1;
  throw new Error('앱 파일을 받지 못했습니다. 인터넷 연결을 확인하고 다시 해 주세요.');
});

// 받은 소리를 수집기로 흘려보내는 오디오 경로를 만든다.
// noSink가 참이면 출력 장치 없이 돌린다 (소리를 내보내지 않으므로 출력 장치가 꼭 필요하지는 않다).
async function openAudio(noSink) {
  const c = (ctx = noSink ? new AudioContext({ sinkId: { type: 'none' } }) : new AudioContext());
  audioStartedAt = performance.now();
  audioFallback = noSink;
  await addRecorder(c);
  if (ctx !== c) throw new Error('기다리는 사이 멈췄습니다.'); // 새로 시작한 것이 있다면 그쪽을 건드리지 않는다
  ring = new Float32Array(Math.floor(ctx.sampleRate * WINDOW_SEC));
  clearBuffer();

  source = ctx.createMediaStreamSource(new MediaStream(stream.getAudioTracks()));
  node = new AudioWorkletNode(ctx, 'recorder', { numberOfInputs: 1, numberOfOutputs: 1 });
  node.port.onmessage = (e) => onChunk(e.data);
  const mute = ctx.createGain();
  mute.gain.value = 0; // 스피커로 다시 내보내지 않는다
  source.connect(node).connect(mute).connect(ctx.destination);
}

// 시작한 지 몇 초가 지나도 오디오 시계가 가지 않으면 출력 장치가 응답하지 않는 것이다.
// (블루투스 기기가 끊겼을 때 등) 출력 장치 없이 다시 열어 보고, 그래도 안 되면 멈추고 알린다.
async function recoverAudio() {
  const old = ctx, s = stream;
  if (old.state !== 'running') { // 일시정지·중단 상태면 먼저 깨워 본다
    await old.resume().catch(() => {});
    await new Promise((r) => setTimeout(r, 500));
    if (ctx !== old) return; // 그 사이 정지했다
    if (old.currentTime > 0.05) return; // 살아났다
  }
  if (audioFallback) {
    await stop();
    setStatus('오디오 장치가 응답하지 않아 듣지 못했습니다. 스피커·이어폰 연결을 확인하고 다시 시도해 주세요.', 'error');
    return;
  }
  if (node) node.port.onmessage = null;
  ctx = null;
  await old.close().catch(() => {});
  if (stream !== s) return;
  try {
    await openAudio(true);
  } catch (_) {
    if (stream !== s) return;
    await stop();
    setStatus('오디오 장치가 응답하지 않아 듣지 못했습니다. 스피커·이어폰 연결을 확인하고 다시 시도해 주세요.', 'error');
  }
}

async function stop(message) {
  beginSeq++;
  if (timer) clearInterval(timer);
  timer = null;
  finishRecording(); // 녹음 중이었다면 여기까지를 파일로 저장한다
  if (stream) stream.getTracks().forEach((t) => t.stop());
  stream = null;
  if (node) node.port.onmessage = null;
  node = null; source = null;
  if (ctx) { const c = ctx; ctx = null; await c.close().catch(() => {}); }
  epoch++;
  endLive();
  if (guide && (guide.step === 1 || guide.step === 2)) closeGuide(); // 듣는 도중 소리가 끊겼다
  document.body.classList.remove('listening', 'reconly');
  setLevel(0);
  freeScreen('listen');
  if (message) setStatus(message);
}

function clearBuffer() {
  writePos = 0; filled = 0; silentSamples = 0; epoch++;
  pending = []; songSamples = 0; drift = 0; lastFullAt = 0;
  endLive();
  showKey(null);
  el.conf.textContent = '–'; el.confBar.style.width = '0%';
  el.alt.textContent = ''; el.bpm.textContent = '–';
  showTuning(null);
  showRegions(null);
  showChords(null);
}

function onChunk(chunk) {
  if (!ctx) return;
  let sum = 0;
  for (let i = 0; i < chunk.length; i++) sum += chunk[i] * chunk[i];
  const rms = Math.sqrt(sum / chunk.length);
  setLevel(Math.sqrt(rms) * 1.6);

  if (rms < SILENCE_RMS) {
    silentSamples += chunk.length;
    if (!guide && filled > 0 && silentSamples > ctx.sampleRate * SILENCE_RESET_SEC) {
      clearBuffer();
      setStatus('조용합니다. 음악이 나오면 다시 분석합니다.');
    }
    if (filled === 0) return; // 음악이 시작되기 전의 무음은 버린다
  } else {
    silentSamples = 0;
  }
  // 곡 중간의 짧은 무음은 그대로 둔다. 잘라내면 박자가 당겨져 BPM이 틀어진다.

  for (let i = 0; i < chunk.length; i++) {
    ring[writePos] = chunk[i];
    writePos = (writePos + 1) % ring.length;
  }
  filled = Math.min(ring.length, filled + chunk.length);
  pending.push(chunk);
  songSamples += chunk.length;
  if (guide) updateGuideProgress();
}

function analyze() {
  if (ctx && !recovering && ctx.currentTime < 0.05 && performance.now() - audioStartedAt > 2500) {
    recovering = true;
    recoverAudio().finally(() => { recovering = false; });
    return;
  }
  if (!ctx || !workerReady || busy) return;
  const sr = ctx.sampleRate;
  const sec = songSamples / sr;
  if (sec < MIN_SEC) {
    if (songSamples > 0) setStatus(`소리를 모으는 중… ${Math.floor(sec)}/${MIN_SEC}초`);
    return;
  }
  // 지난번 이후 새로 들어온 소리만 보낸다. 엔진이 곡 전체를 누적하고 있다.
  let n = 0;
  for (const c of pending) n += c.length;
  if (n === 0) return;
  const samples = new Float32Array(n);
  let pos = 0;
  for (const c of pending) { samples.set(c, pos); pos += c.length; }
  pending = [];
  busy = true;
  // 키·BPM 판정은 무거워서 2초마다만 하고, 그 사이에는 코드만 갱신한다.
  const now = performance.now();
  if (now - lastFullAt >= FULL_EVERY_MS - 200) {
    lastFullAt = now;
    const window = snapshot();
    worker.postMessage({ type: 'feed', id: epoch, samples, window, sampleRate: sr }, [samples.buffer, window.buffer]);
  } else {
    worker.postMessage({ type: 'feed', id: epoch, samples, sampleRate: sr }, [samples.buffer]);
  }
}

// 지금까지 모은 소리를 시간 순서대로 복사한다.
function snapshot() {
  const samples = new Float32Array(filled);
  const startPos = (writePos - filled + ring.length) % ring.length;
  const first = Math.min(filled, ring.length - startPos);
  samples.set(ring.subarray(startPos, startPos + first), 0);
  if (first < filled) samples.set(ring.subarray(0, filled - first), first);
  return samples;
}

// 키 하나를 화면에 펼쳐 보인다: 원판, 이름, 조표, 음계, 코드. null이면 비운다.
function showKey(key) {
  const same = key && shownKey && key.pc === shownKey.pc && key.minor === shownKey.minor;
  shownKey = key;
  if (same) return;
  Music.markWheel(el.wheelSvg, key);
  el.result.classList.toggle('empty', !key);
  el.keyInfo.hidden = el.toneRow.hidden = el.shiftRow.hidden = !key;
  renderShift();
  if (!key) {
    el.key.textContent = '–'; el.scale.textContent = ''; el.keyKo.textContent = '';
    el.relative.textContent = '–'; el.camelot.textContent = '–'; el.signature.textContent = '–';
    return;
  }
  document.documentElement.style.setProperty('--hue', Music.hue(key));
  el.key.textContent = Music.pretty(Music.tonic(key));
  el.scale.textContent = key.minor ? 'minor · 단조' : 'major · 장조';
  el.keyKo.textContent = Music.korean(key);
  const rel = Music.relative(key);
  el.relative.textContent = Music.pretty(Music.tonic(rel)) + (rel.minor ? 'm' : '');
  el.camelot.textContent = key.minor ? CAMELOT_MINOR[key.pc] + 'A' : CAMELOT_MAJOR[key.pc] + 'B';
  const sig = Music.signature(key);
  el.signature.replaceChildren(document.createTextNode(sig.short), make('small', '', sig.detail));
  el.scaleNotes.replaceChildren(...Music.scale(key).map((n, i) => make('span', i === 0 ? 'chip tonic' : 'chip', n)));
  el.chords.replaceChildren(...Music.chords(key).map((c, i) => {
    const chip = make('span', i === 0 ? 'chip tonic' : 'chip');
    chip.append(make('small', '', c.roman), document.createTextNode(c.name));
    return chip;
  }));
}

// 키 옮기기: 반음 단위로 올리거나 내렸을 때의 키와 코드
function renderShift() {
  el.shiftValue.textContent = shift > 0 ? '+' + shift : String(shift);
  el.shiftDown.disabled = shift <= -6;
  el.shiftUp.disabled = shift >= 6;
  el.toneLabel.textContent = shift ? '옮긴 키의 으뜸화음 들어 보기' : '으뜸화음 들어 보기';
  if (!shownKey || shift === 0) {
    el.shiftText.textContent = '반음 단위로 올리거나 내려서, 바뀐 키와 코드를 확인합니다.';
    el.shiftChords.hidden = true;
    return;
  }
  const to = Music.transpose(shownKey, shift);
  el.shiftText.textContent = `반음 ${Math.abs(shift)}개 ${shift > 0 ? '올리면' : '내리면'} ${Music.label(to)} (${Music.korean(to)})입니다.`
    + (shift > 0 ? ` 기타는 지금 코드 모양 그대로 카포 ${shift}프렛.` : '');
  const target = Music.chords(to);
  el.shiftChords.hidden = false;
  el.shiftChords.replaceChildren(...Music.chords(shownKey).map((c, i) => {
    const cell = make('div');
    cell.append(make('small', '', c.roman), document.createTextNode(c.name), make('span', '', '↓'), document.createTextNode(target[i].name));
    return cell;
  }));
}

const clock = (sec) => Math.floor(sec / 60) + ':' + String(Math.floor(sec % 60)).padStart(2, '0');
const shortKey = (k) => Music.pretty(Music.tonic(k)) + (k.minor ? 'm' : '');
const modLabel = (regions) => (regions && regions.length > 1 ? regions.map(shortKey).join(' → ') : '');

// 곡 중간에 키가 바뀌는 지점을 띠와 문장으로 보여 준다. 구간이 하나뿐이면 숨긴다.
function showRegions(regions, totalSec, live) {
  if (!regions || regions.length < 2) { el.regions.hidden = true; return; }
  el.regions.hidden = false;
  const changes = [];
  el.regionBar.replaceChildren(...regions.map((r, i) => {
    const end = i + 1 < regions.length ? regions[i + 1].t : Math.max(totalSec, r.t + 1);
    const part = make('div', '', shortKey(r));
    part.style.flexGrow = Math.max(1, end - r.t);
    part.style.setProperty('--k-hue', Music.hue(r));
    part.title = `${clock(r.t)}부터 ${Music.label(r)}`;
    if (i > 0) {
      const prev = regions[i - 1];
      const d = (r.pc - prev.pc + 12) % 12;
      const how = prev.minor !== r.minor ? '' : d <= 6 ? ` (반음 ${d}개 올림)` : ` (반음 ${12 - d}개 내림)`;
      changes.push(`${clock(r.t)}쯤 ${Music.label(prev)} → ${Music.label(r)}${how}`);
    }
    return part;
  }));
  el.regionText.textContent = `곡 중간에 키가 바뀝니다: ${changes.join(', ')}.`
    + (live ? ' 시간은 듣기 시작한 때부터 잰 것입니다.' : '');
}

// 최근에 들린 코드 (장·단 3화음만 구분하는 참고용 표시)
function showChords(ch) {
  el.liveRow.hidden = !ch;
  if (!ch || !shownKey) return;
  if (ch.recent.length === 0) {
    el.liveChords.replaceChildren(make('span', 'chip muted', '듣는 중…'));
    return;
  }
  const lastIsNow = ch.now && ch.recent.length > 0
    && ch.recent[ch.recent.length - 1].pc === ch.now.pc && ch.recent[ch.recent.length - 1].minor === ch.now.minor;
  el.liveChords.replaceChildren(...ch.recent.map((c, i) => {
    const label = Music.chordLabel(c, shownKey);
    const chip = make('span', i === ch.recent.length - 1 && lastIsNow ? 'chip now' : 'chip');
    chip.append(make('small', '', label.roman || '·'), document.createTextNode(label.name));
    return chip;
  }));
}

// 음원이 표준(A=440Hz)에서 벗어난 정도. 기록에는 10센트 이상일 때만 남긴다.
const TUNING_SHOW = 10;
const centsOf = (r) => (r.tuning && Math.abs(r.tuning.cents) >= TUNING_SHOW ? r.tuning.cents : undefined);
const centsLabel = (c) => `${Math.abs(c)}센트 ${c > 0 ? '높음' : '낮음'}`;

// 튜닝이 어긋난 음원이면 얼마나 벗어났는지와, 키 이름을 그 기준에 맞췄다는 것을 알린다.
function showTuning(r) {
  const c = r ? centsOf(r) : undefined;
  shownCents = c || 0;
  el.tuning.hidden = c === undefined;
  if (c === undefined) return;
  let text = `튜닝: 표준(A=440Hz)보다 약 ${centsLabel(c)} (A≈${r.tuning.hz}Hz). 이 기준에 맞춰 키를 판정했습니다.`;
  if (Math.abs(c) >= 40) { // 반음의 거의 중간이면 반음 위아래 키로도 볼 수 있다
    const other = Music.transpose({ pc: r.pc, minor: r.minor }, c > 0 ? 1 : -1);
    text += ` 반음의 거의 중간이라 ${Music.label(other)}보다 ${100 - Math.abs(c)}센트 ${c > 0 ? '낮은' : '높은'} 것으로 볼 수도 있습니다.`;
  }
  el.tuning.textContent = text;
}

// 판정 결과 가운데 듣기와 파일 분석이 함께 쓰는 부분을 화면에 채운다.
function fillResult(r) {
  const pct = Math.round(Math.max(0, Math.min(1, r.strength)) * 100);
  const level = r.strength >= 0.75 ? '높음' : r.strength >= 0.6 ? '보통' : '낮음';
  showKey({ pc: r.pc, minor: r.minor });
  el.conf.textContent = `${level} (${pct}%) · ` + (r.corrected ? '음계로 5도 보정' : `기준 ${r.agree}/${r.total} 일치`);
  el.confBar.style.width = pct + '%';
  el.confBar.dataset.level = level;
  el.alt.textContent = r.alt ? `다른 후보: ${Music.label(r.alt)}` : '';
  showTuning(r);
  el.bpm.textContent = r.bpm ? Math.round(r.bpm) : '–';
}

function showResult(r) {
  const { pc, minor } = r;
  fillResult(r);
  showRegions(r.regions, r.seconds, true);
  showChords(r.chords);
  recordLive({ pc, minor, strength: r.strength, bpm: r.bpm || null, mod: modLabel(r.regions) || undefined, cents: centsOf(r) });
  // 최근 30초의 키가 곡 전체 결과와 계속 다르면(나란한조는 제외) 곡이 바뀌었을 수 있다.
  const rc = r.recent;
  const relative = rc && rc.minor !== minor && rc.pc === (minor ? (pc + 3) % 12 : (pc + 9) % 12);
  drift = rc && !(rc.pc === pc && rc.minor === minor) && !relative ? drift + 1 : 0;
  setStatus(`곡 시작부터 ${Math.round(r.seconds)}초를 분석했습니다.`
    + (drift >= 4 ? ' 최근 부분의 키가 달라졌습니다. 곡이 바뀌었다면 "새 곡으로 다시 분석"을 눌러 주세요.' : ' 계속 들으며 갱신합니다.'));
}

function setStatus(text, kind) {
  el.status.textContent = text;
  el.status.className = kind === 'error' ? 'error' : '';
}

// ───────── 기록 · 저장 · 비교 ─────────

const STORE_KEY = 'soundchecker.v1';
const HISTORY_MAX = 50;
const TAB_EMPTY = {
  history: '아직 기록이 없습니다. 음악을 들려주면 여기에 자동으로 남습니다.',
  saved: '저장한 기록이 없습니다. 기록에서 "저장"을 누르면 여기에 보관됩니다.',
  pairs: '저장한 비교가 없습니다. 두 곡을 비교한 뒤 "이 비교 저장"을 누르세요.',
};

const rl = {
  history: $('history-list'), saved: $('saved-list'), pairs: $('pairs-list'),
  sections: { history: $('history-section'), saved: $('saved-section'), pairs: $('pairs-section') },
  counts: { history: $('count-history'), saved: $('count-saved'), pairs: $('count-pairs') },
  tabs: [...document.querySelectorAll('.tabs button')], empty: $('lib-empty'),
  clear: $('btn-clear-history'), hint: $('history-hint'),
  exportBtn: $('btn-export'), importBtn: $('btn-import'), importFile: $('import-file'),
  compare: $('compare'), aKey: $('cmp-a-key'), aName: $('cmp-a-name'), bKey: $('cmp-b-key'), bName: $('cmp-b-name'),
  text: $('cmp-text'), note: $('cmp-note'), capo: $('cmp-capo'), chords: $('cmp-chords'),
  swap: $('btn-swap'), copy: $('btn-copy'), savePair: $('btn-save-pair'),
};

let store = loadStore();
let liveId = null; // 지금 분석 중인 곡의 기록
let selection = []; // 비교용으로 고른 기록 (첫 번째가 원곡)
let autoSelected = false; // 연달아 들은 두 곡을 앱이 자동으로 고른 상태인지
let activeTab = 'history';

function loadStore() {
  try {
    const d = JSON.parse(localStorage.getItem(STORE_KEY));
    if (d && Array.isArray(d.history)) return { history: d.history, saved: d.saved || [], pairs: d.pairs || [] };
  } catch (_) {}
  return { history: [], saved: [], pairs: [] };
}

function persist() {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(store)); } catch (_) {}
}
// 다른 창에서 고친 기록을 받아 둔다. 받지 않으면 이 창이 다음에 저장할 때 그 창의 기록을 지운다.
window.addEventListener('storage', (e) => { if (e.key === STORE_KEY || e.key === null) { store = loadStore(); renderAll(); } });

const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const keyId = (r) => r.pc + (r.minor ? 'm' : 'M');
const keyLabel = (r) => Music.label(r);
const songName = (r) => (r.name && r.name.trim()) || '이름 없는 곡';
const timeLabel = (at) => new Date(at).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const metaLabel = (r) => `BPM ${r.bpm ? Math.round(r.bpm) : '–'} · 신뢰도 ${Math.round(r.strength * 100)}%`
  + `${r.mod ? ' · 전조 ' + r.mod : ''}${r.cents ? ' · 튜닝 ' + (r.cents > 0 ? '+' : '−') + Math.abs(r.cents) + '센트' : ''}${r.file ? ' · 파일' : ''}`
  + `${r.adjusted ? ' · 비교로 보정' : ''}${r.edited ? ' · 직접 수정' : ''} · ${timeLabel(r.at)}`;

// 새 기록을 맨 위에 넣는다. 직접 고른 곡이 없으면 바로 앞 곡과 새 곡을 자동으로 비교한다.
function addHistory(rec) {
  store.history.unshift(rec);
  store.history.length = Math.min(store.history.length, HISTORY_MAX);
  if (store.history.length >= 2 && (selection.length === 0 || autoSelected)) {
    selection = [{ list: 'history', id: store.history[1].id }, { list: 'history', id: rec.id }];
    autoSelected = true;
  }
  persist();
  renderAll();
}
const findRecord = (sel) => store[sel.list].find((r) => r.id === sel.id);
// 그 기록과, 저장하거나 비교에 넣어 둔 사본들
const withCopies = (rec) => [...store.history, ...store.saved, ...store.pairs.flatMap((p) => [p.a, p.b])].filter((r) => r.id === rec.id || r.src === rec.id);

// 분석 결과가 갱신될 때마다 현재 곡의 기록을 만들거나 고친다.
function recordLive(data) {
  if (guide) return; // 같은 곡 비교 중에는 끝난 뒤 두 곡을 한꺼번에 기록한다
  if (liveId === 'removed') return;
  let rec = liveId && store.history.find((r) => r.id === liveId);
  if (liveId && !rec) return;
  if (!rec) {
    liveId = newId();
    addHistory({ id: liveId, name: '', at: Date.now(), ...data });
    return;
  }
  // 듣는 도중에 저장한 사본에도 넣는다. 그대로 두면 처음 몇 초의 판정이 남는다
  for (const r of withCopies(rec)) {
    if (r.edited) { // 사용자가 키를 직접 고쳤으면 키는 덮어쓰지 않는다
      r.strength = data.strength;
      r.bpm = data.bpm;
      r.mod = data.mod;
      r.cents = data.cents;
    } else {
      Object.assign(r, data);
    }
  }
  persist();
  // 이름을 입력하는 중일 수 있으므로 목록 전체를 다시 그리지 않고 해당 줄만 고친다.
  const li = rl.history.querySelector(`li[data-id="${rec.id}"]`);
  if (li) {
    const sel = li.querySelector('.rk');
    sel.value = keyId(rec);
    sel.style.setProperty('--k-hue', Music.hue(rec));
    li.querySelector('.rm-text').textContent = metaLabel(rec);
  }
  if (selection.some((s) => s.id === rec.id)) renderCompare();
}

function endLive() {
  if (liveId === null) return;
  liveId = null;
  renderLists();
}

function renderAll() {
  renderLists();
  renderCompare();
}

function setTab(name) {
  activeTab = name;
  renderLists();
}

// 곡 이름을 입력하는 중에 목록을 다시 그리면 커서와 한글 조합이 끊긴다. 입력이 끝날 때까지 미룬다.
let renderDeferred = false;
const typingInLists = () => {
  const a = document.activeElement;
  return !!(a && a.tagName === 'INPUT' && a.type === 'text' && a.closest('.records'));
};
// 입력이 끝났는지 잠깐씩 확인하다가, 끝나면 미뤄 둔 목록을 그린다.
function renderWhenIdle() {
  const wait = setInterval(() => {
    if (typingInLists()) return;
    clearInterval(wait);
    if (renderDeferred) { renderLists(); renderCompare(); }
  }, 300);
}

function renderLists() {
  if (typingInLists()) {
    if (!renderDeferred) { renderDeferred = true; renderWhenIdle(); }
    return;
  }
  renderDeferred = false;
  selection = selection.filter(findRecord);
  rl.history.replaceChildren(...store.history.map((r) => recordRow(r, 'history')));
  rl.saved.replaceChildren(...store.saved.map((r) => recordRow(r, 'saved')));
  rl.pairs.replaceChildren(...store.pairs.map(pairRow));
  for (const name of ['history', 'saved', 'pairs']) {
    rl.counts[name].textContent = store[name].length;
    rl.sections[name].hidden = name !== activeTab;
  }
  for (const tab of rl.tabs) tab.setAttribute('aria-selected', tab.dataset.tab === activeTab ? 'true' : 'false');
  const isEmpty = store[activeTab].length === 0;
  rl.empty.hidden = !isEmpty;
  rl.empty.textContent = TAB_EMPTY[activeTab];
  rl.clear.hidden = activeTab !== 'history' || isEmpty;
  updateHint();
}

function updateHint() {
  let text = '';
  if (activeTab === 'pairs') text = store.pairs.length ? '곡 이름은 그 자리에서 바로 고칠 수 있습니다.' : '';
  else if (store[activeTab].length === 0) text = '';
  else if (selection.length === 1) text = '한 곡을 골랐습니다. 비교할 곡을 하나 더 체크하세요.';
  else text = '두 곡을 체크하면 키를 비교합니다. 키가 틀렸다면 키를 눌러 직접 고칠 수 있습니다.';
  rl.hint.textContent = text;
  rl.hint.hidden = !text;
}

function make(tag, className, text) {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text !== undefined) n.textContent = text;
  return n;
}

// 키를 보여 주면서, 눌러서 직접 고칠 수도 있는 선택 상자
function keySelect(rec, onChange) {
  const sel = make('select', 'rk');
  sel.setAttribute('aria-label', '키 (눌러서 직접 수정)');
  for (const minor of [false, true]) {
    for (let pc = 0; pc < 12; pc++) sel.append(new Option(Music.label({ pc, minor }), keyId({ pc, minor })));
  }
  sel.value = keyId(rec);
  sel.style.setProperty('--k-hue', Music.hue(rec));
  sel.onchange = () => {
    const was = keyId(rec);
    for (const r of withCopies(rec)) { // 저장해 둔 사본도 따로 고치지 않았으면 함께 고친다
      if (keyId(r) !== was) continue;
      r.pc = parseInt(sel.value, 10);
      r.minor = sel.value.endsWith('m');
      r.edited = true;
      delete r.adjusted;
    }
    sel.style.setProperty('--k-hue', Music.hue(rec));
    persist();
    onChange();
  };
  return sel;
}

function recordRow(rec, list) {
  const li = make('li');
  li.dataset.id = rec.id;
  const selected = selection.some((s) => s.list === list && s.id === rec.id);
  if (selected) li.classList.add('selected');

  const check = make('input');
  check.type = 'checkbox';
  check.checked = selected;
  check.setAttribute('aria-label', '비교할 곡으로 선택');
  check.onchange = () => toggleSelect(list, rec.id);

  const name = make('input');
  name.type = 'text';
  name.value = rec.name || '';
  name.placeholder = '곡 이름 입력';
  name.setAttribute('aria-label', '곡 이름');
  name.oninput = () => {
    const was = (findRecord({ list, id: rec.id }) || rec).name || '';
    for (const r of withCopies(rec)) if ((r.name || '') === was) r.name = name.value; // 저장해 둔 사본도 따로 고치지 않았으면 함께 고친다
    persist();
    if (selection.some((s) => s.id === rec.id)) renderCompare();
  };

  const acts = make('div', 'acts');
  if (list === 'history') {
    const already = store.saved.some((s) => s.src === rec.id);
    const save = make('button', 'small', already ? '저장됨' : '저장');
    save.disabled = already;
    save.onclick = () => {
      store.saved.unshift({ ...rec, id: newId(), src: rec.id });
      persist();
      renderAll();
    };
    acts.append(save);
  }
  const del = make('button', 'small ghost', '삭제');
  del.onclick = () => {
    if (list === 'saved' && !confirm(`저장한 기록 "${songName(rec)}"을(를) 삭제할까요?`)) return;
    store[list] = store[list].filter((r) => r.id !== rec.id);
    if (rec.id === liveId) liveId = 'removed';
    persist();
    renderAll();
  };
  acts.append(del);

  const meta = make('div', 'rm');
  if (rec.id === liveId) meta.append(make('span', 'live', '분석 중 · '));
  const metaText = make('span', 'rm-text', metaLabel(rec));
  meta.append(metaText);

  const key = keySelect(rec, () => {
    metaText.textContent = metaLabel(rec);
    if (selection.some((s) => s.id === rec.id)) renderCompare();
  });

  li.append(check, key, name, acts, meta);
  return li;
}

function toggleSelect(list, id) {
  autoSelected = false;
  const i = selection.findIndex((s) => s.list === list && s.id === id);
  if (i >= 0) selection.splice(i, 1);
  else {
    selection.push({ list, id });
    if (selection.length > 2) selection.shift(); // 세 번째를 고르면 가장 먼저 고른 것을 뺀다
  }
  renderAll();
}

// 으뜸음 기준으로 두 키의 차이를 설명한다. 옥타브는 알 수 없어 가까운 쪽으로 말한다.
function describeDiff(a, b) {
  const d = (((b.pc - a.pc) % 12) + 12) % 12;
  let text;
  if (d === 0) text = a.minor === b.minor ? '두 곡의 키가 같습니다.' : '으뜸음은 같고 장조·단조만 다릅니다.';
  else if (d === 6) text = '리메이크가 원곡과 반음 6개 차이입니다.';
  else if (d < 6) text = `리메이크가 원곡보다 반음 ${d}개 높습니다.`;
  else text = `리메이크가 원곡보다 반음 ${12 - d}개 낮습니다.`;

  if (d !== 0 && a.minor !== b.minor) {
    const relative = a.minor ? d === 3 : d === 9;
    text += relative ? ' 다만 두 키는 나란한조라서 실제로는 같은 키일 수 있습니다.' : ' 장조·단조도 다릅니다.';
  }
  if (a.bpm && b.bpm) {
    const x = Math.round(a.bpm), y = Math.round(b.bpm);
    text += x === y ? ` BPM은 둘 다 ${x}입니다.` : ` 템포는 리메이크가 더 ${y > x ? '빠릅니다' : '느립니다'} (BPM ${x} → ${y}).`;
  }
  // 두 음원의 튜닝이 뚜렷이 다르면 반음 수와 별개로 알려 준다.
  const gap = (b.cents || 0) - (a.cents || 0);
  if (Math.abs(gap) >= 15) text += ` 튜닝은 리메이크가 약 ${Math.abs(gap)}센트 더 ${gap > 0 ? '높습니다' : '낮습니다'}.`;
  return text;
}

// 기타로 한쪽 코드 모양을 그대로 쓰려면 카포를 몇 프렛에 끼우면 되는지
function capoHint(a, b) {
  if (a.minor !== b.minor) return '';
  const d = (b.pc - a.pc + 12) % 12;
  if (d === 0) return '';
  return d <= 6
    ? `기타: 원곡 코드 모양 그대로 카포를 ${d}프렛에 끼우면 리메이크 키가 됩니다.`
    : `기타: 리메이크 코드 모양 그대로 카포를 ${12 - d}프렛에 끼우면 원곡 키가 됩니다.`;
}

function renderCompare() {
  updateHint();
  const recs = selection.map(findRecord).filter(Boolean);
  if (recs.length < 2) { rl.compare.hidden = true; return; }
  const [a, b] = recs;
  rl.compare.hidden = false;
  rl.aKey.textContent = keyLabel(a); rl.aName.textContent = songName(a);
  rl.bKey.textContent = keyLabel(b); rl.bName.textContent = songName(b);
  rl.text.textContent = describeDiff(a, b);

  const capo = capoHint(a, b);
  rl.capo.textContent = capo;
  rl.capo.hidden = !capo;

  // 같은 종류(장조끼리, 단조끼리)면 코드가 하나씩 어떻게 옮겨지는지 보여 준다.
  rl.chords.hidden = a.minor !== b.minor;
  if (a.minor === b.minor) {
    const to = Music.chords(b);
    rl.chords.replaceChildren(...Music.chords(a).map((c, i) => {
      const cell = make('div');
      cell.append(make('small', '', c.roman), document.createTextNode(c.name), make('span', '', '↓'), document.createTextNode(to[i].name));
      return cell;
    }));
  }

  const match = (b.match && b.match.with === a.id && b.match) || (a.match && a.match.with === b.id && a.match);
  if (match) {
    rl.note.textContent = `같은 부분의 음을 직접 맞춰 본 결과입니다 · 일치도 ${match.level}.`
      + (match.level === '낮음' ? ' 두 녹음의 음이 뚜렷하게 맞지 않아 각 곡의 키 추정으로 비교했습니다. 같은 부분으로 다시 해 보세요.' : '');
    rl.note.hidden = false;
  } else {
    rl.note.textContent = '연달아 들은 두 곡을 자동으로 비교했습니다. 먼저 들은 곡을 원곡으로 봅니다.';
    rl.note.hidden = !autoSelected;
  }
}

function pairRow(p) {
  const li = make('li');
  const text = make('div', 'ptext');
  const nameInput = (side, label) => {
    const rec = p[side], input = make('input');
    input.type = 'text';
    input.value = rec.name || '';
    input.placeholder = label + ' 이름';
    input.setAttribute('aria-label', label + ' 이름');
    input.oninput = () => { (store.pairs.find((x) => x.id === p.id) || p)[side].name = input.value; persist(); };
    return input;
  };
  const half = (side, label) => {
    const d = make('div', 'pside');
    d.append(nameInput(side, label), make('b', '', keyLabel(p[side])));
    return d;
  };
  text.append(half('a', '원곡'), make('span', 'arrow', '→'), half('b', '리메이크'));
  const acts = make('div', 'acts');
  const del = make('button', 'small ghost', '삭제');
  del.onclick = () => {
    if (!confirm('저장한 비교를 삭제할까요?')) return;
    store.pairs = store.pairs.filter((x) => x.id !== p.id);
    persist();
    renderLists();
  };
  acts.append(del);
  const capo = capoHint(p.a, p.b);
  li.append(text, acts, make('div', 'rm', `${describeDiff(p.a, p.b)}${capo ? ' ' + capo : ''} · ${timeLabel(p.at)}`));
  return li;
}

for (const tab of rl.tabs) tab.onclick = () => setTab(tab.dataset.tab);

rl.swap.onclick = () => { selection.reverse(); renderCompare(); };

rl.copy.onclick = () => {
  const recs = selection.map(findRecord).filter(Boolean);
  if (recs.length < 2) return;
  const [a, b] = recs;
  const capo = capoHint(a, b);
  const text = `원곡 ${songName(a)} (${keyLabel(a)}) → 리메이크 ${songName(b)} (${keyLabel(b)})\n${describeDiff(a, b)}${capo ? '\n' + capo : ''}`;
  navigator.clipboard.writeText(text).then(
    () => setStatus('비교 결과를 복사했습니다.'),
    () => setStatus('복사하지 못했습니다. 브라우저가 클립보드 사용을 막았습니다.', 'error')
  );
};

rl.savePair.onclick = () => {
  const recs = selection.map(findRecord).filter(Boolean);
  if (recs.length < 2) return;
  store.pairs.unshift({ id: newId(), at: Date.now(), a: { ...recs[0] }, b: { ...recs[1] } });
  persist();
  selection = [];
  autoSelected = false;
  activeTab = 'pairs';
  renderAll();
  setStatus('비교를 저장했습니다.');
};

rl.clear.onclick = () => {
  if (!confirm('기록을 모두 지울까요? 저장한 기록과 저장한 비교는 그대로 남습니다.')) return;
  store.history = [];
  if (liveId) liveId = 'removed';
  persist();
  renderAll();
};

// ── 내보내기 · 가져오기 (기록은 브라우저별로 따로 보관되므로 기기 사이를 파일로 옮긴다) ──

rl.exportBtn.onclick = () => {
  const data = { app: 'tonic', version: 1, exportedAt: new Date().toISOString(), ...store };
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  const a = make('a');
  a.href = url;
  a.download = `tonic-records-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};

// 파일에서 읽은 값을 믿지 않고, 필요한 항목만 형식을 확인해 옮긴다.
function cleanRecord(r) {
  if (!r || typeof r !== 'object') return null;
  const pc = Number(r.pc);
  if (!Number.isInteger(pc) || pc < 0 || pc > 11) return null;
  const out = {
    id: typeof r.id === 'string' && r.id ? r.id.slice(0, 40) : newId(),
    name: typeof r.name === 'string' ? r.name.slice(0, 200) : '',
    at: Number.isFinite(Number(r.at)) ? Number(r.at) : Date.now(),
    pc, minor: !!r.minor,
    strength: Math.max(0, Math.min(1, Number(r.strength) || 0)),
    bpm: Number(r.bpm) > 0 ? Number(r.bpm) : null,
  };
  if (r.adjusted) out.adjusted = true;
  if (r.edited) out.edited = true;
  if (r.file) out.file = true;
  if (typeof r.mod === 'string' && r.mod) out.mod = r.mod.slice(0, 60);
  if (Number.isInteger(r.cents) && r.cents !== 0 && Math.abs(r.cents) <= 50) out.cents = r.cents;
  if (typeof r.src === 'string') out.src = r.src.slice(0, 40);
  if (r.match && typeof r.match.with === 'string' && ['높음', '보통', '낮음'].includes(r.match.level)) {
    out.match = { with: r.match.with.slice(0, 40), level: r.match.level };
  }
  return out;
}

rl.importBtn.onclick = () => rl.importFile.click();
rl.importFile.onchange = async () => {
  const file = rl.importFile.files[0];
  rl.importFile.value = '';
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    const next = { history: [...store.history], saved: [...store.saved], pairs: [...store.pairs] };
    let added = 0;
    for (const list of ['history', 'saved']) {
      for (const raw of Array.isArray(data[list]) ? data[list] : []) {
        const rec = cleanRecord(raw);
        if (rec && !next[list].some((x) => x.id === rec.id)) { next[list].push(rec); added++; }
      }
      next[list].sort((x, y) => y.at - x.at);
    }
    for (const raw of Array.isArray(data.pairs) ? data.pairs : []) {
      const a = cleanRecord(raw && raw.a), b = cleanRecord(raw && raw.b);
      const id = raw && typeof raw.id === 'string' && raw.id ? raw.id.slice(0, 40) : newId();
      if (a && b && !next.pairs.some((x) => x.id === id)) {
        next.pairs.push({ id, at: Number.isFinite(Number(raw.at)) ? Number(raw.at) : Date.now(), a, b });
        added++;
      }
    }
    next.pairs.sort((x, y) => y.at - x.at);
    // 기록은 최근 것만 남으므로 넘치는 만큼 오래된 것부터 빠진다. 이 브라우저에 있던 것이 빠지면 먼저 묻는다
    const cut = next.history.splice(HISTORY_MAX), mine = cut.filter((r) => store.history.includes(r)).length, left = cut.length - mine;
    if (mine && !confirm(`기록은 최근 ${HISTORY_MAX}개까지만 남습니다. 가져오면 이 브라우저에 있던 오래된 기록 ${mine}개가 지워집니다. 계속할까요?`)) return;
    added -= left;
    store = next;
    persist();
    renderAll();
    setStatus((added ? `기록 ${added}개를 가져왔습니다.` : left ? '' : '새로 가져올 기록이 없습니다. 이미 모두 들어 있습니다.')
      + (left ? ` 기록은 최근 ${HISTORY_MAX}개까지만 남아, 더 오래된 ${left}개는 넣지 않았습니다.` : ''));
  } catch (_) {
    setStatus('가져오지 못했습니다. Tonic에서 내보낸 파일인지 확인해 주세요.', 'error');
  }
};

renderAll();

// ───────── 녹음 저장 · 파일 분석 ─────────

let recorder = null, recTimer = null;

const REC_FORMAT_KEY = 'soundchecker.recFormat';

if (!window.MediaRecorder) { el.rec.hidden = true; el.recFormatRow.hidden = true; }
try { if (localStorage.getItem(REC_FORMAT_KEY) === 'original') el.recFormat.value = 'original'; } catch (_) {}
el.recFormat.onchange = () => { try { localStorage.setItem(REC_FORMAT_KEY, el.recFormat.value); } catch (_) {} };
el.rec.onclick = () => (recorder ? finishRecording() : startRecording());

// 지금 듣고 있는 소리를 파일로 녹음한다. 끝내면 이 기기의 다운로드 폴더에 저장된다.
function startRecording() {
  if (!stream || recorder) return;
  const type = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm', 'audio/ogg'].find((t) => MediaRecorder.isTypeSupported(t)) || '';
  let rec;
  try {
    rec = new MediaRecorder(new MediaStream(stream.getAudioTracks()), type ? { mimeType: type, audioBitsPerSecond: 192000 } : undefined);
  } catch (err) {
    setStatus('이 브라우저에서는 녹음을 시작하지 못했습니다.', 'error');
    return;
  }
  const chunks = [];
  const startedAt = Date.now();
  rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
  rec.onstop = () => saveRecording(chunks, rec.mimeType || type, startedAt);
  rec.start(1000);
  recorder = rec;
  savedNote = '';
  showRecNote();
  document.body.classList.add('recording');
  const tick = () => {
    const sec = (Date.now() - startedAt) / 1000;
    el.recLabel.textContent = `녹음 끝내고 저장 (${clock(sec)})`;
    if (sec >= REC_MAX_MIN * 60) finishRecording();
  };
  tick();
  recTimer = setInterval(tick, 500);
}

function finishRecording() {
  if (!recorder) return;
  const rec = recorder;
  recorder = null;
  clearInterval(recTimer);
  document.body.classList.remove('recording');
  el.recLabel.textContent = '녹음 시작';
  if (rec.state !== 'inactive') rec.stop();
  if (document.body.classList.contains('reconly')) stop('녹음을 마쳤습니다.');
}

// 녹음만 하기: 분석하지 않고 마이크나 탭 소리를 파일로 남긴다.
el.recOnly.onclick = async () => {
  await stop(); // 듣기를 준비하는 중이었으면 그만둔다
  document.body.classList.add('reconly');
  setStatus('녹음할 소리를 고르세요. 누르면 바로 녹음을 시작하고, 키는 분석하지 않습니다.');
};
el.recCancel.onclick = () => stop('듣는 방식을 골라 시작하세요.');
el.recMic.onclick = () => recordOnly('mic');
el.recTab.onclick = () => recordOnly('tab');
if (!window.MediaRecorder) el.recOnly.hidden = true;
if (el.tab.disabled) el.recTab.hidden = true;

async function recordOnly(kind) {
  const s = await askInput(kind);
  if (!s) return;
  try {
    stream = s;
    s.getAudioTracks()[0].addEventListener('ended', () => { if (stream === s) stop((isTab(s) ? '공유가 끝나' : '마이크 연결이 끊겨') + ' 녹음을 마쳤습니다.'); });
    startRecording();
    if (!recorder) { await stop(); setStatus('이 브라우저에서는 녹음을 시작하지 못했습니다.', 'error'); return; }
    holdScreen('listen');
    setStatus('녹음하는 중입니다. 분석은 하지 않습니다.');
  } catch (err) {
    await stop();
    beginFailed(err);
  }
}

// 고른 형식으로 저장한다. mp3로 바꾸지 못하면 녹음을 잃지 않도록 원본 그대로 저장한다.
async function saveRecording(chunks, type, startedAt) {
  if (chunks.length === 0) { setStatus('녹음된 소리가 없습니다.', 'error'); return; }
  const d = new Date(startedAt);
  const two = (n) => String(n).padStart(2, '0');
  const base = `tonic-${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`;
  const original = new Blob(chunks, { type: type || 'audio/webm' });
  const ext = /mp4/.test(type) ? 'm4a' : /ogg/.test(type) ? 'ogg' : 'webm';
  if (el.recFormat.value !== 'mp3') { downloadRecording(original, `${base}.${ext}`); return; }

  const job = {};
  converting.set(job, 0);
  showRecNote();
  let mp3 = null;
  try {
    mp3 = await toMp3(original, (ratio) => { converting.set(job, ratio); showRecNote(); });
  } catch (err) {
    console.error(err);
  }
  converting.delete(job);
  showRecNote();
  if (mp3) downloadRecording(mp3, `${base}.mp3`);
  else downloadRecording(original, `${base}.${ext}`, 'mp3로 바꾸지 못해 원본 형식으로 저장했습니다. ');
}

function downloadRecording(blob, name, prefix = '') {
  const url = URL.createObjectURL(blob);
  const a = make('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  Shelf.add(blob, name, 'rec').catch(console.error); // 노래 연습의 보관함에서 다시 쓸 수 있게 둔다
  setTimeout(() => URL.revokeObjectURL(url), 120000); // 저장 여부를 묻는 브라우저가 있어 넉넉히 기다린다
  // 듣는 중에는 상태 줄이 분석 안내로 계속 바뀌므로, 녹음 안내는 따로 둔 줄에 남긴다.
  savedNote = `${prefix}녹음 파일을 내보냈습니다: ${name}. 다운로드 폴더를 확인하세요. "파일 분석"으로 다시 불러와 분석할 수 있습니다.`;
  showRecNote();
}

// mp3로 바꾸는 중인 녹음과 진행률. 변환하는 동안 새 녹음을 시작해 끝낼 수도 있어 여러 개일 수 있다.
const converting = new Map();
let savedNote = ''; // 마지막으로 저장한 녹음 안내

function showRecNote() {
  const ratios = [...converting.values()];
  el.recNote.hidden = ratios.length === 0 && !savedNote;
  if (ratios.length === 0) el.recNote.textContent = savedNote;
  else el.recNote.textContent = `녹음을 mp3로 바꾸는 중… ${Math.floor(Math.min(...ratios) * 100)}% (끝날 때까지 이 창을 닫지 마세요)`;
}
window.addEventListener('beforeunload', (e) => { if (converting.size || recorder) { e.preventDefault(); e.returnValue = ''; } });

async function toMp3(blob, onProgress) {
  const audio = await new OfflineAudioContext(1, 1, MP3_RATE).decodeAudioData(await blob.arrayBuffer());
  if (!audio.length) throw new Error('빈 녹음');
  return pcmToMp3(Array.from({ length: Math.min(2, audio.numberOfChannels) }, (_, c) => audio.getChannelData(c)), MP3_RATE, onProgress);
}

// data: 채널마다의 소리. sampleRate는 44100이나 48000
async function pcmToMp3(data, sampleRate, onProgress) {
  const channels = data.length, length = data[0].length;
  let encoder, answer = null;
  const ask = (message, transfer = []) => new Promise((resolve, reject) => {
    answer = { resolve, reject };
    encoder.postMessage(message, transfer);
  });
  const open = () => {
    encoder = new Worker('mp3-worker.js?v=10');
    encoder.onmessage = (e) => answer.resolve(e.data);
    encoder.onerror = (e) => answer.reject(new Error(e.message || 'mp3 변환기를 불러오지 못했습니다.'));
    return ask({ type: 'start', channels, sampleRate, kbps: MP3_KBPS[channels] });
  };
  try {
    // 변환기 파일을 받다가 끊기면 세 번까지 해 본다
    for (let tries = 1; ; tries++) {
      try { await open(); break; } catch (e) {
        encoder.terminate();
        if (tries === 3) throw e;
        await new Promise((r) => setTimeout(r, tries * 400));
      }
    }
    // 5초씩 나눠 보낸다. 긴 녹음을 통째로 복사하면 메모리가 두 배로 든다.
    const step = sampleRate * 5;
    for (let pos = 0; pos < length; pos += step) {
      const pcm = [];
      for (const x of data) pcm.push(x.slice(pos, pos + step));
      await ask({ type: 'data', channels: pcm }, pcm.map((x) => x.buffer));
      onProgress(Math.min(1, (pos + step) / length));
    }
    const { parts } = await ask({ type: 'end' });
    return new Blob(parts, { type: 'audio/mpeg' });
  } finally {
    encoder.terminate();
  }
}

// 파일 분석: 녹음해 둔 파일이나 음원 파일을 골라 통째로 분석한다.
let fileJob = null, fileSeq = 0;

el.file.onclick = () => el.audioFile.click();
el.audioFile.onchange = () => {
  const file = el.audioFile.files[0];
  el.audioFile.value = '';
  if (file) analyzeFile(file);
};

async function analyzeFile(file) {
  if (workerFailed) { sayFailed(); return; }
  if (file.size > FILE_MAX_MB * 1024 * 1024) { setStatus(`파일이 너무 큽니다. ${FILE_MAX_MB}MB 이하만 분석할 수 있습니다.`, 'error'); return; }
  await stop();
  clearBuffer();
  const job = fileJob = { n: ++fileSeq, name: file.name.replace(/\.[^.]+$/, '').slice(0, 200) };
  const say = (...x) => { if (!stream) setStatus(...x); }; // 그 사이 듣기나 녹음을 시작했다면 그쪽 안내를 덮지 않는다
  say(`"${file.name}"을(를) 읽는 중…`);
  try {
    const decoder = new OfflineAudioContext(1, 1, 44100);
    const audio = await decoder.decodeAudioData(await file.arrayBuffer());
    if (fileJob !== job) return; // 그 사이 다른 파일을 골랐다
    Shelf.add(file, file.name, 'file').catch(console.error);
    if (audio.duration < MIN_SEC) { fileJob = null; say('음원이 너무 짧습니다. 6초 이상이어야 합니다.', 'error'); return; }
    // 여러 채널을 하나로 섞는다.
    const samples = new Float32Array(audio.length);
    for (let c = 0; c < audio.numberOfChannels; c++) {
      const data = audio.getChannelData(c);
      for (let i = 0; i < data.length; i++) samples[i] += data[i] / audio.numberOfChannels;
    }
    say(`"${file.name}"을(를) 분석하는 중… (${clock(audio.duration)})`);
    worker.postMessage({ type: 'analyze', n: job.n, samples, sampleRate: audio.sampleRate }, [samples.buffer]);
  } catch (_) {
    if (fileJob !== job) return;
    fileJob = null;
    say('이 파일은 읽지 못했습니다. 이 브라우저가 지원하지 않는 형식이거나 너무 긴 음원일 수 있습니다.', 'error');
  }
}

function finishFile(m) {
  if (!fileJob || m.n !== fileJob.n) return;
  const job = fileJob;
  fileJob = null;
  addHistory({
    id: newId(), name: job.name, at: Date.now(), file: true,
    pc: m.pc, minor: m.minor, strength: m.strength, bpm: m.bpm || null, mod: modLabel(m.regions) || undefined, cents: centsOf(m),
  });
  if (stream) { renderLists(); return; } // 그 사이 듣기나 녹음을 시작했다면 기록에만 남기고 화면은 건드리지 않는다
  fillResult(m);
  showRegions(m.regions, m.duration, false);
  showChords(null);
  activeTab = 'history';
  renderLists();
  setStatus(`파일 분석을 마쳤습니다 (${clock(m.duration)}).` + (m.duration > 600 ? ' 길이가 길어 마지막 10분만 분석했습니다.' : ''));
}

function failFile(message) {
  if (!fileJob) return;
  fileJob = null;
  console.error(message);
  if (!stream) setStatus('파일을 분석하지 못했습니다. 소리가 너무 작거나 짧을 수 있습니다.', 'error');
}

// ───────── 같은 곡 비교 (두 버전의 같은 부분을 차례로 듣는다) ─────────

const GUIDE_MIN_SEC = 8;

const gd = {
  open: $('btn-guide'), card: $('guide'), step: $('guide-step'), text: $('guide-text'), progress: $('guide-progress'),
  mic: $('guide-mic'), tab: $('guide-tab'), next: $('guide-next'), cancel: $('guide-cancel'),
};

// step 0: 시작 전, 1: 원곡 듣는 중, 2: 리메이크 듣는 중, 3: 비교 계산 중
let guide = null;
let guideSec = -1;

if (el.tab.disabled) gd.tab.hidden = true;

gd.open.onclick = async () => {
  await stop();
  guide = { step: 0, a: null };
  renderGuide();
  setStatus('');
  gd.card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
};
gd.mic.onclick = () => begin('mic');
gd.tab.onclick = () => begin('tab');
gd.cancel.onclick = async () => { closeGuide(); await stop('비교를 취소했습니다.'); };

gd.next.onclick = async () => {
  if (!guide || !ctx) return;
  if (guide.step === 1) {
    guide.a = snapshot();
    clearBuffer();
    guide.step = 2;
    renderGuide();
    setStatus('리메이크를 듣는 중입니다.');
  } else if (guide.step === 2) {
    const b = snapshot();
    const a = guide.a;
    const sampleRate = ctx.sampleRate;
    guide = { step: 3 };
    renderGuide();
    await stop();
    clearBuffer();
    setStatus('두 곡을 비교하는 중…');
    worker.postMessage({ type: 'compare', a, b, sampleRate }, [a.buffer, b.buffer]);
  }
};

function closeGuide() {
  guide = null;
  renderGuide();
}

function renderGuide() {
  document.body.classList.toggle('guiding', !!guide);
  gd.card.hidden = !guide;
  if (!guide) return;
  guideSec = -1;
  const step = guide.step;
  gd.mic.hidden = step !== 0;
  gd.tab.hidden = step !== 0 || el.tab.disabled;
  gd.next.hidden = step !== 1 && step !== 2;
  gd.next.disabled = true;
  gd.cancel.hidden = step === 3;
  gd.progress.textContent = '';
  $('guide-dot-1').classList.toggle('done', step >= 2);
  $('guide-dot-2').classList.toggle('done', step >= 3);
  if (step === 0) {
    gd.step.textContent = '시작하기';
    gd.text.textContent = '두 버전에서 같은 부분(예: 후렴)을 차례로 들려주세요. 먼저 듣는 방식을 고르고, 원곡의 그 부분을 틀어 주세요.';
  } else if (step === 1) {
    gd.step.textContent = '1 / 2 · 원곡';
    gd.text.textContent = '원곡의 비교할 부분을 10~30초 틀어 주세요. 다 들려줬으면 아래 버튼을 누르세요.';
    gd.next.textContent = '원곡 끝 · 리메이크 듣기';
  } else if (step === 2) {
    gd.step.textContent = '2 / 2 · 리메이크';
    gd.text.textContent = '이제 리메이크의 같은 부분을 10~30초 틀어 주세요.';
    gd.next.textContent = '비교하기';
  } else {
    gd.step.textContent = '비교하는 중…';
    gd.text.textContent = '두 녹음의 음을 맞춰 보고 있습니다.';
  }
}

function updateGuideProgress() {
  if (!ctx || (guide.step !== 1 && guide.step !== 2)) return;
  const sec = Math.floor(filled / ctx.sampleRate);
  if (sec === guideSec) return;
  guideSec = sec;
  gd.next.disabled = sec < GUIDE_MIN_SEC;
  gd.progress.textContent = sec < GUIDE_MIN_SEC
    ? `${sec}초 들었습니다. ${GUIDE_MIN_SEC}초부터 다음으로 넘어갈 수 있습니다.`
    : `${sec}초 들었습니다.${sec >= WINDOW_SEC ? ' 최근 30초만 사용합니다.' : ''}`;
}

function failGuide(message) {
  console.error(message);
  closeGuide();
  setStatus('비교하지 못했습니다. 다시 시도해 주세요.', 'error');
}

function finishGuide(m) {
  const toRec = (r) => ({
    id: newId(), name: '', at: Date.now(),
    pc: r.pc, minor: r.minor, strength: r.strength, bpm: r.bpm || null, cents: centsOf(r),
  });
  const a = toRec(m.a), b = toRec(m.b);

  // 음 분포를 겹쳐 잰 조옮김 폭과, 각 곡의 키 추정에서 나온 폭을 교차 확인한다.
  // 음색이 많이 다르면 겹쳐 잰 값이 5도쯤 어긋날 수 있어서, 두 값이 비슷하게 잘 맞으면 키 추정 쪽을 따른다.
  const scaleRoot = (k) => (k.minor ? (k.pc + 3) % 12 : k.pc);
  const fromKeys = (scaleRoot(b) - scaleRoot(a) + 12) % 12;
  const agrees = m.scores[fromKeys] >= m.score - 0.05;
  const shift = agrees ? fromKeys : m.shift;
  const level = agrees
    ? (m.scores[shift] >= 0.85 ? '높음' : '보통')
    : (m.score >= 0.85 && m.margin >= 0.1 ? '보통' : '낮음');

  // 믿을 만하게 쟀다면, 두 곡의 키가 그 폭과 어긋날 때 더 확실한 쪽을 기준으로 다른 쪽을 맞춘다.
  const consistent = a.minor === b.minor && (b.pc - a.pc + 12) % 12 === shift;
  if (level !== '낮음' && !consistent) {
    if (a.strength >= b.strength) {
      b.pc = (a.pc + shift) % 12; b.minor = a.minor; b.adjusted = true;
    } else {
      a.pc = (b.pc - shift + 12) % 12; a.minor = b.minor; a.adjusted = true;
    }
  }
  b.match = { with: a.id, level };

  store.history.unshift(b, a);
  store.history.length = Math.min(store.history.length, HISTORY_MAX);
  selection = [{ list: 'history', id: a.id }, { list: 'history', id: b.id }];
  autoSelected = false;
  persist();
  closeGuide();
  renderAll();
  setStatus('비교를 마쳤습니다. 곡 이름을 적고 저장해 둘 수 있습니다.');
  activeTab = 'history';
  renderLists();
  rl.compare.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}
