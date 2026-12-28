// 키를 아는 곡 파일로 예전 방식과 새 방식을 채점하는 시험 페이지.
const NAMES_MAJOR = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const NAMES_MINOR = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'Bb', 'B'];
const LETTER = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const ANSWERS_KEY = 'soundchecker.test.answers';
const METHODS = ['legacy', 'window', 'whole'];

const $ = (id) => document.getElementById(id);
const rowsEl = $('rows'), statusEl = $('status');

const items = []; // { name, expected: {pc, minor} | null, results: {legacy, window, whole} | null, error }
let answers = {};
try { answers = JSON.parse(localStorage.getItem(ANSWERS_KEY)) || {}; } catch (_) {}

let queue = [], running = false, engineReady = false;
const waiting = new Map(); // 워커에 보낸 작업의 결과를 기다리는 곳

const worker = new Worker('worker.js?v=10');
worker.onmessage = (e) => {
  const m = e.data;
  if (m.type === 'ready') { engineReady = true; pump(); return; }
  if (m.type === 'error' && m.source === 'init') { engineFailed(); return; }
  const done = waiting.get(m.n);
  if (!done) return;
  waiting.delete(m.n);
  done(m);
};

const engineFailed = () => { statusEl.textContent = '분석 엔진을 불러오지 못했습니다. 페이지를 새로 고쳐 주세요.'; };
worker.onerror = engineFailed;

const keyText = (k) => (k.minor ? NAMES_MINOR : NAMES_MAJOR)[k.pc] + (k.minor ? ' minor' : ' major');

