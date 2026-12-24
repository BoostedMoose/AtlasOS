#!/bin/sh
# Starts AtlasOS. Uses the Node copy in .tools if there is one, otherwise the one on PATH.
cd "$(dirname "$0")" || exit 1
if [ -x .tools/node/bin/node ]; then PATH="$PWD/.tools/node/bin:$PATH"; fi
if [ ! -f apps/web/dist/index.html ]; then
  echo "Building the web app once..."
  npm run build || exit 1
fi
export ATLAS_LOOP=1
# The keeper runs the server and starts it again when it ends. Its own exit codes: 0 switched off, 3 AtlasOS runs already,
# 75 the keeper has changed and is to be started anew. Anything else: it is broken or was ended, and the one of the last
# good version takes over.
while :; do
  for keeper in apps/server/src/keeper.ts .scratch/last-good/apps/server/src/keeper.ts; do
    [ -f "$keeper" ] || continue
    node "$keeper"
    code=$?
    case $code in
      0|3) exit "$code" ;;
      75) continue 2 ;;
    esac
  done
  sleep 10
done
