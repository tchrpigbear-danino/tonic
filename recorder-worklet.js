// 입력 오디오를 모노로 합쳐 일정 크기 묶음으로 메인 스레드에 전달한다.
// processorOptions: size(묶음 크기), stamp(참이면 첫 소리의 시각을 먼저 알린다. 노래 연습에서 원곡과 맞출 때 쓴다)
class Recorder extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const o = (options && options.processorOptions) || {};
    this.buf = new Float32Array(o.size || 4096);
    this.pos = 0;
    this.stamp = !!o.stamp;
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || input.length === 0) return true;
    const n = input[0].length;
    const channels = input.length;
    for (let i = 0; i < n; i++) {
      let s = 0;
      for (let c = 0; c < channels; c++) s += input[c][i];
      this.buf[this.pos++] = s / channels;
      if (this.pos === this.buf.length) {
        // 첫 묶음이 다 찼을 때 거꾸로 센다. 처음 불릴 때의 currentFrame은 Chrome에서 이 파일을 받기 시작한 때의 값일 수 있어 믿지 않는다
        if (this.stamp) { this.stamp = false; this.port.postMessage({ first: currentFrame + i + 1 - this.buf.length }); }
        this.port.postMessage(this.buf.slice(0));
        this.pos = 0;
      }
    }
    return true;
  }
}

registerProcessor('recorder', Recorder);
