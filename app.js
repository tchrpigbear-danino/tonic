const WINDOW_SEC = 30; // BPM과 같은 곡 비교에 쓰는 최근 구간 (키는 곡 전체를 누적해 분석한다)
const MIN_SEC = 6; // 첫 결과를 내기 전 최소 수집 시간
const ANALYZE_EVERY_MS = 2000;
const SILENCE_RMS = 0.003;
const SILENCE_RESET_SEC = 2.5; // 이만큼 조용하면 곡이 바뀐 것으로 보고 초기화

const $ = (id) => document.getElementById(id);
const el = {
  mic: $('btn-mic'), tab: $('btn-tab'), stop: $('btn-stop'), reset: $('btn-reset'),
  status: $('status'), key: $('key'), scale: $('scale'), keyKo: $('key-ko'),
  wheel: $('wheel'), wheelSvg: $('wheel-svg'),
  conf: $('conf'), confBar: $('conf-fill'), alt: $('alt'),
  relative: $('relative'), bpm: $('bpm'), camelot: $('camelot'), signature: $('signature'),
  keyInfo: $('key-info'), scaleNotes: $('scale-notes'), chords: $('chords'), toneRow: $('tone-row'), tone: $('btn-tone'),
  result: $('result'), tabHelp: $('tab-help'),
};

Music.buildWheel(el.wheelSvg);
let shownKey = null; // 지금 화면에 보이는 키
let wakeLock = null;

let ctx = null, stream = null, node = null, source = null;
let ring = null, writePos = 0, filled = 0;
let silentSamples = 0, timer = null, busy = false, epoch = 0;
let pending = [], songSamples = 0; // 아직 분석 엔진에 보내지 않은 소리, 이번 곡에서 모은 전체 길이
let drift = 0; // 최근 구간의 키가 곡 전체 결과와 연속으로 어긋난 횟수
let workerReady = false;

const worker = new Worker('worker.js');
worker.onmessage = (e) => {
  const m = e.data;
  if (m.type === 'ready') { workerReady = true; return; }
  if (m.type === 'compared') { finishGuide(m); return; }
  if (m.type === 'error' && m.source === 'compare') { failGuide(m.message); return; }
  busy = false;
  if (m.type === 'error') { console.error(m.message); return; }
  if (m.type === 'result' && m.id === epoch && ctx) showResult(m);
};
worker.onerror = (e) => setStatus('분석 엔진을 불러오지 못했습니다: ' + e.message, 'error');

if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
  el.tab.disabled = true;
  el.tabHelp.textContent = '이 브라우저는 탭 소리 캡처를 지원하지 않습니다. Chrome이나 Edge에서 열어 주세요.';
}

el.mic.onclick = () => begin('mic');
el.tab.onclick = () => begin('tab');
el.stop.onclick = () => stop('멈췄습니다.');
el.reset.onclick = () => { clearBuffer(); setStatus('새로 듣는 중…'); };
el.tone.onclick = () => { if (shownKey) Music.playTonic(shownKey); };

// 듣는 동안 휴대폰 화면이 꺼지지 않게 한다. 지원하지 않는 브라우저에서는 그냥 넘어간다.
async function holdScreen() {
  try {
    if (navigator.wakeLock && !wakeLock) {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    }
  } catch (_) {}
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && ctx) holdScreen(); });

// 원판 바깥 테두리가 입력 음량에 따라 밝아진다.
function setLevel(v) {
  el.wheel.style.setProperty('--level', Math.max(0, Math.min(1, v)).toFixed(2));
}

