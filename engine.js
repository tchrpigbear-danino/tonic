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

  function keyExtract(vector, profile, sampleRate, frameSize) {
    const k = essentia.KeyExtractor(
      vector,
      true, // 튜닝이 살짝 어긋난 음원 보정
      frameSize, frameSize, 12, 3500, 60, 25, 0.2,
      profile, sampleRate, 0.0001, 440, 'cosine', 'hann'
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
      this.maxFrames = Math.floor(this.max / BASS_FRAME);
    }

    get seconds() { return this.length / this.rate; }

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
        const frame = essentia.arrayToVector(buf.subarray(pos, pos + BASS_FRAME));
        const w = essentia.Windowing(frame, true, BASS_FRAME, 'blackmanharris62').frame;
        const sp = essentia.Spectrum(w, BASS_FRAME).spectrum;
        const pk = essentia.SpectralPeaks(sp, 0.00001, 260, 20, 40, 'magnitude', this.rate);
        const h = essentia.HPCP(pk.frequencies, pk.magnitudes, false, 500, 0, 260, false, 40, false, 'none', 440, this.rate, 12, 'cosine', 1).hpcp;
        const arr = essentia.vectorToArray(h);
        for (let k = 0; k < 12; k++) this.bass[k] += arr[k];

        const pk2 = essentia.SpectralPeaks(sp, 0.00001, 3500, 60, 60, 'magnitude', this.rate);
        const h2 = essentia.HPCP(pk2.frequencies, pk2.magnitudes, true, 500, 4, 3500, false, 60, false, 'unitMax', 440, this.rate, 12, 'cosine', 1).hpcp;
        const arr2 = essentia.vectorToArray(h2);
        const c = new Float32Array(12);
        for (let pc = 0; pc < 12; pc++) { c[pc] = arr2[(pc + 3) % 12]; this.chroma[pc] += c[pc]; } // HPCP는 A가 0번
        this.chromaFrames.push(c);
        if (this.chromaFrames.length > this.maxFrames) {
          const old = this.chromaFrames.shift();
          for (let pc = 0; pc < 12; pc++) this.chroma[pc] -= old[pc];
        }
        frame.delete(); w.delete(); sp.delete(); pk.frequencies.delete(); pk.magnitudes.delete(); h.delete();
        pk2.frequencies.delete(); pk2.magnitudes.delete(); h2.delete();
      }
      this.bassCarry = buf.slice(pos);
    }

    // HPCP는 A를 0번으로 두므로 C 기준 음이름 번호로 바꿔 읽는다.
    bassAt(pc) { return this.bass[(pc + 3) % 12]; }

    result() {
      if (this.seconds < 3) return null;
      const whole = essentia.arrayToVector(this.audio.subarray(0, this.length));
      let votes;
      try {
        votes = PROFILES.map((p) => keyExtract(whole, p, this.rate, this.frameSize));
      } finally {
        whole.delete();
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
      const fixed = correctFifth(key, this.chroma);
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

      // 최근 30초만 따로 본 결과. 곡이 바뀌었는지 짐작하는 데 쓴다.
      let recent = null;
      const recentLen = Math.floor(this.rate * RECENT_SEC);
      if (this.length > recentLen * 1.5) {
        const tail = essentia.arrayToVector(this.audio.subarray(this.length - recentLen, this.length));
        try {
          recent = keyExtract(tail, PROFILES[0], this.rate, this.frameSize);
        } finally {
          tail.delete();
        }
        const recentChroma = new Float64Array(12);
        const n = Math.min(this.chromaFrames.length, Math.floor(recentLen / BASS_FRAME));
        for (const c of this.chromaFrames.slice(-n)) for (let pc = 0; pc < 12; pc++) recentChroma[pc] += c[pc];
        recent = correctFifth(recent, recentChroma) || recent;
      }

      return {
        pc: key.pc,
        minor: key.minor,
        strength,
        agree,
        total: PROFILES.length,
        corrected: !!fixed, // 음계를 보고 5도 이웃 키로 고쳤는지
        alt,
        seconds: this.seconds,
        recent,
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
      const w = essentia.Windowing(frames.get(i), true, 4096, 'blackmanharris62').frame;
      const sp = essentia.Spectrum(w, 4096).spectrum;
      const pk = essentia.SpectralPeaks(sp, 0.00001, 3500, 60, 60, 'magnitude', sampleRate);
      const h = essentia.HPCP(pk.frequencies, pk.magnitudes, true, 500, 4, 3500, false, 60, false, 'unitMax', 440, sampleRate, BINS, 'cosine', 1).hpcp;
      const arr = essentia.vectorToArray(h);
      for (let k = 0; k < BINS; k++) acc[k] += arr[k];
      w.delete(); sp.delete(); pk.frequencies.delete(); pk.magnitudes.delete(); h.delete();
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
