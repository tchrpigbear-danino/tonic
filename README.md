# Tonic

지금 나오는 노래를 듣고 키와 BPM을 알려주는 웹앱입니다. 소리는 브라우저 안에서만 분석하고 서버로 보내지 않습니다.

- 마이크 또는 브라우저 탭 소리(Chrome·Edge)로 듣기
- 듣는 소리를 mp3나 원본 형식으로 녹음해 저장 (분석 없이 녹음만도 가능)
- 노래 연습: 원곡을 이어폰으로 들으며 부르면 음정과 박자를 점수로 확인 (전곡 또는 분·초로 정한 구간, 음정·박자 난이도 따로 조절)
- MR 만들기: 노래에서 목소리를 빼고 반주만 남겨, 들으며 부르거나 mp3로 저장
- 쓴 음원과 MR, 연습 기록을 그 브라우저 안에 보관
- 분석 기록 저장, 두 곡 비교, 같은 곡의 두 버전 비교(조옮김 폭 측정)
- `test.html`: 키를 아는 곡 파일로 정확도 채점

## 실행

```bash
npm start
```

그다음 `http://localhost:5173`을 엽니다. 마이크와 탭 소리 캡처는 `localhost`나 HTTPS에서만 동작합니다.

## 시험

`npm test`로 엔진이 기존처럼 동작하는지 확인합니다. 개발을 이어 갈 때는 [HANDOFF.md](HANDOFF.md)를 먼저 읽어 주세요.

## 정확도 검증

키를 아는 곡들을 `samples/` 폴더에 넣고 `samples/answers.csv`에 한 줄씩 `파일이름,키`를 적은 뒤 실행합니다. (ffmpeg 필요)

```
npm run accuracy
```

곡별 결과와 적중률, 틀린 유형(5도 이웃·나란한조 등), 신뢰도 표시별 적중률을 보여 주고, 지난번 실행과 달라진 곡을 알려 줍니다. 음원은 저작물이므로 `samples/`는 저장소에 올리지 않습니다.

## 배포

정적 파일만 있으면 됩니다. `Dockerfile`은 nginx로 파일을 내보내고, 컨테이너 안의 `deploy/sync.sh`가 이 저장소의 `main` 브랜치를 1분마다 확인해 새 커밋을 반영합니다. 그래서 푸시만 하면 다시 배포하지 않아도 사이트가 갱신됩니다. `Dockerfile` 자체를 바꾼 경우에만 다시 빌드해야 합니다.

## 라이선스

분석에 [essentia.js](https://github.com/MTG/essentia.js)(AGPL-3.0)를 사용하므로 이 프로젝트도 AGPL-3.0을 따릅니다. `vendor/`에는 essentia.js 0.1.3 배포 파일과, mp3 저장에 쓰는 [lamejs](https://github.com/shijinyu/lamejs) 1.2.7([LAME](https://lame.sourceforge.io) 기반, LGPL-3.0, `vendor/LICENSE.lamejs`)이 들어 있습니다.

MR 만들기에는 다음 두 가지를 씁니다. 둘 다 `vendor/`에 있고 이 프로젝트의 AGPL-3.0이 적용되지 않습니다.

- [Ultimate Vocal Remover](https://github.com/Anjok07/ultimatevocalremovergui)(Anjok07, aufr33)의 모델 `UVR-MDX-NET-Inst_HQ_3`. 모델 자체에는 라이선스 표시가 없어, 다른 앱에서 쓸 때 출처를 밝혀 달라는 UVR의 안내를 따릅니다. 자세한 내용은 `vendor/mr/NOTICE`에 있습니다.
- [ONNX Runtime Web](https://github.com/microsoft/onnxruntime) 1.31.1 (MIT, `vendor/ort-1.31.1/LICENSE`)
