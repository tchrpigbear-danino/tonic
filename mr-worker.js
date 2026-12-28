// 노래를 반주와 목소리로 나눈다. 화면과 분리된 스레드에서 돌고, 소리는 이 기기 밖으로 나가지 않는다.
// 모델은 Ultimate Vocal Remover의 MDX-Net, 실행기는 onnxruntime-web이다. 끝나면 화면이 이 워커를 끝내 메모리를 돌려받는다.
import * as ort from './vendor/ort-1.31.1/ort.webgpu.min.js';
import './mr-core.js?v=10';

const at = (path) => new URL(path, import.meta.url).href, RUNTIME = './vendor/ort-1.31.1/ort-wasm-simd-threaded.asyncify';
const FILES = [{ url: at(RUNTIME + '.wasm'), size: 28747738 }, { url: at('./vendor/mr/UVR-MDX-NET-Inst_HQ_3.onnx'), size: 66759214 }];
const TOTAL = FILES.reduce((a, f) => a + f.size, 0);

// 큰 파일은 처음 한 번만 받고 브라우저에 둔다. 덜 받은 것은 두지 않는다
async function files() {
  const shelf = await caches.open('tonic-mr').catch(() => null), had = shelf ? await Promise.all(FILES.map((f) => shelf.match(f.url))) : [], out = [];
  let done = 0;
  for (const [i, f] of FILES.entries()) {
    let bytes = had[i] && new Uint8Array(await had[i].arrayBuffer());
    if (!bytes || bytes.length !== f.size) {
      bytes = await get(f, (n) => postMessage({ stage: 'download', done: done + n, total: TOTAL }));
      if (shelf) await shelf.put(f.url, new Response(bytes)).catch((e) => console.warn(e)); // 자리가 모자라면 다음에 다시 받는다
    }
    done += f.size;
    out.push(bytes);
  }
  if (shelf) for (const k of await shelf.keys()) if (!FILES.some((f) => f.url === k.url)) await shelf.delete(k); // 예전 판을 치운다
  return out;
}
async function get(f, onBytes) {
  for (let tries = 1; ; tries++) {
    try {
      const r = await fetch(f.url, { cache: 'no-store' }), bytes = new Uint8Array(f.size);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      let n = 0, told = 0;
      for (const reader = r.body.getReader(); ;) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes.set(value, n); // 크기를 넘으면 여기서 오류가 난다
        n += value.length;
        if (n - told > 1e6) { onBytes(n); told = n; }
      }
      if (n !== f.size) throw new Error(`${f.size}바이트 가운데 ${n}바이트만 받았습니다`);
      return bytes;
    } catch (e) {
      if (tries === 3) throw e;
      await new Promise((r) => setTimeout(r, tries * 700));
    }
  }
}

let stage = 'download';
onmessage = async ({ data: { sound } }) => {
  try {
    const [wasm, model] = await files();
    stage = 'prepare';
    const gpu = !!(navigator.gpu && (await navigator.gpu.requestAdapter().catch(() => null)));
    postMessage({ stage, gpu });
    ort.env.logLevel = 'error';
    ort.env.wasm.numThreads = 1; // 여러 스레드를 쓰려면 사이트에 COOP·COEP 헤더가 있어야 한다
    ort.env.wasm.wasmBinary = wasm;
    ort.env.wasm.wasmPaths = { mjs: at(RUNTIME + '.js'), wasm: FILES[0].url };
    // simple: 결과와 속도는 그대로이고 그래픽 메모리를 0.3GB쯤 덜 쓴다
    const session = await ort.InferenceSession.create(model, { executionProviders: [gpu ? { name: 'webgpu', storageBufferCacheMode: 'simple' } : 'wasm'] });
    const [input] = session.inputNames, [output] = session.outputNames;
    stage = 'split';
    const { back, voice } = await MrCore.split(sound, async (spec) => (await session.run({ [input]: new ort.Tensor('float32', spec, MrCore.SHAPE) }))[output].getData(), (done, total) => postMessage({ stage, done, total }));
    postMessage({ stage: 'done', back, voice, sung: MrCore.hasVoice(voice, back) }, [...back, ...voice].map((x) => x.buffer));
  } catch (e) {
    console.error(e);
    postMessage({ stage: 'error', at: stage, error: String((e && e.message) || e) });
  }
};
postMessage({ ready: true });
