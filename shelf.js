// 이 브라우저 안의 보관함(IndexedDB). 음원 파일, 찾아 둔 멜로디, 연습 기록과 내 노래 녹음을 둔다. 서버로는 보내지 않는다.
// 보관을 끄거나 브라우저가 막으면 메모리에만 두고, 창을 닫으면 사라진다.
const Shelf = (() => {
  const NAMES = ['songs', 'files', 'guides', 'takes', 'voices']; // 곡 정보, 음원 파일(MR은 '곡/mr'), 멜로디, 연습 결과, 내 노래 녹음
  const KEEP_KEY = 'soundchecker.keepSongs';
  const memory = Object.fromEntries(NAMES.map((n) => [n, new Map()]));
  const same = (a, b) => a.name === b.name && a.size === b.size;
  let opening = null, asked = false;

  let keep = true;
  try { keep = localStorage.getItem(KEEP_KEY) !== 'no'; } catch (_) {}

  function open() {
    if (!opening) {
      opening = new Promise((resolve, reject) => {
        const r = indexedDB.open('tonic-shelf', 1);
        r.onupgradeneeded = () => { for (const n of NAMES) r.result.createObjectStore(n, { keyPath: 'id' }); };
        r.onsuccess = () => { r.result.onversionchange = () => { r.result.close(); opening = null; }; resolve(r.result); };
        r.onerror = () => reject(r.error);
      });
      opening.catch(() => { opening = null; });
    }
    return opening;
  }
  // work(이름 → 저장소)가 돌려준 요청의 결과를, 기록이 끝난 뒤에 넘겨준다
  async function run(mode, names, work) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const t = db.transaction(names, mode), req = work((n) => t.objectStore(n));
      t.oncomplete = () => resolve(req && req.result);
      t.onerror = t.onabort = () => reject(t.error || new Error('보관하지 못했습니다.'));
    });
  }
  async function get(name, id) {
    if (memory[name].has(id)) return memory[name].get(id);
    try { return await run('readonly', [name], (s) => s(name).get(id)); } catch (_) { return undefined; }
  }
  async function all(name) {
    let list = [];
    try { list = await run('readonly', [name], (s) => s(name).getAll()); } catch (_) {}
    return [...list, ...memory[name].values()];
  }
  // 여러 저장소에 한꺼번에 넣는다. 브라우저에 남기지 못했으면 메모리에 두고 false를 돌려준다
  async function put(rows, toDisk = keep) {
    if (toDisk) {
      try {
        await run('readwrite', Object.keys(rows), (s) => { for (const n in rows) s(n).put(rows[n]); });
        if (!asked && navigator.storage && navigator.storage.persist) { asked = true; navigator.storage.persist().catch(() => {}); } // 자리가 모자랄 때 멋대로 지우지 말아 달라고 부탁한다
        return true;
      } catch (err) { console.error(err); }
    }
    for (const n in rows) memory[n].set(rows[n].id, rows[n]);
    return false;
  }

  return {
    get keep() { return keep; },
    set keep(v) { keep = v; try { localStorage.setItem(KEEP_KEY, v ? 'yes' : 'no'); } catch (_) {} },

    songs: async () => (await all('songs')).sort((a, b) => b.usedAt - a.usedAt),
    // 음원을 넣는다. 이름과 크기가 같은 것이 있으면 그것을 쓴다. kind: 'file'(연 파일) 또는 'rec'(녹음)
    async add(blob, name, kind) {
      const now = Date.now(), old = (await all('songs')).find((s) => same(s, { name, size: blob.size }));
      if (old) { old.usedAt = now; await put({ songs: old }, !memory.songs.has(old.id)); return old; }
      const song = { id: now.toString(36) + Math.random().toString(36).slice(2, 7), name, kind, size: blob.size, at: now, usedAt: now };
      song.kept = keep;
      if (!(await put({ songs: song, files: { id: song.id, blob } }))) song.kept = false;
      return song;
    },
    update: (song) => put({ songs: song }, !memory.songs.has(song.id)),
    file: async (id) => { const f = await get('files', id); return f && f.blob; },
    mr: (id) => get('files', id + '/mr'),
    addMr: (id, blob) => put({ files: { id: id + '/mr', blob } }, keep && !memory.songs.has(id)),
    guide: (id) => get('guides', id),
    addGuide: (id, guide) => put({ guides: { id, ...guide } }, !memory.songs.has(id)),
    takes: async (songId) => (await all('takes')).filter((t) => t.songId === songId).sort((a, b) => b.at - a.at),
    addTake: (take, voice) => put({ takes: take, ...(voice ? { voices: { id: take.id, ...voice } } : {}) }, keep && !memory.songs.has(take.songId)),
    updateTake: (take) => put({ takes: take }, !memory.takes.has(take.id)),
    voice: (id) => get('voices', id),
    async removeTake(id) {
      for (const n of ['takes', 'voices']) memory[n].delete(id);
      await run('readwrite', ['takes', 'voices'], (s) => { s('takes').delete(id); s('voices').delete(id); }).catch(() => {});
    },
    async removeSong(id) {
      const takes = (await all('takes')).filter((t) => t.songId === id).map((t) => t.id);
      for (const n of ['songs', 'files', 'guides']) memory[n].delete(id);
      memory.files.delete(id + '/mr');
      for (const t of takes) { memory.takes.delete(t); memory.voices.delete(t); }
      await run('readwrite', NAMES, (s) => {
        for (const n of ['songs', 'files', 'guides']) s(n).delete(id);
        s('files').delete(id + '/mr');
        for (const t of takes) { s('takes').delete(t); s('voices').delete(t); }
      });
    },
  };
})();
