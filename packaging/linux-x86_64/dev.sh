#!/bin/sh
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
PROJECT_ROOT=$(CDPATH= cd -- "$SCRIPT_DIR/../.." && pwd)
BUILD_DIR="$SCRIPT_DIR/build"

if [ "$(uname -s):$(uname -m)" != "Linux:x86_64" ]; then
    printf '%s\n' 'Linux development requires a native x86_64 Linux machine.' >&2
    exit 1
fi

python3 "$SCRIPT_DIR/scripts/prepare-runtime.py"

export PYO3_CONFIG_FILE="$BUILD_DIR/pyo3-config.txt"
export PYO3_ENVIRONMENT_SIGNATURE="riimail-python-3.12.15-linux-x86_64-dev"
export LD_LIBRARY_PATH="$BUILD_DIR/python/lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
export RUSTFLAGS="${RUSTFLAGS:+$RUSTFLAGS }-C link-arg=-Wl,-rpath,\$ORIGIN/../lib/RiiMail/python/lib"

cd "$PROJECT_ROOT/src-tauri"
cargo tauri dev --no-watch --config tauri.linux.conf.json
