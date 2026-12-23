#!/bin/sh
# Stamp a new build id into index.html (asset ?v= params + meta) and version.json.
# Open pages poll version.json and reload themselves when it changes.
set -e
cd "$(dirname "$0")/.."
V=$(date -u +%Y%m%d%H%M%S)
sed -i -E "s#(src|href)=\"(js/[a-z]+\.js|css/[a-z]+\.css)(\?v=[0-9]+)?\"#\1=\"\2?v=$V\"#g; s#<meta name=\"build\" content=\"[0-9]*\">#<meta name=\"build\" content=\"$V\">#" index.html
printf '{"v":"%s"}\n' "$V" > version.json
echo "$V"
