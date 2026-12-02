#!/bin/sh
set -eu
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$ROOT"
umask 077
export NETFLIX_TV_TOOLS_BIN="$ROOT/.venv/bin"
export XDG_CONFIG_HOME="$ROOT/private/config"
export XDG_DATA_HOME="$ROOT/private/data"
export XDG_CACHE_HOME="$ROOT/private/cache"
export XDG_STATE_HOME="/tmp/netflix-tv-macos-state"
exec /opt/homebrew/opt/node@24/bin/node src/app/main.cjs \
  --assets-dir "$ROOT/private/assets-macos-arm64" --build-id 20261127_54832 \
  --ca-file "$ROOT/private/assets-macos-arm64/trust/ca.pem" \
  --profile macos-arm64-new --ui-mode modern "$@"
