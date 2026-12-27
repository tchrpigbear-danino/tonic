// 노래 연습 시험에 쓰는 합성음: 사람 목소리와 비슷한 소리(성대 펄스 + 포먼트 + 비브라토)와 반주
const SR = 22050;
const rng = (s) => () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
const hz = (m) => 440 * Math.pow(2, (m - 69) / 12);
const rms = (x) => Math.sqrt(x.reduce((a, v) => a + v * v, 0) / x.length);

// 장조 가락. 8박마다 끝의 한 박을 쉰다. lo: 가장 낮은 음, 1초부터 시작
function tune(seed, { lo = 57, bpm = 90, beats = 32 } = {}) {
  const r = rng(seed * 7919 + 3), scale = [0, 2, 4, 5, 7, 9, 11, 12, 14, 16], P = 60 / bpm, notes = [];
  let k = 4, b = 0;
  while (b < beats) {
    const d = [0.5, 0.5, 1, 1, 1.5, 2][Math.floor(r() * 6)], left = 8 - (b % 8), last = (b % 8) + d > 7, len = last ? Math.max(0.3, left - 1) : d;
    notes.push({ t: 1 + b * P, d: len * P * 0.95, midi: lo + scale[k] });
    b += last ? left : d;
    let step = 0; // 같은 음이 이어지면 한 음으로 묶이므로 시험에서는 늘 옮긴다
    while (!step || k + step < 0 || k + step > 9) step = [-2, -1, 1, 2][Math.floor(r() * 4)];
    k += step;
  }
  return { notes, bpm, lo, sec: 2 + beats * P };
}
function sing(notes, sec, seed = 1) {
  const r = rng(seed * 31 + 7), n = Math.floor(sec * SR), src = new Float32Array(n), x = new Float32Array(n);
  let ph = 0, last = null;
  for (const q of notes) {
    const a = Math.floor(q.t * SR), b = Math.min(n, Math.floor((q.t + q.d) * SR)), from = last && Math.abs(q.t - last.end) < 0.12 ? last.midi : q.midi - 0.8;
    for (let i = a; i < b; i++) {
      const s = (i - a) / SR, m = q.midi + (from - q.midi) * Math.exp(-s / 0.025) + (s > 0.25 ? 0.35 * Math.min(1, (s - 0.25) / 0.2) * Math.sin(2 * Math.PI * 5.6 * s) : 0);
      ph = (ph + hz(m) / SR) % 1;
      src[i] += Math.min(1, s / 0.03) * Math.min(1, (b - i) / SR / 0.04) * ((1 - 2 * ph) * 0.5 + (r() - 0.5) * 0.03);
    }
    last = { midi: q.midi, end: q.t + q.d };
  }
  for (const [f, w, g] of [[650, 90, 1], [1100, 110, 0.6], [2700, 170, 0.35], [3400, 250, 0.2]]) {
    const R = Math.exp((-Math.PI * w) / SR), c = 2 * R * Math.cos((2 * Math.PI * f) / SR);
    let y1 = 0, y2 = 0;
    for (let i = 0; i < n; i++) { const y = (1 - R) * src[i] * 4 + c * y1 - R * R * y2; y2 = y1; y1 = y; x[i] += g * y; }
  }
  return x;
}
// 화음, 베이스, 드럼, 분산 화음
function band(t, seed = 1) {
  const n = Math.floor(t.sec * SR), x = new Float32Array(n), r = rng(seed * 77 + 9), P = 60 / t.bpm, chords = [[0, 4, 7], [9, 12, 16], [5, 9, 12], [7, 11, 14]];
  const hit = (at, m, v, dec, H) => { const a = Math.floor(at * SR), f = hz(m); for (let h = 1; h <= H && f * h < SR / 2; h++) for (let i = 0; i < SR * dec * 2 && a + i < n; i++) x[a + i] += v * Math.pow(h, -1.2) * Math.min(1, i / 60) * Math.exp((-i / SR / dec) * (1 + 0.2 * h)) * Math.sin((2 * Math.PI * f * h * i) / SR + h); };
  for (let b = 0; 1 + b * P < t.sec - 1; b++) {
    const c = chords[(b >> 2) % 4], a = Math.floor((1 + b * P) * SR);
    if (b % 2 === 0) for (const q of c) hit(1 + b * P, t.lo + q, 0.12, 0.9, 8);
    hit(1 + b * P, t.lo - 24 + c[0], 0.3, 0.4, 5);
    for (const e of [0, 0.5]) hit(1 + (b + e) * P, t.lo + 12 + c[Math.floor(r() * 3)], 0.09, 0.35, 8);
    for (let i = 0; i < SR * 0.12 && a + i < n; i++) x[a + i] += b % 2 ? (r() - 0.5) * 0.7 * Math.exp((-i / SR) * 30) : 0.8 * Math.sin((2 * Math.PI * (50 + 80 * Math.exp((-i / SR) * 40)) * i) / SR) * Math.exp((-i / SR) * 25);
  }
  return x;
}
// 노래에 반주를 db만큼 작게 섞는다
function mix(voice, back, db) { const g = (rms(voice) / rms(back)) * Math.pow(10, -db / 20); return voice.map((v, i) => v + g * back[i]); }
module.exports = { SR, rng, tune, sing, band, mix };
