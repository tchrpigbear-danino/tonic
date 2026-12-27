# 인수인계 (2026-12-28 기준)

사이트: https://tonic.tchrpigbear.com · 정확도 시험: https://tonic.tchrpigbear.com/test.html

## 이어서 시작하는 법

```
git clone https://github.com/tchrpigbear-danino/tonic
cd tonic
npm install
npm test
npm start        # http://localhost:5173
```

git에 없는 것은 따로 옮겨야 한다: `CLAUDE.local.md`(서버 정보), `samples/`(시험 음원), `.claude/launch.json`(미리보기 설정). 같은 컴퓨터의 같은 폴더에서 이어 가면 그대로 있다.
`npm run accuracy`와 `npm test -- --real`에는 ffmpeg가 필요하다.

## 구조

| 파일 | 역할 |
|---|---|
| `index.html`, `app.js` | 화면, 듣기·녹음·파일 분석·비교·기록 |
| `music.js` | 음이름, 조표, 코드, 5도권 원판, 으뜸화음 재생 |
| `recorder-worklet.js` | 오디오 입력 수집 |
| `worker.js` → `engine.js` | 분석. `engine.js`는 브라우저와 Node 시험이 함께 쓴다 |
| `mp3-worker.js` | 녹음을 mp3로 바꾸는 워커 |
| `sing.js`, `sing-worker.js` | 노래 연습 화면과 그 계산을 돌리는 워커 |
| `melody.js` | 노래 연습 계산: 원곡 멜로디 찾기, 내 음높이 재기, 견주기, 점수. 화면·워커·Node 시험이 함께 쓴다 |
| `shelf.js` | 브라우저 안 보관함(IndexedDB `tonic-shelf`): 음원, 멜로디, 연습 결과, 내 노래 녹음 |
| `vendor/` | essentia.js 0.1.3 (AGPL-3.0), lamejs 1.2.7 (LGPL-3.0) |
| `test.html`, `test.js` | 브라우저용 정확도 채점 |
| `tools/regression.js` | 엔진과 mp3 변환 회귀 시험 (`npm test`) |
| `tools/singer.js` | 노래 연습 시험에 쓰는 합성 노래와 반주 |
| `tools/accuracy.js` | 곡 묶음 적중률 측정 (`npm run accuracy`) |
| `tools/mkicon.py` | 앱 아이콘 PNG 생성 (`python3 tools/mkicon.py icons`) |
| `deploy/`, `Dockerfile` | nginx 설정과 자동 반영 스크립트 |

키 기록은 브라우저 localStorage(`soundchecker.v1`)에, 음원과 연습 기록은 IndexedDB에만 있다. 서버에는 아무것도 저장하지 않는다.

## 분석 방식

- 소리를 약 11kHz로 줄여 곡 처음부터 누적하고(최대 10분, 넘으면 앞을 버림), 판정 기준 4개(`bgate`, `edma`, `temperley`, `shaath`)가 투표한다. 동률이면 베이스로 가른다.
- **5도 보정**: 5도 이웃 키의 음계가 0.02 이상 더 잘 맞으면 그쪽으로 고친다.
- **튜닝 보정**: 8초 이상 들은 뒤 표준(A=440Hz)에서 벗어난 정도를 재고, 10센트 이상 벌어지면 기준음을 옮겨 전체를 다시 분석한다.
- **전조**: 10초마다 직전 30초의 키를 재서, 새 음계가 2번 연속 나오고 0.04 이상 더 잘 맞을 때만 인정한다. 15초 미만 구간은 버린다. 이 기준값들은 실제 곡 하나와 합성음으로 맞춘 것이다.
- **코드**: 장·단 3화음만 본다. 참고용이며 악보와 대조한 적은 없다.

## 녹음 저장

- `MediaRecorder`로 녹음하고, 끝나면 브라우저에서 풀어 `mp3-worker.js`로 다시 압축한다(스테레오 192kbps, 모노 128kbps). 10분 녹음에 약 22초 걸렸다(Mac).
- 형식은 mp3(기본)와 원본 중에서 고르고 브라우저 `soundchecker.recFormat`에 기억한다. 변환에 실패하면 녹음을 잃지 않도록 원본으로 저장한다.
- 긴 녹음은 변환할 때 메모리를 많이 쓴다(30분 스테레오가 약 640MB). 휴대폰에서 문제가 되면 듣는 동안 바로 압축하는 방식으로 바꾼다.

## 노래 연습

