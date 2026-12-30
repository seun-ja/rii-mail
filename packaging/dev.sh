#!/bin/sh
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)

case "$(uname -s):$(uname -m)" in
    Darwin:arm64)
        exec "$SCRIPT_DIR/macos-arm64/dev.sh" "$@"
        ;;
    Darwin:x86_64)
        exec "$SCRIPT_DIR/macos-intel/dev.sh" "$@"
        ;;
    Linux:x86_64)
        exec "$SCRIPT_DIR/linux-x86_64/dev.sh" "$@"
        ;;
    *)
        printf '%s\n' 'Local inference development is supported on macOS arm64/x86_64 and Linux x86_64.' >&2
        exit 1
        ;;
esac
