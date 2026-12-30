#!/bin/sh
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
PROJECT_ROOT=$(CDPATH= cd -- "$SCRIPT_DIR/../.." && pwd)
IMAGE_NAME="riimail-linux-builder:ubuntu-22.04"
DOCKER_HOME="$SCRIPT_DIR/.cache/docker-home"
MODE=${1:-build}

case "$MODE" in
    build|shell)
        ;;
    *)
        printf 'usage: %s [build|shell]\n' "$(basename -- "$0")" >&2
        exit 2
        ;;
esac

if [ "$MODE" = "build" ]; then
    "$SCRIPT_DIR/sign-package.sh" --check
fi

if ! command -v docker >/dev/null 2>&1; then
    printf '%s\n' 'Docker is required to build Linux packages. Install and start Docker Desktop or Docker Engine.' >&2
    exit 1
fi

if ! docker info >/dev/null 2>&1; then
    printf '%s\n' 'Docker is installed but its engine is not running.' >&2
    exit 1
fi

if [ ! -f "$PROJECT_ROOT/local-model/config.json" ]; then
    printf 'Local model is missing. Download it into %s/local-model first.\n' "$PROJECT_ROOT" >&2
    exit 1
fi

mkdir -p "$DOCKER_HOME"
docker build \
    --pull \
    --platform linux/amd64 \
    --tag "$IMAGE_NAME" \
    --file "$SCRIPT_DIR/Dockerfile" \
    "$SCRIPT_DIR"

run_container() {
    docker run --rm \
        --platform linux/amd64 \
        --user "$(id -u):$(id -g)" \
        --env HOME=/workspace/packaging/linux-x86_64/.cache/docker-home \
        --env CARGO_HOME=/workspace/packaging/linux-x86_64/.cache/docker-home/.cargo \
        --env RUSTUP_HOME=/opt/rustup \
        --volume "$PROJECT_ROOT:/workspace" \
        --workdir /workspace \
        "$IMAGE_NAME" \
        "$@"
}

case "$MODE" in
    build)
        run_container ./packaging/linux-x86_64/build.sh
        VERSION=$(python3 -c 'import json, pathlib, sys; print(json.loads(pathlib.Path(sys.argv[1]).read_text())["version"])' "$PROJECT_ROOT/src-tauri/tauri.conf.json")
        PACKAGE_PATH="$PROJECT_ROOT/src-tauri/target/x86_64-unknown-linux-gnu/release/bundle/deb/RiiMail_${VERSION}_amd64.deb"
        "$SCRIPT_DIR/sign-package.sh" "$PACKAGE_PATH"
        ;;
    shell)
        docker run --rm -it \
            --platform linux/amd64 \
            --user "$(id -u):$(id -g)" \
            --env HOME=/workspace/packaging/linux-x86_64/.cache/docker-home \
            --env CARGO_HOME=/workspace/packaging/linux-x86_64/.cache/docker-home/.cargo \
            --env RUSTUP_HOME=/opt/rustup \
            --volume "$PROJECT_ROOT:/workspace" \
            --workdir /workspace \
            "$IMAGE_NAME" \
            /bin/bash
        ;;
esac
