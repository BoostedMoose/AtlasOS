#!/bin/sh
# Starts AtlasOS. Uses the Node copy in .tools if there is one, otherwise the one on PATH.
cd "$(dirname "$0")" || exit 1
if [ -x .tools/node/bin/node ]; then PATH="$PWD/.tools/node/bin:$PATH"; fi
if [ ! -f apps/web/dist/index.html ]; then
  echo "Building the web app once..."
  npm run build || exit 1
fi
exec node apps/server/src/index.ts
