#!/bin/sh
# 저장소의 새 커밋을 주기적으로 가져와 웹 서버가 내보내는 파일을 갱신한다.
# 푸시만 하면 1분 안에 사이트에 반영되고, 외부에서 서버로 들어오는 연결이나 API 토큰이 필요 없다.
REPO_URL="${REPO_URL:-https://github.com/tchrpigbear-danino/tonic.git}"
BRANCH="${BRANCH:-main}"
INTERVAL="${SYNC_INTERVAL:-60}"
SRC="${SYNC_SRC:-/var/lib/tonic/src}"
WEB="${SYNC_WEB:-/usr/share/nginx/html}"
HEADERS_CONF="${SYNC_HEADERS_CONF:-/etc/nginx/headers.conf}"
SITE_CONF="${SYNC_SITE_CONF:-/etc/nginx/conf.d/default.conf}"

log() { echo "[sync] $*"; }

# 가져온 파일을 웹 폴더에 반영한다. 파일마다 임시 이름으로 복사한 뒤 바꿔치기한다.
apply() {
  for f in "$SRC"/*.html "$SRC"/*.js; do
    [ -f "$f" ] || continue
    name=$(basename "$f")
    cp "$f" "$WEB/.$name.new" && mv "$WEB/.$name.new" "$WEB/$name"
  done
  if [ -f "$SRC/manifest.json" ]; then
    cp "$SRC/manifest.json" "$WEB/.manifest.json.new" && mv "$WEB/.manifest.json.new" "$WEB/manifest.json"
  fi
  for d in vendor icons; do
    [ -d "$SRC/$d" ] || continue
    rm -rf "$WEB/.$d.new" "$WEB/.$d.old"
    cp -r "$SRC/$d" "$WEB/.$d.new" || return 1
    [ -d "$WEB/$d" ] && mv "$WEB/$d" "$WEB/.$d.old"
    mv "$WEB/.$d.new" "$WEB/$d"
    rm -rf "$WEB/.$d.old"
  done

  # 서버 설정이 바뀌었으면 검사를 통과할 때만 적용하고, 아니면 되돌린다.
  if ! cmp -s "$SRC/deploy/headers.conf" "$HEADERS_CONF" || ! cmp -s "$SRC/deploy/nginx.conf" "$SITE_CONF"; then
    cp "$HEADERS_CONF" /tmp/headers.conf.bak
    cp "$SITE_CONF" /tmp/site.conf.bak
    cp "$SRC/deploy/headers.conf" "$HEADERS_CONF"
    cp "$SRC/deploy/nginx.conf" "$SITE_CONF"
    if nginx -t >/dev/null 2>&1; then
      nginx -s reload >/dev/null 2>&1 || true
      log "server config updated"
    else
      cp /tmp/headers.conf.bak "$HEADERS_CONF"
      cp /tmp/site.conf.bak "$SITE_CONF"
      log "new server config is invalid, kept the old one"
    fi
  fi
}

sync_once() {
  if [ ! -d "$SRC/.git" ]; then
    rm -rf "$SRC"
    git clone -q --depth 1 --branch "$BRANCH" "$REPO_URL" "$SRC" || { log "clone failed"; return 1; }
    apply && log "now serving $(git -C "$SRC" rev-parse --short HEAD)"
    return
  fi
  old=$(git -C "$SRC" rev-parse HEAD)
  git -C "$SRC" fetch -q --depth 1 origin "$BRANCH" || { log "fetch failed"; return 1; }
  new=$(git -C "$SRC" rev-parse FETCH_HEAD)
  [ "$old" = "$new" ] && return 0
  git -C "$SRC" reset -q --hard FETCH_HEAD || return 1
  apply && log "now serving $(git -C "$SRC" rev-parse --short HEAD)"
}

if [ "$1" = "once" ]; then sync_once; exit $?; fi
while true; do
  sync_once
  sleep "$INTERVAL"
done
