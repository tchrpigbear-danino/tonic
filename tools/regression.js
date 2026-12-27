#!/usr/bin/env node
// 엔진 회귀 시험: engine.js를 고친 뒤 기존 동작이 그대로인지 확인한다.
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

const PARTS = {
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
    PARTS[part]();
    process.exitCode = failed ? 1 : 0;
    return;
  }
  const names = process.argv.includes('--real') ? Object.keys(PARTS) : ['synth', 'long'];
  const ok = await Promise.all(names.map(runPart));
  const bad = names.filter((_, i) => !ok[i]);
  console.log(bad.length ? `\n실패한 묶음: ${bad.join(', ')}` : '\n모두 통과');
  process.exitCode = bad.length ? 1 : 0;
}
main();
