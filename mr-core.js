// MR 만들기의 앞뒤 계산: 소리 → 주파수 그림(모델이 받는 꼴) → 소리. 모델을 돌리는 일은 mr-worker.js가 한다.
// 워커(브라우저)와 Node 시험이 같은 코드를 쓴다. 외부 라이브러리는 쓰지 않는다.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MrCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  // UVR-MDX-NET-Inst_HQ_3에 맞춘 값이다. 모델을 바꾸면 함께 바꾼다. 소리는 44.1kHz여야 한다
  const N = 6144, HOP = 1024, FRAMES = 256, BINS = 3072, SHAPE = [1, 4, BINS, FRAMES];
  const GAIN = 1.0224; // 모델은 반주를 이만큼 작게 내놓는다
  const CHUNK = HOP * (FRAMES - 1), STEP = Math.round(CHUNK * 0.94), FADE = CHUNK - STEP; // 5.9초씩, 6%를 겹쳐 가며 나눈다

  // ───────── 6144 = 3 × 2048 짜리 FFT ─────────

  const M = N / 3, BITS = Math.log2(M), TAU = 2 * Math.PI, table = (n, f) => Float64Array.from({ length: n }, (_, i) => f(i));
  const cosM = table(M / 2, (i) => Math.cos((TAU * i) / M)), sinM = table(M / 2, (i) => -Math.sin((TAU * i) / M));
  const cos1 = table(M, (k) => Math.cos((TAU * k) / N)), sin1 = table(M, (k) => -Math.sin((TAU * k) / N));
  const cos2 = table(M, (k) => Math.cos((2 * TAU * k) / N)), sin2 = table(M, (k) => -Math.sin((2 * TAU * k) / N));
  const turn = Math.sqrt(3) / 2, thirds = [0, 1, 2].map(() => [new Float64Array(M), new Float64Array(M)]);
  const flip = new Uint16Array(M);
  for (let i = 0; i < M; i++) flip[i] = (flip[i >> 1] >> 1) | ((i & 1) << (BITS - 1));

  function radix2(re, im) {
    for (let size = 2; size <= M; size <<= 1) {
      const half = size >> 1, jump = M / size;
      for (let i = 0; i < M; i += size) {
        for (let a = i, b = i + half, k = 0; a < i + half; a++, b++, k += jump) {
          const r = re[b] * cosM[k] - im[b] * sinM[k], q = re[b] * sinM[k] + im[b] * cosM[k];
          re[b] = re[a] - r; im[b] = im[a] - q; re[a] += r; im[a] += q;
        }
      }
    }
  }
  function fft(re, im) {
    for (let i = 0, p = 0; i < M; i++) for (const [a, b] of thirds) { a[flip[i]] = re[p]; b[flip[i]] = im[p]; p++; }
    for (const [a, b] of thirds) radix2(a, b);
    const [[ar, ai], [br, bi], [cr, ci]] = thirds;
    for (let k = 0; k < M; k++) {
      const r1 = br[k] * cos1[k] - bi[k] * sin1[k], i1 = br[k] * sin1[k] + bi[k] * cos1[k], r2 = cr[k] * cos2[k] - ci[k] * sin2[k], i2 = cr[k] * sin2[k] + ci[k] * cos2[k];
      const sr = r1 + r2, si = i1 + i2, dr = (r1 - r2) * turn, di = (i1 - i2) * turn, r = ar[k] - sr / 2, i = ai[k] - si / 2;
      re[k] = ar[k] + sr; im[k] = ai[k] + si;
      re[k + M] = r + di; im[k + M] = i - dr;
      re[k + 2 * M] = r - di; im[k + 2 * M] = i + dr;
    }
  }

  // ───────── 소리 ↔ 주파수 그림 ─────────

  const win = table(N, (n) => 0.5 - 0.5 * Math.cos((TAU * n) / N)), re = new Float64Array(N), im = new Float64Array(N), PLANE = BINS * FRAMES;
  const weight = new Float64Array(CHUNK + N);
  for (let t = 0; t < FRAMES; t++) for (let n = 0; n < N; n++) weight[t * HOP + n] += win[n] * win[n];

  // 두 쪽 소리를 FFT 한 번에 실어 [왼쪽 실수, 왼쪽 허수, 오른쪽 실수, 오른쪽 허수]로 나눠 담는다. 토막의 양끝은 거울처럼 접어 채운다
  function stft(left, right, out) {
    for (let t = 0; t < FRAMES; t++) {
      for (let n = 0, i = t * HOP - N / 2; n < N; n++, i++) {
        const j = i < 0 ? -i : i >= CHUNK ? 2 * CHUNK - 2 - i : i;
        re[n] = left[j] * win[n]; im[n] = right[j] * win[n];
      }
      fft(re, im);
      for (let k = 0; k < BINS; k++) {
        const p = k * FRAMES + t, half = k < 3 ? 0 : 0.5, a = re[k], b = im[k], c = re[(N - k) % N], d = im[(N - k) % N]; // 맨 아래 세 칸(21Hz까지)은 모델이 배울 때처럼 비운다
        out[p] = (a + c) * half; out[PLANE + p] = (b - d) * half; out[2 * PLANE + p] = (b + d) * half; out[3 * PLANE + p] = (c - a) * half;
      }
    }
    return out;
  }
  function istft(spec, left, right) {
    const l = new Float64Array(CHUNK + N), r = new Float64Array(CHUNK + N);
    for (let t = 0; t < FRAMES; t++) {
      re[BINS] = im[BINS] = 0;
      for (let k = 0; k < BINS; k++) {
        const p = k * FRAMES + t, a = spec[p], b = spec[PLANE + p], c = spec[2 * PLANE + p], d = spec[3 * PLANE + p];
        re[k] = a - d; im[k] = -(b + c);
        if (k) { re[N - k] = a + d; im[N - k] = b - c; }
      }
      fft(re, im); // 켤레를 넣어 거꾸로 돌린다
      for (let n = 0, p = t * HOP; n < N; n++, p++) { l[p] += re[n] * win[n]; r[p] -= im[n] * win[n]; }
    }
    for (let i = 0; i < CHUNK; i++) { const w = weight[i + N / 2] * N; left[i] = l[i + N / 2] / w; right[i] = r[i + N / 2] / w; }
  }

  // ───────── 곡 전체를 토막 내어 나누기 ─────────

  const chunks = (length) => Math.max(1, Math.ceil((length + N - CHUNK) / STEP) + 1);

  // sound: 채널(1~2개)의 배열. run(그림): 모델을 한 번 돌려 반주의 그림을 돌려준다.
  // 돌려주는 것은 반주(back)와 목소리(voice). 목소리는 원곡에서 반주를 뺀 것이고, 메모리를 아끼려고 받은 sound에 덮어쓴다
  async function split(sound, run, onStep = () => {}) {
    const length = sound[0].length, count = chunks(length), back = sound.map(() => new Float32Array(length));
    const a = new Float32Array(CHUNK), b = new Float32Array(CHUNK), spec = new Float32Array(4 * PLANE);
    for (let k = 0; k < count; k++) {
      const at = k * STEP - N / 2, from = Math.max(0, -at), to = Math.min(CHUNK, length - at); // 토막의 양끝은 덜 정확해서 곡의 첫머리는 조금 안쪽에 둔다
      for (const [x, y] of [[a, sound[0]], [b, sound[1] || sound[0]]]) { x.fill(0); x.set(y.subarray(at + from, at + to), from); }
      istft(await run(stft(a, b, spec)), a, b);
      if (!sound[1]) for (let i = 0; i < CHUNK; i++) a[i] = (a[i] + b[i]) / 2;
      back.forEach((out, c) => {
        const x = c ? b : a;
        for (let i = from; i < to; i++) {
          const fade = k > 0 && i < FADE ? (i + 0.5) / FADE : k < count - 1 && i >= STEP ? (CHUNK - i - 0.5) / FADE : 1; // 겹친 곳은 서서히 바꿔 이음매를 없앤다
          out[at + i] += fade * GAIN * x[i];
        }
      });
      onStep(k + 1, count);
    }
    back.forEach((out, c) => { const x = sound[c]; for (let i = 0; i < length; i++) x[i] -= out[i]; });
    tame(back);
    return { back, voice: sound };
  }

  // 빼낸 소리에 정말 노래가 있는지. 실제 곡에서 0.5초씩 재면 노래하는 대목은 원곡보다 2~8dB, 간주에 남은 찌꺼기는 20~36dB 작았다.
  // 찌꺼기뿐인 곡(반주 음원)에서 엉뚱한 멜로디를 찾지 않게, 원곡의 큰 대목보다 20dB 넘게 작지 않은 곳이 3초는 있어야 한다
  function hasVoice(voice, back) {
    const W = 22050, sung = [], whole = [];
    for (let at = 0; at + W <= voice[0].length; at += W) {
      let v = 0, s = 0;
      voice.forEach((x, c) => { const y = back[c]; for (let i = at; i < at + W; i++) { v += x[i] * x[i]; s += (x[i] + y[i]) ** 2; } });
      sung.push(v); whole.push(s);
    }
    const loud = [...whole].sort((p, q) => p - q)[Math.floor(whole.length * 0.9)];
    return sung.filter((v) => v > loud * 0.01).length >= 6;
  }

  // 목소리가 빠지면 순간적으로 최대값(1)을 넘는 곳이 생긴다. 그 둘레 0.01~0.02초만 부드럽게 눌러, 나머지는 원곡의 크기 그대로 둔다
  function tame(sound) {
    const W = 441, length = sound[0].length, peak = new Float32Array(Math.ceil(length / W) + 2); // peak[k + 1]: k번째 토막의 최대값. 앞뒤에 빈 토막을 하나씩 둔다
    for (const x of sound) for (let i = 0; i < length; i++) { const k = Math.floor(i / W) + 1, v = Math.abs(x[i]); if (v > peak[k]) peak[k] = v; }
    const edge = (k) => 1 / Math.max(1, peak[k], peak[k + 1]); // k번째 토막이 시작하는 자리의 배율. 양옆 토막의 최대값에 모두 맞춘다
    for (let k = 0; k * W < length; k++) {
      const a = edge(k), b = edge(k + 1);
      if (a === 1 && b === 1) continue;
      for (const x of sound) for (let i = 0, p = k * W; i < W && p < length; i++, p++) x[p] *= a + ((b - a) * i) / W;
    }
  }

  return { SHAPE, GAIN, CHUNK, STEP, N, fft, stft, istft, chunks, split, tame, hasVoice };
});