// 파일 이름의 괄호 안에서 키를 읽는다. 예: "노래 [Am].mp3", "Song (F# major).m4a"
function parseKey(name) {
  const m = name.match(/[\[\(]\s*([A-G])\s*([#b♯♭]?)\s*(major|minor|maj|min|m|M)?\s*[\]\)]/);
  if (!m) return null;
  let pc = LETTER[m[1]];
  if (m[2] === '#' || m[2] === '♯') pc += 1;
  if (m[2] === 'b' || m[2] === '♭') pc -= 1;
  const mode = m[3] || '';
  return { pc: (pc + 12) % 12, minor: mode === 'm' || mode === 'min' || mode === 'minor' };
}

// 틀렸을 때 어떤 종류의 오류인지 설명한다.
function errorKind(expected, got) {
  const d = (got.pc - expected.pc + 12) % 12;
  if (expected.minor !== got.minor) {
    if (d === 0) return '같은 으뜸음, 장·단조 반대';
    if (expected.minor ? d === 3 : d === 9) return '나란한조';
  } else if (d === 7 || d === 5) return '5도 관계';
  return '다른 키';
}

function addFiles(fileList) {
  for (const file of fileList) {
    const saved = answers[file.name];
    const item = { name: file.name, file, expected: saved || parseKey(file.name), results: null, error: null };
    items.push(item);
    queue.push(item);
  }
  render();
  pump();
}

async function decode(file) {
  const ctx = new AudioContext();
  try {
    const audio = await ctx.decodeAudioData(await file.arrayBuffer());
    const mono = new Float32Array(audio.length);
    for (let c = 0; c < audio.numberOfChannels; c++) {
      const data = audio.getChannelData(c);
      for (let i = 0; i < mono.length; i++) mono[i] += data[i] / audio.numberOfChannels;
    }
    return { samples: mono, sampleRate: audio.sampleRate };
  } finally {
    ctx.close();
  }
}

async function pump() {
  if (running || !engineReady) return;
  running = true;
  while (queue.length) {
    const item = queue.shift();
    const n = items.indexOf(item);
    statusEl.textContent = `분석 중: ${item.name} (남은 파일 ${queue.length}개)`;
    try {
      const { samples, sampleRate } = await decode(item.file);
      const reply = await new Promise((resolve) => {
        waiting.set(n, resolve);
        worker.postMessage({ type: 'file', n, samples, sampleRate }, [samples.buffer]);
      });
      if (reply.type === 'error') throw new Error(reply.message);
      item.results = { legacy: reply.legacy, window: reply.window, whole: reply.whole };
    } catch (err) {
      item.error = '분석하지 못했습니다 (' + (err && err.message ? err.message : err) + ')';
    }
    item.file = null;
    render();
  }
  running = false;
  statusEl.textContent = items.length ? '분석을 마쳤습니다.' : '';
}

function make(tag, className, text) {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text !== undefined) n.textContent = text;
  return n;
}

function answerSelect(item) {
  const sel = make('select');
  sel.setAttribute('aria-label', '정답 키');
  sel.append(new Option('정답 선택', ''));
  for (const minor of [false, true]) {
    for (let pc = 0; pc < 12; pc++) sel.append(new Option(keyText({ pc, minor }), pc + (minor ? 'm' : 'M')));
  }
  sel.value = item.expected ? item.expected.pc + (item.expected.minor ? 'm' : 'M') : '';
  sel.onchange = () => {
    item.expected = sel.value ? { pc: parseInt(sel.value, 10), minor: sel.value.endsWith('m') } : null;
    if (item.expected) answers[item.name] = item.expected; else delete answers[item.name];
    try { localStorage.setItem(ANSWERS_KEY, JSON.stringify(answers)); } catch (_) {}
    render();
  };
  return sel;
}

function resultCell(item, method) {
  const td = make('td');
  if (item.error) { if (method === 'legacy') td.textContent = item.error; return td; }
  const got = item.results && item.results[method];
  if (!got) { td.textContent = item.results ? '–' : '대기 중'; return td; }
  if (!item.expected) { td.textContent = keyText(got); return td; }
  const right = got.pc === item.expected.pc && got.minor === item.expected.minor;
  td.append(make('span', right ? 'ok' : 'bad', (right ? '✓ ' : '✗ ') + keyText(got)));
  if (!right) td.append(make('span', 'why', ' · ' + errorKind(item.expected, got)));
  if (method === 'whole') td.append(make('span', 'detail', detailText(got)));
  return td;
}

// 곡 전체 결과에 딸린 정보: 신뢰도, 기준 일치 수, 튜닝, 다른 후보, 전조
function detailText(r) {
  const parts = [`신뢰도 ${Math.round(r.strength * 100)}%`, r.corrected ? '5도 보정' : `기준 ${r.agree}/${r.total}`];
  if (r.tuning && Math.abs(r.tuning.cents) >= 10) parts.push(`튜닝 ${r.tuning.cents > 0 ? '+' : '−'}${Math.abs(r.tuning.cents)}센트`);
  if (r.alt) parts.push('다른 후보 ' + keyText(r.alt));
  if (r.regions && r.regions.length > 1) parts.push('전조 ' + r.regions.map(keyText).join(' → '));
  return parts.join(' · ');
}

const isRight = (expected, got) => got.pc === expected.pc && got.minor === expected.minor;

// 곡 전체 방식의 결과를 유형별로 정리한다: 어떤 식으로 틀리는지, 신뢰도 표시가 믿을 만한지.
function breakdownText(scored) {
  const rows = scored.filter((i) => i.results.whole);
  if (!rows.length) return '';
  const wrong = rows.filter((i) => !isRight(i.expected, i.results.whole));
  const lines = [];
  if (wrong.length) {
    const kinds = {};
    for (const i of wrong) { const k = errorKind(i.expected, i.results.whole); kinds[k] = (kinds[k] || 0) + 1; }
    lines.push('곡 전체 방식이 틀린 유형: ' + Object.entries(kinds).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}곡`).join(' · '));
    const altRight = wrong.filter((i) => i.results.whole.alt && isRight(i.expected, i.results.whole.alt)).length;
    if (altRight) lines.push(`틀린 곡 중 "다른 후보"가 정답이었던 곡: ${altRight}곡`);
  } else {
    lines.push('곡 전체 방식은 모두 맞혔습니다.');
  }
  const levels = [['높음', 0.75, 2], ['보통', 0.6, 0.75], ['낮음', -1, 0.6]].map(([label, lo, hi]) => {
    const g = rows.filter((i) => i.results.whole.strength >= lo && i.results.whole.strength < hi);
    return g.length ? `${label} ${g.filter((i) => isRight(i.expected, i.results.whole)).length}/${g.length}` : null;
  }).filter(Boolean);
  lines.push('신뢰도 표시별 적중: ' + levels.join(' · '));
  return lines.join('\n');
}

// 복사해서 전달할 수 있는 결과 요약. 파일 이름과 판정값만 담는다.
function reportText(scored) {
  const lines = ['파일\t정답\t곡 전체\t판정\t신뢰도\t일치\t튜닝(센트)\t다른 후보\t같은 30초\t예전 방식\t전조'];
  for (const i of scored) {
    const w = i.results.whole;
    if (!w) continue;
    lines.push([
      i.name, keyText(i.expected), keyText(w), isRight(i.expected, w) ? '정확' : errorKind(i.expected, w),
      Math.round(w.strength * 100) + '%', w.corrected ? '5도 보정' : `${w.agree}/${w.total}`,
      w.tuning ? w.tuning.measured : '', w.alt ? keyText(w.alt) : '',
      i.results.window ? keyText(i.results.window) : '', i.results.legacy ? keyText(i.results.legacy) : '',
      w.regions && w.regions.length > 1 ? w.regions.map(keyText).join(' → ') : '',
    ].join('\t'));
  }
  return lines.join('\n');
}

function render() {
  rowsEl.replaceChildren(...items.map((item) => {
    const tr = make('tr');
    const answer = make('td');
    answer.append(answerSelect(item));
    tr.append(make('td', 'file', item.name), answer, ...METHODS.map((m) => resultCell(item, m)));
    return tr;
  }));

  const scored = items.filter((i) => i.expected && i.results);
  for (const m of METHODS) {
    const withResult = scored.filter((i) => i.results[m]);
    const right = withResult.filter((i) => i.results[m].pc === i.expected.pc && i.results[m].minor === i.expected.minor).length;
    $('sum-' + m).textContent = withResult.length ? `${right} / ${withResult.length}` : '–';
  }
  $('summary').hidden = $('table-wrap').hidden = $('clear').hidden = items.length === 0;
  const breakdown = breakdownText(scored);
  $('breakdown').textContent = breakdown;
  $('breakdown').hidden = !breakdown;
  $('report-box').hidden = !breakdown;
  $('report').value = breakdown ? reportText(scored) : '';
}

$('files').onchange = (e) => { addFiles(e.target.files); e.target.value = ''; };
$('copy').onclick = async () => {
  const box = $('report');
  try {
    await navigator.clipboard.writeText(box.value);
    statusEl.textContent = '결과를 복사했습니다.';
  } catch (_) { // 복사 권한이 없으면 직접 복사할 수 있게 전체를 선택해 둔다
    box.focus(); box.select();
    statusEl.textContent = '자동으로 복사하지 못했습니다. 선택된 내용을 직접 복사해 주세요.';
  }
};
$('clear').onclick = () => { items.length = 0; queue = []; render(); statusEl.textContent = ''; };

const drop = $('drop');
drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('over'); };
drop.ondragleave = () => drop.classList.remove('over');
drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove('over'); addFiles(e.dataTransfer.files); };

render();
