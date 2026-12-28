#!/usr/bin/env node
// 회귀 시험: engine.js, melody.js, mr-core.js, mp3-worker.js를 고친 뒤 기존 동작이 그대로인지 확인한다.
//
//   npm test                 합성음 시험 (음원 파일 필요 없음)
//   npm test -- --real       실제 곡 시험까지 (samples/regression/ 음원과 ffmpeg 필요)
//
// 서로 독립적인 묶음(PARTS)을 프로세스 여러 개로 나눠 동시에 돌린다. 한 묶음만 보려면 --part=long 처럼 적는다.
// 하나라도 틀리면 종료 코드 1로 끝난다.
const fs = require('fs'), path = require('path');
const { spawn, spawnSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const part = (process.argv.find((a) => a.startsWith('--part=')) || '').slice(7);
let engine = null; // 묶음을 실제로 돌리는 프로세스에서만 불러온다

const SR = 44100;
const MAJ = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const MIN = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'Bb', 'B'];
const nameOf = (k) => (k ? (k.minor ? MIN[k.pc] + 'm' : MAJ[k.pc]) : '-');
const mmss = (t) => Math.floor(t / 60) + ':' + String(Math.floor(t % 60)).padStart(2, '0');

// 코드 진행을 합성한다. parts: [{ root, minor, sec }], cents: 표준 튜닝에서 벗어난 정도
function synth(parts, cents = 0) {
  const out = new Float32Array(Math.floor(parts.reduce((a, p) => a + p.sec, 0) * SR));
  let t0 = 0;
  for (const p of parts) {
    const prog = p.minor ? [[0, 3, 7], [5, 8, 12], [7, 10, 14], [0, 3, 7]] : [[0, 4, 7], [5, 9, 12], [7, 11, 14], [9, 12, 16]];
    for (let beat = 0; beat * 0.5 < p.sec; beat++) {
      const ch = prog[Math.floor(beat / 4) % 4], start = Math.floor((t0 + beat * 0.5) * SR);
      for (const n of [ch[0] - 12, ...ch]) {
        const f = 261.63 * Math.pow(2, (p.root + n + cents / 100) / 12);
        for (let i = 0; i < 0.45 * SR && start + i < out.length; i++) {
          let v = 0;
          for (let h = 1; h <= 5; h++) v += Math.sin((2 * Math.PI * f * h * i) / SR) / h;
          out[start + i] += 0.08 * Math.min(1, i / 400) * Math.exp((-3 * i) / SR) * v;
        }
      }
    }
    t0 += p.sec;
  }
  return out;
}

// 음원을 읽는다. cents를 주면 그만큼 음높이를 옮겨 읽는다(빠르기도 함께 변한다).
function decode(file, cents = 0) {
  const filter = cents ? ['-af', `aresample=${SR},asetrate=${SR * Math.pow(2, cents / 1200)},aresample=${SR}`] : [];
  const r = spawnSync('ffmpeg', ['-v', 'error', '-i', file, ...filter, '-ac', '1', '-ar', String(SR), '-f', 'f32le', '-'], { maxBuffer: 2 ** 31 - 1 });
  if (r.error || r.status !== 0) throw new Error('읽지 못했습니다: ' + (r.error || r.stderr));
  return new Float32Array(r.stdout.buffer, r.stdout.byteOffset, Math.floor(r.stdout.length / 4)).slice();
}

let failed = 0;
function report(label, problems, info) {
  if (problems.length) failed++;
  console.log(`${problems.length ? '실패' : '통과'}  ${label}  ${info}${problems.length ? '\n      → ' + problems.join(', ') : ''}`);
}