- 원곡과 마이크를 같은 AudioContext 시계로 돌려서 어긋남을 안다. 기기가 알려 주는 지연을 먼저 빼고, 남는 전체 지연은 `compare`가 재서 점수에서 빼고 말로만 알려 준다(정말로 전체가 늦은 것과 구별하지 못한다).
- **멜로디 찾기**는 `daegum`(같은 만든이의 대금 앱)의 배음 추적기를 노래 음역으로 바꾼 것이다. essentia의 PredominantPitchMelodia보다 합성 시험에서 훨씬 정확했다(보컬과 반주가 비슷한 크기일 때 90% 안팎 대 14~89%). 스테레오면 가운데 소리를 더 믿고, 둘레 12초의 음역에서 멀리 떨어진 후보를 덜 믿는다.
- 견줄 때는 **내가 부른 높이를 조금 참고해 원곡 멜로디를 다시 따라간다**(`walk`의 `hint`). 후보가 엇비슷할 때만 바뀐다. 잘 부른 사람을 틀렸다고 하는 일을 줄이려는 것이고, 대신 화음의 다른 음을 부른 실수를 놓칠 수 있다.
- 옥타브 차이는 틀린 것으로 보지 않는다. 통째로 부르지 않은 소절은 간주로 보고 점수에서 뺀다.
- 난이도는 `melody.js`의 `LEVELS`. 음정과 박자를 따로 고르고, `compare`가 잰 값에 `score`만 다시 매기므로 부른 뒤에도 바꿀 수 있다. 총점은 음정 × (0.6 + 0.4 × 박자)라서 엉뚱한 노래가 박자로 점수를 얻지 못한다.
- 합성 시험: 잘 부르면 음정 99~100·박자 100, 심은 0.35초 늦은 소절과 80센트 낮은 소절을 모두 찾고, 다른 노래는 5~12점. **실제 곡과 실제 목소리로는 확인하지 못했다.** 실제 곡 하나에서 멜로디 선을 보니 음의 91%가 그 곡의 음계 안이었지만 반주로 튀는 곳이 있었다.
- **녹음의 첫 소리 시각은 첫 묶음이 다 찼을 때 거꾸로 센다**(`recorder-worklet.js`). Chrome은 워클릿이 처음 불릴 때 `currentFrame`으로 파일을 받기 시작한 때의 값을 준다. 로컬에서는 표가 나지 않고 실제 사이트에서만 접속 후 첫 노래가 0.5~1초 밀렸다.
- 구간의 분·초 칸은 두 칸을 모두 떠나거나 Enter를 누를 때 적용한다. 분만 넣은 상태에서 적용하면 반대쪽 끝이 밀린다. 칸을 떠난 신호(`focusout`)가 오지 않을 때가 있어, 재생과 노래를 시작할 때도 `settle()`로 남은 값을 적용한다.
- 워커 파일은 받다가 끊기면 세 번까지 다시 받는다. 채점 워커는 부르기 전에 켜 둔다. 다 부르고 나서 결과를 잃지 않게 하려는 것이다.
- 보관을 끄면(`soundchecker.keepSongs`) 메모리에만 둔다. "기록 내보내기"에는 음원과 연습 기록이 들어가지 않는다.

## 결정한 것

- 사이트는 **공개로 유지**한다. 접속 제한(Cloudflare Access)은 검토 후 쓰지 않기로 했다.
- F♯ major의 나란한조는 **D♯m**으로 표기한다(E♭m 아님). 앱 전체에서 단조 3번 음은 D♯이다.
- Coolify 관리 화면은 인터넷에 열지 않고 API도 꺼 둔다. 그래서 웹훅 대신 컨테이너가 1분마다 `main`을 확인한다.
- 곡 제목 자동 인식(외부 서비스 필요)과 기기 간 동기화(서버·로그인 필요)는 권하지 않는 것으로 제안했다.

## 배포할 때 주의할 점

- Coolify의 "Redirect HTTP to HTTPS"는 **Disabled**여야 한다. 켜면 터널 뒤에서 무한 리다이렉트가 생긴다. HTTPS 전환은 `deploy/nginx.conf`가 한다.
- `/` 이하 응답은 `Cache-Control: private, no-cache`여야 한다. `private`이 빠지면 Cloudflare가 JS를 4시간 캐시해서 새 HTML과 옛 JS가 섞인다.
- `vendor/`는 30일 캐시된다. 엔진 버전을 바꾸면 주소에 버전을 붙여야 한다.
- 저장소에서 지운 파일은 Redeploy 전까지 서버에 남는다.
- CSP의 `unsafe-eval`은 essentia.js 때문에 필요하다.
- 콘솔의 `static.cloudflareinsights.com` 차단 오류는 Cloudflare가 끼워 넣는 통계 스크립트가 막힌 것이며 동작에 영향이 없다.
- 파일을 늦게 받을 때만 나타나는 문제가 있다. 푸시한 뒤 실제 사이트를 새로 고치고 **첫 동작**부터 확인한다.

