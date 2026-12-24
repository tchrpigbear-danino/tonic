// 키에 관한 음악 이론 계산과 5도권 원판 그리기.
// 키는 { pc: 0~11 (C=0), minor: true|false } 모양으로 다룬다.

const MAJOR_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const MINOR_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'Bb', 'B'];
const CAMELOT_MAJOR = [8, 3, 10, 5, 12, 7, 2, 9, 4, 11, 6, 1];
const CAMELOT_MINOR = [5, 12, 7, 2, 9, 4, 11, 6, 1, 8, 3, 10];

const Music = (() => {
  const FIFTHS = [0, 7, 2, 9, 4, 11, 6, 1, 8, 3, 10, 5]; // 5도권 순서의 장조 으뜸음
  // 조표 개수: 양수는 샵, 음수는 플랫 (위 이름 표기를 따른다)
  const SIG_MAJOR = [0, -5, 2, -3, 4, -1, 6, 1, -4, 3, -2, 5];
  const SIG_MINOR = [-3, 4, -1, 6, 1, -4, 3, -2, 5, 0, -5, 2];
  const SHARP_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const FLAT_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
  const SHARP_ORDER = ['F', 'C', 'G', 'D', 'A', 'E', 'B'];
  const FLAT_ORDER = ['B', 'E', 'A', 'D', 'G', 'C', 'F'];
  const KO_LETTER = { C: '다', D: '라', E: '마', F: '바', G: '사', A: '가', B: '나' };
  const STEPS = { major: [0, 2, 4, 5, 7, 9, 11], minor: [0, 2, 3, 5, 7, 8, 10] };
  const CHORDS = {
    major: { quality: ['', 'm', 'm', '', '', 'm', 'dim'], roman: ['I', 'ii', 'iii', 'IV', 'V', 'vi', 'vii°'] },
    minor: { quality: ['m', 'dim', '', 'm', 'm', '', ''], roman: ['i', 'ii°', 'III', 'iv', 'v', 'VI', 'VII'] },
  };

  // 화면에 보일 때는 #, b 대신 음악 기호를 쓴다.
  const pretty = (s) => s.replace(/#/g, '♯').replace(/([A-G])b/g, '$1♭');
  const tonic = (k) => (k.minor ? MINOR_NAMES : MAJOR_NAMES)[k.pc];
  const label = (k) => pretty(tonic(k)) + (k.minor ? ' minor' : ' major');
  const relative = (k) => ({ pc: k.minor ? (k.pc + 3) % 12 : (k.pc + 9) % 12, minor: !k.minor });
  const signatureCount = (k) => (k.minor ? SIG_MINOR : SIG_MAJOR)[k.pc];

  function korean(k) {
    const name = tonic(k);
    const acc = name[1] === '#' ? '올림' : name[1] === 'b' ? '내림' : '';
    return acc + KO_LETTER[name[0]] + (k.minor ? '단조' : '장조');
  }

  function signature(k) {
    const n = signatureCount(k);
    if (n === 0) return { short: '없음', detail: '' };
    const sharp = n > 0;
    const notes = (sharp ? SHARP_ORDER : FLAT_ORDER).slice(0, Math.abs(n)).map((x) => x + (sharp ? '♯' : '♭'));
    return { short: `${sharp ? '♯' : '♭'} ${Math.abs(n)}개`, detail: notes.join(' ') };
  }

  // 그 키의 조표에 맞는 음이름 (예: F# major의 7음은 F가 아니라 E#)
  function noteName(pc, k) {
    const n = signatureCount(k);
    if (n >= 6 && pc === 5) return 'E#';
    if (n <= -6 && pc === 11) return 'Cb';
    return (n < 0 ? FLAT_NAMES : SHARP_NAMES)[pc];
  }

  const scale = (k) => STEPS[k.minor ? 'minor' : 'major'].map((d) => pretty(noteName((k.pc + d) % 12, k)));

  function chords(k) {
    const mode = k.minor ? 'minor' : 'major';
    return STEPS[mode].map((d, i) => ({
      roman: CHORDS[mode].roman[i],
      name: pretty(noteName((k.pc + d) % 12, k)) + CHORDS[mode].quality[i],
    }));
  }

  // 들린 코드 하나를 그 키의 표기로 적는다. 키에 속한 코드면 로마 숫자도 함께 돌려준다.
  function chordLabel(ch, k) {
    const name = pretty(noteName(ch.pc, k)) + (ch.minor ? 'm' : '');
    const hit = chords(k).find((c) => c.name === name);
    return { name, roman: hit ? hit.roman : '' };
  }

  const transpose = (k, n) => ({ pc: (((k.pc + n) % 12) + 12) % 12, minor: k.minor });

  // 5도권 위치(나란한 단조는 장조와 같은 칸)에 따라 색상을 정한다.
  const wheelIndex = (k) => FIFTHS.indexOf(k.minor ? (k.pc + 3) % 12 : k.pc);
  const hue = (k) => (250 + wheelIndex(k) * 30) % 360;

  // ── 5도권 원판 ──
  const SVG = 'http://www.w3.org/2000/svg';
  const C = 160; // 중심

  function point(r, deg) {
    const a = (deg * Math.PI) / 180;
    return [C + r * Math.cos(a), C + r * Math.sin(a)];
  }

  function sector(r0, r1, a0, a1) {
    const [x0, y0] = point(r1, a0), [x1, y1] = point(r1, a1), [x2, y2] = point(r0, a1), [x3, y3] = point(r0, a0);
    const f = (n) => n.toFixed(2);
    return `M${f(x0)} ${f(y0)}A${r1} ${r1} 0 0 1 ${f(x1)} ${f(y1)}L${f(x2)} ${f(y2)}A${r0} ${r0} 0 0 0 ${f(x3)} ${f(y3)}Z`;
  }

  function buildWheel(svg) {
    const make = (tag, attrs, text) => {
      const n = document.createElementNS(SVG, tag);
      for (const key in attrs) n.setAttribute(key, attrs[key]);
      if (text !== undefined) n.textContent = text;
      svg.append(n);
      return n;
    };
    make('circle', { class: 'halo', cx: C, cy: C, r: 157 });
    FIFTHS.forEach((majorPc, i) => {
      const mid = -90 + i * 30;
      const rings = [
        { key: { pc: majorPc, minor: false }, r0: 116, r1: 150, cls: '' },
        { key: { pc: (majorPc + 9) % 12, minor: true }, r0: 84, r1: 113, cls: ' minor' },
      ];
      for (const ring of rings) {
        const id = ring.key.pc + (ring.key.minor ? 'm' : 'M');
        make('path', { class: 'seg', 'data-key': id, d: sector(ring.r0, ring.r1, mid - 14.2, mid + 14.2) });
        const [x, y] = point((ring.r0 + ring.r1) / 2, mid);
        make('text', { class: 'seg-label' + ring.cls, 'data-key': id, x: x.toFixed(1), y: y.toFixed(1) },
          pretty(tonic(ring.key)) + (ring.key.minor ? 'm' : ''));
      }
    });
  }

  // 지금 키, 나란한조, 5도 이웃 키를 원판에 표시한다. key가 없으면 모두 지운다.
  function markWheel(svg, key) {
    const marks = {};
    if (key) {
      const id = (k) => k.pc + (k.minor ? 'm' : 'M');
      marks[id(key)] = 'on';
      marks[id(relative(key))] = 'rel';
      for (const step of [7, 5]) marks[id({ pc: (key.pc + step) % 12, minor: key.minor })] = 'near';
    }
    for (const node of svg.querySelectorAll('[data-key]')) {
      node.classList.remove('on', 'rel', 'near');
      const m = marks[node.dataset.key];
      if (m) node.classList.add(m);
    }
  }

  // ── 으뜸화음 들려주기 ──
  let toneCtx = null;

  // cents: 표준(A=440Hz)에서 벗어난 음원에 맞춰 들려줄 때의 어긋남
  function playTonic(key, cents = 0) {
    toneCtx = toneCtx || new AudioContext();
    if (toneCtx.state === 'suspended') toneCtx.resume();
    const root = (key.pc > 7 ? 48 : 60) + key.pc;
    const notes = [root, root + (key.minor ? 3 : 4), root + 7];
    const t0 = toneCtx.currentTime + 0.03;
    notes.forEach((midi, i) => {
      // 한 음씩 쌓은 뒤 함께 울린다
      for (const [start, dur, peak] of [[i * 0.22, 0.5, 0.16], [0.75, 1.5, 0.13]]) {
        const osc = toneCtx.createOscillator();
        const gain = toneCtx.createGain();
        osc.type = 'triangle';
        osc.frequency.value = 440 * Math.pow(2, (midi - 69 + cents / 100) / 12);
        gain.gain.setValueAtTime(0.0001, t0 + start);
        gain.gain.exponentialRampToValueAtTime(peak, t0 + start + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, t0 + start + dur);
        osc.connect(gain).connect(toneCtx.destination);
        osc.start(t0 + start);
        osc.stop(t0 + start + dur + 0.05);
      }
    });
  }

  return { pretty, tonic, label, korean, relative, signature, scale, chords, chordLabel, transpose, hue, buildWheel, markWheel, playTonic };
})();
