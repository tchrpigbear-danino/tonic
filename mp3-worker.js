// 녹음한 소리를 화면과 분리된 스레드에서 mp3로 바꾼다. 소리는 이 기기 밖으로 나가지 않는다.
// 받는 순서: start → data 여러 번 → end. data마다 ready로 답해, 보내는 쪽이 한꺼번에 쌓아 두지 않게 한다.
importScripts('vendor/lamejs-1.2.7.js');

let encoder = null, parts = [];

function toInt16(samples) {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    out[i] = Math.round(s * 32767);
  }
  return out;
}

const keep = (bytes) => { if (bytes.length) parts.push(new Uint8Array(bytes)); };

onmessage = (e) => {
  const m = e.data;
  if (m.type === 'start') {
    encoder = new lamejs.Mp3Encoder(m.channels, m.sampleRate, m.kbps);
    parts = [];
    postMessage({ type: 'ready' });
  } else if (m.type === 'data') {
    const pcm = m.channels.map(toInt16);
    keep(encoder.encodeBuffer(pcm[0], pcm[1]));
    postMessage({ type: 'ready' });
  } else if (m.type === 'end') {
    keep(encoder.flush());
    postMessage({ type: 'done', parts });
  }
};