## 아직 확인하지 못한 것

- 실제 마이크와 Chrome 탭 소리로 듣기 (자동 시험은 합성 소리로 했다)
- iPhone/Safari: 녹음, mp3 변환(특히 긴 녹음의 메모리), 파일 저장, 파일 형식, 홈 화면 추가
- 노래 연습: 실제 이어폰과 마이크(블루투스 지연 포함), 실제 노래의 멜로디가 얼마나 맞는지, iPhone·iPad
- 녹음·내보내기 파일이 실제로 다운로드 폴더에 저장되는지, 복사 버튼
- 실제로 다르게 튜닝된 음원 (한 곡을 옮겨 만든 것으로만 시험했다)

## 다음 할 일

1. **실제 적중률 측정 (진행 중, 곡을 기다리는 상태)**: 키를 아는 곡 20~30개를 `samples/`에 넣고 `samples/answers.csv`에 `파일이름,키`를 적은 뒤 `npm run accuracy`. 틀린 유형을 보고 엔진을 조정한다. 도구는 준비됐고, 실제 곡으로 확인한 것은 B major 한 곡뿐이다.
2. 노래 연습을 실제 곡으로 써 보고 `melody.js`의 값(`WIN`, `DECAY`, `GAMMA`, `push`, `LEVELS`)을 다시 고른다. 멜로디가 자주 틀리면 아래 "MR 만들기"의 보컬 분리를 멜로디 찾기에도 쓴다
3. 작은 기능 후보: 튜너, 메트로놈·탭 템포·BPM 절반/두 배, 셋리스트, 음역에 맞는 키 추천, 결과 공유 링크
4. 기반: 오프라인 설치(서비스 워커), 푸시 전 자동 시험(GitHub Actions)

3~4번은 제안만 한 상태이고 진행하기로 정한 것은 아니다.

## MR 만들기 (2026-12-28 조사만 함)

노래에서 목소리를 빼고 반주만 남기는 기능. 브라우저 안에서 할 수 있다. **아직 만들지 않았고, 모델을 내려받아 시험하지도 않았다.** 아래 수치는 각 배포 페이지에 적힌 값이다.

| 모델 | 받는 크기 | 사용 조건 | 메모 |
|---|---|---|---|
| [UVR MDX-Net](https://github.com/Anjok07/ultimatevocalremovergui) `UVR-MDX-NET-Inst_HQ_3` / `UVR_MDXNET_KARA_2` | 67MB / 53MB | README가 다른 앱에서 모델을 쓸 때 출처를 밝히고 MIT를 지키라고 한다. 모델 저장소에 라이선스 파일은 없다 | 먼저 시험할 후보 |
| [Spleeter](https://github.com/deezer/spleeter) 2stems (fp16) | 38MB | 논문에 모델도 MIT라고 적혀 있다 | 가장 가볍고 빠르다(CPU 한 스레드로 곡 길이의 0.07배). 보컬 SDR 6.6~6.9dB로 음질은 낮은 편 |
| [HTDemucs](https://huggingface.co/adefossez/HTDemucs) | 126~172MB | 만든 사람이 모델 카드에서 라이선스를 지웠고 문의에 답이 없다 | 보컬 SDR 약 8.8dB. 조건이 분명해지기 전에는 공개 사이트에 넣지 않는다 |
| [Mel-Band RoFormer](https://huggingface.co/audiojs/mel-roformer) | 464MB | 배포 페이지에 MIT | 보컬 SDR 약 12dB로 가장 좋다. M4 Max에서도 4초 나아가는 데 약 3초 걸린다 |

- 실행기는 `onnxruntime-web`(MIT)의 WebGPU. CSP가 `connect-src 'self'`라서 모델을 `vendor/`에 두면 서버 설정을 바꾸지 않아도 된다(GitHub 파일 한도 100MB).
- 얻는 것이 두 가지다. 반주만 들으며 연습할 수 있고, 목소리만 남긴 소리로 멜로디를 찾으면 노래 연습의 가장 큰 약점(반주로 튀는 것)이 줄어든다.
- 먼저 잴 것: 실제 곡 한 곡에 걸리는 시간, iPad에서 메모리가 버티는지, 음질(사용자가 들어 보고 고른다).
- 지금 바로 필요하면 Logic Pro의 Stem Splitter로 만들 수 있다(M1 이상 Mac, 오디오 리전을 Control-클릭 → 프로세싱 → Stem Splitter).
