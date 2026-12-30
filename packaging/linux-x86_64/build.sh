#!/bin/sh
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
PROJECT_ROOT=$(CDPATH= cd -- "$SCRIPT_DIR/../.." && pwd)
BUILD_DIR="$SCRIPT_DIR/build"
VERSION=$(python3 -c 'import json, pathlib, sys; print(json.loads(pathlib.Path(sys.argv[1]).read_text())["version"])' "$PROJECT_ROOT/src-tauri/tauri.conf.json")
TARGET="x86_64-unknown-linux-gnu"
BUNDLE_DIR="$PROJECT_ROOT/src-tauri/target/$TARGET/release/bundle"

if [ "$(uname -s):$(uname -m)" != "Linux:x86_64" ]; then
    printf '%s\n' 'Linux release packages must be built on native x86_64 Linux.' >&2
    exit 1
fi

if [ ! -f "$PROJECT_ROOT/local-model/config.json" ]; then
    printf 'Local model is missing. Download it into %s/local-model first.\n' "$PROJECT_ROOT" >&2
    exit 1
fi

python3 "$SCRIPT_DIR/scripts/prepare-runtime.py"

export PYO3_CONFIG_FILE="$BUILD_DIR/pyo3-config.txt"
export PYO3_ENVIRONMENT_SIGNATURE="riimail-python-3.12.15-linux-x86_64-release"
export LD_LIBRARY_PATH="$BUILD_DIR/python/lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
export RUSTFLAGS="${RUSTFLAGS:+$RUSTFLAGS }-C link-arg=-Wl,-rpath,\$ORIGIN/../lib/RiiMail/python/lib"

cd "$PROJECT_ROOT/src-tauri"
cargo tauri build \
    --verbose \
    --target "$TARGET" \
    --bundles deb \
    --config tauri.linux.bundle.conf.json

DEB_DIR="$BUNDLE_DIR/deb"
DEB=$(find "$DEB_DIR" -maxdepth 1 -type f -name '*.deb' -print -quit)

if [ -z "$DEB" ]; then
    printf 'Expected .deb output for version %s under %s\n' "$VERSION" "$BUNDLE_DIR" >&2
    exit 1
fi

printf 'Built Linux package:\n%s\n' "$DEB"
