# Tonic

지금 나오는 노래를 듣고 키와 BPM을 알려주는 웹앱입니다. 소리는 브라우저 안에서만 분석하며 저장하거나 전송하지 않습니다.

- 마이크 또는 브라우저 탭 소리(Chrome·Edge)로 듣기
- 분석 기록 저장, 두 곡 비교, 같은 곡의 두 버전 비교(조옮김 폭 측정)
- `test.html`: 키를 아는 곡 파일로 정확도 채점

## 실행

```bash
npm start
```

그다음 `http://localhost:5173`을 엽니다. 마이크와 탭 소리 캡처는 `localhost`나 HTTPS에서만 동작합니다.

## 배포

정적 파일만 있으면 됩니다. `Dockerfile`은 nginx로 파일을 그대로 내보냅니다.

## 라이선스

분석에 [essentia.js](https://github.com/MTG/essentia.js)(AGPL-3.0)를 사용하므로 이 프로젝트도 AGPL-3.0을 따릅니다. `vendor/`에는 essentia.js 0.1.3 배포 파일이 들어 있습니다.
