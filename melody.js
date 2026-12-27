// 노래 연습 계산: 원곡에서 보컬 멜로디 따라가기, 내 목소리의 음높이 재기, 둘을 견줘 음정과 박자 점수 내기.
// 워커(브라우저), 화면, Node 시험이 같은 코드를 쓴다. 외부 라이브러리는 쓰지 않는다.
// 멜로디 추적(배음 모으기 + 비터비)과 음 나누기는 같은 만든이의 daegum에서 가져와 노래 음역에 맞췄다.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Melody = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const HOP = 0.01; // 음높이를 재는 간격(초)
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const quantile = (arr, q) => { const a = Float64Array.from(arr).sort(); return a.length ? a[Math.min(a.length - 1, Math.floor(q * a.length))] : NaN; };
  const median = (arr) => quantile(arr, 0.5);

  // 저역 필터로 고음을 걸러 낸 뒤 M분의 1로 줄인다.
  function decimate(x, M) {
    if (M === 1) return x;
    const taps = 16 * M + 1, h = new Float32Array(taps), mid = (taps - 1) / 2, fc = 0.45 / M;
    let sum = 0;
    for (let i = 0; i < taps; i++) {
      const n = i - mid, s = n === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * n) / (Math.PI * n);
      h[i] = s * (0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (taps - 1)));
      sum += h[i];
    }
    const out = new Float32Array(Math.floor(x.length / M));
    for (let o = 0; o < out.length; o++) {
      let acc = 0;
      const b = o * M - mid, k1 = Math.min(taps, x.length - b);
      for (let k = Math.max(0, -b); k < k1; k++) acc += x[b + k] * h[k];
      out[o] = acc / sum;
    }
    return out;
  }

  // ───────── 원곡의 보컬 멜로디 ─────────

  const N = 2048, LO = 43, HI = 84, STEP = 0.1, BINS = Math.round((HI - LO) / STEP) + 1, CAND = 8, HARM = 8;
  const WIN = 0.08, DECAY = 0.72, GAMMA = 0.8; // 창 길이(초), 높은 배음을 덜 믿는 정도, 센 소리가 휩쓸지 않게 누르는 정도

  function fft(re, im, cos, sin, rev) {
    const n = re.length;
    for (let i = 0; i < n; i++) { const j = rev[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
    for (let size = 2; size <= n; size *= 2) {
      const half = size >> 1, step = n / size;
      for (let i = 0; i < n; i += size) for (let j = i, k = 0; j < i + half; j++, k += step) {
        const l = j + half, tr = re[l] * cos[k] + im[l] * sin[k], ti = im[l] * cos[k] - re[l] * sin[k];
        re[l] = re[j] - tr; im[l] = im[j] - ti; re[j] += tr; im[j] += ti;
      }
    }
  }

  // 순간마다 배음이 가장 잘 모이는 높이를 여덟 개까지 뽑아 둔다. right가 있으면(스테레오) 가운데에 놓인 소리를 더 믿는다.
  function candidates(left, right, sampleRate, onProgress, o = {}) {
    const M = Math.max(1, Math.floor(sampleRate / 20000)), rate = sampleRate / M;
    const L = decimate(left, M), R = right ? decimate(right, M) : null;
    const W = Math.round((o.win ?? WIN) * rate), n = Math.max(0, Math.floor(L.length / (rate * HOP))), DEC = o.decay ?? DECAY, GAM = o.gamma ?? GAMMA, SIDE = o.side ?? 2;
    const cos = new Float64Array(N / 2), sin = new Float64Array(N / 2), rev = new Uint32Array(N), win = new Float64Array(W);
    for (let i = 0; i < N / 2; i++) { cos[i] = Math.cos((2 * Math.PI * i) / N); sin[i] = Math.sin((2 * Math.PI * i) / N); }
    for (let i = 0, bits = Math.log2(N); i < N; i++) { let r = 0; for (let b = 0; b < bits; b++) if (i & (1 << b)) r |= 1 << (bits - 1 - b); rev[i] = r; }
    for (let i = 0; i < W; i++) win[i] = (0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / W)) / (W / 4);
    const re = new Float64Array(N), im = new Float64Array(N), mag = new Float64Array(N / 2 + 1), sal = new Float64Array(BINS);
    const midi = new Float32Array(n * CAND).fill(NaN), str = new Float32Array(n * CAND), db = new Float32Array(n * CAND), top = new Float32Array(n);
    const kLo = Math.floor((160 * N) / rate), kHi = Math.min(N / 2 - 2, Math.ceil((8000 * N) / rate));
    const pa = new Float64Array(400), pm = new Float64Array(400);
    for (let i = 0; i < n; i++) {
      if (onProgress && i % 400 === 0) onProgress(i / n);
      const a = Math.floor(i * HOP * rate) - (W >> 1);
      re.fill(0); im.fill(0);
      for (let k = 0; k < W; k++) { const v = L[a + k]; if (v) re[k] = v * win[k]; if (R) { const u = R[a + k]; if (u) im[k] = u * win[k]; } }
      fft(re, im, cos, sin, rev);
      let max = 0;
      for (let k = kLo - 1; k <= kHi + 1; k++) {
        let m;
        if (!R) m = Math.hypot(re[k], im[k]);
        else { // 한 번의 변환에 담은 왼쪽과 오른쪽을 가른 뒤, 두 쪽이 닮은 만큼만 남긴다
          const q = N - k, lr = (re[k] + re[q]) / 2, li = (im[k] - im[q]) / 2, rr = (im[k] + im[q]) / 2, ri = (re[q] - re[k]) / 2;
          const same = clamp((2 * (lr * rr + li * ri)) / (lr * lr + li * li + rr * rr + ri * ri + 1e-20), 0, 1);
          m = (Math.hypot(lr + rr, li + ri) / 2) * Math.pow(same, SIDE);
        }
        mag[k] = m;
        if (m > max) max = m;
      }
      if (max < 1e-5) continue;
      let c = 0;
      for (let k = kLo; k <= kHi && c < 400; k++) {
        const m = mag[k];
        if (m < max * 0.004 || m <= mag[k - 1] || m < mag[k + 1]) continue;
        const p = Math.log(mag[k - 1] + 1e-12), q = Math.log(m + 1e-12), r = Math.log(mag[k + 1] + 1e-12), off = (0.5 * (p - r)) / (p - 2 * q + r);
        pa[c] = Math.exp(q - 0.25 * (p - r) * off); pm[c] = 69 + 12 * Math.log2(((k + off) * rate) / N / 440); c++;
      }
      sal.fill(0);
      for (let k = 0; k < c; k++) {
        for (let h = 1, w = Math.pow(pa[k], GAM); h <= HARM; h++, w *= DEC) {
          const at = (pm[k] - 12 * Math.log2(h) - LO) / STEP;
          if (at < -4) break;
          if (at > BINS + 3) continue;
          for (let b = Math.max(0, Math.ceil(at - 4)); b <= Math.min(BINS - 1, Math.floor(at + 4)); b++) { const d = Math.cos(((b - at) * Math.PI) / 8.5); sal[b] += w * d * d; }
        }
      }
      const list = [];
      for (let b = 1; b < BINS - 1; b++) if (sal[b] > sal[b - 1] && sal[b] >= sal[b + 1]) list.push([sal[b], b]);
      list.sort((u, v) => v[0] - u[0]);
      top[i] = list.length ? list[0][0] : 0;
      for (let s = 0; s < Math.min(CAND, list.length); s++) { // 배음에서 정확한 높이를 다시 잰다
        const m0 = LO + list[s][1] * STEP;
        let sw = 0, sm = 0, en = 0;
        for (let k = 0; k < c; k++) {
          const h = Math.round(Math.pow(2, (pm[k] - m0) / 12));
          if (h < 1 || h > HARM) continue;
          const d = pm[k] - 12 * Math.log2(h) - m0;
          if (Math.abs(d) > 0.45) continue;
          const w = pa[k] * Math.exp(-6 * d * d);
          sw += w; sm += w * d; en += pa[k] * pa[k];
        }
        const at = i * CAND + s;
        midi[at] = m0 + (sw ? sm / sw : 0); str[at] = list[s][0]; db[at] = 10 * Math.log10(en + 1e-14);
      }
    }
    const lev = Float32Array.from(top).sort();
    return { n, midi, str, db, top, ref: (n && lev[Math.floor(n * 0.8)]) || 1 }; // ref: 멜로디가 또렷한 때의 배음 모임
  }

  const fold = (d) => d - 12 * Math.round(d / 12); // 옥타브를 무시한 높이 차이

  // 후보들 사이에서 가장 잘 이어지는 길을 고른다. → { hop, midi, sure } (멜로디가 없는 곳은 NaN)
  // around: 순간마다 멜로디가 있을 법한 높이. 거기서 멀리 떨어진 후보(베이스, 높은 악기)를 덜 믿는다.
  // hint: 그 순간 내가 부른 높이. 비슷하게 또렷한 후보가 여럿일 때 그쪽을 고르게 할 만큼만 살짝 민다.
  function walk(c, { around, hint, push = 0.16 } = {}) {
    const { n } = c, S = CAND + 1, back = new Uint8Array(n * S), NONE = 0.43, MIX = 0.4, GATE = 0.6;
    let prev = new Float64Array(S), cur = new Float64Array(S);
    for (let i = 0; i < n; i++) {
      for (let s = 0; s < S; s++) {
        const m = s < CAND ? c.midi[i * CAND + s] : NaN;
        if (s < CAND && Number.isNaN(m)) { cur[s] = Infinity; continue; }
        let emit = NONE;
        if (s < CAND) {
          const v = c.str[i * CAND + s];
          emit = 1 - MIX * (v / (c.top[i] || 1)) - (1 - MIX) * Math.min(1.2, v / c.ref);
          if (around && around[i] === around[i]) emit += 0.05 * Math.max(0, Math.abs(m - around[i]) - 6);
          if (hint && hint[i] === hint[i]) { const d = Math.abs(fold(m - hint[i])); if (d < 1) emit -= push * (1 - d * d); }
        }
        let best = Infinity, from = 0;
        for (let p = 0; p < S; p++) {
          if (i === 0) { best = 0; break; }
          if (prev[p] === Infinity) continue;
          let step;
          if (p === CAND || s === CAND) step = p === s ? 0 : GATE;
          else { const j = Math.abs(m - c.midi[(i - 1) * CAND + p]); step = j < 0.8 ? j * 0.25 : 0.75 + Math.min(0.5, j * 0.03) + (j > 11.4 ? 0.5 : 0); }
          if (prev[p] + step < best) { best = prev[p] + step; from = p; }
        }
        cur[s] = best + emit; back[i * S + s] = from;
      }
      [prev, cur] = [cur, prev];
    }
    const midi = new Float32Array(n).fill(NaN), sure = new Float32Array(n), db = new Float32Array(n).fill(-120);
    let s = 0;
    for (let k = 1; k < S; k++) if (prev[k] < prev[s]) s = k;
    for (let i = n - 1; i >= 0; i--) {
      const at = i * CAND + s;
      if (s < CAND) { midi[i] = c.midi[at]; db[i] = c.db[at]; sure[i] = Math.min(1, (c.str[at] / (c.top[i] || 1)) * Math.min(1, c.str[at] / c.ref)); }
      s = back[i * S + s];
    }
    const loud = db.filter((v) => v > -119).sort(), gate = loud.length ? loud[Math.floor(loud.length * 0.9)] - 14 : 0; // 멜로디보다 훨씬 작게 울린 곳은 반주를 따라간 것이다
    for (let i = 0; i < n; i++) if (db[i] < gate) { midi[i] = NaN; sure[i] = 0; }
    return { hop: HOP, midi, sure };
  }

  // 둘레 12초 동안 멜로디가 머문 높이. 한 번 따라간 길에서 구한다.
  function register(midi) {
    const n = midi.length, out = new Float32Array(n).fill(NaN), step = 100, half = 600;
    for (let a = 0; a < n; a += step) {
      const v = [];
      for (let i = Math.max(0, a - half); i < Math.min(n, a + half); i += 5) if (midi[i] === midi[i]) v.push(midi[i]);
      if (v.length > 20) out.fill(median(v), a, Math.min(n, a + step));
    }
    return out;
  }

  // 원곡 하나를 분석한다. 후보(cand)는 견줄 때 다시 쓰므로 함께 돌려준다.
  function guide(left, right, sampleRate, onProgress, o) {
    const cand = candidates(left, right, sampleRate, onProgress, o);
    cand.around = register(walk(cand).midi);
    const line = walk(cand, { around: cand.around });
    return { cand, midi: line.midi, sure: line.sure, hop: HOP };
  }

  // ───────── 내 목소리의 음높이 ─────────

  const F_MIN = 65, F_MAX = 1100, YCAND = 5, OCTAVE = 0.1;

  // 한 자리의 음높이 후보 (YIN). x[a..]에서 재고 d는 빌려 쓰는 자리다. → [[미디 음번호, 나쁨], ...] 좋은 것부터
  function yin(x, a, W, rate, tauMin, tauMax, d) {
    let run = 0;
    d[0] = 1;
    for (let tau = 1; tau <= tauMax; tau++) {
      let s = 0;
      for (let j = a, z = a + W; j < z; j++) { const q = x[j] - x[j + tau]; s += q * q; }
      run += s;
      d[tau] = run ? (s * tau) / run : 1;
    }
    const list = [];
    for (let tau = tauMin; tau < tauMax; tau++) {
      if (!(d[tau] < 0.5 && d[tau] <= d[tau - 1] && d[tau] < d[tau + 1])) continue;
      const p = d[tau - 1], q = d[tau], r = d[tau + 1], den = p - 2 * q + r, off = den > 0 ? (0.5 * (p - r)) / den : 0;
      list.push([69 + 12 * Math.log2(rate / (tau + off) / 440), q - 0.25 * (p - r) * off, tau]);
    }
    if (list.length) { const t0 = list[0][2]; for (const c of list) c[1] += OCTAVE * Math.log2(c[2] / t0); } // 한 옥타브 아래도 똑같이 잘 맞으므로 긴 주기를 조금 불리하게 본다
    return list.sort((u, v) => u[1] - v[1]).slice(0, YCAND);
  }
  const yinSize = (rate) => ({ W: Math.round(0.03 * rate), tauMax: Math.ceil(rate / F_MIN) + 2, tauMin: Math.max(2, Math.floor(rate / F_MAX)) });

  // 부르는 동안 화면에 보여 줄 지금 음높이. x: 최근 소리(60ms 이상). 소리가 없으면 NaN
  function hear(x, sampleRate) {
    const M = Math.max(1, Math.floor(sampleRate / 14000)), rate = sampleRate / M, y = decimate(x, M), { W, tauMax, tauMin } = yinSize(rate);
    const a = y.length - W - tauMax - 12; // 끝 몇 표본은 필터가 덜 찬 자리라 쓰지 않는다
    if (a < 0) return NaN;
    let e = 0;
    for (let i = a; i < y.length; i++) e += y[i] * y[i];
    if (Math.sqrt(e / (y.length - a)) < 0.004) return NaN;
    const c = yin(y, a, W, rate, tauMin, tauMax, new Float32Array(tauMax + 2))[0];
    return c && c[1] < 0.3 ? c[0] : NaN;
  }

  // 녹음 전체의 음높이 흐름
  function voice(samples, sampleRate, onProgress) {
    const M = Math.max(1, Math.floor(sampleRate / 14000)), rate = sampleRate / M, x = decimate(samples, M), { W, tauMax, tauMin } = yinSize(rate);
    const n = Math.max(0, Math.floor(x.length / (rate * HOP))), db = new Float32Array(n), cm = new Float32Array(n * YCAND).fill(NaN), cc = new Float32Array(n * YCAND), d = new Float32Array(tauMax + 2);
    for (let i = 0; i < n; i++) {
      if (onProgress && i % 400 === 0) onProgress(i / n);
      const c = Math.floor(i * HOP * rate), a = c - ((W + tauMax) >> 1);
      let e = 0, cnt = 0;
      for (let j = Math.max(0, c - (W >> 1)); j < Math.min(x.length, c + (W >> 1)); j++) { e += x[j] * x[j]; cnt++; }
      db[i] = 10 * Math.log10(e / Math.max(1, cnt) + 1e-12);
      if (a < 0 || a + W + tauMax + 1 >= x.length || db[i] < -65) continue;
      yin(x, a, W, rate, tauMin, tauMax, d).forEach((q, k) => { cm[i * YCAND + k] = q[0]; cc[i * YCAND + k] = q[1]; });
    }
    const sorted = Float32Array.from(db).sort(), peak = n ? sorted[Math.floor(n * 0.95)] : -120, floor = n ? sorted[Math.floor(n * 0.05)] : -120;
    const gate = Math.max(-60, peak - 32, Math.min(floor + 6, peak - 18)), S = YCAND + 1, back = new Uint8Array(n * S);
    let prev = new Float64Array(S), cur = new Float64Array(S);
    for (let i = 0; i < n; i++) {
      const quiet = db[i] < gate;
      for (let s = 0; s < S; s++) {
        const m = s < YCAND ? cm[i * YCAND + s] : NaN;
        if (s < YCAND && Number.isNaN(m)) { cur[s] = Infinity; continue; }
        const emit = s < YCAND ? cc[i * YCAND + s] + (quiet ? 0.6 : 0) : quiet ? 0.05 : 0.42;
        let best = Infinity, from = 0;
        for (let p = 0; p < S; p++) {
          if (i === 0) { best = 0; break; }
          if (prev[p] === Infinity) continue;
          let step;
          if (p === YCAND || s === YCAND) step = p === s ? 0 : 0.35;
          else { const j = Math.abs(m - cm[(i - 1) * YCAND + p]); step = Math.min(0.55, j * 0.05) + (j > 11 ? 0.6 : 0); }
          if (prev[p] + step < best) { best = prev[p] + step; from = p; }
        }
        cur[s] = best + emit; back[i * S + s] = from;
      }
      [prev, cur] = [cur, prev];
    }
    const midi = new Float32Array(n).fill(NaN);
    let s = 0;
    for (let k = 1; k < S; k++) if (prev[k] < prev[s]) s = k;
    for (let i = n - 1; i >= 0; i--) { if (s < YCAND) midi[i] = cm[i * YCAND + s]; s = back[i * S + s]; }
    return { hop: HOP, midi, peak };
  }

  // ───────── 음 나누기 ─────────

  const LV = 0.25, SWITCH = 8; // 음높이 단의 간격, 다른 음으로 넘어가는 값(크면 짧은 음을 놓치고 작으면 떠는 음을 쪼갠다)

  // 흔들리는 음높이 곡선을 계단으로 요약해 음의 목록을 만든다. → [{ t, d, pitch }]
  function notesOf(midi) {
    const n = midi.length, L = Math.round((HI + 2 - LO + 2) / LV) + 1, S = L + 1, base = LO - 2, back = new Uint16Array(n * S);
    let prev = new Float32Array(S), cur = new Float32Array(S);
    for (let i = 0; i < n; i++) {
      let b = 0;
      for (let s = 1; s < S; s++) if (prev[s] < prev[b]) b = s;
      const m = midi[i], on = m === m, jump = prev[b] + SWITCH, low = prev[b];
      for (let s = 0; s < S; s++) {
        const emit = s === L ? (on ? 1.1 : 0) : on ? Math.min(2.6, Math.abs(m - (base + s * LV))) : 0.7;
        if (prev[s] <= jump) { cur[s] = prev[s] + emit - low; back[i * S + s] = s; } else { cur[s] = jump + emit - low; back[i * S + s] = b; }
      }
      [prev, cur] = [cur, prev];
    }
    let s = 0;
    for (let k = 1; k < S; k++) if (prev[k] < prev[s]) s = k;
    const segs = [];
    for (let i = n - 1; i >= 0; i--) {
      const z = segs[segs.length - 1];
      if (z && z.s === s) z.a = i; else segs.push({ s, a: i, b: i + 1 });
      s = back[i * S + s];
    }
    const out = [];
    for (const g of segs.reverse()) {
      if (g.s === L) continue;
      while (g.a < g.b && midi[g.a] !== midi[g.a]) g.a++;
      while (g.b > g.a && midi[g.b - 1] !== midi[g.b - 1]) g.b--;
      const v = [];
      for (let i = g.a; i < g.b; i++) if (midi[i] === midi[i]) v.push(midi[i]);
      if (v.length < 8) continue;
      const cut = Math.min(5, Math.floor(v.length / 5)), pitch = median(v.slice(cut, v.length - cut)), p = out[out.length - 1];
      if (p && g.a - p.b < 4 && Math.abs(p.pitch - pitch) < 0.45) { const x = p.b - p.a, y = g.b - g.a; p.pitch = (p.pitch * x + pitch * y) / (x + y); p.b = g.b; } // 떨다가 갈라진 한 음
      else out.push({ a: g.a, b: g.b, pitch });
    }
    return out.map((g) => ({ t: g.a * HOP, d: (g.b - g.a) * HOP, pitch: g.pitch }));
  }

  // 숨 쉬는 곳에서 끊어 한 소절쯤의 묶음으로 나눈다. → [[첫 음, 끝 음 다음], ...]
  function phrases(notes) {
    const out = [];
    const cut = (a, b) => {
      const len = notes[b - 1].t + notes[b - 1].d - notes[a].t;
      let at = -1, gap = len > 9 ? 0.05 : 0.45;
      for (let i = a + 1; i < b; i++) { const g = notes[i].t - notes[i - 1].t - notes[i - 1].d; if (g > gap) { gap = g; at = i; } }
      if (at < 0 || len < 1.5) { out.push([a, b]); return; }
      cut(a, at); cut(at, b);
    };
    if (notes.length) cut(0, notes.length);
    const joined = []; // 너무 짧게 떨어진 조각은 가까운 앞 묶음에 붙인다
    for (const p of out) {
      const z = joined[joined.length - 1], dur = notes[p[1] - 1].t + notes[p[1] - 1].d - notes[p[0]].t;
      if (z && dur < 0.8 && notes[p[0]].t - notes[p[0] - 1].t - notes[p[0] - 1].d < 1) z[1] = p[1]; else joined.push([...p]);
    }
    return joined;
  }

  // ───────── 견주기 ─────────

  // 난이도. free까지는 만점, zero부터는 0점. 음정은 센트(100 = 반음), 박자는 초
  const LEVELS = {
    pitch: { easy: { free: 60, zero: 160 }, normal: { free: 40, zero: 110 }, hard: { free: 20, zero: 70 } },
    time: { easy: { free: 0.2, zero: 0.5 }, normal: { free: 0.12, zero: 0.32 }, hard: { free: 0.07, zero: 0.2 } },
  };
  const grade = (v, { free, zero }) => clamp((zero - Math.abs(v)) / (zero - free), 0, 1);

  const on = (m) => m > 0; // 소리가 있는 칸인지. NaN(쉼)과 undefined(녹음 밖)를 함께 거른다

  // 두 곡선이 lag(초)만큼 어긋났다고 볼 때 겹치는 정도. [a, b)는 원곡의 칸 번호
  function overlap(ref, mine, a, b, lag, oct) {
    const k = Math.round(lag / HOP);
    let v = 0, c = 0;
    for (let i = a; i < b; i += 2) {
      const r = ref[i];
      if (r !== r) continue;
      c++;
      const m = mine[i + k];
      if (on(m)) { const d = Math.abs(oct ? m - oct - r : fold(m - r)); if (d < 1.5) v += 1 - d / 1.5; }
    }
    return c ? v / c : 0;
  }

  // 원곡과 내 노래를 맞대어 음마다 얼마나 다른지 잰다. 난이도와 상관없는 값만 낸다(점수는 score가 매긴다).
  // cand: guide가 준 후보. mine: 내 음높이. start: mine의 첫 칸이 원곡의 몇 초인지. from, to: 부른 구간(초)
  function compare(cand, mine, start, from, to) {
    const n = cand.n, a0 = clamp(Math.round(from / HOP), 0, n), b0 = clamp(Math.round(to / HOP), 0, n), my = new Float32Array(n + 200).fill(NaN);
    const s0 = Math.round(start / HOP);
    for (let i = Math.max(0, -s0); i < mine.length && s0 + i < my.length; i++) my[s0 + i] = mine[i];
    const cut = (x, w = 1) => x.subarray(a0 * w, b0 * w), part = { ...cand, n: b0 - a0, midi: cut(cand.midi, CAND), str: cut(cand.str, CAND), db: cut(cand.db, CAND), top: cut(cand.top) };
    const put = (x) => { const y = new Float32Array(n).fill(NaN); y.set(x, a0); return y; }, around = cut(cand.around);
    let ref = put(walk(part, { around }).midi);

    // 전체로 얼마나 늦게 들어왔는지: 이어폰과 마이크의 지연도 여기에 섞여 있다
    const lagOf = (lo, hi, step, a, b, near) => { let best = { v: -1, k: near ?? 0 }; for (let k = lo; k <= hi + 1e-9; k += step) { const v = overlap(ref, my, a, b, k) - 0.05 * Math.abs(k - (near ?? 0)); if (v > best.v) best = { v, k }; } return best; };
    let lag = lagOf(-0.5, 0.7, 0.02, a0, b0).k;
    // 내가 부른 높이를 참고해 원곡의 멜로디를 다시 따라간다
    const k0 = Math.round(lag / HOP), hint = new Float32Array(b0 - a0);
    for (let i = 0; i < hint.length; i++) hint[i] = my[a0 + i + k0] ?? NaN;
    const again = walk(part, { around, hint }), sure = put(again.sure);
    ref = put(again.midi);
    lag = lagOf(lag - 0.15, lag + 0.15, 0.01, a0, b0, lag).k;

    const notes = notesOf(ref).map((q) => ({ ...q })), all = [];
    const at = (t) => Math.round((t + lag) / HOP);
    for (const q of notes) for (let i = at(q.t); i < at(q.t + q.d); i++) if (on(my[i])) { const d = my[i] - q.pitch; if (Math.abs(fold(d)) < 1.5) all.push(d); }
    const oct = all.length ? 12 * Math.round(median(all) / 12) : 0; // 남자 곡을 여자가 부르는 것처럼 옥타브가 다른 것은 틀린 것으로 보지 않는다

    const near = (i, p, w) => on(my[i]) && Math.abs(fold(my[i] - p)) < w;
    const out = phrases(notes).map(([x, y]) => {
      const list = notes.slice(x, y), t0 = list[0].t, t1 = list[list.length - 1].t + list[list.length - 1].d, A = Math.round(t0 / HOP), B = Math.round(t1 / HOP);
      let heard = 0, c = 0;
      for (let i = A; i < B; i++) if (ref[i] === ref[i]) { c++; if (on(my[at(i * HOP)])) heard++; }
      const sung = c ? heard / c : 0;
      const shift = sung > 0.3 ? lagOf(lag - 0.6, lag + 0.6, 0.02, A, B, lag) : { v: 0, k: lag };
      const moved = shift.v > 0.45 && shift.v > overlap(ref, my, A, B, lag) + 0.03 ? shift.k - lag : 0; // 이 소절을 통째로 늦거나 빠르게 부른 정도
      const rows = list.map((q, i) => {
        const a = Math.round((q.t + lag + moved) / HOP), b = Math.round((q.t + q.d + lag + moved) / HOP), v = [], skip = Math.min(6, Math.floor((b - a) / 4)); // 미끄러져 들어오는 머리는 빼고 잰다
        for (let k = a + skip; k < b; k++) if (on(my[k])) v.push(fold(my[k] - q.pitch));
        const r = { t: q.t, d: q.d, pitch: q.pitch, sung: v.length / Math.max(1, b - a - skip) };
        let s = 0;
        for (let k = Math.round(q.t / HOP); k < Math.round((q.t + q.d) / HOP); k++) s += sure[k] || 0;
        r.sure = s / Math.max(1, Math.round(q.d / HOP));
        if (r.sung < 0.25) { r.miss = true; return r; }
        // 원곡에서 같은 높이가 이어지면 여러 음이 하나로 묶여 있다. 0.3초쯤씩 나눠 재서 그 안의 한 음만 틀린 것도 찾는다
        const c = Math.max(1, Math.round(v.length / 30));
        r.parts = Array.from({ length: c }, (_, j) => Math.round(100 * median(v.slice(Math.floor((j * v.length) / c), Math.floor(((j + 1) * v.length) / c)))));
        r.cents = r.parts.length > 1 ? Math.round(100 * median(v)) : r.parts[0];
        // 음이 시작되는 자리가 뚜렷할 때만 들어간 시각을 잰다: 앞이 쉼이거나 높이가 바뀔 때
        const p = list[i - 1], fresh = !p || q.t - p.t - p.d > 0.12, step = p && Math.abs(p.pitch - q.pitch) >= 0.9;
        if ((fresh || step) && q.d >= 0.14 && Math.abs(r.cents) < 100) {
          let hit = -1;
          for (let k = a - 35; k < a + Math.min(50, b - a); k++) { if (near(k, q.pitch, 0.7) && near(k + 3, q.pitch, 0.8) && near(k + 6, q.pitch, 0.8) && !near(k - 1, q.pitch, 0.7)) { if (hit < 0 || Math.abs(k - a) < Math.abs(hit - a)) hit = k; if (k > a) break; } }
          if (hit >= 0) r.late = (hit - a) * HOP + moved;
        }
        return r;
      });
      const lates = rows.filter((r) => r.late != null).map((r) => r.late);
      return { from: t0, to: t1, sung, notes: rows, late: lates.length > 1 ? median(lates) : lates.length ? (lates[0] + moved) / 2 : moved };
    });
    return { lag, oct, from, to, phrases: out, fit: overlap(ref, my, a0, b0, lag) };
  }

  // 잰 값에 난이도를 적용해 점수를 매긴다. 화면에서 난이도를 바꿀 때마다 다시 부른다.
  function score(c, level = {}) {
    const P = LEVELS.pitch[level.pitch] || LEVELS.pitch.normal, T = LEVELS.time[level.time] || LEVELS.time.normal;
    let ps = 0, pw = 0, ts = 0, tw = 0, right = 0, count = 0, missed = 0;
    const list = c.phrases.map((ph) => {
      const quiet = ph.sung < 0.15; // 통째로 부르지 않은 소절은 간주이거나 쉰 것으로 보고 점수에서 뺀다
      let p = 0, w = 0, t = 0, u = 0;
      const notes = ph.notes.map((q) => {
        const k = clamp(q.d, 0.1, 1.2) * (q.sure < 0.35 ? 0.4 : 1), n = { ...q, w: k }; // 원곡 멜로디가 흐릿한 음은 덜 본다
        if (quiet) return n;
        const loose = q.d < 0.2 ? 1.4 : 1; // 스치듯 짧은 음은 조금 너그럽게 본다
        n.p = q.miss ? 0 : q.parts.reduce((z, x) => z + grade(x / loose, P), 0) / q.parts.length;
        if (!q.miss) n.worst = q.parts.reduce((z, x) => (Math.abs(x) > Math.abs(z) ? x : z), 0); // 가장 많이 벗어난 만큼
        p += k * n.p; w += k;
        if (q.late != null) { n.t01 = grade(q.late, T); t += n.t01; u++; }
        count++;
        if (q.miss) missed++; else if (n.p >= 0.5) right++;
        return n;
      });
      ps += p; pw += w; ts += t; tw += u;
      const pitch = w ? Math.round((100 * p) / w) : null, time = u ? Math.round((100 * t) / u) : null;
      return { ...ph, quiet, notes, pitch, time, total: mixed(pitch, time) };
    });
    const pitch = pw ? Math.round((100 * ps) / pw) : null, time = tw ? Math.round((100 * ts) / tw) : null;
    return { pitch, time, total: mixed(pitch, time), right, count, missed, phrases: list };
  }
  // 음정이 맞아야 박자도 뜻이 있으므로 곱한다. 엉뚱한 노래가 박자만으로 점수를 얻지 않는다
  const mixed = (p, t) => (p == null ? null : t == null ? p : Math.round(p * (0.6 + (0.4 * t) / 100)));

  return { HOP, LEVELS, guide, voice, hear, compare, score, notesOf, walk, candidates, register, fold };
});
