#!/bin/sh
# 7Z / RAR 등을 쓰기 위한 추가 도구(libarchive.js 2.0.2)를 내려받습니다. 한 번만 실행하면 됩니다.
set -e
cd "$(dirname "$0")"
mkdir -p vendor/libarchive
B=https://cdn.jsdelivr.net/npm/libarchive.js@2.0.2/dist
for f in libarchive.js worker-bundle.js libarchive.wasm; do
  echo "내려받는 중: $f"
  curl -fL -o "vendor/libarchive/$f" "$B/$f"
done
echo "완료. 이제 sw.js의 버전 숫자를 올리고 배포하세요."