async function begin(kind) {
  try {
    let s;
    if (kind === 'mic') {
      s = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      });
    } else {
      s = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
      if (s.getAudioTracks().length === 0) {
        s.getTracks().forEach((t) => t.stop());
        setStatus('소리가 공유되지 않았습니다. 공유 창에서 "Chrome 탭"을 고르고 "탭 오디오도 공유"를 켜 주세요.', 'error');
        return;
      }
    }
    await start(s);
    if (guide) { guide.step = 1; renderGuide(); setStatus('원곡을 듣는 중입니다.'); }
  } catch (err) {
    if (err && err.name === 'NotAllowedError') setStatus('권한이 허용되지 않아 시작하지 못했습니다.', 'error');
    else setStatus('시작하지 못했습니다: ' + (err && err.message ? err.message : err), 'error');
  }
}

// MediaStream 하나를 받아 수집과 분석을 시작한다.
async function start(s) {
  await stop();
  stream = s;
  ctx = new AudioContext();
  await ctx.audioWorklet.addModule('recorder-worklet.js');
  ring = new Float32Array(Math.floor(ctx.sampleRate * WINDOW_SEC));
  clearBuffer();

  source = ctx.createMediaStreamSource(new MediaStream(stream.getAudioTracks()));
  node = new AudioWorkletNode(ctx, 'recorder', { numberOfInputs: 1, numberOfOutputs: 1 });
  node.port.onmessage = (e) => onChunk(e.data);
  const mute = ctx.createGain();
  mute.gain.value = 0; // 스피커로 다시 내보내지 않는다
  source.connect(node).connect(mute).connect(ctx.destination);

  stream.getAudioTracks()[0].addEventListener('ended', () => stop('공유가 끝났습니다.'));
  timer = setInterval(analyze, ANALYZE_EVERY_MS);
  document.body.classList.add('listening');
  holdScreen();
  setStatus('듣는 중… 음악을 틀어 주세요.');
}

async function stop(message) {
  if (timer) clearInterval(timer);
  timer = null;
  if (stream) stream.getTracks().forEach((t) => t.stop());
  stream = null;
  if (node) node.port.onmessage = null;
  node = null; source = null;
  if (ctx) { const c = ctx; ctx = null; await c.close().catch(() => {}); }
  epoch++;
  endLive();
  if (guide && (guide.step === 1 || guide.step === 2)) closeGuide(); // 듣는 도중 소리가 끊겼다
  document.body.classList.remove('listening');
  setLevel(0);
  if (wakeLock) wakeLock.release().catch(() => {});
  if (message) setStatus(message);
}

