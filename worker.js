// 키·BPM 분석을 화면과 분리된 스레드에서 실행한다. 실제 로직은 engine.js에 있다.
// essentia의 웹 빌드는 document가 있다고 가정하므로 워커에서 최소한만 흉내 낸다.
self.document = { currentScript: { src: new URL('vendor/essentia-wasm.web.js', self.location.href).href } };
importScripts('vendor/essentia-wasm.web.js', 'vendor/essentia.js-core.js', 'engine.js?v=10');

let engine = null;
const waiting = []; // 엔진을 받는 사이에 온 부탁. 준비되면 차례로 한다
let song = null, songId = null, songKey = null; // 지금 누적 중인 곡과 그 곡의 최근 판정

const initFailed = (err) => postMessage({ type: 'error', source: 'init', message: String(err) });
// essentia는 자기 파일을 받다가 끊기면 위쪽에 알리지 않고 그냥 멈춘다. 그때 버려지는 오류를 여기서 받아 알린다
addEventListener('unhandledrejection', (e) => { if (!engine) initFailed(e.reason); });

EssentiaWASM({ locateFile: (file) => 'vendor/' + file })
  .then((wasm) => {
    engine = createEngine(new Essentia(wasm));
    postMessage({ type: 'ready' });
    for (const e of waiting.splice(0)) onmessage(e);
  })
  .catch(initFailed);

const handlers = {
  // 듣는 중: 새로 들어온 소리를 현재 곡에 보태고 결과를 갱신한다.
  feed(m) {
    if (m.id !== songId) { song = new engine.Song(m.sampleRate); songId = m.id; songKey = null; }
    song.feed(m.samples);
    // 최근 구간(window)이 함께 오지 않은 차례에는 가벼운 코드 판정만 돌려준다.
    if (!m.window) {
      postMessage({ type: 'chords', id: m.id, chords: song.seconds >= 3 ? song.chords(songKey) : null });
      return;
    }
    const r = song.result();
    if (!r) { postMessage({ type: 'idle' }); return; }
    songKey = { pc: r.pc, minor: r.minor };
    postMessage({ type: 'result', id: m.id, ...r, bpm: engine.bpm(m.window, m.sampleRate) });
  },

  // 같은 곡 비교: 두 녹음을 각각 분석하고 조옮김 폭을 직접 잰다.
  compare(m) {
    const one = (s) => ({ ...engine.keyOf(s, m.sampleRate), bpm: engine.bpm(s, m.sampleRate) });
    const a = one(m.a), b = one(m.b);
    if (a.pc === undefined || b.pc === undefined) throw new Error('녹음이 너무 짧습니다.');
    postMessage({ type: 'compared', a, b, ...engine.transposition(m.a, m.b, m.sampleRate) });
  },

  // 파일 분석: 음원 파일 하나를 통째로 분석한다. 템포는 가운데 30초로 잰다.
  analyze(m) {
    const r = engine.keyOf(m.samples, m.sampleRate);
    if (!r) throw new Error('음원이 너무 짧거나 소리가 없습니다.');
    // 키는 마지막 10분으로 재므로, 템포도 그 범위의 가운데 30초로 잰다.
    const used = Math.min(m.samples.length, Math.floor(m.sampleRate * 600));
    const winLen = Math.min(used, Math.floor(m.sampleRate * 30));
    const start = m.samples.length - used + Math.floor((used - winLen) / 2);
    const bpm = engine.bpm(m.samples.subarray(start, start + winLen), m.sampleRate);
    postMessage({ type: 'analyzed', n: m.n, ...r, bpm, duration: m.samples.length / m.sampleRate });
  },

  // 시험 페이지: 파일 하나를 예전 방식과 새 방식으로 각각 분석한다.
  file(m) {
    const sr = m.sampleRate;
    const winLen = Math.min(m.samples.length, Math.floor(sr * 30));
    const start = Math.floor((m.samples.length - winLen) / 3);
    const win = m.samples.subarray(start, start + winLen);
    postMessage({
      type: 'file-result', n: m.n,
      legacy: engine.legacyKeyOf(win, sr),
      window: engine.keyOf(win, sr),
      whole: engine.keyOf(m.samples, sr),
    });
  },
};

onmessage = (e) => {
  const m = e.data;
  const fail = (message) => postMessage({ type: 'error', id: m.id, n: m.n, source: m.type, message });
  if (!engine) { waiting.push(e); return; }
  try {
    handlers[m.type](m);
  } catch (err) {
    fail(String(err));
  }
};