// want: { key: 허용하는 키들, regions: [[초, 키], ...], cents }
function check(label, r, want) {
  if (!r) { report(label, ['결과 없음'], ''); return; }
  const problems = [];
  if (!want.key.includes(nameOf(r))) problems.push(`키가 ${want.key.join(' 또는 ')}여야 함`);
  if (want.regions) {
    const same = r.regions.length === want.regions.length
      && want.regions.every(([t, k], i) => nameOf(r.regions[i]) === k && Math.abs(r.regions[i].t - t) <= 6);
    if (!same) problems.push('전조가 ' + want.regions.map(([t, k]) => `${mmss(t)} ${k}`).join(' → ') + '여야 함(±6초)');
  }
  if (want.cents !== undefined) {
    const got = r.tuning ? r.tuning.measured : null;
    const gap = got === null ? 100 : Math.abs(got - want.cents);
    if (Math.min(gap, 100 - gap) > 4 || got === null) problems.push(`튜닝이 ${want.cents}센트여야 함(±4)`);
  }
  report(label, problems, `${nameOf(r)} ${Math.round(r.strength * 100)}% · 튜닝 ${r.tuning ? r.tuning.measured : '-'}센트 · ${r.regions.map((g) => `${mmss(g.t)} ${nameOf(g)}`).join(' → ')}`);
}

function synthetic() {
  const run = (label, parts, cents, want) => check(label, engine.keyOf(synth(parts, cents), SR), want);
  run('C 60초 → Db 60초', [{ root: 0, sec: 60 }, { root: 1, sec: 60 }], 0, { key: ['C', 'Db'], regions: [[0, 'C'], [60, 'Db']] });
  run('C 40초 → D 40초', [{ root: 0, sec: 40 }, { root: 2, sec: 40 }], 0, { key: ['C', 'D'], regions: [[0, 'C'], [40, 'D']] });
  run('E 60초 → F 30초', [{ root: 4, sec: 60 }, { root: 5, sec: 30 }], 0, { key: ['E'], regions: [[0, 'E'], [60, 'F']] });
  run('G → A → G', [{ root: 7, sec: 50 }, { root: 9, sec: 40 }, { root: 7, sec: 50 }], 0, { key: ['G'], regions: [[0, 'G'], [50, 'A'], [90, 'G']] });
  run('A단조 90초', [{ root: 9, minor: true, sec: 90 }], 0, { key: ['Am'], regions: [[0, 'Am']] });
  for (const c of [0, 15, 30, 45, -30, -45]) run(`G장조 ${c}센트`, [{ root: 7, sec: 40 }], c, { key: ['G'], regions: [[0, 'G']], cents: c });
  run('C → D, +35센트', [{ root: 0, sec: 40 }, { root: 2, sec: 40 }], 35, { key: ['C', 'D'], regions: [[0, 'C'], [40, 'D']], cents: 35 });

  report('무음 30초는 결과 없음', engine.keyOf(new Float32Array(SR * 30), SR) === null ? [] : ['결과가 나옴'], '');
  report('2초는 결과 없음', engine.keyOf(synth([{ root: 0, sec: 2 }]), SR) === null ? [] : ['결과가 나옴'], '');
  const tr = engine.transposition(synth([{ root: 0, sec: 12 }]), synth([{ root: 3, sec: 12 }]), SR);
  report('같은 곡 비교 +3반음', tr.shift === 3 ? [] : ['3이어야 함'], String(tr.shift));
}

function longSong() {
  // 10분을 넘으면 앞부분을 버린다. 그 뒤에도 전조 시각이 곡 시작 기준으로 맞아야 한다.
  const long = synth([{ root: 0, sec: 420 }, { root: 2, sec: 300 }], 30);
  const song = new engine.Song(SR);
  for (let pos = 0, i = 0; pos < long.length; pos += SR * 5, i++) {
    song.feed(long.subarray(pos, Math.min(long.length, pos + SR * 5)));
    if (i % 12 === 11) song.result();
  }
  check('12분 실시간, 7분에 C → D', song.result(), { key: ['C', 'D'], regions: [[120, 'C'], [420, 'D']], cents: 30 });
  const n = song.chromaFrames.length;
  report('프레임 배열 길이 일치', n === song.bassFrames.length && n === song.levels.length ? [] : ['길이가 서로 다름'], String(n));
}

