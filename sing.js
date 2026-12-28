// 노래 연습 화면: 원곡을 이어폰으로 들으며 부르면, 음정과 박자가 원곡과 얼마나 다른지 보여 준다. 계산은 melody.js가 한다.
const Sing = (() => {
  const RATE = 44100, MAX_MIN = 10, LEAD = 2.5; // 구간이 시작되기 전에 들려주는 길이(초)
  const MP3_DELAY = 0.025; // mp3로 바꾸면 소리가 이만큼 뒤로 밀린다
  const ids = ['open', 'close', 'pick', 'pick-btn', 'file', 'shelf', 'shelf-empty', 'keep', 'usage', 'work', 'name', 'other', 'roll', 'map', 'now', 'from', 'to', 'from-m', 'from-s', 'to-m', 'to-s', 'from-here', 'to-here', 'whole',
    'level-pitch', 'level-time', 'vol', 'play', 'go', 'status', 'result', 'total', 'bars', 'summary', 'advice', 'weak', 'weak-head', 'hear-mine', 'hear-both', 'hear-mr', 'save', 'takes', 'takes-box', 'mr-text', 'mr-go', 'mr-bar', 'track', 'track-row'];
  const ui = Object.fromEntries(ids.map((id) => [id, $('sing-' + id)]));

  let song = null; // { id, name, row, buf, duration, midi, cand, notes, lo, hi, voiced(멜로디를 목소리에서만 찾았는지), mr }. mr: { buf, skip(앞에서 건너뛸 초), file(mp3) }
  let take = null; // { id, songId, at, from, to, start, mine(높이 줄), cmp } + 소리 voice { buf, start }
  let scored = null; // 지금 난이도로 매긴 take의 점수
  let ac = null, playing = null, mic = null, pos = 0, view = 0, live = [], loading = 0, target = null, busy = false, making = null; // target: 지금 여는 중인 보관함 곡의 id

  const say = (text, error) => { ui.status.textContent = text; ui.status.classList.toggle('error', !!error); };
  const NOTE = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
  const noteName = (m) => { const n = Math.round(m); return NOTE[((n % 12) + 12) % 12] + (Math.floor(n / 12) - 1); };
  const title = (s) => s.name.replace(/\.[^.]+$/, '');
  const why = (e) => (e && e.name === 'NotAllowedError' ? '마이크 ' : '') + (INPUT_ERRORS[e && e.name] || (e && e.message) || String(e));
  const range = () => [+ui.from.value / 10, +ui.to.value / 10];
  const level = () => ({ pitch: ui['level-pitch'].value, time: ui['level-time'].value });

  // ───────── 워커 ─────────

  const asks = new Map();
  let booting = null, askNo = 0;
  // 워커를 켜고 준비됐다는 말을 기다린다. 파일을 받다가 끊기면 세 번까지 해 본다
  async function start(file, options) {
    for (let tries = 1; ; tries++) {
      const w = new Worker(file, options);
      try {
        await new Promise((ready, no) => { w.onmessage = ready; w.onerror = no; });
        return w;
      } catch (_) {
        w.terminate();
        if (tries === 3) throw new Error('계산기를 불러오지 못했습니다. 인터넷 연결을 확인하고 다시 해 주세요.');
        await new Promise((r) => setTimeout(r, tries * 400));
      }
    }
  }
  // 계산 워커는 한 번 켜서 계속 쓴다. 다 부르고 나서야 못 여는 일이 없게 부르기 전에 미리 부른다
  function boot() {
    return (booting ??= start('sing-worker.js?v=10').then((w) => {
      w.onerror = (e) => { for (const a of asks.values()) a.reject(new Error(e.message || '계산하다가 멈췄습니다. 다시 해 주세요.')); asks.clear(); w.terminate(); booting = null; };
      w.onmessage = ({ data }) => {
        const a = asks.get(data.n);
        if (!a) return;
        if (data.progress != null) { if (a.onProgress) a.onProgress(data.progress); return; }
        asks.delete(data.n);
        if (data.error) a.reject(new Error(data.error)); else a.resolve(data.value);
      };
      return w;
    }, (e) => { booting = null; throw e; }));
  }
  async function ask(message, transfer, onProgress) {
    const w = await boot();
    return new Promise((resolve, reject) => { asks.set(++askNo, { resolve, reject, onProgress }); w.postMessage({ ...message, n: askNo }, transfer); });
  }

  // ───────── 열고 닫기, 보관함 ─────────

  async function open() {
    await stop();
    document.body.classList.add('singing');
    $('sing').hidden = false;
    showSong();
    window.scrollTo(0, 0);
  }
  function close() {
    loading++;
    cancelMr();
    halt(); dropMic();
    if (ac) { ac.close().catch(() => {}); ac = null; }
    say('');
    document.body.classList.remove('singing');
    $('sing').hidden = true;
  }
  function showSong() {
    ui.pick.hidden = !!song; ui.work.hidden = !song; ui.result.hidden = !song || !scored;
    if (!song) { ui['takes-box'].hidden = true; showShelf(); }
  }

  const mb = (n) => (n < 1e6 ? '1MB 미만' : `${Math.round(n / 1e6)}MB`);
  async function showShelf() {
    const list = await Shelf.songs();
    ui['shelf-empty'].hidden = list.length > 0;
    ui.usage.textContent = list.length ? `음원 ${list.length}개 · 연습 녹음까지 ${mb(await Shelf.used())}` : '';
    ui.shelf.replaceChildren(...list.map((s) => {
      const li = make('li'), text = make('div', 'song-text'), acts = make('div', 'acts');
      const bits = [s.kind === 'rec' ? '녹음' : '음원', s.duration ? clock(s.duration) : '', mb(s.size), s.mr ? 'MR 있음' : '', s.best != null ? `최고 ${s.best}점` : '', s.kept === false ? '창을 닫으면 사라짐' : ''];
      text.append(make('b', '', title(s)), make('span', 'hint', bits.filter(Boolean).join(' · ')));
      const button = (label, run, cls = 'small') => { const b = make('button', cls, label); b.onclick = run; b.setAttribute('aria-label', `${title(s)} ${label}`); acts.append(b); };
      button('연습', () => load(s), 'small primary');
      button('키 분석', async () => { const blob = await Shelf.file(s.id); if (!blob) return; close(); analyzeFile(new File([blob], s.name, { type: blob.type })); });
      button('삭제', async () => {
        if (!confirm(`"${title(s)}"과(와) 이 곡의 연습 기록을 이 브라우저에서 지울까요? 되돌릴 수 없습니다.`)) return;
        if (target === s.id) { loading++; say(''); } // 여는 중이던 곡이면 그만 연다
        await Shelf.removeSong(s.id).catch((e) => say(why(e), true));
        showShelf();
      });
      li.append(text, acts);
      return li;
    }));
  }

  ui.open.onclick = open;
  ui.close.onclick = close;
  ui['pick-btn'].onclick = () => ui.file.click();
  ui.file.onchange = async () => {
    const f = ui.file.files[0];
    ui.file.value = '';
    if (!f) return;
    if (f.size > FILE_MAX_MB * 1024 * 1024) { say(`파일이 너무 큽니다. ${FILE_MAX_MB}MB 이하만 쓸 수 있습니다.`, true); return; }
    load(null, f);
  };
  ui.other.onclick = () => { if (busy) return; loading++; halt(); dropMic(); song = null; take = scored = null; say(''); showSong(); };
  ui.keep.checked = Shelf.keep;
  ui.keep.onchange = () => { Shelf.keep = ui.keep.checked; };

  const decode = async (blob) => new OfflineAudioContext(2, 1, RATE).decodeAudioData(await blob.arrayBuffer());
  // 소리를 채널마다 복사해 준다. 두 쪽이 같으면 모노로 본다
  function channels(buf) {
    const left = buf.getChannelData(0).slice(), right = buf.numberOfChannels > 1 ? buf.getChannelData(1).slice() : null;
    return right && !left.every((v, i) => Math.abs(v - right[i]) < 1e-4) ? [left, right] : [left];
  }
  function useMelody(s, g) {
    const sorted = Float32Array.from(g.midi.filter((m) => m === m)).sort(), q = (p) => sorted[Math.floor(p * (sorted.length - 1))];
    Object.assign(s, { midi: g.midi, cand: g.cand, notes: Melody.notesOf(g.midi), lo: Math.floor(q(0.03)) - 3, hi: Math.ceil(q(0.97)) + 3, voiced: !!g.voiced });
  }

  // 음원을 풀고 멜로디를 찾는다. 전에 찾아 둔 것이 있으면 그것을 쓴다.
  async function load(row, file) {
    const job = ++loading, stale = () => job !== loading;
    target = row && row.id;
    cancelMr();
    try {
      say('음원을 읽는 중…');
      const blob = file || (await Shelf.file(row.id));
      if (!blob) throw new Error('보관된 파일을 찾지 못했습니다. 음원을 다시 골라 주세요.');
      let buf;
      try { buf = await decode(blob); } catch (_) { throw new Error('이 파일은 읽지 못했습니다. 이 브라우저가 지원하지 않는 형식일 수 있습니다.'); }
      if (stale()) return;
      if (buf.duration > MAX_MIN * 60) throw new Error(`노래 연습은 ${MAX_MIN}분까지의 음원만 쓸 수 있습니다.`);
      if (buf.duration < 5) throw new Error('음원이 너무 짧습니다. 5초 이상이어야 합니다.');
      if (!row) row = await Shelf.add(file, file.name, 'file');
      let g = await Shelf.guide(row.id);
      if (!g || g.v !== 1) {
        g = await findMelody(channels(buf), (p) => { if (!stale()) say(`원곡에서 멜로디를 찾는 중… ${Math.round(p * 100)}%`); });
        g = { v: 1, midi: g.midi, cand: g.cand };
        await Shelf.addGuide(row.id, g);
      }
      if (stale()) return;
      const next = { id: row.id, name: row.name, row, buf, duration: buf.duration };
      useMelody(next, g);
      if (next.notes.length < 3) throw new Error('이 음원에서 멜로디를 찾지 못했습니다. 보컬이 뚜렷한 음원으로 해 보세요.');
      next.mr = await savedMr(row);
      if (stale()) return;
      song = next;
      row.usedAt = Date.now(); row.duration = buf.duration;
      Shelf.update(row);
      take = scored = null; live = []; pos = 0; view = 0; shown = 30;
      ui.name.textContent = title(row);
      ui.track.value = song.mr && row.track !== 'song' ? 'mr' : 'song';
      for (const k of ['from', 'to']) ui[k].max = Math.floor(buf.duration * 10);
      setRange(0, buf.duration);
      showSong(); showMr(); showPlay(); draw(); showTakes();
      boot().catch(() => {}); // 안 되면 노래 시작을 누를 때 다시 해 보고 알린다
      say(row.kept === false && Shelf.keep ? '이 창에서는 음원을 보관하지 못했습니다(자리가 모자라거나 개인정보 보호 창일 때 그렇습니다). 연습은 할 수 있습니다.' : '이어폰을 꽂고 "노래 시작"을 누르세요. 일부만 부르려면 구간을 먼저 정하세요.');
    } catch (e) { if (!stale()) say(why(e), true); }
  }

  // ───────── 구간 ─────────

  function setRange(a, b) {
    a = Math.max(0, Math.min(a, song.duration - 3)); b = Math.min(song.duration, Math.max(b, a + 3));
    ui.from.value = Math.round(a * 10); ui.to.value = Math.round(b * 10);
    range().forEach((t, i) => { const k = i ? 'to' : 'from', n = Math.round(t * 10); ui[k + '-m'].value = Math.floor(n / 600); ui[k + '-s'].value = (n % 600) / 10; });
    draw();
  }
  const exact = (t) => { const n = Math.round(t * 10); return clock(Math.floor(n / 10)) + (n % 10 ? `.${n % 10}` : ''); }; // 1:20.5처럼 0.1초까지
  // 분·초 칸을 적용한다. 입력한 쪽은 그대로 두고, 순서가 뒤바뀌면 길이를 지켜 통째로, 3초보다 짧아지면 3초가 되게 반대쪽을 옮긴다
  const field = (k) => { const m = ui[k + '-m'].valueAsNumber, s = ui[k + '-s'].valueAsNumber; return m !== m && s !== s ? NaN : (m || 0) * 60 + (s || 0); };
  function typed(k, t) {
    const [a, b] = range(), last = +ui.to.max / 10;
    if (!(Math.abs(t - (k === 'from' ? a : b)) >= 0.05)) { setRange(a, b); return; } // 둘 다 비웠거나 바뀐 것이 없다
    const x = k === 'from' ? Math.max(0, Math.min(t, last - 3)) : Math.max(3, Math.min(t, last));
    if (k === 'from') setRange(x, b >= x + 3 ? b : x + (b <= x ? b - a : 3));
    else setRange(a <= x - 3 ? a : x - (a >= x ? b - a : 3), x);
    const [c, d] = range(), long = Math.round((d - c) * 10) / 10;
    if (!playing && c !== a) seek(c);
    if (busy) return;
    let text = `구간을 ${exact(c)}~${exact(d)}로 정했습니다 (${long < 60 ? '' : `${Math.floor(long / 60)}분 `}${+(long % 60).toFixed(1)}초).`;
    if (t > x + 0.05) text += k === 'from' ? ' 곡이 끝나기 3초 전까지만 시작으로 정할 수 있습니다.' : ` 곡 길이가 ${exact(last)}입니다.`;
    else if (k === 'to' && t < 3) text += ' 구간은 3초 이상이어야 합니다.';
    else if (k === 'from' ? d !== b : c !== a) text += k === 'from' ? ' 끝도 함께 옮겼습니다.' : ' 시작도 함께 옮겼습니다.';
    say(text);
  }
  // 칸에 넣고 아직 적용하지 않은 값이 있으면 적용한다. 칸을 떠난 것을 브라우저가 알려 주지 않을 때가 있어, 구간을 쓰기 전에 부른다
  function settle() {
    const was = range(), want = ['from', 'to'].map(field);
    ['from', 'to'].forEach((k, i) => { if (Math.abs(want[i] - was[i]) >= 0.05) typed(k, want[i]); });
    setRange(...range());
  }
  for (const k of ['from', 'to']) {
    const box = ui[k + '-m'].parentNode;
    box.addEventListener('focusin', (e) => e.target.select());
    // 분을 넣고 초로 넘어가는 사이에 적용하면 반대쪽이 밀리므로, 두 칸을 모두 떠날 때 적용한다. 다른 창으로 잠깐 간 것은 떠난 것이 아니다
    box.addEventListener('focusout', (e) => { if (!box.contains(e.relatedTarget) && document.activeElement !== e.target) typed(k, field(k)); });
    box.addEventListener('keydown', (e) => {
      const way = e.key === 'ArrowUp' ? 1 : e.key === 'ArrowDown' ? -1 : 0;
      if (!way && e.key !== 'Enter') return;
      e.preventDefault();
      typed(k, field(k) + way * (e.target === ui[k + '-m'] ? 60 : e.shiftKey ? 0.1 : 1));
      e.target.select();
    });
  }
  ui.from.oninput = () => { const [a, b] = range(); setRange(a, Math.max(b, a + 3)); if (!playing) seek(range()[0]); };
  ui.to.oninput = () => { const [a, b] = range(); setRange(Math.min(a, b - 3), b); };
  ui['from-here'].onclick = () => { settle(); setRange(now(), Math.max(range()[1], now() + 3)); };
  ui['to-here'].onclick = () => { settle(); setRange(Math.min(range()[0], now() - 3), now()); };
  ui.whole.onclick = () => setRange(0, song.duration);

  // ───────── 재생 ─────────

  // 소리를 켠다. 통화 중이거나 브라우저가 막아서 켜지지 않으면 언제까지나 기다리지 않고 알린다
  async function audio() {
    if (!ac || ac.state === 'closed') ac = new AudioContext({ latencyHint: 'interactive' });
    const c = ac, limit = performance.now() + 8000;
    if (c.state !== 'running') c.resume().catch(() => {});
    while (c.state !== 'running') {
      if (ac !== c) throw null; // 기다리는 사이 화면을 닫았다
      if (performance.now() > limit) throw new Error('소리를 켜지 못했습니다. 통화 중이 아닌지 확인하고 다시 눌러 주세요.');
      await new Promise((r) => setTimeout(r, 20));
    }
  }
  // 휴대폰은 다른 앱에 갔다 오면 소리가 멈춰 있을 수 있다
  document.addEventListener('visibilitychange', () => { if (!document.hidden && ac && ac.state !== 'running') ac.resume().catch(() => {}); });
  function source(buf, when, at, gain) {
    const s = ac.createBufferSource(), g = ac.createGain();
    s.buffer = buf; g.gain.value = gain;
    s.connect(g).connect(ac.destination);
    s.start(when + Math.max(0, -at), Math.max(0, at));
    return { s, g };
  }
  const now = () => (playing ? Math.max(0, Math.min(song.duration, playing.at + Math.max(0, (ac ? ac.currentTime : 0) - playing.t0))) : pos);

  const track = () => (song.mr ? ui.track.value : 'song'); // 들으며 부를 소리: 원곡('song')이나 MR('mr')
  const alone = (which) => which === 'song' || which === 'mr';
  const backing = (which, when, at, gain) => (which === 'mr' ? source(song.mr.buf, when, at + song.mr.skip, gain) : source(song.buf, when, at, gain));

  // which: 'song' 원곡, 'mr' 반주만, 'mine' 내 노래, 'both' 원곡과 내 노래, 'both-mr' 반주와 내 노래. end가 없으면 끝까지
  async function play(which, from, end) {
    halt();
    const want = (playing = { which, at: from, t0: Infinity, end: end ?? song.duration, nodes: [] });
    showPlay();
    try {
      // 소리는 누른 순간에 켠다. 사파리는 녹음을 읽느라 조금만 늦어도 켜 주지 않는다
      const [voice] = await Promise.all([alone(which) ? null : voiceOf(take), audio()]);
      if (playing !== want) return;
      if (!alone(which) && !voice) throw new Error('내 노래 녹음이 남아 있지 않습니다.');
      if (ui.status.classList.contains('error')) say(''); // 앞서 실패했다는 안내를 남겨 두지 않는다
      want.t0 = ac.currentTime + 0.08;
      const vol = +ui.vol.value / 100;
      if (which !== 'mine') want.nodes.push((want.song = backing(which.endsWith('mr') ? 'mr' : 'song', want.t0, from, voice ? vol * 0.7 : vol)));
      if (voice) want.nodes.push(source(voice.buf, want.t0, from - voice.start + take.cmp.lag, voice.gain));
      loop();
    } catch (e) { if (playing === want) { playing = null; showPlay(); say(why(e), true); } }
  }
  function halt() {
    if (!playing) return;
    pos = now();
    for (const n of playing.nodes) try { n.s.stop(); } catch (_) {}
    playing = null;
    showPlay(); draw();
  }
  function showPlay() {
    const on = playing && !mic ? playing.which : '';
    ui.play.textContent = alone(on) ? '멈춤' : track() === 'mr' ? 'MR 듣기' : '원곡 듣기';
    ui['hear-mine'].textContent = on === 'mine' ? '멈춤' : '내 노래 듣기';
    ui['hear-both'].textContent = on === 'both' ? '멈춤' : '원곡과 함께 듣기';
    ui['hear-mr'].textContent = on === 'both-mr' ? '멈춤' : 'MR과 함께 듣기';
  }
  function toggle(which) {
    if (mic || busy) return;
    if (playing && (playing.which === which || (alone(which) && alone(playing.which)))) { halt(); return; }
    if (alone(which)) settle();
    const [a, b] = alone(which) ? range() : [take.from, take.to], at = playing ? now() : pos;
    play(which, at > a - 0.05 && at < b - 0.3 ? at : a, b);
  }
  ui.play.onclick = () => toggle(track());
  for (const [id, which] of [['hear-mine', 'mine'], ['hear-both', 'both'], ['hear-mr', 'both-mr']]) ui[id].onclick = () => toggle(which);
  ui.track.onchange = () => {
    song.row.track = ui.track.value;
    Shelf.update(song.row);
    const was = playing;
    if (was && alone(was.which)) { halt(); play(track(), pos, was.end); } else showPlay(); // 듣던 자리에서 이어서 바꿔 들려준다
  };
  ui.vol.oninput = () => { if (playing && playing.song) playing.song.g.gain.value = +ui.vol.value / 100; };
  function seek(t) { if (mic) return; const was = playing; halt(); pos = Math.max(0, Math.min(song.duration, t)); if (was) play(was.which, pos, was.end); else { view = null; draw(); } }

  let frame = 0;
  function loop() {
    cancelAnimationFrame(frame); // 재생하는 동안 자리를 옮기면 다시 불린다. 겹쳐 돌지 않게 한다
    if (!playing) return;
    const t = now();
    if (!mic && t >= playing.end) { const back = range()[0]; halt(); pos = playing ? pos : back; draw(); return; }
    draw();
    frame = requestAnimationFrame(loop);
  }

  // ───────── 부르기 ─────────

  ui.go.onclick = () => (mic ? finish() : sing());

  async function sing() {
    if (busy || making || !song) return;
    settle(); halt();
    if (!song.notes.some((n) => n.t + n.d > range()[0] && n.t < range()[1])) { say('이 구간에서는 원곡 멜로디를 찾지 못했습니다. 노래가 나오는 곳으로 구간을 옮겨 주세요.', true); return; }
    busy = true; ui.go.disabled = true;
    const job = loading, m = { parts: [], n: 0, first: null, peak: 0 };
    try {
      await boot();
      say('마이크를 켜는 중…');
      m.stream = await openInput('mic');
      if (job !== loading) throw null; // 권한을 묻는 사이 화면을 닫았다
      await audio();
      await addRecorder(ac);
      if (job !== loading) throw null;
      const [from, to] = range(), at = Math.max(0, from - LEAD), wait = from - at < 2 ? 3 : 0.4; // 곡 첫머리부터면 3초 세고 시작한다
      const node = new AudioWorkletNode(ac, 'recorder', { numberOfInputs: 1, numberOfOutputs: 1, processorOptions: { size: 2048, stamp: true } }), mute = ac.createGain();
      mute.gain.value = 0;
      node.port.onmessage = (e) => onSound(m, e.data);
      m.input = ac.createMediaStreamSource(m.stream);
      m.input.connect(node).connect(mute).connect(ac.destination);
      m.node = node; m.from = from; m.to = to; m.at = at;
      const heard = m.stream.getAudioTracks()[0].getSettings().latency;
      m.delay = Math.min(0.5, (ac.baseLatency || 0) + (ac.outputLatency || 0) + (heard || 0.01)); // 소리가 나가고 들어오는 데 걸리는 시간. 기기가 알려 주는 값
      m.stream.getAudioTracks()[0].onended = () => { if (mic === m) finish(); };
      const t0 = ac.currentTime + wait;
      m.t0 = t0; m.began = performance.now();
      mic = m; take = scored = null; live = []; view = null;
      ui.result.hidden = true;
      playing = { which: track(), at, t0, end: to, nodes: [] };
      playing.nodes.push((playing.song = backing(track(), t0, at, +ui.vol.value / 100)));
      document.body.classList.add('sing-on');
      ui.go.textContent = '노래 끝내기';
      showPlay(); holdScreen('sing'); loop(); showTakes();
      if (window.innerWidth < 700) ui.roll.scrollIntoView({ block: 'start', behavior: 'smooth' });
    } catch (e) {
      if (m.stream) m.stream.getTracks().forEach((t) => t.stop());
      mic = null; halt();
      if (job === loading) say(why(e), true);
    } finally { busy = false; ui.go.disabled = false; }
  }

  // 마이크 소리 한 묶음(약 45ms)이 들어올 때마다
  function onSound(m, x) {
    if (mic !== m) return;
    if (x.first != null) { m.first = x.first; return; }
    m.parts.push(x); m.n += x.length;
    let peak = 0;
    for (const v of x) peak = Math.max(peak, Math.abs(v));
    m.peak = Math.max(m.peak, peak);
    const rate = ac.sampleRate, t = songAt(m, m.n) - 0.05; // 지금 귀에 들리는 원곡의 자리
    if (t > m.to + 0.8) { finish(); return; }
    const k = Math.ceil((rate * 0.085) / x.length), z = new Float32Array(k * x.length), last = m.parts.slice(-k); // 최근 85ms
    last.forEach((c, i) => z.set(c, (k - last.length + i) * x.length));
    const p = Melody.hear(z, rate);
    live.push([t, p]);
    if (t < m.from) { say(`${Math.max(1, Math.ceil(m.from - t))}초 뒤에 시작합니다`); return; }
    const want = noteAt(t), loud = peak > 0.98 ? ' · 소리가 너무 큽니다. 마이크에서 조금 떨어지세요.' : '';
    let text = `${clock(t)} 부르는 중`;
    if (want === want) text += ` · 원곡 ${noteName(want)}`;
    if (p === p) {
      text += ` · 나 ${noteName(p)}`;
      if (want === want) { const d = Melody.fold(p - want); text += Math.abs(d) < 0.4 ? ' (맞음)' : d > 0 ? ' (높음 ↑)' : ' (낮음 ↓)'; }
    }
    say(text + loud);
  }
  const noteAt = (t) => song.midi[Math.round(t / Melody.HOP)] ?? NaN; // 원곡의 그 순간 높이. 쉬는 곳과 곡이 끝난 뒤는 NaN
  // 녹음의 sample번째 소리가 원곡의 몇 초에 부른 것인지
  const songAt = (m, sample) => m.at + (m.first + sample) / ac.sampleRate - m.t0 - m.delay;

  function dropMic() {
    if (!mic) return null;
    const m = mic;
    mic = null;
    m.stream.getTracks().forEach((t) => t.stop());
    m.input.disconnect(); m.node.port.onmessage = null; m.node.disconnect();
    freeScreen('sing');
    document.body.classList.remove('sing-on');
    ui.go.textContent = '노래 시작';
    halt();
    return m;
  }

  async function finish() {
    const end = Math.min(song.duration, now()), m = dropMic();
    if (!m || m.first == null) { say('마이크에서 소리가 들어오지 않았습니다.', true); return; }
    const rate = ac.sampleRate, start = songAt(m, 0), to = Math.min(m.to, end), job = loading;
    pos = m.from; view = null; draw();
    if (to - m.from < 2.95) { say('너무 짧게 불렀습니다. 3초 이상 불러 주세요.', true); return; }
    if (m.peak < 0.004) { say('마이크에서 소리가 들어오지 않았습니다. 다른 마이크가 골라져 있지 않은지 확인해 주세요.', true); return; }
    const x = new Float32Array(m.n);
    let p = 0;
    for (const c of m.parts) { x.set(c, p); p += c.length; }
    busy = true; ui.go.disabled = true;
    try {
      const mine = song;
      const judge = () => { const copy = x.slice(); return ask({ type: 'compare', samples: copy, sampleRate: rate, start, from: m.from, to, cand: mine.cand }, [copy.buffer], (q) => { if (job === loading) say(`내 노래를 원곡과 견주는 중… ${Math.round(q * 100)}%`); }); };
      const r = await judge().catch(judge); // 애써 부른 것을 잃지 않게 한 번 더 해 본다
      if (job !== loading) return;
      if (r.silent || r.cmp.phrases.every((ph) => ph.sung < 0.15)) { say('노래하는 목소리를 찾지 못했습니다. 마이크에 조금 더 가까이서 불러 주세요.', true); return; }
      const buf = new AudioBuffer({ length: x.length, sampleRate: rate, numberOfChannels: 1 });
      buf.copyToChannel(x, 0);
      take = { id: Date.now().toString(36), songId: mine.id, at: Date.now(), from: m.from, to, start, mine: r.mine, cmp: r.cmp };
      take.voice = { buf, start, gain: Math.min(8, 0.7 / m.peak) };
      rate100(); showResult(); draw();
      say('');
      ui.result.scrollIntoView({ block: 'start', behavior: 'smooth' });
      keepTake(take);
    } catch (e) { if (job === loading) say(why(e), true); } finally { busy = false; ui.go.disabled = false; }
  }

  // 부른 결과와 녹음(mp3로 줄여서)을 보관한다
  async function keepTake(t) {
    const row = { ...t, total: scored.total, pitch: scored.pitch, time: scored.time, level: level() }, s = song.row;
    delete row.voice;
    if (scored.total > (s.best ?? -1)) { s.best = scored.total; Shelf.update(s); }
    await Shelf.addTake(row);
    showTakes();
    const kept = await encode(t).then((blob) => Shelf.addVoice(t.id, { blob, start: t.start - MP3_DELAY, gain: t.voice.gain })).catch((e) => { console.error(e); return false; });
    if (!kept && Shelf.keep && s.kept !== false && take === t && !mic && !busy) say('이번 녹음은 이 브라우저에 보관하지 못해 창을 닫으면 사라집니다. 남기려면 "내 노래 mp3로 저장"을 누르세요.');
  }
  // 내 노래를 mp3로 줄인다. 실패하면 비워 두어, 저장을 누를 때 다시 해 본다
  function encode(t) {
    return (t.mp3 ??= (async () => {
      let buf = t.voice.buf;
      if (buf.sampleRate !== 44100 && buf.sampleRate !== 48000) { // mp3가 받지 않는 표본율이면 바꿔서 넣는다
        const o = new OfflineAudioContext(1, Math.ceil(buf.duration * RATE), RATE), src = o.createBufferSource();
        src.buffer = buf; src.connect(o.destination); src.start();
        buf = await o.startRendering();
      }
      return pcmToMp3([buf.getChannelData(0)], buf.sampleRate, () => {});
    })().catch((e) => { t.mp3 = null; throw e; }));
  }
  async function voiceOf(t) {
    if (t.voice) return t.voice;
    const v = await Shelf.voice(t.id);
    if (!v) return null;
    t.voice = { buf: await new OfflineAudioContext(1, 1, RATE).decodeAudioData(await v.blob.arrayBuffer()), start: v.start, gain: v.gain };
    t.mp3 = Promise.resolve(v.blob);
    return t.voice;
  }
  ui.save.onclick = async () => {
    try {
      const t = take;
      if (!t.mp3 && !(await voiceOf(t))) throw new Error('내 노래 녹음이 남아 있지 않습니다.');
      const d = new Date(t.at);
      download(await encode(t), `${title(song)} 내 노래 ${d.getMonth() + 1}-${d.getDate()} ${d.getHours()}시${d.getMinutes()}분.mp3`);
      say('내 노래를 mp3로 내보냈습니다. 다운로드 폴더를 확인하세요.');
    } catch (e) { say(why(e), true); }
  };
  function download(blob, name) {
    const url = URL.createObjectURL(blob), a = make('a');
    a.href = url; a.download = name;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 120000);
  }

  // ───────── MR 만들기 ─────────

  const findMelody = ([left, right = null], onProgress) => ask({ type: 'guide', left, right, sampleRate: RATE }, right ? [left.buffer, right.buffer] : [left.buffer], onProgress);
  const MODEL = 'vendor/mr/UVR-MDX-NET-Inst_HQ_3.onnx', MODEL_MB = 96; // 모델과 실행기를 합친 크기

  function showMr() {
    if (!song) return;
    ui['track-row'].hidden = !song.mr || !!making; ui['hear-mr'].hidden = !song.mr;
    ui['mr-bar'].hidden = !making;
    ui['mr-go'].textContent = making ? '취소' : song.mr ? 'MR mp3로 저장' : 'MR 만들기';
    ui.go.disabled = ui.other.disabled = !!making;
    if (making) return;
    const text = song.mr ? '' : '노래에서 목소리를 빼고 반주만 남깁니다. 멜로디도 목소리에서 다시 찾아 점수가 더 정확해집니다.';
    ui['mr-text'].textContent = text;
    if (text && self.caches) caches.match(MODEL).then((hit) => { if (!hit && !making && song && !song.mr) ui['mr-text'].textContent = `${text} 처음 한 번은 약 ${MODEL_MB}MB를 내려받습니다.`; }).catch(() => {});
  }
  ui['mr-go'].onclick = () => {
    if (making) { cancelMr(); say('MR 만들기를 그만뒀습니다.'); } else if (song.mr) saveMr(); else makeMr();
  };
  function cancelMr() {
    const job = making;
    if (!job) return;
    endMr(job);
    if (job.stop) job.stop();
  }
  function endMr(job) {
    if (job.worker) job.worker.terminate(); // 모델이 쓰던 메모리를 돌려받는다
    if (making !== job) return;
    making = null;
    freeScreen('mr');
    showMr();
  }
  addEventListener('beforeunload', (e) => { if (making) { e.preventDefault(); e.returnValue = ''; } });

  const remain = (sec) => (sec >= 90 ? `약 ${Math.round(sec / 60)}분 남음` : sec >= 8 ? `약 ${Math.round(sec / 5) * 5}초 남음` : '곧 끝남');

  // 곡에서 목소리를 빼 MR을 만들고, 빼낸 목소리에서 멜로디를 다시 찾는다
  async function makeMr() {
    if (making || busy || mic || !song) return;
    const s = song, job = (making = {}), gone = () => making !== job;
    const tell = (text, part) => { if (gone()) return; ui['mr-text'].textContent = text; if (part == null) ui['mr-bar'].removeAttribute('value'); else ui['mr-bar'].value = part; };
    say(''); showMr(); holdScreen('mr'); tell('준비하는 중…');
    try {
      const w = await start('mr-worker.js?v=10', { type: 'module' });
      job.worker = w;
      if (gone()) return;
      const { back, voice, sung } = await new Promise((ok, no) => {
        let t1 = 0, note = '';
        job.stop = no;
        w.onerror = (e) => { console.error(e.message); no(new Error('MR을 만들다가 멈췄습니다. 다시 해 주세요.')); };
        w.onmessage = ({ data: m }) => {
          if (m.stage === 'done') ok(m);
          else if (m.stage === 'error') no(new Error(m.at === 'download' ? 'MR 만들기에 필요한 파일을 내려받지 못했습니다. 인터넷 연결을 확인하고 다시 해 주세요.' : '이 기기에서 MR을 만들지 못했습니다. 메모리가 모자랄 수 있으니 다른 탭과 프로그램을 닫고 다시 해 보세요.'));
          else if (m.stage === 'download') tell(`처음 한 번만 내려받는 중… ${Math.round(m.done / 1e6)} / ${Math.round(m.total / 1e6)}MB`, m.done / m.total);
          else if (m.stage === 'prepare') { note = m.gpu ? '' : ' 이 브라우저에서는 그래픽 칩을 쓸 수 없어 오래 걸립니다.'; tell('준비하는 중…' + note); }
          else {
            t1 ||= performance.now(); // 첫 토막에는 모델이 몸을 푸는 시간이 섞여 있어, 그 뒤부터 재서 남은 시간을 셈한다
            const time = m.done > 1 ? ` · ${remain(((performance.now() - t1) / 1000 / (m.done - 1)) * (m.total - m.done))}` : '';
            tell(`목소리를 빼는 중… ${Math.round((100 * m.done) / m.total)}%${time}${note && '.'}${note}`, m.done / m.total);
          }
        };
        const sound = channels(s.buf);
        w.postMessage({ sound }, sound.map((x) => x.buffer));
      });
      w.terminate();
      const mr = { buf: new AudioBuffer({ length: back[0].length, sampleRate: RATE, numberOfChannels: back.length }), skip: 0 };
      back.forEach((x, c) => mr.buf.copyToChannel(x, c));
      const [g, file] = await Promise.all([
        sung && findMelody(voice, (p) => tell(`목소리에서 멜로디를 다시 찾는 중… ${Math.round(p * 100)}%`, p)), // 노래가 없는 곡이면 전에 찾은 멜로디를 그대로 쓴다
        mrFile(mr).catch((e) => { console.error(e); return null; }), // 못 바꿔도 이번에는 들을 수 있고, 저장을 누르면 다시 해 본다
      ]);
      if (gone()) return;
      tell('마무리하는 중…');
      const found = !!g && Melody.notesOf(g.midi).length >= 3;
      let again = 0;
      if (found) {
        const melody = { v: 1, voiced: true, midi: g.midi, cand: g.cand };
        useMelody(s, melody);
        await Shelf.addGuide(s.id, melody);
        again = await rejudge(s);
      }
      s.row.track = 'mr'; s.mr = mr;
      const kept = !!file && (await keepMr(s, file));
      Shelf.update(s.row);
      if (song !== s) return;
      ui.track.value = 'mr';
      if (!playing) view = null;
      showPlay(); draw(); showTakes();
      say((found ? 'MR을 만들었습니다. 멜로디도 목소리에서 다시 찾았습니다.' : 'MR을 만들었습니다. 이 음원에서는 목소리를 찾지 못해 멜로디는 그대로 두었습니다.') + (again ? ` 전에 부른 ${again}번도 새 멜로디로 다시 매겼습니다.` : '')
        + (!kept && Shelf.keep && s.row.kept !== false ? ' 이 브라우저에 보관하지 못했으니, 필요하면 mp3로 저장해 두세요.' : ''));
    } catch (e) { if (e && !gone()) say(why(e), true); } finally { endMr(job); }
  }
  // 전에 부른 것도 새 멜로디로 다시 매긴다. 내 목소리의 높이 줄을 남겨 두었으므로 다시 부르지 않아도 된다
  async function rejudge(s) {
    let n = 0, best = null;
    for (const t of await Shelf.takes(s.id)) {
      const cmp = await ask({ type: 'again', cand: s.cand, mine: t.mine, start: t.start, from: t.from, to: t.to }), r = Melody.score(cmp, t.level);
      if (r.total != null) { Object.assign(t, { cmp, total: r.total, pitch: r.pitch, time: r.time }); await Shelf.updateTake(t); n++; } // 새 멜로디에 음이 없는 대목이면 그대로 둔다
      if (t.total != null) best = Math.max(best ?? 0, t.total);
      if (take && take.id === t.id) { take.cmp = t.cmp; rate100(); showResult(); }
    }
    if (best != null) s.row.best = best;
    return n;
  }
  // MR을 mp3로 줄인다. 보관과 저장에 함께 쓴다
  function mrFile(mr) {
    return (mr.file ??= pcmToMp3(Array.from({ length: mr.buf.numberOfChannels }, (_, c) => mr.buf.getChannelData(c)), RATE, () => {}).catch((e) => { mr.file = null; throw e; }));
  }
  async function keepMr(s, file) {
    const kept = await Shelf.addMr(s.id, file);
    if (kept || s.row.kept === false) s.row.mr = file.size; // 보관함 목록에 보일 크기
    return kept;
  }
  async function savedMr(row) {
    const m = await Shelf.mr(row.id);
    if (m) try { return { buf: await decode(m.blob), skip: MP3_DELAY, file: Promise.resolve(m.blob) }; } catch (e) { console.error(e); }
    delete row.mr; // 지워졌거나 열리지 않으면 다시 만들 수 있게 한다
    return null;
  }
  async function saveMr() {
    try {
      const s = song, file = await mrFile(s.mr);
      download(file, `${title(s)} MR.mp3`);
      say('MR을 mp3로 내보냈습니다. 다운로드 폴더를 확인하세요.');
      if (!s.row.mr) { await keepMr(s, file); Shelf.update(s.row); } // 만들 때 보관하지 못했으면 지금 한다
    } catch (e) { say(why(e), true); }
  }

  // ───────── 결과 ─────────

  const rate100 = () => { scored = take ? Melody.score(take.cmp, level()) : null; };
  for (const k of ['pitch', 'time']) {
    const s = ui['level-' + k], key = 'soundchecker.level.' + k;
    try { const v = localStorage.getItem(key); if (v && Melody.LEVELS[k][v]) s.value = v; } catch (_) {}
    s.onchange = () => { try { localStorage.setItem(key, s.value); } catch (_) {} if (take) { rate100(); showResult(); draw(); } };
  }

  const cents = (c) => `${Math.abs(c)}센트 ${c > 0 ? '높음' : '낮음'}`;
  const sec = (v) => `${Math.abs(v).toFixed(2)}초 ${v > 0 ? '늦음' : '빠름'}`;
  const mid = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];

  function advice() {
    const c = take.cmp, out = [], sung = scored.phrases.filter((p) => !p.quiet), offs = sung.flatMap((p) => p.notes).filter((n) => !n.miss).map((n) => n.cents);
    const lean = offs.length > 4 ? mid(offs) : 0, even = offs.length > 4 && mid(offs.map((v) => Math.abs(v - lean))) < 40; // 전체가 한쪽으로 고르게 치우쳤는지
    if (scored.pitch < 30 && !even) out.push('원곡 멜로디와 많이 다릅니다. 부른 대목이 맞다면, 앱이 반주를 멜로디로 잘못 따라갔을 수 있습니다. 그래프의 막대가 실제 노래와 맞는지 확인해 주세요.' + (song.voiced ? '' : ' MR을 만들면 목소리에서 멜로디를 다시 찾습니다.'));
    if (c.oct) out.push(`원곡보다 ${Math.abs(c.oct / 12) > 1 ? Math.abs(c.oct / 12) : '한'} 옥타브 ${c.oct > 0 ? '높게' : '낮게'} 불러서, 옥타브를 맞춰 견줬습니다.`);
    if (even && Math.abs(lean) >= 15) out.push(`음정이 전체로 ${Math.abs(lean)}센트쯤 ${lean > 0 ? '높습니다' : '낮습니다'} (100센트가 반음).`);
    if (Math.abs(c.lag) >= 0.12) out.push(`전체로 ${sec(c.lag)}. 이어폰과 마이크의 지연이 섞인 값이라 점수에서는 뺐습니다.`);
    const third = Math.floor(sung.length / 3);
    if (third >= 3) { // 한두 대목만 늦은 것을 전체의 흐름으로 보지 않게 충분히 길 때만 말한다
      const d = mid(sung.slice(-third).map((p) => p.late)) - mid(sung.slice(0, third).map((p) => p.late)); if (Math.abs(d) >= 0.1) out.push(`뒤로 갈수록 박자가 ${d > 0 ? '늦어졌습니다' : '빨라졌습니다'} (${Math.abs(d).toFixed(2)}초).`); }
    if (scored.missed) out.push(`부르지 않았거나 소리가 작아 놓친 음이 ${scored.missed}개 있습니다.`);
    const quiet = scored.phrases.length - sung.length;
    if (quiet) out.push(`통째로 부르지 않은 대목 ${quiet}곳은 간주로 보고 점수에서 뺐습니다.`);
    return out;
  }
  function phraseText(p) {
    const bad = p.notes.filter((n) => n.miss || n.p < 0.6).sort((a, b) => a.p * 2 - a.w - (b.p * 2 - b.w)).slice(0, 3).sort((a, b) => a.t - b.t);
    const out = bad.map((n) => (n.miss ? `${noteName(n.pitch)} 놓침` : `${noteName(n.pitch)} ${cents(n.worst)}`));
    if (Math.abs(p.late) >= 0.06 && p.time < 85) out.unshift(`대목 전체가 ${sec(p.late)}`);
    else if (p.time != null && p.time < 70) out.push('들어가는 박자가 들쭉날쭉함');
    return out.join(', ') || '조금씩 어긋남';
  }

  function showResult() {
    ui.result.hidden = !scored;
    if (!scored) return;
    ui.total.textContent = scored.total;
    ui.bars.replaceChildren(...[['음정', scored.pitch], ['박자', scored.time]].flatMap(([k, v]) => { const bar = make('i'); bar.style.setProperty('--v', v ?? 0); return [make('dt', '', k), bar, make('dd', '', v == null ? '–' : String(v))]; }));
    ui.summary.textContent = `${clock(take.from)}~${clock(take.to)} · 음 ${scored.count}개 가운데 ${scored.right}개가 맞았습니다`;
    ui.advice.replaceChildren(...advice().map((t) => make('li', '', t)));
    const weak = scored.phrases.filter((p) => !p.quiet && p.total < 85).sort((a, b) => a.total - b.total).slice(0, 6);
    ui['weak-head'].textContent = weak.length ? '더 연습할 대목' : '크게 틀린 대목이 없습니다';
    ui.weak.replaceChildren(...weak.map((p) => {
      const li = make('li'), head = make('div', 'weak-head'), acts = make('div', 'acts'), a = Math.max(0, p.from - 0.3), b = Math.min(song.duration, p.to + 0.3);
      head.append(make('b', '', `${clock(p.from)}~${clock(p.to)}`), make('span', 'hint', `음정 ${p.pitch}${p.time == null ? '' : ` · 박자 ${p.time}`}`));
      for (const [label, which] of [['원곡', 'song'], ['내 노래', 'mine'], ['함께', 'both']]) { const x = make('button', 'small', label); x.setAttribute('aria-label', `${clock(p.from)} 대목 ${label} 듣기`); x.onclick = () => { if (!mic && !busy) play(which, a, b); }; acts.append(x); }
      const again = make('button', 'small', '이 대목만 연습');
      again.onclick = () => { if (mic || busy) return; halt(); setRange(a, b); seek(a); ui.roll.scrollIntoView({ block: 'center', behavior: 'smooth' }); say('구간을 이 대목으로 맞췄습니다. "노래 시작"을 누르세요.'); };
      acts.append(again);
      li.append(head, make('p', '', phraseText(p)), acts);
      return li;
    }));
  }

  let shown = 30; // 한 번에 보이는 개수
  async function showTakes() {
    const id = song && song.id, list = id ? await Shelf.takes(id) : [];
    if (!song || song.id !== id) return;
    ui['takes-box'].hidden = !list.length; // 부르는 동안에는 CSS가 가린다
    const name = { easy: '쉬움', normal: '보통', hard: '엄격' };
    ui.takes.replaceChildren(...list.slice(0, shown).map((t) => {
      const li = make('li'), d = new Date(t.at), text = make('div', 'song-text'), acts = make('div', 'acts');
      if (take && take.id === t.id) li.classList.add('selected');
      text.append(make('b', '', `${t.total}점`), make('span', 'hint', `${d.getMonth() + 1}월 ${d.getDate()}일 ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')} · ${clock(t.from)}~${clock(t.to)} · 음정 ${t.pitch} 박자 ${t.time ?? '–'} · 난이도 ${name[t.level.pitch]}/${name[t.level.time]}`));
      const see = make('button', 'small', '보기'), del = make('button', 'small', '삭제');
      see.onclick = () => { if (mic || busy) return; halt(); take = { ...t }; live = []; rate100(); setRange(t.from, t.to); seek(t.from); showResult(); showTakes(); ui.result.scrollIntoView({ block: 'start', behavior: 'smooth' }); };
      del.onclick = async () => { if (!confirm('이 연습 기록과 녹음을 지울까요? 되돌릴 수 없습니다.')) return; await Shelf.removeTake(t.id); if (take && take.id === t.id) { halt(); take = scored = null; showResult(); draw(); } showTakes(); };
      acts.append(see, del);
      li.append(text, acts);
      return li;
    }));
    if (list.length > shown) {
      const li = make('li'), more = make('button', 'small', `이전 기록 ${list.length - shown}개 더 보기`);
      more.onclick = () => { shown += 100; showTakes(); };
      li.append(more);
      ui.takes.append(li);
    }
  }

  // ───────── 그림 ─────────

  const PX = 70; // 1초의 너비
  function fit(canvas) {
    const r = window.devicePixelRatio || 1, w = canvas.clientWidth, h = canvas.clientHeight;
    if (canvas.width !== Math.round(w * r) || canvas.height !== Math.round(h * r)) { canvas.width = Math.round(w * r); canvas.height = Math.round(h * r); }
    const g = canvas.getContext('2d');
    g.setTransform(r, 0, 0, r, 0, 0); g.clearRect(0, 0, w, h);
    return { g, w, h };
  }
  const clampView = (v, w) => Math.max(-0.5, Math.min(v, Math.max(-0.5, song.duration - w / PX + 0.5)));

  function draw() {
    if (!song || $('sing').hidden) return;
    const css = getComputedStyle(document.body), c = (n) => css.getPropertyValue(n).trim(), t = now(), color = { line: c('--line'), muted: c('--muted'), text: c('--text'), good: c('--good'), mid: c('--mid'), low: c('--low'), me: c('--me') };
    ui.now.textContent = `${clock(t)} / ${clock(song.duration)}`;
    const { g, w, h } = fit(ui.roll);
    if (playing || view == null) view = clampView(t - (w / PX) * 0.35, w);
    view = clampView(view, w);
    const X = (s) => (s - view) * PX, rows = song.hi - song.lo, Y = (m) => h - 4 - ((m - song.lo) / rows) * (h - 8), [a, b] = range(), end = view + w / PX, tall = Math.max(5, Math.min(12, h / rows));
    // 구간 밖은 어둡게, 옥타브마다 줄과 음이름
    g.fillStyle = color.muted; g.globalAlpha = 0.1;
    if (X(a) > 0) g.fillRect(0, 0, X(a), h);
    if (X(b) < w) g.fillRect(X(b), 0, w - X(b), h);
    g.globalAlpha = 1; g.font = '11px sans-serif'; g.textBaseline = 'middle'; g.lineWidth = 1;
    for (let m = song.lo; m <= song.hi; m++) {
      const pc = ((m % 12) + 12) % 12;
      if (![0, 2, 4, 5, 7, 9, 11].includes(pc)) continue;
      g.strokeStyle = color.line; g.globalAlpha = pc === 0 ? 1 : 0.45;
      g.beginPath(); g.moveTo(0, Y(m)); g.lineTo(w, Y(m)); g.stroke();
      if (pc === 0 || pc === 7 || pc === 4) { g.globalAlpha = 1; g.fillStyle = color.muted; g.fillText(noteName(m), 4, Y(m) - 6); }
    }
    g.globalAlpha = 1;
    // 원곡의 음. 부른 뒤에는 맞은 정도로 색을 입힌다
    const bar = (n, fill, alpha) => { const x = X(n.t); if (x > w || x + n.d * PX < 0) return; g.fillStyle = fill; g.globalAlpha = alpha; g.beginPath(); g.roundRect(x, Y(n.pitch) - tall / 2, Math.max(3, n.d * PX - 1), tall, 3); g.fill(); };
    const inTake = (n) => scored && n.t + n.d > take.from && n.t < take.to;
    for (const n of song.notes) if (n.t < end && n.t + n.d > view && !inTake(n)) bar(n, color.muted, 0.55);
    if (scored) for (const p of scored.phrases) {
      if (p.from > end || p.to < view) continue;
      for (const n of p.notes) { const v = p.quiet ? null : Math.min(n.p, 0.4 + 0.6 * (n.t01 ?? 1)); bar(n, v == null ? color.muted : v >= 0.75 ? color.good : v >= 0.4 ? color.mid : color.low, v == null ? 0.55 : 0.75); }
    }
    // 내 목소리. 옥타브가 다르면 원곡 가까이로 옮겨 그린다
    g.globalAlpha = 1; g.strokeStyle = color.me; g.lineWidth = 2.5; g.lineJoin = 'round'; g.beginPath();
    const center = (song.lo + song.hi) / 2, near = (m, s) => { const r = noteAt(s), to = r === r ? r : center; return m - 12 * Math.round((m - to) / 12); };
    let pen = null;
    const point = (s, m) => {
      if (m !== m) { pen = null; return; }
      const y = Y(scored ? m - take.cmp.oct : near(m, s)), x = X(s);
      if (pen != null && Math.abs(pen - y) < h / 3) g.lineTo(x, y); else g.moveTo(x, y);
      pen = y;
    };
    if (scored) { const s0 = take.start - take.cmp.lag; for (let i = Math.max(0, Math.floor((view - s0) / Melody.HOP)); i < take.mine.length && s0 + i * Melody.HOP < end; i += 2) point(s0 + i * Melody.HOP, take.mine[i]); }
    else for (const [s, m] of live) if (s > view - 1) point(s, m);
    g.stroke();
    g.strokeStyle = color.text; g.lineWidth = 1.5; g.beginPath(); g.moveTo(X(t), 0); g.lineTo(X(t), h); g.stroke();
    if (mic && t < mic.from + 0.05) { const left = Math.ceil(mic.t0 + mic.from - mic.at - ac.currentTime); if (left > 0) { g.fillStyle = color.text; g.font = '700 40px sans-serif'; g.textAlign = 'center'; g.fillText(String(left), w / 2, h / 2); g.textAlign = 'left'; } }

    // 곡 전체 지도
    const o = fit(ui.map), S = (s) => (s / song.duration) * o.w;
    o.g.fillStyle = color.me; o.g.globalAlpha = 0.18; o.g.fillRect(S(a), 0, S(b) - S(a), o.h);
    o.g.globalAlpha = 0.8; o.g.fillStyle = color.muted;
    for (const n of song.notes) o.g.fillRect(S(n.t), o.h - 3 - ((n.pitch - song.lo) / rows) * (o.h - 6), Math.max(1, S(n.d)), 1.5);
    if (scored) for (const p of scored.phrases) { if (p.quiet) continue; o.g.fillStyle = p.total >= 75 ? color.good : p.total >= 45 ? color.mid : color.low; o.g.fillRect(S(p.from), o.h - 3, S(p.to - p.from), 3); }
    o.g.globalAlpha = 1; o.g.fillStyle = color.text; o.g.fillRect(S(t) - 1, 0, 2, o.h);
  }

  // 그림을 끌면 옆으로 움직이고, 누르면 그 자리로 간다
  let drag = null;
  ui.roll.onpointerdown = (e) => { if (mic) return; drag = { x: e.clientX, view, moved: false }; ui.roll.setPointerCapture(e.pointerId); };
  ui.roll.onpointermove = (e) => { if (!drag || playing) return; const d = e.clientX - drag.x; if (Math.abs(d) > 4) drag.moved = true; if (drag.moved) { view = drag.view - d / PX; draw(); } };
  ui.roll.onpointerup = (e) => { const d = drag; drag = null; if (d && !d.moved) seek(view + (e.clientX - ui.roll.getBoundingClientRect().left) / PX); };
  ui.roll.onpointercancel = () => { drag = null; };
  ui.map.onclick = (e) => { const r = ui.map.getBoundingClientRect(); seek(((e.clientX - r.left) / r.width) * song.duration); };
  addEventListener('resize', draw);
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', draw);

  // 부르는 동안 오디오 시계가 멈추면(장치가 끊겼을 때) 알리고 끝낸다
  setInterval(() => {
    if (mic && ac.currentTime < mic.t0 && performance.now() - mic.began > 8000) { dropMic(); say('오디오 장치가 응답하지 않습니다. 이어폰 연결을 확인하고 다시 시도해 주세요.', true); }
  }, 1000);

  return { open, close, load, get state() { return { song, take, scored, mic, playing, ac, live, making }; } };
})();
