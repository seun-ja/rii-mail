#!/bin/sh
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
PROJECT_ROOT=$(CDPATH= cd -- "$SCRIPT_DIR/../../.." && pwd)

if [ "$(uname -s):$(uname -m)" != "Linux:x86_64" ]; then
    printf '%s\n' 'The Secret Service test requires Linux x86_64.' >&2
    exit 1
fi

export PYO3_PYTHON="${PYO3_PYTHON:-python3}"
export PYO3_ENVIRONMENT_SIGNATURE="${PYO3_ENVIRONMENT_SIGNATURE:-riimail-linux-secret-service-test}"

cd "$PROJECT_ROOT"
cargo test --locked \
    --manifest-path src-tauri/Cargo.toml \
    --lib linux_secret_service_round_trips_passwords -- --ignored --nocapture
