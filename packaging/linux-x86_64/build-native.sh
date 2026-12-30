#!/bin/sh
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
PROJECT_ROOT=$(CDPATH= cd -- "$SCRIPT_DIR/../.." && pwd)

"$SCRIPT_DIR/sign-package.sh" --check
"$SCRIPT_DIR/build.sh"

VERSION=$(python3 -c 'import json, pathlib, sys; print(json.loads(pathlib.Path(sys.argv[1]).read_text())["version"])' "$PROJECT_ROOT/src-tauri/tauri.conf.json")
PACKAGE_PATH="$PROJECT_ROOT/src-tauri/target/x86_64-unknown-linux-gnu/release/bundle/deb/RiiMail_${VERSION}_amd64.deb"
"$SCRIPT_DIR/sign-package.sh" "$PACKAGE_PATH"
