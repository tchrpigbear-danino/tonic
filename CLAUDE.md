# Tonic — 작업 안내

재생 중인 음악을 듣고 키·BPM·코드를 알려 주는 정적 웹앱. 답변은 한국어로 한다.
**작업을 시작하기 전에 [HANDOFF.md](HANDOFF.md)를 읽는다.** 구조, 결정한 것과 그 이유, 한계, 다음 할 일이 있다.

- `main`에 푸시하면 1분 안에 실제 사이트에 반영된다. 푸시 전에 `npm test`(엔진이나 `melody.js`를 고쳤으면 `npm test -- --real`)를 돌리고 브라우저에서 확인한다.
- JS 파일을 고치면 `?v=N`을 모든 곳에서 함께 올린다: `index.html`, `app.js`(워커·워클릿·mp3 워커), `sing.js`(워커·MR 워커·워클릿), `sing-worker.js`(melody.js), `mr-worker.js`(mr-core.js), `worker.js`(engine.js), `test.html`, `test.js`.
- `deploy/sync.sh`와 `Dockerfile`은 푸시만으로 반영되지 않는다. Coolify에서 Redeploy가 필요하다.
- 이 저장소는 공개다. 서버 주소, 이메일, 음원 파일을 커밋하지 않는다. 그런 정보는 git에서 제외된 `CLAUDE.local.md`와 `samples/`에 둔다.
