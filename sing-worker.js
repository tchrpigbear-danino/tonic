// 노래 연습의 무거운 계산(원곡 멜로디 찾기, 내 목소리 재기, 견주기)을 화면과 분리된 스레드에서 돌린다.
importScripts('melody.js?v=10');

const handlers = {
  guide(m, progress) {
    const g = Melody.guide(m.left, m.right, m.sampleRate, progress);
    return { midi: g.midi, cand: g.cand };
  },
  // 전에 부른 것(mine: 높이 줄)을 새로 찾은 멜로디와 다시 견준다
  again: (m) => Melody.compare(m.cand, m.mine, m.start, m.from, m.to),
  // start: 녹음의 첫 소리가 원곡의 몇 초인지. from, to: 부른 구간
  compare(m, progress) {
    const v = Melody.voice(m.samples, m.sampleRate, progress);
    if (!v.midi.some((x) => x === x)) return { silent: true };
    return { mine: v.midi, cmp: Melody.compare(m.cand, v.midi, m.start, m.from, m.to) };
  },
};

onmessage = (e) => {
  const m = e.data;
  try {
    postMessage({ n: m.n, value: handlers[m.type](m, (p) => postMessage({ n: m.n, progress: p })) });
  } catch (err) {
    postMessage({ n: m.n, error: String((err && err.message) || err) });
  }
};
postMessage({ ready: true });
