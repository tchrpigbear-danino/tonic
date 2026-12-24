#!/usr/bin/env node
// 정확도 검증: 키를 아는 곡들을 한꺼번에 분석해서 얼마나 맞히는지 잰다.
//
//   node tools/accuracy.js [폴더]        (폴더를 생략하면 samples)
//
// 폴더에 음원 파일들과 answers.csv를 둔다. answers.csv는 한 줄에 "파일이름,키" 형식이다.
//   예)  어떤 노래.mp3,B major
//        다른 노래.m4a,F#m
// 파일 이름 끝에 [키]를 적어도 된다.  예) 어떤 노래 [Bm].mp3
// 음원은 저작물이므로 이 폴더는 저장소에 올리지 않는다 (.gitignore).
const fs = require('fs'), path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const dir = path.resolve(process.argv[2] || path.join(ROOT, 'samples'));
const AUDIO = /\.(mp3|m4a|aac|wav|flac|ogg|opus|webm|aif|aiff|mp4)$/i;
const SR = 44100;

const PITCH = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const MAJ = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const MIN = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'Bb', 'B'];
const nameOf = (k) => (k ? (k.minor ? MIN[k.pc] + 'm' : MAJ[k.pc]) : '-');

// "B", "B major", "Bm", "F#m", "E♭ minor", "A 단조" 같은 표기를 읽는다.
function parseKey(text) {
  const m = String(text).trim().normalize('NFC').match(/^([A-Ga-g])\s*([#♯b♭]?)\s*(.*)$/);
  if (!m) return null;
  let pc = PITCH[m[1].toUpperCase()];
  if (m[2] === '#' || m[2] === '♯') pc += 1;
  if (m[2] === 'b' || m[2] === '♭') pc -= 1;
  const rest = m[3].trim().toLowerCase();
  let minor;
  if (rest === '' || /^(major|maj|장조)$/.test(rest) || m[3].trim() === 'M') minor = false;
  else if (/^(m|minor|min|단조)$/.test(rest)) minor = true;
  else return null;
  return { pc: (pc + 12) % 12, minor };
}

function readAnswers() {
  const answers = new Map();
  const file = path.join(dir, 'answers.csv');
  if (fs.existsSync(file)) {
    for (const raw of fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      const cut = line.lastIndexOf(',');
      if (cut < 0) continue;
      const name = line.slice(0, cut).trim().replace(/^"|"$/g, '').normalize('NFC');
      const key = parseKey(line.slice(cut + 1).replace(/"/g, ''));
      if (key) answers.set(name, key); // 머리글 줄처럼 키로 읽히지 않는 줄은 건너뛴다
    }
  }
  return answers;
}

function decode(file) {
  const r = spawnSync('ffmpeg', ['-v', 'error', '-i', file, '-ac', '1', '-ar', String(SR), '-f', 'f32le', '-'], { maxBuffer: 2 ** 31 - 1 });
  if (r.error) throw new Error(r.error.code === 'ENOENT' ? 'ffmpeg가 설치되어 있지 않습니다 (brew install ffmpeg).' : String(r.error));
  if (r.status !== 0 || r.stdout.length < 4) throw new Error('읽지 못했습니다: ' + String(r.stderr).trim().split('\n')[0]);
  const buf = r.stdout;
  return new Float32Array(buf.buffer, buf.byteOffset, Math.floor(buf.length / 4)).slice();
}

// 정답과 비교한 판정. 점수는 키 판정 평가에 흔히 쓰는 가중치(MIREX)다.
function verdict(got, want) {
  if (got.pc === want.pc && got.minor === want.minor) return { kind: '정확', score: 1 };
  const d = (got.pc - want.pc + 12) % 12;
  if (got.minor === want.minor && (d === 7 || d === 5)) return { kind: '5도 이웃', score: 0.5 };
  if (got.minor !== want.minor && d === (want.minor ? 3 : 9)) return { kind: '나란한조', score: 0.3 };
  if (got.minor !== want.minor && d === 0) return { kind: '같은 으뜸음', score: 0.2 };
  if (got.minor === want.minor && (d === 1 || d === 11)) return { kind: '반음 차이', score: 0 };
  return { kind: '그 밖', score: 0 };
}

const width = (s) => [...s].reduce((n, ch) => n + (ch.charCodeAt(0) > 0x2e80 ? 2 : 1), 0);
const pad = (s, n) => s + ' '.repeat(Math.max(0, n - width(s)));
const clip = (s, n) => { let out = ''; for (const ch of s) { if (width(out + ch) > n - 1) return out + '…'; out += ch; } return out; };
const pct = (a, b) => (b ? Math.round((a / b) * 100) + '%' : '-');

function main() {
  if (!fs.existsSync(dir)) { console.error(`폴더가 없습니다: ${dir}`); process.exit(1); }
  const answers = readAnswers();
  const files = fs.readdirSync(dir).filter((f) => AUDIO.test(f)).sort((a, b) => a.localeCompare(b, 'ko'));
  const jobs = [], skipped = [];
  for (const f of files) {
    const base = f.normalize('NFC');
    const inName = base.replace(AUDIO, '').match(/\[([^\]]+)\]\s*$/);
    const want = answers.get(base) || answers.get(base.replace(AUDIO, '')) || (inName && parseKey(inName[1]));
    if (want) jobs.push({ file: f, want }); else skipped.push(f);
  }
  if (!jobs.length) {
    console.error(`정답을 아는 음원이 없습니다.\n${dir} 에 음원과 answers.csv(파일이름,키)를 넣어 주세요.`);
    process.exit(1);
  }

  const { EssentiaWASM, Essentia } = require(path.join(ROOT, 'node_modules/essentia.js'));
  const engine = require(path.join(ROOT, 'engine.js'))(new Essentia(EssentiaWASM));

  const rows = [];
  for (const job of jobs) {
    const row = { file: job.file, want: nameOf(job.want) };
    try {
      const t = Date.now();
      const samples = decode(path.join(dir, job.file));
      const r = engine.keyOf(samples, SR);
      if (!r) throw new Error('너무 짧거나 소리가 없습니다.');
      const v = verdict(r, job.want);
      Object.assign(row, {
        got: nameOf(r), kind: v.kind, score: v.score, strength: r.strength, agree: r.agree, corrected: r.corrected,
        alt: nameOf(r.alt), altRight: !!r.alt && verdict(r.alt, job.want).score === 1,
        cents: r.tuning ? r.tuning.cents : 0, measured: r.tuning ? r.tuning.measured : null,
        regions: r.regions.map(nameOf), seconds: Math.round(samples.length / SR), ms: Date.now() - t,
      });
      // 전조가 있는 곡은 구간 중 하나라도 정답이면 따로 표시한다.
      row.inRegions = r.regions.length > 1 && r.regions.some((g) => verdict(g, job.want).score === 1);
    } catch (err) {
      row.error = err.message;
    }
    rows.push(row);
    const mark = row.error ? '오류' : row.kind === '정확' ? '○' : '×';
    console.log(
      pad(clip(row.file, 34), 34), pad('정답 ' + row.want, 10),
      row.error ? row.error : [
        pad('결과 ' + row.got, 10), pad(mark + ' ' + (row.kind === '정확' ? '' : row.kind), 14),
        pad(`신뢰도 ${Math.round(row.strength * 100)}% ${row.corrected ? '5도보정' : row.agree + '/4'}`, 20),
        pad(row.cents ? `튜닝 ${row.cents > 0 ? '+' : ''}${row.cents}c` : '', 11),
        row.kind !== '정확' && row.altRight ? '(다른 후보가 정답)' : '',
        row.regions.length > 1 ? '전조 ' + row.regions.join('→') : '',
      ].join(' ').trimEnd()
    );
  }

  const ok = rows.filter((r) => !r.error);
  const exact = ok.filter((r) => r.kind === '정확');
  console.log('\n── 요약 ──');
  console.log(`분석한 곡 ${ok.length}개 · 정확 ${exact.length}개 (${pct(exact.length, ok.length)}) · 가중 점수 ${ok.length ? (ok.reduce((a, r) => a + r.score, 0) / ok.length * 100).toFixed(1) : '-'}점`);
  const kinds = {};
  for (const r of ok) if (r.kind !== '정확') kinds[r.kind] = (kinds[r.kind] || 0) + 1;
  if (Object.keys(kinds).length) console.log('틀린 유형: ' + Object.entries(kinds).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(' · '));
  const wrong = ok.filter((r) => r.kind !== '정확');
  if (wrong.length) console.log(`틀린 곡 가운데 "다른 후보"가 정답이었던 곡: ${wrong.filter((r) => r.altRight).length}개 · 전조 구간에 정답이 있던 곡: ${wrong.filter((r) => r.inRegions).length}개`);
  console.log('신뢰도 표시별 적중률 (표시가 믿을 만한지 확인):');
  for (const [label, lo, hi] of [['높음 (75% 이상)', 0.75, 2], ['보통 (60~74%)', 0.6, 0.75], ['낮음 (60% 미만)', -1, 0.6]]) {
    const g = ok.filter((r) => r.strength >= lo && r.strength < hi);
    console.log(`  ${pad(label, 18)} ${g.length}곡 중 ${g.filter((r) => r.kind === '정확').length}곡 정확 (${pct(g.filter((r) => r.kind === '정확').length, g.length)})`);
  }
  const tuned = ok.filter((r) => r.cents);
  if (tuned.length) console.log(`튜닝을 보정한 곡: ${tuned.length}개 중 ${tuned.filter((r) => r.kind === '정확').length}개 정확`);
  if (rows.length > ok.length) console.log(`읽지 못한 파일: ${rows.length - ok.length}개`);
  if (skipped.length) console.log(`정답이 없어 건너뛴 파일: ${skipped.length}개 (${skipped.slice(0, 5).join(', ')}${skipped.length > 5 ? ' …' : ''})`);

  // 지난번 결과와 달라진 곡을 보여 준다. 엔진을 고친 뒤 좋아졌는지 나빠졌는지 볼 때 쓴다.
  const reportFile = path.join(dir, 'report.json');
  if (fs.existsSync(reportFile)) {
    try {
      const before = new Map(JSON.parse(fs.readFileSync(reportFile, 'utf8')).rows.map((r) => [r.file, r]));
      const changed = ok.filter((r) => before.has(r.file) && before.get(r.file).got && before.get(r.file).got !== r.got);
      const prevOk = [...before.values()].filter((r) => !r.error);
      console.log(`\n지난번: ${prevOk.length}곡 중 ${prevOk.filter((r) => r.kind === '정확').length}곡 정확`);
      for (const r of changed) console.log(`  달라짐  ${clip(r.file, 34)}: ${before.get(r.file).got} → ${r.got} (정답 ${r.want})`);
      if (!changed.length) console.log('  결과가 달라진 곡은 없습니다.');
    } catch (_) { /* 지난 보고서를 읽지 못하면 비교를 건너뛴다 */ }
  }
  fs.writeFileSync(reportFile, JSON.stringify({ at: new Date().toISOString(), rows }, null, 1));
}

main();
