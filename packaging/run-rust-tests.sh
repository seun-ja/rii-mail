#!/bin/sh
set -eu

if [ "$#" -ne 1 ]; then
    printf 'usage: %s backend|llm|load-100k\n' "$(basename -- "$0")" >&2
    exit 2
fi

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
PROJECT_ROOT=$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd)

case "$(uname -s):$(uname -m)" in
    Darwin:arm64|Darwin:x86_64)
        exec "$SCRIPT_DIR/macos/run-rust-tests.sh" "$1"
        ;;
    Linux:x86_64)
        BUILD_DIR="$SCRIPT_DIR/linux-x86_64/build"
        if [ ! -f "$BUILD_DIR/pyo3-config.txt" ]; then
            printf '%s\n' 'Pinned runtime is not staged; run npm run prepare-runtime:linux first.' >&2
            exit 1
        fi
        export PYO3_CONFIG_FILE="$BUILD_DIR/pyo3-config.txt"
        export PYO3_ENVIRONMENT_SIGNATURE="riimail-python-3.12.15-linux-x86_64-tests"
        export LD_LIBRARY_PATH="$BUILD_DIR/python/lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
        cd "$PROJECT_ROOT"
        case "$1" in
            backend)
                exec cargo test --locked --manifest-path src-tauri/Cargo.toml
                ;;
            llm)
                exec cargo test --locked --manifest-path src-tauri/Cargo.toml --package llm --lib
                ;;
            load-100k)
                exec cargo test --locked --manifest-path src-tauri/Cargo.toml load_100k_mailbox -- --ignored --nocapture
                ;;
        esac
        ;;
    *)
        printf '%s\n' 'Rust test wrappers support native macOS arm64/x86_64 and Linux x86_64.' >&2
        exit 1
        ;;
esac