function realFiles(run) {
  const dir = path.join(ROOT, 'samples', 'regression');
  const file = (f) => path.join(dir, f);
  if (!['song1.wav', 'song_mod.wav', 'song_mod2.wav'].every((f) => fs.existsSync(file(f)))) {
    report('실제 곡 시험', [`${dir} 에 음원이 없습니다 (HANDOFF.md 참고)`], '');
    return;
  }
  run((label, f, cents, want) => check(label, engine.keyOf(decode(file(f), cents), SR), want));
}

// mp3-worker.js를 브라우저 워커처럼 실행해 소리를 바꿔 보고, 만들어진 mp3의 길이와 음높이를 잰다.
function mp3() {
  const vm = require('vm');
  const convert = (pcm, sampleRate, kbps) => {
    let last = null;
    const box = vm.createContext({ postMessage: (m) => { last = m; } });
    box.importScripts = (f) => vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), box);
    box.importScripts('mp3-worker.js');
    const send = (data) => { last = null; box.onmessage({ data }); return last; };
    send({ type: 'start', channels: pcm.length, sampleRate, kbps });
    for (let i = 0; i < pcm[0].length; i += sampleRate * 5) send({ type: 'data', channels: pcm.map((x) => x.slice(i, i + sampleRate * 5)) });
    return Buffer.concat(send({ type: 'end' }).parts.map((x) => Buffer.from(x)));
  };
  // MPEG-1 Layer III 프레임을 처음부터 끝까지 따라가며 센다. 중간에 깨진 곳이 있으면 null.
  const frames = (b) => {
    const rates = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320], hz = [44100, 48000, 32000];
    let n = 0, pos = 0, mono = null;
    while (pos + 4 <= b.length) {
      if (b[pos] !== 0xff || (b[pos + 1] & 0xfe) !== 0xfa) return null;
      mono = b[pos + 3] >> 6 === 3;
      pos += Math.floor((144000 * rates[b[pos + 2] >> 4]) / hz[(b[pos + 2] >> 2) & 3]) + ((b[pos + 2] >> 1) & 1);
      n++;
    }
    return pos === b.length ? { n, mono } : null;
  };
  const sine = (f, sec) => Float32Array.from({ length: SR * sec }, (_, i) => 0.5 * Math.sin((2 * Math.PI * f * i) / SR));
  const power = (x, f) => { // 한 주파수가 전체 소리에서 차지하는 비율
    let re = 0, im = 0, all = 0;
    for (let i = 0; i < SR; i++) { const v = x[SR + i], w = (2 * Math.PI * f * i) / SR; re += v * Math.cos(w); im += v * Math.sin(w); all += v * v; }
    return (2 * (re * re + im * im)) / SR / all;
  };
  const hasFfmpeg = !spawnSync('ffmpeg', ['-version']).error;
  for (const [label, pcm, kbps] of [['스테레오', [sine(440, 12), sine(660, 12)], 192], ['모노', [sine(440, 12)], 128]]) {
    const out = convert(pcm, SR, kbps), f = frames(out), problems = [];
    const sec = f ? (f.n * 1152) / SR : 0;
    if (!f) problems.push('mp3 프레임이 깨짐');
    else {
      if (Math.abs(sec - 12) > 0.1) problems.push('길이가 12초여야 함');
      if (f.mono !== (pcm.length === 1)) problems.push('채널 수가 다름');
    }
    if (hasFfmpeg) {
      const r = spawnSync('ffmpeg', ['-v', 'error', '-i', '-', '-f', 'f32le', '-'], { input: out, maxBuffer: 2 ** 28 });
      if (r.status !== 0 || r.stderr.length) problems.push('ffmpeg가 읽지 못함: ' + r.stderr);
      else {
        const all = new Float32Array(new Uint8Array(r.stdout).buffer);
        pcm.forEach((_, c) => {
          const p = power(all.filter((_, i) => i % pcm.length === c), [440, 660][c]);
          if (!(p > 0.99)) problems.push(`채널 ${c + 1}의 음이 다름 (${p.toFixed(3)})`);
        });
      }
    }
    report(`mp3 ${label} 12초`, problems, `${sec.toFixed(2)}초 · ${out.length}바이트${hasFfmpeg ? '' : ' · ffmpeg가 없어 음높이는 확인하지 않음'}`);
  }
}

