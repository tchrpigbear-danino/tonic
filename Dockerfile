# 정적 파일만 내보내는 작은 웹 서버
FROM nginx:1.27-alpine
COPY deploy/headers.conf /etc/nginx/headers.conf
COPY deploy/nginx.conf /etc/nginx/conf.d/default.conf
COPY index.html app.js worker.js engine.js recorder-worklet.js test.html test.js /usr/share/nginx/html/
COPY vendor /usr/share/nginx/html/vendor
EXPOSE 80
