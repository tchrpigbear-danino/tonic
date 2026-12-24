// 키·BPM 분석 로직. 워커(브라우저)와 Node 시험 양쪽에서 같은 코드를 쓴다.
function createEngine(essentia) {
  // 성격이 다른 키 판정 기준들. 각각 판정한 뒤 투표한다.
  const PROFILES = ['bgate', 'edma', 'temperley', 'shaath'];
  const PITCH = { C: 0, 'C#': 1, Db: 1, D: 2, 'D#': 3, Eb: 3, E: 4, F: 5, 'F#': 6, Gb: 6, G: 7, 'G#': 8, Ab: 8, A: 9, 'A#': 10, Bb: 10, B: 11 };
  const MAX_SONG_SEC = 600; // 한 곡으로 누적하는 최대 길이
  const RECENT_SEC = 30;
  const BASS_FRAME = 4096;
  const SCALE = [0, 2, 4, 5, 7, 9, 11];
  const FIFTH_MARGIN = 0.02; // 5도 이웃 키의 음계가 이만큼 더 잘 맞아야 결과를 바꾼다
  // 전조 찾기: SEG_HOP초마다 직전 SEG_WIN초의 키를 따로 잰다.
  const SEG_HOP = 10, SEG_WIN = 30, SEG_FIRST = 20;
  const REGION_MIN_SEC = 15; // 이보다 짧은 구간은 전조로 치지 않는다
  const REGION_MIN_RUN = 2; // 새 키가 이만큼 연속으로 나와야 전조로 본다
  const REGION_MARGIN = 0.04; // 그 구간의 음이 새 키의 음계에 이만큼 더 잘 맞아야 한다 (실제 곡의 오탐은 0.02 이하였다)
  // 코드 판정 (장·단 3화음만)
  const CHORD_FRAMES = 36; // 최근 약 13초
  const CHORD_MIN_SCORE = 0.62;
  const CHORD_SILENCE = 0.004;
  // 튜닝: 음원이 표준(A=440Hz)에서 몇 센트 벗어나 있는지 재서 그만큼 기준음을 옮긴다.
  const TUNE_MIN_SEC = 8; // 이만큼은 들어야 잰 값을 믿는다
  const TUNE_MIN_STRENGTH = 0.2; // 음들이 한 기준에 모여 있는 정도. 잡음은 0에 가깝고 실제 곡은 0.4쯤이었다
  const RETUNE_MIN = 10; // 적용 중인 기준과 이만큼(센트) 벌어져야 다시 맞춘다
  const scaleRootOf = (k) => (k.minor ? (k.pc + 3) % 12 : k.pc);

  // 음 분포 가운데 으뜸음 root인 장음계 구성음이 차지하는 비율
  function scaleFit(chroma, root) {
    let inside = 0, total = 0;
    for (let k = 0; k < 12; k++) total += chroma[k];
    for (const d of SCALE) inside += chroma[(root + d) % 12];
    return total ? inside / total : 0;
  }

  // 키 판정에서 가장 흔한 오류는 5도 위아래 키와의 혼동이다. 두 키의 음계는 한 음만 다르므로,
  // 실제로 어느 쪽 음이 울렸는지 보고 음계가 뚜렷하게 더 잘 맞는 이웃 키가 있으면 그쪽으로 고친다.
  function correctFifth(key, chroma) {
    const scaleRoot = (k) => (k.minor ? (k.pc + 3) % 12 : k.pc);
    const base = scaleFit(chroma, scaleRoot(key));
    let best = null, bestFit = base + FIFTH_MARGIN;
    for (const step of [7, 5]) {
      const cand = { pc: (key.pc + step) % 12, minor: key.minor };
      const fit = scaleFit(chroma, scaleRoot(cand));
      if (fit > bestFit) { best = cand; bestFit = fit; }
    }
    return best;
  }

  // 표본을 M분의 1로 줄이는 저역통과 필터. 이어 붙여 호출할 수 있다.
  function makeDecimator(M) {
    if (M === 1) return (x) => x.slice(0);
    const taps = 63, fc = (0.5 / M) * 0.82;
    const h = new Float32Array(taps);
    let sum = 0;
    for (let i = 0; i < taps; i++) {
      const n = i - (taps - 1) / 2;
      const s = n === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * n) / (Math.PI * n);
      const w = 0.42 - 0.5 * Math.cos((2 * Math.PI * i) / (taps - 1)) + 0.08 * Math.cos((4 * Math.PI * i) / (taps - 1));
      h[i] = s * w;
      sum += h[i];
    }
    for (let i = 0; i < taps; i++) h[i] /= sum;
    let tail = new Float32Array(0);
    return (x) => {
      const buf = new Float32Array(tail.length + x.length);
      buf.set(tail);
      buf.set(x, tail.length);
      const nOut = buf.length >= taps ? Math.floor((buf.length - taps) / M) + 1 : 0;
      const out = new Float32Array(nOut);
      for (let o = 0; o < nOut; o++) {
        let acc = 0;
        const b = o * M;
        for (let k = 0; k < taps; k++) acc += buf[b + k] * h[k];
        out[o] = acc;
      }
      tail = buf.slice(nOut * M);
      return out;
    };
  }

  // ref: 음원의 기준음(A) 주파수. 표준에서 벗어난 음원은 잰 값을 넘겨 준다.
  function keyExtract(vector, profile, sampleRate, frameSize, ref = 440) {
    const k = essentia.KeyExtractor(
      vector,
      true,
      frameSize, frameSize, 12, 3500, 60, 25, 0.2,
      profile, sampleRate, 0.0001, ref, 'cosine', 'hann'
    );
    return { pc: PITCH[k.key], minor: k.scale === 'minor', strength: k.strength };
  }

  // 한 곡을 처음부터 누적해 가며 분석한다.
  class Song {
    constructor(sampleRate) {
      this.M = Math.max(1, Math.floor(sampleRate / 11000));
      this.rate = sampleRate / this.M;
      this.frameSize = Math.pow(2, Math.round(Math.log2(this.rate / 10.77))); // 주파수 해상도 약 10.8Hz
      this.decimate = makeDecimator(this.M);
      this.audio = new Float32Array(Math.ceil(this.rate * 60));
      this.length = 0;
      this.max = Math.floor(this.rate * MAX_SONG_SEC);
      this.bass = new Float64Array(12);
      this.bassCarry = new Float32Array(0);
      this.chroma = new Float64Array(12); // 곡 전체의 음 분포 (C 기준)
      this.chromaFrames = []; // 프레임별 음 분포. 최근 구간만 따로 볼 때 쓴다.
      this.bassFrames = []; // 프레임별 베이스 음 분포 (C 기준, 최댓값 1)
      this.levels = []; // 프레임별 음량
      this.framesDropped = 0; // 너무 길어져 버린 앞쪽 프레임 수
      this.maxFrames = Math.floor(this.max / BASS_FRAME);
      this.total = 0; // 지금까지 받은 전체 길이 (버린 앞부분 포함)
      this.segments = []; // 구간별 키
      this.nextSeg = SEG_FIRST;
      this.cents = 0; // 지금 분석에 적용 중인 튜닝 보정 (센트)
      this.ref = 440; // 그에 해당하는 기준음 주파수
      this.tuneRe = 0; this.tuneIm = 0; this.tuneSum = 0; // 음들이 평균율에서 벗어난 정도의 누적 (표준 440Hz 기준)
      this.tuneFrames = 0; // 소리가 있었던 프레임 수
    }

    get seconds() { return this.length / this.rate; } // 지금 들고 있는 길이 (최대 10분)
    get elapsed() { return this.total / this.rate; } // 곡 시작부터 지난 시간
    get droppedSec() { return (this.total - this.length) / this.rate; } // 너무 길어져 버린 앞부분

    feed(samples) {
      const d = this.decimate(samples);
      if (d.length === 0) return;
      if (this.length + d.length > this.audio.length) {
        const bigger = new Float32Array(Math.max(this.audio.length * 2, this.length + d.length));
        bigger.set(this.audio.subarray(0, this.length));
        this.audio = bigger;
      }
      this.audio.set(d, this.length);
      this.length += d.length;
      this.total += d.length;
      if (this.length > this.max) { // 너무 길어지면 앞부분을 버린다
        this.audio.copyWithin(0, this.length - this.max, this.length);
        this.length = this.max;
      }
      this.feedFrames(d);
    }

    // 프레임마다 전체 음역의 음 분포와 베이스 음역(40~260Hz)의 음 분포를 누적한다.
    feedFrames(d) {
      const buf = new Float32Array(this.bassCarry.length + d.length);
      buf.set(this.bassCarry);
      buf.set(d, this.bassCarry.length);
      let pos = 0;
      for (; pos + BASS_FRAME <= buf.length; pos += BASS_FRAME) {
        this.pushFrame(buf.subarray(pos, pos + BASS_FRAME), true);
        if (this.chromaFrames.length > this.maxFrames) {
          const old = this.chromaFrames.shift();
          for (let pc = 0; pc < 12; pc++) this.chroma[pc] -= old[pc];
          this.bassFrames.shift();
          this.levels.shift();
          this.framesDropped++;
        }
      }
      this.bassCarry = buf.slice(pos);
    }

    // 프레임 하나를 분석해 보탠다. measure가 참이면 튜닝 어긋남도 함께 잰다.
    pushFrame(samples, measure) {
      const frame = essentia.arrayToVector(samples);
      const w = essentia.Windowing(frame, true, BASS_FRAME, 'blackmanharris62').frame;
      const sp = essentia.Spectrum(w, BASS_FRAME).spectrum;
      const pk = essentia.SpectralPeaks(sp, 0.00001, 260, 20, 40, 'magnitude', this.rate);
      const h = essentia.HPCP(pk.frequencies, pk.magnitudes, false, 500, 0, 260, false, 40, false, 'none', this.ref, this.rate, 12, 'cosine', 1).hpcp;
      const arr = essentia.vectorToArray(h);
      const bf = new Float32Array(12);
      let bmax = 0, energy = 0;
      for (let k = 0; k < 12; k++) { this.bass[k] += arr[k]; if (arr[k] > bmax) bmax = arr[k]; }
      if (bmax > 0) for (let pc = 0; pc < 12; pc++) bf[pc] = arr[(pc + 3) % 12] / bmax;
      for (let i = 0; i < samples.length; i++) energy += samples[i] * samples[i];
      const level = Math.sqrt(energy / BASS_FRAME);
      this.bassFrames.push(bf);
      this.levels.push(level);

      const pk2 = essentia.SpectralPeaks(sp, 0.00001, 3500, 60, 60, 'magnitude', this.rate);
      const h2 = essentia.HPCP(pk2.frequencies, pk2.magnitudes, true, 500, 4, 3500, false, 60, false, 'unitMax', this.ref, this.rate, 12, 'cosine', 1).hpcp;
      const arr2 = essentia.vectorToArray(h2);
      const c = new Float32Array(12);
      for (let pc = 0; pc < 12; pc++) { c[pc] = arr2[(pc + 3) % 12]; this.chroma[pc] += c[pc]; } // HPCP는 A가 0번
      this.chromaFrames.push(c);

      // 봉우리마다 가장 가까운 평균율 음에서 얼마나 벗어났는지(-50~50센트)를 원 위의 각도로 보고 세기만큼 더한다.
      if (measure && level >= CHORD_SILENCE && pk2.frequencies.size() > 0) {
        const f = essentia.vectorToArray(pk2.frequencies), m = essentia.vectorToArray(pk2.magnitudes);
        for (let i = 0; i < f.length; i++) {
          const semis = 12 * Math.log2(f[i] / 440);
          const a = 2 * Math.PI * (semis - Math.round(semis));
          this.tuneRe += m[i] * Math.cos(a);
          this.tuneIm += m[i] * Math.sin(a);
          this.tuneSum += m[i];
        }
        this.tuneFrames++;
      }
      frame.delete(); w.delete(); sp.delete(); pk.frequencies.delete(); pk.magnitudes.delete(); h.delete();
      pk2.frequencies.delete(); pk2.magnitudes.delete(); h2.delete();
    }

    // 음원이 표준(A=440Hz)에서 몇 센트 벗어나 있는지. 충분히 듣지 못했거나 음이 뚜렷하지 않으면 null.
    // 반음의 딱 중간(±50센트)이면 어느 쪽 음이름으로 부를지는 정하기 나름이다.
    tuning() {
      if (this.tuneFrames * BASS_FRAME < TUNE_MIN_SEC * this.rate || !this.tuneSum) return null;
      const strength = Math.hypot(this.tuneRe, this.tuneIm) / this.tuneSum;
      if (strength < TUNE_MIN_STRENGTH) return null;
      return { cents: (Math.atan2(this.tuneIm, this.tuneRe) / (2 * Math.PI)) * 100, strength };
    }

    // 화면에 보여 줄 튜닝 정보. 키 이름은 적용 중인 기준음에 맞춘 것이므로 그 값을 알려 준다.
    tuningInfo() {
      const est = this.tuning();
      if (!est) return null;
      return { cents: Math.round(this.cents), hz: Math.round(this.ref * 10) / 10, measured: Math.round(est.cents), strength: est.strength };
    }

    // 잰 튜닝이 지금 적용 중인 기준과 뚜렷이 다르면, 기준음을 옮기고 들고 있는 소리 전체를 다시 분석한다.
    retune() {
      const est = this.tuning();
      if (!est) return false;
      const target = Math.abs(est.cents) < RETUNE_MIN / 2 ? 0 : est.cents; // 거의 표준이면 표준 그대로
      let gap = Math.abs(target - this.cents);
      gap = Math.min(gap, 100 - gap); // +50과 -50은 같은 튜닝이다
      if (gap < RETUNE_MIN) return false;
      this.cents = target;
      this.ref = 440 * Math.pow(2, target / 1200);

      const offset = this.total - this.length; // 이미 버린 앞부분
      const end = this.framesDropped + this.chromaFrames.length;
      const first = Math.max(this.framesDropped, Math.ceil(offset / BASS_FRAME));
      this.chroma.fill(0);
      this.bass.fill(0);
      this.chromaFrames = []; this.bassFrames = []; this.levels = [];
      this.framesDropped = first;
      for (let g = first; g < end; g++) {
        this.pushFrame(this.audio.subarray(g * BASS_FRAME - offset, (g + 1) * BASS_FRAME - offset), false);
      }
      this.segments = []; // 구간별 키도 새 기준으로 다시 잰다
      this.nextSeg = SEG_FIRST;
      return true;
    }

    // HPCP는 A를 0번으로 두므로 C 기준 음이름 번호로 바꿔 읽는다.
    bassAt(pc) { return this.bass[(pc + 3) % 12]; }

    // 곡 시작 기준 fromSec~toSec 구간의 음 분포
    chromaBetween(fromSec, toSec) {
      const acc = new Float64Array(12);
      const a = Math.max(0, Math.floor((fromSec * this.rate) / BASS_FRAME) - this.framesDropped);
      const b = Math.min(this.chromaFrames.length, Math.floor((toSec * this.rate) / BASS_FRAME) - this.framesDropped);
      for (let j = a; j < b; j++) for (let pc = 0; pc < 12; pc++) acc[pc] += this.chromaFrames[j][pc];
      return acc;
    }

    // fromSec~toSec 사이에서 음계가 oldFam에서 newFam으로 넘어가는 시점을 찾는다.
    // 프레임마다 어느 음계에 더 잘 맞는지 보고, 앞쪽은 옛 음계·뒤쪽은 새 음계에 가장 잘 맞게 가르는 자리를 고른다.
    changePoint(fromSec, toSec, oldFam, newFam) {
      const perSec = this.rate / BASS_FRAME;
      const a = Math.max(0, Math.floor(fromSec * perSec) - this.framesDropped);
      const b = Math.min(this.chromaFrames.length, Math.floor(toSec * perSec) - this.framesDropped);
      let total = 0;
      const diff = [];
      for (let j = a; j < b; j++) {
        const d = scaleFit(this.chromaFrames[j], newFam) - scaleFit(this.chromaFrames[j], oldFam);
        diff.push(d);
        total += d;
      }
      let best = 0, bestScore = -Infinity, before = 0;
      for (let i = 0; i <= diff.length; i++) {
        const score = (total - before) - before; // 뒤쪽 합 - 앞쪽 합
        if (score > bestScore) { bestScore = score; best = i; }
        if (i < diff.length) before += diff[i];
      }
      return (a + best + this.framesDropped) / perSec;
    }

    // 아직 재지 않은 구간의 키를 잰다. 구간마다 한 번만 계산한다.
    updateSegments() {
      for (; this.nextSeg * this.rate <= this.total; this.nextSeg += SEG_HOP) this.addSegment(this.nextSeg);
    }

    // 곡 시작 기준 t초에서 끝나는 구간 하나의 키를 재서 보탠다.
    addSegment(t) {
      const dropped = this.total - this.length;
      const from = Math.max(0, t - SEG_WIN);
      const start = Math.floor(from * this.rate) - dropped;
      const end = Math.min(this.length, Math.floor(t * this.rate) - dropped);
      if (start < 0) return; // 이미 버린 앞부분
      const v = essentia.arrayToVector(this.audio.subarray(start, end));
      let key;
      try {
        key = keyExtract(v, PROFILES[0], this.rate, this.frameSize, this.ref);
      } finally {
        v.delete();
      }
      key = correctFifth(key, this.chromaBetween(from, t)) || { pc: key.pc, minor: key.minor };
      this.segments.push({ t, pc: key.pc, minor: key.minor });
    }

    // 음원이 끝났을 때 부른다. 마지막 자투리까지 구간으로 재서, 곡 끝의 전조를 놓치지 않게 한다.
    finish() {
      this.retune();
      this.updateSegments();
      const t = this.total / this.rate;
      const last = this.segments.length ? this.segments[this.segments.length - 1].t : 0;
      if (t >= SEG_FIRST && t - last >= 5) this.addSegment(t);
    }

    // 구간별 키를 묶어 "어느 시점부터 어떤 키"인지 정리한다. 나란한조는 같은 키로 본다.
    // 새 키가 연속으로 나오고, 그 구간의 음이 새 음계에 뚜렷이 더 잘 맞을 때만 전조로 인정한다.
    regions(mainKey) {
      // 10분을 넘겨 앞부분의 소리를 버렸다면, 그 부분에 걸친 구간도 함께 버린다.
      const droppedSec = this.droppedSec;
      if (droppedSec > 0) this.segments = this.segments.filter((s) => Math.max(0, s.t - SEG_WIN) >= droppedSec);
      const runs = [];
      this.segments.forEach((s, i) => {
        const fam = scaleRootOf(s);
        const last = runs[runs.length - 1];
        if (last && last.fam === fam) { last.to = i; last.n++; }
        else runs.push({ fam, from: i, to: i, n: 1 });
      });
      const out = [];
      for (const run of runs) {
        if (run.n < REGION_MIN_RUN) continue;
        const prev = out[out.length - 1];
        if (prev && prev.fam === run.fam) continue;
        const first = this.segments[run.from], last = this.segments[run.to];
        let start = Math.max(0, first.t - SEG_WIN / 2);
        if (prev) {
          const c = this.chromaBetween(start, last.t);
          if (scaleFit(c, run.fam) - scaleFit(c, prev.fam) < REGION_MARGIN) continue;
          start = this.changePoint(Math.max(prev.t, prev.lastT - SEG_WIN), first.t, prev.fam, run.fam);
        }
        out.push({ fam: run.fam, t: prev ? start : droppedSec, lastT: last.t });
      }

      // 구간의 경계가 정해졌으면, 그 안에서 가장 자주 나온 키로 이름을 다시 붙인다.
      // 경계 직후에는 5도 이웃 키로 잘못 잡히는 일이 있어서, 5도 이웃끼리만 다수결로 바로잡는다.
      const center = (s) => s.t - SEG_WIN / 2;
      const within = (r, i, s) => center(s) >= r.t && (i + 1 >= out.length || center(s) < out[i + 1].t);
      out.forEach((r, i) => {
        const votes = new Map();
        for (const s of this.segments) {
          if (!within(r, i, s)) continue;
          const f = scaleRootOf(s), d = (f - r.fam + 12) % 12;
          if (d === 0 || d === 5 || d === 7) votes.set(f, (votes.get(f) || 0) + 1);
        }
        let bestFam = r.fam, bestCount = votes.get(r.fam) || 0;
        for (const [f, n] of votes) if (n > bestCount) { bestFam = f; bestCount = n; }
        r.fam = bestFam;
      });

      const result = [];
      out.forEach((r, i) => {
        const prev = result[result.length - 1];
        if (prev && prev.fam === r.fam) return;
        // 장조·단조는 곡 전체 결과와 같은 음계면 그쪽을, 아니면 구간에서 더 많이 나온 쪽을 따른다.
        let minors = 0, count = 0;
        for (const s of this.segments) {
          if (!within(r, i, s) || scaleRootOf(s) !== r.fam) continue;
          count++;
          if (s.minor) minors++;
        }
        let minor = minors * 2 > count;
        if (mainKey && scaleRootOf(mainKey) === r.fam) minor = mainKey.minor;
        result.push({ fam: r.fam, t: r.t, pc: minor ? (r.fam + 9) % 12 : r.fam, minor });
      });
      return result.map((r) => ({ t: r.t, pc: r.pc, minor: r.minor }));
    }

    // 프레임 하나의 코드. 음 분포를 장·단 3화음 틀에 대어 보고, 베이스 음과 지금 키에 속한 코드에 가산점을 준다.
    chordAt(j, key) {
      if (this.levels[j] < CHORD_SILENCE) return null;
      const c = new Float32Array(12);
      let norm = 0;
      for (let pc = 0; pc < 12; pc++) {
        c[pc] = this.chromaFrames[j][pc] + (j > 0 ? 0.5 * this.chromaFrames[j - 1][pc] : 0);
        norm += c[pc] * c[pc];
      }
      if (norm === 0) return null;
      norm = Math.sqrt(norm * 3);
      const bass = this.bassFrames[j];
      const fam = key ? scaleRootOf(key) : -1;
      let best = null, bestScore = 0;
      for (let root = 0; root < 12; root++) {
        for (const minor of [false, true]) {
          let score = (c[root] + c[(root + (minor ? 3 : 4)) % 12] + c[(root + 7) % 12]) / norm;
          if (score < CHORD_MIN_SCORE) continue;
          score += 0.12 * bass[root];
          if (fam >= 0) {
            const deg = (root - fam + 12) % 12;
            if (minor ? (deg === 2 || deg === 4 || deg === 9) : (deg === 0 || deg === 5 || deg === 7)) score += 0.04;
          }
          if (score > bestScore) { bestScore = score; best = { pc: root, minor }; }
        }
      }
      return best;
    }

    // 최근에 울린 코드들. 두 프레임(약 0.7초) 이상 이어진 것만 센다.
    chords(key) {
      const n = this.chromaFrames.length;
      const runs = [];
      for (let j = Math.max(0, n - CHORD_FRAMES); j < n; j++) {
        const ch = this.chordAt(j, key);
        const id = ch ? ch.pc + (ch.minor ? 'm' : 'M') : '';
        const last = runs[runs.length - 1];
        if (last && last.id === id) last.n++;
        else runs.push({ id, ch, n: 1 });
      }
      const recent = [];
      for (const run of runs) {
        if (!run.ch || run.n < 2) continue;
        const prev = recent[recent.length - 1];
        if (prev && prev.pc === run.ch.pc && prev.minor === run.ch.minor) continue;
        recent.push(run.ch);
      }
      const tail = runs[runs.length - 1];
      return { now: tail && tail.ch && tail.n >= 2 ? tail.ch : null, recent: recent.slice(-6) };
    }

    // 음원의 from~to 표본 구간을 네 가지 기준으로 판정해 투표한다. chroma는 같은 구간의 음 분포.
    vote(from, to, chroma) {
      const vec = essentia.arrayToVector(this.audio.subarray(from, to));
      let votes;
      try {
        votes = PROFILES.map((p) => keyExtract(vec, p, this.rate, this.frameSize, this.ref));
      } finally {
        vec.delete();
      }

      const tally = new Map();
      for (const v of votes) {
        const id = v.pc + (v.minor ? 'm' : 'M');
        const t = tally.get(id) || { pc: v.pc, minor: v.minor, count: 0, sum: 0 };
        t.count++;
        t.sum += v.strength;
        tally.set(id, t);
      }
      const ranked = [...tally.values()].sort((a, b) => b.count - a.count || b.sum - a.sum);
      let winner = ranked[0];
      // 기준들이 반반으로 갈리면 베이스가 더 오래 머무는 으뜸음 쪽을 고른다.
      if (ranked[1] && ranked[1].count === winner.count && this.bassAt(ranked[1].pc) > this.bassAt(winner.pc)) {
        winner = ranked[1];
      }
      let key = { pc: winner.pc, minor: winner.minor };
      let strength = (winner.sum / winner.count) * (winner.count / PROFILES.length);
      let agree = winner.count;
      const fixed = correctFifth(key, chroma);
      if (fixed) {
        key = fixed;
        const backing = tally.get(fixed.pc + (fixed.minor ? 'm' : 'M'));
        agree = backing ? backing.count : 0;
        strength *= 0.85; // 보정한 결과는 조금 덜 확신한다
      }
      // 차점 후보: 보정했다면 보정 전의 키, 아니면 표를 받은 다른 키
      const other = fixed
        ? { pc: winner.pc, minor: winner.minor }
        : ranked.find((c) => !(c.pc === key.pc && c.minor === key.minor));
      const alt = other ? { pc: other.pc, minor: other.minor } : null;
      return { key, strength, agree, corrected: !!fixed, alt };
    }

    result() {
      if (this.seconds < 3) return null;
      this.retune();
      let main = this.vote(0, this.length, this.chroma);
      if (!(main.strength > 0)) return null; // 무음이거나 음이 잡히지 않는 소리

      // 최근 30초만 따로 본 결과. 곡이 바뀌었는지 짐작하는 데 쓴다.
      let recent = null;
      const recentLen = Math.floor(this.rate * RECENT_SEC);
      if (this.length > recentLen * 1.5) {
        const tail = essentia.arrayToVector(this.audio.subarray(this.length - recentLen, this.length));
        try {
          recent = keyExtract(tail, PROFILES[0], this.rate, this.frameSize, this.ref);
        } finally {
          tail.delete();
        }
        const recentChroma = new Float64Array(12);
        const n = Math.min(this.chromaFrames.length, Math.floor(recentLen / BASS_FRAME));
        for (const c of this.chromaFrames.slice(-n)) for (let pc = 0; pc < 12; pc++) recentChroma[pc] += c[pc];
        recent = correctFifth(recent, recentChroma) || recent;
      }

      this.updateSegments();
      let regions = this.regions(main.key);
      // 곡 중간에 키가 바뀌면 전체를 한꺼번에 본 결과가 흐려진다. 구간마다 따로 판정해 이름을 붙이고,
      // 가장 긴 구간의 결과를 대표 키로 삼는다. (구간별 키는 기준 하나로 잰 것이라 5도 이웃으로 틀릴 수 있다.)
      if (regions.length > 1) {
        const totalSec = this.elapsed, droppedSec = this.droppedSec;
        const labelled = [];
        regions.forEach((r, i) => {
          const end = i + 1 < regions.length ? regions[i + 1].t : totalSec;
          // 두 키가 섞여 들리는 경계에서 잠깐 다른 키로 잡힌 짧은 토막은 버린다.
          if (end - r.t < REGION_MIN_SEC) return;
          const a = Math.max(0, Math.floor((r.t - droppedSec) * this.rate));
          const b = Math.min(this.length, Math.floor((end - droppedSec) * this.rate));
          const v = b - a >= this.rate * SEG_FIRST ? this.vote(a, b, this.chromaBetween(r.t, end)) : null;
          const key = v ? v.key : { pc: r.pc, minor: r.minor };
          const prev = labelled[labelled.length - 1];
          if (prev && scaleRootOf(prev) === scaleRootOf(key)) { prev.len += end - r.t; return; }
          labelled.push({ t: r.t, pc: key.pc, minor: key.minor, len: end - r.t, v });
        });
        if (labelled.length > 1) {
          const longest = labelled.filter((r) => r.v).sort((x, y) => y.len - x.len)[0];
          if (longest) main = longest.v;
        }
        regions = labelled.map((r) => ({ t: r.t, pc: r.pc, minor: r.minor }));
      }

      return {
        pc: main.key.pc,
        minor: main.key.minor,
        strength: main.strength,
        agree: main.agree,
        total: PROFILES.length,
        corrected: main.corrected, // 음계를 보고 5도 이웃 키로 고쳤는지
        alt: main.alt,
        seconds: this.elapsed,
        recent,
        regions,
        chords: this.chords(main.key),
        tuning: this.tuningInfo(),
      };
    }
  }

  function bpm(samples, sampleRate) {
    const v = essentia.arrayToVector(samples);
    try {
      return essentia.PercivalBpmEstimator(v, 1024, 2048, 128, 128, 210, 50, sampleRate).bpm || null;
    } catch (_) {
      return null;
    } finally {
      v.delete();
    }
  }

  // 녹음 한 덩어리의 키 (새 방식)
  function keyOf(samples, sampleRate) {
    const song = new Song(sampleRate);
    song.feed(samples);
    song.finish();
    return song.result();
  }

  // 예전 방식: 기준 하나로 원래 음질 그대로 분석. 시험 페이지에서 비교용으로만 쓴다.
  function legacyKeyOf(samples, sampleRate) {
    const v = essentia.arrayToVector(samples);
    try {
      return keyExtract(v, 'bgate', sampleRate, 4096);
    } finally {
      v.delete();
    }
  }

  // 구간 전체의 음 분포. 반음을 3칸으로 나눠 튜닝이 조금 달라도 맞출 수 있게 한다.
  const BINS = 36;

  function chroma(samples, sampleRate) {
    const frames = essentia.FrameGenerator(samples, 4096, 2048);
    const acc = new Float64Array(BINS);
    const n = frames.size();
    for (let i = 0; i < n; i++) {
      const fr = frames.get(i); // 복사본이라 직접 지워야 한다
      const w = essentia.Windowing(fr, true, 4096, 'blackmanharris62').frame;
      const sp = essentia.Spectrum(w, 4096).spectrum;
      const pk = essentia.SpectralPeaks(sp, 0.00001, 3500, 60, 60, 'magnitude', sampleRate);
      const h = essentia.HPCP(pk.frequencies, pk.magnitudes, true, 500, 4, 3500, false, 60, false, 'unitMax', 440, sampleRate, BINS, 'cosine', 1).hpcp;
      const arr = essentia.vectorToArray(h);
      for (let k = 0; k < BINS; k++) acc[k] += arr[k];
      fr.delete(); w.delete(); sp.delete(); pk.frequencies.delete(); pk.magnitudes.delete(); h.delete();
    }
    frames.delete();
    return acc;
  }

  // b를 s칸 내렸을 때 a와 얼마나 겹치는지 (상관계수)
  function overlap(a, b, s) {
    let ma = 0, mb = 0;
    for (let i = 0; i < BINS; i++) { ma += a[i]; mb += b[i]; }
    ma /= BINS; mb /= BINS;
    let x = 0, y = 0, z = 0;
    for (let i = 0; i < BINS; i++) {
      const u = a[i] - ma, v = b[(i + s) % BINS] - mb;
      x += u * v; y += u * u; z += v * v;
    }
    return y && z ? x / Math.sqrt(y * z) : 0;
  }

  // 두 녹음의 음 분포를 돌려 가며 겹쳐 보고, 가장 잘 맞는 조옮김 폭(반음)을 찾는다.
  function transposition(samplesA, samplesB, sampleRate) {
    const a = chroma(samplesA, sampleRate), b = chroma(samplesB, sampleRate);
    const c = [];
    for (let s = 0; s < BINS; s++) c.push(overlap(a, b, s));
    const perSemitone = [];
    for (let s = 0; s < 12; s++) {
      perSemitone.push(Math.max(c[(s * 3 + BINS - 1) % BINS], c[s * 3], c[(s * 3 + 1) % BINS]));
    }
    let best = 0;
    for (let s = 1; s < 12; s++) if (perSemitone[s] > perSemitone[best]) best = s;
    const second = Math.max(...perSemitone.filter((_, s) => s !== best));
    return { shift: best, score: perSemitone[best], margin: perSemitone[best] - second, scores: perSemitone };
  }

  return { Song, bpm, keyOf, legacyKeyOf, transposition };
}

if (typeof module !== 'undefined') module.exports = createEngine;