// 노래 연습: 반주가 섞인 합성 노래를 원곡으로 삼아, 잘 부른 것과 일부러 틀리게 부른 것을 견준다.
function singing() {
  const M = require(path.join(ROOT, 'melody.js')), S = require('./singer.js');
  for (const [seed, lo, oct, db] of [[1, 57, 0, 2], [2, 50, 0, 2], [3, 62, -12, 4]]) {
    const t = S.tune(seed, { lo }), P = 60 / t.bpm, r = S.rng(seed * 5 + 11), LAG = 0.18; // LAG: 이어폰과 마이크의 지연 흉내
    const g = M.guide(S.mix(S.sing(t.notes, t.sec, seed), S.band(t, seed), db), null, S.SR);
    const well = t.notes.map((q) => ({ t: q.t + LAG + (r() - 0.5) * 0.04, d: q.d, midi: q.midi + oct + (r() - 0.5) * 0.2 }));
    // 앞의 lead초는 부르지 않고, 녹음이 원곡의 start초에 시작한 것으로 본다
    const run = (notes, start = 0, from = 0, to = t.sec) => {
      const x = S.sing(notes.filter((q) => q.t > start).map((q) => ({ ...q, t: q.t - start })), to - start + 0.6, seed + 9).map((v) => v * 0.4 + (r() - 0.5) * 0.002);
      return M.compare(g.cand, M.voice(x, S.SR).midi, start, from, to);
    };
    const name = `노래 ${seed} (낮은음 ${lo}, 반주 -${db}dB)`, c = run(well), s = M.score(c), hard = M.score(c, { pitch: 'hard', time: 'hard' });
    let bad = [];
    if (s.pitch < 92 || s.time < 95) bad.push('잘 부른 노래는 음정 92, 박자 95점 이상이어야 함');
    if (hard.total > s.total) bad.push('엄격이 보통보다 후함');
    if (Math.abs(c.lag - LAG) > 0.04) bad.push('지연은 0.18초여야 함');
    if (c.oct !== oct) bad.push('옥타브가 다름');
    report(`${name} 잘 부름`, bad, `음정 ${s.pitch} 박자 ${s.time} · 엄격 ${hard.pitch}/${hard.time} · 지연 ${c.lag.toFixed(2)}초 · 옥타브 ${c.oct}`);

    // 기기가 지연을 0.5초로 너무 크게 알려 줘서 녹음이 그만큼 앞으로 당겨진 경우. 첫 음이 곡의 맨 앞에 있어도 점수가 나와야 한다
    const early = M.guide(S.mix(S.sing(t.notes.map((q) => ({ ...q, t: q.t - 0.95 })), t.sec, seed), S.band(t, seed), 20), null, S.SR);
    const e = M.score(M.compare(early.cand, M.voice(S.sing(t.notes.map((q) => ({ ...q, t: q.t + 1.05, midi: q.midi + oct })), t.sec + 2, seed + 9), S.SR).midi, -2.5, 0, t.sec));
    report(`${name} 지연을 크게 잡음`, e.pitch >= 85 && e.time >= 90 ? [] : ['음정 85, 박자 90점 이상이어야 함'], `음정 ${e.pitch} 박자 ${e.time}`);

    // 둘째 소절은 0.35초 늦게, 넷째 소절은 80센트 낮게
    const inBar = (q, k) => q.t - LAG > 0.9 + 8 * k * P && q.t - LAG < 0.9 + 8 * (k + 1) * P;
    const f = M.score(run(well.map((q) => ({ ...q, t: q.t + (inBar(q, 1) ? 0.35 : 0), midi: q.midi - (inBar(q, 3) ? 0.8 : 0) }))));
    const bar = (k) => f.phrases.filter((p) => p.from > 0.7 + 8 * k * P && p.to < 1.3 + 8 * (k + 1) * P), low = (l, key) => Math.min(100, ...l.map((p) => p[key] ?? 100));
    bad = [];
    if (!(low(bar(1), 'time') < 40 && bar(1).some((p) => Math.abs(p.late - 0.35) < 0.08))) bad.push('늦은 소절을 못 찾음');
    if (!(low(bar(3), 'pitch') < 60)) bad.push('낮게 부른 소절을 못 찾음');
    if (low(bar(0), 'total') < 85 || low(bar(2), 'total') < 85) bad.push('잘 부른 소절을 틀렸다고 함');
    if (f.total > s.total - 10) bad.push('총점이 내려가지 않음');
    report(`${name} 틀리게 부름`, bad, f.phrases.map((p) => `${p.from.toFixed(0)}초 ${p.pitch}/${p.time}`).join(' · '));

    const a = 1 + 16 * P - 0.2, b = 1 + 24 * P - 0.3, part = M.score(run(well, a - 2, a, b)), other = M.score(run(S.tune(seed + 60, { lo: lo + 1 }).notes));
    report(`${name} 구간만, 다른 노래`, [...(part.total >= 88 ? [] : ['구간 점수가 88점 이상이어야 함']), ...(other.total < 35 ? [] : ['다른 노래는 35점 아래여야 함'])], `구간 ${part.total}점 · 다른 노래 ${other.total}점`);
  }
  // 녹음 워클릿이 알려 주는 첫 소리의 시각. 브라우저가 처음 한 번은 묵은 currentFrame(여기서는 528)을 줘도 맞아야 한다
  const sent = [], scope = { currentFrame: 528, AudioWorkletProcessor: class { constructor() { this.port = { postMessage: (x) => sent.push(x) }; } }, registerProcessor: (_, C) => { scope.Recorder = C; } };
  require('vm').runInNewContext(require('fs').readFileSync(path.join(ROOT, 'recorder-worklet.js'), 'utf8'), scope);
  const rec = new scope.Recorder({ processorOptions: { size: 2048, stamp: true } });
  for (let k = 0; k < 40; k++) { if (k) scope.currentFrame = 48000 + k * 128; rec.process([[new Float32Array(128)]]); }
  report('녹음 첫 소리의 시각', sent[0].first === 48000 && sent.length === 3 ? [] : ['48000번째여야 함'], `${sent[0].first}번째 · 묶음 ${sent.length - 1}개`);
  const quiet = M.voice(new Float32Array(S.SR * 5), S.SR).midi;
  report('무음에서는 목소리를 찾지 않음', quiet.some((v) => v === v) ? ['소리를 찾음'] : [], '');
}

