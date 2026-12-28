#!/bin/sh
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
PROJECT_ROOT=$(CDPATH= cd -- "$SCRIPT_DIR/../.." && pwd)
BUILD_DIR="$SCRIPT_DIR/build"
VERSION=$(python3 -c 'import json, pathlib, sys; print(json.loads(pathlib.Path(sys.argv[1]).read_text())["version"])' "$PROJECT_ROOT/src-tauri/tauri.conf.json")
APP="$PROJECT_ROOT/src-tauri/target/aarch64-apple-darwin/release/bundle/macos/RiiMail.app"
DMG_NAME="RiiMail_${VERSION}_aarch64.dmg"

usage() {
    cat <<EOF
Usage: npm run build:macos-arm64 -- [OUTPUT]

OUTPUT may be either:
  - a destination directory, such as ~/Desktop
  - an explicit installer path ending in .dmg

When OUTPUT is omitted, the installer is saved under:
  src-tauri/target/aarch64-apple-darwin/release/bundle/dmg
EOF
}

if [ "$#" -gt 1 ]; then
    usage >&2
    exit 2
fi

case "${1:-}" in
    -h|--help)
        usage
        exit 0
        ;;
esac

if [ "$#" -eq 0 ]; then
    DMG_DIR="$PROJECT_ROOT/src-tauri/target/aarch64-apple-darwin/release/bundle/dmg"
    DMG="$DMG_DIR/$DMG_NAME"
else
    case "$1" in
        /*) OUTPUT="$1" ;;
        *) OUTPUT="$PROJECT_ROOT/$1" ;;
    esac

    case "$OUTPUT" in
        *.dmg)
            DMG="$OUTPUT"
            DMG_DIR=$(dirname -- "$DMG")
            ;;
        *)
            DMG_DIR="$OUTPUT"
            DMG="$DMG_DIR/$DMG_NAME"
            ;;
    esac
fi

printf 'Installer output: %s\n' "$DMG"

export RIIMAIL_SIGNING_IDENTITY="${RIIMAIL_SIGNING_IDENTITY:-RiiMail Self-Signed Code Signing}"
if ! security find-certificate -c "$RIIMAIL_SIGNING_IDENTITY" >/dev/null 2>&1; then
    echo "Error: missing code-signing certificate '$RIIMAIL_SIGNING_IDENTITY'." >&2
    echo "Generate and install it using docs/macos-code-signing.md." >&2
    exit 1
fi
SIGNING_PROBE=$(mktemp "${TMPDIR:-/tmp}/riimail-signing-probe.XXXXXX")
cp /usr/bin/true "$SIGNING_PROBE"
if ! codesign --force --sign "$RIIMAIL_SIGNING_IDENTITY" --timestamp=none "$SIGNING_PROBE" >/dev/null 2>&1; then
    rm -f "$SIGNING_PROBE"
    echo "Error: the private key for '$RIIMAIL_SIGNING_IDENTITY' is unavailable or cannot sign." >&2
    echo "Import the P12 on this developer/build Mac using docs/macos-code-signing.md." >&2
    exit 1
fi
rm -f "$SIGNING_PROBE"

python3 "$SCRIPT_DIR/scripts/prepare-runtime.py"

export PYO3_CONFIG_FILE="$BUILD_DIR/pyo3-config.txt"
export PYO3_ENVIRONMENT_SIGNATURE="riimail-python-3.12.15-macos-arm64-python-executable"
export MACOSX_DEPLOYMENT_TARGET="14.0"
export RUSTFLAGS="${RUSTFLAGS:+$RUSTFLAGS }-C link-arg=-Wl,-rpath,@executable_path/../Frameworks"

cd "$PROJECT_ROOT/src-tauri"
cargo tauri build \
    --target aarch64-apple-darwin \
    --bundles app \
    --config tauri.macos.arm64.conf.json

python3 "$SCRIPT_DIR/scripts/sign-app.py" "$APP"
python3 "$SCRIPT_DIR/scripts/audit-app.py" "$APP"
"$APP/Contents/MacOS/riimail" --self-test-local-inference

mkdir -p "$DMG_DIR"
rm -f "$DMG"
DMG_ROOT=$(mktemp -d "${TMPDIR:-/tmp}/riimail-dmg.XXXXXX")
trap 'rm -rf "$DMG_ROOT"' EXIT INT TERM
cp -R "$APP" "$DMG_ROOT/RiiMail.app"
ln -s /Applications "$DMG_ROOT/Applications"
hdiutil create -volname RiiMail -srcfolder "$DMG_ROOT" -ov -format UDZO "$DMG"
hdiutil verify "$DMG"
printf 'Self-contained DMG: %s\n' "$DMG"