function clearBuffer() {
  writePos = 0; filled = 0; silentSamples = 0; epoch++;
  pending = []; songSamples = 0; drift = 0;
  endLive();
  showKey(null);
  el.conf.textContent = '–'; el.confBar.style.width = '0%';
  el.alt.textContent = ''; el.bpm.textContent = '–';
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
  const window = snapshot();
  busy = true;
  worker.postMessage({ type: 'feed', id: epoch, samples, window, sampleRate: sr }, [samples.buffer, window.buffer]);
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
  el.keyInfo.hidden = el.toneRow.hidden = !key;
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

function showResult(r) {
  const key = { pc: r.pc, minor: r.minor };
  const { pc, minor } = key;
  const pct = Math.round(Math.max(0, Math.min(1, r.strength)) * 100);
  const level = r.strength >= 0.75 ? '높음' : r.strength >= 0.6 ? '보통' : '낮음';

  showKey(key);
  el.conf.textContent = `${level} (${pct}%) · ` + (r.corrected ? '음계로 5도 보정' : `기준 ${r.agree}/${r.total} 일치`);
  el.confBar.style.width = pct + '%';
  el.confBar.dataset.level = level;
  el.alt.textContent = r.alt ? `다른 후보: ${Music.label(r.alt)}` : '';
  el.bpm.textContent = r.bpm ? Math.round(r.bpm) : '–';
  recordLive({ pc, minor, strength: r.strength, bpm: r.bpm || null });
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

const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const keyId = (r) => r.pc + (r.minor ? 'm' : 'M');
const keyLabel = (r) => Music.label(r);
const songName = (r) => (r.name && r.name.trim()) || '이름 없는 곡';
const timeLabel = (at) => new Date(at).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const metaLabel = (r) => `BPM ${r.bpm ? Math.round(r.bpm) : '–'} · 신뢰도 ${Math.round(r.strength * 100)}%`
  + `${r.adjusted ? ' · 비교로 보정' : ''}${r.edited ? ' · 직접 수정' : ''} · ${timeLabel(r.at)}`;
const findRecord = (sel) => store[sel.list].find((r) => r.id === sel.id);

// 분석 결과가 갱신될 때마다 현재 곡의 기록을 만들거나 고친다.
function recordLive(data) {
  if (guide) return; // 같은 곡 비교 중에는 끝난 뒤 두 곡을 한꺼번에 기록한다
  if (liveId === 'removed') return;
  let rec = liveId && store.history.find((r) => r.id === liveId);
  if (liveId && !rec) return;
  if (!rec) {
    liveId = newId();
    store.history.unshift({ id: liveId, name: '', at: Date.now(), ...data });
    store.history.length = Math.min(store.history.length, HISTORY_MAX);
    // 직접 고른 곡이 없으면 바로 앞 곡과 지금 곡을 자동으로 비교한다.
    if (store.history.length >= 2 && (selection.length === 0 || autoSelected)) {
      selection = [{ list: 'history', id: store.history[1].id }, { list: 'history', id: liveId }];
      autoSelected = true;
    }
    persist();
    renderAll();
    return;
  }
  if (rec.edited) { // 사용자가 키를 직접 고쳤으면 키는 덮어쓰지 않는다
    rec.strength = data.strength;
    rec.bpm = data.bpm;
  } else {
    Object.assign(rec, data);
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

function renderLists() {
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
    rec.pc = parseInt(sel.value, 10);
    rec.minor = sel.value.endsWith('m');
    rec.edited = true;
    delete rec.adjusted;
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
    rec.name = name.value;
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
  const nameInput = (rec, label) => {
    const input = make('input');
    input.type = 'text';
    input.value = rec.name || '';
    input.placeholder = label + ' 이름';
    input.setAttribute('aria-label', label + ' 이름');
    input.oninput = () => { rec.name = input.value; persist(); };
    return input;
  };
  const side = (rec, label) => {
    const d = make('div', 'pside');
    d.append(nameInput(rec, label), make('b', '', keyLabel(rec)));
    return d;
  };
  text.append(side(p.a, '원곡'), make('span', 'arrow', '→'), side(p.b, '리메이크'));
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
    let added = 0;
    for (const list of ['history', 'saved']) {
      for (const raw of Array.isArray(data[list]) ? data[list] : []) {
        const rec = cleanRecord(raw);
        if (rec && !store[list].some((x) => x.id === rec.id)) { store[list].push(rec); added++; }
      }
      store[list].sort((x, y) => y.at - x.at);
    }
    store.history.length = Math.min(store.history.length, HISTORY_MAX);
    for (const raw of Array.isArray(data.pairs) ? data.pairs : []) {
      const a = cleanRecord(raw && raw.a), b = cleanRecord(raw && raw.b);
      const id = raw && typeof raw.id === 'string' && raw.id ? raw.id.slice(0, 40) : newId();
      if (a && b && !store.pairs.some((x) => x.id === id)) {
        store.pairs.push({ id, at: Number.isFinite(Number(raw.at)) ? Number(raw.at) : Date.now(), a, b });
        added++;
      }
    }
    store.pairs.sort((x, y) => y.at - x.at);
    persist();
    renderAll();
    setStatus(added ? `기록 ${added}개를 가져왔습니다.` : '새로 가져올 기록이 없습니다. 이미 모두 들어 있습니다.');
  } catch (_) {
    setStatus('가져오지 못했습니다. Tonic에서 내보낸 파일인지 확인해 주세요.', 'error');
  }
};

renderAll();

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
    pc: r.pc, minor: r.minor, strength: r.strength, bpm: r.bpm || null,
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