// MR 만들기의 앞뒤 계산: 가짜 모델을 끼워, 소리가 그대로 돌아오는지와 채널·이음매·크기를 본다. 진짜 모델은 브라우저에서만 돈다.
async function mr() {
  const C = require(path.join(ROOT, 'mr-core.js')), db = (e, g) => 10 * Math.log10(e / g + 1e-12);
  const far = (x, y) => { let e = 0, g = 0; for (let i = 0; i < x.length; i++) { e += (x[i] - y[i]) ** 2; g += x[i] ** 2; } return db(e, g); };
  const near = (label, v, max) => report(label, v < max ? [] : [`오차가 ${max}dB보다 작아야 합니다`], `오차 ${v.toFixed(0)}dB`);

  let seed = 7;
  const rand = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 - 0.5; };
  const re = Float64Array.from({ length: C.N }, rand), im = Float64Array.from({ length: C.N }, rand), a = re.slice(), b = im.slice();
  C.fft(a, b);
  let worst = 0;
  for (const k of [0, 1, 7, 2047, 2048, 3072, 4097, 6143]) {
    let r = 0, i = 0;
    for (let n = 0; n < C.N; n++) { const p = (-2 * Math.PI * ((k * n) % C.N)) / C.N; r += re[n] * Math.cos(p) - im[n] * Math.sin(p); i += re[n] * Math.sin(p) + im[n] * Math.cos(p); }
    worst = Math.max(worst, Math.hypot(r - a[k], i - b[k]));
  }
  report('FFT가 정의와 같음', worst < 1e-9 ? [] : ['계산이 다릅니다'], worst.toExponential(1));

  // 실제 곡처럼 조용히 시작하고 끝난다. 갑자기 끊으면 모델이 받지 않는 맨 아래 주파수가 섞여 끝에서만 오차가 커진다
  const tone = (n, f, amp) => Float32Array.from({ length: n }, (_, i) => Math.min(1, i / 441, (n - 1 - i) / 441) * amp * (Math.sin((2 * Math.PI * f * i) / SR) + 0.4 * Math.sin((2 * Math.PI * f * 3.1 * i) / SR + 1)));
  const same = async (spec) => spec.map((v) => v / C.GAIN); // 받은 것을 모두 반주라고 하는 모델
  // 토막 하나로 끝나는 짧은 곡, 두 토막이 막 되는 곡, 여러 토막짜리 곡
  for (const n of [SR * 5, C.CHUNK - C.N, C.CHUNK - C.N + 1, SR * 16]) {
    const L = tone(n, 220, 0.4), R = tone(n, 523, 0.3), steps = [], { back, voice } = await C.split([L.slice(), R.slice()], same, (k, of) => steps.push(`${k}/${of}`));
    const label = `${(n / SR).toFixed(2)}초 스테레오 그대로 돌아옴`, v = Math.max(far(L, back[0]), far(R, back[1])), left = Math.max(...voice.map((x) => db(x.reduce((z, y) => z + y * y, 0), n * 0.08)));
    report(label, [v < -70 ? '' : '반주가 달라졌습니다', left < -70 ? '' : '목소리 쪽에 소리가 남았습니다', steps.length === C.chunks(n) && steps.at(-1) === `${steps.length}/${steps.length}` ? '' : '토막 수가 다릅니다'].filter(Boolean), `반주 ${v.toFixed(0)}dB · 목소리 ${left.toFixed(0)}dB · 토막 ${steps.length}`);
  }
  const n = SR * 8, L = tone(n, 330, 0.4), R = tone(n, 440, 0.4);
  const mono = await C.split([L.slice()], same);
  near('모노', far(L, mono.back[0]), -70);
  // 오른쪽 그림만 지우는 모델: 왼쪽은 반주에, 오른쪽은 목소리에 남아야 한다
  const half = await C.split([L.slice(), R.slice()], async (spec) => { const y = await same(spec); y.fill(0, y.length / 2); return y; });
  near('좌우가 섞이지 않음', Math.max(far(L, half.back[0]), far(R, half.voice[1])), -70);
  // 목소리가 원곡보다 6dB 작으면 노래이고 26dB 작으면 찌꺼기다. 노래가 2초뿐이면 노래로 보지 않고, 4초면 나머지가 조용해도 노래로 본다
  const parts = (gain, sec = 8) => { const v = L.map((x, i) => (i < sec * SR ? x * gain : 0)); return C.hasVoice([v], [L.map((x, i) => x - v[i])]); };
  const heard = [parts(0.5), parts(0.05), parts(0.5, 2), parts(0.5, 4)];
  report('노래가 있는지 가려냄', heard.join() === 'true,false,false,true' ? [] : ['-6dB, -26dB, 2초, 4초가 차례로 있음, 없음, 없음, 있음이어야 합니다'], heard.map((v) => (v ? '있음' : '없음')).join(' · '));
  // 3초에만 1을 넘는 소리: 그 둘레만 줄고 나머지는 그대로여야 한다. 양쪽에 같은 배율이 걸려야 소리의 자리가 흔들리지 않는다
  const burst = L.map((v, i) => v * (Math.abs(i - 3 * SR) < 300 ? 3 : 1)), pair = [burst.slice(), L.slice()], a0 = 3 * SR - 1200, b0 = 3 * SR + 1200;
  C.tame(pair);
  const most = (x) => x.reduce((z, v) => Math.max(z, Math.abs(v)), 0), top = most(pair[0]), kept = [0, 1].every((c) => [[0, a0], [b0, n]].every(([p, q]) => pair[c].subarray(p, q).every((v, i) => v === [burst, L][c][p + i])));
  let tilt = 0;
  for (let i = a0; i < b0; i++) if (Math.abs(burst[i]) > 0.01 && Math.abs(L[i]) > 0.01) tilt = Math.max(tilt, Math.abs(pair[0][i] / burst[i] - pair[1][i] / L[i]));
  report('넘치는 순간만 줄임', [top <= 1.00001 && top > 0.9 ? '' : '최대값이 1이어야 합니다', kept ? '' : '넘치지 않은 곳이 달라졌습니다', tilt < 1e-4 ? '' : '좌우 배율이 다릅니다'].filter(Boolean), `최대 ${most(burst).toFixed(2)} → ${top.toFixed(3)}`);
}

