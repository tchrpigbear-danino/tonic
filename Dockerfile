# 정적 파일을 내보내는 작은 웹 서버.
# 빌드 시점의 파일을 기본으로 담고, 실행 중에는 저장소의 새 커밋을 1분마다 가져와 반영한다.
FROM nginx:1.27-alpine
RUN apk add --no-cache git
COPY deploy/headers.conf /etc/nginx/headers.conf
COPY deploy/nginx.conf /etc/nginx/conf.d/default.conf
COPY deploy/sync.sh /usr/local/bin/tonic-sync
COPY deploy/40-start-sync.sh /docker-entrypoint.d/40-start-sync.sh
COPY index.html app.js music.js worker.js engine.js melody.js shelf.js sing.js sing-worker.js mr-core.js mr-worker.js mp3-worker.js recorder-worklet.js test.html test.js manifest.json /usr/share/nginx/html/
COPY vendor /usr/share/nginx/html/vendor
COPY icons /usr/share/nginx/html/icons
EXPOSE 80