const PARTS = {
  singing,
  mr,
  mp3,
  synth: synthetic,
  long: longSong,
  song: () => realFiles((run) => {
    run('실제 곡 (B장조)', 'song1.wav', 0, { key: ['B'], regions: [[0, 'B']], cents: 0 });
    run('실제 곡, 끝부분 반음 올림', 'song_mod.wav', 0, { key: ['B'], regions: [[0, 'B'], [200, 'C']] });
    run('실제 곡, 끝부분 온음 올림', 'song_mod2.wav', 0, { key: ['B'], regions: [[0, 'B'], [225, 'Db']] });
  }),
  tuning: () => realFiles((run) => {
    for (const c of [-35, -20, 20, 35]) run(`실제 곡 ${c}센트`, 'song1.wav', c, { key: ['B'], regions: [[0, 'B']], cents: c });
  }),
};

// 묶음 하나를 별도 프로세스로 돌리고, 끝나면 그 출력을 한꺼번에 보여 준다.
const runPart = (name) => new Promise((resolve) => {
  const child = spawn(process.execPath, [__filename, '--part=' + name]);
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  child.on('close', (code) => { console.log(`── ${name}\n${out.trimEnd()}`); resolve(code === 0); });
});

async function main() {
  if (part) {
    if (!PARTS[part]) { console.error('없는 묶음입니다. 가능한 값: ' + Object.keys(PARTS).join(', ')); process.exitCode = 1; return; }
    const { EssentiaWASM, Essentia } = require(path.join(ROOT, 'node_modules/essentia.js'));
    engine = require(path.join(ROOT, 'engine.js'))(new Essentia(EssentiaWASM));
    await PARTS[part]();
    process.exitCode = failed ? 1 : 0;
    return;
  }
  const names = process.argv.includes('--real') ? Object.keys(PARTS) : ['mp3', 'mr', 'singing', 'synth', 'long'];
  const ok = await Promise.all(names.map(runPart));
  const bad = names.filter((_, i) => !ok[i]);
  console.log(bad.length ? `\n실패한 묶음: ${bad.join(', ')}` : '\n모두 통과');
  process.exitCode = bad.length ? 1 : 0;
}
main();
